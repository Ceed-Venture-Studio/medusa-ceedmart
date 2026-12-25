import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { whatsappConfig } from "../../../lib/whatsapp/config"
import { enqueue, handleInbound } from "../../../lib/whatsapp/handler"
import { parseWebhook } from "../../../lib/whatsapp/parse"
import { validSignature } from "../../../lib/whatsapp/signature"

// WhatsApp Cloud API webhook (Meta app → WhatsApp → Configuration).
//
// GET  — Meta's one-time check when the callback URL is saved: echo
//        hub.challenge if hub.verify_token matches WHATSAPP_VERIFY_TOKEN.
// POST — customer messages. The signature is checked against the raw body
//        (middlewares.ts keeps it), Meta gets its 200 at once, and each
//        message is answered in the background, in order per number
//        (lib/whatsapp/handler). Meta resends anything not acknowledged
//        quickly; the handler skips message ids it has seen.

const queryParam = (req: MedusaRequest, key: string): string | undefined => {
  const q: any = req.query ?? {}
  const flat = q[`hub.${key}`]
  const nested = q.hub?.[key]
  const v = flat ?? nested
  return typeof v === "string" ? v : undefined
}

export const GET = async (req: MedusaRequest, res: MedusaResponse) => {
  const { verifyToken } = whatsappConfig()
  const mode = queryParam(req, "mode")
  const token = queryParam(req, "verify_token")
  const challenge = queryParam(req, "challenge")
  if (mode === "subscribe" && verifyToken && token === verifyToken && challenge) {
    res.setHeader("Content-Type", "text/plain")
    return res.status(200).send(challenge)
  }
  return res.status(403).send("Forbidden")
}

let warnedUnsigned = false

export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  const cfg = whatsappConfig()

  if (!cfg.phoneNumberId || !cfg.accessToken) {
    logger.error("[whatsapp] webhook received but WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN are not set")
    return res.status(503).send("Not configured")
  }

  if (cfg.appSecret) {
    if (!validSignature((req as any).rawBody, req.headers["x-hub-signature-256"], cfg.appSecret)) {
      logger.warn("[whatsapp] rejected a webhook with a missing or wrong signature")
      return res.status(401).send("Invalid signature")
    }
  } else if (!cfg.allowUnsigned) {
    logger.error("[whatsapp] WHATSAPP_APP_SECRET is not set: webhooks are refused (set WHATSAPP_ALLOW_UNSIGNED=true only on staging)")
    return res.status(401).send("Not configured")
  } else if (!warnedUnsigned) {
    warnedUnsigned = true
    logger.warn("[whatsapp] WHATSAPP_APP_SECRET is not set: accepting unsigned webhooks (staging only)")
  }

  const messages = parseWebhook(req.body, cfg.phoneNumberId)
  res.status(200).send("OK")

  for (const msg of messages) {
    enqueue(msg.from, () =>
      handleInbound(req.scope, msg, cfg).catch((err: any) =>
        logger.error(`[whatsapp] message=${msg.messageId} crashed: ${err?.message ?? err}`)
      )
    )
  }
}
