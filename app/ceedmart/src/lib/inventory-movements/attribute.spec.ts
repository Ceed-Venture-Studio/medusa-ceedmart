import { attributeMovements, eventKey, MovementIn, StockEvent } from "./attribute"

const T0 = new Date("2026-11-24T10:00:00Z").getTime()
const at = (s: number) => new Date(T0 + s * 1000)

const mv = (p: Partial<MovementIn> & { id: string }): MovementIn => ({
  inventory_item_id: "iitem_rice",
  location_id: "sloc_ph",
  operation: "update",
  occurred_at: at(0),
  stocked_delta: 0,
  reserved_delta: 0,
  ...p,
})

const ev = (p: Partial<StockEvent> & Pick<StockEvent, "kind" | "ref" | "column" | "delta">): StockEvent => ({
  inventory_item_id: "iitem_rice",
  location_id: "sloc_ph",
  at: at(0),
  ...p,
})

describe("attributeMovements", () => {
  it("explains a till sale: stock leaves with the fulfilment, the reservation is released", () => {
    const [a] = attributeMovements(
      [mv({ id: "m1", stocked_delta: -2, reserved_delta: -2 })],
      [
        ev({ kind: "fulfillment", ref: "fulit_1", column: "stocked", delta: -2, at: at(1), order_id: "order_1", order_display_id: 1234 }),
        ev({ kind: "reservation_released", ref: "resitem_1", column: "reserved", delta: -2, at: at(1), order_id: "order_1" }),
      ]
    )
    expect(a.cause_type).toBe("fulfillment")
    expect(a.cause_ref).toBe("order_1")
    expect(a.cause_detail.unmatched).toEqual([])
    expect(a.cause_detail.parts.map((p) => p.column)).toEqual(["stocked", "reserved"])
  })

  it("leaves a manual edit unattributed", () => {
    const [a] = attributeMovements([mv({ id: "m1", stocked_delta: 7 })], [])
    expect(a.cause_type).toBe("unattributed")
    expect(a.cause_detail.unmatched).toEqual([{ column: "stocked", delta: 7 }])
  })

  it("never matches another item, another location, the wrong sign, or outside the window", () => {
    const events = [
      ev({ kind: "fulfillment", ref: "a", column: "stocked", delta: -1, inventory_item_id: "iitem_beans" }),
      ev({ kind: "fulfillment", ref: "b", column: "stocked", delta: -1, location_id: "sloc_abuja" }),
      ev({ kind: "fulfillment_canceled", ref: "c", column: "stocked", delta: 1 }),
      ev({ kind: "fulfillment", ref: "d", column: "stocked", delta: -1, at: at(600) }),
    ]
    expect(attributeMovements([mv({ id: "m1", stocked_delta: -1 })], events)[0].cause_type).toBe("unattributed")
  })

  it("does not use one event for two movements, even across runs", () => {
    const sale = ev({ kind: "fulfillment", ref: "fulit_1", column: "stocked", delta: -1 })
    const both = attributeMovements(
      [mv({ id: "m1", stocked_delta: -1 }), mv({ id: "m2", stocked_delta: -1, occurred_at: at(5) })],
      [sale]
    )
    expect(both.map((a) => a.cause_type)).toEqual(["fulfillment", "unattributed"])
    expect(attributeMovements([mv({ id: "m3", stocked_delta: -1 })], [sale], [eventKey(sale)])[0].cause_type).toBe(
      "unattributed"
    )
  })

  it("adds up several lines of the same item in one change", () => {
    const [a] = attributeMovements(
      [mv({ id: "m1", stocked_delta: -3 })],
      [
        ev({ kind: "fulfillment", ref: "f1", column: "stocked", delta: -1, at: at(2) }),
        ev({ kind: "fulfillment", ref: "f2", column: "stocked", delta: -2, at: at(3) }),
        ev({ kind: "fulfillment", ref: "f3", column: "stocked", delta: -5, at: at(1) }),
      ]
    )
    expect(a.cause_type).toBe("fulfillment")
    expect(a.cause_detail.parts[0].events.map((e) => e.ref).sort()).toEqual(["f1", "f2"])
  })

  it("prefers the closest matching event", () => {
    const [a] = attributeMovements(
      [mv({ id: "m1", stocked_delta: -1 })],
      [
        ev({ kind: "fulfillment", ref: "far", column: "stocked", delta: -1, at: at(90) }),
        ev({ kind: "fulfillment", ref: "near", column: "stocked", delta: -1, at: at(2) }),
      ]
    )
    expect(a.cause_detail.parts[0].events[0].ref).toBe("near")
  })

  it("says partial when only one of two columns is explained", () => {
    const [a] = attributeMovements(
      [mv({ id: "m1", stocked_delta: 5, reserved_delta: -1 })],
      [ev({ kind: "return_received", ref: "ritem_1", column: "stocked", delta: 5 })]
    )
    expect(a.cause_type).toBe("partial")
    expect(a.cause_detail.unmatched).toEqual([{ column: "reserved", delta: -1 }])
  })

  it("labels changes to the level itself without matching", () => {
    const out = attributeMovements(
      [
        mv({ id: "m1", operation: "insert", stocked_delta: 10 }),
        mv({ id: "m2", operation: "soft_delete" }),
        mv({ id: "m3", operation: "restore" }),
      ],
      []
    )
    expect(out.map((a) => a.cause_type)).toEqual(["level_created", "level_removed", "level_restored"])
  })

  it("explains both ends of a transfer", () => {
    const out = attributeMovements(
      [
        mv({ id: "out", location_id: "sloc_ph", stocked_delta: -4 }),
        mv({ id: "in", location_id: "sloc_abuja", stocked_delta: 4 }),
      ],
      [
        ev({ kind: "transfer_out", ref: "st_1", column: "stocked", delta: -4, location_id: "sloc_ph" }),
        ev({ kind: "transfer_in", ref: "st_1", column: "stocked", delta: 4, location_id: "sloc_abuja" }),
      ]
    )
    expect(out.map((a) => a.cause_type)).toEqual(["transfer_out", "transfer_in"])
  })
})
