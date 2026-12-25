import { z } from "@medusajs/framework/zod"

// A till sale, sent in one request to POST /pos/sales.
//
// The till records every sale on the device first — online or offline —
// and sends it from a queue. So by the time this arrives the customer has
// paid and left with the goods, possibly hours ago. Everything here follows
// from that:
//   • The sale is recorded as it happened: the till's prices, its time, its
//     cashier. The server does not re-price it.
//   • A sale is never refused for stock. If the system thinks there is not
//     enough, the system is wrong — the goods physically left the shop — so
//     stock is corrected up by the shortfall first (planStockTopUps) and the
//     order is flagged for review.
//   • The same sale may arrive more than once; pos_key makes the second
//     arrival return the first order (modules/pos-sale).
//
// This file holds the request shape and the pure decisions, so they can be
// tested without a database. The route does the I/O.

const id = z.string().min(1).max(100)
const metadata = z.record(z.string(), z.unknown())

export const PosSaleItem = z.object({
  variant_id: id,
  quantity: z.number().int().positive().max(100_000),
  // Major units (naira), as the till's basket and Medusa's line items hold it.
  unit_price: z.number().min(0),
  metadata: metadata.optional(),
})

export const PosSaleBody = z.object({
  // Client-generated id (ULID). Same id, same sale.
  pos_key: z.string().regex(/^[A-Za-z0-9_-]{10,64}$/, "pos_key must be 10–64 letters, digits, _ or -"),
  device_id: z.string().min(1).max(100),
  // What the customer's receipt says, e.g. "PH1-000123".
  receipt_number: z.string().min(1).max(40),
  // When the customer paid, by the till's clock.
  sold_at: z.string().datetime({ offset: true }),
  // True when the till could not reach the server at the moment of sale.
  offline: z.boolean().default(false),
  // The user logged in at the till when it was sold. May differ from the
  // user whose session sends it later.
  sold_by: id.optional(),
  sales_channel_id: id,
  region_id: id,
  // Optional: the server falls back to a pickup option, then any option,
  // the same rule the till uses. An order needs one to be fulfilled.
  shipping_option_id: id.optional(),
  country_code: z.string().length(2).optional(),
  email: z.string().email().max(200),
  customer_id: id.nullish(),
  items: z.array(PosSaleItem).min(1).max(500),
  // The basket's own metadata (order_discount, order_comment,
  // fulfillment_mode, ...), stored on the order as the till sends it.
  metadata: metadata.optional(),
  payment: z.object({
    provider_id: id,
    // Cash handed over, for the change line on the receipt.
    cash_paid: z.number().min(0).optional(),
  }),
  // The total on the customer's receipt, so a mismatch is visible.
  receipt_total: z.number().min(0).optional(),
})

export type PosSaleBodyType = z.infer<typeof PosSaleBody>

// ── Stock ────────────────────────────────────────────────────────────────

export type VariantStock = {
  variant_id: string
  manage_inventory: boolean
  allow_backorder: boolean
  inventory_items: { inventory_item_id: string; required_quantity: number }[]
}

export type LevelStock = {
  inventory_item_id: string
  location_id: string
  /** stocked − reserved */
  available: number
}

export type StockTopUp = {
  inventory_item_id: string
  location_id: string
  /** How much to add to stocked_quantity. */
  add: number
  needed: number
  available_before: number
}

/**
 * Where the system's stock is short of what this sale took, and by how much
 * to correct it so the order can be placed.
 *
 * Mirrors how Medusa reserves: each inventory item is reserved whole at ONE
 * of the sales channel's locations, preferring a location that has enough.
 * So an item needs no correction if any one location covers it; otherwise
 * it is topped up at the location that has the most, by the difference,
 * which then becomes the location Medusa picks.
 *
 * Items whose variants don't manage inventory, or allow backorders, are
 * skipped — Medusa never checks them.
 */
