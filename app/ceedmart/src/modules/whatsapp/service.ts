import { MedusaService } from "@medusajs/framework/utils"
import WhatsappConversation from "./models/conversation"
import WhatsappInboundMessage from "./models/inbound-message"

export default class WhatsappModuleService extends MedusaService({
  WhatsappConversation,
  WhatsappInboundMessage,
}) {}
