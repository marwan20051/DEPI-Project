-- One-time opening inventory for the DEPI demonstration database.
-- Target the first 90% of active, priced products in stable ID order.
-- Only new demo batches receive stock. Re-running never refills a sold batch.
BEGIN;

WITH ranked AS (
    SELECT product_id, row_number() OVER (ORDER BY product_id) AS position,
           count(*) OVER () AS product_count
    FROM public.products
    WHERE active AND selling_price IS NOT NULL
), new_batches AS (
    INSERT INTO public.batches
        (product_id, batch_number, source_row_key, expiry_date, status, status_reason)
    SELECT product_id, 'DEPI-DEMO-' || product_id, 'depi-demo-opening-v1:' || product_id,
           CURRENT_DATE + 365, 'available', 'Synthetic graduation demo opening balance'
    FROM ranked
    WHERE position <= ceil(product_count * 0.9)
      AND NOT EXISTS (
          SELECT 1 FROM public.batches b
          JOIN public.batch_stock bs USING (batch_id)
          WHERE b.product_id = ranked.product_id AND b.status = 'available'
            AND b.expiry_date >= CURRENT_DATE AND bs.quantity_on_hand > 0
      )
    ON CONFLICT (source_row_key) DO NOTHING
    RETURNING batch_id
), opening_stock AS (
    INSERT INTO public.batch_stock (batch_id, quantity_on_hand)
    SELECT batch_id, 12 FROM new_batches
    RETURNING batch_id, quantity_on_hand
)
INSERT INTO public.stock_movements
    (batch_id, movement_type, quantity_change, reference_type, reference_id, idempotency_key, note)
SELECT batch_id, 'RECEIPT', quantity_on_hand, 'DEMO_OPENING', batch_id,
       'depi-demo-opening-v1:' || batch_id, 'Synthetic opening balance for checkout testing'
FROM opening_stock;

WITH sellable AS (
    SELECT b.product_id, sum(bs.quantity_on_hand) AS units
    FROM public.batches b JOIN public.batch_stock bs USING (batch_id)
    WHERE b.status = 'available' AND b.expiry_date >= CURRENT_DATE AND bs.quantity_on_hand > 0
    GROUP BY b.product_id
)
SELECT count(*) AS catalog_products, count(s.units) AS in_stock_products,
       coalesce(sum(s.units), 0) AS sellable_units
FROM public.products p LEFT JOIN sellable s USING (product_id)
WHERE p.active AND p.selling_price IS NOT NULL;

COMMIT;
