import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';

async function load(path) {
  const built = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
}
const { accountingRange, accountingLineAmounts, allocateAccountingMoney, allAccountingRows } = await load('src/utils/accounting.ts');
const { buildOpdAccountingReport, opdAccountingSheets } = await load('src/utils/opdAccounting.ts');
const service = (overrides = {}) => ({ item_type: 'consultation', item_name: 'Consultation', quantity: 1, unit_price: 100,
  total_price: 118, tax: 18, discount: 0, ...overrides });
const bill = (overrides = {}) => ({ id: 'bill-1', bill_number: 'OPD-1', bill_type: 'opd', bill_date: '2026-11-01T18:45:00Z',
  status: 'partial', total_amount: 118, paid_amount: 50, balance_amount: 68,
  patients: { name: 'Example patient', patient_number: 'P001' }, visits: { doctor: { name: 'Doctor A' } }, bill_items: [service()], ...overrides });
const report = (overrides = {}) => buildOpdAccountingReport({ from: '2026-11-01', to: '2026-11-17',
  now: new Date('2026-11-17T12:00:00Z'), bills: [], receipts: [], outstanding: [], ...overrides });
const payment = (overrides = {}) => ({ id: 'receipt-1', amount: 50, record_type: 'payment', payment_method: 'upi',
  payment_date: '2026-11-12T11:00:00Z', bills: bill(), ...overrides });

test('IST dates cover the entire selected day and reject reversed or invalid dates', () => {
  assert.deepEqual(accountingRange('2026-11-01', '2026-11-17'), {
    fromISO: '2026-10-31T18:30:00.000Z', toISO: '2026-11-17T18:30:00.000Z',
  });
  for (const dates of [['2026-11-18', '2026-11-17'], ['', '2026-11-17'], ['2026-02-30', '2026-11-17']]) {
    assert.throws(() => accountingRange(...dates), /valid date range/);
  }
});

test('GST is separated from service revenue and fixed, percent and overall discounts reconcile', () => {
  const a = accountingLineAmounts(service({ quantity: 2, unit_price: 500, discount_type: 'amount', discount: 100,
    overall_discount_amount: 118, total_price: 944 }));
  assert.deepEqual([a.grossExTax, a.discountExTax, a.taxable, a.tax, a.billed], [1000, 200, 800, 144, 944]);
  assert.equal(a.grossInclusive - a.discountInclusive, a.billed);
  const b = accountingLineAmounts(service({ discount_type: 'percent', discount: 10, total_price: 106.2 }));
  assert.equal(b.discountExTax, 10); assert.equal(b.taxable, 90); assert.equal(b.tax, 16.2);
  const med = accountingLineAmounts({ item_type: 'medicine', quantity: 0.25, billed_quantity: 5, unit_price: 2.87,
    total_price: 12.35, discount: 2, gst_rate: 5, taxable_amount: 11.76, cgst_amount: 0.3, sgst_amount: 0.29 }, true);
  assert.equal(med.grossInclusive, 14.35); assert.equal(med.discountInclusive, 2); assert.equal(med.billed, 12.35);
});

test('service register excludes pharmacy and cancelled revenue, keeping medicine lines separate on mixed bills', () => {
  const mixed = bill({ total_amount: 218, bill_items: [service(), service({ item_type: 'medicine', item_name: 'Drug', total_price: 100 })] });
  const result = report({ bills: [mixed, bill({ id: 'void', status: 'cancelled', cancellation_reason: 'Duplicate' }),
    bill({ id: 'pharmacy', bill_type: 'pharmacy' })] });
  assert.equal(result.summary.bills, 1); assert.equal(result.summary.cancelled, 1); assert.equal(result.summary.excludedPharmacy, 1);
  assert.equal(result.summary.taxable, 100); assert.equal(result.summary.gst, 18); assert.equal(result.summary.billed, 118);
  assert.equal(result.lines.length, 1); assert.equal(result.invoices[0]['Medicine items incl GST'], 100);
  assert.equal(result.services[0]['Taxable value'], 100); assert.equal(result.daily[0].Date, '2026-11-02');
  assert.equal(result.doctors[0].Doctor, 'Doctor A'); assert.equal(result.tax[0]['GST rate %'], 18);
});

