import {
  PosSaleBody,
  draftOrderInput,
  pickShippingOption,
  planStockTopUps,
  saleMetadata,
  type VariantStock,
} from "./sale"

const sale = (over: Record<string, unknown> = {}) =>
  PosSaleBody.parse({
    pos_key: "01JFZ8Q3K4M5N6P7R8S9T0VWXY",
    device_id: "till-ph-1",
    receipt_number: "PH1-000123",
    sold_at: "2026-12-23T09:15:00+01:00",
    offline: true,
    sold_by: "user_cashier",
    sales_channel_id: "sc_ph",
    region_id: "reg_ng",
    email: "walkin@ceedmart.com",
    items: [{ variant_id: "variant_rice", quantity: 2, unit_price: 72000 }],
    payment: { provider_id: "pp_card_manual" },
    ...over,
  })

const rice: VariantStock = {
  variant_id: "variant_rice",
  manage_inventory: true,
  allow_backorder: false,
  inventory_items: [{ inventory_item_id: "iitem_rice", required_quantity: 1 }],
}

describe("PosSaleBody", () => {
  it("accepts a complete sale and defaults offline to false", () => {
    const s = sale({ offline: undefined })
    expect(s.offline).toBe(false)
    expect(s.items[0].quantity).toBe(2)
  })

  it("refuses a pos_key that could not be a till id", () => {
    expect(() => sale({ pos_key: "short" })).toThrow()
    expect(() => sale({ pos_key: "has spaces in it ok" })).toThrow()
  })

  it("refuses an empty basket, a zero quantity and a negative price", () => {
    expect(() => sale({ items: [] })).toThrow()
    expect(() => sale({ items: [{ variant_id: "v", quantity: 0, unit_price: 1 }] })).toThrow()
    expect(() => sale({ items: [{ variant_id: "v", quantity: 1, unit_price: -5 }] })).toThrow()
  })

  it("needs a payment method", () => {
    expect(() => sale({ payment: {} })).toThrow()
  })
})

describe("planStockTopUps", () => {
  const items = [{ variant_id: "variant_rice", quantity: 3 }]

  it("changes nothing when one location covers the sale", () => {
    const plan = planStockTopUps(
      items,
      [rice],
      [
        { inventory_item_id: "iitem_rice", location_id: "sloc_a", available: 1 },
        { inventory_item_id: "iitem_rice", location_id: "sloc_b", available: 3 },
      ],
      ["sloc_a", "sloc_b"]
    )
    expect(plan).toEqual([])
  })

  it("tops up at the location with the most, by the shortfall", () => {
    const plan = planStockTopUps(
      items,
      [rice],
      [
        { inventory_item_id: "iitem_rice", location_id: "sloc_a", available: 1 },
        { inventory_item_id: "iitem_rice", location_id: "sloc_b", available: 2 },
      ],
      ["sloc_a", "sloc_b"]
    )
    expect(plan).toEqual([
      {
        inventory_item_id: "iitem_rice",
        location_id: "sloc_b",
        add: 1,
        needed: 3,
        available_before: 2,
      },
    ])
  })

  it("brings negative availability back up to exactly what was sold", () => {
    const plan = planStockTopUps(
      items,
      [rice],
      [{ inventory_item_id: "iitem_rice", location_id: "sloc_a", available: -2 }],
      ["sloc_a"]
    )
    expect(plan[0].add).toBe(5)
  })

  it("adds up the same item across lines and kits", () => {
    const kit: VariantStock = {
      variant_id: "variant_kit",
      manage_inventory: true,
      allow_backorder: false,
      inventory_items: [{ inventory_item_id: "iitem_rice", required_quantity: 2 }],
    }
    const plan = planStockTopUps(
      [
        { variant_id: "variant_rice", quantity: 1 },
        { variant_id: "variant_kit", quantity: 2 },
      ],
      [rice, kit],
      [{ inventory_item_id: "iitem_rice", location_id: "sloc_a", available: 4 }],
      ["sloc_a"]
    )
    expect(plan[0]).toMatchObject({ needed: 5, add: 1 })
  })

  it("ignores untracked and backorderable variants, and other channels' locations", () => {
    const plan = planStockTopUps(
      [
        { variant_id: "variant_service", quantity: 9 },
        { variant_id: "variant_preorder", quantity: 9 },
        { variant_id: "variant_rice", quantity: 1 },
      ],
      [
        { ...rice, variant_id: "variant_service", manage_inventory: false },
        { ...rice, variant_id: "variant_preorder", allow_backorder: true },
        rice,
      ],
      [
        { inventory_item_id: "iitem_rice", location_id: "sloc_lagos", available: 50 },
        { inventory_item_id: "iitem_rice", location_id: "sloc_ph", available: 0 },
      ],
      ["sloc_ph"]
    )
    expect(plan).toEqual([
      expect.objectContaining({ location_id: "sloc_ph", needed: 1, add: 1 }),
    ])
  })

  it("leaves an item with no level at the channel's locations to fail loudly", () => {
    expect(planStockTopUps(items, [rice], [], ["sloc_a"])).toEqual([])
  })
})

