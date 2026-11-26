import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build, transform } from 'esbuild';
import { PGlite } from '@electric-sql/pglite';

async function load(path) {
  const built = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
}
const { allocateOverallDiscount, applyOverallDiscount } = await load('src/utils/overallDiscount.ts');
const { computeGstLine, sumGstLines, round2 } = await load('src/utils/gst.ts');
const { calculateBillLine } = await load('src/utils/billDiscount.ts');
const base = (amount, gstRate = 0) => ({ ...computeGstLine({ quantity: 1, unitPrice: amount, gstRate, priceIncludesGst: true }), gstRate });

test('500 bill with three items gets exactly 100 off, split proportionally', () => {
  const original = [base(100), base(150), base(250)];
  const result = applyOverallDiscount(original, { overallDiscountType: 'amount', overallDiscountValue: 100 });
  assert.equal(result.subtotal, 500);
  assert.equal(result.discountAmount, 100);
  assert.equal(result.total, 400);
  assert.deepEqual(result.lines.map(l => l.overallDiscountAmount), [20, 30, 50]);
  assert.deepEqual(result.lines.map(l => l.total), [80, 120, 200]);
  assert.deepEqual(original.map(l => l.total), [100, 150, 250], 'inputs are never mutated');
  assert.deepEqual(allocateOverallDiscount([100, 150, 250], 20, 'percent'), [20, 30, 50]);
});

test('leftover paise, zero items, full discounts and invalid values stay bounded', () => {
  assert.deepEqual(allocateOverallDiscount([1, 1, 1], 1), [0.34, 0.33, 0.33]);
  assert.deepEqual(allocateOverallDiscount([0, 0, 0], 100), [0, 0, 0]);
  assert.deepEqual(allocateOverallDiscount([0, 0.01, 0.01], 0.01), [0, 0.01, 0]);
  assert.deepEqual(allocateOverallDiscount([1, 2], 10), [1, 2]);
  assert.deepEqual(allocateOverallDiscount([1, 2], 200, 'percent'), [1, 2]);
  for (const value of [-1, NaN, Infinity]) assert.deepEqual(allocateOverallDiscount([1, 2], value), [0, 0]);
  for (let size = 1; size <= 50; size++) {
    const amounts = Array.from({ length: size }, (_, i) => round2((i * 17 + size * 31) % 1000 / 100));
    const value = round2(size * 0.37), shares = allocateOverallDiscount(amounts, value);
    assert.equal(round2(shares.reduce((sum, n) => sum + n, 0)), Math.min(value, round2(amounts.reduce((sum, n) => sum + n, 0))));
    shares.forEach((share, i) => assert.ok(share >= 0 && share <= amounts[i]));
  }
});

test('applies after item discounts and recomputes correctly after editing or removal', () => {
  const items = [{ quantity: 1, unitPrice: 200, discount: 50, discountType: 'amount' },
    { quantity: 1, unitPrice: 200, discount: 25, discountType: 'percent' }];
  const apply = rows => applyOverallDiscount(rows.map(calculateBillLine), { overallDiscountValue: 60 });
  assert.equal(apply(items).subtotal, 300);
  assert.deepEqual(apply(items).lines.map(l => l.total), [120, 120]);
  const reopened = items.map((item, i) => ({ ...item, totalPrice: apply(items).lines[i].total, overallDiscountAmount: 30 }));
  assert.equal(apply(reopened).total, 240, 'reopening does not subtract the overall discount twice');
  assert.equal(apply([{ ...items[0], quantity: 2 }, items[1]]).total, 440);
  assert.equal(apply([items[0]]).total, 90);
  assert.equal(applyOverallDiscount(items.map(calculateBillLine), { overallDiscountValue: 0 }).total, 300);
});

