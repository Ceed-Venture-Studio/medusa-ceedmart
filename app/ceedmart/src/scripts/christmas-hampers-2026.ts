import { readFileSync } from "fs"
import { join } from "path"
import {
  createProductCategoriesWorkflow,
  createProductsWorkflow,
  uploadFilesWorkflow,
} from "@medusajs/core-flows"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { BANNER_MODULE } from "../modules/banner"
import { uploadBannerImage } from "../lib/banner/upload"

// Christmas 2026: four hampers, a "Christmas Hampers" category and a home
// hero banner.
//
//   - Category "Christmas Hampers" (christmas-hampers) under Whole Foods,
//     which the banner links to.
//   - Bronze ₦50k, Silver ₦80k, Gold ₦100k, Platinum ₦200k: one national
//     price, in the Whole Foods collection and tagged Featured, so both home
//     rails (newest first) open with them. Sold in every web city; assembled
//     to order, so stock is not tracked. Images: the hamper photo, then its
//     flier.
//   - Home hero banner from the general poster, active until the end of
//     31 December (Lagos time).
//
// Images are read from the folder passed as images=<dir>: <tier>-hamper.jpg,
// <tier>-flyer.jpg, hero-desktop.jpg (2520×1080), hero-mobile.jpg (1000×1250).
//
// Dry run unless `apply` is passed. Skips what already exists (category by
// handle, products by handle, banner by name), so a second apply does nothing.
//
//   npx medusa exec ./src/scripts/christmas-hampers-2026.ts images=/path
//   npx medusa exec ./src/scripts/christmas-hampers-2026.ts images=/path apply

const CATEGORY = { handle: "christmas-hampers", name: "Christmas Hampers", parent: "whole-foods" }
const COLLECTION_HANDLE = "whole-foods"
const TAG = "Featured"
const BANNER_NAME = "Christmas Hampers 2026"
const BANNER_ENDS_AT = new Date("2026-12-31T23:59:59+01:00")
const ORDER_LINE = "Prefer to order by phone? Call or WhatsApp 0708 750 2195 or 0903 136 5547."

type Hamper = { tier: string; price: number; intro: string; items: string[] }

const HAMPERS: Hamper[] = [
  {
    tier: "Bronze",
    price: 50_000,
    intro: "A full Christmas pantry in one basket: breakfast, pasta, soup ingredients, biscuits and chocolate.",
    items: [
      "3 Golden Penny Spaghetti",
      "1 Titus Sardine",
      "1 Checkers Custard 2kg",
      "1 Ayoola Beans Flour",
      "1 Mr Chef Salt 500g",
      "1 pack Maggi 160g",
      "1 pack Quaker Oats 370g",
      "1 Milo 400g",
      "1 Dano 320g",
      "2 rolls Gino Tomato Mix",
      "1 roll Cornflakes",
      "1 roll Nescafé 3-in-1",
      "1 Lipton Yellow Label Tea",
      "2 Fab Chocolate",
      "2 McVitie's Hobnobs",
      "1 McVitie's Digestive",
      "1 roll Coco Pops",
      "2 Golden Penny Pasta Twist",
      "1 Golden Morn 900g",
      "Crayfish",
      "Ground pepper",
      "1 Dangote Sugar 500g",
      "Curry masala",
      "Kremela",
      "Gino dried thyme",
    ],
  },
  {
    tier: "Silver",
    price: 80_000,
    intro: "Christmas groceries plus gifts: a game box, a smart watch and a wireless headset.",
    items: [
      "3 RS Spaghetti",
      "2 Golden Penny Pasta Twist",
      "1 Semovita",
      "6 McVitie's Digestive",
      "1 pack Pure Bliss Wafers",
      "1 roll Coco Pops",
      "1 Quaker Oats",
      "1 roll Cowbell Chocolate",
      "2 rolls Dano Milk",
      "4 tins Super Gold Tomato Paste (small)",
      "5 cans Geisha",
      "1 roll Spicity",
      "1 Dangote Sugar 500g",
      "1 Gold Terra seasoning, 100 cubes",
      "1 roll Elephant Herbs spices",
      "1 SUP Game Box 400-in-1",
      "1 Davido Smart Watch",
      "1 Glass Wireless Headset",
    ],
  },
  {
    tier: "Gold",
    price: 100_000,
    intro: "A 10kg bag of rice, cooking essentials and four gadgets, including a power bank and a drone.",
    items: [
      "1 Big Bull Rice 10kg",
      "1 Mivina Chicken 90g",
      "1 Gino Max",
      "1 8X Smart Watch",
      "1 Glass Wireless Headset",
      "10 Soupy Tomatoes",
      "1 Riversong Power Bank",
      "1 E88 Pro",
      "6 Auntie B Spaghetti",
      "1 King's Oil 1 litre",
      "1 pack Benny",
      "3 cans Titus",
      "6 cans Geisha",
      "1 Spicity 100g",
      "1 Larson 100g",
      "1 Rosemary 40g",
    ],
  },
  {
    tier: "Platinum",
    price: 200_000,
    intro: "Our biggest hamper: rice, 5 litres of oil, a month of staples, and a drone, power bank, smart watches and headset.",
    items: [
      "1 E99 Drone Pro",
      "10 Geisha",
      "1 Dangote Sugar 500g",
      "1 Glass Wireless Headset",
      "1 Riversong 22.5W Power Bank",
      "1 HR100 Smart Watch",
      "1 Big Bull Rice 10kg",
      "1 Golden Terra Oil 5 litres",
      "1 Quaker Oats 385g",
      "5 Clappa 400g",
      "Royco seasoning cubes",
      "2 Mivina 90g",
      "1 Gino Max",
      "Spicity",
      "1 Rosemary 40g",
      "6 IRS Spaghetti",
      "Lena Wonder",
      "1 Semovita (large)",
      "1 Golden Twist",
      "1 Dano 320g",
      "1 Milo 400g",
      "1 Big T900 Ultra",
    ],
  },
]

