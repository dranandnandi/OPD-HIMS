-- Customer medicine returns against a pharmacy invoice.
--
-- Until now a patient-side "return" was only an amount refund on the bill:
-- no item quantities, no stock back on the shelf, no credit note. The report
-- functions already net sales by bill_items.refunded_quantity / refunded_amount,
-- but nothing ever wrote those columns.
--
-- One atomic, idempotent RPC now records the credit note, puts saleable stock
-- back into the batch it was sold from, marks the invoice lines returned,
-- settles the invoice through a noncash adjustment and, where the customer has
-- paid more than the reduced invoice, raises the refund through the existing
-- approval queue. The original invoice is never edited.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.pharmacy_sale_return_counters (
  clinic_id uuid NOT NULL REFERENCES public.clinic_settings(id) ON DELETE CASCADE,
  fy_label text NOT NULL,
  last_number integer NOT NULL DEFAULT 0,
  PRIMARY KEY (clinic_id, fy_label)
);
ALTER TABLE public.pharmacy_sale_return_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pharmacy_sale_return_counters FROM PUBLIC, anon, authenticated;

CREATE TABLE public.pharmacy_sale_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinic_settings(id) ON DELETE RESTRICT,
  bill_id uuid NOT NULL REFERENCES public.bills(id) ON DELETE RESTRICT,
  patient_id uuid REFERENCES public.patients(id),
  return_number text NOT NULL,
  return_date date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::date,
  reason text NOT NULL,
  taxable_amount numeric(14,2) NOT NULL DEFAULT 0,
  cgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  sgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  igst_amount numeric(14,2) NOT NULL DEFAULT 0,
  round_off numeric(8,2) NOT NULL DEFAULT 0,
  total_amount numeric(14,2) NOT NULL DEFAULT 0,
  -- total_amount = credit_applied (set against the unpaid balance) + refund_due.
  credit_applied numeric(14,2) NOT NULL DEFAULT 0,
  refund_due numeric(14,2) NOT NULL DEFAULT 0,
  refund_method text,
  refund_request_id uuid REFERENCES public.refund_requests(id) ON DELETE SET NULL,
  created_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, return_number)
);
CREATE INDEX pharmacy_sale_returns_clinic_date ON public.pharmacy_sale_returns (clinic_id, return_date DESC, created_at DESC);
CREATE INDEX pharmacy_sale_returns_bill ON public.pharmacy_sale_returns (bill_id);

CREATE TABLE public.pharmacy_sale_return_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinic_settings(id) ON DELETE RESTRICT,
  return_id uuid NOT NULL REFERENCES public.pharmacy_sale_returns(id) ON DELETE CASCADE,
  bill_item_id uuid NOT NULL REFERENCES public.bill_items(id) ON DELETE RESTRICT,
  medicine_id uuid NOT NULL REFERENCES public.medicines_master(id) ON DELETE RESTRICT,
  batch_id uuid REFERENCES public.medicine_batches(id) ON DELETE SET NULL,
  batch_number text,
  item_name text NOT NULL,
  -- Stocked units (packs), the unit stock is kept in.
  quantity numeric(26,12) NOT NULL CHECK (quantity > 0),
  -- As invoiced: tablets on a loose sale, packs otherwise.
  billed_quantity numeric(14,3) NOT NULL CHECK (billed_quantity > 0),
  billed_unit text,
  restocked boolean NOT NULL,
  hsn_code text,
  gst_rate numeric(5,2) NOT NULL DEFAULT 0,
  taxable_amount numeric(14,2) NOT NULL DEFAULT 0,
  cgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  sgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  igst_amount numeric(14,2) NOT NULL DEFAULT 0,
  line_total numeric(14,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (return_id, bill_item_id)
);
CREATE INDEX pharmacy_sale_return_items_source ON public.pharmacy_sale_return_items (bill_item_id);

ALTER TABLE public.pharmacy_sale_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pharmacy_sale_return_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON public.pharmacy_sale_returns FOR SELECT TO authenticated
  USING (clinic_id IN (SELECT public.user_clinic_ids()));
CREATE POLICY tenant_select ON public.pharmacy_sale_return_items FOR SELECT TO authenticated
  USING (clinic_id IN (SELECT public.user_clinic_ids()));