describe("saleMetadata", () => {
  it("keeps the basket's metadata and other ceedmart keys, and tags the sale", () => {
    const meta = saleMetadata(
      sale({
        metadata: {
          order_comment: "deliver to gate",
          fulfillment_mode: "delivery",
          ceedmart: { partner_code: "AB12" },
        },
        payment: { provider_id: "pp_cash_manual", cash_paid: 150000 },
        receipt_total: 144000,
      }),
      { received_by: "user_manager" }
    )
    expect(meta).toMatchObject({
      order_comment: "deliver to gate",
      cash_paid: 150000,
      ceedmart: {
        partner_code: "AB12",
        channel: "in-store",
        store_id: "sc_ph",
        fulfillment: "delivery",
        sourcing: "local",
      },
      pos: {
        pos_key: "01JFZ8Q3K4M5N6P7R8S9T0VWXY",
        receipt_number: "PH1-000123",
        offline: true,
        sold_by: "user_cashier",
        received_by: "user_manager",
        receipt_total: 144000,
      },
    })
    expect((meta.pos as any).oversold).toBeUndefined()
  })

  it("records stock corrections as oversold", () => {
    const meta = saleMetadata(sale(), {
      stock_top_ups: [
        { inventory_item_id: "iitem_rice", location_id: "sloc_ph", add: 1, needed: 2, available_before: 1 },
      ],
    })
    expect((meta.pos as any).oversold).toEqual([
      { inventory_item_id: "iitem_rice", location_id: "sloc_ph", added: 1 },
    ])
  })
})

describe("draftOrderInput", () => {
  it("builds a draft order with the till's prices and a zero-cost shipping method", () => {
    const input = draftOrderInput(
      sale({ customer_id: "cus_1", country_code: "NG" }),
      "ngn",
      { id: "so_pickup", name: "Store pickup" },
      { a: 1 }
    )
    expect(input).toMatchObject({
      status: "draft",
      is_draft_order: true,
      no_notification: true,
      currency_code: "ngn",
      customer_id: "cus_1",
      shipping_address: { country_code: "ng" },
      items: [{ variant_id: "variant_rice", quantity: 2, unit_price: 72000 }],
      shipping_methods: [{ shipping_option_id: "so_pickup", name: "Store pickup", amount: 0 }],
      metadata: { a: 1 },
    })
  })
})

describe("pickShippingOption", () => {
  const options = [
    { id: "so_std", name: "Standard delivery" },
    { id: "so_pick", name: "Store Pickup" },
  ]
  it("uses the requested option, else pickup, else the first", () => {
    expect(pickShippingOption(options, "so_std")?.id).toBe("so_std")
    expect(pickShippingOption(options)?.id).toBe("so_pick")
    expect(pickShippingOption([options[0]])?.id).toBe("so_std")
    expect(pickShippingOption([])).toBeNull()
  })
})