const handleOf = (h: Hamper) => `christmas-hamper-${h.tier.toLowerCase()}`
const titleOf = (h: Hamper) => `Christmas Hamper – ${h.tier} Package`
const descriptionOf = (h: Hamper) =>
  [
    `${h.intro}`,
    "",
    `What's inside (${h.items.length} items):`,
    ...h.items.map((i) => `• ${i}`),
    "",
    "Packed in a gift basket, wrapped and ribboned.",
    ORDER_LINE,
  ].join("\n")

export default async function christmasHampers2026({ container, args }: any) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const banners: any = container.resolve(BANNER_MODULE)
  const log = (m: string) => logger.info(`[christmas] ${m}`)

  const argv: string[] = (args ?? []).map((a: string) => a.replace(/^--/, ""))
  const apply = argv.includes("apply")
  const dir = argv.find((a) => a.startsWith("images="))?.slice("images=".length)
  if (!dir) throw new Error("Usage: images=<dir> [apply]")
  const file = (name: string) => readFileSync(join(dir, name)) // throws early if missing
  for (const h of HAMPERS) {
    file(`${h.tier.toLowerCase()}-hamper.jpg`)
    file(`${h.tier.toLowerCase()}-flyer.jpg`)
  }
  file("hero-desktop.jpg")
  file("hero-mobile.jpg")

  // ── What exists ──────────────────────────────────────────────────────
  const one = async (entity: string, fields: string[], filters: any) =>
    ((await query.graph({ entity, fields, filters })).data as any[])[0]

  const parent = await one("product_category", ["id"], { handle: CATEGORY.parent })
  if (!parent) throw new Error(`Category ${CATEGORY.parent} not found`)
  let category = await one("product_category", ["id"], { handle: CATEGORY.handle })
  const collection = await one("product_collection", ["id"], { handle: COLLECTION_HANDLE })
  if (!collection) throw new Error(`Collection ${COLLECTION_HANDLE} not found`)
  const tag = await one("product_tag", ["id"], { value: TAG })
  if (!tag) throw new Error(`Tag ${TAG} not found`)
  const profile = await one("shipping_profile", ["id"], { type: "default" })
  if (!profile) throw new Error("Default shipping profile not found")
  const { data: channels } = await query.graph({
    entity: "sales_channel",
    fields: ["id", "name", "is_disabled"],
  })
  const channelIds = (channels as any[])
    .filter((c) => !c.is_disabled && (c.name === "Default Sales Channel" || c.name.startsWith("Web –")))
    .map((c) => c.id)
  if (channelIds.length < 4) throw new Error(`Expected the default and 3 web channels, found ${channelIds.length}`)

  const { data: existing } = await query.graph({
    entity: "product",
    fields: ["id", "handle"],
    filters: { handle: HAMPERS.map(handleOf) },
  })
  const existingHandles = new Set((existing as any[]).map((p) => p.handle))
  const [banner] = await banners.listBanners({ name: BANNER_NAME })

  log(`category ${CATEGORY.handle}: ${category ? "exists" : "to create"} (under ${CATEGORY.parent})`)
  for (const h of HAMPERS) {
    log(
      `${titleOf(h)} (${handleOf(h)}) ₦${h.price.toLocaleString("en-NG")}, ${h.items.length} items: ` +
        (existingHandles.has(handleOf(h)) ? "exists, skipped" : "to create")
    )
  }
  log(`sales channels: ${channelIds.length}; collection ${COLLECTION_HANDLE}; tag ${TAG}`)
  log(`banner "${BANNER_NAME}": ${banner ? `exists (${banner.id}, ${banner.status})` : `to create, ends ${BANNER_ENDS_AT.toISOString()}`}`)

  if (!apply) {
    log("DRY RUN — nothing changed. Re-run with apply.")
    return
  }

  // ── Category ─────────────────────────────────────────────────────────
  if (!category) {
    const { result } = await createProductCategoriesWorkflow(container).run({
      input: {
        product_categories: [
          {
            name: CATEGORY.name,
            handle: CATEGORY.handle,
            parent_category_id: parent.id,
            is_active: true,
            is_internal: false,
            description:
              "Christmas hampers packed with foodstuffs, treats and gifts, from ₦50,000. Delivered in Port Harcourt, Uyo and Lagos.",
          },
        ],
      },
    })
    category = (result as any[])[0]
    log(`created category ${category.id}`)
  }

  // ── Products ─────────────────────────────────────────────────────────
  const upload = async (name: string) => {
    const { result } = await uploadFilesWorkflow(container).run({
      input: {
        files: [
          {
            filename: `christmas-2026-${name}`,
            mimeType: "image/jpeg",
            content: file(name).toString("base64"),
            access: "public",
          },
        ],
      },
    })
    return (result as any[])[0].url as string
  }

  for (const h of HAMPERS) {
    if (existingHandles.has(handleOf(h))) continue
    const tier = h.tier.toLowerCase()
    const photo = await upload(`${tier}-hamper.jpg`)
    const flyer = await upload(`${tier}-flyer.jpg`)
    const { result } = await createProductsWorkflow(container).run({
      input: {
        products: [
          {
            title: titleOf(h),
            handle: handleOf(h),
            description: descriptionOf(h),
            status: "published",
            discountable: true,
            collection_id: collection.id,
            category_ids: [category.id],
            tag_ids: [tag.id],
            shipping_profile_id: profile.id,
            sales_channels: channelIds.map((id) => ({ id })),
            thumbnail: photo,
            images: [{ url: photo }, { url: flyer }],
            options: [{ title: "Default option", values: ["Default option value"] }],
            variants: [
              {
                title: `${h.tier} Package`,
                sku: `CM-XMAS26-${h.tier.toUpperCase()}`,
                manage_inventory: false,
                allow_backorder: false,
                options: { "Default option": "Default option value" },
                prices: [{ currency_code: "ngn", amount: h.price }],
              },
            ],
            metadata: { campaign: "christmas-2026" },
          } as any,
        ],
      },
    })
    log(`created ${titleOf(h)} (${(result as any[])[0].id})`)
  }

  // ── Banner ───────────────────────────────────────────────────────────
  if (!banner) {
    const desktop = await uploadBannerImage(file("hero-desktop.jpg"), "image/jpeg", "home_hero")
    const mobile = await uploadBannerImage(file("hero-mobile.jpg"), "image/jpeg", "home_hero")
    const created = await banners.createBanners({
      name: BANNER_NAME,
      slot: "home_hero",
      status: "active",
      priority: 100,
      starts_at: new Date(),
      ends_at: BANNER_ENDS_AT,
      image_url: desktop.url,
      image_key: desktop.key,
      image_width: 2520,
      image_height: 1080,
      image_mime_type: "image/jpeg",
      mobile_image_url: mobile.url,
      mobile_image_key: mobile.key,
      mobile_image_width: 1000,
      mobile_image_height: 1250,
      mobile_image_mime_type: "image/jpeg",
      eyebrow: "Christmas Hampers 2026",
      headline: "Merry Christmas",
      headline_highlight: "Hampers from ₦50,000",
      subheadline:
        "Bronze, Silver, Gold and Platinum hampers, packed with foodstuffs, treats and gifts. Delivered in Port Harcourt, Uyo and Lagos.",
      link_url: `/categories/${CATEGORY.handle}`,
      cta_1_label: "Shop hampers",
      cta_2_url: `https://wa.me/2347087502195?text=${encodeURIComponent("Hello CeedMart, I'd like to order a Christmas hamper.")}`,
      cta_2_label: "Order on WhatsApp",
      primary_color: "#0A0F49",
      secondary_color: "#FFFFFF",
      alt_text: "Santa holding a CeedMart Christmas hamper in front of shelves of groceries",
    })
    log(`created banner ${created.id}`)
  }
  log("done")
}
