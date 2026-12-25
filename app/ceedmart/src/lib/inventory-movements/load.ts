import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { attributeMovements, eventKey, MovementIn, StockEvent, WINDOW_MS } from "./attribute"

// Reads what the trigger logged and the records that may explain it, then
// stores each movement's cause (./attribute.ts). Run by
// jobs/attribute-inventory-movements.ts every few minutes.

/** Movements younger than this wait, so the records explaining them exist. */
const SETTLE_MS = 120_000
export const BATCH = 500
/** Any number not used by another pg advisory lock in this app. */
const LOCK_KEY = 7_340_211

const num = (v: unknown) => (v == null ? 0 : Number(v))

type Knex = any

const pendingMovements = async (db: Knex): Promise<MovementIn[]> => {
  const { rows } = await db.raw(
    `select id, inventory_item_id, location_id, operation, occurred_at, stocked_delta, reserved_delta
       from inventory_movement
      where attributed_at is null
        and occurred_at < now() - (? * interval '1 millisecond')
      order by occurred_at
      limit ?`,
    [SETTLE_MS, BATCH]
  )
  return rows.map((r: any) => ({
    id: r.id,
    inventory_item_id: r.inventory_item_id,
    location_id: r.location_id,
    operation: r.operation,
    occurred_at: new Date(r.occurred_at),
    stocked_delta: num(r.stocked_delta),
    reserved_delta: num(r.reserved_delta),
  }))
}

/** Every record that could explain a movement of these items in [from, to]. */
export const candidateEvents = async (db: Knex, items: string[], from: Date, to: Date): Promise<StockEvent[]> => {
  if (!items.length) return []
  const args = { items, from, to }
  const order = `
    left join lateral (
      select o.id as order_id, o.display_id
        from order_item oi join "order" o on o.id = oi.order_id
       where oi.item_id = x.line_item_id
       limit 1
    ) ord on true`

  const [reserved, released, fulfilled, canceled, returned, transfers] = await Promise.all([
    db.raw(
      `select x.id, x.inventory_item_id, x.location_id, x.created_at as at, x.quantity, ord.order_id, ord.display_id
         from reservation_item x ${order}
        where x.inventory_item_id = any(:items) and x.created_at between :from and :to`,
      args
    ),
    db.raw(
      `select x.id, x.inventory_item_id, x.location_id, x.deleted_at as at, x.quantity, ord.order_id, ord.display_id
         from reservation_item x ${order}
        where x.inventory_item_id = any(:items) and x.deleted_at between :from and :to`,
      args
    ),
    db.raw(
      `select fi.id, fi.inventory_item_id, f.location_id, f.created_at as at, fi.quantity, o.id as order_id, o.display_id
         from fulfillment_item fi
         join fulfillment f on f.id = fi.fulfillment_id
         left join order_fulfillment ofl on ofl.fulfillment_id = f.id and ofl.deleted_at is null
         left join "order" o on o.id = ofl.order_id
        where fi.inventory_item_id = any(:items) and f.created_at between :from and :to`,
      args
    ),
    db.raw(
      `select fi.id, fi.inventory_item_id, f.location_id, f.canceled_at as at, fi.quantity, o.id as order_id, o.display_id
         from fulfillment_item fi
         join fulfillment f on f.id = fi.fulfillment_id
         left join order_fulfillment ofl on ofl.fulfillment_id = f.id and ofl.deleted_at is null
         left join "order" o on o.id = ofl.order_id
        where fi.inventory_item_id = any(:items) and f.canceled_at between :from and :to`,
      args
    ),
    db.raw(
      `select ri.id, pvii.inventory_item_id, r.location_id, r.received_at as at,
              ri.received_quantity * coalesce(pvii.required_quantity, 1) as quantity,
              o.id as order_id, o.display_id
         from return_item ri
         join "return" r on r.id = ri.return_id
         join order_line_item li on li.id = ri.item_id
         join product_variant_inventory_item pvii on pvii.variant_id = li.variant_id and pvii.deleted_at is null
         left join "order" o on o.id = r.order_id
        where pvii.inventory_item_id = any(:items)
          and r.received_at between :from and :to
          and ri.received_quantity > 0`,
      args
    ),
    db.raw(
      `select id, inventory_item_id, from_location_id, to_location_id, created_at as at, quantity, order_id, order_display_id as display_id
         from stock_transfer
        where inventory_item_id = any(:items) and created_at between :from and :to and status = 'completed'`,
      args
    ),
  ])

  const base = (r: any) => ({
    ref: r.id,
    inventory_item_id: r.inventory_item_id,
    at: new Date(r.at),
    order_id: r.order_id ?? null,
    order_display_id: r.display_id ?? null,
  })
  const out: StockEvent[] = []
  for (const r of reserved.rows) out.push({ ...base(r), kind: "reservation_created", location_id: r.location_id, column: "reserved", delta: num(r.quantity) })
  for (const r of released.rows) out.push({ ...base(r), kind: "reservation_released", location_id: r.location_id, column: "reserved", delta: -num(r.quantity) })
  for (const r of fulfilled.rows) {
    out.push({ ...base(r), kind: "fulfillment", location_id: r.location_id, column: "stocked", delta: -num(r.quantity) })
    // Fulfilling an item also lowers what is reserved for it.
    out.push({ ...base(r), kind: "fulfillment", location_id: r.location_id, column: "reserved", delta: -num(r.quantity) })
  }
  for (const r of canceled.rows) out.push({ ...base(r), kind: "fulfillment_canceled", location_id: r.location_id, column: "stocked", delta: num(r.quantity) })
  for (const r of returned.rows) out.push({ ...base(r), kind: "return_received", location_id: r.location_id, column: "stocked", delta: num(r.quantity) })
  for (const r of transfers.rows) {
    out.push({ ...base(r), kind: "transfer_out", location_id: r.from_location_id, column: "stocked", delta: -num(r.quantity) })
    out.push({ ...base(r), kind: "transfer_in", location_id: r.to_location_id, column: "stocked", delta: num(r.quantity) })
  }
  return out
}

