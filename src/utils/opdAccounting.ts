import { round2 } from './gst';
import { accountingNumber as n, accountingLineAmounts, allocateAccountingMoney, clinicDate, relationOne } from './accounting';

export const OPD_SERVICE_HEADS: Record<string, string> = { consultation: 'Consultations', test: 'Investigations', procedure: 'Procedures', other: 'Other services' };
export type AccountingExportRow = Record<string, string | number>;
export interface OpdAccountingReport {
  from: string; to: string; asAt: string;
  summary: { bills: number; gross: number; discount: number; taxable: number; gst: number; billed: number;
    collections: number; refunds: number; netCash: number; adjustments: number; outstanding: number; cancelled: number; excludedPharmacy: number };
  invoices: AccountingExportRow[]; lines: AccountingExportRow[]; services: AccountingExportRow[];
  doctors: AccountingExportRow[]; daily: AccountingExportRow[]; tax: AccountingExportRow[];
  receipts: AccountingExportRow[]; outstanding: AccountingExportRow[]; checks: AccountingExportRow[];
}

const itemsOf = (bill: any): any[] => bill.bill_items || [];
const isService = (bill: any, item: any) => bill.bill_type !== 'pharmacy' && item.item_type !== 'medicine';
const serviceTotal = (bill: any) => round2(itemsOf(bill).filter(item => isService(bill, item)).reduce((sum, item) => sum + n(item.total_price), 0));
const splitBill = (bill: any, amount: number) => {
  const services = serviceTotal(bill);
  const pharmacy = itemsOf(bill).filter(item => !isService(bill, item)).reduce((sum, item) => sum + n(item.total_price), 0);
  const allocation = allocateAccountingMoney(amount, [services, pharmacy]);
  return { services: allocation[0], pharmacy: allocation[1], unallocated: round2(amount - allocation[0] - allocation[1]), mixed: services > 0 && pharmacy > 0 };
};
const context = (bill: any) => {
  const patient = relationOne(bill.patients), visit = relationOne(bill.visits);
  return { Bill: bill.bill_number || bill.id, Date: clinicDate(bill.bill_date), Patient: patient?.name || 'Unknown patient',
    'Patient number': patient?.patient_number || '', Doctor: relationOne(visit?.doctor)?.name || 'Unattributed', Status: bill.status || '' };
};

