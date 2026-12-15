// What a new assistant cart can carry about its shopper, so checkout opens
// with what we already know instead of a blank form.
//
// Shopper ids (lib/assistant/shopper, lib/whatsapp):
//   cus_…        a customer — signed in to the app, or a WhatsApp number that
//                matches a customer's phone
//   wa_<digits>  a WhatsApp number with no customer
//   anything else (app guests) — nothing known
//
// A customer's cart is created for that customer (customer_id; Medusa takes
// the email from the customer record), with their name and phone on the
// delivery address. A WhatsApp guest gets their number as the phone. Never a
// street address: checkout still opens on the address step, where the
// shopper confirms these and adds where to deliver (get-checkout-step).

export type PrefillCustomer = {
  id: string
  first_name?: string | null
  last_name?: string | null
  phone?: string | null
}

export type CartPrefill = {
  customer_id?: string
  shipping_address?: {
    country_code: string
    first_name?: string
    last_name?: string
    phone?: string
  }
}

const COUNTRY = "ng"

/** "2348031234567" or "+234 803…" → "08031234567"; other numbers as "+<digits>". */
export const displayPhone = (raw: string | null | undefined): string | undefined => {
  const digits = (raw ?? "").replace(/\D/g, "")
  if (!digits) return undefined
  if (digits.startsWith("234") && digits.length === 13) return `0${digits.slice(3)}`
  if (digits.startsWith("0") && digits.length === 11) return digits
  return `+${digits}`
}

const clean = (s: string | null | undefined) => (s ?? "").trim().slice(0, 100) || undefined

export const cartPrefill = (shopperId: string, customer: PrefillCustomer | null): CartPrefill => {
  if (shopperId.startsWith("cus_")) {
    if (!customer || customer.id !== shopperId) return {}
    const address = {
      country_code: COUNTRY,
      first_name: clean(customer.first_name),
      last_name: clean(customer.last_name),
      phone: displayPhone(customer.phone),
    }
    const known = address.first_name || address.last_name || address.phone
    return { customer_id: customer.id, ...(known ? { shipping_address: strip(address) } : {}) }
  }
  if (shopperId.startsWith("wa_")) {
    const phone = displayPhone(shopperId.slice(3))
    return phone ? { shipping_address: { country_code: COUNTRY, phone } } : {}
  }
  return {}
}

const strip = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
