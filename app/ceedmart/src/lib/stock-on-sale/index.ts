import type { CommerceType } from "../order-categorization/types"

// Stock leaves the system when an item is sold (docs/inventory-manager-decisions.md, D19).
//
// Medusa splits a sale in two: placing an order RESERVES stock, and only a
// fulfilment takes it off stocked_quantity. Ceedmart does not use that gap,
// so every order is fulfilled the moment it is placed and reserved stays at
// zero. These are the pure rules for what that applies to; the subscriber
// (subscribers/fulfil-on-sale.ts) and the backfill script fetch the rows and
// apply them.
//
// Only ordinary shelf stock is fulfilled. A pre-order is flown in weeks
// later, a custom build is assembled to a quote and an auction lot is held
// for its winner: none of them has left a shelf when the order is placed,
// and fulfilling them would push stocked_quantity below zero.

export type SaleLine = {
  id: string
  variant_id?: string | null
  product_id?: string | null
}

export type LinePlan = {
  fulfil: string[]
  skip: { id: string; reason: string }[]
}

/**
 * Orders the till fulfils itself, after payment, in
 * /pos/orders/:id/record-payment. Fulfilling them on order.placed would take
 * stock out before the cashier has the money.
 */
export const isTillSale = (metadata: Record<string, any> | null | undefined) =>
  metadata?.ceedmart?.channel === "in-store"

/**
 * Split an order's lines into those to fulfil now and those to leave.
 *
 * `commerceTypeByVariant` comes from the listing policy (lib/listing-policy);
 * a variant missing from it is standard stock. `preorderLineIds` are lines
 * already captured as pre-order contracts — checked as well as the policy,
 * because a policy can be withdrawn after the sale.
 */
export const planStockLines = (
  lines: SaleLine[],
  commerceTypeByVariant: Map<string, CommerceType>,
  preorderLineIds: Set<string>
): LinePlan => {
  const plan: LinePlan = { fulfil: [], skip: [] }
  for (const line of lines) {
    if (preorderLineIds.has(line.id)) {
      plan.skip.push({ id: line.id, reason: "pre-order contract" })
      continue
    }
    const type =
      (line.variant_id && commerceTypeByVariant.get(line.variant_id)) ||
      "standard"
    if (type !== "standard") {
      plan.skip.push({ id: line.id, reason: `${type} line` })
      continue
    }
    plan.fulfil.push(line.id)
  }
  return plan
}