export function buildOpdAccountingReport(input: { from: string; to: string; bills: any[]; receipts: any[]; outstanding: any[]; now?: Date }): OpdAccountingReport {
  const asAt = (input.now || new Date()).toISOString();
  const report: OpdAccountingReport = { from: input.from, to: input.to, asAt,
    summary: { bills: 0, gross: 0, discount: 0, taxable: 0, gst: 0, billed: 0, collections: 0, refunds: 0, netCash: 0,
      adjustments: 0, outstanding: 0, cancelled: 0, excludedPharmacy: 0 },
    invoices: [], lines: [], services: [], doctors: [], daily: [], tax: [], receipts: [], outstanding: [], checks: [] };
  const check = (bill: any, issue: string, difference: number | string = '') => report.checks.push({ Bill: bill.bill_number || bill.id || '', Issue: issue, Difference: difference });
  for (const bill of input.bills) {
    if (bill.bill_type === 'pharmacy') { report.summary.excludedPharmacy++; continue; }
    if (bill.status === 'cancelled') {
      report.summary.cancelled++; check(bill, 'Cancelled bill excluded from revenue', bill.cancellation_reason || ''); continue;
    }
    const allItems = itemsOf(bill), services = allItems.filter(item => isService(bill, item));
    if (!allItems.length) { check(bill, 'Bill has no line items', n(bill.total_amount)); continue; }
    const difference = round2(n(bill.total_amount) - allItems.reduce((sum, item) => sum + n(item.total_price), 0) - n(bill.round_off));
    if (Math.abs(difference) > 0.01) check(bill, 'Header total differs from item totals plus round off', difference);
    if (!services.length) continue;
    const ctx = context(bill);
    let gross = 0, discount = 0, taxable = 0, gst = 0, billed = 0;
    for (const item of services) {
      const amounts = accountingLineAmounts(item);
      const line = { ...ctx, Service: item.item_name || 'Unnamed service', Head: OPD_SERVICE_HEADS[item.item_type] || 'Other services',
        Quantity: n(item.quantity), 'Unit rate': n(item.unit_price), 'Gross excl GST': amounts.grossExTax,
        'Discount excl GST': amounts.discountExTax, 'Taxable value': amounts.taxable, 'GST rate %': amounts.rate,
        GST: amounts.tax, 'Billed incl GST': amounts.billed, 'Refunded to date': n(item.refunded_amount),
        'Item discount type': item.discount_type || 'percent', 'Item discount input': n(item.discount),
        'Overall discount incl GST': n(item.overall_discount_amount), 'Tax basis': amounts.taxSource };
      report.lines.push(line);
      gross += amounts.grossExTax; discount += amounts.discountExTax; taxable += amounts.taxable; gst += amounts.tax; billed += amounts.billed;
      if (amounts.discountExTax < -0.01) check(bill, `Stored amount exceeds entered rate for ${line.Service}`, -amounts.discountExTax);
    }
    const balance = splitBill(bill, n(bill.balance_amount)), paid = splitBill(bill, n(bill.paid_amount));
    report.invoices.push({ ...ctx, 'Gross excl GST': round2(gross), 'Discount excl GST': round2(discount), 'Taxable value': round2(taxable),
      GST: round2(gst), 'Services billed incl GST': round2(billed), 'Medicine items incl GST': round2(allItems.filter(item => !isService(bill, item)).reduce((sum, item) => sum + n(item.total_price), 0)),
      'Whole bill total': n(bill.total_amount), 'Whole bill round off': n(bill.round_off), 'Service net settled': paid.services,
      'Service balance now': balance.services, 'Allocation': balance.mixed ? 'Proportional for mixed bill' : 'Direct service bill' });
    report.summary.bills++;
    report.summary.gross += gross; report.summary.discount += discount; report.summary.taxable += taxable;
    report.summary.gst += gst; report.summary.billed += billed;
  }

  // Actual receipt dates, independently of when the underlying invoice was raised.
  for (const receipt of input.receipts) {
    const bill = relationOne(receipt.bills);
    if (bill?.bill_type === 'pharmacy') continue;
    const split = bill ? splitBill(bill, n(receipt.amount)) : { services: 0, pharmacy: 0, unallocated: n(receipt.amount), mixed: false };
    if (bill && split.services === 0 && split.unallocated === 0) continue;
    const kind = receipt.record_type || 'payment';
    if (kind === 'payment') report.summary.collections += split.services;
    else if (kind === 'refund') report.summary.refunds += split.services;
    else if (kind === 'adjustment') report.summary.adjustments += split.services;
    else check(bill || {}, `Unknown receipt type: ${kind}`, n(receipt.amount));
    report.receipts.push({ Receipt: receipt.receipt_number || receipt.id, Date: clinicDate(receipt.payment_date),
      Bill: bill?.bill_number || receipt.bill_id || '', Patient: relationOne(bill?.patients)?.name || 'Unknown patient',
      Type: kind, Method: receipt.payment_method || 'Unrecorded', Collector: relationOne(receipt.collector)?.name || 'Unrecorded',
      Reference: receipt.card_reference || receipt.cheque_number || '',
      'Whole receipt': n(receipt.amount), 'Service portion': split.services, 'Medicine portion': split.pharmacy,
      Unallocated: split.unallocated, 'Service cash effect': kind === 'payment' ? split.services : kind === 'refund' ? -split.services : 0,
      'Noncash adjustment': kind === 'adjustment' ? split.services : 0,
      Allocation: split.mixed ? 'Proportional estimate; no service-level receipt link' : split.unallocated ? 'Needs allocation' : 'Direct service bill',
      'Bill status': bill?.status || 'Missing bill', Notes: receipt.notes || '' });
    if (split.unallocated) check(bill || { id: receipt.bill_id }, 'Receipt cannot be allocated: missing bill items', split.unallocated);
    if (bill?.status === 'cancelled') check(bill, 'Cash movement against a cancelled bill retained in receipt ledger', split.services);
  }
  report.summary.netCash = report.summary.collections - report.summary.refunds;

  const today = clinicDate(asAt);
  for (const bill of input.outstanding) {
    if (bill.status === 'cancelled' || bill.bill_type === 'pharmacy') continue;
    const split = splitBill(bill, n(bill.balance_amount));
    if (split.unallocated) check(bill, 'Outstanding cannot be allocated: missing bill items', split.unallocated);
    if (n(bill.total_refunded_amount) > 0) check(bill, 'Refunded bill still has a balance; reconcile credit/adjustment before collection', n(bill.balance_amount));
    if (split.services <= 0) continue;
    const billDate = clinicDate(bill.bill_date);
    const days = Math.max(0, Math.floor((Date.parse(today) - Date.parse(billDate)) / 86400000));
    report.outstanding.push({ ...context(bill), 'Bill age (days)': days,
      Age: days <= 30 ? '0–30 days' : days <= 60 ? '31–60 days' : days <= 90 ? '61–90 days' : 'Over 90 days',
      'Service balance': split.services, 'Whole bill balance': n(bill.balance_amount),
      Allocation: split.mixed ? 'Proportional for mixed bill' : 'Direct service bill' });
    report.summary.outstanding += split.services;
  }

  const aggregate = (keys: string[], columns: string[]) => {
    const map = new Map<string, AccountingExportRow>();
    for (const line of report.lines) {
      const key = JSON.stringify(keys.map(k => line[k]));
      const row = map.get(key) || Object.fromEntries([...keys.map(k => [k, line[k]]), ...columns.map(k => [k, 0])]);
      for (const column of columns) row[column] = round2(n(row[column]) + n(line[column]));
      map.set(key, row);
    }
    return Array.from(map.values());
  };
  const money = ['Gross excl GST', 'Discount excl GST', 'Taxable value', 'GST', 'Billed incl GST'];
  report.services = aggregate(['Head', 'Service'], ['Quantity', ...money]);
  report.doctors = aggregate(['Doctor'], money);
  report.daily = aggregate(['Date'], money).sort((a, b) => String(a.Date).localeCompare(String(b.Date)));
  report.tax = aggregate(['GST rate %', 'Tax basis'], ['Taxable value', 'GST', 'Billed incl GST']);
  report.summary.netCash = report.summary.collections - report.summary.refunds;
  for (const key of Object.keys(report.summary) as Array<keyof typeof report.summary>) report.summary[key] = round2(report.summary[key]);
  return report;
}

