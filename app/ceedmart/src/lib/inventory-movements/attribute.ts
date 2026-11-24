// Why did stock move? (docs/inventory-manager-decisions.md, D4)
//
// The trigger records WHAT changed; this matches each change against the
// records that explain it — a fulfilment (a sale leaving the shelf), a
// reservation made or released, a cancelled fulfilment, a received return,
// a stock transfer. Pure: the loader (./load.ts) supplies movements and
// candidate events; nothing here touches the database.
//
// A movement may change stocked and reserved at once, so each column is
// matched separately ("parts"). A part matches events at the same item and
// location, with the same sign, within WINDOW_MS of the movement, whose
// quantities add up to the change exactly. Each event explains one change
// only once. Anything left over is "unattributed" — in practice a manual
// edit in Admin → Inventory, an import or a script — which is exactly what
// a supervisor needs to see when explaining a variance.

export const WINDOW_MS = 120_000

export type Column = "stocked" | "reserved"

export type MovementIn = {
  id: string
  inventory_item_id: string
  location_id: string
  operation: "insert" | "update" | "delete" | "soft_delete" | "restore"
  occurred_at: Date
  stocked_delta: number
  reserved_delta: number
}

export type EventKind =
  | "fulfillment"
  | "fulfillment_canceled"
  | "reservation_created"
  | "reservation_released"
  | "return_received"
  | "transfer_out"
  | "transfer_in"

export type StockEvent = {
  kind: EventKind
  /** The record's own id (fulfillment item, reservation, return item, transfer). */
  ref: string
  inventory_item_id: string
  location_id: string
  at: Date
  column: Column
  /** Signed effect on the column. */
  delta: number
  order_id?: string | null
  order_display_id?: number | null
}

export const eventKey = (e: Pick<StockEvent, "kind" | "ref" | "column">) => `${e.kind}:${e.ref}:${e.column}`

export type CauseType =
  | EventKind
  | "level_created"
  | "level_removed"
  | "level_restored"
  | "partial"
  | "unattributed"

export type Attribution = {
  id: string
  cause_type: CauseType
  /** The order (or transfer/return) a reader would look up. */
  cause_ref: string | null
  cause_detail: {
    parts: Array<{
      column: Column
      delta: number
      events: Array<{ kind: EventKind; ref: string; delta: number; order_id?: string | null; order_display_id?: number | null }>
    }>
    unmatched: Array<{ column: Column; delta: number }>
  }
  /** Event keys this attribution used, so later runs never reuse them. */
  used: string[]
}

// When one movement is explained by several kinds, the reader-facing cause
// is the most telling one: a sale beats the reservation it released.
const PRIORITY: EventKind[] = [
  "fulfillment",
  "fulfillment_canceled",
  "return_received",
  "transfer_out",
  "transfer_in",
  "reservation_created",
  "reservation_released",
]

const close = (a: number, b: number) => Math.abs(a - b) < 1e-9

/**
 * Events whose deltas sum exactly to `target`, closest in time first.
 * Greedy, which covers the real cases (one event, or a few equal lines of
 * the same item) without an exponential search.
 */
const pickEvents = (target: number, candidates: StockEvent[], at: number): StockEvent[] | null => {
  const ordered = [...candidates].sort((a, b) => Math.abs(a.at.getTime() - at) - Math.abs(b.at.getTime() - at))
  const exact = ordered.find((e) => close(e.delta, target))
  if (exact) return [exact]
  const picked: StockEvent[] = []
  let sum = 0
  for (const e of ordered) {
    if (Math.abs(sum + e.delta) > Math.abs(target) + 1e-9) continue
    picked.push(e)
    sum += e.delta
    if (close(sum, target)) return picked
  }
  return null
}

export const attributeMovements = (
  movements: MovementIn[],
  events: StockEvent[],
  alreadyUsed: Iterable<string> = []
): Attribution[] => {
  const used = new Set(alreadyUsed)
  const out: Attribution[] = []

  for (const m of [...movements].sort((a, b) => a.occurred_at.getTime() - b.occurred_at.getTime())) {
    const structural: Partial<Record<MovementIn["operation"], CauseType>> = {
      insert: "level_created",
      delete: "level_removed",
      soft_delete: "level_removed",
      restore: "level_restored",
    }
    if (m.operation !== "update") {
      out.push({
        id: m.id,
        cause_type: structural[m.operation]!,
        cause_ref: null,
        cause_detail: { parts: [], unmatched: [] },
        used: [],
      })
      continue
    }

    const at = m.occurred_at.getTime()
    const parts: Attribution["cause_detail"]["parts"] = []
    const unmatched: Attribution["cause_detail"]["unmatched"] = []
    const mine: string[] = []

    for (const column of ["stocked", "reserved"] as Column[]) {
      const delta = column === "stocked" ? m.stocked_delta : m.reserved_delta
      if (close(delta, 0)) continue
      const candidates = events.filter(
        (e) =>
          e.column === column &&
          e.inventory_item_id === m.inventory_item_id &&
          e.location_id === m.location_id &&
          Math.sign(e.delta) === Math.sign(delta) &&
          Math.abs(e.at.getTime() - at) <= WINDOW_MS &&
          !used.has(eventKey(e))
      )
      const picked = pickEvents(delta, candidates, at)
      if (!picked) {
        unmatched.push({ column, delta })
        continue
      }
      for (const e of picked) {
        used.add(eventKey(e))
        mine.push(eventKey(e))
      }
      parts.push({
        column,
        delta,
        events: picked.map((e) => ({
          kind: e.kind,
          ref: e.ref,
          delta: e.delta,
          order_id: e.order_id ?? null,
          order_display_id: e.order_display_id ?? null,
        })),
      })
    }

    const kinds = parts.flatMap((p) => p.events.map((e) => e.kind))
    const lead = PRIORITY.find((k) => kinds.includes(k))
    const leadEvent = parts.flatMap((p) => p.events).find((e) => e.kind === lead)
    out.push({
      id: m.id,
      cause_type: !parts.length ? "unattributed" : unmatched.length ? "partial" : lead!,
      cause_ref: leadEvent ? leadEvent.order_id ?? leadEvent.ref : null,
      cause_detail: { parts, unmatched },
      used: mine,
    })
  }
  return out
}

/** Words for the admin, e.g. "Sale (order #1234)". */
export const CAUSE_LABELS: Record<CauseType, string> = {
  fulfillment: "Sale fulfilled",
  fulfillment_canceled: "Fulfilment cancelled",
  reservation_created: "Reserved for an order",
  reservation_released: "Reservation released",
  return_received: "Return received",
  transfer_out: "Transferred out",
  transfer_in: "Transferred in",
  level_created: "Location added",
  level_removed: "Location removed",
  level_restored: "Location restored",
  partial: "Partly explained",
  unattributed: "Manual or unexplained",
}
