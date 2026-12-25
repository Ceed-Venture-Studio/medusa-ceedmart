// WhatsApp Cloud API settings, read from the backend env.
//
//   WHATSAPP_PHONE_NUMBER_ID   the business number messages come to and go from
//   WHATSAPP_ACCESS_TOKEN      a system-user token with whatsapp_business_messaging
//   WHATSAPP_APP_SECRET        the Meta app's secret: checks each webhook's signature
//   WHATSAPP_VERIFY_TOKEN      our own random string, typed into Meta's webhook setup
//   WHATSAPP_ALLOW_UNSIGNED    "true" only on staging while the app secret is missing
//   WHATSAPP_GRAPH_VERSION     Graph API version (default below)
//   WHATSAPP_SUPPORT_CONTACT   where "talk to a person" sends the customer (optional)

export const DEFAULT_GRAPH_VERSION = "v24.0"

export const whatsappConfig = () => ({
  phoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim(),
  accessToken: (process.env.WHATSAPP_ACCESS_TOKEN ?? "").trim(),
  appSecret: (process.env.WHATSAPP_APP_SECRET ?? "").trim(),
  verifyToken: (process.env.WHATSAPP_VERIFY_TOKEN ?? "").trim(),
  allowUnsigned: process.env.WHATSAPP_ALLOW_UNSIGNED === "true",
  graphVersion: (process.env.WHATSAPP_GRAPH_VERSION ?? "").trim() || DEFAULT_GRAPH_VERSION,
  supportContact: (process.env.WHATSAPP_SUPPORT_CONTACT ?? "").trim(),
})

export type WhatsappConfig = ReturnType<typeof whatsappConfig>
