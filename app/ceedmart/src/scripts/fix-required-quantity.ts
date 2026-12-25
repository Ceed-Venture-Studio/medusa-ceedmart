import { updateLinksWorkflow } from "@medusajs/core-flows"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

// Set every variant ↔ inventory-item link back to required_quantity = 1
// (D18 in docs/inventory-manager-decisions.md).
//
// Production on 2026-11-19 had 14 links above 1, nearly all created on
// 2026-06-29 and apparently stock counts typed into the wrong field: the DELL
// N231 mouse removed 8 from stock per sale and showed an eighth of its real
// stock, a Lenovo Ideapad removed 5. The admin now refuses non-1 values
// (lib/required-quantity); this clears the ones already there.
//
// Only required_quantity changes. stocked_quantity is untouched, so after the
// fix a variant shows its full stock and a sale removes one unit.
//
// It also LISTS inventory items shared by more than one variant, for ops to
// review by hand — some are deliberate (one product listed twice), some are
// mis-links (a keyboard on the mouse's stock record). It does not change
// those.
//
// Dry run unless `apply` is passed. Keep genuine bundles out with
// keep=<variant_id>,<variant_id>:
//
//   npx medusa exec ./src/scripts/fix-required-quantity.ts
//   npx medusa exec ./src/scripts/fix-required-quantity.ts apply keep=variant_01…,variant_01…
//
// See the medusa-exec env note before pointing this at production: the CLI
// always loads app/ceedmart/.env, so production values must be exported
// explicitly and DATABASE_URL checked.
//
// Idempotent: a second run finds nothing to change.

export default async function fixRequiredQuantity({ container, args }: any) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const argv: string[] = (args ?? []).map((a: string) => a.replace(/^--/, ""))
  const apply = argv.includes("apply")
  const keep = new Set(
    (argv.find((a) => a.startsWith("keep="))?.slice(5) ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  )

  const { data: links } = await query.graph({
    entity: "product_variant_inventory_item",
    fields: ["variant_id", "inventory_item_id", "required_quantity"],
    pagination: { skip: 0, take: 100_000 },
  })

  const variantIds = [...new Set((links as any[]).map((l) => l.variant_id))]
  const { data: variants } = await query.graph({
    entity: "variant",
    fields: ["id", "title", "sku", "product.title"],
    filters: { id: variantIds },
    pagination: { skip: 0, take: 100_000 },
  })
  const label = new Map<string, string>(
    (variants as any[]).map((v) => [
      v.id,
      `${v.product?.title ?? "?"} — ${v.title ?? "?"}${v.sku ? ` (SKU ${v.sku})` : ""}`,
    ])
  )
  // A link whose variant is deleted is not returned by the variant query.
  const live = (links as any[]).filter((l) => label.has(l.variant_id))

  // ── Links to fix ─────────────────────────────────────────────────────
  const wrong = live.filter((l) => Number(l.required_quantity) !== 1)
  const toFix = wrong.filter((l) => !keep.has(l.variant_id))
  const kept = wrong.filter((l) => keep.has(l.variant_id))

  logger.info(`[required-qty] ${wrong.length} link(s) with required_quantity ≠ 1`)
  for (const l of toFix) {
    logger.info(
      `  fix   ×${l.required_quantity} → ×1  ${label.get(l.variant_id)}  ` +
        `[${l.variant_id} → ${l.inventory_item_id}]`
    )
  }
  for (const l of kept) {
    logger.info(
      `  keep  ×${l.required_quantity}        ${label.get(l.variant_id)}  [${l.variant_id}]`
    )
  }

  // ── Shared stock records: report only ────────────────────────────────
  const byItem = new Map<string, string[]>()
  for (const l of live) {
    byItem.set(l.inventory_item_id, [...(byItem.get(l.inventory_item_id) ?? []), l.variant_id])
  }
  const shared = [...byItem].filter(([, vs]) => vs.length > 1)
  if (shared.length) {
    logger.info(
      `[required-qty] ${shared.length} inventory item(s) shared by several variants — not changed, review by hand:`
    )
    for (const [item, vs] of shared) {
      logger.info(`  ${item}: ${vs.map((v) => label.get(v)).join("  |  ")}`)
    }
  }

  if (!toFix.length) {
    logger.info("[required-qty] nothing to fix")
    return
  }
  if (!apply) {
    logger.info("[required-qty] DRY RUN — nothing changed. Re-run with apply.")
    return
  }

  await updateLinksWorkflow(container).run({
    input: toFix.map((l) => ({
      [Modules.PRODUCT]: { variant_id: l.variant_id },
      [Modules.INVENTORY]: { inventory_item_id: l.inventory_item_id },
      data: { required_quantity: 1 },
    })),
  })
  logger.info(`[required-qty] set ${toFix.length} link(s) to 1`)
}
