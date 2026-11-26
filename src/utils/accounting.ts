import { round2 } from './gst';
import { calculateBillLine } from './billDiscount';

export const accountingNumber = (value: unknown): number => Number.isFinite(Number(value)) ? Number(value) : 0;
export const relationOne = (value: any): any => Array.isArray(value) ? value[0] : value;
export const clinicDate = (date: Date | string = new Date()): string => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(date));

export function accountingRange(from: string, to: string) {
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!valid(from) || !valid(to) || from > to) throw new Error('Enter a valid date range; the end date must be on or after the start date.');
  return { fromISO: new Date(`${from}T00:00:00+05:30`).toISOString(),
    toISO: new Date(Date.parse(`${to}T00:00:00+05:30`) + 86400000).toISOString() };
}

/** Allocate even an overpayment in paise; weights never cap actual money moved. */
export function allocateAccountingMoney(amount: number, weights: number[]): number[] {
  const cents = Math.round(Math.abs(amount) * 100), sign = amount < 0 ? -1 : 1;
  const positive = weights.map(n => Math.max(0, accountingNumber(n)));
  const total = positive.reduce((sum, n) => sum + n, 0);
  if (!total) return positive.map(() => 0);
  const exact = positive.map(n => cents * n / total), allocated = exact.map(Math.floor);
  let remainder = cents - allocated.reduce((sum, n) => sum + n, 0);
  for (const { i } of exact.map((n, i) => ({ i, fraction: n - allocated[i] }))
    .sort((a, b) => b.fraction - a.fraction || a.i - b.i)) {
    if (remainder-- <= 0) break;
    allocated[i]++;
  }
  return allocated.map(n => sign * n / 100);
}

/** Stored line totals are authoritative. Tax is separated, never added again. */
export function accountingLineAmounts(item: any, pharmacyBill = false) {
  const n = accountingNumber;
  const pharmacy = pharmacyBill || item.item_type === 'medicine';
  const billed = round2(n(item.total_price));
  const rate = Math.max(0, n(pharmacy ? item.gst_rate || item.tax : item.tax ?? item.gst_rate));
  const savedTaxable = n(item.taxable_amount), savedTax = n(item.cgst_amount) + n(item.sgst_amount) + n(item.igst_amount);
  const savedBreakdown = pharmacy && Math.abs(savedTaxable + savedTax - billed) < 0.011 && (savedTaxable > 0 || billed === 0);
  const taxable = savedBreakdown ? savedTaxable : round2(billed / (1 + rate / 100));
  const tax = round2(billed - taxable);
  let gross: number;
  let discount: number;
  if (pharmacy) {
    // Pharmacy discount is already stored in rupees, including overall shares.
    discount = round2(n(item.discount));
    gross = round2(billed + discount);
  } else {
    gross = round2(n(item.quantity) * n(item.unit_price));
    const input = calculateBillLine({ quantity: n(item.quantity), unitPrice: n(item.unit_price),
      discount: n(item.discount), discountType: item.discount_type ?? 'percent', tax: rate });
    // Overall discounts are inclusive; ordinary service discounts are before tax.
    discount = round2(input.discount * (1 + rate / 100) + n(item.overall_discount_amount));
    gross = round2(billed + discount);
  }
  const grossExTax = pharmacy ? round2(gross / (1 + rate / 100)) : round2(n(item.quantity) * n(item.unit_price));
  return { billed, taxable: round2(taxable), tax, rate, grossInclusive: gross,
    discountInclusive: discount, grossExTax, discountExTax: round2(grossExTax - taxable),
    taxSource: savedBreakdown ? 'Stored' : rate === 0 ? 'Recorded zero rate' : 'Derived from recorded rate' };
}

/** Read all rows, with stable ordering supplied by the caller. */
export async function allAccountingRows(makeQuery: () => any, pageSize = 500): Promise<any[]> {
  const rows: any[] = [];
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await makeQuery().range(start, start + pageSize - 1);
    if (error) throw new Error(`Accounting report could not load: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < pageSize) return rows;
  }
}
