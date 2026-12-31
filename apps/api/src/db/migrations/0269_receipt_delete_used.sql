-- ADR-0434: a posted receipt whose goods were partly sold or moved on is deleted too. The app first takes
-- all its goods out again (its own cost layers first, then the oldest), so its rows net to nothing in
-- each warehouse; the shelves then follow whatever the other documents left on them. Goods still held
-- are guarded as before (ADR-0362). The function alone changes: same name, same rights, no row rewritten.
CREATE OR REPLACE FUNCTION purge_goods_receipt(p_id bigint) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_copy jsonb;
  v_values jsonb;
BEGIN
  PERFORM 1 FROM goods_receipts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'receipt % not found', p_id USING ERRCODE = 'no_data_found';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (SELECT warehouse_id, product_id, lot_id, sum(qty_base) AS q FROM stock_ledger
             WHERE doc_type = 'GR' AND doc_id = p_id GROUP BY 1, 2, 3) l
      FULL JOIN (SELECT warehouse_id, product_id, lot_id, sum(qty_left) AS q FROM stock_cost_layers
                  WHERE source_doc_type = 'GR' AND source_doc_id = p_id GROUP BY 1, 2, 3) c
        ON c.warehouse_id = l.warehouse_id AND c.product_id = l.product_id AND c.lot_id IS NOT DISTINCT FROM l.lot_id
     WHERE coalesce(l.q, 0) <> coalesce(c.q, 0)) THEN
    RAISE EXCEPTION 'RECEIPT_GOODS_USED' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (SELECT warehouse_id, bin_id, product_id, lot_id, sum(qty_base) AS q FROM stock_ledger
             WHERE doc_type = 'GR' AND doc_id = p_id GROUP BY 1, 2, 3, 4) l
      LEFT JOIN bin_stock b ON b.warehouse_id = l.warehouse_id AND b.bin_id = l.bin_id
                           AND b.product_id = l.product_id AND b.lot_id IS NOT DISTINCT FROM l.lot_id
     WHERE l.q > coalesce(b.on_hand, 0)
       AND EXISTS (SELECT 1 FROM stock_ledger s
                    WHERE s.doc_type = 'GR' AND s.doc_id = p_id AND s.warehouse_id = l.warehouse_id
                      AND s.product_id = l.product_id AND s.lot_id IS NOT DISTINCT FROM l.lot_id
                   HAVING sum(s.qty_base) <> 0)) THEN
    RAISE EXCEPTION 'RECEIPT_GOODS_USED' USING ERRCODE = 'P0001';
  END IF;
  UPDATE bin_stock b SET on_hand = b.on_hand - l.q, updated_at = now()
    FROM (SELECT warehouse_id, bin_id, product_id, lot_id, sum(qty_base) AS q FROM stock_ledger
           WHERE doc_type = 'GR' AND doc_id = p_id GROUP BY 1, 2, 3, 4) l
   WHERE b.warehouse_id = l.warehouse_id AND b.bin_id = l.bin_id AND b.product_id = l.product_id
     AND b.lot_id IS NOT DISTINCT FROM l.lot_id AND l.q <> 0;
  -- The balance loses the pieces and exactly what their layers are worth, so the average of what
  -- stays is what it would have been without this receipt.
  UPDATE warehouse_stock w
     SET on_hand = w.on_hand - l.q,
         sellable_on_hand = w.sellable_on_hand - l.sq,
         avg_cost = CASE WHEN w.on_hand - l.q > 0 AND w.on_hand * w.avg_cost - l.v >= 0
                         THEN round((w.on_hand * w.avg_cost - l.v) / (w.on_hand - l.q), 4)
                         ELSE w.avg_cost END,
         updated_at = now()
    FROM (SELECT s.warehouse_id, s.product_id, s.lot_id, sum(s.qty_base) AS q,
                 coalesce(sum(s.qty_base) FILTER (WHERE b.sellable), 0) AS sq,
                 coalesce((SELECT sum(c.qty_left * c.unit_cost) FROM stock_cost_layers c
                            WHERE c.source_doc_type = 'GR' AND c.source_doc_id = p_id
                              AND c.warehouse_id = s.warehouse_id AND c.product_id = s.product_id
                              AND c.lot_id IS NOT DISTINCT FROM s.lot_id), 0) AS v
            FROM stock_ledger s JOIN bins b ON b.id = s.bin_id
           WHERE s.doc_type = 'GR' AND s.doc_id = p_id GROUP BY 1, 2, 3) l
   WHERE w.warehouse_id = l.warehouse_id AND w.product_id = l.product_id
     AND w.lot_id IS NOT DISTINCT FROM l.lot_id AND (l.q <> 0 OR l.sq <> 0);
  -- What the rows about to go are worth for goods taken out again: what came in less what went out.
  SELECT coalesce(jsonb_agg(to_jsonb(k)), '[]'::jsonb) INTO v_values
    FROM (SELECT s.warehouse_id, s.product_id, s.lot_id, min(s.effective_date) AS effective_date,
                 max(s.doc_line_id) AS doc_line_id, sum(s.qty_base) FILTER (WHERE s.qty_base > 0) AS qty_in,
                 (array_agg(s.created_by ORDER BY s.id DESC))[1] AS created_by,
                 round(sum(s.qty_base * s.unit_cost)
                       + coalesce((SELECT sum(a.value_delta) FROM stock_valuation_adjustments a
                                    WHERE a.doc_type = 'GR' AND a.doc_id = p_id AND a.warehouse_id = s.warehouse_id
                                      AND a.product_id = s.product_id AND a.lot_id IS NOT DISTINCT FROM s.lot_id), 0), 2) AS worth
            FROM stock_ledger s WHERE s.doc_type = 'GR' AND s.doc_id = p_id
           GROUP BY 1, 2, 3 HAVING sum(s.qty_base) = 0) k
   WHERE abs(k.worth) >= 1;
  SELECT jsonb_build_object(
      'receipt', (SELECT to_jsonb(r) FROM goods_receipts r WHERE r.id = p_id),
      'lines', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM goods_receipt_lines x WHERE x.receipt_id = p_id),
      'revisions', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM goods_receipt_revisions x WHERE x.receipt_id = p_id),
      'confirmations', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM goods_receipt_confirmations x WHERE x.receipt_id = p_id),
      'discounts', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM goods_receipt_discounts x WHERE x.receipt_id = p_id),
      'discountLines', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM goods_receipt_discount_lines x
                         WHERE x.line_id IN (SELECT id FROM goods_receipt_lines WHERE receipt_id = p_id)),
      'stockLedger', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM stock_ledger x WHERE x.doc_type = 'GR' AND x.doc_id = p_id),
      'costLayers', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM stock_cost_layers x WHERE x.source_doc_type = 'GR' AND x.source_doc_id = p_id),
      'costings', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]'::jsonb) FROM stock_valuation_adjustments x WHERE x.doc_type = 'GR' AND x.doc_id = p_id),
      'stockValue', (SELECT coalesce(sum(x.qty_left * x.unit_cost), 0) FROM stock_cost_layers x WHERE x.source_doc_type = 'GR' AND x.source_doc_id = p_id))
    INTO v_copy;
  PERFORM set_config('bto.purge', 'on', true);
  DELETE FROM stock_valuation_adjustments WHERE doc_type = 'GR' AND doc_id = p_id;
  DELETE FROM stock_cost_layers WHERE source_doc_type = 'GR' AND source_doc_id = p_id;
  DELETE FROM stock_ledger WHERE doc_type = 'GR' AND doc_id = p_id;
  PERFORM set_config('bto.purge', 'off', true);
  -- The cost those goods left at stays with the stock's value: a value-only row, no quantity.
  INSERT INTO stock_valuation_adjustments
    (posted_at, effective_date, warehouse_id, product_id, lot_id, doc_type, doc_id, doc_line_id, version,
     qty_base, free_goods, amount, value_before, value_delta, on_hand_at, absorbed, variance, avg_before, avg_after, created_by)
  SELECT now(), k.effective_date, k.warehouse_id, k.product_id, k.lot_id, 'GR', p_id, k.doc_line_id, 1,
         k.qty_in, false, greatest(k.worth, 0), greatest(-k.worth, 0), k.worth, greatest(w.on_hand, 0),
         k.worth, 0, greatest(w.avg_cost, 0), greatest(w.avg_cost, 0), k.created_by
    FROM jsonb_to_recordset(v_values) AS k(warehouse_id bigint, product_id bigint, lot_id bigint, effective_date date,
                                           doc_line_id bigint, qty_in numeric, created_by bigint, worth numeric)
    JOIN warehouse_stock w ON w.warehouse_id = k.warehouse_id AND w.product_id = k.product_id
                          AND w.lot_id IS NOT DISTINCT FROM k.lot_id;
  DELETE FROM receipt_note_readings WHERE receipt_id = p_id;
  DELETE FROM goods_receipt_revisions WHERE receipt_id = p_id;
  DELETE FROM goods_receipt_confirmations WHERE receipt_id = p_id;
  DELETE FROM goods_receipt_discount_lines WHERE line_id IN (SELECT id FROM goods_receipt_lines WHERE receipt_id = p_id);
  DELETE FROM goods_receipt_discounts WHERE receipt_id = p_id;
  DELETE FROM goods_receipt_lines WHERE receipt_id = p_id;
  DELETE FROM goods_receipts WHERE id = p_id;
  RETURN v_copy;
END $$;
