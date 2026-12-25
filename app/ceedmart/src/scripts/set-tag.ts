import { updateProductsWorkflow } from "@medusajs/core-flows"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

// Add a product tag to some products and take it off others, keeping every
// other tag each product has. Runs through updateProductsWorkflow so the
// usual product.updated events fire (storefront cache, search, tills).
//
// Dry run unless `apply` is passed:
//
//   npx medusa exec ./src/scripts/set-tag.ts tag=Featured \
//     add=prod_1,prod_2 remove=prod_3 [apply]
//
// Idempotent: products that already have (or lack) the tag are skipped.

export default async function setTag({ container, args }: any) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const log = (m: string) => logger.info(`[set-tag] ${m}`)

  const argv: string[] = (args ?? []).map((a: string) => a.replace(/^--/, ""))
  const arg = (n: string) => argv.find((a) => a.startsWith(`${n}=`))?.slice(n.length + 1)
  const ids = (n: string) => (arg(n) ?? "").split(",").map((s) => s.trim()).filter(Boolean)
  const apply = argv.includes("apply")
  const tagValue = arg("tag")
  const add = ids("add")
  const remove = ids("remove")
  if (!tagValue || (!add.length && !remove.length)) {
    throw new Error("Usage: tag=<value> add=<id,…> remove=<id,…> [apply]")
  }
  const overlap = add.filter((id) => remove.includes(id))
  if (overlap.length) throw new Error(`In both add and remove: ${overlap.join(", ")}`)

  const { data: tags } = await query.graph({
    entity: "product_tag",
    fields: ["id", "value"],
    filters: { value: tagValue },
  })
  const tag = (tags as any[])[0]
  if (!tag) throw new Error(`Tag "${tagValue}" not found`)

  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "title", "status", "tags.id", "tags.value"],
    filters: { id: [...add, ...remove] },
  })
  const byId = new Map((products as any[]).map((p) => [p.id, p]))
  const missing = [...add, ...remove].filter((id) => !byId.has(id))
  if (missing.length) throw new Error(`Products not found: ${missing.join(", ")}`)

  const updates: { id: string; tag_ids: string[] }[] = []
  const plan = (id: string, adding: boolean) => {
    const p = byId.get(id)
    const current: string[] = (p.tags ?? []).map((t: any) => t.id)
    const has = current.includes(tag.id)
    if (adding === has) {
      log(`skip   ${p.title} (already ${has ? "tagged" : "untagged"})`)
      return
    }
    log(`${adding ? "add   " : "remove"} ${p.title} [${p.status}]`)
    updates.push({
      id,
      tag_ids: adding ? [...current, tag.id] : current.filter((t) => t !== tag.id),
    })
  }
  add.forEach((id) => plan(id, true))
  remove.forEach((id) => plan(id, false))

  if (!apply) {
    log(`dry run: ${updates.length} product(s) would change. Pass "apply" to write.`)
    return
  }
  if (updates.length) {
    await updateProductsWorkflow(container).run({ input: { products: updates } })
  }
  log(`updated ${updates.length} product(s)`)
}
