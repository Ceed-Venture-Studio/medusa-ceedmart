import type { MedusaContainer } from "@medusajs/framework/types"
import { resolvePoliciesForVariants } from "../listing-policy"
import type { CommerceType } from "../order-categorization/types"
import { PREORDER_MODULE } from "../../modules/preorder"
import { LinePlan, planStockLines, SaleLine } from "./index"

// Container-facing side of lib/stock-on-sale: fetch listing policies and
// pre-order contracts for an order's lines, then let the pure rules decide.

export const planStockLinesForOrder = async (
  container: MedusaContainer,
  lines: SaleLine[]
): Promise<LinePlan> => {
  if (!lines.length) return { fulfil: [], skip: [] }

  const targets = lines
    .filter((l) => l.variant_id && l.product_id)
    .map((l) => ({ variantId: l.variant_id!, productId: l.product_id! }))

  const policies = await resolvePoliciesForVariants(container, targets)
  const commerceTypeByVariant = new Map<string, CommerceType>()
  for (const [variantId, policy] of policies) {
    commerceTypeByVariant.set(variantId, policy.commerceType)
  }

  const preorders: any = container.resolve(PREORDER_MODULE)
  const contracts = await preorders.listPreorderOrders(
    { line_item_id: lines.map((l) => l.id) },
    { select: ["line_item_id"] }
  )
  const preorderLineIds = new Set<string>(
    (contracts as any[]).map((c) => c.line_item_id).filter(Boolean)
  )

  return planStockLines(lines, commerceTypeByVariant, preorderLineIds)
}
