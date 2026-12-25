import {
  CatalogProduct,
  CatalogVariant,
  CartLine,
  filterAndSort,
  linesFor,
  spellingsOf,
  categoryIdsNamedBy,
  matchCategoryIds,
  stem,
  matchVariant,
  plainText,
  purchasable,
  refusal,
  hasWord,
  preferTitleMatches,
  relevance,
  searchWords,
  sizeLabel,
  toSmartaiCart,
  toSmartaiProduct,
} from "./shape"

const variant = (over: Partial<CatalogVariant> = {}): CatalogVariant => ({
  id: "variant_1",
  manage_inventory: true,
  allow_backorder: false,
  option_values: ["1 Piece"],
  price: 700,
  stock: 10,
  available_here: true,
  commerce_type: "standard",
  policy_active: true,
  ...over,
})

const product = (variants: CatalogVariant[], over: Partial<CatalogProduct> = {}): CatalogProduct => ({
  id: "prod_1",
  title: "Clappa Tomato Paste",
  handle: "clappa-tomato-paste",
  thumbnail: "https://img/1.jpg",
  description: "<p>Rich <b>tomato</b> paste &amp; more</p>",
  category: "Cans & Paste",
  variants,
  ...over,
})

describe("sizes", () => {
  it("labels by option values and drops Medusa's default option", () => {
    expect(sizeLabel({ option_values: ["1 Carton(20 Pieces)"] })).toBe("1 Carton(20 Pieces)")
    expect(sizeLabel({ option_values: ["Black", "128GB"] })).toBe("Black / 128GB")
    expect(sizeLabel({ option_values: ["Default option"] })).toBe("")
  })

  it("matches exactly, then loosely, never fuzzily", () => {
    const p = product([
      variant({ id: "v_piece", option_values: ["1 Piece"] }),
      variant({ id: "v_carton", option_values: ["1 Carton(20 Pieces)"] }),
    ])
    expect(matchVariant(p, "1 Carton(20 Pieces)")).toEqual({ variant: p.variants[1] })
    expect(matchVariant(p, "1 carton ( 20 pieces )")).toEqual({ variant: p.variants[1] })
    expect((matchVariant(p, "carton") as any).error.code).toBe("bad_size")
    expect((matchVariant(p, undefined) as any).error.message).toContain("1 Piece — ₦700, 1 Carton(20 Pieces) — ₦700")
  })

  it("ignores size for a single-variant product", () => {
    const p = product([variant({ option_values: ["Default option"] })])
    expect(matchVariant(p, "anything")).toEqual({ variant: p.variants[0] })
  })
})

describe("purchasable / refusal", () => {
  it("uses the storefront stock rule", () => {
    expect(purchasable(variant({ stock: 0 }))).toBe(false)
    expect(purchasable(variant({ stock: 0, allow_backorder: true }))).toBe(true)
    expect(purchasable(variant({ stock: null, manage_inventory: false }))).toBe(true)
  })

  it("leaves out pre-orders, auctions, unpriced and not-here variants", () => {
    expect(purchasable(variant({ commerce_type: "preorder" }))).toBe(false)
    expect(purchasable(variant({ policy_active: false }))).toBe(false)
    expect(purchasable(variant({ available_here: false }))).toBe(false)
    expect(purchasable(variant({ price: null }))).toBe(false)
  })

  it("explains each refusal for a shopper", () => {
    const p = product([variant()])
    expect(refusal(p, variant({ commerce_type: "auction" }), 1, "Rivers")?.code).toBe("not_purchasable")
    expect(refusal(p, variant({ available_here: false }), 1, "Rivers")?.message).toBe(
      "Clappa Tomato Paste is not available in Rivers."
    )
    expect(refusal(p, variant({ stock: 0 }), 1, "Rivers")?.code).toBe("out_of_stock")
    const short = refusal(p, variant({ stock: 3 }), 5, "Rivers")
    expect(short).toEqual({ code: "insufficient_stock", message: "Only 3 of Clappa Tomato Paste are available in Rivers." })
    expect(refusal(p, variant({ stock: 5 }), 5, "Rivers")).toBeNull()
  })
})

