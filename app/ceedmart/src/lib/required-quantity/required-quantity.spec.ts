import { findRequiredQuantityViolation } from "./index"

describe("findRequiredQuantityViolation", () => {
  it("allows bodies without the field or with exactly 1", () => {
    expect(findRequiredQuantityViolation(undefined)).toBeNull()
    expect(findRequiredQuantityViolation({ title: "Mouse" })).toBeNull()
    expect(
      findRequiredQuantityViolation({ inventory_item_id: "i", required_quantity: 1 })
    ).toBeNull()
  })

  it("rejects a single link with another value", () => {
    expect(
      findRequiredQuantityViolation({ inventory_item_id: "i", required_quantity: 8 })
    ).toBe("body.required_quantity")
  })

  it("finds it inside batch create/update arrays", () => {
    expect(
      findRequiredQuantityViolation({
        create: [{ variant_id: "v", inventory_item_id: "i", required_quantity: 1 }],
        update: [{ variant_id: "v", inventory_item_id: "i", required_quantity: 2 }],
      })
    ).toBe("body.update[0].required_quantity")
  })

  it("finds it nested in variants on product create", () => {
    expect(
      findRequiredQuantityViolation({
        title: "Laptop",
        variants: [
          { title: "A", inventory_items: [{ inventory_item_id: "i", required_quantity: 1 }] },
          { title: "B", inventory_items: [{ inventory_item_id: "j", required_quantity: 5 }] },
        ],
      })
    ).toBe("body.variants[1].inventory_items[0].required_quantity")
  })

  it("rejects zero, fractions and non-numbers", () => {
    expect(findRequiredQuantityViolation({ required_quantity: 0 })).not.toBeNull()
    expect(findRequiredQuantityViolation({ required_quantity: 0.5 })).not.toBeNull()
    expect(findRequiredQuantityViolation({ required_quantity: "two" })).not.toBeNull()
  })
})