test('mixed inclusive and exclusive taxes reconcile exactly to net payable', () => {
  const lines = [base(105, 5), base(112, 12), base(118, 18), base(165, 0)];
  const result = applyOverallDiscount(lines, { overallDiscountValue: 100 });
  assert.equal(result.total, 400);
  for (const line of result.lines) {
    assert.equal(round2(line.taxable + line.cgst + line.sgst + line.igst), line.total);
    assert.equal(line.taxable, round2(line.total / (1 + line.gstRate / 100)));
  }
  const totals = sumGstLines(result.lines, false);
  assert.equal(totals.grandTotal, 400);
  assert.equal(totals.discount, 100);
  const exclusive = { ...calculateBillLine({ quantity: 1, unitPrice: 100, tax: 18 }), gstRate: 18 };
  assert.equal(applyOverallDiscount([exclusive], { overallDiscountValue: 18 }).total, 100);
  const full = applyOverallDiscount(lines, { overallDiscountValue: 500 });
  assert.ok(full.lines.every(l => l.total === 0 && l.taxable === 0 && l.cgst === 0 && l.sgst === 0));
  const interstate = { ...computeGstLine({ quantity: 1, unitPrice: 118, gstRate: 18, priceIncludesGst: true, interstate: true }), gstRate: 18 };
  const igstLine = applyOverallDiscount([interstate], { overallDiscountValue: 59 }).lines[0];
  assert.equal(igstLine.taxable, 50); assert.equal(igstLine.igst, 9); assert.equal(igstLine.cgst, 0);
});

test('OPD form saves net line allocations and the header discount together', async () => {
  const source = await readFile('src/components/Billing/BillModal.tsx', 'utf8');
  const start = source.indexOf('      const billData = {');
  const end = source.indexOf('\n      };', start) + 9;
  const script = await transform(`${source.slice(start, end)}\nreturn billData;`, { loader: 'tsx' });
  const render = new Function('currentVisitId', 'visitId', 'selectedPatient', 'formData', 'pricedBillItems', 'overallDiscountType', 'overallDiscountValue', 'overallBill', script.code);
  const allocation = applyOverallDiscount([base(100), base(150), base(250)], { overallDiscountValue: 100 });
  const priced = allocation.lines.map((l, i) => ({ itemType: 'test', itemName: `Test ${i}`, quantity: 1, unitPrice: [100, 150, 250][i], totalPrice: l.total, overallDiscountAmount: l.overallDiscountAmount }));
  const saved = render(null, null, { id: 'patient' }, { totalAmount: 400, notes: '' }, priced, 'amount', 100, allocation);
  assert.equal(saved.overallDiscountAmount, 100);
  assert.equal(saved.totalAmount, 400);
  assert.equal(saved.billItems.length, 3);
  assert.deepEqual(saved.billItems.map(i => i.overallDiscountAmount), [20, 30, 50]);
});

test('schema adds only discount metadata with zero defaults and valid input constraints', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec('CREATE TABLE bills(id int,total_amount numeric); CREATE TABLE bill_items(id int,total_price numeric); INSERT INTO bills VALUES(1,500); INSERT INTO bill_items VALUES(1,500);');
  const sql = await readFile('supabase/migrations/20261116100000_bill_overall_discount.sql', 'utf8');
  await db.exec(sql); await db.exec(sql);
  assert.deepEqual((await db.query('SELECT * FROM bills')).rows, [{ id: 1, total_amount: '500', overall_discount_type: 'amount', overall_discount_value: '0', overall_discount_amount: '0' }]);
  assert.deepEqual((await db.query('SELECT * FROM bill_items')).rows, [{ id: 1, total_price: '500', overall_discount_amount: '0' }]);
  for (const value of ['-1', "'NaN'", "'Infinity'"]) {
    await assert.rejects(db.exec(`UPDATE bills SET overall_discount_value=${value}`));
    await assert.rejects(db.exec(`UPDATE bills SET overall_discount_amount=${value}`));
    await assert.rejects(db.exec(`UPDATE bill_items SET overall_discount_amount=${value}`));
  }
  await assert.rejects(db.exec("UPDATE bills SET overall_discount_type='percent',overall_discount_value=101"));
  await assert.rejects(db.exec("UPDATE bills SET overall_discount_type='other'"));
  await db.exec("UPDATE bills SET overall_discount_type='percent',overall_discount_value=20,overall_discount_amount=100,total_amount=400");
});
