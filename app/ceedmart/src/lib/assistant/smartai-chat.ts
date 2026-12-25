import type { Logger } from "@medusajs/framework/types"
import { assistantConfig } from "./shopper"
import { AppAnswer, TIMEOUT_ANSWER, translateSmartaiAnswer } from "./translate"

// One message to SmartAI's shopping assistant (integration guide §3).
//
// Shared by the app's chat route and the WhatsApp webhook: the caller
// decides who the shopper is; this adds SmartAI's business key, forwards the
// message to POST /api/v3/commerce/chat and returns SmartAI's answer,
// rewritten by translateSmartaiAnswer so key/billing/setup errors never look
// like the shopper's own problem.

const SMARTAI_TIMEOUT_MS = 45_000

export type AssistantTurn = {
  shopperId: string
  firstName?: string | null
  sessionId?: string | null
  /** null opens a conversation with SmartAI's greeting. */
  message: string | null
  /** Reused when a message is resent, so the turn runs and is charged once. */
  requestId: string
  /** Log prefix, e.g. "assistant" or "whatsapp". */
  channel: string
}

export const sendToAssistant = async (turn: AssistantTurn, logger: Logger): Promise<AppAnswer> => {
  const { smartaiUrl, commerceKey } = assistantConfig()
  if (!commerceKey) {
    return {
      status: 503,
      body: { error: { code: "assistant_unavailable", message: "The shopping assistant is not set up." } },
    }
  }

  const started = Date.now()
  let status: number
  let body: unknown
  let retryAfter: string | null = null
  try {
    const r = await fetch(`${smartaiUrl}/api/v3/commerce/chat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${commerceKey}`,
        "X-Shopper-Id": turn.shopperId,
        ...(turn.firstName ? { "X-Shopper-Name": turn.firstName } : {}),
        "Idempotency-Key": turn.requestId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ...(turn.sessionId ? { session_id: turn.sessionId } : {}),
        message: turn.message,
      }),
      signal: AbortSignal.timeout(SMARTAI_TIMEOUT_MS),
    })
    status = r.status
    retryAfter = r.headers.get("retry-after")
    const text = await r.text()
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = text
    }
  } catch (err: any) {
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError"
    logger.warn(
      `[${turn.channel}] shopper=${turn.shopperId} request=${turn.requestId} ` +
        `${timedOut ? "timeout" : `unreachable: ${err?.message ?? err}`} ${Date.now() - started}ms`
    )
    return timedOut ? TIMEOUT_ANSWER : translateSmartaiAnswer(502, null, null)
  }

  const answer = translateSmartaiAnswer(status, body, retryAfter)
  const turnId = (body as any)?.turn_id
  const code = (body as any)?.error?.code
  // Ids and outcome only — never the shopper's words.
  logger.info(
    `[${turn.channel}] shopper=${turn.shopperId} request=${turn.requestId} smartai=${status}${code ? `:${code}` : ""}` +
      `${turnId ? ` turn=${turnId}` : ""} → ${answer.status} ${Date.now() - started}ms`
  )
  if (answer.hidden) {
    logger.error(
      `[${turn.channel}] SmartAI ${answer.hidden.status} ${answer.hidden.code ?? "(no code)"} — check SMARTAI_COMMERCE_KEY, the wallet, or the MCP registration`
    )
  }
  return answer
}
