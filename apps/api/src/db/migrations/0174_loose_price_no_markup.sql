-- A loose piece without a loose markup costs the warehouse price, half up to a whole tugrik: the
-- profile's rounding no longer lifts it (owner 2026-12-09; packages/shared pricing `loosePrice`).
-- Same columns, only loose_price changes, so the view is replaced in place and keeps its grants.
CREATE OR REPLACE VIEW ai.product_prices_today AS
WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date AS d)
SELECT p.id AS product_id, p.sku, p.name AS product_name, bm.name AS base_unit,
       t.warehouse_price, pp.id AS profile_id, pp.name AS profile_name,
       wm.name AS whole_unit_name, wu.factor_to_base AS whole_unit_factor,
       round(t.warehouse_price * wu.factor_to_base, 0)::numeric(14, 2) AS whole_unit_price,
       loose.price::numeric(14, 2) AS loose_price,
       retail.price::numeric(14, 2) AS retail_price,
       bulk.price::numeric(14, 2) AS retail_bulk_price,
       v.retail_bulk_min_qty, v.rounding, r.retail AS retail_rounding, t.valid_from, t.valid_to
  FROM public.product_prices t
  CROSS JOIN today
  JOIN public.products p ON p.id = t.product_id
  JOIN public.product_units bu ON bu.product_id = p.id AND bu.is_base
  JOIN public.uoms bm ON bm.id = bu.uom_id
  JOIN public.price_profiles pp ON pp.id = t.profile_id
  JOIN public.price_profile_versions v
    ON v.profile_id = t.profile_id AND v.valid_from <= today.d
   AND (v.valid_to IS NULL OR v.valid_to > today.d)
  LEFT JOIN public.product_units wu
    ON wu.product_id = p.id AND wu.uom_id = t.whole_uom_id AND wu.superseded_at IS NULL
   AND NOT wu.is_base
  LEFT JOIN public.uoms wm ON wm.id = wu.uom_id
  CROSS JOIN LATERAL (
    SELECT coalesce(v.retail_rounding, v.rounding) AS retail,
           coalesce(v.retail_bulk_rounding, v.retail_rounding, v.rounding) AS bulk
  ) r
  CROSS JOIN LATERAL (
    SELECT CASE WHEN v.loose_markup_pct = 0 OR v.rounding = 'WHOLE' THEN round(x.raw, 0)
                WHEN v.rounding LIKE 'UP_%' THEN ceil(x.raw / x.step) * x.step
                WHEN floor(ceil(x.raw) / x.step) * x.step > 0 THEN floor(ceil(x.raw) / x.step) * x.step
                ELSE ceil(x.raw) END AS price
      FROM (SELECT t.warehouse_price * (100 + v.loose_markup_pct) / 100 AS raw,
                   substring(v.rounding FROM '[0-9]+')::numeric AS step) x
  ) loose
  CROSS JOIN LATERAL (
    SELECT CASE WHEN r.retail = 'WHOLE' THEN round(x.raw, 0)
                WHEN r.retail LIKE 'UP_%' THEN ceil(x.raw / x.step) * x.step
                WHEN floor(ceil(x.raw) / x.step) * x.step > 0 THEN floor(ceil(x.raw) / x.step) * x.step
                ELSE ceil(x.raw) END AS price
      FROM (SELECT t.warehouse_price * (100 + v.retail_markup_pct) / 100 + v.retail_markup_amount AS raw,
                   substring(r.retail FROM '[0-9]+')::numeric AS step) x
  ) retail
  CROSS JOIN LATERAL (
    SELECT CASE WHEN x.raw IS NULL THEN NULL
                WHEN r.bulk = 'WHOLE' THEN round(x.raw, 0)
                WHEN r.bulk LIKE 'UP_%' THEN ceil(x.raw / x.step) * x.step
                WHEN floor(ceil(x.raw) / x.step) * x.step > 0 THEN floor(ceil(x.raw) / x.step) * x.step
                ELSE ceil(x.raw) END AS price
      FROM (SELECT CASE WHEN v.retail_bulk_min_qty IS NULL THEN NULL
                        WHEN v.retail_bulk_discount_pct IS NOT NULL
                          THEN retail.price * (100 - v.retail_bulk_discount_pct) / 100
                        ELSE t.warehouse_price * (100 + v.retail_bulk_markup_pct) / 100
                             + v.retail_markup_amount END AS raw,
                   substring(r.bulk FROM '[0-9]+')::numeric AS step) x
  ) bulk
 WHERE t.valid_from <= today.d AND (t.valid_to IS NULL OR t.valid_to > today.d);
