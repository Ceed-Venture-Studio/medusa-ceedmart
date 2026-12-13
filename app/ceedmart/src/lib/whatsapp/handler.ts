import type { Logger, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { WHATSAPP_MODULE } from "../../modules/whatsapp"
import { sendToAssistant } from "../assistant/smartai-chat"
import { chatCartFor } from "../smartai/cart"
import { markReadAndTyping, sendMessage } from "./client"
import { whatsappConfig, WhatsappConfig } from "./config"
import { checkoutMessage, formatAnswer, intentOf, replyToText, textMessage } from "./format"
import type { InboundMessage } from "./parse"
import { phoneCandidates, whatsappShopperId } from "./phone"

// One customer message, start to finish:
//   skip it if Meta already delivered it → blue ticks + "typing…" →
//   decide the shopper (customer by phone, else wa_<number>) →
//   checkout / talk-to-a-person shortcuts, or the SmartAI shopping assistant →
//   reply on WhatsApp.
//
// Messages from one number are handled in order (enqueue below); different
// numbers run side by side. The API runs on one instance with CPU kept on
// between requests (deploy-cloudrun.sh), so work after the webhook's 200 is safe.

const MAX_AGE_S = 23 * 60 * 60 // WhatsApp lets us reply within 24 h of their message
const BUSY_RETRIES = 2
const BUSY_WAIT_MS = 3000

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const SORRY_UNAVAILABLE = "Sorry, our shopping assistant is unavailable right now. Please try again in a little while."
const SORRY_TIMEOUT = "Sorry, that took too long. Please send your message again."
const SORRY_BUSY = "We’re getting a lot of messages right now. Please send that again in a minute."
const UNSUPPORTED =
  "For now I can only read text messages. Type what you’re looking for, for example “50kg rice” or “solar camera”."

type Shopper = { id: string; customerId: string | null; firstName: string | null }

const findShopper = async (container: MedusaContainer, msg: InboundMessage): Promise<Shopper> => {
  const fallbackName = msg.profileName?.split(/\s+/)[0]?.slice(0, 60) || null
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "customer",
      fields: ["id", "first_name", "has_account"],
      filters: { phone: phoneCandidates(msg.from) } as any,
    })
    const rows = (data as any[]) ?? []
    const best = rows.find((c) => c.has_account) ?? rows[0]
    if (best?.id) {
      return {
        id: best.id,
        customerId: best.id,
        firstName: (best.first_name ?? "").trim().slice(0, 60) || fallbackName,
      }
    }
  } catch {
    // No match is fine: they shop as a WhatsApp guest.
  }
  return { id: whatsappShopperId(msg.from), customerId: null, firstName: fallbackName }
}

const conversationFor = async (svc: any, msg: InboundMessage, shopper: Shopper) => {
  const now = new Date()
  const [row] = await svc.listWhatsappConversations({ wa_id: msg.from }, { take: 1 })
  if (!row) {
    return svc.createWhatsappConversations({
      wa_id: msg.from,
      shopper_id: shopper.id,
      customer_id: shopper.customerId,
      profile_name: msg.profileName,
      last_inbound_at: now,
    })
  }
  const shopperChanged = row.shopper_id !== shopper.id
  return svc.updateWhatsappConversations({
    id: row.id,
    shopper_id: shopper.id,
    customer_id: shopper.customerId,
    profile_name: msg.profileName ?? row.profile_name,
    last_inbound_at: now,
    // A SmartAI session belongs to one shopper; a new shopper starts afresh.
    ...(shopperChanged ? { smartai_session_id: null } : {}),
  })
}

const askAssistant = async (
  svc: any,
  conv: any,
  shopper: Shopper,
  text: string,
  msg: InboundMessage,
  logger: Logger
) => {
  let sessionId: string | null = conv.smartai_session_id ?? null
  let requestId = msg.messageId
  for (let attempt = 0; ; attempt++) {
    const answer = await sendToAssistant(
      { shopperId: shopper.id, firstName: shopper.firstName, sessionId, message: text, requestId, channel: "whatsapp" },
      logger
    )
    const code = (answer.body as any)?.error?.code
    if (answer.status === 404 && code === "session_not_found" && sessionId) {
      // SmartAI forgot the session: start a new one with the same message.
      sessionId = null
      requestId = `${msg.messageId}:new`
      await svc.updateWhatsappConversations({ id: conv.id, smartai_session_id: null })
      continue
    }
    if (answer.status === 409 && attempt < BUSY_RETRIES) {
      await sleep(BUSY_WAIT_MS)
      continue
    }
    return answer
  }
}

