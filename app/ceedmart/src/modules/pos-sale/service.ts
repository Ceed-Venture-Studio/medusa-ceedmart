import { InjectManager, MedusaContext, MedusaService } from "@medusajs/framework/utils"
import type { Context } from "@medusajs/framework/types"
import PosSale from "./models/pos-sale"

export type PosSaleRow = {
  id: string
  pos_key: string
  device_id: string | null
  status: "processing" | "done" | "failed"
  order_id: string | null
  attempts: number
  last_error: string | null
  updated_at: string | Date
}

export type ClaimResult =
  | { claimed: true; row: PosSaleRow }
  | { claimed: false; row: PosSaleRow }

// How long a "processing" claim is trusted. Past this the sender is
// presumed dead (instance restarted mid-sale) and a resend may take over.
// Comfortably longer than the slowest sale we have seen (~10s).
const STALE_SECONDS = 120

export default class PosSaleModuleService extends MedusaService({
  PosSale,
}) {
  /**
   * Take the right to record this sale.
   *
   * One statement, so concurrent sends of the same pos_key produce one
   * winner. A row left "failed", or "processing" for longer than
   * STALE_SECONDS, is taken over (attempts + 1) and keeps its order_id, so
   * the retry finishes the order it already made.
   *
   * claimed:false means someone else holds it, or it is already done; the
   * caller reads `row` to tell which.
   */
  @InjectManager()
  async claim(
    posKey: string,
    deviceId: string | null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ClaimResult> {
    const manager: any = (sharedContext as any).manager
    const id = `psale_${posKey}`.slice(0, 120)
    const claimed = await manager.execute(
      `insert into "pos_sale"
         ("id", "pos_key", "device_id", "status", "attempts", "created_at", "updated_at")
       values (?, ?, ?, 'processing', 1, now(), now())
       on conflict ("pos_key") do update
         set "status" = 'processing',
             "attempts" = "pos_sale"."attempts" + 1,
             "updated_at" = now()
         where "pos_sale"."status" = 'failed'
            or ("pos_sale"."status" = 'processing'
                and "pos_sale"."updated_at" < now() - make_interval(secs => ?))
       returning *`,
      [id, posKey, deviceId, STALE_SECONDS]
    )
    if (Array.isArray(claimed) && claimed.length) {
      return { claimed: true, row: claimed[0] }
    }
    const existing = await manager.execute(
      `select * from "pos_sale" where "pos_key" = ?`,
      [posKey]
    )
    return { claimed: false, row: existing[0] }
  }

  @InjectManager()
  async setOrder(
    posKey: string,
    orderId: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const manager: any = (sharedContext as any).manager
    await manager.execute(
      `update "pos_sale" set "order_id" = ?, "updated_at" = now() where "pos_key" = ?`,
      [orderId, posKey]
    )
  }

  @InjectManager()
  async finish(
    posKey: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const manager: any = (sharedContext as any).manager
    await manager.execute(
      `update "pos_sale" set "status" = 'done', "last_error" = null, "updated_at" = now() where "pos_key" = ?`,
      [posKey]
    )
  }

  @InjectManager()
  async fail(
    posKey: string,
    error: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const manager: any = (sharedContext as any).manager
    await manager.execute(
      `update "pos_sale" set "status" = 'failed', "last_error" = ?, "updated_at" = now() where "pos_key" = ?`,
      [error.slice(0, 2000), posKey]
    )
  }
}
