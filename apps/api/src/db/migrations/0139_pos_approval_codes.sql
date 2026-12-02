CREATE TABLE "pos_approval_codes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pos_approval_codes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"code" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"used_edge_node_id" bigint,
	"used_till_code" text,
	"used_for" text,
	CONSTRAINT "pos_approval_codes_code" CHECK ("pos_approval_codes"."code" ~ '^[0-9]{6}$'),
	CONSTRAINT "pos_approval_codes_expiry" CHECK ("pos_approval_codes"."expires_at" > "pos_approval_codes"."issued_at"),
	CONSTRAINT "pos_approval_codes_used" CHECK (("pos_approval_codes"."used_at" IS NULL) = ("pos_approval_codes"."used_edge_node_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "pos_void_reviews" (
	"void_id" bigint PRIMARY KEY NOT NULL,
	"reviewed_by" bigint NOT NULL,
	"reviewed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pos_approval_codes" ADD CONSTRAINT "pos_approval_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_approval_codes" ADD CONSTRAINT "pos_approval_codes_used_edge_node_id_pos_edge_nodes_id_fk" FOREIGN KEY ("used_edge_node_id") REFERENCES "public"."pos_edge_nodes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_void_reviews" ADD CONSTRAINT "pos_void_reviews_void_id_pos_voids_id_fk" FOREIGN KEY ("void_id") REFERENCES "public"."pos_voids"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_void_reviews" ADD CONSTRAINT "pos_void_reviews_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pos_approval_codes_user_idx" ON "pos_approval_codes" USING btree ("user_id","id");--> statement-breakpoint
CREATE INDEX "pos_approval_codes_open_idx" ON "pos_approval_codes" USING btree ("code") WHERE "pos_approval_codes"."used_at" IS NULL;--> statement-breakpoint
-- ADR-0270: a code is taken once (its use columns only); a camera check is never changed or removed.
REVOKE UPDATE, DELETE, TRUNCATE ON "pos_approval_codes" FROM app;--> statement-breakpoint
GRANT UPDATE ("used_at", "used_edge_node_id", "used_till_code", "used_for") ON "pos_approval_codes" TO app;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "pos_void_reviews" FROM app;
