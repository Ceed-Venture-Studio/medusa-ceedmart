import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

// One variant sells one unit of its own stock (D18 in
// docs/inventory-manager-decisions.md).
//
// Medusa lets a variant consume N units of an inventory item
// (`required_quantity`) for kits and bundles. Ceedmart does not use that: pack
// sizes are separate variants with their own stock, and every non-1 value
// found in production was a stock count typed into the wrong field (a mouse
// that removed 8 from stock per sale). So any admin product write carrying a
// required_quantity other than 1 is refused.
//
// The body is searched rather than matched route by route: the field turns up
// on the single and batch variant ↔ inventory-item routes and nested inside
// variants on product create/update, and a search covers routes Medusa adds
// later too.

/** Path of the first required_quantity that is not exactly 1, or null. */
export const findRequiredQuantityViolation = (
  value: unknown,
  path = "body"
): string | null => {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = findRequiredQuantityViolation(value[i], `${path}[${i}]`)
      if (found) return found
    }
    return null
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (key === "required_quantity" && Number(child) !== 1) {
        return `${path}.${key}`
      }
      const found = findRequiredQuantityViolation(child, `${path}.${key}`)
      if (found) return found
    }
  }
  return null
}

export const rejectRequiredQuantity = (
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction
) => {
  const violation = findRequiredQuantityViolation(req.body)
  if (!violation) return next()
  next(
    new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Required quantity must be 1 (${violation}). Ceedmart sells pack ` +
        `sizes as separate variants, each with its own stock, so one variant ` +
        `always uses one unit of its inventory item. To change how many are ` +
        `in stock, edit the stock level instead.`
    )
  )
}
