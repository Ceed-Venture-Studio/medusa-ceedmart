// The customer messages inside one WhatsApp webhook POST.
//
// One POST can carry several entries, changes and messages, plus delivery
// statuses for messages we sent (ignored here). Only messages to our own
// business number are taken; anything malformed is skipped, never thrown.

export type InboundKind = "text" | "reply" | "unsupported"

export type InboundMessage = {
  /** WhatsApp's message id (wamid…): the dedupe and idempotency key. */
  messageId: string
  /** The sender's WhatsApp id: their number in international form, no "+". */
  from: string
  profileName: string | null
  /** Unix seconds. */
  timestamp: number
  kind: InboundKind
  /** What the customer typed, or the title of the button/row they tapped. */
  text: string | null
  /** The id of the button/row they tapped, for kind "reply". */
  replyId: string | null
  /** The WhatsApp type for unsupported messages (image, audio, location…). */
  rawType: string
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null)

const toMessage = (m: any, profileOf: Map<string, string>): InboundMessage | null => {
  const messageId = str(m?.id)
  const from = str(m?.from)
  if (!messageId || !from) return null
  const rawType = str(m?.type) ?? "unknown"
  const base = {
    messageId,
    from,
    profileName: profileOf.get(from) ?? null,
    timestamp: Number(m?.timestamp) || Math.floor(Date.now() / 1000),
    rawType,
  }

  if (rawType === "text") {
    const text = str(m?.text?.body)
    return text
      ? { ...base, kind: "text", text, replyId: null }
      : { ...base, kind: "unsupported", text: null, replyId: null }
  }
  if (rawType === "interactive") {
    const r = m?.interactive?.button_reply ?? m?.interactive?.list_reply
    const id = str(r?.id)
    const title = str(r?.title)
    if (id || title) return { ...base, kind: "reply", text: title, replyId: id }
  }
  if (rawType === "button") {
    // A quick-reply button on a template message.
    const title = str(m?.button?.text)
    const payload = str(m?.button?.payload)
    if (title || payload) return { ...base, kind: "reply", text: title, replyId: payload }
  }
  return { ...base, kind: "unsupported", text: null, replyId: null }
}

export const parseWebhook = (body: unknown, phoneNumberId: string): InboundMessage[] => {
  const out: InboundMessage[] = []
  const b: any = body
  if (b?.object !== "whatsapp_business_account" || !Array.isArray(b?.entry)) return out
  for (const entry of b.entry) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== "messages") continue
      const value = change?.value
      if (phoneNumberId && str(value?.metadata?.phone_number_id) !== phoneNumberId) continue
      const profileOf = new Map<string, string>()
      for (const c of Array.isArray(value?.contacts) ? value.contacts : []) {
        const waId = str(c?.wa_id)
        const name = str(c?.profile?.name)
        if (waId && name) profileOf.set(waId, name.slice(0, 80))
      }
      for (const m of Array.isArray(value?.messages) ? value.messages : []) {
        const msg = toMessage(m, profileOf)
        if (msg) out.push(msg)
      }
    }
  }
  return out
}
