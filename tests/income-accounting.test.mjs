import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const state = { tables: {}, calls: [], errorTable: null, clinicId: 'clinic-a' };
globalThis.accountingDb = {
  from(table) {
    const filters = [], orders = [];
    const call = { table, columns: '', from: null, to: null }; state.calls.push(call);
    let head = false;
    const query = {
      select(columns, options) { call.columns = columns; head = options?.head || false; return this; },
      eq(key, value) { filters.push(row => row[key] === value); return this; },
      neq(key, value) { filters.push(row => row[key] !== value); return this; },
      is(key, value) { filters.push(row => row[key] === value); return this; },
      not(key, operator, value) { assert.equal(operator, 'is'); filters.push(row => row[key] !== value); return this; },
      gte(key, value) { filters.push(row => row[key] >= value); return this; },
      lt(key, value) { filters.push(row => row[key] < value); return this; },
      gt(key, value) { filters.push(row => Number(row[key]) > value); return this; },
      in(key, values) { filters.push(row => values.includes(row[key])); return this; },
      order(key) { orders.push(key); return this; },
      range(from, to) { call.from = from; call.to = to; return this; },
      then(resolve, reject) {
        let rows = (state.tables[table] || []).filter(row => filters.every(filter => filter(row)));
        if (orders.length) rows = rows.slice().sort((a, b) => String(a[orders[0]]).localeCompare(String(b[orders[0]])));
        const count = rows.length;
        if (call.from != null) rows = rows.slice(call.from, call.to + 1);
        return Promise.resolve({ data: head ? null : rows, count, error: state.errorTable === table ? { message: 'Permission denied' } : null }).then(resolve, reject);
      },
    };
    return query;
  },
};
globalThis.accountingProfile = () => ({ id: 'staff', clinicId: state.clinicId });
async function load(path) {
  const built = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'esm', plugins: [{
    name: 'accounting-source', setup(builder) {
      builder.onResolve({ filter: /lib\/supabase$|\.\/profileService$/ }, args => ({ path: args.path, namespace: 'accounting-mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'accounting-mock' }, args => ({ contents: args.path.includes('profileService')
        ? 'export const getCurrentProfile = async () => globalThis.accountingProfile();'
        : 'export const supabase = globalThis.accountingDb;', loader: 'js' }));
    },
  }] });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
}
const { incomeService } = await load('src/services/incomeService.ts');
const { opdAccountingService } = await load('src/services/opdAccountingService.ts');
const { paymentService } = await load('src/services/paymentService.ts');
const when = '2026-11-10T12:00:00Z';
const row = overrides => ({ id: 'b1', clinic_id: 'clinic-a', bill_type: 'opd', bill_date: when, status: 'partial', total_amount: 118,
  balance_amount: 68, total_refunded_amount: 10, visits: { doctor_id: 'd1' },
  bill_items: [{ item_type: 'consultation', item_name: 'Consultation', unit_price: 100, quantity: 1, total_price: 118, tax: 18 }], ...overrides });
function reset(tables) { state.tables = tables; state.calls = []; state.errorTable = null; state.clinicId = 'clinic-a'; }

test('combined income excludes cancellations, reconciles taxed discounts and separates adjustments from cash', async () => {
  reset({ bills: [row(), row({ id: 'void', status: 'cancelled' }), row({ id: 'other', clinic_id: 'clinic-b' }),
    row({ id: 'ph', bill_type: 'pharmacy', total_amount: 84, balance_amount: 84, total_refunded_amount: 0, bill_items: [
      { item_type: 'medicine', quantity: 1, unit_price: 105, total_price: 84, discount: 21, gst_rate: 5 } ] })],
    payment_records: [
      { id: 'p1', clinic_id: 'clinic-a', payment_date: when, amount: 50, record_type: 'payment', payment_method: 'cash' },
      { id: 'p2', clinic_id: 'clinic-a', payment_date: when, amount: 10, record_type: 'refund', payment_method: 'cash' },
      { id: 'p3', clinic_id: 'clinic-a', payment_date: when, amount: 25, record_type: 'adjustment', payment_method: 'cash' },
    ], profiles: [{ id: 'd1', clinic_id: 'clinic-a', name: 'Doctor A' }] });
  const result = await incomeService.getIncomeBreakup(new Date('2026-11-01T00:00:00+05:30'), new Date('2026-11-17T00:00:00+05:30'));
  assert.equal(result.billed.opdNet, 202); assert.equal(result.billed.opdGross, 223); assert.equal(result.billed.opdDiscount, 21);
  assert.equal(result.billed.gross - result.billed.discount, result.billed.net);
  assert.equal(result.billCount.opd, 2); assert.equal(result.outstanding.opd, 152);
  assert.equal(result.received.net, 40); assert.equal(result.received.opdBillPayments, 50);
  assert.equal(result.received.nonCashAdjustments, 25); assert.deepEqual(result.received.byMethod, [{ method: 'cash', amount: 40 }]);
});

