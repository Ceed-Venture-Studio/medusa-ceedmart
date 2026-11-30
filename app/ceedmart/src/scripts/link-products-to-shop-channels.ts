import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { linkProductsToSalesChannelWorkflow } from "@medusajs/core-flows"
import { getShopSalesChannelIds } from "../lib/shops/channels"

// One-off: link every existing product to every live shop channel, so every
// till lists every product (subscribers/web-location-auto-link.ts does this
// for new products). Preview by default; pass `apply` to write.
//
//   yarn medusa exec ./src/scripts/link-products-to-shop-channels.ts          # preview
//   yarn medusa exec ./src/scripts/link-products-to-shop-channels.ts apply    # write
//
// Idempotent: products already in a channel are skipped.

const BATCH = 100

export default async function linkProductsToShopChannels({ container, args }: ExecArgs) {
  const apply = (args ?? []).includes("apply")
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const shopIds = await getShopSalesChannelIds(container)
  const { data: channels } = await query.graph({ entity: "sales_channel", fields: ["id", "name"], filters: { id: shopIds } })
  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "status"],
    pagination: { skip: 0, take: 100_000 },
  })
  const productIds = (products as any[]).map((p) => p.id)
  logger.info(`${productIds.length} products; shop channels: ${(channels as any[]).map((c) => c.name).join(", ") || "none"}`)

  for (const channel of channels as any[]) {
    const { data: links } = await query.graph({
      entity: "product_sales_channel",
      fields: ["product_id"],
      filters: { sales_channel_id: channel.id },
      pagination: { skip: 0, take: 100_000 },
    })
    const linked = new Set((links as any[]).map((l) => l.product_id))
    const missing = productIds.filter((id) => !linked.has(id))
    logger.info(`${channel.name}: ${linked.size} linked, ${missing.length} to add${apply ? "" : " (preview — pass `apply` to write)"}`)
    if (!apply) continue
    for (let i = 0; i < missing.length; i += BATCH) {
      await linkProductsToSalesChannelWorkflow(container).run({
        input: { id: channel.id, add: missing.slice(i, i + BATCH) },
      })
    }
    logger.info(`${channel.name}: added ${missing.length}`)
  }
}
