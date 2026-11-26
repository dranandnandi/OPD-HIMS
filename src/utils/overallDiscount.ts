import { round2, type GstLineResult } from './gst';

export interface OverallDiscountSelection {
  overallDiscountType?: 'percent' | 'amount';
  overallDiscountValue?: number;
  overallDiscountAmount?: number;
}

/** Allocate in paise, giving leftover paise to the largest fractional shares. */
export function allocateOverallDiscount(amounts: number[], value = 0, type: 'percent' | 'amount' = 'amount') {
  const weights = amounts.map(n => Number.isFinite(n) ? Math.max(0, Math.round(round2(n) * 100)) : 0);
  const total = weights.reduce((sum, n) => sum + n, 0);
  const input = Number.isFinite(value) ? Math.max(0, value) : 0;
  const requested = type === 'percent' ? total * Math.min(100, input) / 100 : input * 100;
  const cents = Math.min(total, Math.round(requested));
  if (!total || !cents) return weights.map(() => 0);
  const shares = weights.map(weight => cents * weight / total);
  const allocated = shares.map(Math.floor);
  let remainder = cents - allocated.reduce((sum, n) => sum + n, 0);
  const order = shares.map((n, i) => ({ i, fraction: n - allocated[i] }))
    .sort((a, b) => b.fraction - a.fraction || a.i - b.i);
  for (const { i } of order) {
    if (remainder <= 0) break;
    if (allocated[i] < weights[i]) { allocated[i]++; remainder--; }
  }
  return allocated.map(n => n / 100);
}

/** Discounts reduce the payable amount after item discounts, including its tax. */
export function applyOverallDiscount<T extends GstLineResult & { gstRate?: number }>(lines: T[], selection: OverallDiscountSelection = {}) {
  const shares = allocateOverallDiscount(lines.map(line => line.total),
    Number(selection.overallDiscountValue || 0), selection.overallDiscountType ?? 'amount');
  const adjusted = lines.map((line, i) => {
    const share = shares[i];
    if (!share) return { ...line, overallDiscountAmount: 0 };
    const total = round2(line.total - share);
    const taxable = line.gstRate != null
      ? round2(total / (1 + Math.max(0, line.gstRate) / 100))
      : round2(total * line.taxable / line.total);
    const tax = round2(total - taxable);
    const igst = line.igst > 0 ? tax : 0;
    const cgst = line.igst > 0 ? 0 : round2(tax / 2);
    const sgst = line.igst > 0 ? 0 : round2(tax - cgst);
    return { ...line, discount: round2(line.discount + share), total, taxable, cgst, sgst, igst,
      overallDiscountAmount: share };
  });
  return {
    lines: adjusted,
    subtotal: round2(lines.reduce((sum, line) => sum + line.total, 0)),
    discountAmount: round2(shares.reduce((sum, share) => sum + share, 0)),
    total: round2(adjusted.reduce((sum, line) => sum + line.total, 0)),
  };
}