test('older-bill receipts, instalments and refunds follow receipt dates; adjustments are never cash or new revenue', () => {
  const old = bill({ bill_date: '2026-10-01T12:00:00Z' });
  const result = report({ bills: [], receipts: [payment({ bills: old, amount: 30 }), payment({ id: 'second', bills: [old], amount: 20 }),
    payment({ id: 'refund', bills: old, amount: 10, record_type: 'refund' }), payment({ id: 'adjust', bills: old, amount: 15, record_type: 'adjustment' }),
    payment({ id: 'pharm', bills: bill({ bill_type: 'pharmacy' }), amount: 100 })] });
  assert.equal(result.summary.billed, 0); assert.equal(result.summary.collections, 50); assert.equal(result.summary.refunds, 10);
  assert.equal(result.summary.netCash, 40); assert.equal(result.summary.adjustments, 15); assert.equal(result.receipts.length, 4);
  assert.equal(result.receipts[3]['Service cash effect'], 0); assert.equal(result.receipts[2]['Service cash effect'], -10);
});

test('mixed bill allocations conserve exact paise and clearly mark estimates', () => {
  const mixed = bill({ total_amount: 200, bill_items: [service({ tax: 0, total_price: 100 }), service({ item_type: 'medicine', total_price: 100 })] });
  const result = report({ receipts: [payment({ bills: mixed, amount: 50.01 })] });
  assert.equal(result.summary.collections, 25.01);
  assert.equal(result.receipts[0]['Medicine portion'], 25);
  assert.match(result.receipts[0].Allocation, /Proportional/);
  assert.deepEqual(allocateAccountingMoney(200, [1, 1]), [100, 100], 'actual receipts are not capped at weights');
  assert.deepEqual(allocateAccountingMoney(-0.01, [1, 1]), [-0.01, -0]);
  for (let amount = 1; amount < 100; amount++) {
    const split = allocateAccountingMoney(amount / 100, [3, 5, 7]);
    assert.equal(Math.round(split.reduce((a, b) => a + b, 0) * 100), amount);
  }
});

test('outstanding includes older periods, excludes cancellations, and shows aging and refund review', () => {
  const result = report({ outstanding: [bill({ bill_date: '2026-07-01T12:00:00Z', balance_amount: 68, total_refunded_amount: 10 }),
    bill({ id: 'void', status: 'cancelled' }), bill({ id: 'pharmacy', bill_type: 'pharmacy' })] });
  assert.equal(result.summary.outstanding, 68); assert.equal(result.outstanding.length, 1);
  assert.equal(result.outstanding[0].Age, 'Over 90 days'); assert.ok(result.checks.some(row => /Refunded bill/.test(row.Issue)));
});

test('missing lines, orphan receipts and header mismatches are review exceptions instead of fabricated service revenue', () => {
  const result = report({ bills: [bill({ total_amount: 120 }), bill({ id: 'empty', bill_items: [] })],
    receipts: [payment({ bills: null, bill_id: 'orphan', amount: 44 })] });
  assert.equal(result.summary.billed, 118); assert.equal(result.summary.collections, 0);
  assert.equal(result.receipts[0].Unallocated, 44); assert.equal(result.checks.length, 3);
});

test('all report rows are fetched beyond the Supabase row cap and later-page failures are surfaced', async () => {
  const original = Array.from({ length: 1201 }, (_, id) => ({ id }));
  const calls = [];
  const rows = await allAccountingRows(() => ({ range: async (from, to) => {
    calls.push([from, to]); return { data: original.slice(from, to + 1), error: null };
  } }));
  assert.equal(rows.length, 1201); assert.deepEqual(calls, [[0, 499], [500, 999], [1000, 1499]]);
  await assert.rejects(allAccountingRows(() => ({ range: async () => ({ data: null, error: { message: 'Forbidden' } }) })), /Forbidden/);
});

test('Excel schedules keep numeric paise, service lines and receipt detail; pharmacy is never added again', () => {
  const result = report({ bills: [bill()], receipts: [payment()], outstanding: [bill()] });
  const sheets = opdAccountingSheets(result), book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), name);
  const read = XLSX.read(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' });
  assert.ok(read.SheetNames.includes('Receipt ledger')); assert.ok(read.SheetNames.includes('Service lines'));
  const lines = XLSX.utils.sheet_to_json(read.Sheets['Service lines']);
  assert.equal(lines[0]['Taxable value'], 100); assert.equal(lines[0].GST, 18); assert.equal(lines[0]['Billed incl GST'], 118);
  assert.equal(XLSX.utils.sheet_to_json(read.Sheets['Receipt ledger'])[0]['Service portion'], 50);
});

test('desktop, mobile and route share the existing accounting permission gate', async () => {
  const [desktop, mobile, app] = await Promise.all(['src/components/Layout/Navigation.tsx', 'src/components/Layout/MobileNav.tsx', 'src/App.tsx'].map(p => readFile(p, 'utf8')));
  for (const menu of [desktop, mobile]) assert.match(menu, /path: '\/billing\/services'[^\n]*perm: 'analytics'/);
  assert.match(app, /path="\/billing\/services"[\s\S]*?<ModuleRoute perm="analytics">[\s\S]*?<OpdServiceAccounts/);
});
