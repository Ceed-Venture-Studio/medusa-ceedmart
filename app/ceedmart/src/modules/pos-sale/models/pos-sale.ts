import { model } from "@medusajs/framework/utils"

// One row per sale a till has sent, keyed by the id the till gave it.
//
// A till records a sale on the device first and sends it later, sometimes
// more than once: the connection drops after the server answered, the app
// restarts mid-send, two tabs drain the same queue. This row is what makes
// the second send return the first order instead of making another one.
// The unique index on pos_key is the guard, so two sends arriving at the
// same moment produce exactly one winner (see service.claim).

const PosSale = model
  .define("PosSale", {
    id: model.id({ prefix: "psale" }).primaryKey(),
    // Client-generated id for the sale (a ULID from the till).
    pos_key: model.text(),
    device_id: model.text().nullable(),
    // processing → done, or processing → failed (a resend may retry it).
    status: model.text(),
    // Set as soon as the order exists, so a retry repairs that order
    // (payment, fulfilment) rather than creating a second one.
    order_id: model.text().nullable(),
    attempts: model.number().default(1),
    last_error: model.text().nullable(),
  })
  .indexes([
    { on: ["pos_key"], unique: true },
    { on: ["order_id"] },
  ])

export default PosSale
