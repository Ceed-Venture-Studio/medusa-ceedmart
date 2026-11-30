import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  getVariantAvailability,
  MedusaError,
} from "@medusajs/framework/utils"
import {
  annotatePosAvailability,
  locationCatalogChangedProductIds,
  posPriceContext,
} from "../../../../../lib/location-catalog/pos"

// Delta sync for the offline POS catalog cache.
//
// Two modes:
//
//   Initial sync (first device boot, or local cache wiped):
//     GET /pos/sync/catalog/:scid?offset=N&limit=500
//     Client paginates from offset=0 until has_more=false, persists each page,
//     then records server_time as last_synced_at.
//
//   Incremental sync (subsequent polls):
//     GET /pos/sync/catalog/:scid?since=ISO
//     Returns only products whose updated_at > since. Typically small, fits
//     in one response — but the response still respects ?limit and includes
//     has_more, so a one-shot incremental that hits the page cap can be
//     drained with ?since=... combined with ?offset=... follow-ups.
//
// Soft-deleted and unpublished product ids are returned in deleted_ids so
// the client can drop them from its local cache.

const POS_SYNC_FIELDS = [
  "id",
  "title",
  "subtitle",
  "handle",
  "thumbnail",
  "status",
  "updated_at",
  "categories.id",
  "categories.name",
  "variants.id",
  "variants.title",
  "variants.sku",
  "variants.barcode",
  "variants.manage_inventory",
  "variants.allow_backorder",
  "variants.updated_at",
]

const MAX_PAGE = 500

