// How a WhatsApp number may have been typed on a Medusa customer.
//
// WhatsApp gives the international number with no "+" (2348012345678).
// Customers' phones were entered by hand at the till or on the website, so
// a Nigerian number may be stored as +234…, 234…, 080… or 80…

export const phoneCandidates = (waId: string): string[] => {
  const digits = waId.replace(/\D/g, "")
  if (!digits) return []
  const out = new Set<string>([`+${digits}`, digits])
  if (digits.startsWith("234") && digits.length === 13) {
    const local = digits.slice(3)
    out.add(`0${local}`)
    out.add(local)
    out.add(`+234 ${local}`)
  }
  return [...out]
}

/** The shopper id for a number with no Medusa customer. */
export const whatsappShopperId = (waId: string) => `wa_${waId.replace(/\D/g, "")}`
