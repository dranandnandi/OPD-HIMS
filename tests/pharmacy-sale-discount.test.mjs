import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function load(path) {
  const result = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}
const { noSaleDiscount, saleDiscountPercent, saleDiscountAmount, updateSaleDiscount } = await load('src/utils/saleDiscount.ts');
const { computeGstLine } = await load('src/utils/gst.ts');
const total = selection => computeGstLine({ quantity: 1, unitPrice: 170.85 / 15,
  discountPercent: saleDiscountPercent(selection), discountAmount: saleDiscountAmount(selection), gstRate: 5, priceIncludesGst: true });

test('supplier discount or retained numeric discount cannot reduce a sale without opt-in', () => {
  for (const selection of [noSaleDiscount(), { discountPercent: 20, discountAmount: 2.28 }, { applySaleDiscount: false, discountPercent: 20 }]) {
    const line = total(selection);
    assert.equal(line.discount, 0); assert.equal(line.total, 11.39);
    assert.equal(line.taxable, 10.85); assert.equal(line.cgst + line.sgst, 0.54);
  }
});
test('explicit customer discount is charged once and removing it restores the MRP', () => {
  const chosen = updateSaleDiscount(noSaleDiscount(), { applySaleDiscount: true, discountPercent: 20 });
  assert.equal(total(chosen).discount, 2.28); assert.equal(total(chosen).total, 9.11);
  const removed = updateSaleDiscount(chosen, { applySaleDiscount: false });
  assert.deepEqual(removed, noSaleDiscount()); assert.equal(total(removed).total, 11.39);
  assert.equal(total(updateSaleDiscount(removed, { applySaleDiscount: true })).discount, 0);
});
test('choosing a different medicine clears the previous medicine customer discount', () => {
  const chosen = { applySaleDiscount: true, discountPercent: 20 };
  assert.deepEqual(updateSaleDiscount(chosen, {}, true), noSaleDiscount());
  assert.equal(total(updateSaleDiscount(chosen, {}, true)).total, 11.39);
  assert.deepEqual(updateSaleDiscount(chosen, {}, false), { ...noSaleDiscount(), ...chosen }, 'same medicine quantity/batch changes preserve intentional sale discount');
});
test('invalid discount input cannot make the amount negative or non-finite', () => {
  for (const discountPercent of [NaN, Infinity, -20]) assert.equal(total({ applySaleDiscount: true, discountPercent }).total, 11.39);
  assert.equal(total({ applySaleDiscount: true, discountPercent: 120 }).total, 0);
});

test('fixed sale amount applies once, supports paise and never also applies a percentage', () => {
  const chosen = updateSaleDiscount(noSaleDiscount(), { applySaleDiscount: true, discountType: 'amount', discountAmount: 2.28, discountPercent: 20 });
  assert.equal(saleDiscountPercent(chosen), 0);
  assert.equal(total(chosen).discount, 2.28);
  assert.equal(total(chosen).total, 9.11);
  const larger = computeGstLine({ quantity: 2, unitPrice: 11.39, discountAmount: saleDiscountAmount(chosen), gstRate: 5, priceIncludesGst: true });
  assert.equal(larger.discount, 2.28);
  assert.equal(larger.total, 20.5);
  assert.deepEqual(updateSaleDiscount(chosen, {}, true), noSaleDiscount());
  assert.deepEqual(updateSaleDiscount(chosen, { applySaleDiscount: false }), noSaleDiscount());
  const percent = updateSaleDiscount(chosen, { discountType: 'percent', discountPercent: 10 });
  assert.equal(saleDiscountAmount(percent), 0);
  assert.equal(total(percent).discount, 1.14);
});

test('amount discounts require opt-in and invalid or excessive values cannot break totals', () => {
  assert.equal(total({ discountType: 'amount', discountAmount: 5 }).discount, 0);
  for (const discountAmount of [-10, NaN, Infinity]) {
    assert.equal(total({ applySaleDiscount: true, discountType: 'amount', discountAmount }).discount, 0);
  }
  assert.equal(total({ applySaleDiscount: true, discountType: 'amount', discountAmount: 100 }).total, 0);
});
