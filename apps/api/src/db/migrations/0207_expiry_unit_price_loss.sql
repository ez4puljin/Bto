ALTER TABLE "expiry_markdowns" DROP CONSTRAINT "expiry_markdowns_loss_basis";--> statement-breakpoint
ALTER TABLE "expiry_markdowns" ADD COLUMN "loss_unit_price" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "expiry_markdowns" ADD COLUMN "discount_percent" integer;--> statement-breakpoint
ALTER TABLE "expiry_markdowns" ADD CONSTRAINT "expiry_markdowns_loss_unit_price" CHECK (("expiry_markdowns"."loss_unit_price" IS NOT NULL) = ("expiry_markdowns"."loss_basis" IS NOT DISTINCT FROM 'UNIT_PRICE') AND ("expiry_markdowns"."loss_unit_price" IS NULL OR ("expiry_markdowns"."loss_unit_price" > 0 AND "expiry_markdowns"."loss_unit_price" <> 'NaN'::numeric)));--> statement-breakpoint
ALTER TABLE "expiry_markdowns" ADD CONSTRAINT "expiry_markdowns_discount_percent" CHECK ("expiry_markdowns"."discount_percent" IS NULL OR ("expiry_markdowns"."discount_percent" BETWEEN 1 AND 99 AND "expiry_markdowns"."price_mode" = 'FIXED'));--> statement-breakpoint
ALTER TABLE "expiry_markdowns" ADD CONSTRAINT "expiry_markdowns_loss_basis" CHECK ("expiry_markdowns"."loss_basis" IS NULL OR ("expiry_markdowns"."loss_basis" IN ('PRICE','UNIT_PRICE') AND "expiry_markdowns"."receipt_line_id" IS NULL));--> statement-breakpoint

-- ADR-0358 #4–#5: a new approval counts its loss per sold unit from the catalogue's base price
-- frozen at publication (loss_unit_price) and may store the percent that set its fixed price.
-- Additive: two nullable columns, a widened basis and the two guards replaced; older approvals
-- keep their basis.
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
  IF source.item_id IS NOT NULL AND NEW.loss_basis IS NULL THEN
    SELECT * INTO STRICT line FROM goods_receipt_lines WHERE id=NEW.receipt_line_id;
    PERFORM 1 FROM goods_receipts WHERE id=line.receipt_id FOR UPDATE;
    SELECT * INTO valuation FROM stock_valuation_adjustments WHERE doc_type='GR' AND doc_id=line.receipt_id AND doc_line_id=line.id ORDER BY version DESC LIMIT 1;
    IF source.receipt_line_id<>NEW.receipt_line_id OR NEW.receipt_qty_base<>line.qty_base
      OR valuation.id IS NULL OR NEW.costing_version<>valuation.version OR NEW.accounting_amount<>valuation.amount THEN
      RAISE EXCEPTION 'expiry approval source snapshot does not match authoritative provenance' USING ERRCODE='23514';
    END IF;
    source_limit := source.qty_base;
  ELSE
    -- The system cost (ADR-0345) or the system price (ADR-0356): the frozen amount covers
    -- exactly the approved quantity; a receipt line linked before only bounds the quantity.
    IF NEW.receipt_line_id IS NOT NULL OR NEW.receipt_qty_base<>NEW.qty_budget OR NEW.costing_version<>1 THEN
      RAISE EXCEPTION 'expiry approval source snapshot does not match authoritative provenance' USING ERRCODE='23514';
    END IF;
    -- ADR-0358 #4: the catalogue's unit price frozen for the budget.
    IF NEW.loss_basis='UNIT_PRICE' AND NEW.accounting_amount<>round(NEW.loss_unit_price*NEW.qty_budget,2) THEN
      RAISE EXCEPTION 'expiry approval source snapshot does not match authoritative provenance' USING ERRCODE='23514';
    END IF;
    source_limit := coalesce(source.qty_base, item.qty_floor+item.qty_warehouse);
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

CREATE OR REPLACE FUNCTION expiry_sale_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE approved expiry_markdowns%ROWTYPE; split_total numeric; expected_cost numeric; expected_revenue numeric;
        expected_loss numeric; charged numeric; free_units numeric;
BEGIN
  SELECT * INTO STRICT approved FROM expiry_markdowns WHERE id=NEW.markdown_id;
  PERFORM 1 FROM expiry_items WHERE id=approved.item_id FOR UPDATE;
  SELECT coalesce(sum((s->>'amount')::numeric),0) INTO split_total FROM jsonb_array_elements(NEW.shares) s;
  -- ADR-0356: a PRICE approval compares the system price of the sold units (the price at sale
  -- for an ORDINARY-price offer) with the amount actually charged, tax included.
  IF approved.loss_basis='PRICE' AND approved.price_mode='ORDINARY' THEN
    expected_cost := round((NEW.input->>'baseUnitPrice')::numeric*NEW.qty_base,2);
  ELSIF approved.loss_basis='UNIT_PRICE' THEN
    expected_cost := round(approved.loss_unit_price*NEW.qty_base,2);
  ELSE
    expected_cost := round(approved.accounting_amount*NEW.qty_base/approved.receipt_qty_base,2);
  END IF;
  expected_revenue := CASE WHEN approved.loss_basis IN ('PRICE','UNIT_PRICE') THEN (NEW.input->>'grossAmount')::numeric ELSE NEW.revenue_amount END;
  IF approved.loss_basis='UNIT_PRICE' THEN
    -- ADR-0358 #4: per sold unit, max(0, unit price − the price charged); a free N+M unit loses
    -- the whole unit price, and the markup of a paid unit never offsets it.
    charged := CASE WHEN approved.price_mode='ORDINARY' THEN (NEW.input->>'baseUnitPrice')::numeric ELSE approved.unit_price END;
    free_units := CASE WHEN approved.buy_qty IS NULL THEN 0
      ELSE trunc(NEW.qty_base/(approved.buy_qty+approved.free_qty))*approved.free_qty END;
    expected_loss := round((NEW.qty_base-free_units)*greatest(0,approved.loss_unit_price-charged)
      +free_units*approved.loss_unit_price,2);
  ELSE
    expected_loss := greatest(0,NEW.cost_amount-NEW.revenue_amount);
  END IF;
  IF expected_cost IS NULL OR expected_loss IS NULL OR NEW.cost_amount<>expected_cost OR NEW.revenue_amount<>expected_revenue
    OR NEW.loss_amount<>expected_loss
    OR (approved.charge_employees IS FALSE AND NEW.shares<>'[]'::jsonb)
    OR (approved.charge_employees IS NOT FALSE AND split_total<>NEW.loss_amount) THEN
    RAISE EXCEPTION 'expiry loss must follow the frozen basis and the actual sale amount' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.shares) s WHERE (s->>'amount')::numeric<0 OR NOT EXISTS
      (SELECT 1 FROM jsonb_array_elements(approved.liable_users) u WHERE u->>'id'=s->>'userId')) THEN
    RAISE EXCEPTION 'expiry sale shares require frozen liable users' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
