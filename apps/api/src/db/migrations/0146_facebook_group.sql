-- The company's public Facebook group (owner 2026-12-03, ADR-0276): kept with the connection so
-- Bto can offer it when a post is shared. Meta has no API into groups, so it is only an address.

ALTER TABLE "facebook_settings" ADD COLUMN "group_url" text;--> statement-breakpoint
ALTER TABLE "facebook_settings" ADD CONSTRAINT "facebook_settings_group_url" CHECK ("facebook_settings"."group_url" IS NULL OR "facebook_settings"."group_url" ~ '^https://(www\.)?facebook\.com/groups/[A-Za-z0-9._-]+/?$');
