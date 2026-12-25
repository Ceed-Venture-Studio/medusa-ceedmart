import { isTillSale, planStockLines } from "./index"

describe("isTillSale", () => {
  it("is true only for orders the POS tagged in-store", () => {
    expect(isTillSale({ ceedmart: { channel: "in-store" } })).toBe(true)
    expect(isTillSale({ ceedmart: { channel: "online" } })).toBe(false)
    expect(isTillSale({ ceedmart: {} })).toBe(false)
    expect(isTillSale(null)).toBe(false)
    expect(isTillSale(undefined)).toBe(false)
  })
})

describe("planStockLines", () => {
  const lines = [
    { id: "li_shelf", variant_id: "v_shelf", product_id: "p1" },
    { id: "li_pre", variant_id: "v_pre", product_id: "p2" },
    { id: "li_build", variant_id: "v_build", product_id: "p3" },
    { id: "li_custom", variant_id: null, product_id: null },
  ]

  it("fulfils standard lines and lines with no policy", () => {
    const plan = planStockLines(lines, new Map(), new Set())
    expect(plan.fulfil).toEqual(["li_shelf", "li_pre", "li_build", "li_custom"])
    expect(plan.skip).toEqual([])
  })

  it("skips pre-order, custom build and auction lines by policy", () => {
    const plan = planStockLines(
      lines,
      new Map([
        ["v_shelf", "standard"],
        ["v_pre", "preorder"],
        ["v_build", "custom_build"],
      ]),
      new Set()
    )
    expect(plan.fulfil).toEqual(["li_shelf", "li_custom"])
    expect(plan.skip).toEqual([
      { id: "li_pre", reason: "preorder line" },
      { id: "li_build", reason: "custom_build line" },
    ])
  })

  it("skips a captured pre-order even when its policy is gone", () => {
    const plan = planStockLines(lines.slice(0, 2), new Map(), new Set(["li_pre"]))
    expect(plan.fulfil).toEqual(["li_shelf"])
    expect(plan.skip).toEqual([{ id: "li_pre", reason: "pre-order contract" }])
  })
})
