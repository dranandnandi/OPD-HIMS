import { useMemo, useRef, useState } from 'react';
import { CheckCircle2, Printer, RotateCcw, X } from 'lucide-react';
import type { Bill, PharmacySaleReturn, RefundRequest } from '../../types';
import { pharmacySaleReturnService, type SaleReturnInput } from '../../services/pharmacySaleReturnService';
import { clinicSettingsService } from '../../services/clinicSettingsService';
import { useAuth } from '../Auth/useAuth';
import { canApproveRefunds } from '../../utils/billingPayments';
import { inr } from '../../utils/gst';
import { billedQuantityOf, printSaleReturn, returnableBilledQuantity, returnableItems, returnedBilledQuantity, saleReturnPreview } from '../../utils/saleReturns';

interface Props { bill: Bill; onClose: () => void; onSaved: (note: PharmacySaleReturn) => void }
type Method = NonNullable<RefundRequest['refundMethod']>;
const METHODS: [Method, string][] = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['net_banking', 'Net banking'], ['cheque', 'Cheque'], ['wallet', 'Wallet']];
const REASONS = ['Doctor changed the prescription', 'Wrong medicine or strength supplied', 'Excess quantity purchased', 'Patient did not need the medicine', 'Damaged or defective pack'];
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const dateKey = (value?: Date) => value ? new Date(value).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '';

