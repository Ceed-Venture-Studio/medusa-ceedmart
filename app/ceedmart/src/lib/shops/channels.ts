import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

// Shop channels: the sales channels created for physical shops
// (lib/shops/create-shop.ts marks them with metadata.ceedmart.code). A till
// signed in to a shop sees only the products linked to that channel, so
// every product is linked to every live shop — the same opt-out rule as the
// web channels (subscribers/web-location-auto-link.ts).

export const isShopChannel = (c: { metadata?: Record<string, any> | null; is_disabled?: boolean | null }) =>
  !c.is_disabled && typeof c.metadata?.ceedmart?.code === "string" && c.metadata.ceedmart.code.length > 0

export const getShopSalesChannelIds = async (container: MedusaContainer): Promise<string[]> => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "sales_channel",
    fields: ["id", "metadata", "is_disabled"],
    pagination: { skip: 0, take: 1_000 },
  })
  return (data as any[]).filter(isShopChannel).map((c) => c.id)
}