describe("toSmartaiProduct", () => {
  it("prices at the cheapest purchasable variant and lists only those sizes", () => {
    const p = product([
      variant({ id: "a", option_values: ["1 Can"], price: 700 }),
      variant({ id: "b", option_values: ["6 Cans"], price: 4000 }),
      variant({ id: "c", option_values: ["1 Carton"], price: 300, stock: 0 }),
    ])
    expect(toSmartaiProduct(p, "https://ceedmart.com")).toEqual({
      product_id: "prod_1",
      name: "Clappa Tomato Paste",
      price: 700,
      currency: "NGN",
      category: "Cans & Paste",
      image_url: "https://img/1.jpg",
      available_sizes: ["1 Can — ₦700", "6 Cans — ₦4,000"],
      in_stock: true,
      product_url: "https://ceedmart.com/ng/products/clappa-tomato-paste",
      description: "Rich tomato paste & more",
    })
  })

  it("gives single-variant products no sizes, and drops products with nothing to buy", () => {
    expect(toSmartaiProduct(product([variant({ option_values: ["Default option"] })]), null)?.available_sizes).toEqual([])
    expect(toSmartaiProduct(product([variant({ stock: 0 })]), null)).toBeNull()
  })

  it("trims descriptions to 500 characters at a word", () => {
    const long = plainText("word ".repeat(200))!
    expect(long.length).toBeLessThanOrEqual(500)
    expect(long.endsWith("…")).toBe(true)
  })
})

describe("search helpers", () => {
  it("keeps meaningful words only", () => {
    expect(searchWords("a 5 kVA inverter for the shop")).toEqual(["kva", "inverter", "shop"])
    expect(searchWords("50kg rice")).toEqual(["50kg", "rice"])
  })

  it("drops filler and prices from a shopper's sentence", () => {
    expect(searchWords("I need rice for a party, under ₦100,000")).toEqual(["rice"])
    expect(searchWords("show me cheap basmati rice below 20000 naira")).toEqual(["basmati", "rice"])
    expect(searchWords("2.5kva inverter")).toEqual(["2.5kva", "inverter"])
  })

  it("matches whole words and plurals, not fragments", () => {
    expect(hasWord("Honey Beans (Oloyin)", "bean")).toBe(true)
    expect(hasWord("Best price guaranteed", "rice")).toBe(false)
    expect(hasWord("Mama Gold Rice", "rice")).toBe(true)
    expect(hasWord("Aurora 2.5kVA Inverter", "2.5kva")).toBe(true)
  })

  it("keeps only title matches when there are any", () => {
    const items = [
      { title: "Mango Rice", description: "" },
      { title: "Fresh Tomato Basket", description: "Perfect for jollof rice" },
      { title: "Titus Sardines", description: "Serve with rice" },
    ]
    expect(preferTitleMatches(items, (x) => x.title, ["rice"]).map((x) => x.title)).toEqual(["Mango Rice"])
    // Nothing in a title: description matches are still better than nothing.
    expect(preferTitleMatches(items, (x) => x.title, ["jollof"]).length).toBe(3)
    expect(preferTitleMatches(items, (x) => x.title, []).length).toBe(3)
  })

  it("ranks title matches above description matches", () => {
    const t = relevance({ title: "Aurora 5kVA Inverter", description: "" }, ["inverter"], "inverter")
    const d = relevance({ title: "Battery", description: "for any inverter" }, ["inverter"], "inverter")
    expect(t).toBeGreaterThan(d)
  })

  it("gives the whole-query bonus to phrases, not single words", () => {
    const phrase = relevance({ title: "Mama Gold Rice 50kg", description: "" }, ["mama", "gold", "rice"], "mama gold rice")
    expect(phrase).toBe(19)
    // One word: a title match like any other, so a product in the Laptop
    // category (+4 in search) outranks a "Laptop Power Bank" (+3).
    expect(relevance({ title: "Riversong 65W Laptop Power Bank", description: "" }, ["laptop"], "laptop")).toBe(3)
  })

  it("filters on the shopper's price and sorts", () => {
    const ps = [
      { product_id: "a", price: 500 },
      { product_id: "b", price: 100 },
      { product_id: "c", price: 300 },
    ] as any
    expect(filterAndSort(ps, { min_price: 200 }).map((p) => p.product_id)).toEqual(["a", "c"])
    expect(filterAndSort(ps, { sort_by: "price_asc" }).map((p) => p.product_id)).toEqual(["b", "c", "a"])
    expect(
      filterAndSort(ps, { sort_by: "popular", popularity: new Map([["c", 9], ["a", 2]]) }).map((p) => p.product_id)
    ).toEqual(["c", "a", "b"])
    expect(filterAndSort(ps, { sort_by: "popular" }).map((p) => p.product_id)).toEqual(["a", "b", "c"])
  })
})

