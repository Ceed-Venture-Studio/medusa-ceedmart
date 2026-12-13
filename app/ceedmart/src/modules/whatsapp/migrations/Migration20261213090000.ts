import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261213090000 extends Migration {
  async up(): Promise<void> {
    this.addSql(`
      create table if not exists "whatsapp_conversation" (
        "id" text not null,
        "wa_id" text not null,
        "shopper_id" text not null,
        "customer_id" text null,
        "smartai_session_id" text null,
        "profile_name" text null,
        "last_inbound_at" timestamptz null,
        "handoff_requested_at" timestamptz null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "whatsapp_conversation_pkey" primary key ("id")
      );
    `)
    this.addSql(`create unique index if not exists "IDX_whatsapp_conversation_wa_id_unique" on "whatsapp_conversation" ("wa_id") where "deleted_at" is null;`)

    this.addSql(`
      create table if not exists "whatsapp_inbound_message" (
        "id" text not null,
        "wa_message_id" text not null,
        "wa_id" text not null,
        "kind" text not null,
        "status" text not null default 'received',
        "error" text null,
        "created_at" timestamptz not null default now(),
        "updated_at" timestamptz not null default now(),
        "deleted_at" timestamptz null,
        constraint "whatsapp_inbound_message_pkey" primary key ("id")
      );
    `)
    // A redelivered webhook fails here instead of running the turn twice.
    this.addSql(`create unique index if not exists "IDX_whatsapp_inbound_message_wa_message_id_unique" on "whatsapp_inbound_message" ("wa_message_id") where "deleted_at" is null;`)
    this.addSql(`create index if not exists "IDX_whatsapp_inbound_message_wa_id" on "whatsapp_inbound_message" ("wa_id") where "deleted_at" is null;`)
  }

  async down(): Promise<void> {
    this.addSql(`drop table if exists "whatsapp_inbound_message" cascade;`)
    this.addSql(`drop table if exists "whatsapp_conversation" cascade;`)
  }
}
