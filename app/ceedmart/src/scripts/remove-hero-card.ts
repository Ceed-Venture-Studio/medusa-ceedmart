import { updateStoresWorkflow } from "@medusajs/core-flows"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  HERO_CARDS_METADATA_KEY,
  heroCardsFromMetadata,
  parseHeroCards,
} from "../lib/banner/hero-cards"
import { revalidateStorefront } from "../lib/storefront-revalidate"

// Remove a card from the row under the home hero, by its title. Does what
// admin → Banners → Home hero cards does on save: writes the list to the
// store's metadata (keeping every other metadata key) and refreshes the
// storefront's banner cache. When no list was saved yet, starts from the
// built-in defaults the home page is showing.
//
// Dry run unless `apply` is passed:
//
//   npx medusa exec ./src/scripts/remove-hero-card.ts "title=Free delivery over ₦30,000" [apply]

export default async function removeHeroCard({ container, args }: any) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const log = (m: string) => logger.info(`[hero-cards] ${m}`)

  const argv: string[] = (args ?? []).map((a: string) => a.replace(/^--/, ""))
  const apply = argv.includes("apply")
  const title = argv.find((a) => a.startsWith("title="))?.slice("title=".length)
  if (!title) throw new Error('Usage: "title=<card title>" [apply]')

  const { data } = await query.graph({ entity: "store", fields: ["id", "metadata"] })
  const store = (data as any[])[0]
  if (!store) throw new Error("No store")
  const { cards } = heroCardsFromMetadata(store.metadata)
  log(`now: ${cards.map((c) => c.title).join(" | ")}`)

  const keep = cards.filter((c) => c.title !== title)
  if (keep.length === cards.length) {
    log(`no card titled "${title}" — nothing to do`)
    return
  }
  log(`after: ${keep.map((c) => c.title).join(" | ")}`)
  if (!apply) {
    log("DRY RUN — nothing changed. Re-run with apply.")
    return
  }

  const metadata = { ...(store.metadata ?? {}) }
  metadata[HERO_CARDS_METADATA_KEY] = {
    ...(metadata[HERO_CARDS_METADATA_KEY] ?? {}),
    hero_cards: parseHeroCards(keep),
  }
  await updateStoresWorkflow(container).run({
    input: { selector: { id: store.id }, update: { metadata } },
  })
  await revalidateStorefront(container, ["banners"], "hero-cards")
  log("saved")
}
