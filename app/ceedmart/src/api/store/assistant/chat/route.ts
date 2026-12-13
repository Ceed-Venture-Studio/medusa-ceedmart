import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { randomUUID } from "node:crypto"
import { parseChatBody } from "../../../../lib/assistant/request"
import { resolveShopper } from "../../../../lib/assistant/shopper"
import { sendToAssistant } from "../../../../lib/assistant/smartai-chat"

// POST /store/assistant/chat   { session_id?, message?, client_message_id? }
//
// The app's only door to SmartAI's shopping assistant (integration guide §3).
// The server decides who is chatting (signed-in customer, or a guest token
// it issued), adds SmartAI's business key, and forwards one message to
// POST /api/v3/commerce/chat. SmartAI runs the turn against Ceedmart's
// shopping MCP and answers with the reply, product cards and the cart.
//
// The key never leaves the server. SmartAI's key/billing/setup errors are
// rewritten to 503 so the app never mistakes them for its own session
// expiring (lib/assistant/translate).

export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)

  const shopper = await resolveShopper(req)
  if (!shopper) {
    // Not 401: a 401 means "your session expired" to the app.
    return res.status(403).json({
      error: {
        code: "shopper_required",
        message: "Sign in, or get a guest pass from POST /store/assistant/guest.",
      },
    })
  }

  const parsed = parseChatBody(req.body)
  if (!parsed.ok) {
    return res.status(400).json({ error: { code: "invalid_request", message: parsed.message } })
  }
  const { session_id, message, client_message_id } = parsed.value

  const answer = await sendToAssistant(
    {
      shopperId: shopper.id,
      firstName: shopper.firstName,
      sessionId: session_id,
      message,
      requestId: client_message_id ?? randomUUID(),
      channel: "assistant",
    },
    logger
  )
  if (answer.retryAfter) res.setHeader("Retry-After", answer.retryAfter)
  return res.status(answer.status).json(answer.body)
}
