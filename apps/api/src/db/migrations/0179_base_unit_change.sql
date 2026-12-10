-- Hand-written (ADR-0319): a product's base unit may take another unit of measure («ш» chosen where
-- «кг» was meant). Only the catalog's ProductBaseUnitService does it: it sets the transaction-local
-- setting tugeel.base_uom_change to 'on' around its one UPDATE. Everything else in the guard stays
-- as it was (0003_catalog): product, factor and base flag never change, and no other row's unit of
-- measure does.
CREATE OR REPLACE FUNCTION product_units_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.product_id IS DISTINCT FROM OLD.product_id
     OR (NEW.uom_id IS DISTINCT FROM OLD.uom_id
         AND NOT (OLD.is_base
                  AND OLD.superseded_at IS NULL
                  AND coalesce(current_setting('tugeel.base_uom_change', true), '') = 'on'))
     OR NEW.factor_to_base IS DISTINCT FROM OLD.factor_to_base
     OR NEW.is_base IS DISTINCT FROM OLD.is_base
     OR (OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at)
     OR (OLD.superseded_by IS NOT NULL AND NEW.superseded_by IS DISTINCT FROM OLD.superseded_by) THEN
    RAISE EXCEPTION 'product_units %: an immutable column changed', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
