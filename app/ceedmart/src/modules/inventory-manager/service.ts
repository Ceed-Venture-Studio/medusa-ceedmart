import { MedusaService } from "@medusajs/framework/utils"
import InventoryMovement from "./models/inventory-movement"

export default class InventoryManagerModuleService extends MedusaService({
  InventoryMovement,
}) {}
