import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const state = { bills: [], bill_items: [], payment_records: [] };
let nextId = 1;
globalThis.discountTestDb = {
  async rpc() { return { data: 'PH/26-27/001', error: null }; },
  from(table) {
    let action = 'select', payload, single = false;
    const filters = [];
    const query = {
      select() { return this; },
      insert(value) { action = 'insert'; payload = value; return this; },
      update(value) { action = 'update'; payload = value; return this; },
      delete() { action = 'delete'; return this; },
      eq(key, value) { filters.push(row => row[key] === value); return this; },
      gte() { return this; }, order() { return this; }, limit() { return this; },
      single() { single = true; return this; },
      then(resolve, reject) {
        const matches = row => filters.every(filter => filter(row));
        let rows;
        if (action === 'insert') {
          rows = (Array.isArray(payload) ? payload : [payload]).map(row => ({ id: `id-${nextId++}`, created_at: '2026-11-16', updated_at: '2026-11-16', ...row }));
          state[table].push(...rows);
        } else if (action === 'delete') {
          state[table] = state[table].filter(row => !matches(row)); rows = [];
        } else {
          rows = state[table].filter(matches);
          if (action === 'update') rows.forEach(row => Object.assign(row, payload));
        }
        return Promise.resolve({ data: single ? rows[0] : rows, error: null }).then(resolve, reject);
      },
    };
    return query;
  },
};
const result = await build({ entryPoints: ['src/services/billingService.ts'], bundle: true, write: false, platform: 'node', format: 'esm', plugins: [{
  name: 'mock-database', setup(builder) {
    builder.onResolve({ filter: /lib\/supabase$|services\/profileService$|\.\/profileService$/ }, args => ({ path: args.path, namespace: 'mock' }));
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: args.path.includes('profileService')
      ? "export const getCurrentProfile = async () => ({id:'staff',clinicId:'clinic'});"
      : 'export const supabase = globalThis.discountTestDb;', loader: 'js' }));
  },
}] });
const { billingService } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);

test('OPD create, reopen, edit and add item preserve amount and percentage modes', async () => {
  const line = { itemType: 'test', itemName: 'CBC', quantity: 2, unitPrice: 350, totalPrice: 600, discount: 100, discountType: 'amount', tax: 0 };
  const created = await billingService.createBill({ patientId: 'patient', totalAmount: 600, billItems: [line] });
  assert.equal(created.billItems[0].discountType, 'amount');
  assert.equal(created.billItems[0].discount, 100);
  assert.equal(created.billItems[0].totalPrice, 600);
  const updated = await billingService.updateBill(created.id, { totalAmount: 950, billItems: [{ ...created.billItems[0], quantity: 3, totalPrice: 950 }] });
  assert.equal(updated.billItems[0].discountType, 'amount');
  assert.equal(updated.billItems[0].discount, 100);
  assert.equal(updated.billItems[0].totalPrice, 950);
  const added = await billingService.addBillItem(created.id, { ...line, itemName: 'Medicine', itemType: 'medicine', discount: 25, totalPrice: 675 });
  assert.equal(added.discountType, 'amount');
  assert.equal(added.discount, 25);
  const percent = await billingService.updateBill(created.id, { billItems: [{ ...line, discountType: 'percent', discount: 10, totalPrice: 630 }] });
  assert.equal(percent.billItems[0].discountType, 'percent');
  assert.equal(percent.billItems[0].discount, 10);
});