/** Event keys already claimed by attributed movements in the window. */
const usedKeys = async (db: Knex, items: string[], from: Date, to: Date): Promise<string[]> => {
  const { rows } = await db.raw(
    `select cause_detail from inventory_movement
      where attributed_at is not null and inventory_item_id = any(?) and occurred_at between ? and ?
        and cause_detail is not null`,
    [items, from, to]
  )
  return rows.flatMap((r: any) =>
    (r.cause_detail?.parts ?? []).flatMap((p: any) =>
      (p.events ?? []).map((e: any) => eventKey({ kind: e.kind, ref: e.ref, column: p.column }))
    )
  )
}

export type AttributionRun = { attributed: number; unattributed: number; skipped?: "locked" }

/** One pass: attribute up to BATCH settled movements. Safe to run concurrently. */
export const runAttribution = async (container: MedusaContainer): Promise<AttributionRun> => {
  const knex: Knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  return knex.transaction(async (trx: Knex) => {
    const { rows } = await trx.raw(`select pg_try_advisory_xact_lock(?) as ok`, [LOCK_KEY])
    if (!rows[0]?.ok) return { attributed: 0, unattributed: 0, skipped: "locked" as const }

    const movements = await pendingMovements(trx)
    if (!movements.length) return { attributed: 0, unattributed: 0 }

    const times = movements.map((m) => m.occurred_at.getTime())
    const from = new Date(Math.min(...times) - WINDOW_MS)
    const to = new Date(Math.max(...times) + WINDOW_MS)
    const items = [...new Set(movements.map((m) => m.inventory_item_id))]

    const [events, used] = await Promise.all([candidateEvents(trx, items, from, to), usedKeys(trx, items, from, to)])
    const results = attributeMovements(movements, events, used)

    await trx.raw(
      `update inventory_movement m
          set cause_type = x.cause_type, cause_ref = x.cause_ref, cause_detail = x.cause_detail,
              attributed_at = now(), updated_at = now()
         from jsonb_to_recordset(?::jsonb) as x(id text, cause_type text, cause_ref text, cause_detail jsonb)
        where m.id = x.id`,
      [JSON.stringify(results.map(({ used: _u, ...r }) => r))]
    )
    const unattributed = results.filter((r) => r.cause_type === "unattributed" || r.cause_type === "partial").length
    return { attributed: results.length - unattributed, unattributed }
  })
}
