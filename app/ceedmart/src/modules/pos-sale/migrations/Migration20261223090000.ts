import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261223090000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`
      create table if not exists "pos_sale" (
        "id" text not null,
        "pos_key" text not null,
        "device_id" text null,
        "status" text not null,
        "order_id" text null,
        "attempts" integer not null default 1,
        "last_error" text null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "pos_sale_pkey" primary key ("id")
      );
    `)
    // Total (not partial) so ON CONFLICT can arbitrate on it. Rows are
    // never soft-deleted.
    this.addSql(`create unique index if not exists "IDX_pos_sale_pos_key" on "pos_sale" ("pos_key");`)
    this.addSql(`create index if not exists "IDX_pos_sale_order_id" on "pos_sale" ("order_id");`)
  }

  async down(): Promise<void> {
    this.addSql(`drop table if exists "pos_sale" cascade;`)
  }
}
