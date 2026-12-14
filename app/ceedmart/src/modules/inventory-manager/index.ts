import { Module } from "@medusajs/framework/utils"
import InventoryManagerModuleService from "./service"

// Inventory Manager (docs/inventory-manager-brd.md, -fsd.md, -decisions.md).
// Step 1: the stock movement log. Count sessions, snapshots and reports
// arrive in later steps.
export const INVENTORY_MANAGER_MODULE = "inventory_manager"

export default Module(INVENTORY_MANAGER_MODULE, {
  service: InventoryManagerModuleService,
})
