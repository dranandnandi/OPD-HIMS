import type { Bill, BillItem, ClinicSetting, PharmacySaleReturn } from '../types';

const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const qty3 = (value: number) => Math.round((value + Number.EPSILON) * 1000) / 1000;

/** Quantity on the invoice line, in the unit it was billed in. */
export const billedQuantityOf = (item: BillItem): number => Number(item.billedQuantity ?? item.quantity) || 0;

/** Already returned, in billed units. Returns are the only writer of refundedQuantity. */
export function returnedBilledQuantity(item: BillItem): number {
  const stock = Number(item.quantity) || 0;
  if (!(stock > 0)) return 0;
  return qty3(Math.min(1, (Number(item.refundedQuantity) || 0) / stock) * billedQuantityOf(item));
}

export const returnableBilledQuantity = (item: BillItem): number =>
  Math.max(0, qty3(billedQuantityOf(item) - returnedBilledQuantity(item)));

/** Only medicine lines of a live pharmacy invoice can come back. */
export const returnableItems = (bill: Bill): BillItem[] =>
  bill.billType === 'pharmacy' && bill.paymentStatus !== 'cancelled'
    ? bill.billItems.filter(item => item.medicineId && returnableBilledQuantity(item) > 0) : [];

/** Credit for one line. Cumulative, so part returns add up to the invoiced paise. */
export function saleReturnLineValue(item: BillItem, billedQuantity: number): number {
  const billed = billedQuantityOf(item), prior = Number(item.refundedAmount) || 0;
  const total = Number(item.totalPrice) || 0;
  if (!(billed > 0) || !(billedQuantity > 0)) return 0;
  const cumulative = Math.min(billed, returnedBilledQuantity(item) + billedQuantity);
  return Math.max(0, Math.min(money(money(total * cumulative / billed) - prior), money(total - prior)));
}

export interface SaleReturnPreview { lines: number[]; total: number; creditApplied: number; refundDue: number }

/** Preview only; the database revalidates and calculates every amount. */
export function saleReturnPreview(bill: Bill, rows: { billItemId: string; billedQuantity: number }[]): SaleReturnPreview {
  const byId = new Map(bill.billItems.map(item => [item.id, item]));
  const lines = rows.map(row => { const item = byId.get(row.billItemId); return item ? saleReturnLineValue(item, row.billedQuantity) : 0; });
  let total = money(lines.reduce((sum, value) => sum + value, 0));
  // A fully returned invoice also gives back its round-off.
  const returnedAfter = (item: BillItem) => (Number(item.refundedAmount) || 0)
    + lines.reduce((sum, value, i) => sum + (rows[i].billItemId === item.id ? value : 0), 0);
  if (total > 0 && bill.billItems.every(item => money((Number(item.totalPrice) || 0) - returnedAfter(item)) <= 0)) {
    const remainder = money(Number(bill.totalAmount) - bill.billItems.reduce((sum, item) => sum + returnedAfter(item), 0));
    if (Math.abs(remainder) <= 1) total = money(total + remainder);
  }
  // paidAmount is the settled amount, so anything beyond the invoice after this credit is owed back.
  const refundDue = Math.max(0, Math.min(total, money(Number(bill.paidAmount) + total - Number(bill.totalAmount))));
  return { lines, total, refundDue, creditApplied: money(total - refundDue) };
}

const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));
const amount = (value: number) => Number(value || 0).toFixed(2);
const day = (value: string) => { const [y, m, d] = value.slice(0, 10).split('-'); return d && m && y ? `${d}/${m}/${y}` : value; };

