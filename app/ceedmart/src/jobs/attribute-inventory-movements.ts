import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { BATCH, runAttribution } from "../lib/inventory-movements/load"

// Labels new stock movements with what caused them (sale, reservation,
// return, transfer, or manual/unexplained). See lib/inventory-movements.
// Several API instances may run this at once; an advisory lock lets one
// through and the others skip.

export default async function attributeInventoryMovementsJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    // Drain the backlog a batch at a time (bounded, so one run stays short).
    for (let i = 0; i < 10; i++) {
      const run = await runAttribution(container)
      if (run.skipped) return
      if (run.attributed + run.unattributed) {
        logger.info(`[inventory-movements] attributed ${run.attributed}, unexplained ${run.unattributed}`)
      }
      if (run.attributed + run.unattributed < BATCH) return
    }
  } catch (err: any) {
    logger.error(`[inventory-movements] attribution failed: ${err?.message ?? err}`)
  }
}

export const config = {
  name: "attribute-inventory-movements",
  schedule: "*/5 * * * *",
}
