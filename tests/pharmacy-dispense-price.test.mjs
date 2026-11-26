import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

async function load(path) {
  const bundled = await build({ entryPoints: [path], bundle: true, write: false, platform: 'node', format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
}
const { resolveDispensePrice, computeRetailMedicineLine, retailPriceError } = await load('src/utils/dispensePrice.ts');
const { unitRate } = await load('src/utils/packUnits.ts');
const medicine = { id: 'medicine-a', sellingPrice: 184 };

test('counter sale takes the selected batch MRP before the saved medicine price', () => {
  assert.deepEqual(resolveDispensePrice(medicine, { medicineId: medicine.id, mrp: 200 }), {
    unitPrice: 200, source: 'batch',
  });
});

test('a missing or invalid batch MRP falls back to the saved medicine price', () => {
  // Existing stock includes NEXPRO RD 40 with a null batch MRP and saved price 184.
  for (const mrp of [undefined, null, 0, '0', '', -1, NaN, Infinity]) {
    assert.deepEqual(resolveDispensePrice(medicine, { medicineId: medicine.id, mrp }), {
      unitPrice: 184, source: 'medicine',
    });
  }
  assert.equal(resolveDispensePrice(medicine).unitPrice, 184, 'pool stock uses the saved price');
});

test('switching batches or clearing the batch does not retain the previous MRP', () => {
  const batches = [
    { medicineId: medicine.id, mrp: 200 },
    { medicineId: medicine.id, mrp: 220 },
    { medicineId: medicine.id, mrp: null },
    undefined,
  ];
  assert.deepEqual(batches.map(batch => resolveDispensePrice(medicine, batch).unitPrice), [200, 220, 184, 184]);
  assert.deepEqual(resolveDispensePrice({ id: 'medicine-b' }, batches[0]), { unitPrice: 0, source: 'missing' });
  assert.deepEqual(resolveDispensePrice(undefined, batches[0]), { unitPrice: 0, source: 'missing' });
});

test('numeric string prices become numbers; absent prices remain explicitly missing', () => {
  assert.equal(resolveDispensePrice(medicine, { medicineId: medicine.id, mrp: '200.50' }).unitPrice, 200.5);
  assert.equal(resolveDispensePrice({ ...medicine, sellingPrice: '184.00' }).unitPrice, 184);
  for (const sellingPrice of [null, undefined, 0, '', -1, NaN, Infinity]) {
    assert.deepEqual(resolveDispensePrice({ ...medicine, sellingPrice }), { unitPrice: 0, source: 'missing' });
  }
});

test('MRP stays a whole-pack price and is divided exactly once for loose tablets', () => {
  const { unitPrice } = resolveDispensePrice(medicine, { medicineId: medicine.id, mrp: 200 });
  assert.equal(unitRate(unitPrice, 10, false), 200);
  assert.equal(unitRate(unitPrice, 10, true), 20);
  assert.equal(5 * unitRate(unitPrice, 10, true), 100);
});

test('loose tablet totals use proportional MRP without multiplying a rounded tablet rate', () => {
  for (const [packPrice, packSize, quantity, expected] of [
    [386.5, 15, 15, 386.5], [24.45, 10, 10, 24.45],
    [150.85, 10, 5, 75.43], [514.12, 20, 9, 231.35], [100, 3, 3, 100],
  ]) {
    const result = computeRetailMedicineLine({ quantity, packPrice, packSize, sellLoose: true, gstRate: 5 });
    assert.equal(result.total, expected);
    assert.equal(Math.round((result.taxable + result.cgst + result.sgst) * 100), Math.round(expected * 100));
  }
  const discounted = computeRetailMedicineLine({ quantity: 15, packPrice: 386.5, packSize: 15,
    sellLoose: true, gstRate: 5, discountAmount: 10 });
  assert.equal(discounted.total, 376.5);
});

test('a selected batch MRP caps manually entered pack selling prices', () => {
  assert.match(retailPriceError(111, 101), /cannot exceed/);
  assert.equal(retailPriceError(101, 101), undefined);
  assert.equal(retailPriceError(95, 101), undefined);
  assert.equal(retailPriceError(111, null), undefined, 'unknown printed MRP is not fabricated from another price');
  for (const price of [0, -1, NaN, Infinity]) assert.match(retailPriceError(price), /valid/);
});