/** Printable credit note. Browser-rendered, so Indian-language names print correctly. */
export function saleReturnHtml(note: PharmacySaleReturn, clinic: ClinicSetting): string {
  const composition = clinic.pharmacyGstScheme === 'composition';
  const tax = (i: { cgstAmount: number; sgstAmount: number; igstAmount: number }) => i.cgstAmount + i.sgstAmount + i.igstAmount;
  const rows = note.items.map((item, index) => `<tr><td>${index + 1}</td>
    <td>${escape(item.itemName)}<br><small>HSN ${escape(item.hsnCode || '-')} | Batch ${escape(item.batchNumber || '-')}</small></td>
    <td class="r">${Number(item.billedQuantity)} ${escape(item.billedUnit || 'Pack')}</td>
    ${composition ? '' : `<td class="r">${Number(item.gstRate)}%</td><td class="r">${amount(item.taxableAmount)}</td><td class="r">${amount(tax(item))}</td>`}
    <td class="r">${amount(item.lineTotal)}</td><td>${item.restocked ? 'Restocked' : 'Not restocked'}</td></tr>`).join('');
  const totals: [string, number][] = [
    ...(composition ? [] : [['Taxable value', note.taxableAmount], ['CGST', note.cgstAmount], ['SGST', note.sgstAmount],
      ...(note.igstAmount ? [['IGST', note.igstAmount]] : [])] as [string, number][]),
    ...(note.roundOff ? [['Round off', note.roundOff]] as [string, number][] : []),
    ['Credit note total', note.totalAmount],
    ...(note.creditApplied ? [['Adjusted against invoice balance', note.creditApplied]] as [string, number][] : []),
    ...(note.refundDue ? [[`Refund to customer${note.refundMethod ? ` (${note.refundMethod.replace(/_/g, ' ')})` : ''}`, note.refundDue]] as [string, number][] : []),
  ];
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(note.returnNumber)}</title><style>
    body{font:12px Arial,sans-serif;color:#1e293b;margin:24px}h1{font-size:18px;margin:0}h2{font-size:14px;margin:14px 0 4px}
    table{width:100%;border-collapse:collapse;margin-top:10px}th,td{border:1px solid #cbd5e1;padding:5px;text-align:left;vertical-align:top}
    th{background:#eff6ff}.r{text-align:right}.totals{width:55%;margin-left:auto}.totals td{border:0;padding:3px 5px}
    .strong td{font-weight:bold;border-top:1px solid #1e293b}small{color:#64748b}.sign{margin-top:48px;text-align:right}
    @media print{body{margin:10mm}}</style></head><body>
    <h1>${escape(clinic.clinicName)}</h1>
    <div>${escape(clinic.address)}${clinic.phone ? ` | Phone: ${escape(clinic.phone)}` : ''}</div>
    <div>GSTIN: ${escape(clinic.gstin || 'Not registered')} | Drug licence: ${escape(clinic.drugLicenseNumber || '-')}</div>
    <h2>CREDIT NOTE - SALES RETURN</h2>
    <div><strong>${escape(note.returnNumber)}</strong> | ${escape(day(note.returnDate))} | Against invoice ${escape(note.billNumber || '-')}</div>
    <div>Customer: ${escape(note.patientName || 'Customer')}${note.patientPhone ? ` | ${escape(note.patientPhone)}` : ''}</div>
    <table><thead><tr><th>#</th><th>Medicine</th><th class="r">Returned</th>
      ${composition ? '' : '<th class="r">GST</th><th class="r">Taxable</th><th class="r">Tax</th>'}<th class="r">Credit</th><th>Stock</th></tr></thead>
      <tbody>${rows}</tbody></table>
    <table class="totals">${totals.map(([label, value]) =>
      `<tr${label === 'Credit note total' ? ' class="strong"' : ''}><td>${escape(label)}</td><td class="r">${amount(value)}</td></tr>`).join('')}</table>
    <p>Reason: ${escape(note.reason)}</p>
    <p><small>${composition ? 'Composition scheme - tax is not collected separately.' : 'Amounts include applicable GST as charged on the original invoice.'}</small></p>
    <div class="sign">Authorised signatory</div></body></html>`;
}

export function printSaleReturn(note: PharmacySaleReturn, clinic: ClinicSetting): void {
  const tab = window.open('', '_blank');
  if (!tab) throw new Error('Allow pop-ups for this site to print the credit note.');
  tab.opener = null;
  tab.document.write(saleReturnHtml(note, clinic));
  tab.document.close();
  tab.focus();
  setTimeout(() => tab.print(), 300);
}
