-- «Огт тоологдоогүй бараа» (owner 2026-12-03, ADR-0281): when every counter of a product count has
-- sent, the listed products nobody counted go to every counter; from then each of them is counted
-- only by its scanned barcode. The moment is kept on the count.

ALTER TABLE "stocktakes" ADD COLUMN "recount_at" timestamp with time zone;
