import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  convertDraftOrderWorkflow,
  createOrderWorkflow,
} from "@medusajs/core-flows"
import type {
  IInventoryService,
  ILockingModule,
  Logger,
  MedusaContainer,
} from "@medusajs/framework/types"
import { POS_SALE_MODULE } from "../../../modules/pos-sale"
import type PosSaleModuleService from "../../../modules/pos-sale/service"
import {
  PosSaleBody,
  type PosSaleBodyType,
  type StockTopUp,
  type VariantStock,
  draftOrderInput,
  pickShippingOption,
  planStockTopUps,
  saleMetadata,
} from "../../../lib/pos/sale"
import { capturePosPayment } from "../../../lib/pos/capture-payment"

// POST /pos/sales — record one till sale, whole, in one request.
//
// Replaces the till's six-call checkout (create draft, sync lines, convert,
// record payment, fulfil, mark delivered), which could stop half way on a
// dropped connection and leave an order unpaid, or paid twice over on a
// retry (#1600). Tills from 0.6 queue every sale on the device and send it
// here, online or offline. The rules this follows are in lib/pos/sale.ts.
//
// Safe to send again:
//   • first send   → order created, paid, fulfilled; 200
//   • resend, done → the same order; 200 with already_recorded: true
//   • resend while the first is still running → 409; the till retries later
//   • resend after a failure → finishes the order the first attempt made
//     (if it got that far) rather than making another
//
// Status codes the till acts on: 400 = this sale can never be accepted as
// sent (show it under "Needs attention"); 401 = log in again, keep it
// queued; 409 and 5xx = try again later.

const num = (v: unknown): number => {
  if (typeof v === "number") return v
  if (typeof v === "string") return Number(v) || 0
  if (v && typeof v === "object") {
    // A BigNumber: valueOf() gives the number; raw values carry `value`.
    const n = Number(v)
    if (Number.isFinite(n)) return n
    if ("value" in (v as any)) return Number((v as any).value) || 0
  }
  return 0
}

/**
 * Raise stock where the system holds less than the till sold, so Medusa
 * will place the order. Returns what was changed, for the order and log.
 */
const correctShortStock = async (
  scope: MedusaContainer,
  body: PosSaleBodyType
): Promise<StockTopUp[]> => {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)
  const inventory = scope.resolve<IInventoryService>(Modules.INVENTORY)
  const locking = scope.resolve<ILockingModule>(Modules.LOCKING)
  const logger = scope.resolve<Logger>(ContainerRegistrationKeys.LOGGER)

  const variantIds = [...new Set(body.items.map((i) => i.variant_id))]
  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "manage_inventory",
      "allow_backorder",
      "inventory_items.inventory_item_id",
      "inventory_items.required_quantity",
    ],
    filters: { id: variantIds },
  })
  const stock: VariantStock[] = (variants as any[]).map((v) => ({
    variant_id: v.id,
    manage_inventory: !!v.manage_inventory,
    allow_backorder: !!v.allow_backorder,
    inventory_items: (v.inventory_items ?? []).map((ii: any) => ({
      inventory_item_id: ii.inventory_item_id,
      required_quantity: num(ii.required_quantity) || 1,
    })),
  }))
  const inventoryItemIds = [
    ...new Set(stock.flatMap((v) => v.inventory_items.map((ii) => ii.inventory_item_id))),
  ]
  if (!inventoryItemIds.length) return []

  const { data: channels } = await query.graph({
    entity: "sales_channel",
    fields: ["id", "stock_locations.id"],
    filters: { id: body.sales_channel_id },
  })
  const locationIds: string[] = ((channels as any[])[0]?.stock_locations ?? []).map(
    (l: any) => l.id
  )
  if (!locationIds.length) return []

  return await locking.execute(inventoryItemIds, async () => {
    const levels = await inventory.listInventoryLevels({
      inventory_item_id: inventoryItemIds,
      location_id: locationIds,
    })
    const plan = planStockTopUps(
      body.items,
      stock,
      levels.map((l: any) => ({
        inventory_item_id: l.inventory_item_id,
        location_id: l.location_id,
        available: num(l.stocked_quantity) - num(l.reserved_quantity),
      })),
      locationIds
    )
    if (!plan.length) return []
    await inventory.adjustInventory(
      plan.map((t) => ({
        inventoryItemId: t.inventory_item_id,
        locationId: t.location_id,
        adjustment: t.add,
      }))
    )
    for (const t of plan) {
      logger.warn(
        `[pos] sale ${body.pos_key} (${body.receipt_number}): stock of ${t.inventory_item_id} at ${t.location_id} was ${t.available_before}, sale needed ${t.needed}; added ${t.add}`
      )
    }
    return plan
  })
}

