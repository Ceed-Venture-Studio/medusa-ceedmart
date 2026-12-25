import { model } from "@medusajs/framework/utils"

// Expected stock at one location, frozen at one moment (FSD §3A, D3).
// Taken in a single repeatable-read transaction straight from Medusa's
// inventory levels, so every row reflects the same instant. Never edited:
// a count is always compared with the snapshot it was started against,
// however much trading happens afterwards (FSD scenario 7, D10).
//
// `db_snapshot` is the Postgres transaction snapshot it was read in. A
// movement-log row whose transaction is not visible in it happened after
// the snapshot, which is how "what moved since" is answered exactly.
// Migration20261124120000 is the source of truth for the table.

const StockSnapshot = model
  .define("StockSnapshot", {
    id: model.id({ prefix: "isnap" }).primaryKey(),
    location_id: model.text(),
    location_name: model.text().nullable(),
    taken_at: model.dateTime(),
    db_snapshot: model.text(),
    item_count: model.number(),
    total_stocked: model.number(),
    total_reserved: model.number(),
    created_by: model.text().nullable(),
    created_by_label: model.text().nullable(),
    note: model.text().nullable(),
  })

export default StockSnapshot
