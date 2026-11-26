import { supabase } from '../lib/supabase';
import { getCurrentProfile } from './profileService';
import { accountingRange, allAccountingRows } from '../utils/accounting';
import { buildOpdAccountingReport } from '../utils/opdAccounting';

const BILL_FIELDS = `id,bill_number,bill_type,bill_date,status,cancellation_reason,total_amount,paid_amount,balance_amount,total_refunded_amount,round_off,
  patients(name,patient_number),visits(doctor:profiles!visits_doctor_id_fkey(name)),
  bill_items(item_type,item_name,quantity,billed_quantity,unit_price,total_price,discount,discount_type,overall_discount_amount,tax,gst_rate,taxable_amount,cgst_amount,sgst_amount,igst_amount,refunded_amount)`;

export const opdAccountingService = {
  async getReport(from: string, to: string) {
    if (!supabase) throw new Error('Supabase client not initialized');
    const profile = await getCurrentProfile();
    if (!profile?.clinicId) throw new Error('User not assigned to a clinic.');
    const { fromISO, toISO } = accountingRange(from, to);
    const db = supabase as any;
    const [bills, receipts, outstanding] = await Promise.all([
      allAccountingRows(() => db.from('bills').select(BILL_FIELDS).eq('clinic_id', profile.clinicId)
        .gte('bill_date', fromISO).lt('bill_date', toISO).order('id')),
      allAccountingRows(() => db.from('payment_records').select(`id,bill_id,amount,record_type,payment_method,payment_date,card_reference,cheque_number,notes,
        collector:received_by(name),bills(${BILL_FIELDS})`)
        .eq('clinic_id', profile.clinicId).gte('payment_date', fromISO).lt('payment_date', toISO).order('id')),
      allAccountingRows(() => db.from('bills').select(BILL_FIELDS).eq('clinic_id', profile.clinicId)
        .neq('status', 'cancelled').gt('balance_amount', 0).order('id')),
    ]);
    return buildOpdAccountingReport({ from, to, bills, receipts, outstanding });
  },
};
