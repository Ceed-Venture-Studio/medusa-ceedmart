import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminInventoryItem, DetailWidgetProps } from "@medusajs/framework/types"
import { Badge, Button, Container, Heading, Select, Table, Text } from "@medusajs/ui"
import { useCallback, useEffect, useState } from "react"
import { fetchAdmin } from "../../lib/client"

// Stock movements for one inventory item: every change to stocked and
// reserved quantity at each location, newest first, with what caused it
// (docs/inventory-manager-decisions.md, D4). Read-only.

type Movement = {
  id: string
  location_id: string
  location_name: string | null
  operation: string
  stocked: { before: number | null; after: number | null; delta: number | null }
  reserved: { before: number | null; after: number | null; delta: number | null }
  occurred_at: string
  cause: { type: string; label: string; order_id: string | null; order_display_id: number | null }
}

type Page = { movements: Movement[]; count: number }

const PAGE = 25
const ALL = "all"

const signed = (n: number | null) => (n == null || n === 0 ? "" : n > 0 ? `+${n}` : `${n}`)

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

const tone = (type: string): "green" | "red" | "orange" | "grey" | "blue" =>
  type === "unattributed" || type === "partial"
    ? "orange"
    : type === "pending"
      ? "grey"
      : type === "fulfillment" || type === "transfer_out"
        ? "red"
        : type === "return_received" || type === "transfer_in" || type === "fulfillment_canceled"
          ? "green"
          : "blue"

const InventoryMovementsWidget = ({ data: item }: DetailWidgetProps<AdminInventoryItem>) => {
  const locations = ((item as any).location_levels ?? []).map((l: any) => l.location_id as string)
  const [names, setNames] = useState<Record<string, string>>({})
  const [location, setLocation] = useState<string>(ALL)
  const [rows, setRows] = useState<Movement[]>([])
  const [count, setCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetchAdmin<{ stock_locations: Array<{ id: string; name: string }> }>("/admin/stock-locations?fields=id,name&limit=100")
      .then((r) => setNames(Object.fromEntries(r.stock_locations.map((l) => [l.id, l.name]))))
      .catch(() => {})
  }, [])

  const load = useCallback(
    async (offset: number) => {
      setLoading(true)
      setError(null)
      try {
        const qs = new URLSearchParams({ inventory_item_id: item.id, limit: String(PAGE), offset: String(offset) })
        if (location !== ALL) qs.set("location_id", location)
        const page = await fetchAdmin<Page>(`/admin/inventory-movements?${qs}`)
        setRows((prev) => (offset ? [...prev, ...page.movements] : page.movements))
        setCount(page.count)
      } catch (e: any) {
        setError(e?.message ?? "Could not load movements.")
      } finally {
        setLoading(false)
      }
    },
    [item.id, location]
  )

  useEffect(() => {
    load(0)
  }, [load])

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between gap-4 px-6 py-4">
        <div>
          <Heading level="h2">Stock movements</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Every change to stock and reservations, and what caused it.
          </Text>
        </div>
        {locations.length > 1 && (
          <div className="w-48">
            <Select value={location} onValueChange={setLocation}>
              <Select.Trigger>
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value={ALL}>All locations</Select.Item>
                {locations.map((id: string) => (
                  <Select.Item key={id} value={id}>
                    {names[id] ?? id}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>
        )}
      </div>

      {error ? (
        <Text className="px-6 py-4 text-ui-fg-error">{error}</Text>
      ) : !rows.length && !loading ? (
        <Text className="px-6 py-4 text-ui-fg-subtle">
          No movements recorded yet. The log starts from the day it was switched on.
        </Text>
      ) : (
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>When</Table.HeaderCell>
              <Table.HeaderCell>Location</Table.HeaderCell>
              <Table.HeaderCell className="text-right">In stock</Table.HeaderCell>
              <Table.HeaderCell className="text-right">Reserved</Table.HeaderCell>
              <Table.HeaderCell>Cause</Table.HeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((m) => (
              <Table.Row key={m.id}>
                <Table.Cell className="whitespace-nowrap">{when(m.occurred_at)}</Table.Cell>
                <Table.Cell>{m.location_name ?? names[m.location_id] ?? m.location_id}</Table.Cell>
                <Table.Cell className="text-right tabular-nums">
                  <span className="font-medium">{signed(m.stocked.delta)}</span>
                  {m.stocked.after != null && <span className="text-ui-fg-subtle"> → {m.stocked.after}</span>}
                </Table.Cell>
                <Table.Cell className="text-right tabular-nums">
                  <span className="font-medium">{signed(m.reserved.delta)}</span>
                  {m.reserved.delta ? <span className="text-ui-fg-subtle"> → {m.reserved.after}</span> : null}
                </Table.Cell>
                <Table.Cell>
                  <div className="flex items-center gap-2">
                    <Badge size="2xsmall" color={tone(m.cause.type)}>
                      {m.cause.label}
                    </Badge>
                    {m.cause.order_id && (
                      <a className="text-ui-fg-interactive text-xs" href={`/app/orders/${m.cause.order_id}`}>
                        #{m.cause.order_display_id ?? "order"}
                      </a>
                    )}
                  </div>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      )}

      {rows.length < count && (
        <div className="flex justify-center px-6 py-3">
          <Button variant="secondary" size="small" isLoading={loading} onClick={() => load(rows.length)}>
            Show more ({count - rows.length})
          </Button>
        </div>
      )}
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "inventory_item.details.after",
})

export default InventoryMovementsWidget
