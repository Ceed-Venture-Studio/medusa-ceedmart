import { cartPrefill, displayPhone } from "./prefill"

describe("assistant cart pre-fill", () => {
  it("writes phones the way a Nigerian shopper types them", () => {
    expect(displayPhone("2348031234567")).toBe("08031234567")
    expect(displayPhone("+234 803 123 4567")).toBe("08031234567")
    expect(displayPhone("08031234567")).toBe("08031234567")
    expect(displayPhone("447700900123")).toBe("+447700900123")
    expect(displayPhone("")).toBeUndefined()
    expect(displayPhone(null)).toBeUndefined()
  })

  it("creates a customer's cart for them, with their name and phone", () => {
    expect(
      cartPrefill("cus_1", { id: "cus_1", first_name: " Ada ", last_name: "Obi", phone: "+2348031234567" })
    ).toEqual({
      customer_id: "cus_1",
      shipping_address: { country_code: "ng", first_name: "Ada", last_name: "Obi", phone: "08031234567" },
    })
  })

  it("leaves out what the customer record does not have", () => {
    expect(cartPrefill("cus_1", { id: "cus_1", first_name: "Ada", phone: null })).toEqual({
      customer_id: "cus_1",
      shipping_address: { country_code: "ng", first_name: "Ada" },
    })
    expect(cartPrefill("cus_1", { id: "cus_1" })).toEqual({ customer_id: "cus_1" })
  })

  it("never attaches a cart to a customer it did not find", () => {
    expect(cartPrefill("cus_1", null)).toEqual({})
    expect(cartPrefill("cus_1", { id: "cus_2", first_name: "Someone else" })).toEqual({})
  })

  it("gives a WhatsApp guest their number and nothing else", () => {
    expect(cartPrefill("wa_2348031234567", null)).toEqual({
      shipping_address: { country_code: "ng", phone: "08031234567" },
    })
    expect(cartPrefill("wa_", null)).toEqual({})
  })

  it("knows nothing about an app guest", () => {
    expect(cartPrefill("guest_abc", null)).toEqual({})
  })
})
