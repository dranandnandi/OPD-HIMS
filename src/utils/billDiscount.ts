import { computeGstLine } from './gst';

export type DiscountType = 'percent' | 'amount';

/** Medicine retail prices include GST. Other OPD rates exclude tax. */
export function calculateBillLine(item: {
  itemType?: string; quantity: number; unitPrice: number; discount?: number; discountType?: DiscountType; tax?: number;
}) {
  const value = Number(item.discount);
  const discount = Number.isFinite(value) ? Math.max(0, value) : 0;
  return computeGstLine({
    quantity: item.quantity, unitPrice: item.unitPrice,
    discountPercent: item.discountType === 'amount' ? 0 : discount,
    discountAmount: item.discountType === 'amount' ? discount : 0,
    gstRate: item.tax || 0, priceIncludesGst: item.itemType === 'medicine',
  });
}

/** Pharmacy invoices store billed units and rupee discounts separately from stock.
 * The OPD editor must display their saved amounts, without repricing a stock quantity.
 */
export function savedPharmacyBillPricing(bill: {
  totalAmount: number; overallDiscountAmount?: number; roundOff?: number;
}, items: Array<{
  totalPrice: number; overallDiscountAmount?: number;
}>) {
  const discountAmount = Number(bill.overallDiscountAmount || 0);
  return {
    subtotal: Math.round((Number(bill.totalAmount) - Number(bill.roundOff || 0) + discountAmount) * 100) / 100,
    discountAmount,
    total: Number(bill.totalAmount),
    lines: items.map(item => ({
      total: Number(item.totalPrice),
      overallDiscountAmount: Number(item.overallDiscountAmount || 0),
    })),
  };
}
