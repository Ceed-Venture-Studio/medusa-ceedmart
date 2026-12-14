import { MedusaError } from "@medusajs/framework/utils"
import { defineStateMachine } from "../state-machine"

// The Inventory Manager's count rules, as pure functions
// (docs/inventory-manager-fsd.md §3B, §8, §11; decisions D5, D7–D10).
// The database layer (./counts.ts) calls these; the migration's check
// constraints back them up.

// ── Count status ────────────────────────────────────────────────────────
// Every submitted count needs a decision (D8). A recount or rejection ends
// this attempt; a recount starts a new one linked to it, so the submitted
// figures are never overwritten (FSD §11).
export const stockCountMachine = defineStateMachine({
  entityType: "stock_count",
  transitions: {
    draft: ["submitted", "cancelled"],
    submitted: ["approved", "rejected", "recount_requested"],
    approved: [],
    rejected: [],
    recount_requested: [],
    cancelled: [],
  },
  terminal: ["approved", "rejected", "recount_requested", "cancelled"],
  requireReason: ["rejected", "recount_requested", "cancelled"],
} as const)

export type CountStatus = ReturnType<typeof stockCountMachine.states>[number]
export type RowStatus = "not_counted" | "counted" | "not_present"
export type EntryMethod = "scan" | "search" | "list"

/** Why a line differs, or why a count is sent back. */
export const REASON_CODES = {
  miscount: "Miscounted",
  damaged: "Damaged or expired",
  theft_suspected: "Theft suspected",
  unrecorded_sale: "Sale not recorded",
  unrecorded_receipt: "Delivery not recorded",
  carton_broken: "Carton broken into pieces",
  misplaced: "Stored elsewhere",
  not_stocked_here: "Not stocked at this location",
  other: "Other",
} as const
export type ReasonCode = keyof typeof REASON_CODES
export const isReasonCode = (v: unknown): v is ReasonCode =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(REASON_CODES, v)

export const MAX_QUANTITY = 1_000_000
export const MAX_NOTE = 500
/** D9: warn when a count's snapshot is older than this. */
export const SNAPSHOT_WARN_HOURS = 24

const bad = (message: string) => new MedusaError(MedusaError.Types.INVALID_DATA, message)

// ── One line ────────────────────────────────────────────────────────────

export type RowInput = {
  /** Omitted: "counted" when a quantity is given, else "not_counted". */
  status?: RowStatus
  /** Blank/null = not counted. Zero is a count. */
  quantity?: number | string | null
  reason_code?: string | null
  note?: string | null
  entry_method?: EntryMethod | null
}

export type RowChange = {
  status: RowStatus
  counted_quantity: number | null
  reason_code: ReasonCode | null
  note: string | null
  entry_method: EntryMethod | null
}

/**
 * Validates what a counter entered for one line (FSD §11): whole numbers
 * of 0 or more; blank stays "not counted"; "not present" needs a reason and
 * counts as zero.
 */
export const parseRowInput = (input: RowInput): RowChange => {
  const raw = input.quantity
  const blank = raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")
  const status: RowStatus = input.status ?? (blank ? "not_counted" : "counted")
  if (!["not_counted", "counted", "not_present"].includes(status)) throw bad(`Unknown status "${status}".`)

  const note = typeof input.note === "string" && input.note.trim() ? input.note.trim() : null
  if (note && note.length > MAX_NOTE) throw bad(`Notes are limited to ${MAX_NOTE} characters.`)
  if (input.reason_code != null && input.reason_code !== "" && !isReasonCode(input.reason_code)) {
    throw bad(`Unknown reason "${input.reason_code}".`)
  }
  const reason = isReasonCode(input.reason_code) ? input.reason_code : null
  const entry = input.entry_method ?? null
  if (entry && !["scan", "search", "list"].includes(entry)) throw bad(`Unknown entry method "${entry}".`)

  if (status === "not_counted") {
    return { status, counted_quantity: null, reason_code: reason, note, entry_method: entry }
  }
  if (status === "not_present") {
    if (!reason) throw bad("Say why the item is not present.")
    return { status, counted_quantity: 0, reason_code: reason, note, entry_method: entry }
  }
  if (blank) throw bad("Enter the quantity counted, or leave the line uncounted.")
  const n = typeof raw === "number" ? raw : Number(String(raw).trim())
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw bad("Quantities are whole numbers.")
  if (n < 0) throw bad("A count cannot be negative.")
  if (n > MAX_QUANTITY) throw bad("That quantity is too large.")
  return { status, counted_quantity: n, reason_code: reason, note, entry_method: entry }
}

/** Actual − expected for a line that was counted; uncounted lines have none. */
export const varianceFor = (row: { status: RowStatus; counted_quantity: number | null; expected_quantity: number }) =>
  row.status === "not_counted" || row.counted_quantity == null ? null : row.counted_quantity - row.expected_quantity

// ── Who may decide ──────────────────────────────────────────────────────

/**
 * D7: whoever started, counted or submitted a count may not approve,
 * reject or send it back. There are no roles (D2), so this is the
 * segregation of duties.
 */
export const assertCanReview = (
  count: { created_by: string | null; submitted_by: string | null },
  rows: Array<{ counted_by: string | null }>,
  reviewerId: string
) => {
  const involved = new Set([count.created_by, count.submitted_by, ...rows.map((r) => r.counted_by)].filter(Boolean))
  if (involved.has(reviewerId)) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "You took part in this count, so another admin must review it."
    )
  }
}

// ── What a counter may see ─────────────────────────────────────────────

/**
 * D5: in a blind count, expected quantities and variances are withheld
 * until the count is submitted. Enforced by every API response that shows
 * a count line, not just hidden in the UI.
 */
