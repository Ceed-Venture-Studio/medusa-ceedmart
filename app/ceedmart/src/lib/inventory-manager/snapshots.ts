import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, generateEntityId, MedusaError } from "@medusajs/framework/utils"
import type { Actor } from "../state-machine"

// Expected-stock snapshots (FSD §3A; decisions §1, D3, D9, D10).
//
// The source is Medusa itself, read in-process: every live inventory level
// at the location, with its variant's product details. One repeatable-read
// transaction makes all rows reflect the same instant, and its Postgres
// snapshot is kept so movements after it can be told apart exactly
// (movementsSinceSnapshot). Snapshots are never edited.

type Knex = any
const db = (container: MedusaContainer): Knex => container.resolve(ContainerRegistrationKeys.PG_CONNECTION)

export type Snapshot = {
  id: string
  location_id: string
  location_name: string | null
  taken_at: Date
  item_count: number
  total_stocked: number
  total_reserved: number
  created_by: string | null
  created_by_label: string | null
  note: string | null
}

const shape = (r: any): Snapshot => ({
  id: r.id,
  location_id: r.location_id,
  location_name: r.location_name,
  taken_at: new Date(r.taken_at),
  item_count: Number(r.item_count),
  total_stocked: Number(r.total_stocked),
  total_reserved: Number(r.total_reserved),
  created_by: r.created_by,
  created_by_label: r.created_by_label,
  note: r.note,
})

export const createSnapshot = async (
  container: MedusaContainer,
  args: { location_id: string; actor: Actor; note?: string | null }
): Promise<Snapshot> => {
  const knex = db(container)
  return knex.transaction(
    async (trx: Knex) => {
      const { rows: [loc] } = await trx.raw(
        `select id, name from stock_location where id = ? and deleted_at is null`,
        [args.location_id]
      )
      if (!loc) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Location not found.")

      const id = generateEntityId(undefined, "isnap")
      const { rows: [clock] } = await trx.raw(`select now() as taken_at, pg_current_snapshot()::text as snap`)
      await trx.raw(
        `insert into stock_snapshot (id, location_id, location_name, taken_at, db_snapshot, item_count,
                                     total_stocked, total_reserved, created_by, created_by_label, note)
         values (?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?)`,
        [id, loc.id, loc.name, clock.taken_at, clock.snap, args.actor.id ?? null, args.actor.label ?? null, args.note?.trim() || null]
      )
      // One line per live inventory level here. D18: each inventory item
      // belongs to one variant; the earliest link wins if that ever breaks.
      await trx.raw(
        `insert into stock_snapshot_row (id, snapshot_id, inventory_item_id, variant_id, product_id, product_title,
                                         variant_title, sku, barcode, category_ids, stocked_quantity, reserved_quantity)
         select 'isrow_' || replace(gen_random_uuid()::text, '-', ''), ?, il.inventory_item_id,
                pv.id, p.id, coalesce(p.title, ii.title), pv.title, coalesce(pv.sku, ii.sku), pv.barcode,
                cats.ids, coalesce(il.stocked_quantity, 0), coalesce(il.reserved_quantity, 0)
           from inventory_level il
           join inventory_item ii on ii.id = il.inventory_item_id and ii.deleted_at is null
           left join lateral (
             select l.variant_id from product_variant_inventory_item l
              where l.inventory_item_id = il.inventory_item_id and l.deleted_at is null
              order by l.created_at limit 1
           ) link on true
           left join product_variant pv on pv.id = link.variant_id and pv.deleted_at is null
           left join product p on p.id = pv.product_id and p.deleted_at is null
           left join lateral (
             select jsonb_agg(pcp.product_category_id) as ids from product_category_product pcp where pcp.product_id = p.id
           ) cats on true
          where il.location_id = ? and il.deleted_at is null`,
        [id, loc.id]
      )
      const { rows: [snap] } = await trx.raw(
        `update stock_snapshot s
            set item_count = t.n, total_stocked = t.stocked, total_reserved = t.reserved
           from (select count(*)::int n, coalesce(sum(stocked_quantity), 0) stocked, coalesce(sum(reserved_quantity), 0) reserved
                   from stock_snapshot_row where snapshot_id = ?) t
          where s.id = ?
          returning s.*`,
        [id, id]
      )
      return shape(snap)
    },
    { isolationLevel: "repeatable read" }
  )
}

export const getSnapshot = async (container: MedusaContainer, id: string): Promise<Snapshot> => {
  const { rows: [r] } = await db(container).raw(`select * from stock_snapshot where id = ? and deleted_at is null`, [id])
  if (!r) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Snapshot not found.")
  return shape(r)
}

export const listSnapshots = async (
  container: MedusaContainer,
  args: { location_id?: string; limit?: number; offset?: number }
) => {
  const limit = Math.min(Math.max(args.limit ?? 20, 1), 100)
  const where = args.location_id ? `and location_id = ?` : ``
  const params = args.location_id ? [args.location_id] : []
  const knex = db(container)
  const [{ rows }, { rows: [c] }] = await Promise.all([
    knex.raw(
      `select * from stock_snapshot where deleted_at is null ${where} order by taken_at desc limit ? offset ?`,
      [...params, limit, args.offset ?? 0]
    ),
    knex.raw(`select count(*)::int n from stock_snapshot where deleted_at is null ${where}`, params),
  ])
  return { snapshots: rows.map(shape), count: c.n }
}

export type MovementSince = {
  id: string
  inventory_item_id: string
  occurred_at: Date
  stocked_delta: number
  reserved_delta: number
  cause_type: string | null
  cause_ref: string | null
  cause_detail: unknown
}

/**
 * Stock movements at the snapshot's location that its rows do not include
 * (D10: counting while trading). A movement's transaction either was or was
 * not visible to the snapshot, so there is no window to tune.
 */
export const movementsSinceSnapshot = async (
  container: MedusaContainer,
  args: { snapshot_id: string; inventory_item_ids?: string[]; until?: Date }
): Promise<MovementSince[]> => {
  const knex = db(container)
  const { rows: [s] } = await knex.raw(`select location_id, taken_at, db_snapshot from stock_snapshot where id = ?`, [args.snapshot_id])
  if (!s) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Snapshot not found.")
  const items = args.inventory_item_ids?.length ? `and m.inventory_item_id = any(?)` : ``
  const until = args.until ? `and m.occurred_at <= ?` : ``
  const { rows } = await knex.raw(
    `select m.id, m.inventory_item_id, m.occurred_at, m.stocked_delta, m.reserved_delta, m.cause_type, m.cause_ref, m.cause_detail
       from inventory_movement m
      where m.location_id = ?
        and m.occurred_at >= ?::timestamptz - interval '10 minutes'
        and not pg_visible_in_snapshot(m.txid::xid8, ?::pg_snapshot)
        ${items} ${until}
      order by m.occurred_at`,
    [s.location_id, s.taken_at, s.db_snapshot, ...(args.inventory_item_ids?.length ? [args.inventory_item_ids] : []), ...(args.until ? [args.until] : [])]
  )
  return rows.map((r: any): MovementSince => ({
    id: r.id,
    inventory_item_id: r.inventory_item_id,
    occurred_at: new Date(r.occurred_at),
    stocked_delta: Number(r.stocked_delta),
    reserved_delta: Number(r.reserved_delta),
    cause_type: r.cause_type,
    cause_ref: r.cause_ref,
    cause_detail: r.cause_detail,
  }))
}
