import { model } from "@medusajs/framework/utils"

// Every message Meta delivered, by its WhatsApp message id (wamid).
//
// Meta redelivers a webhook it thinks failed, so a wamid seen before is
// skipped. Only ids and outcome are kept — never the customer's words.

const WhatsappInboundMessage = model
  .define("WhatsappInboundMessage", {
    id: model.id({ prefix: "wam" }).primaryKey(),
    wa_message_id: model.text(),
    wa_id: model.text(),
    kind: model.text(),
    status: model.text().default("received"),
    error: model.text().nullable(),
  })
  .indexes([
    { on: ["wa_message_id"], unique: true, where: "deleted_at IS NULL" },
    { on: ["wa_id"] },
  ])

export default WhatsappInboundMessage
