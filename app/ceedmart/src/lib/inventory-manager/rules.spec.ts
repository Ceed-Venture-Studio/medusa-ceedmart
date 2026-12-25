import {
  assertCanReview,
  inScope,
  matchCode,
  parseRowInput,
  parseScope,
  planRecount,
  presentRow,
  snapshotAge,
  stockCountMachine,
  summarize,
  varianceFor,
} from "./rules"

describe("stock count status", () => {
  it("runs draft → submitted → decision, and nothing after a decision", () => {
    expect(stockCountMachine.canTransition("draft", "submitted")).toBe(true)
    expect(stockCountMachine.canTransition("submitted", "approved")).toBe(true)
    expect(stockCountMachine.canTransition("draft", "approved")).toBe(false) // D8: never skip review
    expect(() => stockCountMachine.assertTransition("approved", "draft")).toThrow(/terminal/)
  })

  it("needs a reason to reject, send back or cancel", () => {
    expect(() => stockCountMachine.assertTransition("submitted", "recount_requested")).toThrow(/reason/)
    expect(() => stockCountMachine.assertTransition("submitted", "rejected", "wrong shelf")).not.toThrow()
    expect(() => stockCountMachine.assertTransition("draft", "cancelled")).toThrow(/reason/)
  })
})

describe("parseRowInput (FSD §11, scenario 5)", () => {
  it("keeps blank as not counted and zero as a count", () => {
    expect(parseRowInput({ quantity: "" })).toMatchObject({ status: "not_counted", counted_quantity: null })
    expect(parseRowInput({ quantity: null })).toMatchObject({ status: "not_counted" })
    expect(parseRowInput({ quantity: 0 })).toMatchObject({ status: "counted", counted_quantity: 0 })
    expect(parseRowInput({ quantity: " 12 " })).toMatchObject({ status: "counted", counted_quantity: 12 })
  })

  it("rejects negative, fractional and silly quantities", () => {
    expect(() => parseRowInput({ quantity: -1 })).toThrow(/negative/)
    expect(() => parseRowInput({ quantity: 1.5 })).toThrow(/whole/)
    expect(() => parseRowInput({ quantity: "ten" })).toThrow(/whole/)
    expect(() => parseRowInput({ quantity: 5_000_000 })).toThrow(/large/)
    expect(() => parseRowInput({ status: "counted" })).toThrow(/quantity/)
  })

  it("needs a reason for not present, and counts it as zero", () => {
    expect(() => parseRowInput({ status: "not_present" })).toThrow(/why/)
    expect(parseRowInput({ status: "not_present", reason_code: "not_stocked_here" })).toMatchObject({
      counted_quantity: 0,
      reason_code: "not_stocked_here",
    })
    expect(() => parseRowInput({ quantity: 1, reason_code: "made_up" })).toThrow(/Unknown reason/)
  })
})

it("computes variance only for counted lines", () => {
  expect(varianceFor({ status: "counted", counted_quantity: 48, expected_quantity: 60 })).toBe(-12)
  expect(varianceFor({ status: "not_present", counted_quantity: 0, expected_quantity: 3 })).toBe(-3)
  expect(varianceFor({ status: "not_counted", counted_quantity: null, expected_quantity: 3 })).toBeNull()
})

describe("assertCanReview (D7)", () => {
  const count = { created_by: "user_a", submitted_by: "user_b" }
  it("blocks anyone who started, counted or submitted", () => {
    for (const who of ["user_a", "user_b", "user_c"]) {
      expect(() => assertCanReview(count, [{ counted_by: "user_c" }], who)).toThrow(/another admin/)
    }
  })
  it("lets someone else review", () => {
    expect(() => assertCanReview(count, [{ counted_by: "user_c" }], "user_d")).not.toThrow()
  })
})

it("hides expected stock from counters while a blind count is open (D5)", () => {
  const row = { id: "r", expected_quantity: 10, variance: null }
  expect(presentRow(row, { blind: true, status: "draft" })).toMatchObject({ expected_quantity: null, expected_hidden: true })
  expect(presentRow(row, { blind: true, status: "submitted" })).toMatchObject({ expected_quantity: 10, expected_hidden: false })
  expect(presentRow(row, { blind: false, status: "draft" })).toMatchObject({ expected_quantity: 10 })
})

