import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, generateEntityId, MedusaError } from "@medusajs/framework/utils"
import type { Actor } from "../state-machine"
import {
  assertCanReview,
  CountStatus,
  inScope,
  isReasonCode,
  matchCode,
  parseRowInput,
  parseScope,
  planRecount,
  RowInput,
  Scope,
  snapshotAge,
  stockCountMachine,
  summarize,
} from "./rules"
import { getSnapshot } from "./snapshots"

// Count sessions (FSD §3B; decisions D5, D7–D10). Every change that
// matters runs in one transaction with the count row locked, so two
// devices cannot submit or review the same count twice. Status changes go
// to the shared audit trail after the transaction commits.

type Knex = any
const db = (container: MedusaContainer): Knex => container.resolve(ContainerRegistrationKeys.PG_CONNECTION)

const notFound = () => new MedusaError(MedusaError.Types.NOT_FOUND, "Count not found.")
const notAllowed = (m: string) => new MedusaError(MedusaError.Types.NOT_ALLOWED, m)

const toNum = (v: unknown) => (v == null ? null : Number(v))
export const shapeRow = (r: any) => ({
  id: r.id,
  inventory_item_id: r.inventory_item_id,
  variant_id: r.variant_id,
  product_id: r.product_id,
  product_title: r.product_title,
  variant_title: r.variant_title,
  sku: r.sku,
  barcode: r.barcode,
  expected_quantity: Number(r.expected_quantity) as number | null,
  status: r.status,
  counted_quantity: toNum(r.counted_quantity),
  variance: toNum(r.variance),
  reason_code: r.reason_code,
  note: r.note,
  entry_method: r.entry_method,
  counted_by: r.counted_by,
  counted_by_label: r.counted_by_label,
  counted_at: r.counted_at,
  locked: r.locked,
})
export type CountRow = ReturnType<typeof shapeRow>

const audit = (container: MedusaContainer, id: string, from: string | null, to: string, actor: Actor, extra: { reason?: string | null; changes?: Record<string, unknown> } = {}) =>
  stockCountMachine.record(container, {
    entityId: id,
    action: from ? "transition" : "created",
    fromValue: from,
    toValue: to,
    actor,
    reason: extra.reason ?? null,
    changes: extra.changes ?? null,
  })

const lockCount = async (trx: Knex, id: string) => {
  const { rows: [c] } = await trx.raw(`select * from stock_count where id = ? and deleted_at is null for update`, [id])
  if (!c) throw notFound()
  return c
}

const insertRows = async (trx: Knex, rows: any[]) => {
  for (let i = 0; i < rows.length; i += 500) await trx("stock_count_row").insert(rows.slice(i, i + 500))
}

// ── Start ───────────────────────────────────────────────────────────────

export const createCount = async (
  container: MedusaContainer,
  args: { snapshot_id: string; scope?: unknown; blind?: boolean; title?: string | null; actor: Actor }
) => {
  const snapshot = await getSnapshot(container, args.snapshot_id)
  const scope: Scope = parseScope(args.scope)
  const knex = db(container)
  const { rows: snapRows } = await knex.raw(`select * from stock_snapshot_row where snapshot_id = ? and deleted_at is null`, [snapshot.id])
  const picked = snapRows.filter((r: any) => inScope(r, scope))
  if (!picked.length) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Nothing at this location matches that scope.")

  const id = generateEntityId(undefined, "icnt")
  await knex.transaction(async (trx: Knex) => {
    await trx("stock_count").insert({
      id,
      location_id: snapshot.location_id,
      snapshot_id: snapshot.id,
      title: args.title?.trim() || null,
      scope: JSON.stringify(scope),
      blind: args.blind ?? true,
      status: "draft",
      attempt: 1,
      root_id: id,
      created_by: args.actor.id ?? null,
      created_by_label: args.actor.label ?? null,
    })
    await insertRows(
      trx,
      picked.map((r: any) => ({
        id: generateEntityId(undefined, "icrow"),
        count_id: id,
        snapshot_row_id: r.id,
        inventory_item_id: r.inventory_item_id,
        variant_id: r.variant_id,
        product_id: r.product_id,
        product_title: r.product_title,
        variant_title: r.variant_title,
        sku: r.sku,
        barcode: r.barcode,
        expected_quantity: r.stocked_quantity,
        status: "not_counted",
      }))
    )
  })
  await audit(container, id, null, "draft", args.actor, { changes: { snapshot_id: snapshot.id, scope, lines: picked.length } })
  return { id, lines: picked.length, snapshot_age: snapshotAge(snapshot.taken_at) }
}

// ── Read ────────────────────────────────────────────────────────────────

