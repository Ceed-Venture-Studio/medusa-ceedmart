import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  capturePaymentWorkflow,
  createOrderPaymentCollectionWorkflow,
  createPaymentSessionsWorkflow,
  markOrderFulfillmentAsDeliveredWorkflow,
} from "@medusajs/core-flows"
import type {
  IPaymentModuleService,
  Logger,
  MedusaContainer,
} from "@medusajs/framework/types"
import { fulfillOrderNow } from "./fulfill"
import { planStockLinesForOrder } from "../stock-on-sale/runtime"

// Take payment for a till order against the method the cashier chose, then
// fulfil it. Shared by POST /pos/orders/:id/record-payment (the old
// six-call checkout) and POST /pos/sales (one call per sale).
//
// Why not the stock mark-as-paid route: Medusa's markPaymentCollectionAsPaid
// workflow hardcodes provider_id to "pp_system_default", so every till
// payment would collapse into one provider and we would lose cash vs card
// vs transfer reporting. So we drive the lifecycle ourselves:
//   1. Find-or-create the order's payment collection.
//   2. Create a payment session with the requested provider_id.
//   3. Authorize it (manual providers return AUTHORIZED immediately).
//   4. Capture the full collection amount.
//   5. Fulfil, because at a till the goods have already gone (fulfill.ts),
//      except pre-order, custom-build and auction lines (lib/stock-on-sale),
//      and mark the fulfilments delivered: the customer has them.

export type FulfillOutcome = {
  fulfilled: boolean
  fulfillment_ids: string[]
  fulfillment_error: string | null
}

export type CaptureOutcome = FulfillOutcome & {
  already_captured: boolean
  payment_id: string | null
  provider_id: string
}

// Fulfil, but never at the cost of the sale.
//
// The money is captured by the time this runs. If fulfilling throws — a
// missing stock location, a shipping profile mismatch — the cashier must
// NOT see a failed request: they would retry and try to charge the customer
// a second time for goods already handed over. So this is best-effort, and
// the outcome is reported in the response body rather than as a status
// code. An unfulfilled order is a stock discrepancy someone can fix later;
// a double charge is a refund and an apology.
// The customer leaves with the goods, so a till fulfilment is also marked
// delivered. The till used to do that itself after creating a second
// fulfilment of its own, which always failed once the server fulfilled
// first — so till sales stopped at "fulfilled" (797 of 804 in-store orders
// between 8 Sep and 19 Nov 2026).
const markDeliveredBestEffort = async (container: MedusaContainer, orderId: string) => {
  const logger = container.resolve<Logger>(ContainerRegistrationKeys.LOGGER)
  let pending: any[] = []
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "order",
      fields: ["id", "fulfillments.id", "fulfillments.delivered_at", "fulfillments.canceled_at"],
      filters: { id: orderId },
    })
    pending = ((data as any[])[0]?.fulfillments ?? []).filter(
      (f: any) => !f.delivered_at && !f.canceled_at
    )
  } catch (err: any) {
    logger.warn(`[pos] order ${orderId} fulfilments not read for delivery: ${err?.message ?? err}`)
  }
  for (const f of pending) {
    try {
      await markOrderFulfillmentAsDeliveredWorkflow(container).run({
        input: { orderId, fulfillmentId: f.id },
      })
    } catch (err: any) {
      logger.warn(`[pos] order ${orderId} fulfilment ${f.id} not marked delivered: ${err?.message ?? err}`)
    }
  }
}

// Fulfil, but never at the cost of the sale.
//
// The money is captured by the time this runs. If fulfilling throws — a
// missing stock location, a shipping profile mismatch — the cashier must
// NOT see a failed request: they would retry and try to charge the customer
// a second time for goods already handed over. So this is best-effort, and
// the outcome is reported in the response body rather than as a status
// code. An unfulfilled order is a stock discrepancy someone can fix later;
// a double charge is a refund and an apology.
export const fulfilBestEffort = async (
  container: MedusaContainer,
  orderId: string,
  createdBy?: string
): Promise<FulfillOutcome> => {
  const logger = container.resolve<Logger>(ContainerRegistrationKeys.LOGGER)
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "order",
      fields: ["id", "items.id", "items.variant_id", "items.product_id"],
      filters: { id: orderId },
    })
    // A pre-order rung up at the till is flown in later: leave it reserved
    // rather than push the shelf count below zero (lib/stock-on-sale).
    const plan = await planStockLinesForOrder(container, (data as any[])[0]?.items ?? [])
    const result = await fulfillOrderNow(container, orderId, {
      createdBy,
      excludeLineItemIds: plan.skip.map((s) => s.id),
    })
    if (!result.fulfilled) {
      logger.warn(`[pos] order ${orderId} paid but not fulfilled: ${result.reason}`)
    }
    await markDeliveredBestEffort(container, orderId)
    return {
      fulfilled: result.fulfilled,
      fulfillment_ids: result.fulfillment_ids,
      fulfillment_error: result.fulfilled ? null : result.reason ?? null,
    }
  } catch (err: any) {
    const message = err?.message ?? String(err)
    logger.error(`[pos] order ${orderId} was paid but could not be fulfilled: ${message}`)
    return { fulfilled: false, fulfillment_ids: [], fulfillment_error: message }
  }
}

