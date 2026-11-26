import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/utils/saleReturns.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { saleReturnPreview, saleReturnLineValue, returnableBilledQuantity, returnedBilledQuantity, returnableItems, saleReturnHtml } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const line = (extra = {}) => ({ id: 'a', medicineId: 'm', itemName: 'Paracetamol 500', quantity: 2, billedQuantity: 2, billedUnit: 'Pack', totalPrice: 112, ...extra });
const bill = (items, extra = {}) => ({ id: 'b', billType: 'pharmacy', paymentStatus: 'paid', billItems: items,
  totalAmount: items.reduce((s, i) => s + i.totalPrice, 0), paidAmount: items.reduce((s, i) => s + i.totalPrice, 0), balanceAmount: 0, ...extra });

test('paid, credit and part-paid invoices split the credit between balance and refund', () => {
  const rows = [{ billItemId: 'a', billedQuantity: 1 }];
  assert.deepEqual(saleReturnPreview(bill([line()]), rows), { lines: [56], total: 56, refundDue: 56, creditApplied: 0 });
  assert.deepEqual(saleReturnPreview(bill([line()], { paidAmount: 0, balanceAmount: 112, paymentStatus: 'pending' }), rows),
    { lines: [56], total: 56, refundDue: 0, creditApplied: 56 });
  const part = saleReturnPreview(bill([line()], { paidAmount: 80, balanceAmount: 32, paymentStatus: 'partial' }), rows);
  assert.equal(part.refundDue, 24); assert.equal(part.creditApplied, 32);
});

test('loose tablets returned in parts add up to the invoiced paise', () => {
  const item = line({ quantity: 10 / 15, billedQuantity: 10, billedUnit: 'Tablet', totalPrice: 31.4 });
  let credited = 0;
  for (const qty of [3, 3, 4]) {
    const value = saleReturnLineValue(item, qty);
    credited += value;
    item.refundedAmount = (item.refundedAmount || 0) + value;
    item.refundedQuantity = (item.refundedQuantity || 0) + item.quantity * qty / 10;
  }
  assert.equal(Math.round(credited * 100), 3140);
  assert.equal(returnedBilledQuantity(item), 10);
  assert.equal(returnableBilledQuantity(item), 0);
  assert.equal(saleReturnLineValue(item, 1), 0);
});

test('a full return gives back the round-off; cancelled and non-medicine lines are not returnable', () => {
  const rounded = bill([line({ totalPrice: 111.6 })], { totalAmount: 112, paidAmount: 112 });
  assert.equal(saleReturnPreview(rounded, [{ billItemId: 'a', billedQuantity: 2 }]).total, 112);
  assert.equal(saleReturnPreview(rounded, [{ billItemId: 'a', billedQuantity: 1 }]).total, 55.8);
  assert.equal(returnableItems(bill([line()], { paymentStatus: 'cancelled' })).length, 0);
  assert.equal(returnableItems(bill([line({ medicineId: undefined })])).length, 0);
  assert.equal(returnableItems({ ...bill([line()]), billType: 'opd' }).length, 0);
  assert.equal(returnableItems(bill([line({ refundedQuantity: 2, refundedAmount: 112 }), line({ id: 'c' })])).length, 1);
});

test('credit note prints escaped customer text, settlement and stock outcome', () => {
  const note = { returnNumber: 'SR/26-27/00001', returnDate: '2026-11-24', billNumber: 'PH/26-27/00042', patientName: '<b>રમેશ</b>', reason: 'Wrong strength',
    taxableAmount: 50, cgstAmount: 3, sgstAmount: 3, igstAmount: 0, roundOff: 0, totalAmount: 56, creditApplied: 32, refundDue: 24, refundMethod: 'net_banking',
    items: [{ itemName: 'Paracetamol 500', billedQuantity: 1, billedUnit: 'Pack', gstRate: 12, taxableAmount: 50, cgstAmount: 3, sgstAmount: 3, igstAmount: 0, lineTotal: 56, restocked: false, hsnCode: '3004', batchNumber: 'B1' }] };
  const html = saleReturnHtml(note, { clinicName: 'Test Clinic', address: 'Ahmedabad', phone: '1', gstin: '24ABCDE1234F1Z5', pharmacyGstScheme: 'regular' });
  for (const text of ['SR/26-27/00001', '24/11/2026', 'PH/26-27/00042', '&lt;b&gt;રમેશ&lt;/b&gt;', 'Not restocked', 'Adjusted against invoice balance', 'Refund to customer (net banking)', '24.00', '24ABCDE1234F1Z5'])
    assert.ok(html.includes(text), text);
  assert.ok(!html.includes('<b>રમેશ'));
  assert.ok(!saleReturnHtml(note, { clinicName: 'Test Clinic', address: 'A', phone: '1', pharmacyGstScheme: 'composition' }).includes('CGST'));
});
