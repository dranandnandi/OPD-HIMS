import { supabase } from '../lib/supabase';
import { getCurrentProfile } from './profileService';
import type { PharmacySaleReturn, RefundRequest } from '../types';

const num = (v: unknown): number => Number(v) || 0;
const SELECT = '*, bills (bill_number), patients (name, phone), refund_requests (status), pharmacy_sale_return_items (*)';

export interface SaleReturnInput {
  /** Kept across retries so a lost response cannot restock or credit twice. */
  requestId: string;
  billId: string;
  reason: string;
  refundMethod?: NonNullable<RefundRequest['refundMethod']>;
  /** Approvers only: record the refund as paid at the counter. */
  payRefundNow?: boolean;
  items: { billItemId: string; billedQuantity: number; restock: boolean }[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const convert = (row: any): PharmacySaleReturn => ({
  id: row.id,
  billId: row.bill_id,
  billNumber: row.bills?.bill_number ?? undefined,
  patientName: row.patients?.name ?? undefined,
  patientPhone: row.patients?.phone ?? undefined,
  returnNumber: row.return_number,
  returnDate: row.return_date,
  reason: row.reason,
  taxableAmount: num(row.taxable_amount),
  cgstAmount: num(row.cgst_amount),
  sgstAmount: num(row.sgst_amount),
  igstAmount: num(row.igst_amount),
  roundOff: num(row.round_off),
  totalAmount: num(row.total_amount),
  creditApplied: num(row.credit_applied),
  refundDue: num(row.refund_due),
  refundMethod: row.refund_method ?? undefined,
  refundStatus: row.refund_requests?.status ?? undefined,
  createdAt: new Date(row.created_at),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  items: (row.pharmacy_sale_return_items || []).map((i: any) => ({
    id: i.id,
    billItemId: i.bill_item_id,
    medicineId: i.medicine_id,
    itemName: i.item_name,
    batchNumber: i.batch_number ?? undefined,
    quantity: num(i.quantity),
    billedQuantity: num(i.billed_quantity),
    billedUnit: i.billed_unit ?? undefined,
    restocked: !!i.restocked,
    hsnCode: i.hsn_code ?? undefined,
    gstRate: num(i.gst_rate),
    taxableAmount: num(i.taxable_amount),
    cgstAmount: num(i.cgst_amount),
    sgstAmount: num(i.sgst_amount),
    igstAmount: num(i.igst_amount),
    lineTotal: num(i.line_total),
  })),
});

async function clinicId(): Promise<string> {
  if (!supabase) throw new Error('Database connection is unavailable.');
  const profile = await getCurrentProfile();
  if (!profile?.clinicId) throw new Error('User is not assigned to a clinic.');
  return profile.clinicId;
}

export const pharmacySaleReturnService = {
  /** Stock, credit note, invoice settlement and refund request are saved atomically. */
  async create(input: SaleReturnInput): Promise<PharmacySaleReturn> {
    const clinic = await clinicId();
    const { requestId, ...payload } = input;
    const { data: id, error } = await supabase!.rpc('save_pharmacy_sale_return', {
      p_clinic_id: clinic, p_request_id: requestId, p_payload: payload,
    });
    // A database rejection (5-character SQLSTATE) saved nothing; a network failure may have.
    if (error) throw Object.assign(new Error(error.message), { requestRejected: /^[0-9A-Z]{5}$/.test(error.code || '') });
    const { data, error: readError } = await supabase!.from('pharmacy_sale_returns').select(SELECT)
      .eq('clinic_id', clinic).eq('id', id).single();
    if (readError || !data) throw new Error('Return saved, but could not be re-read. Retry to retrieve the same return.');
    return convert(data);
  },

  /** Credit notes, newest first. Dates are yyyy-mm-dd. */
  async list(filters: { from?: string; to?: string; billId?: string } = {}): Promise<PharmacySaleReturn[]> {
    const clinic = await clinicId();
    let query = supabase!.from('pharmacy_sale_returns').select(SELECT).eq('clinic_id', clinic)
      .order('return_date', { ascending: false }).order('created_at', { ascending: false }).limit(500);
    if (filters.billId) query = query.eq('bill_id', filters.billId);
    if (filters.from) query = query.gte('return_date', filters.from);
    if (filters.to) query = query.lte('return_date', filters.to);
    const { data, error } = await query;
    if (error) throw new Error(`Could not load medicine returns: ${error.message}`);
    return (data || []).map(convert);
  },
};
