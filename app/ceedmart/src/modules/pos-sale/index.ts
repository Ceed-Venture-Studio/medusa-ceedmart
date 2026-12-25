import { Module } from "@medusajs/framework/utils"
import PosSaleModuleService from "./service"

export const POS_SALE_MODULE = "pos_sale"

export default Module(POS_SALE_MODULE, {
  service: PosSaleModuleService,
})
