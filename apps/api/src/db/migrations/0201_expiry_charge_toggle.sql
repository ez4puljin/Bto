ALTER TABLE "expiry_markdowns" ADD COLUMN "charge_employees" boolean;--> statement-breakpoint
ALTER TABLE "expiry_markdowns" ADD CONSTRAINT "expiry_markdowns_charge" CHECK (
  charge_employees IS NULL
  OR (charge_employees AND payroll_month IS NOT NULL AND jsonb_array_length(liable_users) > 0)
  OR (NOT charge_employees AND payroll_month IS NULL AND liable_users = '[]'::jsonb)
);--> statement-breakpoint

-- ADR-0349: only explicit false opts out. Always account for the real loss, including
-- company-only losses with no employee shares. Null keeps existing approvals unchanged.
CREATE OR REPLACE FUNCTION expiry_sale_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE approved expiry_markdowns%ROWTYPE; split_total numeric;
BEGIN
  SELECT * INTO STRICT approved FROM expiry_markdowns WHERE id=NEW.markdown_id;
  PERFORM 1 FROM expiry_items WHERE id=approved.item_id FOR UPDATE;
  SELECT coalesce(sum((s->>'amount')::numeric),0) INTO split_total FROM jsonb_array_elements(NEW.shares) s;
  IF NEW.cost_amount<>round(approved.accounting_amount*NEW.qty_base/approved.receipt_qty_base,2)
    OR NEW.loss_amount<>greatest(0,NEW.cost_amount-NEW.revenue_amount)
    OR (approved.charge_employees IS FALSE AND NEW.shares<>'[]'::jsonb)
    OR (approved.charge_employees IS NOT FALSE AND split_total<>NEW.loss_amount) THEN
    RAISE EXCEPTION 'expiry loss must follow frozen acquisition cost and actual sale revenue' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.shares) s WHERE (s->>'amount')::numeric<0 OR NOT EXISTS
      (SELECT 1 FROM jsonb_array_elements(approved.liable_users) u WHERE u->>'id'=s->>'userId')) THEN
    RAISE EXCEPTION 'expiry sale shares require frozen liable users' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION expiry_return_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original expiry_sale_allocations%ROWTYPE; returned numeric; split_total numeric; original_share jsonb;
        expected numeric; actual numeric; owner_item bigint; charge_staff boolean;
BEGIN
  SELECT m.item_id, m.charge_employees INTO STRICT owner_item, charge_staff
    FROM expiry_sale_allocations s JOIN expiry_markdowns m ON m.id=s.markdown_id WHERE s.id=NEW.sale_allocation_id;
  PERFORM 1 FROM expiry_items WHERE id=owner_item FOR UPDATE;
  -- Lock the parent to serialize returns. Original allocations are immutable.
  SELECT * INTO STRICT original FROM expiry_sale_allocations WHERE id=NEW.sale_allocation_id;
  SELECT coalesce(sum(qty_base),0) INTO returned FROM expiry_return_allocations WHERE sale_allocation_id=original.id;
  IF returned+NEW.qty_base>original.qty_base OR jsonb_array_length(NEW.shares)<>jsonb_array_length(original.shares) THEN
    RAISE EXCEPTION 'expiry return exceeds the original allocation' USING ERRCODE='23514';
  END IF;
  IF charge_staff IS FALSE THEN
    expected := round(original.loss_amount*(returned+NEW.qty_base)/original.qty_base,2)
              - round(original.loss_amount*returned/original.qty_base,2);
    IF NEW.shares<>'[]'::jsonb OR NEW.loss_amount<>expected THEN
      RAISE EXCEPTION 'expiry return must reverse the company loss cumulatively' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT coalesce(-sum((s->>'amount')::numeric),0) INTO split_total FROM jsonb_array_elements(NEW.shares) s;
  IF split_total<>NEW.loss_amount THEN
    RAISE EXCEPTION 'expiry return exceeds the original allocation' USING ERRCODE='23514';
  END IF;
  FOR original_share IN SELECT * FROM jsonb_array_elements(original.shares) LOOP
    expected := round((original_share->>'amount')::numeric*(returned+NEW.qty_base)/original.qty_base,2)
               - round((original_share->>'amount')::numeric*returned/original.qty_base,2);
    SELECT -(s->>'amount')::numeric INTO actual FROM jsonb_array_elements(NEW.shares) s WHERE s->>'userId'=original_share->>'userId';
    IF actual IS NULL OR actual<>expected THEN
      RAISE EXCEPTION 'expiry return must reverse each original employee share cumulatively' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
