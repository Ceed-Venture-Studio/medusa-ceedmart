import { isShopChannel } from "./channels"

describe("isShopChannel", () => {
  it("is a live channel created for a shop", () => {
    expect(isShopChannel({ metadata: { ceedmart: { code: "ceedmart-uyo" } } })).toBe(true)
  })
  it("excludes disabled shops, web channels and the default channel", () => {
    expect(isShopChannel({ metadata: { ceedmart: { code: "ceedmart-uyp" } }, is_disabled: true })).toBe(false)
    expect(isShopChannel({ metadata: { web_location: { location: "port-harcourt" } } })).toBe(false)
    expect(isShopChannel({ metadata: null })).toBe(false)
    expect(isShopChannel({ metadata: { ceedmart: { code: "" } } })).toBe(false)
  })
})