export const getCount = async (container: MedusaContainer, id: string) => {
  const knex = db(container)
  const { rows: [c] } = await knex.raw(`select * from stock_count where id = ? and deleted_at is null`, [id])
  if (!c) throw notFound()
  const { rows } = await knex.raw(
    `select * from stock_count_row where count_id = ? order by product_title nulls last, variant_title nulls last, id`,
    [id]
  )
  const lines: CountRow[] = rows.map(shapeRow)
  const snapshot = await getSnapshot(container, c.snapshot_id)
  return {
    count: { ...c, attempt: Number(c.attempt) },
    snapshot,
    snapshot_age: snapshotAge(snapshot.taken_at),
    rows: lines,
    summary: summarize(lines as any),
  }
}

/** The line a scanned/typed code belongs to in this count (exact only). */
export const findRowByCode = async (container: MedusaContainer, countId: string, code: string) => {
  const { rows } = await db(container).raw(`select * from stock_count_row where count_id = ?`, [countId])
  if (!rows.length) throw notFound()
  const hit = matchCode(code, rows)
  return hit.row ? { row: shapeRow(hit.row), method: hit.method } : { row: null, reason: hit.reason }
}

// ── Count ───────────────────────────────────────────────────────────────

/** Saves one line of a draft count. Re-sending the same values is harmless. */
export const saveRow = async (
  container: MedusaContainer,
  args: { count_id: string; row_id: string; input: RowInput; actor: Actor }
) => {
  const change = parseRowInput(args.input)
  return db(container).transaction(async (trx: Knex) => {
    const c = await lockCount(trx, args.count_id)
    if (c.status !== "draft") throw notAllowed("This count has been submitted; its lines can no longer change.")
    const { rows: [row] } = await trx.raw(`select * from stock_count_row where id = ? and count_id = ?`, [args.row_id, c.id])
    if (!row) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Line not found in this count.")
    if (row.locked) throw notAllowed("This line was accepted in the earlier attempt and is not being recounted.")
    const { rows: [saved] } = await trx.raw(
      `update stock_count_row
          set status = ?, counted_quantity = ?, reason_code = ?, note = ?, entry_method = coalesce(?, entry_method),
              counted_by = ?, counted_by_label = ?, counted_at = case when ? = 'not_counted' then null else now() end,
              updated_at = now()
        where id = ?
        returning *`,
      [
        change.status, change.counted_quantity, change.reason_code, change.note, change.entry_method,
        change.status === "not_counted" ? null : args.actor.id ?? null,
        change.status === "not_counted" ? null : args.actor.label ?? null,
        change.status, row.id,
      ]
    )
    await trx.raw(`update stock_count set updated_at = now() where id = ?`, [c.id])
    return shapeRow(saved)
  })
}

// ── Submit ──────────────────────────────────────────────────────────────

/** Freezes the lines and works out each variance (FSD §3B.6, FR-09). */
export const submitCount = async (container: MedusaContainer, args: { count_id: string; actor: Actor }) => {
  const result = await db(container).transaction(async (trx: Knex) => {
    const c = await lockCount(trx, args.count_id)
    stockCountMachine.assertTransition(c.status, "submitted")
    const { rows: [n] } = await trx.raw(
      `select count(*) filter (where status <> 'not_counted')::int done, count(*)::int total from stock_count_row where count_id = ?`,
      [c.id]
    )
    if (!n.done) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Nothing has been counted yet.")
    await trx.raw(
      `update stock_count_row
          set variance = case when status = 'not_counted' then null else counted_quantity - expected_quantity end,
              updated_at = now()
        where count_id = ?`,
      [c.id]
    )
    await trx.raw(
      `update stock_count set status = 'submitted', submitted_at = now(), submitted_by = ?, submitted_by_label = ?, updated_at = now()
        where id = ?`,
      [args.actor.id ?? null, args.actor.label ?? null, c.id]
    )
    return { from: c.status, counted: n.done, lines: n.total }
  })
  await audit(container, args.count_id, result.from, "submitted", args.actor, { changes: { counted: result.counted, lines: result.lines } })
  return getCount(container, args.count_id)
}

// ── Review ──────────────────────────────────────────────────────────────

export type ReviewAction = "approve" | "reject" | "recount"
const TARGET: Record<ReviewAction, CountStatus> = { approve: "approved", reject: "rejected", recount: "recount_requested" }

/**
 * Approve, reject or send back a submitted count (FR-10). The reviewer must
 * not have taken part (D7). A recount starts the next attempt: chosen lines
 * (or all) blank, the rest carried over and locked.
 */