test('pharmacy invoices retain rupee amounts and distinguish fixed discounts from percentages', async () => {
  const line = { medicineId: 'medicine', itemName: 'Medicine', quantity: 1, unitPrice: 105, gstRate: 5,
    discountType: 'amount', discountAmount: 21, taxableAmount: 80, cgstAmount: 2, sgstAmount: 2, igstAmount: 0, totalPrice: 84 };
  const created = await billingService.createPharmacyBill({ patientId: 'patient', lines: [line], paidAmount: 0,
    totals: { discount: 21, taxable: 80, cgst: 2, sgst: 2, igst: 0, roundOff: 0, grandTotal: 84 } });
  assert.equal(created.billItems[0].discountType, 'amount');
  assert.equal(created.billItems[0].discount, 21);
  assert.equal(created.billItems[0].saleDiscountPercent, undefined);
  assert.equal(created.discountAmount, 21);
  const percent = await billingService.createPharmacyBill({ patientId: 'patient', lines: [{ ...line, discountType: 'percent', saleDiscountPercent: 20 }], paidAmount: 0,
    totals: { discount: 21, taxable: 80, cgst: 2, sgst: 2, igst: 0, roundOff: 0, grandTotal: 84 } });
  assert.equal(percent.billItems[0].discountType, 'percent');
  assert.equal(percent.billItems[0].saleDiscountPercent, 20);
  assert.equal(percent.billItems[0].discount, 21);
});

test('overall OPD discount survives save, reopen, edit and removal without extra bill items', async () => {
  const items = [100, 150, 250].map((unitPrice, i) => ({ itemType: 'test', itemName: `Test ${i + 1}`,
    quantity: 1, unitPrice, totalPrice: unitPrice * 0.8, overallDiscountAmount: unitPrice * 0.2, discount: 0 }));
  const created = await billingService.createBill({ patientId: 'patient-overall', totalAmount: 400, billItems: items,
    overallDiscountType: 'amount', overallDiscountValue: 100, overallDiscountAmount: 100 });
  assert.equal(created.overallDiscountAmount, 100);
  assert.equal(created.overallDiscountValue, 100);
  assert.equal(created.overallDiscountType, 'amount');
  assert.equal(created.billItems.length, 3);
  assert.deepEqual(created.billItems.map(i => i.totalPrice), [80, 120, 200]);
  assert.deepEqual(created.billItems.map(i => i.overallDiscountAmount), [20, 30, 50]);
  assert.ok(created.billItems.every(i => i.discount === 0));
  const reopened = await billingService.getBillById(created.id, false);
  assert.equal(reopened.totalAmount, 400);
  assert.equal(reopened.overallDiscountValue, 100);
  const cleared = await billingService.updateBill(created.id, { totalAmount: 500, overallDiscountType: 'amount',
    overallDiscountValue: 0, overallDiscountAmount: 0,
    billItems: items.map(i => ({ ...i, totalPrice: i.unitPrice, overallDiscountAmount: 0 })) });
  assert.equal(cleared.overallDiscountAmount, 0);
  assert.equal(cleared.totalAmount, 500);
  assert.ok(cleared.billItems.every(i => i.overallDiscountAmount === 0));
});

test('pharmacy header and line shares preserve combined discounts and net GST values', async () => {
  const created = await billingService.createPharmacyBill({ patientId: 'patient', paidAmount: 0,
    overallDiscountType: 'percent', overallDiscountValue: 20, overallDiscountAmount: 21,
    lines: [{ medicineId: 'medicine', itemName: 'Medicine', quantity: 1, unitPrice: 105, gstRate: 5,
      discountType: 'percent', saleDiscountPercent: 0, discountAmount: 21, overallDiscountAmount: 21,
      taxableAmount: 80, cgstAmount: 2, sgstAmount: 2, igstAmount: 0, totalPrice: 84 }],
    totals: { discount: 21, taxable: 80, cgst: 2, sgst: 2, igst: 0, roundOff: 0, grandTotal: 84 } });
  assert.equal(created.overallDiscountType, 'percent');
  assert.equal(created.overallDiscountValue, 20);
  assert.equal(created.overallDiscountAmount, 21);
  assert.equal(created.billItems[0].overallDiscountAmount, 21);
  assert.equal(created.billItems[0].discount, 21);
  assert.equal(created.billItems[0].saleDiscountPercent, 0);
  assert.equal(created.billItems[0].taxableAmount, 80);
});