export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const { sales_channel_id } = req.params
  const since = req.query.since as string | undefined
  const limit = Math.min(Number(req.query.limit ?? 500), MAX_PAGE)
  const offset = Math.max(Number(req.query.offset ?? 0), 0)

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data: regions } = await query.graph({
    entity: "region",
    fields: ["id", "currency_code"],
    filters: { currency_code: "ngn" },
  })
  const ngnRegion = regions[0]
  if (!ngnRegion) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "Nigeria region (NGN) is not configured"
    )
  }
  // National price plus the shop's state price (lib/location-catalog).
  const priceContext = await posPriceContext(req.scope, sales_channel_id, ngnRegion.id)

  // Limit to products in the requested sales channel.
  const { data: links } = await query.graph({
    entity: "product_sales_channel",
    fields: ["product_id", "created_at"],
    filters: { sales_channel_id },
    pagination: { skip: 0, take: 10_000 },
  })
  const channelProductIds = links.map((l: any) => l.product_id)
  const serverTime = new Date().toISOString()
  if (!channelProductIds.length) {
    return res.json({
      products: [],
      deleted_ids: [],
      server_time: serverTime,
      has_more: false,
      count: 0,
    })
  }

  const filters: Record<string, any> = {
    status: "published",
    id: channelProductIds,
  }
  if (since) {
    const sinceDate = new Date(since)

    // Inventory edits only touch inventory_level.updated_at — not the parent
    // product. Without this, a device that already cached a product with
    // inventory_quantity=0 (because the stock level didn't exist yet at first
    // sync) will never receive the corrected number on subsequent incremental
    // syncs, and the POS will permanently render the variant as out of stock.
    // We resolve the affected product ids and union them with the normal
    // updated_at filter.
    const { data: changedLevels } = await query.graph({
      entity: "inventory_level",
      fields: ["inventory_item_id"],
      filters: { updated_at: { $gt: sinceDate } },
      pagination: { take: 10_000, skip: 0 },
    })
    const changedItemIds = Array.from(
      new Set((changedLevels as any[]).map((l) => l.inventory_item_id))
    )

    let inventoryChangedProductIds: string[] = []
    if (changedItemIds.length) {
      const { data: variantLinks } = await query.graph({
        entity: "product_variant_inventory_item",
        fields: ["variant_id"],
        filters: { inventory_item_id: changedItemIds },
        pagination: { take: 10_000, skip: 0 },
      })
      const variantIdsForInventory = Array.from(
        new Set((variantLinks as any[]).map((l) => l.variant_id))
      )
      if (variantIdsForInventory.length) {
        const { data: variantOwners } = await query.graph({
          entity: "variant",
          fields: ["product_id"],
          filters: { id: variantIdsForInventory },
          pagination: { take: 10_000, skip: 0 },
        })
        inventoryChangedProductIds = Array.from(
          new Set((variantOwners as any[]).map((v) => v.product_id))
        ).filter((pid) => channelProductIds.includes(pid))
      }
    }

    // Same problem as inventory but for prices: editing a variant's price
    // changes price.updated_at but not product.updated_at. Devices keep the
    // old calculated_price in their local cache forever, even on incremental
    // syncs. Walk the link chain to find affected products.
    const { data: changedPrices } = await query.graph({
      entity: "price",
      fields: ["price_set_id"],
      filters: { updated_at: { $gt: sinceDate } },
      pagination: { take: 10_000, skip: 0 },
    })
    // A price list starting or ending changes the price a till should
    // charge without touching any price row: when a Sale list's ends_at
    // passes, every till would keep the sale price until the product was
    // next edited. Re-send the products of any list that started, ended or
    // was edited since the cursor.
    const nowDate = new Date()
    const crossed = { $gt: sinceDate, $lte: nowDate }
    const { data: movedLists } = await query.graph({
      entity: "price_list",
      fields: ["id"],
      filters: {
        $or: [
          { starts_at: crossed },
          { ends_at: crossed },
          { updated_at: { $gt: sinceDate } },
        ],
      },
      withDeleted: true,
      pagination: { take: 1_000, skip: 0 },
    } as any).catch(() => ({ data: [] as any[] }))
    const movedListIds = (movedLists as any[]).map((l) => l.id)
    const { data: movedListPrices } = movedListIds.length
      ? await query.graph({
          entity: "price",
          fields: ["price_set_id"],
          filters: { price_list_id: movedListIds },
          withDeleted: true,
          pagination: { take: 10_000, skip: 0 },
        } as any)
      : { data: [] as any[] }

    const changedPriceSetIds = Array.from(
      new Set(
        [...(changedPrices as any[]), ...(movedListPrices as any[])].map(
          (p) => p.price_set_id
        )
      )
    )

    let priceChangedProductIds: string[] = []
    if (changedPriceSetIds.length) {
      const { data: psLinks } = await query.graph({
        entity: "product_variant_price_set",
        fields: ["variant_id"],
        filters: { price_set_id: changedPriceSetIds },
        pagination: { take: 10_000, skip: 0 },
      })
      const variantIdsForPrice = Array.from(
        new Set((psLinks as any[]).map((l) => l.variant_id))
      )
      if (variantIdsForPrice.length) {
        const { data: variantOwners } = await query.graph({
          entity: "variant",
          fields: ["product_id"],
          filters: { id: variantIdsForPrice },
          pagination: { take: 10_000, skip: 0 },
        })
        priceChangedProductIds = Array.from(
          new Set((variantOwners as any[]).map((v) => v.product_id))
        ).filter((pid) => channelProductIds.includes(pid))
      }
    }

    // Deleting a variant does not touch product.updated_at either, so a
    // device keeps offering the removed variant and the draft order refuses
    // it at checkout ("Variants ... do not exist"). Re-send the owning
    // products; the client replaces a product's variant set on upsert.
    const { data: deletedVariants } = await query.graph({
      entity: "variant",
      fields: ["product_id"],
      filters: { deleted_at: { $gt: sinceDate } },
      withDeleted: true,
      pagination: { take: 10_000, skip: 0 },
    } as any).catch(() => ({ data: [] as any[] }))
    const variantDeletedProductIds = Array.from(
      new Set((deletedVariants as any[]).map((v) => v.product_id))
    ).filter((pid) => channelProductIds.includes(pid))

    // Location prices and availability change without touching the product
    // or (when a price is cleared) leaving a newer price row.
    const locationChangedProductIds = (
      await locationCatalogChangedProductIds(req.scope, sinceDate).catch(() => [])
    ).filter((pid) => channelProductIds.includes(pid))

    // Adding a product to this channel creates a link row and leaves the
    // product untouched, so a till that synced before the link would never
    // be sent it: products linked to shops in bulk, or by the product.created
    // subscriber a moment after the product itself (subscribers/
    // web-location-auto-link.ts).
    const newlyLinkedProductIds = (links as any[])
      .filter((l) => l.created_at && new Date(l.created_at) > sinceDate)
      .map((l) => l.product_id)

    const extraProductIds = Array.from(
      new Set([
        ...newlyLinkedProductIds,
        ...inventoryChangedProductIds,
        ...priceChangedProductIds,
        ...variantDeletedProductIds,
        ...locationChangedProductIds,
      ])
    )

    if (extraProductIds.length) {
      filters.$or = [
        { updated_at: { $gt: sinceDate } },
        { id: extraProductIds },
      ]
      delete filters.updated_at
    } else {
      filters.updated_at = { $gt: sinceDate }
    }
  }

  // Stable ordering by (updated_at, id) so offset pagination doesn't reshuffle
  // results mid-drain. Tiebreaker on id is critical when many products share
  // an updated_at (seed/bulk imports).
  const { data: products, metadata } = await query.graph({
    entity: "product",
    fields: POS_SYNC_FIELDS,
    filters,
    pagination: {
      take: limit,
      skip: offset,
      order: { updated_at: "ASC", id: "ASC" },
    },
  })

  // Enrich variants with calculated_price (separate query — pricing context
  // doesn't propagate through nested product.variants graph fields).
  const allVariants = (products as any[]).flatMap((p) => p.variants ?? [])
  const variantIds = allVariants.map((v: any) => v.id)
  if (variantIds.length) {
    const { data: priced } = await query.graph({
      entity: "variant",
      fields: ["id", "calculated_price.*"],
      filters: { id: variantIds },
      context: priceContext,
    })
    const priceById = new Map(priced.map((v: any) => [v.id, v.calculated_price]))
    for (const v of allVariants) {
      ;(v as any).calculated_price = priceById.get(v.id) ?? null
    }
    await annotatePosAvailability(
      req.scope,
      sales_channel_id,
      (products as any[]).flatMap((p) =>
        (p.variants ?? []).map((variant: any) => ({ variant, productId: p.id }))
      )
    )
  }

  // Inventory snapshot for variants that manage inventory.
  const managedIds = allVariants
    .filter((v: any) => v.manage_inventory)
    .map((v: any) => v.id)
  if (managedIds.length) {
    const availability = await getVariantAvailability(query, {
      variant_ids: managedIds,
      sales_channel_id,
    })
    for (const v of allVariants) {
      if (v.manage_inventory) {
        ;(v as any).inventory_quantity = availability[v.id]?.availability ?? 0
      }
    }
  }

  // Soft-deleted products since the cursor — separate query because the main
  // one filters them out implicitly. Only relevant in incremental mode.
  let deleted_ids: string[] = []
  if (since) {
    const { data: deleted } = await query.graph({
      entity: "product",
      fields: ["id"],
      filters: {
        id: channelProductIds,
        deleted_at: { $gt: new Date(since) },
      },
      withDeleted: true,
      pagination: { take: 10_000, skip: 0 },
    } as any).catch(() => ({ data: [] as any[] }))
    deleted_ids = deleted.map((p: any) => p.id)

    // Unpublished products never come back through the main query (it
    // filters on status), so a device that cached a product while it was
    // published would keep selling it after it went back to draft — and the
    // draft order rejects it at checkout. Purge them. Deliberately not bound
    // by `since`: this also clears copies cached before this check existed.
    // Sent on the first page only; the client's delete is idempotent.
    if (offset === 0) {
      const { data: unpublished } = await query.graph({
        entity: "product",
        fields: ["id"],
        filters: {
          id: channelProductIds,
          status: { $ne: "published" },
        },
        pagination: { take: 10_000, skip: 0 },
      })
      deleted_ids = Array.from(
        new Set([...deleted_ids, ...(unpublished as any[]).map((p) => p.id)])
      )
    }
  }

  res.json({
    products,
    deleted_ids,
    server_time: serverTime,
    has_more: products.length === limit,
    count: metadata?.count ?? products.length,
    next_offset: offset + products.length,
  })
}
