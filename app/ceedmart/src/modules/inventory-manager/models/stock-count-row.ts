import { model } from "@medusajs/framework/utils"

// One line of a count: an inventory item (variant) and what was found.
// Blank is "not counted", never an implicit zero; an explicit zero is a
// count; "not present" needs a reason (FSD §11). `expected_quantity` is
// copied from the snapshot and withheld from counters while the count is
// blind and in draft (D5). `variance` is set once, at submission.

const StockCountRow = model
  .define("StockCountRow", {
    id: model.id({ prefix: "icrow" }).primaryKey(),
    count_id: model.text(),
    snapshot_row_id: model.text(),
    inventory_item_id: model.text(),
    variant_id: model.text().nullable(),
    product_id: model.text().nullable(),
    product_title: model.text().nullable(),
    variant_title: model.text().nullable(),
    sku: model.text().nullable(),
    barcode: model.text().nullable(),
    expected_quantity: model.number(),
    status: model.text(),
    counted_quantity: model.number().nullable(),
    variance: model.number().nullable(),
    reason_code: model.text().nullable(),
    note: model.text().nullable(),
    entry_method: model.text().nullable(),
    counted_by: model.text().nullable(),
    counted_by_label: model.text().nullable(),
    counted_at: model.dateTime().nullable(),
    locked: model.boolean().default(false),
    carried_from_row_id: model.text().nullable(),
  })

export default StockCountRow