export const planStockTopUps = (
  items: { variant_id: string; quantity: number }[],
  variants: VariantStock[],
  levels: LevelStock[],
  locationIds: string[]
): StockTopUp[] => {
  const byVariant = new Map(variants.map((v) => [v.variant_id, v]))
  const needed = new Map<string, number>()
  for (const item of items) {
    const v = byVariant.get(item.variant_id)
    if (!v || !v.manage_inventory || v.allow_backorder) continue
    for (const ii of v.inventory_items) {
      const qty = item.quantity * (ii.required_quantity || 1)
      needed.set(ii.inventory_item_id, (needed.get(ii.inventory_item_id) ?? 0) + qty)
    }
  }

  const locations = new Set(locationIds)
  const plan: StockTopUp[] = []
  for (const [inventoryItemId, need] of needed) {
    const here = levels.filter(
      (l) => l.inventory_item_id === inventoryItemId && locations.has(l.location_id)
    )
    if (here.some((l) => l.available >= need)) continue
    // Most stock first; ties broken by the channel's own location order so
    // the choice is stable.
    const best = [...here].sort(
      (a, b) =>
        b.available - a.available ||
        locationIds.indexOf(a.location_id) - locationIds.indexOf(b.location_id)
    )[0]
    // No level at any channel location: Medusa cannot reserve it at all.
    // The route reports that rather than inventing a level.
    if (!best) continue
    plan.push({
      inventory_item_id: inventoryItemId,
      location_id: best.location_id,
      add: need - best.available,
      needed: need,
      available_before: best.available,
    })
  }
  return plan
}

// ── The order ────────────────────────────────────────────────────────────

/** Metadata the order carries so reports can tell a till sale apart. */
export const saleMetadata = (
  body: PosSaleBodyType,
  extra: { received_by?: string; stock_top_ups?: StockTopUp[] } = {}
): Record<string, unknown> => {
  const base = { ...(body.metadata ?? {}) }
  const ceedmart =
    base.ceedmart && typeof base.ceedmart === "object" ? (base.ceedmart as Record<string, unknown>) : {}
  const fulfillmentMode = base.fulfillment_mode === "delivery" ? "delivery" : "pickup"
  return {
    ...base,
    // Merge, never replace: the ceedmart block is shared with other features
    // (partner_code, commerce_type). See the till's ceedmart-metadata.ts.
    ceedmart: {
      ...ceedmart,
      channel: "in-store",
      store_id: body.sales_channel_id,
      fulfillment: (ceedmart.fulfillment as string) ?? fulfillmentMode,
      sourcing: (ceedmart.sourcing as string) ?? "local",
    },
    ...(body.payment.cash_paid !== undefined && { cash_paid: body.payment.cash_paid }),
    pos: {
      pos_key: body.pos_key,
      device_id: body.device_id,
      receipt_number: body.receipt_number,
      sold_at: body.sold_at,
      offline: body.offline,
      ...(body.sold_by && { sold_by: body.sold_by }),
      ...(extra.received_by && { received_by: extra.received_by }),
      ...(body.receipt_total !== undefined && { receipt_total: body.receipt_total }),
      ...(extra.stock_top_ups?.length && {
        // The system had less than the till sold. Stock was corrected up
        // so the order could be placed; someone should check why.
        oversold: extra.stock_top_ups.map((t) => ({
          inventory_item_id: t.inventory_item_id,
          location_id: t.location_id,
          added: t.add,
        })),
      }),
    },
  }
}

/** Input for createOrderWorkflow, making a draft order the till's way. */
export const draftOrderInput = (
  body: PosSaleBodyType,
  currencyCode: string,
  shippingOption: { id: string; name: string } | null,
  metadataOut: Record<string, unknown>
) => ({
  status: "draft",
  is_draft_order: true,
  no_notification: true,
  region_id: body.region_id,
  sales_channel_id: body.sales_channel_id,
  currency_code: currencyCode,
  email: body.email,
  ...(body.customer_id && { customer_id: body.customer_id }),
  ...(body.country_code && {
    shipping_address: { country_code: body.country_code.toLowerCase() },
  }),
  items: body.items.map((i) => ({
    variant_id: i.variant_id,
    quantity: i.quantity,
    unit_price: i.unit_price,
    ...(i.metadata && { metadata: i.metadata }),
  })),
  ...(shippingOption && {
    shipping_methods: [
      { shipping_option_id: shippingOption.id, name: shippingOption.name, amount: 0 },
    ],
  }),
  metadata: metadataOut,
})

/** The till's rule: an option named like "pickup", else the first. */
export const pickShippingOption = <T extends { id: string; name: string }>(
  options: T[],
  requestedId?: string
): T | null => {
  if (requestedId) {
    const asked = options.find((o) => o.id === requestedId)
    if (asked) return asked
  }
  return options.find((o) => o.name.toLowerCase().includes("pickup")) ?? options[0] ?? null
}
