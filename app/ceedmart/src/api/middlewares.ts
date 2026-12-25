import {
  authenticate,
  defineMiddlewares,
  validateAndTransformBody,
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import compression from "compression"
import multer from "multer"
import { SEARCH_LOG_MODULE } from "../modules/search-log"
import {
  draftOrderAvailability,
  storeCartLocation,
  storeLocationCatalog,
} from "../lib/location-catalog/http"
import { AdminSetLocationCatalog } from "./admin/products/[id]/location-catalog/validators"
import { rejectRequiredQuantity } from "../lib/required-quantity"
import { requireSmartaiSecret } from "../lib/smartai/http"
import {
  keepStoredAddress,
  resolveBranchReceiptAddress,
  withBranchAddress,
} from "../lib/pos/branch-receipt-address"

// Gzip JSON responses. Medusa v2 reads `http.compression` from the config
// but never applies it, so it's wired here. Order lists and product
// catalogs are several MB of repetitive JSON; on a shop's mobile data
// connection that is the difference between loading and timing out.
// Server-sent events (the admin's workflow subscriptions) must stream
// unbuffered, so they are left alone.
const gzip = compression({
  filter: (req, res) =>
    !String(res.getHeader("content-type") ?? "").includes("text/event-stream") &&
    compression.filter(req, res),
})
const compressResponses = (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) => gzip(req as any, res as any, next)

// 10 MB cap per banner image — comfortably above the largest hero
// (1920×823 png ~3-4 MB) and below memory thresholds.
const bannerUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
})

const logCustomerSearch = async (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) => {
  const q = (req.query.q as string | undefined)?.trim()
  if (!q) return next()

  const originalJson = res.json.bind(res)
  res.json = ((body: any) => {
    setImmediate(() => {
      try {
        const svc: any = req.scope.resolve(SEARCH_LOG_MODULE)
        const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)

        const products = Array.isArray(body?.products) ? body.products : []
        const resultIds = products.slice(0, 20).map((p: any) => p.id)

        const auth = (req as any).auth_context
        const pk = (req as any).publishable_key_context

        svc
          .createSearchLogs({
            query: q,
            result_count:
              typeof body?.count === "number" ? body.count : products.length,
            result_ids: resultIds,
            customer_id:
              auth?.actor_type === "customer" ? auth.actor_id : null,
            session_id:
              (req.headers["x-cart-id"] as string | undefined) ||
              (req.headers["x-session-id"] as string | undefined) ||
              null,
            sales_channel_id: pk?.sales_channel_ids?.[0] ?? null,
            region_id:
              ((req as any).filterableFields?.region_id as string) ?? null,
            currency_code:
              ((req as any).filterableFields?.currency_code as string) ?? null,
            filters: (req as any).filterableFields ?? {},
            locale: (req as any).locale ?? null,
            user_agent: (req.headers["user-agent"] as string) ?? null,
          })
          .catch((err: any) => {
            logger.warn(`[search-log] insert failed: ${err?.message ?? err}`)
          })
      } catch (err: any) {
        // never let logging break the request
      }
    })
    return originalJson(body)
  }) as typeof res.json

  return next()
}