-- Every write goes through the function below.
REVOKE ALL ON public.pharmacy_sale_returns, public.pharmacy_sale_return_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.pharmacy_sale_returns, public.pharmacy_sale_return_items TO authenticated;

CREATE FUNCTION public.save_pharmacy_sale_return(p_clinic_id uuid, p_request_id uuid, p_payload jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_previous public.pharmacy_operation_requests%ROWTYPE;
  v_bill public.bills%ROWTYPE;
  v_item public.bill_items%ROWTYPE;
  v_line jsonb; v_disp record;
  v_id uuid; v_number text; v_refund_id uuid;
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_reason text := btrim(COALESCE(p_payload->>'reason', ''));
  v_method text;
  v_billed numeric; v_ret numeric; v_prior_billed numeric; v_cum numeric;
  v_prior_total numeric; v_prior_cgst numeric; v_prior_sgst numeric; v_prior_igst numeric;
  v_qty numeric; v_left numeric; v_take numeric; v_restock boolean; v_final boolean;
  v_total numeric; v_cgst numeric; v_sgst numeric; v_igst numeric;
  v_stock numeric; v_batch_id uuid; v_expiry date; v_bill_method text;
  v_sum numeric; v_round numeric := 0; v_refund numeric; v_net_paid numeric;
BEGIN
  IF auth.uid() IS NULL OR p_clinic_id IS NULL OR p_clinic_id NOT IN (SELECT public.user_clinic_ids()) THEN
    RAISE EXCEPTION 'Not authorised for this clinic';
  END IF;
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'Request ID is required'; END IF;
  -- A lost response must never restock or credit twice.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_clinic_id::text || p_request_id::text, 0));
  SELECT * INTO v_previous FROM public.pharmacy_operation_requests
    WHERE clinic_id = p_clinic_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_previous.payload <> p_payload THEN RAISE EXCEPTION 'Request already used with different details'; END IF;
    RETURN v_previous.result_id;
  END IF;

  IF length(v_reason) < 3 THEN RAISE EXCEPTION 'Return reason is required'; END IF;
  IF jsonb_typeof(p_payload->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'items') = 0 THEN
    RAISE EXCEPTION 'Select at least one medicine to return';
  END IF;
  IF (SELECT count(*) <> count(DISTINCT x->>'billItemId') FROM jsonb_array_elements(p_payload->'items') x) THEN
    RAISE EXCEPTION 'An invoice line may appear only once';
  END IF;

  SELECT * INTO v_bill FROM public.bills
    WHERE id = (p_payload->>'billId')::uuid AND clinic_id = p_clinic_id FOR UPDATE;
  IF NOT FOUND OR v_bill.bill_type IS DISTINCT FROM 'pharmacy' THEN
    RAISE EXCEPTION 'Select a pharmacy invoice from this clinic';
  END IF;
  IF v_bill.status::text = 'cancelled' THEN RAISE EXCEPTION 'A cancelled invoice cannot take a return'; END IF;
  -- The amount owed back is worked out from the invoice's settled position,
  -- which an undecided refund would change underneath this return.
  IF EXISTS (SELECT 1 FROM public.refund_requests WHERE bill_id = v_bill.id
      AND status IN ('draft', 'pending_approval', 'approved')) THEN
    RAISE EXCEPTION 'Settle the open refund request on this invoice before recording another return';
  END IF;

  -- payment_records only accepts these methods; older bills may carry others.
  v_bill_method := CASE WHEN v_bill.payment_method IN ('cash', 'card', 'upi', 'cheque', 'net_banking', 'wallet')
    THEN v_bill.payment_method ELSE 'cash' END;

  INSERT INTO public.pharmacy_sale_return_counters (clinic_id, fy_label, last_number)
  VALUES (p_clinic_id, public.indian_fy_label(v_today), 1)
  ON CONFLICT (clinic_id, fy_label) DO UPDATE
    SET last_number = public.pharmacy_sale_return_counters.last_number + 1
  RETURNING format('SR/%s/%s', fy_label, lpad(last_number::text, 5, '0')) INTO v_number;

  INSERT INTO public.pharmacy_sale_returns (clinic_id, bill_id, patient_id, return_number, return_date, reason, created_by)
  VALUES (p_clinic_id, v_bill.id, v_bill.patient_id, v_number, v_today, v_reason, auth.uid())
  RETURNING id INTO v_id;

  -- Stable lock order across concurrent returns on the same invoice.
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_payload->'items') ORDER BY value->>'billItemId' LOOP
    SELECT * INTO v_item FROM public.bill_items
      WHERE id = (v_line->>'billItemId')::uuid AND bill_id = v_bill.id FOR UPDATE;
    IF NOT FOUND OR v_item.medicine_id IS NULL THEN
      RAISE EXCEPTION 'Return line is not a medicine on the selected invoice';
    END IF;
    v_billed := COALESCE(NULLIF(v_item.billed_quantity, 0), v_item.quantity);
    v_ret := round((v_line->>'billedQuantity')::numeric, 3);
    IF v_ret IS NULL OR v_ret <= 0 OR v_ret::text IN ('NaN', 'Infinity') OR v_billed IS NULL OR v_billed <= 0 THEN
      RAISE EXCEPTION 'Enter a return quantity greater than zero';
    END IF;
    v_restock := (v_line->>'restock')::boolean;
    IF v_restock IS NULL THEN RAISE EXCEPTION 'Say whether each returned medicine goes back into stock'; END IF;

    SELECT COALESCE(sum(billed_quantity), 0), COALESCE(sum(line_total), 0),
           COALESCE(sum(cgst_amount), 0), COALESCE(sum(sgst_amount), 0), COALESCE(sum(igst_amount), 0)
      INTO v_prior_billed, v_prior_total, v_prior_cgst, v_prior_sgst, v_prior_igst
      FROM public.pharmacy_sale_return_items WHERE bill_item_id = v_item.id;
    v_cum := v_prior_billed + v_ret;
    v_left := v_item.quantity - COALESCE(v_item.refunded_quantity, 0);
    IF v_cum > v_billed OR v_left <= 0 THEN
      RAISE EXCEPTION 'Return of % exceeds what is left on the invoice for % (sold %, already returned %)',
        trim_scale(v_ret), v_item.item_name, trim_scale(v_billed), trim_scale(v_prior_billed);
    END IF;
    v_final := v_cum = v_billed;
    -- The last return takes the exact remainder, so thirds of a strip still sum to the strip.
    v_qty := CASE WHEN v_final THEN v_left ELSE LEAST(v_left, round(v_item.quantity * v_ret / v_billed, 12)) END;
    IF v_qty <= 0 THEN RAISE EXCEPTION 'Nothing is left to return for %', v_item.item_name; END IF;

    -- Cumulative rounding against the ORIGINAL invoice amounts: partial returns
    -- reconcile to the paise and never use today's price or tax rate.
    v_total := round(COALESCE(v_item.total_price, 0) * v_cum / v_billed, 2) - v_prior_total;
    v_cgst := round(v_item.cgst_amount * v_cum / v_billed, 2) - v_prior_cgst;
    v_sgst := round(v_item.sgst_amount * v_cum / v_billed, 2) - v_prior_sgst;
    v_igst := round(v_item.igst_amount * v_cum / v_billed, 2) - v_prior_igst;
    v_total := GREATEST(0, LEAST(v_total, COALESCE(v_item.total_price, 0) - COALESCE(v_item.refunded_amount, 0)));
    IF v_cgst + v_sgst + v_igst > v_total THEN v_cgst := 0; v_sgst := 0; v_igst := 0; END IF;

    -- A merged product keeps no invoice lines (merging repoints them), and its
    -- balance guard rejects any restock of the retired alias.
    SELECT current_stock INTO v_stock FROM public.medicines_master
      WHERE id = v_item.medicine_id AND clinic_id = p_clinic_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Medicine % is no longer available in this clinic', v_item.item_name; END IF;

    v_batch_id := NULL;
    IF v_restock THEN
      IF v_item.batch_id IS NOT NULL THEN
        SELECT id, expiry_date INTO v_batch_id, v_expiry FROM public.medicine_batches
          WHERE id = v_item.batch_id AND medicine_id = v_item.medicine_id AND clinic_id = p_clinic_id FOR UPDATE;
      ELSE
        v_expiry := v_item.expiry_date;
      END IF;
      IF v_expiry IS NOT NULL AND v_expiry < v_today THEN
        RAISE EXCEPTION '% batch % has expired and cannot go back into saleable stock. Record it as not restocked.',
          v_item.item_name, COALESCE(v_item.batch_number, '-');
      END IF;
      IF v_batch_id IS NOT NULL THEN
        UPDATE public.medicine_batches SET quantity = quantity + v_qty, updated_at = now() WHERE id = v_batch_id;
      END IF;
      UPDATE public.medicines_master SET current_stock = current_stock + v_qty, updated_at = now()
        WHERE id = v_item.medicine_id RETURNING current_stock INTO v_stock;
      INSERT INTO public.stock_movement_log (clinic_id, medicine_id, movement_type, quantity_change, new_stock_level,
        reference_id, reference_type, moved_by, remarks)
      VALUES (p_clinic_id, v_item.medicine_id, 'return', v_qty, v_stock, v_id, 'sale_return', auth.uid(),
        format('Customer return %s against %s%s: %s', v_number, v_bill.bill_number,
          COALESCE(' [Batch ' || v_item.batch_number || ']', ''), v_reason));
    END IF;

    INSERT INTO public.pharmacy_sale_return_items (clinic_id, return_id, bill_item_id, medicine_id, batch_id, batch_number,
      item_name, quantity, billed_quantity, billed_unit, restocked, hsn_code, gst_rate,
      taxable_amount, cgst_amount, sgst_amount, igst_amount, line_total)
    VALUES (p_clinic_id, v_id, v_item.id, v_item.medicine_id, COALESCE(v_batch_id, v_item.batch_id), v_item.batch_number,
      v_item.item_name, v_qty, v_ret, v_item.billed_unit, v_restock, v_item.hsn_code, v_item.gst_rate,
      v_total - v_cgst - v_sgst - v_igst, v_cgst, v_sgst, v_igst, v_total);

    UPDATE public.bill_items SET refunded_quantity = COALESCE(refunded_quantity, 0) + v_qty,
      refunded_amount = COALESCE(refunded_amount, 0) + v_total, last_refund_reason = v_reason
      WHERE id = v_item.id;

    -- Keep the dispense rows (sales-by-user report) in step with the invoice line.
    v_left := v_qty;
    FOR v_disp IN SELECT id, quantity - COALESCE(refunded_quantity, 0) AS open_qty
        FROM public.pharmacy_dispensed_items
        WHERE bill_id = v_bill.id AND medicine_id = v_item.medicine_id
          AND batch_id IS NOT DISTINCT FROM v_item.batch_id
          AND quantity - COALESCE(refunded_quantity, 0) > 0
        ORDER BY created_at, id FOR UPDATE LOOP
      EXIT WHEN v_left <= 0;
      v_take := LEAST(v_left, v_disp.open_qty);
      UPDATE public.pharmacy_dispensed_items SET refunded_quantity = COALESCE(refunded_quantity, 0) + v_take
        WHERE id = v_disp.id;
      v_left := v_left - v_take;
    END LOOP;
  END LOOP;

  SELECT COALESCE(sum(line_total), 0) INTO v_sum FROM public.pharmacy_sale_return_items WHERE return_id = v_id;
  -- Once the whole invoice has come back, carry its round-off so the credit
  -- notes add up to exactly what was invoiced.
  IF NOT EXISTS (SELECT 1 FROM public.bill_items WHERE bill_id = v_bill.id
      AND COALESCE(total_price, 0) - COALESCE(refunded_amount, 0) > 0) THEN
    SELECT COALESCE(v_bill.total_amount, 0) - COALESCE(sum(total_amount), 0) - v_sum INTO v_round
      FROM public.pharmacy_sale_returns WHERE bill_id = v_bill.id AND id <> v_id;
    IF abs(v_round) > 1 THEN v_round := 0; END IF;
  END IF;
  v_sum := v_sum + v_round;

  -- The credit note settles the invoice as a noncash adjustment: collection
  -- reports ignore it, and the existing trigger recomputes paid / balance / status.
  IF v_sum > 0 THEN
    INSERT INTO public.payment_records (bill_id, amount, payment_method, payment_date, received_by, clinic_id,
      record_type, reason, notes)
    VALUES (v_bill.id, v_sum, v_bill_method, now(), auth.uid(), p_clinic_id,
      'adjustment', v_reason, format('Medicine return %s', v_number));
  END IF;

  -- Whatever the customer has now paid beyond the invoice is owed back in cash.
  SELECT COALESCE(sum(CASE record_type::text WHEN 'refund' THEN -amount ELSE amount END), 0) INTO v_net_paid
    FROM public.payment_records WHERE bill_id = v_bill.id;
  v_refund := GREATEST(0, LEAST(v_sum, round(v_net_paid - COALESCE(v_bill.total_amount, 0), 2)));

  IF v_refund > 0 THEN
    IF v_bill.patient_id IS NULL THEN RAISE EXCEPTION 'This invoice has no customer to refund'; END IF;
    v_method := COALESCE(NULLIF(p_payload->>'refundMethod', ''), v_bill_method);
    IF v_method NOT IN ('cash', 'card', 'upi', 'cheque', 'net_banking', 'wallet') THEN
      RAISE EXCEPTION 'Choose a valid refund method';
    END IF;
    INSERT INTO public.refund_requests (bill_id, patient_id, clinic_id, source_type, total_amount, refund_method,
      reason, status, initiated_by, metadata)
    VALUES (v_bill.id, v_bill.patient_id, p_clinic_id, 'pharmacy_dispense', v_refund, v_method,
      format('Medicine return %s: %s', v_number, v_reason), 'pending_approval', auth.uid(),
      jsonb_build_object('sale_return_id', v_id, 'return_number', v_number))
    RETURNING id INTO v_refund_id;
    -- Paying at the counter still passes the approval guard: the status
    -- trigger rejects these transitions for anyone who is not an approver.
    IF COALESCE((p_payload->>'payRefundNow')::boolean, false) THEN
      UPDATE public.refund_requests SET status = 'approved' WHERE id = v_refund_id;
      INSERT INTO public.payment_records (bill_id, amount, payment_method, payment_date, received_by, clinic_id,
        record_type, refund_request_id, reason, approved_by, notes)
      VALUES (v_bill.id, v_refund, v_method, now(), auth.uid(), p_clinic_id,
        'refund', v_refund_id, v_reason, auth.uid(), format('Refund for medicine return %s', v_number));
      UPDATE public.refund_requests SET status = 'paid', paid_at = now() WHERE id = v_refund_id;
    END IF;
  END IF;

  UPDATE public.pharmacy_sale_returns r SET
    taxable_amount = t.taxable, cgst_amount = t.cgst, sgst_amount = t.sgst, igst_amount = t.igst,
    round_off = v_round, total_amount = v_sum, refund_due = v_refund, credit_applied = v_sum - v_refund,
    refund_method = CASE WHEN v_refund > 0 THEN v_method END, refund_request_id = v_refund_id
    FROM (SELECT COALESCE(sum(taxable_amount), 0) taxable, COALESCE(sum(cgst_amount), 0) cgst,
      COALESCE(sum(sgst_amount), 0) sgst, COALESCE(sum(igst_amount), 0) igst
      FROM public.pharmacy_sale_return_items WHERE return_id = v_id) t
    WHERE r.id = v_id;

  INSERT INTO public.pharmacy_operation_requests VALUES (p_clinic_id, p_request_id, p_payload, v_id, now());
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.save_pharmacy_sale_return(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_pharmacy_sale_return(uuid, uuid, jsonb) TO authenticated;

-- GST: a credit note belongs to the period it is issued in, not the period of
-- the invoice. Netting by invoice date would change a month already filed.
CREATE OR REPLACE FUNCTION public.gst_outward_summary(
  p_clinic_id uuid, p_from date, p_to date
) RETURNS TABLE (
  kind text, gst_rate numeric, invoice_count bigint,
  taxable_amount numeric, cgst_amount numeric, sgst_amount numeric, igst_amount numeric, total_amount numeric
) LANGUAGE sql SECURITY DEFINER SET search_path = public STABLE AS $$
  SELECT 'sale'::text, bi.gst_rate, COUNT(DISTINCT b.id),
         ROUND(SUM(bi.taxable_amount), 2), ROUND(SUM(bi.cgst_amount), 2), ROUND(SUM(bi.sgst_amount), 2),
         ROUND(SUM(bi.igst_amount), 2),
         ROUND(SUM(bi.taxable_amount + bi.cgst_amount + bi.sgst_amount + bi.igst_amount), 2)
    FROM public.bill_items bi
    JOIN public.bills b ON b.id = bi.bill_id
   WHERE b.clinic_id = p_clinic_id
     AND p_clinic_id IN (SELECT public.user_clinic_ids())
     AND b.bill_type = 'pharmacy'
     AND b.status <> 'cancelled'
     AND (b.bill_date AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to
   GROUP BY bi.gst_rate
  UNION ALL
  SELECT 'credit_note'::text, ri.gst_rate, COUNT(DISTINCT r.id),
         -ROUND(SUM(ri.taxable_amount), 2), -ROUND(SUM(ri.cgst_amount), 2), -ROUND(SUM(ri.sgst_amount), 2),
         -ROUND(SUM(ri.igst_amount), 2), -ROUND(SUM(ri.line_total), 2)
    FROM public.pharmacy_sale_return_items ri
    JOIN public.pharmacy_sale_returns r ON r.id = ri.return_id
   WHERE r.clinic_id = p_clinic_id
     AND p_clinic_id IN (SELECT public.user_clinic_ids())
     AND r.return_date BETWEEN p_from AND p_to
   GROUP BY ri.gst_rate
  ORDER BY 1 DESC, 2;
$$;
GRANT EXECUTE ON FUNCTION public.gst_outward_summary(uuid, date, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.gst_hsn_summary(
  p_clinic_id uuid, p_from date, p_to date
) RETURNS TABLE (
  hsn_code text, gst_rate numeric, quantity numeric,
  taxable_amount numeric, cgst_amount numeric, sgst_amount numeric, igst_amount numeric, total_amount numeric
) LANGUAGE sql SECURITY DEFINER SET search_path = public STABLE AS $$
  -- Invoices of the period less credit notes of the period, in stocked units.
  WITH lines AS (
    SELECT COALESCE(NULLIF(bi.hsn_code, ''), 'UNMAPPED') AS hsn, bi.gst_rate AS rate, bi.quantity AS qty,
           bi.taxable_amount AS taxable, bi.cgst_amount AS cgst, bi.sgst_amount AS sgst, bi.igst_amount AS igst,
           bi.taxable_amount + bi.cgst_amount + bi.sgst_amount + bi.igst_amount AS total
      FROM public.bill_items bi
      JOIN public.bills b ON b.id = bi.bill_id
     WHERE b.clinic_id = p_clinic_id
       AND b.bill_type = 'pharmacy'
       AND b.status <> 'cancelled'
       AND (b.bill_date AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to
    UNION ALL
    SELECT COALESCE(NULLIF(ri.hsn_code, ''), 'UNMAPPED'), ri.gst_rate, -ri.quantity,
           -ri.taxable_amount, -ri.cgst_amount, -ri.sgst_amount, -ri.igst_amount, -ri.line_total
      FROM public.pharmacy_sale_return_items ri
      JOIN public.pharmacy_sale_returns r ON r.id = ri.return_id
     WHERE r.clinic_id = p_clinic_id
       AND r.return_date BETWEEN p_from AND p_to
  )
  SELECT hsn, rate, ROUND(SUM(qty), 3), ROUND(SUM(taxable), 2), ROUND(SUM(cgst), 2),
         ROUND(SUM(sgst), 2), ROUND(SUM(igst), 2), ROUND(SUM(total), 2)
    FROM lines
   WHERE p_clinic_id IN (SELECT public.user_clinic_ids())
   GROUP BY 1, 2
   ORDER BY 1, 2;
$$;
GRANT EXECUTE ON FUNCTION public.gst_hsn_summary(uuid, date, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
