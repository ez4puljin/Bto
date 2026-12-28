-- 0259_transfer_paper_batches: a hall movement's paper may be a whole batch's (ADR-0413). Only adds
-- (ADR-0298): the papers before it are one order's each.
ALTER TABLE "transfer_papers" ADD COLUMN "batch_id" bigint;--> statement-breakpoint
ALTER TABLE "transfer_papers" ADD CONSTRAINT "transfer_papers_batch_id_sales_pick_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."sales_pick_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transfer_papers_batch_idx" ON "transfer_papers" USING btree ("batch_id") WHERE "transfer_papers"."batch_id" IS NOT NULL;