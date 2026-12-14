import {
  updateCollectionsWorkflow,
  updateProductCategoriesWorkflow,
  updateProductsWorkflow,
  updateProductVariantsWorkflow,
} from "@medusajs/core-flows"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

// Tidy names that shoppers and Google see: category and collection names
// (stray spaces, plus the typos in FIXES), and product and variant titles
// that contain a misspelling from WORD_FIXES. Handles (the URLs) are never
// touched, so no link breaks.
//
// Dry run unless `apply` is passed:
//
//   npx medusa exec ./src/scripts/fix-catalog-names.ts [apply]
//
// Idempotent: names that are already right are skipped.

const FIXES: Record<string, string> = {
  "Sloar Fan": "Solar Fan",
  IPhone: "iPhone",
  Ipad: "iPad",
}

// Misspellings inside product and variant titles. Only titles containing
// one of these are changed; those also get "Rice- 5kg" → "Rice 5kg".
const WORD_FIXES: Record<string, string> = {
  Basmatti: "Basmati",
}

const fixWords = (s: string) => {
  let out = s
  for (const [bad, good] of Object.entries(WORD_FIXES)) {
    out = out.replace(new RegExp(`\\b${bad}\\b`, "g"), good)
  }
  return out === s ? s : out.replace(/\s*-\s*(?=\d)/g, " ").replace(/\s+/g, " ").trim()
}

const tidy = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim()
  return FIXES[t] ?? t
}

export default async function fixCatalogNames({ container, args }: any) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const log = (m: string) => logger.info(`[fix-catalog-names] ${m}`)
  const apply = (args ?? []).some((a: string) => a.replace(/^--/, "") === "apply")

  const { data: categories } = await query.graph({
    entity: "product_category",
    fields: ["id", "handle", "name"],
  })
  const { data: collections } = await query.graph({
    entity: "product_collection",
    fields: ["id", "handle", "title"],
  })

  const catFixes = categories
    .filter((c: any) => tidy(c.name) !== c.name)
    .map((c: any) => ({ id: c.id, handle: c.handle, from: c.name, to: tidy(c.name) }))
  const colFixes = collections
    .filter((c: any) => tidy(c.title) !== c.title)
    .map((c: any) => ({ id: c.id, handle: c.handle, from: c.title, to: tidy(c.title) }))

  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "handle", "title", "variants.id", "variants.title"],
  })
  const prodFixes = products
    .filter((p: any) => fixWords(p.title) !== p.title)
    .map((p: any) => ({ id: p.id, handle: p.handle, from: p.title, to: fixWords(p.title) }))
  const varFixes = products.flatMap((p: any) =>
    (p.variants ?? [])
      .filter((v: any) => v.title && fixWords(v.title) !== v.title)
      .map((v: any) => ({ id: v.id, handle: p.handle, from: v.title, to: fixWords(v.title) }))
  )

  for (const f of prodFixes) log(`product ${f.handle}: ${JSON.stringify(f.from)} → ${JSON.stringify(f.to)}`)
  for (const f of varFixes) log(`variant of ${f.handle}: ${JSON.stringify(f.from)} → ${JSON.stringify(f.to)}`)
  for (const f of catFixes) log(`category ${f.handle}: ${JSON.stringify(f.from)} → ${JSON.stringify(f.to)}`)
  for (const f of colFixes) log(`collection ${f.handle}: ${JSON.stringify(f.from)} → ${JSON.stringify(f.to)}`)
  if (!catFixes.length && !colFixes.length && !prodFixes.length && !varFixes.length) {
    return log("nothing to fix")
  }
  if (!apply) return log("dry run — pass `apply` to write")

  for (const f of catFixes) {
    await updateProductCategoriesWorkflow(container).run({
      input: { selector: { id: f.id }, update: { name: f.to } },
    })
  }
  for (const f of colFixes) {
    await updateCollectionsWorkflow(container).run({
      input: { selector: { id: f.id }, update: { title: f.to } },
    })
  }
  if (prodFixes.length) {
    await updateProductsWorkflow(container).run({
      input: { products: prodFixes.map((f: any) => ({ id: f.id, title: f.to })) },
    })
  }
  for (const f of varFixes) {
    await updateProductVariantsWorkflow(container).run({
      input: { selector: { id: f.id }, update: { title: f.to } },
    })
  }
  log(
    `updated ${catFixes.length} categories, ${colFixes.length} collections, ` +
      `${prodFixes.length} products and ${varFixes.length} variants`
  )
}
