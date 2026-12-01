-- Hand-written (ADR-0268): the books cost stock first in first out instead of at the moving average.
-- Each inbound movement that brings units into a warehouse leaves a cost layer; an outbound movement
-- takes the oldest layers first and is costed at what it took. Bin moves inside a warehouse touch no
-- layer. Their Drizzle objects live in src/modules/inventory/ledger.schema.ts (not in the schema
-- aggregator), and only stock-posting.service.ts writes them.

CREATE TABLE "stock_cost_layers" (
  "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "warehouse_id" bigint NOT NULL REFERENCES "warehouses" ("id"),
  "product_id" bigint NOT NULL REFERENCES "products" ("id"),
  "lot_id" bigint REFERENCES "lots" ("id"),
  -- FIFO order: oldest first, then id. A layer moved by a transfer keeps the time it first came in.
  "received_at" timestamp with time zone NOT NULL,
  -- The document line the layer came in by: a receipt line, a transfer line, a return, an adjustment,
  -- or OPENING for what the changeover found without an inbound row behind it.
  "source_doc_type" text NOT NULL,
  "source_doc_id" bigint NOT NULL,
  "source_doc_line_id" bigint NOT NULL,
  "unit_cost" numeric(14, 4) NOT NULL,
  "qty_in" numeric(14, 3) NOT NULL,
  "qty_left" numeric(14, 3) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "stock_cost_layers_cost" CHECK ("unit_cost" >= 0),
  CONSTRAINT "stock_cost_layers_qty" CHECK ("qty_in" > 0 AND "qty_left" >= 0 AND "qty_left" <= "qty_in")
);
--> statement-breakpoint
CREATE INDEX "stock_cost_layers_open" ON "stock_cost_layers" ("warehouse_id", "product_id", "lot_id", "received_at", "id")
  WHERE "qty_left" > 0;
--> statement-breakpoint
CREATE INDEX "stock_cost_layers_source" ON "stock_cost_layers" ("source_doc_type", "source_doc_line_id");
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "stock_cost_layers" FROM app;
--> statement-breakpoint

-- The changeover (owner 2026-12-01, «Орлого бүрээр сэргээх»): each warehouse balance's stock is
-- taken to be what its newest inbound rows brought in (the layers FIFO leaves), each at its own cost
-- (a receipt line at its latest costing); what no inbound row covers stays at the old average. The
-- difference of the stock's value is booked once, against the cost of sales, by the api's start
-- (`StockPostingService.bookFifoChangeover`).
CREATE TABLE "stock_fifo_changeover" (
  "warehouse_id" bigint PRIMARY KEY REFERENCES "warehouses" ("id"),
  "value_before" numeric(16, 2) NOT NULL,
  "value_after" numeric(16, 2) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "booked_at" timestamp with time zone
);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "stock_fifo_changeover" FROM app;
--> statement-breakpoint

INSERT INTO "stock_fifo_changeover" ("warehouse_id", "value_before", "value_after")
SELECT "warehouse_id", sum(round("on_hand" * "avg_cost", 2)), sum(round("on_hand" * "avg_cost", 2))
  FROM "warehouse_stock" WHERE "on_hand" > 0 GROUP BY "warehouse_id";
--> statement-breakpoint

INSERT INTO "stock_cost_layers" ("warehouse_id", "product_id", "lot_id", "received_at", "source_doc_type",
  "source_doc_id", "source_doc_line_id", "unit_cost", "qty_in", "qty_left")
