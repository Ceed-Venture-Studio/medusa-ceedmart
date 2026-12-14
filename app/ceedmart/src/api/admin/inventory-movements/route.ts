import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { CAUSE_LABELS, CauseType } from "../../../lib/inventory-movements/attribute"

// GET /admin/inventory-movements
//   ?inventory_item_id=   (required, unless location_id is given)
//   &location_id=
//   &since= &until=       (ISO times)
//   &limit= (≤ 200, default 50) &offset=
//
// The stock movement log, newest first: what changed, by how much, and why
// (docs/inventory-manager-decisions.md, D4). Read-only; admin users only
// (D2). Movements not yet attributed show cause "pending".

const ID = /^[A-Za-z0-9_]{1,64}$/

export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  const q = req.query as Record<string, string | undefined>
  const item = q.inventory_item_id
  const location = q.location_id
  if (!item && !location) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Give inventory_item_id or location_id.")
  }
  for (const id of [item, location]) {
    if (id && !ID.test(id)) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid id.")
  }
  const since = q.since ? new Date(q.since) : null
  const until = q.until ? new Date(q.until) : null
  if ((since && isNaN(+since)) || (until && isNaN(+until))) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "since/until must be ISO dates.")
  }
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200)
  const offset = Math.max(Number(q.offset) || 0, 0)

  const knex: any = req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  const where: string[] = ["m.deleted_at is null"]
  const args: unknown[] = []
  if (item) (where.push("m.inventory_item_id = ?"), args.push(item))
  if (location) (where.push("m.location_id = ?"), args.push(location))
  if (since) (where.push("m.occurred_at >= ?"), args.push(since))
  if (until) (where.push("m.occurred_at < ?"), args.push(until))
  const filter = where.join(" and ")

  const [{ rows }, { rows: total }] = await Promise.all([
    knex.raw(
      `select m.id, m.inventory_item_id, m.location_id, sl.name as location_name, m.operation,
              m.stocked_before, m.stocked_after, m.stocked_delta,
              m.reserved_before, m.reserved_after, m.reserved_delta,
              m.occurred_at, m.cause_type, m.cause_ref, m.cause_detail
         from inventory_movement m
         left join stock_location sl on sl.id = m.location_id
        where ${filter}
        order by m.occurred_at desc, m.id desc
        limit ? offset ?`,
      [...args, limit, offset]
    ),
    knex.raw(`select count(*)::int as n from inventory_movement m where ${filter}`, args),
  ])

  const n = (v: unknown) => (v == null ? null : Number(v))
  res.json({
    movements: rows.map((r: any) => {
      const events = (r.cause_detail?.parts ?? []).flatMap((p: any) => p.events ?? [])
      const order = events.find((e: any) => e.order_display_id != null)
      return {
        id: r.id,
        inventory_item_id: r.inventory_item_id,
        location_id: r.location_id,
        location_name: r.location_name,
        operation: r.operation,
        stocked: { before: n(r.stocked_before), after: n(r.stocked_after), delta: n(r.stocked_delta) },
        reserved: { before: n(r.reserved_before), after: n(r.reserved_after), delta: n(r.reserved_delta) },
        occurred_at: r.occurred_at,
        cause: r.cause_type
          ? {
              type: r.cause_type,
              label: CAUSE_LABELS[r.cause_type as CauseType] ?? r.cause_type,
              ref: r.cause_ref,
              order_id: order?.order_id ?? null,
              order_display_id: order?.order_display_id ?? null,
              detail: r.cause_detail,
            }
          : { type: "pending", label: "Not yet explained", ref: null, order_id: null, order_display_id: null, detail: null },
      }
    }),
    count: total[0]?.n ?? 0,
    limit,
    offset,
  })
}
