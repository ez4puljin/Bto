-- 0260_pick_everywhere: the warehouse lead's right to every warehouse's goods (ADR-0415). Only adds
-- (ADR-0298). It goes to the positions that watch the preparation of every board
-- (`sales.boards.overview`, ADR-0388) and pick themselves: the lead's, never a keeper's. A system
-- role keeps it as an admin's tick (ADR-0165); ADMIN gets every code at the start of the api.
INSERT INTO "permissions" ("code") VALUES ('sales.orders.pickAll') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permission_overrides" ("role_id", "permission_code", "granted")
  SELECT r."id", 'sales.orders.pickAll', true FROM "roles" r
   WHERE r."is_system" AND r."code" <> 'ADMIN'
     AND EXISTS (SELECT 1 FROM "role_permissions" p WHERE p."role_id" = r."id" AND p."permission_code" = 'sales.boards.overview')
     AND EXISTS (SELECT 1 FROM "role_permissions" p WHERE p."role_id" = r."id" AND p."permission_code" = 'sales.orders.pick')
  ON CONFLICT ("role_id", "permission_code") DO UPDATE SET "granted" = true;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission_code")
  SELECT r."id", 'sales.orders.pickAll' FROM "roles" r
   WHERE EXISTS (SELECT 1 FROM "role_permissions" p WHERE p."role_id" = r."id" AND p."permission_code" = 'sales.boards.overview')
     AND EXISTS (SELECT 1 FROM "role_permissions" p WHERE p."role_id" = r."id" AND p."permission_code" = 'sales.orders.pick')
  ON CONFLICT DO NOTHING;
