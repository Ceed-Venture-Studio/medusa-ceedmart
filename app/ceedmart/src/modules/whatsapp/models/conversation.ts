import { model } from "@medusajs/framework/utils"

// One row per WhatsApp number that has messaged Ceedmart.
//
// shopper_id is what SmartAI and the shopping MCP see (and the key of the
// shopper's chat cart): the Medusa customer id when the number belongs to a
// customer, otherwise "wa_<number>". The SmartAI session is kept per shopper,
// so it is cleared whenever shopper_id changes.

const WhatsappConversation = model
  .define("WhatsappConversation", {
    id: model.id({ prefix: "wac" }).primaryKey(),
    wa_id: model.text(),
    shopper_id: model.text(),
    customer_id: model.text().nullable(),
    smartai_session_id: model.text().nullable(),
    profile_name: model.text().nullable(),
    last_inbound_at: model.dateTime().nullable(),
    handoff_requested_at: model.dateTime().nullable(),
  })
  .indexes([{ on: ["wa_id"], unique: true, where: "deleted_at IS NULL" }])

export default WhatsappConversation
