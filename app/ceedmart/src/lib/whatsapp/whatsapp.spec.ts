import { createHmac } from "node:crypto"
import {
  AGENT_ID,
  CHECKOUT_ID,
  checkoutMessage,
  formatAnswer,
  intentOf,
  naira,
  replyToText,
  toWhatsappText,
} from "./format"
import { enqueue } from "./handler"
import { parseWebhook } from "./parse"
import { phoneCandidates, whatsappShopperId } from "./phone"
import { validSignature } from "./signature"

const PHONE_ID = "1540000000000001"

const webhook = (messages: any[], extra: any = {}) => ({
  object: "whatsapp_business_account",
  entry: [
    {
      id: "waba",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "15550000000", phone_number_id: PHONE_ID },
            contacts: [{ profile: { name: "Ada Obi" }, wa_id: "2348012345678" }],
            messages,
            ...extra,
          },
        },
      ],
    },
  ],
})

describe("validSignature", () => {
  const secret = "app-secret"
  const raw = Buffer.from(JSON.stringify({ hello: "world" }))
  const sig = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex")

  it("accepts Meta's signature of the exact bytes", () => {
    expect(validSignature(raw, sig, secret)).toBe(true)
    expect(validSignature(raw.toString(), sig.toUpperCase().replace("SHA256=", "sha256="), secret)).toBe(true)
  })
  it("rejects a wrong, missing or malformed signature", () => {
    expect(validSignature(Buffer.from("{}"), sig, secret)).toBe(false)
    expect(validSignature(raw, sig, "other-secret")).toBe(false)
    expect(validSignature(raw, undefined, secret)).toBe(false)
    expect(validSignature(raw, "sha1=abc", secret)).toBe(false)
    expect(validSignature(undefined, sig, secret)).toBe(false)
    expect(validSignature(raw, sig, "")).toBe(false)
  })
})

describe("parseWebhook", () => {
  it("reads text messages with the sender's profile name", () => {
    const [m] = parseWebhook(
      webhook([{ from: "2348012345678", id: "wamid.1", timestamp: "1765600000", type: "text", text: { body: " 50kg rice " } }]),
      PHONE_ID
    )
    expect(m).toMatchObject({
      messageId: "wamid.1",
      from: "2348012345678",
      profileName: "Ada Obi",
      timestamp: 1765600000,
      kind: "text",
      text: "50kg rice",
      replyId: null,
    })
  })

  it("reads tapped buttons, list rows and template quick replies", () => {
    const msgs = parseWebhook(
      webhook([
        { from: "2348012345678", id: "a", timestamp: "1", type: "interactive", interactive: { type: "button_reply", button_reply: { id: CHECKOUT_ID, title: "Checkout (2)" } } },
        { from: "2348012345678", id: "b", timestamp: "1", type: "interactive", interactive: { type: "list_reply", list_reply: { id: "s:Show me solar cameras", title: "Show me solar cameras" } } },
        { from: "2348012345678", id: "c", timestamp: "1", type: "button", button: { text: "Track order", payload: "track" } },
      ]),
      PHONE_ID
    )
    expect(msgs.map((m) => [m.kind, m.replyId, m.text])).toEqual([
      ["reply", CHECKOUT_ID, "Checkout (2)"],
      ["reply", "s:Show me solar cameras", "Show me solar cameras"],
      ["reply", "track", "Track order"],
    ])
  })

  it("marks images, voice notes and empty text as unsupported", () => {
    const msgs = parseWebhook(
      webhook([
        { from: "2348012345678", id: "i", timestamp: "1", type: "image", image: { id: "x" } },
        { from: "2348012345678", id: "t", timestamp: "1", type: "text", text: { body: "   " } },
      ]),
      PHONE_ID
    )
    expect(msgs.map((m) => [m.kind, m.rawType])).toEqual([
      ["unsupported", "image"],
      ["unsupported", "text"],
    ])
  })

  it("ignores delivery statuses, other numbers and junk", () => {
    expect(parseWebhook(webhook([], { statuses: [{ id: "wamid.x", status: "delivered" }] }), PHONE_ID)).toEqual([])
    const other = webhook([{ from: "1", id: "z", timestamp: "1", type: "text", text: { body: "hi" } }])
    other.entry[0].changes[0].value.metadata.phone_number_id = "999"
    expect(parseWebhook(other, PHONE_ID)).toEqual([])
    expect(parseWebhook({ object: "page" }, PHONE_ID)).toEqual([])
    expect(parseWebhook(null, PHONE_ID)).toEqual([])
    expect(parseWebhook(webhook([{ type: "text", text: { body: "no id" } }]), PHONE_ID)).toEqual([])
  })
})

describe("phone", () => {
  it("lists the ways a Nigerian number may be stored", () => {
    expect(phoneCandidates("2348012345678")).toEqual(
      expect.arrayContaining(["+2348012345678", "2348012345678", "08012345678", "8012345678"])
    )
  })
  it("keeps other countries' numbers as given", () => {
    expect(phoneCandidates("15551234567")).toEqual(["+15551234567", "15551234567"])
    expect(phoneCandidates("")).toEqual([])
  })
  it("gives guests a stable shopper id", () => {
    expect(whatsappShopperId("2348012345678")).toBe("wa_2348012345678")
  })
})

