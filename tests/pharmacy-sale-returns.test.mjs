import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { freshDb, applyMigration, n } from './helpers/pharmacy-baseline.mjs';

// Real PostgreSQL in memory with the production refund / billing triggers.
// No live bills or stock are touched.
test('customer medicine returns: stock, credit note, settlement and refund', async t => {
  const { db, clinic, user } = await freshDb();
  t.after(() => db.close());
  // Billing columns and tables the minimal pharmacy baseline leaves out.
  await db.exec(`
    CREATE TYPE bill_payment_status_enum AS ENUM ('pending','partial','paid','overdue','cancelled');
    ALTER TABLE bills ALTER COLUMN status DROP DEFAULT,
      ALTER COLUMN status TYPE bill_payment_status_enum USING status::bill_payment_status_enum,
      ALTER COLUMN status SET DEFAULT 'pending',
      ADD COLUMN paid_amount numeric NOT NULL DEFAULT 0, ADD COLUMN balance_amount numeric NOT NULL DEFAULT 0,
      ADD COLUMN payment_method text, ADD COLUMN round_off numeric DEFAULT 0, ADD COLUMN updated_at timestamptz DEFAULT now();
    ALTER TABLE profiles ADD COLUMN role_name text, ADD COLUMN permissions text[];
    CREATE FUNCTION update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
    CREATE TABLE payment_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bill_id uuid REFERENCES bills(id),
      amount numeric NOT NULL, payment_method text NOT NULL CHECK (payment_method IN ('cash','card','upi','cheque','net_banking','wallet')),
      payment_date timestamptz NOT NULL DEFAULT now(), notes text, received_by uuid, clinic_id uuid, created_at timestamptz DEFAULT now());
    CREATE FUNCTION next_debit_note_number(uuid) RETURNS text LANGUAGE sql AS $$ SELECT gen_random_uuid()::text $$;
    CREATE FUNCTION indian_fy_label(p_date date) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT '26-27'::text $$;
    ALTER TABLE suppliers ADD COLUMN gstin text;
    ALTER TABLE pharmacy_debit_notes
      ADD COLUMN against_receipt_id uuid, ADD COLUMN note_date date DEFAULT CURRENT_DATE, ADD COLUMN is_interstate boolean DEFAULT false,
      ADD COLUMN taxable_amount numeric DEFAULT 0, ADD COLUMN cgst_amount numeric DEFAULT 0, ADD COLUMN sgst_amount numeric DEFAULT 0,
      ADD COLUMN igst_amount numeric DEFAULT 0, ADD COLUMN round_off numeric DEFAULT 0, ADD COLUMN grand_total numeric DEFAULT 0;
    ALTER TABLE pharmacy_debit_note_items ADD COLUMN hsn_code text, ADD COLUMN gst_rate numeric DEFAULT 0,
      ADD COLUMN taxable_amount numeric DEFAULT 0, ADD COLUMN cgst_amount numeric DEFAULT 0, ADD COLUMN sgst_amount numeric DEFAULT 0,
      ADD COLUMN igst_amount numeric DEFAULT 0, ADD COLUMN line_total numeric DEFAULT 0;
  `);
  for (const file of ['20251117093000_refund_support.sql', '20260930000001_refund_approval_guard.sql',
    '20261002000001_bill_cancellation.sql', '20261015000000_bill_payment_method_sync.sql',
    '20261019130000_pharmacy_pack_dispense_units.sql', '20261019140000_pharmacy_purchase_corrections.sql',
    '20261024180000_pharmacy_loose_stock_precision.sql', '20261026100000_pharmacy_scheme_returns.sql',
    '20261124100000_pharmacy_sale_returns.sql']) await applyMigration(db, file);

  const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  const approver = on => db.query('UPDATE profiles SET role_name=$2 WHERE id=$1', [user, on ? 'Admin' : 'pharmacist']);
  await approver(false);
  const patient = randomUUID();
  await db.query("INSERT INTO patients(id,name) VALUES($1,'Walk-in customer')", [patient]);

  /** A sold invoice: stock is received, then dispensed, exactly as the counter does it. */
  async function sale({ lines = [{}], paid = null, roundOff = 0, batched = true } = {}) {
    const bill = randomUUID(), sold = [];
    let total = 0;
    await db.query("INSERT INTO bills(id,clinic_id,bill_type,patient_id,bill_number,status) VALUES($1,$2,'pharmacy',$3,$4,'pending')",
      [bill, clinic, patient, 'PH/26-27/' + bill.slice(0, 5)]);
    for (const spec of lines) {
      const { packs = 2, billed = packs, packSize = 1, price = 112, taxable = 100, cgst = 6, sgst = 6, expiry = '2099-12-31' } = spec;
      const med = randomUUID(), item = randomUUID();
      await db.query("INSERT INTO medicines_master(id,name,clinic_id,current_stock,pack_size) VALUES($1,'Paracetamol 500',$2,0,$3)", [med, clinic, packSize]);
      let batch = null;
      if (batched) {
        batch = randomUUID();
        await db.query("INSERT INTO medicine_batches(id,clinic_id,medicine_id,batch_number,expiry_date,quantity,purchase_rate) VALUES($1,$2,$3,'B1',$4,10,40)", [batch, clinic, med, expiry]);
      }
      await db.query('UPDATE medicines_master SET current_stock=10 WHERE id=$1', [med]);
      await db.query(`INSERT INTO bill_items(id,bill_id,clinic_id,item_type,item_name,medicine_id,batch_id,batch_number,expiry_date,quantity,
        pack_size,billed_quantity,billed_unit,unit_price,total_price,gst_rate,hsn_code,taxable_amount,cgst_amount,sgst_amount)
        VALUES($1,$2,$3,'medicine','Paracetamol 500',$4,$5,'B1',$6,$7,$8,$9,$10,$11,$12,12,'3004',$13,$14,$15)`,
        [item, bill, clinic, med, batch, expiry, packs, packSize, billed, packSize > 1 ? 'Tablet' : 'Pack', price / billed, price, taxable, cgst, sgst]);
      await db.query(`INSERT INTO pharmacy_dispensed_items(clinic_id,medicine_id,batch_id,bill_id,quantity,pack_size,billed_quantity,dispensed_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [clinic, med, batch, bill, packs, packSize, billed, user]);
      total += price; sold.push({ med, item, batch });
    }
    total += roundOff;
    await db.query('UPDATE bills SET total_amount=$2,balance_amount=$2,round_off=$3 WHERE id=$1', [bill, total, roundOff]);
    const cash = paid ?? total;
    if (cash > 0) await db.query("INSERT INTO payment_records(bill_id,amount,payment_method,clinic_id,record_type) VALUES($1,$2,'upi',$3,'payment')", [bill, cash, clinic]);
    return { bill, total, ...sold[0], sold };
  }
  const payload = (s, billedQuantity = 1, restock = true, extra = {}) => ({ billId: s.bill, reason: 'Doctor changed the prescription',
    items: [{ billItemId: s.item, billedQuantity, restock }], ...extra });
  const save = async (p, id = randomUUID()) => (await one('SELECT save_pharmacy_sale_return($1,$2,$3::jsonb) id', [clinic, id, JSON.stringify(p)])).id;
  const state = async s => ({
    ...(await one('SELECT m.current_stock, b.quantity batch_qty FROM medicines_master m LEFT JOIN medicine_batches b ON b.id=$2 WHERE m.id=$1', [s.med, s.batch])),
    item: await one('SELECT refunded_quantity,refunded_amount FROM bill_items WHERE id=$1', [s.item]),
    bill: await one('SELECT status::text,paid_amount,balance_amount,total_refunded_amount,refund_status::text FROM bills WHERE id=$1', [s.bill]),
  });

  await t.test('paid invoice: stock returns to its batch, credit note is raised, refund waits for approval; retry is safe', async () => {
    const s = await sale(), request = randomUUID();
    assert.equal(n((await state(s)).current_stock), 8);
    const id = await save(payload(s), request);
    assert.equal(await save(payload(s), request), id);
    await assert.rejects(save({ ...payload(s), reason: 'Something else' }, request), /different details/);
    const now = await state(s);
    assert.equal(n(now.current_stock), 9); assert.equal(n(now.batch_qty), 9);
    assert.equal(n(now.item.refunded_quantity), 1); assert.equal(n(now.item.refunded_amount), 56);
    const note = await one('SELECT * FROM pharmacy_sale_returns WHERE id=$1', [id]);
    assert.match(note.return_number, /^SR\/26-27\/\d{5}$/);
    assert.equal(n(note.total_amount), 56); assert.equal(n(note.taxable_amount), 50); assert.equal(n(note.cgst_amount), 3);
    assert.equal(n(note.refund_due), 56); assert.equal(n(note.credit_applied), 0);
    const request_ = await one('SELECT * FROM refund_requests WHERE id=$1', [note.refund_request_id]);
    assert.equal(request_.status, 'pending_approval'); assert.equal(n(request_.total_amount), 56);
    assert.equal(request_.refund_method, 'upi'); assert.equal(request_.source_type, 'pharmacy_dispense');
    assert.equal(now.bill.refund_status, 'pending'); assert.equal(n(now.bill.balance_amount), 0);
    assert.equal(n((await one("SELECT count(*) c FROM stock_movement_log WHERE reference_id=$1 AND movement_type='return' AND quantity_change=1", [id])).c), 1);
    assert.equal(n((await one('SELECT refunded_quantity q FROM pharmacy_dispensed_items WHERE bill_id=$1', [s.bill])).q), 1);
    await assert.rejects(save(payload(s)), /open refund request/);
    // The existing queue pays it out; the invoice ends settled at its reduced value.
    await approver(true);
    await db.query("UPDATE refund_requests SET status='approved' WHERE id=$1", [note.refund_request_id]);
    await db.query("INSERT INTO payment_records(bill_id,amount,payment_method,clinic_id,record_type,refund_request_id) VALUES($1,56,'upi',$2,'refund',$3)", [s.bill, clinic, note.refund_request_id]);
    await db.query("UPDATE refund_requests SET status='paid',paid_at=now() WHERE id=$1", [note.refund_request_id]);
    await approver(false);
    const done = (await state(s)).bill;
    assert.equal(done.status, 'paid'); assert.equal(n(done.balance_amount), 0); assert.equal(n(done.total_refunded_amount), 56);
    const cash = await one("SELECT sum(CASE record_type::text WHEN 'payment' THEN amount WHEN 'refund' THEN -amount ELSE 0 END) net FROM payment_records WHERE bill_id=$1", [s.bill]);
    assert.equal(n(cash.net), 56, 'cash kept equals the medicine the customer kept');
  });

  await t.test('credit sale: the return reduces the balance and pays nothing out', async () => {
    const s = await sale({ paid: 0 }), id = await save(payload(s));
    const note = await one('SELECT * FROM pharmacy_sale_returns WHERE id=$1', [id]);
    assert.equal(n(note.refund_due), 0); assert.equal(n(note.credit_applied), 56); assert.equal(note.refund_request_id, null);
    const now = (await state(s)).bill;
    assert.equal(n(now.balance_amount), 56); assert.equal(now.status, 'partial'); assert.equal(n(now.total_refunded_amount), 0);
    await save(payload(s));
    const closed = (await state(s)).bill;
    assert.equal(n(closed.balance_amount), 0); assert.equal(closed.status, 'paid');
    assert.equal(n((await one("SELECT count(*) c FROM payment_records WHERE bill_id=$1 AND record_type='refund'", [s.bill])).c), 0);
  });

  await t.test('part-paid invoice refunds only the amount paid beyond the reduced invoice', async () => {
    const s = await sale({ paid: 80 }), id = await save(payload(s));
    const note = await one('SELECT * FROM pharmacy_sale_returns WHERE id=$1', [id]);
    assert.equal(n(note.credit_applied), 32); assert.equal(n(note.refund_due), 24);
  });

  await t.test('an approver can pay the refund at the counter; anyone else is stopped by the approval guard', async () => {
    const s = await sale();
    await assert.rejects(save(payload(s, 1, true, { payRefundNow: true, refundMethod: 'cash' })), /Only an approver/);
    assert.equal(n((await state(s)).current_stock), 8, 'rejected return rolls stock back');
    assert.equal(n((await one('SELECT count(*) c FROM pharmacy_sale_returns WHERE bill_id=$1', [s.bill])).c), 0);
    await approver(true);
    const id = await save(payload(s, 2, true, { payRefundNow: true, refundMethod: 'cash' }));
    await approver(false);
    const note = await one('SELECT r.*, q.status::text request_status, q.approved_by FROM pharmacy_sale_returns r JOIN refund_requests q ON q.id=r.refund_request_id WHERE r.id=$1', [id]);
    assert.equal(note.request_status, 'paid'); assert.equal(note.approved_by, user); assert.equal(note.refund_method, 'cash');
    const now = await state(s);
    assert.equal(n(now.current_stock), 10); assert.equal(n(now.bill.total_refunded_amount), 112);
    assert.equal(n(now.bill.balance_amount), 0); assert.equal(now.bill.refund_status, 'refunded');
    await assert.rejects(save(payload(s)), /exceeds what is left/);
  });

  await t.test('damaged or expired medicine is credited but never restocked', async () => {
    const s = await sale(), id = await save(payload(s, 1, false));
    const now = await state(s);
    assert.equal(n(now.current_stock), 8); assert.equal(n(now.batch_qty), 8); assert.equal(n(now.item.refunded_quantity), 1);
    assert.equal((await one('SELECT restocked FROM pharmacy_sale_return_items WHERE return_id=$1', [id])).restocked, false);
    assert.equal(n((await one('SELECT count(*) c FROM stock_movement_log WHERE reference_id=$1', [id])).c), 0);
    const expired = await sale({ lines: [{ expiry: '2020-01-31' }] });
    await assert.rejects(save(payload(expired)), /has expired/);
    await save(payload(expired, 1, false));
    assert.equal(n((await state(expired)).batch_qty), 8);
  });

  await t.test('loose tablets return as fractions of a strip and reconcile to the paise', async () => {
    // 10 tablets from a 15-tablet strip for 31.40 with 3.37 tax, returned in three parts.
    const s = await sale({ lines: [{ packs: 10 / 15, billed: 10, packSize: 15, price: 31.4, taxable: 28.03, cgst: 1.69, sgst: 1.68 }], paid: 0 });
    const before = n((await state(s)).current_stock);
    for (const qty of [3, 3, 4]) await save(payload(s, qty));
    const now = await state(s);
    assert.equal(n(now.current_stock), 10); assert.equal(n(now.batch_qty), 10);
    assert.ok(before < 10 && n(now.item.refunded_amount) === 31.4);
    const sums = await one('SELECT sum(i.line_total) t,sum(i.cgst_amount) c,sum(i.sgst_amount) s,sum(i.taxable_amount) x,sum(i.billed_quantity) b FROM pharmacy_sale_return_items i JOIN pharmacy_sale_returns r ON r.id=i.return_id WHERE r.bill_id=$1', [s.bill]);
    assert.equal(n(sums.t), 31.4); assert.equal(n(sums.c), 1.69); assert.equal(n(sums.s), 1.68); assert.equal(n(sums.x), 28.03); assert.equal(n(sums.b), 10);
    assert.equal(n(now.bill.balance_amount), 0);
  });

  await t.test('a full return carries the invoice round-off; unbatched stock goes back to the pool', async () => {
    const s = await sale({ lines: [{ price: 111.6, taxable: 99.64, cgst: 5.98, sgst: 5.98 }], roundOff: 0.4, batched: false });
    const id = await save(payload(s, 2));
    const note = await one('SELECT * FROM pharmacy_sale_returns WHERE id=$1', [id]);
    assert.equal(n(note.round_off), 0.4); assert.equal(n(note.total_amount), 112); assert.equal(n(note.refund_due), 112);
    assert.equal(n((await state(s)).current_stock), 10);
  });

  await t.test('several lines in one return; validation and tenant guard change nothing', async () => {
    const s = await sale({ lines: [{}, { price: 224, taxable: 200, cgst: 12, sgst: 12 }], paid: 0 });
    const other = await sale();
    const both = { billId: s.bill, reason: 'Wrong strength supplied', items: s.sold.map(l => ({ billItemId: l.item, billedQuantity: 1, restock: true })) };
    await assert.rejects(save({ ...both, items: [...both.items, both.items[0]] }), /only once/);
    await assert.rejects(save({ ...both, items: [{ billItemId: other.item, billedQuantity: 1, restock: true }] }), /not a medicine on the selected invoice/);
    await assert.rejects(save({ ...both, reason: ' ' }), /reason is required/);
    await assert.rejects(save({ ...both, items: [{ ...both.items[0], billedQuantity: 0 }] }), /greater than zero/);
    await assert.rejects(save({ ...both, items: [{ ...both.items[0], billedQuantity: 3 }] }), /exceeds what is left/);
    await assert.rejects(save({ ...both, items: [{ billItemId: s.item, billedQuantity: 1 }] }), /goes back into stock/);
    await db.query("SELECT set_config('test.clinic_ids',$1,false)", [randomUUID()]);
    await assert.rejects(save(both), /Not authorised/);
    await db.query("SELECT set_config('test.clinic_ids','',false)");
    assert.equal(n((await one('SELECT count(*) c FROM pharmacy_sale_returns WHERE bill_id=$1', [s.bill])).c), 0);
    const id = await save(both);
    assert.equal(n((await one('SELECT total_amount t FROM pharmacy_sale_returns WHERE id=$1', [id])).t), 168);
    for (const l of s.sold) assert.equal(n((await one('SELECT current_stock c FROM medicines_master WHERE id=$1', [l.med])).c), 9);
    await db.query("UPDATE bills SET status='cancelled' WHERE id=$1", [other.bill]);
    await assert.rejects(save(payload(other)), /cancelled invoice/);
  });

  await t.test('GST reports show the credit note in the period it was issued; direct writes are revoked', async () => {
    const s = await sale({ paid: 0 });
    await db.query("UPDATE bills SET bill_date='2026-10-10T10:00:00+05:30' WHERE id=$1", [s.bill]);
    const id = await save(payload(s));
    await db.query("UPDATE pharmacy_sale_returns SET return_date='2026-11-05' WHERE id=$1", [id]);
    const summary = async (from, to) => (await db.query('SELECT * FROM gst_outward_summary($1,$2,$3)', [clinic, from, to])).rows;
    const october = await summary('2026-10-10', '2026-10-10');
    assert.deepEqual(october.map(r => [r.kind, n(r.total_amount)]), [['sale', 112]]);
    const november = (await summary('2026-11-05', '2026-11-05')).filter(r => r.kind === 'credit_note');
    assert.deepEqual(november.map(r => [n(r.taxable_amount), n(r.cgst_amount), n(r.total_amount)]), [[-50, -3, -56]]);
    const hsn = (await db.query("SELECT * FROM gst_hsn_summary($1,'2026-11-05','2026-11-05')", [clinic])).rows;
    assert.deepEqual(hsn.map(r => [r.hsn_code, n(r.quantity), n(r.total_amount)]), [['3004', -1, -56]]);
    const sold = await one("SELECT * FROM pharmacy_sales_by_medicine($1,'2026-10-10','2026-10-10') WHERE medicine_id=$2", [clinic, s.med]);
    assert.equal(n(sold.quantity), 1); assert.equal(n(sold.sales_amount), 56);
    const permission = await one("SELECT has_table_privilege('authenticated','pharmacy_sale_returns','INSERT') w, has_table_privilege('authenticated','pharmacy_sale_return_items','UPDATE') u, has_table_privilege('authenticated','pharmacy_sale_returns','SELECT') r, has_function_privilege('authenticated','save_pharmacy_sale_return(uuid,uuid,jsonb)','EXECUTE') rpc");
    assert.deepEqual(permission, { w: false, u: false, r: true, rpc: true });
  });
});