it("flags snapshots older than 24 hours (D9)", () => {
  const now = new Date("2026-11-24T12:00:00Z")
  expect(snapshotAge(new Date("2026-11-24T08:00:00Z"), now)).toEqual({ hours: 4, stale: false })
  expect(snapshotAge(new Date("2026-11-23T10:00:00Z"), now).stale).toBe(true)
})

describe("scope", () => {
  const row = { inventory_item_id: "iitem_1", product_id: "prod_1", category_ids: ["pcat_rice"] }
  it("selects by category, product or item", () => {
    expect(inScope(row, parseScope({ type: "all" }))).toBe(true)
    expect(inScope(row, parseScope({ type: "categories", category_ids: ["pcat_rice"] }))).toBe(true)
    expect(inScope(row, parseScope({ type: "products", product_ids: ["prod_2"] }))).toBe(false)
    expect(inScope(row, parseScope({ type: "items", inventory_item_ids: ["iitem_1"] }))).toBe(true)
  })
  it("rejects empty or unknown scopes", () => {
    expect(() => parseScope({ type: "categories", category_ids: [] })).toThrow(/at least one/)
    expect(() => parseScope({ type: "zone" })).toThrow(/Unknown scope/)
  })
})

describe("matchCode (FSD §4, scenario 3–4)", () => {
  const rows = [
    { id: "a", sku: "GP-SPAG-1", barcode: "6151100012345" },
    { id: "b", sku: "GP-SPAG-CTN", barcode: "6151100099999" },
    { id: "c", sku: "DUP", barcode: null },
    { id: "d", sku: "dup", barcode: null },
  ]
  it("matches barcode exactly, then SKU ignoring case and spaces", () => {
    expect(matchCode("6151100012345", rows)).toMatchObject({ row: { id: "a" }, method: "barcode" })
    expect(matchCode("  gp-spag-ctn ", rows)).toMatchObject({ row: { id: "b" }, method: "sku" })
  })
  it("never guesses", () => {
    expect(matchCode("GP-SPAG", rows)).toEqual({ row: null, reason: "not_found" })
    expect(matchCode("615110001234", rows)).toEqual({ row: null, reason: "not_found" })
    expect(matchCode("DUP", rows)).toEqual({ row: null, reason: "ambiguous" })
  })
})

describe("planRecount (FSD §3B.7)", () => {
  const rows = [
    { id: "r1", inventory_item_id: "i1", status: "counted" as const, counted_quantity: 5 },
    { id: "r2", inventory_item_id: "i2", status: "counted" as const, counted_quantity: 9 },
  ]
  it("blanks the chosen lines and locks the rest", () => {
    const plan = planRecount(rows, ["i2"])
    expect(plan.map((p) => [p.from.id, p.status, p.counted_quantity, p.locked])).toEqual([
      ["r1", "counted", 5, true],
      ["r2", "not_counted", null, false],
    ])
  })
  it("recounts everything when nothing is chosen", () => {
    expect(planRecount(rows, null).every((p) => !p.locked && p.status === "not_counted")).toBe(true)
  })
  it("rejects lines that are not in the count", () => {
    expect(() => planRecount(rows, ["i9"])).toThrow(/Not in this count/)
  })
})

it("keeps gains and losses apart and leaves uncounted lines out (FSD §8)", () => {
  const s = summarize([
    { status: "counted", counted_quantity: 48, expected_quantity: 60 },
    { status: "counted", counted_quantity: 7, expected_quantity: 5 },
    { status: "counted", counted_quantity: 3, expected_quantity: 3 },
    { status: "not_counted", counted_quantity: null, expected_quantity: 100 },
  ])
  expect(s).toMatchObject({ counted: 3, not_counted: 1, units_over: 2, units_short: 12, net_units: -10, lines_with_variance: 2 })
  expect(s.accuracy).toBeCloseTo(1 / 3)
})
