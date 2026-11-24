import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// The stock movement log (docs/inventory-manager-decisions.md, D4/D6).
//
// A trigger on `inventory_level` writes one `inventory_movement` row per
// change to stocked or reserved quantity, in the same transaction as the
// change. Medusa's own `inventory-level.updated` event carries only the
// level id, so a subscriber cannot recover before/after or the delta when
// updates land close together; the trigger is lossless and also catches
// scripts and direct SQL.
//
// Logging must never block a sale: if writing the movement fails, the
// trigger swallows the error with a WARNING and the stock change commits.

export class Migration20261124090000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`
      create table if not exists "inventory_movement" (
        "id" text not null default ('imov_' || replace(gen_random_uuid()::text, '-', '')),
        "inventory_level_id" text not null,
        "inventory_item_id" text not null,
        "location_id" text not null,
        "operation" text not null,
        "stocked_before" numeric null,
        "stocked_after" numeric null,
        "stocked_delta" numeric not null default 0,
        "reserved_before" numeric null,
        "reserved_after" numeric null,
        "reserved_delta" numeric not null default 0,
        "occurred_at" timestamptz not null default clock_timestamp(),
        "txid" text not null default txid_current()::text,
        "db_user" text not null default current_user,
        "cause_type" text null,
        "cause_ref" text null,
        "cause_detail" jsonb null,
        "attributed_at" timestamptz null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "inventory_movement_pkey" primary key ("id"),
        constraint "inventory_movement_operation_check"
          check ("operation" in ('insert', 'update', 'delete', 'soft_delete', 'restore'))
      );
    `)
    this.addSql(`create index if not exists "IDX_inventory_movement_item_location_time" on "inventory_movement" ("inventory_item_id", "location_id", "occurred_at" desc);`)
    this.addSql(`create index if not exists "IDX_inventory_movement_location_time" on "inventory_movement" ("location_id", "occurred_at" desc);`)
    this.addSql(`create index if not exists "IDX_inventory_movement_unattributed" on "inventory_movement" ("occurred_at") where "attributed_at" is null;`)

    this.addSql(`
      create or replace function ceedmart_log_inventory_movement() returns trigger
      language plpgsql as $fn$
      declare
        op text;
      begin
        begin
          if TG_OP = 'INSERT' then
            insert into inventory_movement (
              inventory_level_id, inventory_item_id, location_id, operation,
              stocked_after, stocked_delta, reserved_after, reserved_delta)
            values (
              NEW.id, NEW.inventory_item_id, NEW.location_id, 'insert',
              NEW.stocked_quantity, coalesce(NEW.stocked_quantity, 0),
              NEW.reserved_quantity, coalesce(NEW.reserved_quantity, 0));
            return NEW;
          end if;

          if TG_OP = 'DELETE' then
            insert into inventory_movement (
              inventory_level_id, inventory_item_id, location_id, operation,
              stocked_before, stocked_delta, reserved_before, reserved_delta)
            values (
              OLD.id, OLD.inventory_item_id, OLD.location_id, 'delete',
              OLD.stocked_quantity, -coalesce(OLD.stocked_quantity, 0),
              OLD.reserved_quantity, -coalesce(OLD.reserved_quantity, 0));
            return OLD;
          end if;

          -- UPDATE: only quantity changes and (un)deleting the level count.
          if OLD.deleted_at is null and NEW.deleted_at is not null then
            op := 'soft_delete';
          elsif OLD.deleted_at is not null and NEW.deleted_at is null then
            op := 'restore';
          elsif NEW.stocked_quantity is distinct from OLD.stocked_quantity
             or NEW.reserved_quantity is distinct from OLD.reserved_quantity then
            op := 'update';
          else
            return NEW;
          end if;

          insert into inventory_movement (
            inventory_level_id, inventory_item_id, location_id, operation,
            stocked_before, stocked_after, stocked_delta,
            reserved_before, reserved_after, reserved_delta)
          values (
            NEW.id, NEW.inventory_item_id, NEW.location_id, op,
            OLD.stocked_quantity, NEW.stocked_quantity,
            coalesce(NEW.stocked_quantity, 0) - coalesce(OLD.stocked_quantity, 0),
            OLD.reserved_quantity, NEW.reserved_quantity,
            coalesce(NEW.reserved_quantity, 0) - coalesce(OLD.reserved_quantity, 0));
          return NEW;
        exception when others then
          raise warning 'inventory_movement not recorded for level %: %',
            coalesce(NEW.id, OLD.id), SQLERRM;
          if TG_OP = 'DELETE' then return OLD; end if;
          return NEW;
        end;
      end
      $fn$;
    `)
    this.addSql(`drop trigger if exists "ceedmart_inventory_movement" on "inventory_level";`)
    this.addSql(`
      create trigger "ceedmart_inventory_movement"
        after insert or update or delete on "inventory_level"
        for each row execute function ceedmart_log_inventory_movement();
    `)
  }

  async down(): Promise<void> {
    this.addSql(`drop trigger if exists "ceedmart_inventory_movement" on "inventory_level";`)
    this.addSql(`drop function if exists ceedmart_log_inventory_movement();`)
    this.addSql(`drop table if exists "inventory_movement" cascade;`)
  }
}
