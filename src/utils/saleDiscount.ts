export interface SaleDiscountSelection {
  applySaleDiscount: boolean;
  discountPercent: number;
  discountType?: 'percent' | 'amount';
  discountAmount?: number;
}

/** Customer discounts are an explicit sale choice, never a supplier-price default. */
export const noSaleDiscount = (): SaleDiscountSelection => ({
  applySaleDiscount: false, discountPercent: 0, discountType: 'percent', discountAmount: 0,
});

export function saleDiscountPercent(selection: Partial<SaleDiscountSelection>): number {
  if (selection.applySaleDiscount !== true || selection.discountType === 'amount') return 0;
  const percent = Number(selection.discountPercent);
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
}

export function saleDiscountAmount(selection: Partial<SaleDiscountSelection>): number {
  if (selection.applySaleDiscount !== true || selection.discountType !== 'amount') return 0;
  const amount = Number(selection.discountAmount);
  return Number.isFinite(amount) ? Math.max(0, amount) : 0;
}

export function updateSaleDiscount(
  current: SaleDiscountSelection,
  patch: Partial<SaleDiscountSelection>,
  medicineChanged = false,
): SaleDiscountSelection {
  if (medicineChanged) return noSaleDiscount();
  const selection = { ...current, ...patch };
  if (!selection.applySaleDiscount) return noSaleDiscount();
  if (selection.discountType === 'amount') {
    return { applySaleDiscount: true, discountType: 'amount', discountPercent: 0, discountAmount: saleDiscountAmount(selection) };
  }
  return { applySaleDiscount: true, discountType: 'percent', discountAmount: 0, discountPercent: saleDiscountPercent(selection) };
}