describe("plurals and categories in a search", () => {
  it("cuts a word back to what its singular and plural share", () => {
    expect(stem("laptops")).toBe("laptop")
    expect(stem("laptop")).toBe("laptop")
    expect(stem("batteries")).toBe("batter")
    expect(stem("tomatoes")).toBe("tomato")
    expect(stem("watches")).toBe("watch")
    expect(stem("glasses")).toBe("glass")
    expect(stem("cables")).toBe("cable")
    // Left alone: too short to cut safely, or not a plural.
    expect(stem("lens")).toBe("lens")
    expect(stem("oats")).toBe("oats")
    expect(stem("glass")).toBe("glass")
    expect(stem("2.5kva")).toBe("2.5kva")
  })

  it("searches singular and plural alike, without browsing words", () => {
    expect(searchWords("browse laptops")).toEqual(["laptop"])
    expect(searchWords("laptop")).toEqual(["laptop"])
    expect(searchWords("solar batteries")).toEqual(["solar", "batter"])
    expect(hasWord("Aurora Lithium Battery 5kWh", stem("batteries"))).toBe(true)
  })

  const cats = [
    { id: "gadgets", name: "Gadgets and Accessories", mpath: "gadgets." },
    { id: "laptop", name: "Laptop", mpath: "gadgets.laptop." },
    { id: "ultrabook", name: "Ultrabook", mpath: "gadgets.laptop.ultrabook." },
    { id: "powerbanks", name: "Powerbanks", mpath: "gadgets.powerbanks." },
    { id: "solar", name: "Solar Energy", mpath: "solar." },
    { id: "panels", name: "Solar Panels", mpath: "solar.panels." },
    { id: "candy", name: "Chocalates and Candies", mpath: "candy." },
  ]

  it("finds the categories a search word names, with their subcategories", () => {
    expect(categoryIdsNamedBy(cats, "laptop").sort()).toEqual(["laptop", "ultrabook"])
    expect(categoryIdsNamedBy(cats, stem("laptops")).sort()).toEqual(["laptop", "ultrabook"])
    expect(categoryIdsNamedBy(cats, "panels")).toEqual(["panels"])
    expect(categoryIdsNamedBy(cats, "candy")).toEqual(["candy"])
    expect(categoryIdsNamedBy(cats, "power")).toEqual(["powerbanks"])
    // Too short, or no category: nothing, so the text search decides alone.
    expect(categoryIdsNamedBy(cats, "pan")).toEqual([])
    expect(categoryIdsNamedBy(cats, "rice")).toEqual([])
  })

  it("keeps a product from the named category even without the word in its title", () => {
    const items = [
      { id: "pb", title: "Riversong 65W High-Speed Laptop Power Bank" },
      { id: "dell", title: "Dell Latitude 5410 – Intel Core i5 10th Gen" },
      { id: "router", title: "Tenda 4G LTE Router" },
    ]
    const inLaptop = new Set(["dell"])
    expect(
      preferTitleMatches(items, (x) => x.title, ["laptop"], (x) => inLaptop.has(x.id)).map((x) => x.id)
    ).toEqual(["pb", "dell"])
  })
})

describe("matchCategoryIds", () => {
  const cats = [
    { id: "solar", name: "Solar Energy", mpath: "solar." },
    { id: "panels", name: "Solar Panels", mpath: "solar.panels." },
    { id: "wf", name: "Whole Foods", mpath: "wf." },
    { id: "soups", name: "Soups & Spices", mpath: "wf.soups." },
  ]
  it("matches names loosely and includes descendants", () => {
    expect(matchCategoryIds(cats, "Solar Energy").sort()).toEqual(["panels", "solar"])
    expect(matchCategoryIds(cats, "soups and spices")).toEqual(["soups"])
    expect(matchCategoryIds(cats, "spices")).toEqual(["soups"])
    expect(matchCategoryIds(cats, "gardening")).toEqual([])
  })
})

