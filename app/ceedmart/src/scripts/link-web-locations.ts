import { linkProductsToSalesChannelWorkflow } from "@medusajs/core-flows"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { getWebSalesChannelIds } from "../lib/web-locations"
import { revalidateStorefront } from "../lib/storefront-revalidate"

// Put products on sale in every web location ("Web – <city>" channels),
// for products the web-location-auto-link subscriber missed.
//
// Finds published products that are in NO web channel at all — a product
// deliberately taken out of one city keeps its other cities and is left
// alone. Or name products with products=<id,…> to link exactly those.
//
// Dry run unless `apply` is passed:
//
//   npx medusa exec ./src/scripts/link-web-locations.ts [products=prod_1,…] [apply]

export default async function linkWebLocations({ container, args }: any) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const log = (m: string) => logger.info(`[link-web] ${m}`)

  const argv: string[] = (args ?? []).map((a: string) => a.replace(/^--/, ""))
  const apply = argv.includes("apply")
  const named = (argv.find((a) => a.startsWith("products="))?.slice(9) ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean)

  const webChannelIds = await getWebSalesChannelIds(container)
  if (!webChannelIds.length) throw new Error("No web location channels configured")
  log(`${webChannelIds.length} web channel(s)`)

  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "title", "status", "sales_channels.id"],
    filters: named.length ? { id: named } : { status: "published" },
    pagination: { skip: 0, take: 10_000 },
  })

  const plan: { id: string; title: string; missing: string[] }[] = []
  for (const p of products as any[]) {
    const linked = new Set((p.sales_channels ?? []).map((c: any) => c.id))
    const inAnyWeb = webChannelIds.some((id) => linked.has(id))
    if (!named.length && inAnyWeb) continue
    const missing = webChannelIds.filter((id) => !linked.has(id))
    if (missing.length) plan.push({ id: p.id, title: p.title, missing })
  }
  plan.forEach((p) => log(`link  ${p.title} → ${p.missing.length} channel(s)`))

  if (!apply) {
    log(`dry run: ${plan.length} product(s) would be linked. Pass "apply" to write.`)
    return
  }
  for (const channelId of webChannelIds) {
    const add = plan.filter((p) => p.missing.includes(channelId)).map((p) => p.id)
    if (add.length) {
      await linkProductsToSalesChannelWorkflow(container).run({ input: { id: channelId, add } })
    }
  }
  if (plan.length) await revalidateStorefront(container, ["products"], "link-web-locations")
  log(`linked ${plan.length} product(s)`)
}
