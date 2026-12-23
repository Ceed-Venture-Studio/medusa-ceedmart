import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { capturePosPayment } from "../../../../../lib/pos/capture-payment"

// POS payment recording with explicit provider id, used by tills that still
// check out in six calls. Tills from 0.6 send the whole sale to POST
// /pos/sales instead. The lifecycle — and why it doesn't use Medusa's
// mark-as-paid — is in lib/pos/capture-payment.ts.
//
// Fulfilling at the end is what keeps stock honest: placing an order only
// RESERVES stock, and the physical count does not move until a fulfillment
// exists. See lib/pos/fulfill.ts. Pre-order lines stay reserved and the
// fulfilments are marked delivered (lib/pos/capture-payment.ts).

type Body = { provider_id: string }

export const POST = async (
  req: AuthenticatedMedusaRequest<Body>,
  res: MedusaResponse
) => {
  const { order_id } = req.params
  const outcome = await capturePosPayment(
    req.scope,
    order_id,
    req.body?.provider_id,
    req.auth_context.actor_id
  )
  res.json({
    ok: true,
    order_id,
    ...(outcome.already_captured
      ? { already_captured: true }
      : { payment_id: outcome.payment_id, provider_id: outcome.provider_id }),
    fulfilled: outcome.fulfilled,
    fulfillment_ids: outcome.fulfillment_ids,
    fulfillment_error: outcome.fulfillment_error,
  })
}