// Tills read their receipt address from the store's metadata.pos. Lay the
// logged-in user's shop address over it, and stop a till's settings save
// from writing that branch address store-wide.
// See lib/pos/branch-receipt-address.ts.
const branchReceiptAddress = async (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) => {
  const auth = (req as any).auth_context
  if (auth?.actor_type !== "user" || !auth.actor_id) return next()

  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  let branch
  try {
    branch = await resolveBranchReceiptAddress(req.scope, auth.actor_id)
  } catch (err: any) {
    logger.warn(`[branch-address] lookup failed: ${err?.message ?? err}`)
    return next()
  }
  if (!branch) return next()

  if (req.method === "POST") {
    const body = ((req as any).validatedBody ?? req.body) as any
    if (body?.metadata) {
      const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
      const { data: stores } = await query.graph({
        entity: "store",
        fields: ["id", "metadata"],
        filters: { id: req.params.id },
      })
      const kept = keepStoredAddress(body.metadata, stores[0]?.metadata)
      if ((req as any).validatedBody?.metadata) {
        ;(req as any).validatedBody.metadata = kept
      }
      if ((req.body as any)?.metadata) (req.body as any).metadata = kept
    }
  }

  const originalJson = res.json.bind(res)
  res.json = ((body: any) => {
    if (body?.store) {
      body.store.metadata = withBranchAddress(body.store.metadata, branch)
    }
    if (Array.isArray(body?.stores)) {
      for (const store of body.stores) {
        store.metadata = withBranchAddress(store.metadata, branch)
      }
    }
    return originalJson(body)
  }) as typeof res.json

  return next()
}

export default defineMiddlewares({
  routes: [
    {
      matcher: "/*",
      middlewares: [compressResponses],
    },
    // Shopping assistant for the app (lib/assistant): a signed-in customer is
    // recognised when present; guests prove themselves with a guest token.
    {
      matcher: "/store/assistant/chat",
      middlewares: [authenticate("customer", ["session", "bearer"], { allowUnauthenticated: true })],
    },
    {
      matcher: "/store/assistant/cart",
      middlewares: [authenticate("customer", ["session", "bearer"], { allowUnauthenticated: true })],
    },
    // WhatsApp Cloud API webhook (lib/whatsapp): Meta signs the exact request
    // bytes, so the raw body is kept for the signature check.
    {
      matcher: "/webhooks/whatsapp",
      method: ["POST"],
      bodyParser: { preserveRawBody: true },
    },
    // SmartAI shopping tools — called only by Ceedmart's shopping MCP.
    {
      matcher: "/smartai/*",
      middlewares: [requireSmartaiSecret],
    },
    {
      matcher: "/pos/*",
      middlewares: [authenticate("user", ["session", "bearer", "api-key"])],
    },
    {
      method: ["GET"],
      matcher: "/admin/stores",
      middlewares: [branchReceiptAddress],
    },
    {
      method: ["GET", "POST"],
      matcher: "/admin/stores/:id",
      middlewares: [branchReceiptAddress],
    },
    {
      method: ["GET"],
      matcher: "/store/products",
      middlewares: [logCustomerSearch, storeLocationCatalog],
    },
    // Location pricing and availability (lib/location-catalog). Runs after
    // Medusa's own middlewares, so the pricing context it extends exists.
    {
      method: ["GET"],
      matcher: "/store/products/:id",
      middlewares: [storeLocationCatalog],
    },
    {
      method: ["GET"],
      matcher: "/store/product-variants",
      middlewares: [storeLocationCatalog],
    },
    {
      method: ["GET"],
      matcher: "/store/product-variants/:id",
      middlewares: [storeLocationCatalog],
    },
    {
      matcher: "/store/carts*",
      middlewares: [storeCartLocation],
    },
    {
      method: ["POST"],
      matcher: "/admin/draft-orders",
      middlewares: [draftOrderAvailability],
    },
    {
      method: ["POST"],
      matcher: "/admin/draft-orders/:id/edit/items",
      middlewares: [draftOrderAvailability],
    },
    // One variant uses one unit of its own stock (lib/required-quantity).
    {
      method: ["POST"],
      matcher: "/admin/products*",
      middlewares: [rejectRequiredQuantity],
    },
    {
      method: ["POST"],
      matcher: "/admin/products/:id/location-catalog",
      middlewares: [validateAndTransformBody(AdminSetLocationCatalog)],
    },
    {
      method: ["POST"],
      matcher: "/admin/banners/upload",
      // multer's RequestHandler type isn't directly assignable to Medusa's
      // middleware type; cast through. Pattern used by Medusa core itself.
      middlewares: [bannerUpload.single("file") as any],
    },
  ],
})
