import { createHmac, timingSafeEqual } from "node:crypto"

// Meta signs every webhook POST: X-Hub-Signature-256 = "sha256=" + the
// HMAC-SHA256 of the exact request bytes, keyed with the app secret. The
// bytes must be the raw body, before JSON parsing changes them.

export const validSignature = (
  rawBody: Buffer | string | undefined | null,
  header: unknown,
  appSecret: string
): boolean => {
  if (!appSecret || rawBody == null) return false
  if (typeof header !== "string" || !header.startsWith("sha256=")) return false
  const given = header.slice("sha256=".length).trim().toLowerCase()
  const expected = createHmac("sha256", appSecret).update(rawBody).digest("hex")
  if (given.length !== expected.length) return false
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected))
}
