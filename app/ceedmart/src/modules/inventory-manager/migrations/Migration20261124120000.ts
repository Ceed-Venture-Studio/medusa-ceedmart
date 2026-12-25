import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// Inventory Manager step 2: snapshots and counts (FSD §5, decisions D3–D10).
// Review decisions and status changes go to the shared audit trail
// (modules/audit via lib/state-machine), not a table of their own.
// Constraints here back up the rules in lib/inventory-manager/rules.ts, so
// a bug or a script cannot store a count the business would reject.

export class Migration20261124120000 extends Migration {
  async up(): Promise<void> {
    const stamps = `
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null`

    this.addSql(`
      create table if not exists "stock_snapshot" (
        "id" text not null,
        "location_id" text not null,
        "location_name" text null,
        "taken_at" timestamptz not null,
        "db_snapshot" text not null,
        "item_count" integer not null,
        "total_stocked" numeric not null,
        "total_reserved" numeric not null,
        "created_by" text null,
        "created_by_label" text null,
        "note" text null,${stamps},
        constraint "stock_snapshot_pkey" primary key ("id")
      );`)
    this.addSql(`create index if not exists "IDX_stock_snapshot_location_taken" on "stock_snapshot" ("location_id", "taken_at" desc);`)

    this.addSql(`
      create table if not exists "stock_snapshot_row" (
        "id" text not null,
        "snapshot_id" text not null references "stock_snapshot" ("id") on delete cascade,
        "inventory_item_id" text not null,
        "variant_id" text null,
        "product_id" text null,
        "product_title" text null,
        "variant_title" text null,
        "sku" text null,
        "barcode" text null,
        "category_ids" jsonb null,
        "stocked_quantity" numeric not null,
        "reserved_quantity" numeric not null default 0,${stamps},
        constraint "stock_snapshot_row_pkey" primary key ("id"),
        constraint "stock_snapshot_row_item_unique" unique ("snapshot_id", "inventory_item_id")
      );`)

    this.addSql(`
      create table if not exists "stock_count" (
        "id" text not null,
        "location_id" text not null,
        "snapshot_id" text not null references "stock_snapshot" ("id"),
        "title" text null,
        "scope" jsonb not null,
        "blind" boolean not null default true,
        "status" text not null,
        "attempt" integer not null default 1,
        "parent_id" text null references "stock_count" ("id"),
        "root_id" text not null,
        "created_by" text null,
        "created_by_label" text null,
        "submitted_at" timestamptz null,
        "submitted_by" text null,
        "submitted_by_label" text null,
        "reviewed_at" timestamptz null,
        "reviewed_by" text null,
        "reviewed_by_label" text null,
        "review_reason_code" text null,
        "review_note" text null,${stamps},
        constraint "stock_count_pkey" primary key ("id"),
        constraint "stock_count_status_check" check ("status" in
          ('draft', 'submitted', 'approved', 'rejected', 'recount_requested', 'cancelled')),
        constraint "stock_count_attempt_check" check ("attempt" >= 1)
      );`)
    this.addSql(`create index if not exists "IDX_stock_count_location_created" on "stock_count" ("location_id", "created_at" desc);`)
    this.addSql(`create index if not exists "IDX_stock_count_status" on "stock_count" ("status");`)
    this.addSql(`create index if not exists "IDX_stock_count_root" on "stock_count" ("root_id", "attempt");`)
    // One live attempt per count: a recount replaces its parent.
    this.addSql(`create unique index if not exists "IDX_stock_count_one_child" on "stock_count" ("parent_id") where "parent_id" is not null;`)

    this.addSql(`
      create table if not exists "stock_count_row" (
        "id" text not null,
        "count_id" text not null references "stock_count" ("id") on delete cascade,
        "snapshot_row_id" text not null references "stock_snapshot_row" ("id"),
        "inventory_item_id" text not null,
        "variant_id" text null,
        "product_id" text null,
        "product_title" text null,
        "variant_title" text null,
        "sku" text null,
        "barcode" text null,
        "expected_quantity" numeric not null,
        "status" text not null default 'not_counted',
        "counted_quantity" numeric null,
        "variance" numeric null,
        "reason_code" text null,
        "note" text null,
        "entry_method" text null,
        "counted_by" text null,
        "counted_by_label" text null,
        "counted_at" timestamptz null,
        "locked" boolean not null default false,
        "carried_from_row_id" text null,${stamps},
        constraint "stock_count_row_pkey" primary key ("id"),
        constraint "stock_count_row_item_unique" unique ("count_id", "inventory_item_id"),
        constraint "stock_count_row_status_check" check ("status" in ('not_counted', 'counted', 'not_present')),
        constraint "stock_count_row_quantity_check" check (
          ("status" = 'not_counted' and "counted_quantity" is null)
          or ("status" = 'counted' and "counted_quantity" is not null and "counted_quantity" >= 0)
          or ("status" = 'not_present' and "counted_quantity" = 0 and "reason_code" is not null)),
        constraint "stock_count_row_entry_check" check ("entry_method" is null or "entry_method" in ('scan', 'search', 'list'))
      );`)
    this.addSql(`create index if not exists "IDX_stock_count_row_sku" on "stock_count_row" ("count_id", lower("sku"));`)
    this.addSql(`create index if not exists "IDX_stock_count_row_barcode" on "stock_count_row" ("count_id", "barcode");`)
    this.addSql(`create index if not exists "IDX_stock_count_row_item" on "stock_count_row" ("inventory_item_id");`)
  }

  async down(): Promise<void> {
    this.addSql(`drop table if exists "stock_count_row" cascade;`)
    this.addSql(`drop table if exists "stock_count" cascade;`)
    this.addSql(`drop table if exists "stock_snapshot_row" cascade;`)
    this.addSql(`drop table if exists "stock_snapshot" cascade;`)
  }
}
