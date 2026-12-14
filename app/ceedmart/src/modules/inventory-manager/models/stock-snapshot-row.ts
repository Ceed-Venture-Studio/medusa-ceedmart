import { model } from "@medusajs/framework/utils"

// One inventory item's expected stock in a snapshot, with the product
// details copied so later catalogue edits never change a past count.
// One variant = one inventory item = one counted line (D3, D18).

const StockSnapshotRow = model
  .define("StockSnapshotRow", {
    id: model.id({ prefix: "isrow" }).primaryKey(),
    snapshot_id: model.text(),
    inventory_item_id: model.text(),
    variant_id: model.text().nullable(),
    product_id: model.text().nullable(),
    product_title: model.text().nullable(),
    variant_title: model.text().nullable(),
    sku: model.text().nullable(),
    barcode: model.text().nullable(),
    category_ids: model.json().nullable(),
    stocked_quantity: model.number(),
    reserved_quantity: model.number(),
  })

export default StockSnapshotRow
