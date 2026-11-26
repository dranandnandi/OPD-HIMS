import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { PGlite } from '@electric-sql/pglite';

const bundled = await build({ entryPoints: ['src/utils/billDiscount.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { calculateBillLine, savedPharmacyBillPricing } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

test('OPD service fixed discount applies once to the line before tax', () => {
  const line = { quantity: 2, unitPrice: 500, discount: 100, discountType: 'amount', tax: 18 };
  const result = calculateBillLine(line);
  assert.equal(result.discount, 100);
  assert.equal(result.taxable, 900);
  assert.equal(result.total, 1062);
  assert.equal(calculateBillLine({ ...line, quantity: 3 }).total, 1652);
  assert.equal(calculateBillLine({ ...line, unitPrice: 600 }).total, 1298);
});

test('medicine MRP already includes GST: screenshot rate must not be taxed again', () => {
  const result = calculateBillLine({ itemType: 'medicine', quantity: 1, unitPrice: 159.83, tax: 5 });
  assert.equal(result.total, 159.83);
  assert.equal(result.taxable, 152.22);
  assert.equal(result.cgst, 3.81);
  assert.equal(result.sgst, 3.8);
  assert.equal(calculateBillLine({ itemType: 'test', quantity: 1, unitPrice: 159.83, tax: 5 }).total, 167.82);
});

test('medicine amount and percentage discounts reduce the inclusive amount once', () => {
  const line = { itemType: 'medicine', quantity: 2, unitPrice: 105, tax: 5 };
  for (const discount of [{ discountType: 'amount', discount: 21 }, { discountType: 'percent', discount: 10 }]) {
    const result = calculateBillLine({ ...line, ...discount });
    assert.equal(result.discount, 21);
    assert.equal(result.total, 189);
    assert.equal(result.taxable, 180);
    assert.equal(result.cgst + result.sgst, 9);
  }
});

test('opening pharmacy invoices preserves loose-unit amounts, rupee discounts and round off', () => {
  const items = [
    { quantity: 0.25, billedQuantity: 5, unitPrice: 2.87, totalPrice: 12.35, discount: 2, overallDiscountAmount: 0 },
    { quantity: 1, unitPrice: 159.83, tax: 5, totalPrice: 149.83, discount: 10, overallDiscountAmount: 10 },
  ];
  const before = structuredClone(items);
  const result = savedPharmacyBillPricing({ totalAmount: 162, overallDiscountAmount: 10, roundOff: -0.18 }, items);
  assert.equal(result.subtotal, 172.18);
  assert.equal(result.discountAmount, 10);
  assert.equal(result.total, 162);
  assert.deepEqual(result.lines.map(line => line.total), [12.35, 149.83]);
  assert.deepEqual(items, before);
  const screenshot = savedPharmacyBillPricing({ totalAmount: 159.83 }, [{ totalPrice: 159.83 }]);
  assert.equal(screenshot.total, 159.83);
});

test('pharmacy note/payment edits never replace items or overwrite saved invoice totals', async () => {
  const { transform } = await import('esbuild');
  const source = await readFile('src/components/Billing/BillModal.tsx', 'utf8');
  const start = source.indexOf('        await billingService.updateBill(bill.id, {');
  const end = source.indexOf('\n        });', start) + '\n        });'.length;
  assert.ok(start > 0 && end > start);
  const code = (await transform(source.slice(start, end), { loader: 'tsx' })).code;
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction('billingService', 'bill', 'formData', 'isPharmacyBill', 'selectedMethod',
    'overallDiscountType', 'overallDiscountValue', 'overallBill', 'pricedBillItems', code);
  const captured = [];
  const service = { updateBill: async (id, updates) => captured.push({ id, updates }) };
  const form = { notes: 'Reviewed', totalAmount: 167.82, paidAmount: 159.83 };
  const rows = [{ itemType: 'medicine', itemName: 'COREX-DX', quantity: 1, unitPrice: 159.83, totalPrice: 159.83 }];
  await run(service, { id: 'invoice', paidAmount: 159.83 }, form, true, 'upi', 'amount', 0, { discountAmount: 0 }, rows);
  assert.deepEqual(captured[0], { id: 'invoice', updates: { notes: 'Reviewed', paymentMethod: 'upi' } });
  await run(service, { id: 'opd', paidAmount: 0 }, form, false, 'cash', 'amount', 0, { discountAmount: 0 }, rows);
  assert.equal(captured[1].updates.totalAmount, 167.82);
  assert.equal(captured[1].updates.billItems.length, 1);
});

test('legacy OPD percentage and explicit percentage still calculate identically', () => {
  const line = { quantity: 2, unitPrice: 350, discount: 10, tax: 5 };
  assert.equal(calculateBillLine(line).total, 661.5);
  assert.deepEqual(calculateBillLine(line), calculateBillLine({ ...line, discountType: 'percent' }));
  assert.equal(calculateBillLine({ ...line, discountType: 'amount' }).total, 724.5);
});

test('discount bounds keep lines finite and nonnegative and round to paise', () => {
  for (const discountType of ['amount', 'percent']) {
    const line = { quantity: 1, unitPrice: 50, discountType, tax: 18 };
    assert.equal(calculateBillLine({ ...line, discount: 1000 }).total, 0);
    for (const discount of [-1, NaN, Infinity]) assert.equal(calculateBillLine({ ...line, discount }).total, 59);
  }
  assert.equal(calculateBillLine({ quantity: 3, unitPrice: 11.39, discount: 2.28, discountType: 'amount', tax: 5 }).total, 33.48);
});

test('discount mode migration preserves old invoices and persists both input types', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE TABLE bill_items(id int PRIMARY KEY, discount numeric, total_price numeric);
    INSERT INTO bill_items VALUES(1,10,450),(2,2.28,9.11);`);
  const migration = await readFile('supabase/migrations/20261116090000_bill_item_discount_type.sql', 'utf8');
  await db.exec(migration);
  await db.exec(migration);
  assert.deepEqual((await db.query('SELECT * FROM bill_items ORDER BY id')).rows, [
    { id: 1, discount: '10', total_price: '450', discount_type: null },
    { id: 2, discount: '2.28', total_price: '9.11', discount_type: null },
  ]);
  for (const type of ['percent', 'amount']) {
    await db.query('UPDATE bill_items SET discount_type=$1 WHERE id=1', [type]);
    assert.equal((await db.query('SELECT discount_type FROM bill_items WHERE id=1')).rows[0].discount_type, type);
  }
  await assert.rejects(db.exec("UPDATE bill_items SET discount_type='invalid' WHERE id=1"));
});

test('OPD invoice HTML renders fixed discounts as rupees and legacy discounts as percent', async () => {
  const source = await readFile('supabase/functions/generate-pdf-from-html/index.ts', 'utf8');
  const marker = 'bill.billItems.map((item, index) => `';
  const start = source.indexOf(marker) + marker.length;
  const end = source.indexOf("`).join('')", start);
  assert.ok(start >= marker.length && end > start);
  const render = new Function('item', 'index', `return \`${source.slice(start, end)}\`;`);
  const item = { itemName: 'CBC', itemType: 'test', quantity: 2, unitPrice: 350, totalPrice: 600, discount: 100, tax: 0 };
  assert.match(render({ ...item, discountType: 'amount' }, 0), /₹100\.00/);
  assert.doesNotMatch(render({ ...item, discountType: 'amount' }, 0), /100%/);
  assert.match(render({ ...item, discount: 10 }, 0), /10%/);
});