export const presentRow = <R extends { expected_quantity: number | null; variance: number | null }>(
  row: R,
  count: { blind: boolean; status: string }
): R & { expected_hidden: boolean } => {
  const hide = count.blind && count.status === "draft"
  return hide
    ? { ...row, expected_quantity: null, variance: null, expected_hidden: true }
    : { ...row, expected_hidden: false }
}

/** D9: a warning (never a block) for counting against an old snapshot. */
export const snapshotAge = (takenAt: Date, now = new Date()) => {
  const hours = (now.getTime() - takenAt.getTime()) / 3_600_000
  return { hours: Math.round(hours * 10) / 10, stale: hours > SNAPSHOT_WARN_HOURS }
}

// ── Scope and scanning ──────────────────────────────────────────────────

export type Scope =
  | { type: "all" }
  | { type: "categories"; category_ids: string[] }
  | { type: "products"; product_ids: string[] }
  | { type: "items"; inventory_item_ids: string[] }

export const parseScope = (raw: unknown): Scope => {
  const s = (raw ?? { type: "all" }) as any
  const ids = (v: unknown, what: string) => {
    if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== "string" || !x)) {
      throw bad(`Choose at least one ${what}.`)
    }
    return [...new Set(v as string[])]
  }
  switch (s.type) {
    case "all":
      return { type: "all" }
    case "categories":
      return { type: "categories", category_ids: ids(s.category_ids, "category") }
    case "products":
      return { type: "products", product_ids: ids(s.product_ids, "product") }
    case "items":
      return { type: "items", inventory_item_ids: ids(s.inventory_item_ids, "item") }
    default:
      throw bad(`Unknown scope "${s.type}".`)
  }
}

export const inScope = (
  row: { inventory_item_id: string; product_id: string | null; category_ids: string[] | null },
  scope: Scope
) => {
  switch (scope.type) {
    case "all":
      return true
    case "categories":
      return (row.category_ids ?? []).some((c) => scope.category_ids.includes(c))
    case "products":
      return !!row.product_id && scope.product_ids.includes(row.product_id)
    case "items":
      return scope.inventory_item_ids.includes(row.inventory_item_id)
  }
}

/** Trim and collapse spaces; SKUs compare case-insensitively, barcodes exactly. */
export const normCode = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ")

/**
 * The line a scanned or typed code belongs to: exact barcode, else exact
 * SKU (FSD §4: no fuzzy matching). Two lines sharing a code is ambiguous,
 * never a guess.
 */
export const matchCode = <R extends { id: string; sku: string | null; barcode: string | null }>(
  code: string,
  rows: R[]
): { row: R; method: "barcode" | "sku" } | { row: null; reason: "not_found" | "ambiguous" } => {
  const c = normCode(code)
  if (!c) return { row: null, reason: "not_found" }
  const byBarcode = rows.filter((r) => r.barcode && normCode(r.barcode) === c)
  if (byBarcode.length > 1) return { row: null, reason: "ambiguous" }
  if (byBarcode.length === 1) return { row: byBarcode[0], method: "barcode" }
  const bySku = rows.filter((r) => r.sku && normCode(r.sku).toLowerCase() === c.toLowerCase())
  if (bySku.length > 1) return { row: null, reason: "ambiguous" }
  if (bySku.length === 1) return { row: bySku[0], method: "sku" }
  return { row: null, reason: "not_found" }
}

// ── Recount ─────────────────────────────────────────────────────────────

/**
 * Lines for a recount attempt. Lines picked for recount (all, if none are
 * picked) start blank and editable; the rest keep their counted values,
 * locked, so the new attempt is still a complete count of the scope.
 */
export const planRecount = <R extends { id: string; inventory_item_id: string; status: RowStatus; counted_quantity: number | null }>(
  rows: R[],
  recountItemIds: string[] | null
) => {
  const pick = recountItemIds?.length ? new Set(recountItemIds) : null
  if (pick) {
    const known = new Set(rows.map((r) => r.inventory_item_id))
    const unknown = [...pick].filter((id) => !known.has(id))
    if (unknown.length) throw bad(`Not in this count: ${unknown.join(", ")}.`)
  }
  return rows.map((r) => {
    const recount = !pick || pick.has(r.inventory_item_id)
    return recount
      ? { from: r, status: "not_counted" as RowStatus, counted_quantity: null, locked: false }
      : { from: r, status: r.status, counted_quantity: r.counted_quantity, locked: true }
  })
}

// ── Summary (FSD §8) ────────────────────────────────────────────────────

/**
 * Totals for a count. Gains and losses are kept apart: a net figure alone
 * lets them cancel out. Uncounted lines are excluded from every total.
 */
export const summarize = (
  rows: Array<{ status: RowStatus; counted_quantity: number | null; expected_quantity: number; variance?: number | null }>
) => {
  let counted = 0, notPresent = 0, notCounted = 0, withVariance = 0, gain = 0, loss = 0
  for (const r of rows) {
    if (r.status === "not_counted") {
      notCounted++
      continue
    }
    if (r.status === "not_present") notPresent++
    else counted++
    const v = r.variance ?? varianceFor(r as any) ?? 0
    if (v !== 0) withVariance++
    if (v > 0) gain += v
    if (v < 0) loss += -v
  }
  const done = counted + notPresent
  return {
    lines: rows.length,
    counted,
    not_present: notPresent,
    not_counted: notCounted,
    progress: rows.length ? done / rows.length : 0,
    lines_with_variance: withVariance,
    /** Of the lines counted, the share that matched expected stock. */
    accuracy: done ? (done - withVariance) / done : null,
    units_over: gain,
    units_short: loss,
    net_units: gain - loss,
  }
}
