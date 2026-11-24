import { MedusaService } from "@medusajs/framework/utils"
import InventoryMovement from "./models/inventory-movement"
import StockCount from "./models/stock-count"
import StockCountRow from "./models/stock-count-row"
import StockSnapshot from "./models/stock-snapshot"
import StockSnapshotRow from "./models/stock-snapshot-row"

export default class InventoryManagerModuleService extends MedusaService({
  InventoryMovement,
  StockSnapshot,
  StockSnapshotRow,
  StockCount,
  StockCountRow,
}) {}
