-- NULL preserves legacy OPD percentages and pharmacy amount/percentage metadata.
ALTER TABLE public.bill_items
  ADD COLUMN IF NOT EXISTS discount_type text
    CHECK (discount_type IN ('percent', 'amount'));

COMMENT ON COLUMN public.bill_items.discount_type IS
  'Customer discount input mode. OPD discount stores the selected percent or flat line amount; pharmacy discount always stores the applied rupee amount.';
