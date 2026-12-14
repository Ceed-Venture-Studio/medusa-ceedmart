import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/medusa"
import { fulfillOrderNow } from "../lib/pos/fulfill"
import { isTillSale } from "../lib/stock-on-sale"
import { planStockLinesForOrder } from "../lib/stock-on-sale/runtime"

// Take stock off the shelf count the moment an order is placed (D19 in
// docs/inventory-manager-decisions.md).
//
// Placing an order only reserves stock; a fulfilment is what reduces
// stocked_quantity. Ceedmart does not use reservations, so every placed order
// is fulfilled straight away and reserved stays at zero. Web orders only
// exist once paid, so nothing unpaid is deducted. "Fulfilled" therefore means
// "out of stock", not "packed"; Shipped and Delivered still track dispatch.
//
// Skipped:
//   • Till sales — the till fulfils after taking payment, in
//     /pos/orders/:id/record-payment.
//   • Pre-order, custom-build and auction lines — not on a shelf yet
//     (lib/stock-on-sale).
//
// Never blocks the order: a failure is logged and the order stays reserved,
// which scripts/backfill-fulfillments.ts closes out later. Redelivery is
// harmless — fulfillOrderNow only fulfils what is still outstanding.

export default async function fulfilOnSale({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const orderId = event.data?.id
  if (!orderId) return

  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "order",
      fields: [
        "id",
        "display_id",
        "metadata",
        "items.id",
        "items.variant_id",
        "items.product_id",
      ],
      filters: { id: orderId },
    })
    const order = (data as any[])[0]
    if (!order || isTillSale(order.metadata)) return

    const plan = await planStockLinesForOrder(container, order.items ?? [])
    if (!plan.fulfil.length) return

    const result = await fulfillOrderNow(container, order.id, {
      excludeLineItemIds: plan.skip.map((s) => s.id),
    })
    const ref = order.display_id ? `#${order.display_id}` : order.id
    if (result.fulfilled) {
      logger.info(
        `[fulfil-on-sale] ${ref}: ${result.items.length} line(s) out of stock` +
          (plan.skip.length ? `, ${plan.skip.length} left (not shelf stock)` : "")
      )
    } else {
      logger.warn(`[fulfil-on-sale] ${ref} not fulfilled: ${result.reason}`)
    }
  } catch (err: any) {
    logger.error(
      `[fulfil-on-sale] order ${orderId} left reserved: ${err?.message ?? err}`
    )
  }
}

export const config: SubscriberConfig = {
  event: "order.placed",
  context: { subscriberId: "ceedmart-fulfil-on-sale" },
}