export const handleInbound = async (container: MedusaContainer, msg: InboundMessage, cfg: WhatsappConfig = whatsappConfig()) => {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const svc: any = container.resolve(WHATSAPP_MODULE)

  const [seen] = await svc.listWhatsappInboundMessages({ wa_message_id: msg.messageId }, { take: 1 })
  if (seen) return "duplicate"
  const record = await svc.createWhatsappInboundMessages({
    wa_message_id: msg.messageId,
    wa_id: msg.from,
    kind: msg.kind,
  })
  const finish = (status: string, error?: string) =>
    svc.updateWhatsappInboundMessages({ id: record.id, status, ...(error ? { error } : {}) }).catch(() => undefined)

  if (Date.now() / 1000 - msg.timestamp > MAX_AGE_S) {
    await finish("expired")
    return "expired"
  }

  await markReadAndTyping(cfg, msg.messageId, logger)
  const shopper = await findShopper(container, msg)
  const conv = await conversationFor(svc, msg, shopper)
  const send = (m: Parameters<typeof sendMessage>[2]) => sendMessage(cfg, msg.from, m, logger)

  try {
    if (msg.kind === "unsupported") {
      await send(textMessage(UNSUPPORTED))
      await finish("unsupported")
      return "unsupported"
    }

    const text = msg.kind === "reply" ? replyToText(msg.replyId, msg.text) : msg.text
    const intent = intentOf(msg.text, msg.replyId)

    if (intent === "checkout") {
      const cart = await chatCartFor(container, shopper.id)
      if (!cart.item_count) {
        await send(textMessage("Your cart is empty. Tell me what you’d like to buy and I’ll add it."))
      } else if (!cart.checkout_url) {
        logger.error("[whatsapp] checkout link unavailable — check the storefront URL setting for SmartAI carts")
        await send(textMessage(SORRY_UNAVAILABLE))
      } else {
        await send(checkoutMessage(cart.checkout_url, cart.item_count))
      }
      logger.info(`[whatsapp] shopper=${shopper.id} message=${msg.messageId} checkout items=${cart.item_count}`)
      await finish("processed")
      return "checkout"
    }

    if (intent === "agent") {
      await svc.updateWhatsappConversations({ id: conv.id, handoff_requested_at: new Date() })
      await send(
        textMessage(
          cfg.supportContact
            ? `Our team will be happy to help. Reach them on ${cfg.supportContact}.`
            : "Thanks — someone from our team will reply to you here as soon as possible."
        )
      )
      logger.info(`[whatsapp] shopper=${shopper.id} message=${msg.messageId} asked for a person`)
      await finish("processed")
      return "agent"
    }

    const answer = await askAssistant(svc, conv, shopper, (text ?? "").slice(0, 2000), msg, logger)
    if (answer.status !== 200) {
      await send(textMessage(answer.status === 429 ? SORRY_BUSY : answer.status === 504 ? SORRY_TIMEOUT : SORRY_UNAVAILABLE))
      await finish("failed", `smartai ${answer.status}`)
      return "failed"
    }

    const body: any = answer.body
    if (typeof body?.session_id === "string" && body.session_id !== conv.smartai_session_id) {
      await svc.updateWhatsappConversations({ id: conv.id, smartai_session_id: body.session_id })
    }
    for (const m of formatAnswer(body)) await send(m)
    await finish("processed")
    return "answered"
  } catch (err: any) {
    logger.error(`[whatsapp] message=${msg.messageId} failed: ${err?.message ?? err}`)
    await send(textMessage(SORRY_UNAVAILABLE))
    await finish("failed", String(err?.message ?? err).slice(0, 500))
    return "failed"
  }
}

// ── One number at a time ────────────────────────────────────────────────

const queues = new Map<string, Promise<unknown>>()

/** Runs `job` after every earlier job for the same number has finished. */
export const enqueue = (key: string, job: () => Promise<unknown>) => {
  const prev = queues.get(key) ?? Promise.resolve()
  const next = prev.then(job, job).finally(() => {
    if (queues.get(key) === next) queues.delete(key)
  })
  queues.set(key, next)
  return next
}