export function opdAccountingSheets(report: OpdAccountingReport): Record<string, AccountingExportRow[]> {
  return {
    Summary: [
      { Figure: 'Bill period (Asia/Kolkata)', Value: `${report.from} to ${report.to}` },
      { Figure: 'Snapshot UTC', Value: report.asAt },
      ...Object.entries(report.summary).map(([Figure, Value]) => ({ Figure, Value })),
      { Figure: 'Scope', Value: 'OPD services only. Dedicated pharmacy invoices and medicine lines excluded.' },
      { Figure: 'Timing', Value: 'Billing by bill date; cash by receipt date; outstanding as at snapshot across all dates.' },
      { Figure: 'Mixed bills', Value: 'Service receipt and balance portions are proportional estimates. Whole receipts remain visible for reconciliation.' },
      { Figure: 'Tax', Value: 'Recorded GST rates only; classifications are not inferred. Taxable value excludes GST. Billed values include GST.' },
      { Figure: 'Refunds', Value: 'Refund cash is reported by receipt date. Refunded-to-date line values are cumulative, not period credit notes; they are not deducted a second time from billing.' },
      { Figure: 'Adjustments', Value: 'Noncash adjustments affect settlement but are excluded from cash collections.' },
    ],
    'Bill register': report.invoices, 'Service lines': report.lines, 'By service': report.services,
    'By doctor': report.doctors, 'Daily billing': report.daily, 'GST summary': report.tax,
    'Receipt ledger': report.receipts, 'Outstanding aging': report.outstanding, 'Review checks': report.checks,
  };
}