export const reviewCount = async (
  container: MedusaContainer,
  args: {
    count_id: string
    action: ReviewAction
    actor: Actor
    reason_code?: string | null
    note?: string | null
    recount_item_ids?: string[] | null
  }
) => {
  const to = TARGET[args.action]
  if (!to) throw new MedusaError(MedusaError.Types.INVALID_DATA, `Unknown review action "${args.action}".`)
  if (!args.actor.id) throw notAllowed("Reviews need a signed-in admin.")
  if (args.reason_code && !isReasonCode(args.reason_code)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unknown reason.")
  const note = args.note?.trim() || null
  const reason = [args.reason_code, note].filter(Boolean).join(": ") || null

  const out = await db(container).transaction(async (trx: Knex) => {
    const c = await lockCount(trx, args.count_id)
    stockCountMachine.assertTransition(c.status, to, reason)
    const { rows } = await trx.raw(`select * from stock_count_row where count_id = ?`, [c.id])
    assertCanReview(c, rows, args.actor.id!)

    await trx.raw(
      `update stock_count set status = ?, reviewed_at = now(), reviewed_by = ?, reviewed_by_label = ?,
              review_reason_code = ?, review_note = ?, updated_at = now()
        where id = ?`,
      [to, args.actor.id, args.actor.label ?? null, args.reason_code ?? null, note, c.id]
    )
    if (args.action !== "recount") return { from: c.status, next: null as string | null }

    const lines: any[] = rows.map((r: any) => ({ ...r, counted_quantity: toNum(r.counted_quantity) }))
    const plan = planRecount(lines, args.recount_item_ids ?? null)
    const next = generateEntityId(undefined, "icnt")
    await trx("stock_count").insert({
      id: next,
      location_id: c.location_id,
      snapshot_id: c.snapshot_id,
      title: c.title,
      scope: JSON.stringify(c.scope),
      blind: c.blind,
      status: "draft",
      attempt: Number(c.attempt) + 1,
      parent_id: c.id,
      root_id: c.root_id,
      created_by: c.created_by,
      created_by_label: c.created_by_label,
    })
    await insertRows(
      trx,
      plan.map((p) => ({
        id: generateEntityId(undefined, "icrow"),
        count_id: next,
        snapshot_row_id: p.from.snapshot_row_id,
        inventory_item_id: p.from.inventory_item_id,
        variant_id: p.from.variant_id,
        product_id: p.from.product_id,
        product_title: p.from.product_title,
        variant_title: p.from.variant_title,
        sku: p.from.sku,
        barcode: p.from.barcode,
        expected_quantity: p.from.expected_quantity,
        status: p.status,
        counted_quantity: p.counted_quantity,
        reason_code: p.locked ? p.from.reason_code : null,
        note: p.locked ? p.from.note : null,
        entry_method: p.locked ? p.from.entry_method : null,
        counted_by: p.locked ? p.from.counted_by : null,
        counted_by_label: p.locked ? p.from.counted_by_label : null,
        counted_at: p.locked ? p.from.counted_at : null,
        locked: p.locked,
        carried_from_row_id: p.from.id,
      }))
    )
    return { from: c.status, next }
  })

  await audit(container, args.count_id, out.from, to, args.actor, {
    reason,
    changes: out.next ? { next_attempt: out.next, recount_item_ids: args.recount_item_ids ?? "all" } : undefined,
  })
  if (out.next) await audit(container, out.next, null, "draft", args.actor, { changes: { recount_of: args.count_id } })
  return { count: (await getCount(container, args.count_id)).count, next_attempt_id: out.next }
}

/** Abandon a draft count. It stays on record (FSD §11). */
export const cancelCount = async (container: MedusaContainer, args: { count_id: string; actor: Actor; reason: string }) => {
  const from = await db(container).transaction(async (trx: Knex) => {
    const c = await lockCount(trx, args.count_id)
    stockCountMachine.assertTransition(c.status, "cancelled", args.reason)
    await trx.raw(
      `update stock_count set status = 'cancelled', review_note = ?, reviewed_at = now(), reviewed_by = ?, reviewed_by_label = ?, updated_at = now() where id = ?`,
      [args.reason.trim(), args.actor.id ?? null, args.actor.label ?? null, c.id]
    )
    return c.status
  })
  await audit(container, args.count_id, from, "cancelled", args.actor, { reason: args.reason })
}

export const listCounts = async (
  container: MedusaContainer,
  args: { location_id?: string; status?: string; limit?: number; offset?: number }
) => {
  const where: string[] = ["c.deleted_at is null"]
  const params: unknown[] = []
  if (args.location_id) (where.push("c.location_id = ?"), params.push(args.location_id))
  if (args.status) (where.push("c.status = ?"), params.push(args.status))
  const limit = Math.min(Math.max(args.limit ?? 20, 1), 100)
  const knex = db(container)
  const filter = where.join(" and ")
  const [{ rows }, { rows: [n] }] = await Promise.all([
    knex.raw(
      `select c.*, s.taken_at as snapshot_taken_at, sl.name as location_name,
              (select count(*)::int from stock_count_row r where r.count_id = c.id) as lines,
              (select count(*)::int from stock_count_row r where r.count_id = c.id and r.status <> 'not_counted') as done
         from stock_count c
         join stock_snapshot s on s.id = c.snapshot_id
         left join stock_location sl on sl.id = c.location_id
        where ${filter}
        order by c.created_at desc
        limit ? offset ?`,
      [...params, limit, args.offset ?? 0]
    ),
    knex.raw(`select count(*)::int n from stock_count c where ${filter}`, params),
  ])
  return { counts: rows.map((r: any) => ({ ...r, attempt: Number(r.attempt) })), count: n.n }
}