WITH "inbound" AS (
  SELECT l."id", l."posted_at", l."warehouse_id", l."product_id", l."lot_id", l."qty_base", l."doc_type",
         l."doc_id", l."doc_line_id",
         CASE WHEN l."movement_type" = 'RECEIPT' AND l."doc_type" = 'GR'
              THEN coalesce((SELECT CASE WHEN a."free_goods" THEN 0
                                         ELSE round(a."amount" / nullif(a."qty_base", 0), 4) END
                               FROM "stock_valuation_adjustments" a
                              WHERE a."doc_type" = 'GR' AND a."doc_line_id" = l."doc_line_id"
                              ORDER BY a."version" DESC LIMIT 1), l."unit_cost")
              ELSE l."unit_cost" END AS "unit_cost",
         sum(l."qty_base") OVER (PARTITION BY l."warehouse_id", l."product_id", l."lot_id"
                                 ORDER BY l."posted_at" DESC, l."id" DESC) AS "newer"
    FROM "stock_ledger" l
   WHERE l."qty_base" > 0
     AND l."movement_type" IN ('RECEIPT', 'TRANSFER_IN', 'RETURN_IN', 'GOODS_ISSUE_REVERSAL', 'ADJUSTMENT',
                               'COUNT_CORRECTION'))
SELECT i."warehouse_id", i."product_id", i."lot_id", i."posted_at", i."doc_type", i."doc_id", i."doc_line_id",
       greatest(i."unit_cost", 0),
       least(i."qty_base", ws."on_hand" - (i."newer" - i."qty_base")),
       least(i."qty_base", ws."on_hand" - (i."newer" - i."qty_base"))
  FROM "inbound" i
  JOIN "warehouse_stock" ws ON ws."warehouse_id" = i."warehouse_id" AND ws."product_id" = i."product_id"
                           AND ws."lot_id" IS NOT DISTINCT FROM i."lot_id"
 WHERE ws."on_hand" > 0 AND i."newer" - i."qty_base" < ws."on_hand"
 ORDER BY i."posted_at", i."id";
--> statement-breakpoint

-- What no inbound row covers (stock older than its rows, or moved by bin moves only): the old average.
INSERT INTO "stock_cost_layers" ("warehouse_id", "product_id", "lot_id", "received_at", "source_doc_type",
  "source_doc_id", "source_doc_line_id", "unit_cost", "qty_in", "qty_left")
SELECT ws."warehouse_id", ws."product_id", ws."lot_id", '1970-01-01T00:00:00Z', 'OPENING', 0, 0, ws."avg_cost",
       ws."on_hand" - coalesce(c."qty", 0), ws."on_hand" - coalesce(c."qty", 0)
  FROM "warehouse_stock" ws
  LEFT JOIN (SELECT "warehouse_id", "product_id", "lot_id", sum("qty_left") AS "qty"
               FROM "stock_cost_layers" GROUP BY "warehouse_id", "product_id", "lot_id") c
         ON c."warehouse_id" = ws."warehouse_id" AND c."product_id" = ws."product_id"
        AND c."lot_id" IS NOT DISTINCT FROM ws."lot_id"
 WHERE ws."on_hand" > coalesce(c."qty", 0);
--> statement-breakpoint

UPDATE "warehouse_stock" ws
   SET "avg_cost" = round(v."value" / ws."on_hand", 4), "updated_at" = now()
  FROM (SELECT "warehouse_id", "product_id", "lot_id", sum("qty_left" * "unit_cost") AS "value"
          FROM "stock_cost_layers" GROUP BY "warehouse_id", "product_id", "lot_id") v
 WHERE ws."on_hand" > 0 AND v."warehouse_id" = ws."warehouse_id" AND v."product_id" = ws."product_id"
   AND v."lot_id" IS NOT DISTINCT FROM ws."lot_id" AND ws."avg_cost" <> round(v."value" / ws."on_hand", 4);
--> statement-breakpoint

UPDATE "stock_fifo_changeover" c
   SET "value_after" = a."value"
  FROM (SELECT "warehouse_id", sum(round("on_hand" * "avg_cost", 2)) AS "value"
          FROM "warehouse_stock" WHERE "on_hand" > 0 GROUP BY "warehouse_id") a
 WHERE a."warehouse_id" = c."warehouse_id";
--> statement-breakpoint
UPDATE "stock_fifo_changeover" SET "booked_at" = now() WHERE "value_after" = "value_before";