test('combined reports paginate more than 1000 bills and receipts without dropping cents', async () => {
  reset({ bills: Array.from({ length: 1201 }, (_, i) => row({ id: `b${i}`, total_refunded_amount: 0, balance_amount: 0,
    bill_items: [{ item_type: 'test', item_name: 'Test', quantity: 1, unit_price: 0.01, tax: 0, total_price: 0.01 }] })),
    payment_records: Array.from({ length: 1201 }, (_, i) => ({ id: `r${i}`, clinic_id: 'clinic-a', payment_date: when,
      amount: 0.01, record_type: 'payment', payment_method: 'upi' })), profiles: [{ id: 'd1', clinic_id: 'clinic-a', name: 'Doctor' }] });
  const result = await incomeService.getIncomeBreakup(new Date('2026-11-01'), new Date('2026-11-17'));
  assert.equal(result.billCount.opd, 1201);
  assert.equal(result.billed.net, 12.01); assert.equal(result.received.net, 12.01);
});

test('OPD accounts query uses clinic scopes, independent receipt dates and uncapped paging', async () => {
  reset({ bills: [row({ patients: { name: 'Patient' }, visits: { doctor: { name: 'Doctor' } } })],
    payment_records: [{ id: 'old-receipt', clinic_id: 'clinic-a', payment_date: when, amount: 25,
      record_type: 'payment', bills: row({ bill_date: '2026-09-01T00:00:00Z' }) }] });
  const result = await opdAccountingService.getReport('2026-11-01', '2026-11-17');
  assert.equal(result.summary.billed, 118); assert.equal(result.summary.collections, 25); assert.equal(result.summary.outstanding, 68);
  assert.ok(state.calls.every(call => call.from !== null));
  const receiptQuery = state.calls.find(call => call.table === 'payment_records');
  assert.ok(!receiptQuery.columns.includes('transaction_reference')); assert.ok(!receiptQuery.columns.includes('receipt_number'));
});

test('missing clinic and failed underlying queries cannot silently produce partial accounting totals', async () => {
  reset({}); state.clinicId = null;
  await assert.rejects(opdAccountingService.getReport('2026-11-01', '2026-11-17'), /not assigned/);
  state.clinicId = 'clinic-a'; state.errorTable = 'bills';
  await assert.rejects(incomeService.getIncomeBreakup(new Date('2026-11-01'), new Date('2026-11-17')), /Permission denied/);
  await assert.rejects(opdAccountingService.getReport('2026-11-01', '2026-11-17'), /Permission denied/);
});

test('daily collections and enhanced reconciliation exclude noncash adjustments and cancelled outstanding', async () => {
  reset({ bills: [row(), row({ id: 'void', status: 'cancelled' })], payment_records: [
    { id: 'pay', clinic_id: 'clinic-a', amount: 50, record_type: 'payment', payment_method: 'upi', payment_date: when },
    { id: 'refund', clinic_id: 'clinic-a', amount: 10, record_type: 'refund', payment_method: 'upi', payment_date: when },
    { id: 'adjust', clinic_id: 'clinic-a', amount: 25, record_type: 'adjustment', payment_method: 'cash', payment_date: when },
  ] });
  const daily = await paymentService.getDailyPaymentSummary(new Date(when));
  assert.equal(daily.gross, 50); assert.equal(daily.refunds, -10); assert.equal(daily.total, 40);
  assert.equal(daily.transactionCount, 1); assert.equal(daily.refundCount, 1); assert.equal(daily.cash, 0);
  const enhanced = await paymentService.getEnhancedDailyReport(new Date(when));
  assert.equal(enhanced.totalCollection, 40);
  assert.equal(enhanced.outstandingBalance, 68);
});