const orderSummary = async (scope: MedusaContainer, orderId: string) => {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "display_id", "status", "is_draft_order", "total", "payment_status", "metadata"],
    filters: { id: orderId },
  })
  return (data as any[])[0] ?? null
}

export const POST = async (
  req: AuthenticatedMedusaRequest<PosSaleBodyType>,
  res: MedusaResponse
) => {
  const parsed = PosSaleBody.safeParse(req.body ?? {})
  if (!parsed.success) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")
    )
  }
  const body = parsed.data
  const actorId = req.auth_context.actor_id
  const scope = req.scope
  const posSales = scope.resolve<PosSaleModuleService>(POS_SALE_MODULE)
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)

  const claim = await posSales.claim(body.pos_key, body.device_id)
  if (!claim.claimed) {
    if (claim.row.status === "done" && claim.row.order_id) {
      const order = await orderSummary(scope, claim.row.order_id)
      return res.json({
        ok: true,
        already_recorded: true,
        pos_key: body.pos_key,
        order_id: claim.row.order_id,
        display_id: order?.display_id ?? null,
      })
    }
    throw new MedusaError(
      MedusaError.Types.CONFLICT,
      `Sale ${body.pos_key} is being recorded by another request; try again shortly`
    )
  }

  try {
    let orderId = claim.row.order_id
    let topUps: StockTopUp[] = []

    if (!orderId) {
      const [{ data: regions }, { data: options }] = await Promise.all([
        query.graph({
          entity: "region",
          fields: ["id", "currency_code"],
          filters: { id: body.region_id },
        }),
        query.graph({ entity: "shipping_option", fields: ["id", "name"] }),
      ])
      const region = (regions as any[])[0]
      if (!region) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, `Region ${body.region_id} not found`)
      }
      const shippingOption = pickShippingOption(options as any[], body.shipping_option_id)

      topUps = await correctShortStock(scope, body)

      const { result: draft } = await createOrderWorkflow(scope).run({
        input: draftOrderInput(
          body,
          region.currency_code,
          shippingOption,
          saleMetadata(body, { received_by: actorId, stock_top_ups: topUps })
        ) as any,
      })
      orderId = (draft as any).id as string
      // Before anything else can fail: a retry must find this order.
      await posSales.setOrder(body.pos_key, orderId)
    }

    const current = await orderSummary(scope, orderId)
    if (!current) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, `Order ${orderId} not found`)
    }
    if (current.is_draft_order || current.status === "draft") {
      // On a retry, stock may have moved since the first attempt.
      if (!topUps.length) topUps = await correctShortStock(scope, body)
      await convertDraftOrderWorkflow(scope).run({ input: { id: orderId } })
    }

    const payment = await capturePosPayment(scope, orderId, body.payment.provider_id, actorId)
    await posSales.finish(body.pos_key)

    const order = await orderSummary(scope, orderId)
    res.json({
      ok: true,
      already_recorded: false,
      pos_key: body.pos_key,
      order_id: orderId,
      display_id: order?.display_id ?? null,
      total: order ? num(order.total) : null,
      payment_captured: true,
      provider_id: payment.provider_id,
      fulfilled: payment.fulfilled,
      fulfillment_error: payment.fulfillment_error,
      oversold: topUps.map((t) => ({
        inventory_item_id: t.inventory_item_id,
        location_id: t.location_id,
        added: t.add,
      })),
    })
  } catch (err: any) {
    await posSales.fail(body.pos_key, err?.message ?? String(err)).catch(() => undefined)
    throw err
  }
}
