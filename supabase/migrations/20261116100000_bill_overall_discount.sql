-- Store the customer-facing discount once on the header and its allocations on lines.
-- Existing item discounts and historical totals are unchanged.
ALTER TABLE public.bills
  ADD COLUMN IF NOT EXISTS overall_discount_type text NOT NULL DEFAULT 'amount'
    CONSTRAINT bills_overall_discount_type_check CHECK (overall_discount_type IN ('percent', 'amount')),
  ADD COLUMN IF NOT EXISTS overall_discount_value numeric NOT NULL DEFAULT 0
    CONSTRAINT bills_overall_discount_value_check CHECK (overall_discount_value >= 0 AND overall_discount_value < 'Infinity'::numeric
      AND (overall_discount_type <> 'percent' OR overall_discount_value <= 100)),
  ADD COLUMN IF NOT EXISTS overall_discount_amount numeric NOT NULL DEFAULT 0
    CONSTRAINT bills_overall_discount_amount_check CHECK (overall_discount_amount >= 0 AND overall_discount_amount < 'Infinity'::numeric);

ALTER TABLE public.bill_items
  ADD COLUMN IF NOT EXISTS overall_discount_amount numeric NOT NULL DEFAULT 0
    CONSTRAINT bill_items_overall_discount_amount_check CHECK (overall_discount_amount >= 0 AND overall_discount_amount < 'Infinity'::numeric);

COMMENT ON COLUMN public.bill_items.overall_discount_amount IS
  'Tax-inclusive share of the overall bill discount, already included in total_price. OPD discount remains the item input; pharmacy discount includes this share.';
COMMENT ON COLUMN public.bills.overall_discount_value IS
  'User-selected overall amount or percentage, applied after item discounts. overall_discount_amount stores the actual capped rupee reduction.';
