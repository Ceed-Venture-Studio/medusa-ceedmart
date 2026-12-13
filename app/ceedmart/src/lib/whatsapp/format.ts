// SmartAI's answer → WhatsApp messages (pure; see format.spec.ts).
//
// WhatsApp limits: a text message holds 4,096 characters; an interactive
// message's body 1,024; up to 3 reply buttons of 20 characters each, or a
// list of up to 10 rows whose titles hold 24. A tapped button or row comes
// back with its id, so a suggestion's full words travel in the id and the
// customer's choice reaches SmartAI unshortened.

export type OutboundMessage =
  | { type: "text"; text: { body: string; preview_url: boolean } }
  | {
      type: "interactive"
      interactive:
        | {
            type: "button"
            body: { text: string }
            action: { buttons: { type: "reply"; reply: { id: string; title: string } }[] }
          }
        | {
            type: "list"
            body: { text: string }
            action: {
              button: string
              sections: { title: string; rows: { id: string; title: string; description?: string }[] }[]
            }
          }
        | {
            type: "cta_url"
            body: { text: string }
            action: { name: "cta_url"; parameters: { display_text: string; url: string } }
          }
    }

export const TEXT_MAX = 4096
export const BODY_MAX = 1024
const BUTTON_TITLE_MAX = 20
const ROW_TITLE_MAX = 24
const ROW_DESC_MAX = 72
const MAX_PRODUCTS = 5

/** Reply ids we act on ourselves instead of sending to SmartAI. */
export const CHECKOUT_ID = "ceedmart:checkout"
export const AGENT_ID = "ceedmart:agent"
const SUGGESTION_PREFIX = "s:"

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`)

/** Markdown from SmartAI → WhatsApp's own formatting. */
export const toWhatsappText = (md: string): string =>
  md
    .replace(/\r\n/g, "\n")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/__(.+?)__/g, "_$1_")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1: $2")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()

export const naira = (amount: unknown): string => {
  const n = Number(amount)
  if (!Number.isFinite(n)) return ""
  return `₦${Math.round(n).toLocaleString("en-NG")}`
}

const productLines = (products: unknown): string => {
  if (!Array.isArray(products)) return ""
  return products
    .slice(0, MAX_PRODUCTS)
    .map((p: any) => {
      const name = typeof p?.name === "string" ? p.name.trim() : ""
      if (!name) return ""
      const price = naira(p?.price)
      const stock = p?.in_stock === false ? " (out of stock)" : ""
      const link = typeof p?.product_url === "string" && /^https?:\/\//.test(p.product_url) ? `\n  ${p.product_url}` : ""
      return `• *${name}*${price ? ` — ${price}` : ""}${stock}${link}`
    })
    .filter(Boolean)
    .join("\n")
}

export const cartItemCount = (cart: unknown): number => {
  const n = Number((cart as any)?.item_count)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

type Option = { id: string; title: string; description?: string }

const optionsFor = (suggestions: unknown, itemCount: number): Option[] => {
  const opts: Option[] = []
  const list = Array.isArray(suggestions) ? suggestions : []
  for (const s of list) {
    const text = typeof s === "string" ? s.trim() : ""
    if (!text) continue
    // Ids hold up to 256 characters; a longer suggestion is shortened there too.
    opts.push({ id: `${SUGGESTION_PREFIX}${text.slice(0, 250)}`, title: text })
  }
  if (itemCount > 0) opts.unshift({ id: CHECKOUT_ID, title: `Checkout (${itemCount})` })
  return opts.slice(0, 10)
}

const interactiveFor = (body: string, opts: Option[]): OutboundMessage => {
  if (opts.length <= 3 && opts.every((o) => o.title.length <= BUTTON_TITLE_MAX)) {
    return {
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: body },
        action: { buttons: opts.map((o) => ({ type: "reply", reply: { id: o.id, title: o.title } })) },
      },
    }
  }
  return {
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: body },
      action: {
        button: "Choose",
        sections: [
          {
            title: "Options",
            rows: opts.map((o) => ({
              id: o.id,
              title: clip(o.title, ROW_TITLE_MAX),
              ...(o.title.length > ROW_TITLE_MAX ? { description: clip(o.title, ROW_DESC_MAX) } : {}),
            })),
          },
        ],
      },
    },
  }
}

export const textMessage = (body: string): OutboundMessage => ({
  type: "text",
  text: { body: clip(body, TEXT_MAX), preview_url: /https?:\/\//.test(body) },
})

/** The messages for one SmartAI answer, in sending order. */
export const formatAnswer = (answer: unknown): OutboundMessage[] => {
  const a: any = answer ?? {}
  const reply = typeof a.reply === "string" ? toWhatsappText(a.reply) : ""
  const products = productLines(a.products)
  const text = [reply, products].filter(Boolean).join("\n\n") || "Sorry, I didn’t catch that. What are you looking for?"
  const opts = optionsFor(a.suggested_replies, cartItemCount(a.cart))

  if (!opts.length) return [textMessage(text)]
  if (text.length <= BODY_MAX) return [interactiveFor(text, opts)]
  return [textMessage(text), interactiveFor("What would you like to do next?", opts)]
}

export const checkoutMessage = (url: string, itemCount: number): OutboundMessage => ({
  type: "interactive",
  interactive: {
    type: "cta_url",
    body: {
      text: `Your cart has ${itemCount} item${itemCount === 1 ? "" : "s"}. Tap below to check out and pay securely on ceedmart.com.`,
    },
    action: { name: "cta_url", parameters: { display_text: "Pay now", url } },
  },
})

/** What to send to SmartAI for a tapped button or row: the suggestion's words. */
export const replyToText = (replyId: string | null, title: string | null): string | null => {
  if (replyId?.startsWith(SUGGESTION_PREFIX)) return replyId.slice(SUGGESTION_PREFIX.length) || title
  return title
}

const CHECKOUT_WORDS = /^(check ?out|pay|pay now|i want to pay|proceed to (checkout|payment))[.!]?$/i
const AGENT_WORDS = /^(agent|human|customer (care|service|support)|talk to (a |an )?(person|human|agent))[.!]?$/i

export type Intent = "checkout" | "agent" | "assistant"

export const intentOf = (text: string | null, replyId: string | null): Intent => {
  if (replyId === CHECKOUT_ID) return "checkout"
  if (replyId === AGENT_ID) return "agent"
  const t = (text ?? "").trim()
  if (CHECKOUT_WORDS.test(t)) return "checkout"
  if (AGENT_WORDS.test(t)) return "agent"
  return "assistant"
}