/**
 * Capture payment for the order with `providerId`, then fulfil.
 *
 * Idempotent: an order already captured is not charged again, but is still
 * fulfilled — that is the path a retrying till takes, and fulfillOrderNow
 * subtracts what is already fulfilled, so a sale that was paid but left
 * unfulfilled gets repaired instead of stuck behind an early return.
 */
export const capturePosPayment = async (
  container: MedusaContainer,
  orderId: string,
  providerId: string,
  actorId?: string
): Promise<CaptureOutcome> => {
  if (!providerId) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "provider_id is required")
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const paymentModule = container.resolve<IPaymentModuleService>(Modules.PAYMENT)

  const { data: orderRows } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "total",
      "currency_code",
      "payment_status",
      "payment_collections.id",
      "payment_collections.amount",
      "payment_collections.status",
      "payment_collections.payment_sessions.id",
      "payment_collections.payment_sessions.provider_id",
      "payment_collections.payment_sessions.status",
    ],
    filters: { id: orderId },
  })
  const order = (orderRows as any[])[0]
  if (!order) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Order ${orderId} not found`)
  }

  // `payment_status` is computed and query.graph does not return it, so on
  // its own this check never fired: a retry fell through, re-authorised the
  // same session and only Medusa's re-use of the existing payment stopped a
  // second charge. A completed collection is the reliable signal.
  const alreadyPaid =
    order.payment_status === "captured" ||
    (order.payment_collections ?? []).some((pc: any) => pc?.status === "completed")
  if (alreadyPaid) {
    return {
      already_captured: true,
      payment_id: null,
      provider_id: providerId,
      ...(await fulfilBestEffort(container, orderId, actorId)),
    }
  }

  let paymentCollection: {
    id: string
    amount: any
    payment_sessions?: Array<{ id: string; provider_id: string; status: string }>
  }
  const existing = order.payment_collections?.[0]
  if (existing) {
    paymentCollection = existing
  } else {
    const { result: created } = await createOrderPaymentCollectionWorkflow(
      container
    ).run({
      input: { order_id: order.id, amount: Number(order.total) },
    })
    // The workflow returns a LIST of collections (one here). Reading `.id`
    // off the list gave undefined and the session step failed (bb145e8f6f).
    // A draft order converted without an edit — which is every order POST
    // /pos/sales makes — has no collection yet, so it always takes this path.
    const first = Array.isArray(created) ? created[0] : created
    if (!(first as any)?.id) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `Could not create a payment collection for order ${order.id}`
      )
    }
    paymentCollection = first as any
  }

  // Reuse a live session for the same provider; otherwise create one.
  // createPaymentSessionsWorkflow deletes other sessions on the collection.
  const reusable = paymentCollection.payment_sessions?.find(
    (s) => s.provider_id === providerId && (s.status === "pending" || s.status === "authorized")
  )
  let sessionId: string
  if (reusable) {
    sessionId = reusable.id
  } else {
    const { result: session } = await createPaymentSessionsWorkflow(container).run({
      input: {
        payment_collection_id: paymentCollection.id,
        provider_id: providerId,
        data: {},
        context: {},
      },
    })
    sessionId = (session as any).id
  }

  const payment = await paymentModule.authorizePaymentSession(sessionId, {})
  if (!payment?.id) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      `Authorize did not return a payment id for session ${sessionId}`
    )
  }

  await capturePaymentWorkflow(container).run({
    input: {
      payment_id: payment.id,
      captured_by: actorId,
      amount: paymentCollection.amount,
    },
  })

  return {
    already_captured: false,
    payment_id: payment.id,
    provider_id: providerId,
    ...(await fulfilBestEffort(container, orderId, actorId)),
  }
}
