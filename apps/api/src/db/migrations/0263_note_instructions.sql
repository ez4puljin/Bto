-- 0263_note_instructions: what a person tells the model about reading a supplier's delivery note
-- (ADR-0419), on the reading and kept with the supplier. Only adds (ADR-0298).
ALTER TABLE "receipt_note_readings" ADD COLUMN "instructions" text;--> statement-breakpoint
ALTER TABLE "receipt_note_readings" ADD COLUMN "keep_instructions" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "receipt_note_templates" ADD COLUMN "instructions" text;--> statement-breakpoint
ALTER TABLE "receipt_note_readings" ADD CONSTRAINT "receipt_note_readings_instructions" CHECK ("receipt_note_readings"."instructions" IS NULL OR length("receipt_note_readings"."instructions") BETWEEN 1 AND 2000);--> statement-breakpoint
ALTER TABLE "receipt_note_templates" ADD CONSTRAINT "receipt_note_templates_instructions" CHECK ("receipt_note_templates"."instructions" IS NULL OR length("receipt_note_templates"."instructions") BETWEEN 1 AND 2000);
