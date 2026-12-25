import { model } from "@medusajs/framework/utils"

// One attempt at counting a location against a pinned snapshot (FSD §3B).
// draft → submitted → approved | rejected | recount_requested; draft →
// cancelled. A recount is a new attempt (parent_id → the attempt it
// replaces, root_id → the first), so every submission is preserved.
// Status rules: lib/inventory-manager/rules.ts.

const StockCount = model
  .define("StockCount", {
    id: model.id({ prefix: "icnt" }).primaryKey(),
    location_id: model.text(),
    snapshot_id: model.text(),
    title: model.text().nullable(),
    scope: model.json(),
    blind: model.boolean().default(true),
    status: model.text(),
    attempt: model.number().default(1),
    parent_id: model.text().nullable(),
    root_id: model.text(),
    created_by: model.text().nullable(),
    created_by_label: model.text().nullable(),
    submitted_at: model.dateTime().nullable(),
    submitted_by: model.text().nullable(),
    submitted_by_label: model.text().nullable(),
    reviewed_at: model.dateTime().nullable(),
    reviewed_by: model.text().nullable(),
    reviewed_by_label: model.text().nullable(),
    review_reason_code: model.text().nullable(),
    review_note: model.text().nullable(),
  })

export default StockCount