describe("formatAnswer", () => {
  it("turns SmartAI's markdown into WhatsApp formatting", () => {
    expect(toWhatsappText("## Rice\n**Mango** __50kg__\n- one\n- [see](https://ceedmart.com/x)")).toBe(
      "*Rice*\n*Mango* _50kg_\n• one\n• see: https://ceedmart.com/x"
    )
    expect(naira(75000)).toBe("₦75,000")
    expect(naira("x")).toBe("")
  })

  it("sends a plain text when there is nothing to tap", () => {
    const [m] = formatAnswer({ reply: "Hello! What are you shopping for?" })
    expect(m).toEqual({ type: "text", text: { body: "Hello! What are you shopping for?", preview_url: false } })
  })

  it("lists products with prices and offers short suggestions as buttons, checkout first", () => {
    const [m] = formatAnswer({
      reply: "Here are some options:",
      products: [
        { product_id: "p1", name: "Mango Rice 50kg", price: 78000, product_url: "https://ceedmart.com/ng/products/mango" },
        { product_id: "p2", name: "Kwik Rice 50kg", price: 70300, in_stock: false },
      ],
      suggested_replies: ["Add Mango Rice", "Cheaper options"],
      cart: { item_count: 1 },
    }) as any
    expect(m.type).toBe("interactive")
    expect(m.interactive.type).toBe("button")
    expect(m.interactive.body.text).toContain("• *Mango Rice 50kg* — ₦78,000\n  https://ceedmart.com/ng/products/mango")
    expect(m.interactive.body.text).toContain("• *Kwik Rice 50kg* — ₦70,300 (out of stock)")
    expect(m.interactive.action.buttons.map((b: any) => b.reply)).toEqual([
      { id: CHECKOUT_ID, title: "Checkout (1)" },
      { id: "s:Add Mango Rice", title: "Add Mango Rice" },
      { id: "s:Cheaper options", title: "Cheaper options" },
    ])
  })

  it("uses a list when suggestions are long or many, keeping the full words in the id", () => {
    const long = "Show me solar powered security cameras"
    const [m] = formatAnswer({ reply: "Anything else?", suggested_replies: [long, "Rice", "Oil", "Eggs"] }) as any
    expect(m.interactive.type).toBe("list")
    const rows = m.interactive.action.sections[0].rows
    expect(rows).toHaveLength(4)
    expect(rows[0].title.length).toBeLessThanOrEqual(24)
    expect(rows[0].id).toBe(`s:${long}`)
    expect(replyToText(rows[0].id, rows[0].title)).toBe(long)
  })

  it("splits a long reply from its buttons", () => {
    const msgs = formatAnswer({ reply: "x".repeat(1500), suggested_replies: ["Yes"] }) as any[]
    expect(msgs.map((m) => m.type)).toEqual(["text", "interactive"])
    expect(msgs[1].interactive.body.text).toBe("What would you like to do next?")
  })

  it("never sends an empty message", () => {
    const [m] = formatAnswer({}) as any
    expect(m.text.body.length).toBeGreaterThan(0)
  })

  it("builds the pay-now button", () => {
    const m = checkoutMessage("https://ceedmart.com/ng/cart/continue?cart=c1", 2) as any
    expect(m.interactive.type).toBe("cta_url")
    expect(m.interactive.action.parameters).toEqual({
      display_text: "Pay now",
      url: "https://ceedmart.com/ng/cart/continue?cart=c1",
    })
    expect(m.interactive.body.text).toContain("2 items")
  })
})

describe("intentOf", () => {
  it("spots checkout and talk-to-a-person, by button or words", () => {
    expect(intentOf("Checkout (2)", CHECKOUT_ID)).toBe("checkout")
    expect(intentOf("Pay now", null)).toBe("checkout")
    expect(intentOf("checkout", null)).toBe("checkout")
    expect(intentOf("x", AGENT_ID)).toBe("agent")
    expect(intentOf("talk to a person", null)).toBe("agent")
    expect(intentOf("Customer care", null)).toBe("agent")
  })
  it("leaves everything else to the assistant", () => {
    expect(intentOf("how do I pay for a solar kit?", null)).toBe("assistant")
    expect(intentOf("I need rice", null)).toBe("assistant")
    expect(intentOf(null, "s:Rice")).toBe("assistant")
  })
})

describe("enqueue", () => {
  it("handles one number's messages in order, even when one fails", async () => {
    const order: string[] = []
    const slow = (id: string, ms: number, fail = false) => () =>
      new Promise<void>((resolve, reject) =>
        setTimeout(() => {
          order.push(id)
          fail ? reject(new Error(id)) : resolve()
        }, ms)
      )
    const a = enqueue("234", slow("a", 30, true)).catch(() => undefined)
    const b = enqueue("234", slow("b", 1))
    const other = enqueue("999", slow("x", 5))
    await Promise.all([a, b, other])
    expect(order.indexOf("a")).toBeLessThan(order.indexOf("b"))
    expect(order[0]).toBe("x")
  })
})