/** Customer return against one pharmacy invoice. Amounts shown are a preview; the database decides. */
export default function SaleReturnModal({ bill, onClose, onSaved }: Props) {
  const { user } = useAuth();
  const items = useMemo(() => returnableItems(bill), [bill]);
  const expired = (id: string) => { const key = dateKey(items.find(i => i.id === id)?.expiryDate); return !!key && key < today(); };
  const [rows, setRows] = useState<Record<string, { quantity: number; restock: boolean }>>(
    () => Object.fromEntries(items.map(i => [i.id, { quantity: 0, restock: !expired(i.id) }])));
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState<Method>(METHODS.some(([m]) => m === bill.paymentMethod) ? bill.paymentMethod as Method : 'cash');
  const [payNow, setPayNow] = useState(false);
  const [saving, setSaving] = useState(false), [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<PharmacySaleReturn | null>(null);
  const request = useRef<{ id: string; payload?: SaleReturnInput }>({ id: crypto.randomUUID() });
  const approver = canApproveRefunds(user);
  const selected = items.filter(i => rows[i.id]?.quantity > 0)
    .map(i => ({ billItemId: i.id, billedQuantity: rows[i.id].quantity, restock: rows[i.id].restock }));
  const preview = saleReturnPreview(bill, selected);
  const openRefund = bill.refundStatus === 'pending';
  const update = (id: string, patch: Partial<{ quantity: number; restock: boolean }>) =>
    setRows(current => ({ ...current, [id]: { ...current[id], ...patch } }));

  async function save() {
    if (saving) return;
    setSaving(true); setError('');
    try {
      if (!request.current.payload) {
        if (!selected.length) throw new Error('Enter the quantity being returned for at least one medicine.');
        const over = items.find(i => rows[i.id].quantity > returnableBilledQuantity(i));
        if (over) throw new Error(`Only ${returnableBilledQuantity(over)} ${over.billedUnit || 'Pack'} of ${over.itemName} can still be returned.`);
        if (reason.trim().length < 3) throw new Error('Enter the reason for the return.');
        request.current.payload = { requestId: request.current.id, billId: bill.id, reason: reason.trim(), items: selected,
          ...(preview.refundDue > 0 ? { refundMethod: method, payRefundNow: approver && payNow } : {}) };
        setSubmitted(true);
      }
      const note = await pharmacySaleReturnService.create(request.current.payload);
      setSaved(note); onSaved(note);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the return.');
      // A rejected request saved nothing, so it can be corrected and sent as a new one.
      if ((e as { requestRejected?: boolean })?.requestRejected || !request.current.payload) {
        request.current = { id: crypto.randomUUID() }; setSubmitted(false);
      }
    } finally { setSaving(false); }
  }
  async function print() {
    if (!saved) return;
    try {
      const clinic = await clinicSettingsService.getClinicSettings();
      if (!clinic) throw new Error('Clinic settings could not be loaded.');
      printSaleReturn(saved, clinic);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not print the credit note.'); }
  }

  const input = 'border border-gray-300 rounded px-2 py-1.5 text-sm disabled:bg-gray-100';
  return <div className="fixed inset-0 bg-black/50 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Medicine return">
    <div className="bg-white rounded-xl max-w-4xl w-full max-h-[92vh] overflow-y-auto">
      <div className="flex justify-between items-start p-5 border-b">
        <div><h3 className="text-lg font-semibold flex items-center gap-2"><RotateCcw className="w-5 h-5 text-orange-600" />Medicine return</h3>
          <p className="text-sm text-gray-500">Invoice {bill.billNumber} · {bill.patient?.name || 'Customer'} · {bill.billDate.toLocaleDateString('en-IN')}</p></div>
        <button aria-label="Close" disabled={saving} onClick={onClose}><X /></button>
      </div>
      {saved ? <div className="p-5 space-y-4">
        <div className="flex items-start gap-3 bg-green-50 border border-green-200 rounded-lg p-4">
          <CheckCircle2 className="w-5 h-5 text-green-600 mt-0.5" />
          <div className="text-sm space-y-1">
            <p className="font-semibold text-green-900">Credit note {saved.returnNumber} recorded for {inr(saved.totalAmount)}</p>
            {saved.items.some(i => i.restocked) && <p>Returned stock is back in its batch and available for sale.</p>}
            {saved.items.some(i => !i.restocked) && <p>Medicines marked not saleable were credited without adding stock.</p>}
            {saved.creditApplied > 0 && <p>{inr(saved.creditApplied)} was adjusted against the unpaid balance of the invoice.</p>}
            {saved.refundDue > 0 && <p>{saved.refundStatus === 'paid'
              ? `Refund of ${inr(saved.refundDue)} recorded as paid by ${(saved.refundMethod || 'cash').replace(/_/g, ' ')}.`
              : `Refund of ${inr(saved.refundDue)} is waiting for approval under Refund Requests. Pay the customer once it is approved.`}</p>}
          </div>
        </div>
        {error && <p role="alert" className="text-sm text-red-700 bg-red-50 p-3 rounded">{error}</p>}
        <div className="flex justify-end gap-3">
          <button onClick={print} className="border rounded px-4 py-2 text-sm flex items-center gap-2"><Printer className="w-4 h-4" />Print credit note</button>
          <button onClick={onClose} className="bg-blue-600 text-white rounded px-4 py-2 text-sm">Done</button>
        </div>
      </div> : <div className="p-5 space-y-4">
        {error && <p role="alert" className="text-sm text-red-700 bg-red-50 p-3 rounded">{error}</p>}
        {openRefund && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 p-3 rounded">A refund on this invoice is still open. Approve, pay or reject it under Refund Requests before recording another return.</p>}
        {!items.length ? <p className="text-sm text-gray-600">Nothing on this invoice can be returned: every medicine has already come back, or the invoice is cancelled.</p> : <>
          <fieldset disabled={saving || submitted} className="space-y-4 disabled:opacity-70">
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-xs text-gray-500"><tr>{['Medicine / Batch', 'Sold', 'Returned earlier', 'Returning now', 'Stock', 'Credit'].map(h => <th key={h} className="p-2 whitespace-nowrap">{h}</th>)}</tr></thead>
              <tbody>{items.map(item => {
                const left = returnableBilledQuantity(item), unit = item.billedUnit || 'Pack', row = rows[item.id], isExpired = expired(item.id);
                return <tr key={item.id} className="border-t align-top">
                  <td className="p-2">{item.itemName}<p className="text-xs text-gray-500">Batch {item.batchNumber || '-'}{item.expiryDate ? ` · Exp ${new Date(item.expiryDate).toLocaleDateString('en-IN', { month: '2-digit', year: '2-digit' })}` : ''}</p></td>
                  <td className="p-2 whitespace-nowrap">{billedQuantityOf(item)} {unit}</td>
                  <td className="p-2 whitespace-nowrap">{returnedBilledQuantity(item) || '-'}</td>
                  <td className="p-2 whitespace-nowrap"><div className="flex items-center gap-2">
                    <input aria-label={`Quantity of ${item.itemName} returning`} type="number" min="0" max={left} step="1" value={row.quantity || ''} placeholder="0"
                      onChange={e => update(item.id, { quantity: Math.max(0, Number(e.target.value) || 0) })} className={`${input} w-20 ${row.quantity > left ? 'border-red-500' : ''}`} />
                    <span className="text-xs text-gray-500">of {left} {unit}</span>
                    <button type="button" className="text-xs text-blue-600 underline" onClick={() => update(item.id, { quantity: left })}>All</button>
                  </div></td>
                  <td className="p-2"><label className="flex items-center gap-2 text-xs whitespace-nowrap">
                    <input type="checkbox" checked={row.restock} disabled={isExpired} onChange={e => update(item.id, { restock: e.target.checked })} />Saleable, back to stock</label>
                    {isExpired ? <p className="text-xs text-red-600">Expired: cannot be restocked</p> : !row.restock && <p className="text-xs text-amber-700">Damaged / not saleable: no stock added</p>}</td>
                  <td className="p-2 text-right whitespace-nowrap font-medium">{row.quantity > 0 ? inr(preview.lines[selected.findIndex(s => s.billItemId === item.id)] ?? 0) : '-'}</td>
                </tr>;
              })}</tbody>
            </table></div>
            <label className="block text-sm">Reason for return
              <input list="sale-return-reasons" value={reason} onChange={e => setReason(e.target.value)} className={`${input} w-full mt-1`} placeholder="Select or type the reason" />
              <datalist id="sale-return-reasons">{REASONS.map(r => <option key={r} value={r} />)}</datalist></label>
            <div className="bg-gray-50 border rounded-lg p-4 text-sm space-y-1">
              <div className="flex justify-between font-semibold"><span>Credit note total</span><span>{inr(preview.total)}</span></div>
              {preview.creditApplied > 0 && <div className="flex justify-between"><span>Adjusted against unpaid balance ({inr(bill.balanceAmount)} due)</span><span>{inr(preview.creditApplied)}</span></div>}
              <div className="flex justify-between"><span>Refund to customer</span><span className="font-semibold">{inr(preview.refundDue)}</span></div>
              {preview.refundDue > 0 && <div className="pt-2 space-y-2">
                <label className="flex items-center gap-2">Refund by
                  <select value={method} onChange={e => setMethod(e.target.value as Method)} className={input}>{METHODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                {approver ? <label className="flex items-center gap-2"><input type="checkbox" checked={payNow} onChange={e => setPayNow(e.target.checked)} />Refund is being paid to the customer now</label>
                  : <p className="text-xs text-gray-600">The refund goes to Refund Requests for approval before the money is paid out.</p>}
                {approver && !payNow && <p className="text-xs text-gray-600">Left unticked, the refund waits under Refund Requests.</p>}
              </div>}
            </div>
            <p className="text-xs text-gray-500">The original invoice stays unchanged. Credit is calculated from the price and GST charged on it.</p>
          </fieldset>
          {submitted && error && <p className="text-xs text-amber-700">Retry sends the same request, so stock and credit cannot be recorded twice.</p>}
        </>}
        <div className="flex justify-end gap-3">
          <button className="px-4 py-2 border rounded text-sm" disabled={saving} onClick={onClose}>Close</button>
          {!!items.length && <button className="px-4 py-2 bg-orange-600 text-white rounded text-sm disabled:opacity-50" disabled={saving || openRefund || !selected.length} onClick={save}>
            {saving ? 'Saving...' : submitted ? 'Retry same request' : 'Record return'}</button>}
        </div>
      </div>}
    </div>
  </div>;
}
