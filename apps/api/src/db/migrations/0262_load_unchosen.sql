-- 0262_load_unchosen: a hall movement whose app did not ask whether it is the main load or urgent
-- (ADR-0418). Only adds (ADR-0298).
ALTER TABLE "sales_orders" ADD COLUMN "load_unchosen" boolean DEFAULT false NOT NULL;
