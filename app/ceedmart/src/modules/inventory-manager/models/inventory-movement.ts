import { model } from "@medusajs/framework/utils"

// One change to a stock level (docs/inventory-manager-decisions.md, D4/D6).
//
// Rows are written by a Postgres trigger on `inventory_level`, in the same
// transaction as the change, so every writer is caught: Medusa workflows,
// the admin, scripts and direct SQL. The application never inserts or edits
// the quantities; it only fills in the cause columns afterwards
// (lib/inventory-movements). The table is append-only in spirit.
//
// The migration is the source of truth for the table; this model mirrors it
// so the module (and its migrations) load like any other.

const InventoryMovement = model
  .define("InventoryMovement", {
    id: model.id({ prefix: "imov" }).primaryKey(),
    inventory_level_id: model.text(),
    inventory_item_id: model.text(),
    location_id: model.text(),
    /** insert | update | delete | soft_delete | restore */
    operation: model.text(),
    stocked_before: model.number().nullable(),
    stocked_after: model.number().nullable(),
    stocked_delta: model.number(),
    reserved_before: model.number().nullable(),
    reserved_after: model.number().nullable(),
    reserved_delta: model.number(),
    occurred_at: model.dateTime(),
    txid: model.text(),
    db_user: model.text(),
    /** What caused it, once attributed; see lib/inventory-movements/attribute.ts. */
    cause_type: model.text().nullable(),
    cause_ref: model.text().nullable(),
    cause_detail: model.json().nullable(),
    attributed_at: model.dateTime().nullable(),
  })

export default InventoryMovement