describe("cart", () => {
  const line = (over: Partial<CartLine> = {}): CartLine => ({
    id: "li_1",
    product_id: "prod_1",
    variant_id: "v1",
    product_title: "Rice",
    title: "Rice 50kg",
    thumbnail: null,
    quantity: 2,
    unit_price: 55000,
    subtotal: 110000,
    option_values: ["50kg"],
    multi_variant: true,
    ...over,
  })

  it("shapes the cart and only links checkout when it has items", () => {
    const cart = toSmartaiCart([line()], 110000, "https://x/continue")
    expect(cart).toEqual({
      item_count: 2,
      subtotal: 110000,
      currency: "NGN",
      items: [{ product_id: "prod_1", name: "Rice", size: "50kg", quantity: 2, unit_price: 55000, line_total: 110000 }],
      checkout_url: "https://x/continue",
    })
    expect(toSmartaiCart([], 0, "https://x/continue").checkout_url).toBeUndefined()
  })

  it("asks which size when the product is in the cart twice", () => {
    const lines = [line(), line({ id: "li_2", option_values: ["25kg"] })]
    expect((linesFor(lines, "prod_1", null) as any).error.code).toBe("size_required")
    expect((linesFor(lines, "prod_1", "25KG") as any).lines[0].id).toBe("li_2")
    expect((linesFor(lines, "prod_9", null) as any).error.code).toBe("not_in_cart")
  })
})

describe("num", () => {
  // Medusa returns totals in-process as BigNumber objects, not numbers.
  const { num } = require("./shape")
  const { BigNumber } = require("@medusajs/framework/utils")
  it("reads numbers, numeric strings and BigNumbers", () => {
    expect(num(158000)).toBe(158000)
    expect(num("79000")).toBe(79000)
    expect(num(new BigNumber(158000))).toBe(158000)
    expect(num({ value: "5" })).toBe(5)
    expect(num(null)).toBe(0)
  })
})

describe("sizes with prices (shopper must choose)", () => {
  const coke = () =>
    product([
      variant({ id: "v1", option_values: ["1 Bottle"], price: 500 }),
      variant({ id: "v6", option_values: ["1/2 Pack(6 Bottles)"], price: 2900 }),
      variant({ id: "v12", option_values: ["1 Pack(12 Bottles)"], price: 5600 }),
    ])

  it("lists every size with its price, so they can be put to the shopper", () => {
    expect(toSmartaiProduct(coke(), null)?.available_sizes).toEqual([
      "1 Bottle — ₦500",
      "1/2 Pack(6 Bottles) — ₦2,900",
      "1 Pack(12 Bottles) — ₦5,600",
    ])
  })

  it("accepts a size back with or without its price", () => {
    expect((matchVariant(coke(), "1 Pack(12 Bottles) — ₦5,600") as any).variant.id).toBe("v12")
    expect((matchVariant(coke(), "1 Pack(12 Bottles)") as any).variant.id).toBe("v12")
    expect((matchVariant(coke(), "1 bottle - ₦500") as any).variant.id).toBe("v1")
  })

  it("asks with prices when no size is given", () => {
    const r = matchVariant(coke(), "") as any
    expect(r.error.code).toBe("bad_size")
    expect(r.error.message).toContain("1 Pack(12 Bottles) — ₦5,600")
  })

  it("finds a cart line by a priced size too", () => {
    const lines = [
      { product_id: "p", option_values: ["1 Bottle"] },
      { product_id: "p", option_values: ["1 Pack(12 Bottles)"] },
    ] as any
    const r = linesFor(lines, "p", "1 Pack(12 Bottles) — ₦5,600") as any
    expect(r.lines).toHaveLength(1)
    expect(r.lines[0].option_values).toEqual(["1 Pack(12 Bottles)"])
  })
})

describe("nicknames customers type", () => {
  it("searches the word the catalogue uses", () => {
    expect(searchWords("coke")).toEqual(["coca"])
    expect(searchWords("I want 2 cokes")).toEqual(["coca"])
    expect(searchWords("dangota sugar")).toEqual(["dangote", "sugar"])
    expect(searchWords("noodles")).toEqual(["indomie"])
    expect(searchWords("fresh cat fish")).toEqual(["fresh", "catfish"])
  })
  it("matches every spelling a title may use", () => {
    expect(searchWords("gari")).toEqual(["garri"])
    expect(spellingsOf("garri")).toEqual(["garri", "gari"])
    expect(spellingsOf("rice")).toEqual(["rice"])
  })
  it("leaves words that are already right alone", () => {
    expect(searchWords("coca-cola")).toEqual(["coca", "cola"])
    expect(searchWords("pepsi")).toEqual(["pepsi"])
  })
})
