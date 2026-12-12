-- ADR-0345: an expiry approval may freeze the product's system cost (stock value ÷ quantity) for
-- its own approved quantity instead of a receipt line. Additive: the column only loses NOT NULL,
-- and the two guards accept a record without a receipt source; a record linked to a receipt line
-- is checked exactly as before.
ALTER TABLE "expiry_markdowns" ALTER COLUMN "receipt_line_id" DROP NOT NULL;--> statement-breakpoint

CREATE OR REPLACE FUNCTION expiry_markdown_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item expiry_items%ROWTYPE; source expiry_item_sources%ROWTYPE; line goods_receipt_lines%ROWTYPE;
        valuation stock_valuation_adjustments%ROWTYPE; committed numeric; source_limit numeric;
BEGIN
  SELECT * INTO STRICT item FROM expiry_items WHERE id=NEW.item_id FOR UPDATE;
  SELECT * INTO source FROM expiry_item_sources WHERE item_id=NEW.item_id;
  IF item.status='ARCHIVED' OR item.product_id<>NEW.product_id OR NEW.expiry_date<>item.expiry_date
    OR NOT EXISTS(SELECT 1 FROM product_units WHERE id=NEW.product_unit_id AND product_id=item.product_id AND is_base) THEN
    RAISE EXCEPTION 'expiry approval source snapshot does not match authoritative provenance' USING ERRCODE='23514';
  END IF;
  IF source.item_id IS NOT NULL THEN
    SELECT * INTO STRICT line FROM goods_receipt_lines WHERE id=NEW.receipt_line_id;
    PERFORM 1 FROM goods_receipts WHERE id=line.receipt_id FOR UPDATE;
    SELECT * INTO valuation FROM stock_valuation_adjustments WHERE doc_type='GR' AND doc_id=line.receipt_id AND doc_line_id=line.id ORDER BY version DESC LIMIT 1;
    IF source.receipt_line_id<>NEW.receipt_line_id OR NEW.receipt_qty_base<>line.qty_base
      OR valuation.id IS NULL OR NEW.costing_version<>valuation.version OR NEW.accounting_amount<>valuation.amount THEN
      RAISE EXCEPTION 'expiry approval source snapshot does not match authoritative provenance' USING ERRCODE='23514';
    END IF;
    source_limit := source.qty_base;
  ELSE
    -- The system cost: the frozen amount covers exactly the approved quantity.
    IF NEW.receipt_line_id IS NOT NULL OR NEW.receipt_qty_base<>NEW.qty_budget OR NEW.costing_version<>1 THEN
      RAISE EXCEPTION 'expiry approval source snapshot does not match authoritative provenance' USING ERRCODE='23514';
    END IF;
    source_limit := item.qty_floor+item.qty_warehouse;
  END IF;
  SELECT coalesce(sum(CASE WHEN s.markdown_id IS NULL THEN m.qty_budget ELSE b.qty_sold END),0)
    INTO committed FROM expiry_markdowns m JOIN expiry_markdown_balances b ON b.markdown_id=m.id
    LEFT JOIN expiry_markdown_stops s ON s.markdown_id=m.id WHERE m.item_id=NEW.item_id;
  IF committed+NEW.qty_budget>least(source_limit,item.qty_floor+item.qty_warehouse) THEN
    RAISE EXCEPTION 'expiry approval exceeds observed or source quantity' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.liable_users) u
    WHERE jsonb_typeof(u)<>'object' OR NOT EXISTS(SELECT 1 FROM users WHERE id=(u->>'id')::bigint AND status='ACTIVE'))
    OR (SELECT count(*) FROM jsonb_array_elements(NEW.liable_users)) <>
       (SELECT count(DISTINCT u->>'id') FROM jsonb_array_elements(NEW.liable_users) u) THEN
    RAISE EXCEPTION 'expiry liable users must be active and deduplicated' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION expiry_balance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE approved expiry_markdowns%ROWTYPE; item expiry_items%ROWTYPE; source_qty numeric; other_sold numeric; actual numeric;
BEGIN
  SELECT * INTO STRICT approved FROM expiry_markdowns WHERE id=NEW.markdown_id;
  SELECT * INTO STRICT item FROM expiry_items WHERE id=approved.item_id FOR UPDATE;
  IF TG_OP='UPDATE' AND NEW.markdown_id<>OLD.markdown_id THEN
    RAISE EXCEPTION 'expiry budget identity is immutable' USING ERRCODE='23514';
  END IF;
  SELECT qty_base INTO source_qty FROM expiry_item_sources WHERE item_id=approved.item_id;
  source_qty := coalesce(source_qty, item.qty_floor+item.qty_warehouse);
  SELECT coalesce(sum(b.qty_sold),0) INTO other_sold FROM expiry_markdown_balances b
    JOIN expiry_markdowns m ON m.id=b.markdown_id WHERE m.item_id=approved.item_id AND m.id<>NEW.markdown_id;
  SELECT coalesce((SELECT sum(qty_base) FROM expiry_sale_allocations WHERE markdown_id=NEW.markdown_id),0)
    - coalesce((SELECT sum(r.qty_base) FROM expiry_return_allocations r JOIN expiry_sale_allocations s ON s.id=r.sale_allocation_id WHERE s.markdown_id=NEW.markdown_id),0) INTO actual;
  IF NEW.qty_sold<>actual OR NEW.qty_sold>approved.qty_budget OR other_sold+NEW.qty_sold>least(source_qty,item.qty_floor+item.qty_warehouse) THEN
    RAISE EXCEPTION 'expiry budget must equal finalized allocations within proven units' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION expiry_allocation_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_markdown_id bigint; approved expiry_markdowns%ROWTYPE; item expiry_items%ROWTYPE;
        actual numeric; cached numeric; source_qty numeric; global_sold numeric;
BEGIN
  IF TG_TABLE_NAME='expiry_sale_allocations' THEN target_markdown_id:=NEW.markdown_id;
  ELSE SELECT s.markdown_id INTO STRICT target_markdown_id FROM expiry_sale_allocations s WHERE s.id=NEW.sale_allocation_id;
  END IF;
  SELECT * INTO STRICT approved FROM expiry_markdowns m WHERE m.id=target_markdown_id;
  SELECT * INTO STRICT item FROM expiry_items WHERE id=approved.item_id FOR UPDATE;
  SELECT b.qty_sold INTO cached FROM expiry_markdown_balances b WHERE b.markdown_id=target_markdown_id;
  SELECT coalesce((SELECT sum(s.qty_base) FROM expiry_sale_allocations s WHERE s.markdown_id=target_markdown_id),0)
    -coalesce((SELECT sum(r.qty_base) FROM expiry_return_allocations r JOIN expiry_sale_allocations s ON s.id=r.sale_allocation_id WHERE s.markdown_id=target_markdown_id),0) INTO actual;
  SELECT src.qty_base INTO source_qty FROM expiry_item_sources src WHERE src.item_id=approved.item_id;
  source_qty := coalesce(source_qty, item.qty_floor+item.qty_warehouse);
  SELECT coalesce(sum(b.qty_sold),0) INTO global_sold FROM expiry_markdown_balances b JOIN expiry_markdowns m ON m.id=b.markdown_id WHERE m.item_id=approved.item_id;
  IF cached IS NULL OR cached<>actual OR actual<0 OR actual>approved.qty_budget OR global_sold>least(source_qty,item.qty_floor+item.qty_warehouse) THEN
    RAISE EXCEPTION 'expiry allocation and bounded budget must commit atomically' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
