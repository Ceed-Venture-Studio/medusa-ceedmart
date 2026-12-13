import type { Logger } from "@medusajs/framework/types"
import type { WhatsappConfig } from "./config"
import type { OutboundMessage } from "./format"

// Sends messages through the WhatsApp Cloud API (POST /<phone-number-id>/messages).
// Failures are logged with Meta's error code and never thrown: one failed
// reply must not stop the next customer's messages.

const SEND_TIMEOUT_MS = 15_000

const post = async (cfg: WhatsappConfig, payload: Record<string, unknown>, logger: Logger, what: string) => {
  try {
    const r = await fetch(`https://graph.facebook.com/${cfg.graphVersion}/${cfg.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
    if (r.ok) return true
    let code = ""
    try {
      const err = ((await r.json()) as any)?.error
      code = [err?.code, err?.error_subcode, err?.type].filter(Boolean).join("/")
    } catch {
      // Body is not JSON; the status says enough.
    }
    logger.warn(`[whatsapp] ${what} failed: ${r.status}${code ? ` ${code}` : ""}`)
    if (r.status === 401) logger.error("[whatsapp] access token rejected — check WHATSAPP_ACCESS_TOKEN")
    return false
  } catch (err: any) {
    logger.warn(`[whatsapp] ${what} failed: ${err?.name === "TimeoutError" ? "timeout" : err?.message ?? err}`)
    return false
  }
}

export const sendMessage = (cfg: WhatsappConfig, to: string, msg: OutboundMessage, logger: Logger) =>
  post(cfg, { recipient_type: "individual", to, ...msg }, logger, `send ${msg.type}`)

/** Blue ticks plus "typing…" while the assistant thinks (lasts until we reply, or 25 s). */
export const markReadAndTyping = (cfg: WhatsappConfig, messageId: string, logger: Logger) =>
  post(cfg, { status: "read", message_id: messageId, typing_indicator: { type: "text" } }, logger, "mark read")
