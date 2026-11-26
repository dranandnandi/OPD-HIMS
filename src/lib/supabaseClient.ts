import { createClient } from '@supabase/supabase-js';
import type { GenericNameReview } from '../utils/genericNameMatching';
import type { PublicBookingPolicy, VisitType } from '../types';

/**
 * Which Supabase project this build talks to.
 *
 * Primary is Mumbai (ap-south-1); the fallback pair is the old Sydney project,
 * kept so a bad cutover can be reversed by flipping one flag and rebuilding
 * rather than by editing keys under pressure.
 *
 * This is a DELIBERATE, BUILD-TIME switch — not automatic failover. Do not be
 * tempted to make the app retry against the fallback when the primary errors:
 * a clinical database that silently accepts some writes here and some there
 * ends up with a patient's visits split across two projects, and no way to
 * reconcile them. A brief outage is recoverable; divergent patient records are
 * not. If the primary is down, the honest response is downtime, then a
 * considered decision to switch.
 *
 * To roll back: set VITE_SUPABASE_USE_FALLBACK=true and rebuild.
 */
const useFallback =
  String(import.meta.env.VITE_SUPABASE_USE_FALLBACK ?? '').toLowerCase() === 'true';

const primaryUrl = import.meta.env.VITE_SUPABASE_URL || '';
const primaryAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
const fallbackUrl = import.meta.env.VITE_SUPABASE_URL_FALLBACK || '';
const fallbackAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY_FALLBACK || '';

// Only honour the flag if the fallback is actually configured. Otherwise a
// stray "true" in the environment would silently build an app with no
// database at all, which fails much later and much less obviously.
const fallbackUsable = Boolean(fallbackUrl && fallbackAnonKey);
const activeTarget: 'primary' | 'fallback' =
  useFallback && fallbackUsable ? 'fallback' : 'primary';

/**
 * The resolved project URL and anon key — exported deliberately.
 *
 * A lot of code calls edge functions with a hand-built
 * `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/...`. Reading the raw env
 * var there defeats the fallback switch entirely: flipping
 * VITE_SUPABASE_USE_FALLBACK would move the database client to one project
 * while every hand-built function URL stayed pointed at the other. That is the
 * split-brain this whole mechanism exists to avoid.
 *
 * Import these instead of touching import.meta.env directly.
 */
export const supabaseUrl = activeTarget === 'fallback' ? fallbackUrl : primaryUrl;
export const supabaseAnonKey = activeTarget === 'fallback' ? fallbackAnonKey : primaryAnonKey;

/** Base for hand-built edge function calls: `${functionsBase}/name`. */
export const functionsBase = `${supabaseUrl}/functions/v1`;

if (useFallback && !fallbackUsable) {
  console.warn(
    '[supabase] VITE_SUPABASE_USE_FALLBACK is set but no fallback is configured — using primary.',
  );
}

/**
 * Always log which project is live, in every environment.
 *
 * The rest of the debug logging below is DEV-only, but this one line is not:
 * after a migration, "which database is this build actually pointing at?" is
 * the first question anyone asks when something looks wrong, and the project
 * ref is not a secret.
 */
console.info(
  `[supabase] target=${activeTarget} project=${supabaseUrl.replace(/^https:\/\/([^.]+).*/, '$1') || 'NOT SET'}`,
);

// Debug: Log environment variables only in development
if (import.meta.env.DEV) {
  console.log('=== SUPABASE ENV DEBUG ===');
  console.log('VITE_SUPABASE_URL:', import.meta.env.VITE_SUPABASE_URL);
  console.log('VITE_SUPABASE_ANON_KEY:', import.meta.env.VITE_SUPABASE_ANON_KEY);
  console.log('supabaseUrl:', supabaseUrl);
  console.log('supabaseAnonKey:', supabaseAnonKey ? 'SET (length: ' + supabaseAnonKey.length + ')' : 'NOT SET');
  console.log('supabase client will be:', supabaseUrl && supabaseAnonKey ? 'CREATED' : 'NULL');
  console.log('=========================');
}

if (!supabaseUrl || !supabaseAnonKey) {
  if (import.meta.env.DEV) {
    console.error('Missing Supabase environment variables. Please check your .env file.');
    console.error('VITE_SUPABASE_URL:', supabaseUrl ? 'Set' : 'Missing');
    console.error('VITE_SUPABASE_ANON_KEY:', supabaseAnonKey ? 'Set' : 'Missing');
  }
}

// Database type definitions
export interface Database {
  public: {
    Functions: {
      save_visit_with_details: {
        Args: {
          p_visit_id: string | null;
          p_visit: Record<string, unknown>;
          p_details: Record<string, unknown>;
          p_request_id: string;
          p_expected_updated_at: string | null;
        };
        Returns: string;
      };
    };
    Tables: {
      roles: {
        Row: DatabaseRole;
        Insert: Omit<DatabaseRole, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabaseRole, 'id' | 'created_at'>>;
      };
      profiles: {
        Row: DatabaseProfile;
        Insert: Omit<DatabaseProfile, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseProfile, 'id' | 'created_at' | 'updated_at'>>;
      };
      patients: {
        refund_requests: {
          Row: DatabaseRefundRequest;
          Insert: Omit<DatabaseRefundRequest, 'id' | 'created_at' | 'updated_at'>;
          Update: Partial<Omit<DatabaseRefundRequest, 'id' | 'created_at' | 'updated_at'>>;
        };
        Row: DatabasePatient;
        Insert: Omit<DatabasePatient, 'id' | 'patient_number' | 'created_at' | 'last_visit'>;
        Update: Partial<Omit<DatabasePatient, 'id' | 'created_at' | 'last_visit'>>;
      };
      appointments: {
        Row: DatabaseAppointment;
        Insert: Omit<DatabaseAppointment, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseAppointment, 'id' | 'created_at' | 'updated_at'>>;
      };
      visits: {
        Row: DatabaseVisit;
        Insert: Omit<DatabaseVisit, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseVisit, 'id' | 'created_at' | 'updated_at'>>;
      };
      symptoms: {
        Row: DatabaseSymptom;
        Insert: Omit<DatabaseSymptom, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabaseSymptom, 'id' | 'created_at'>>;
      };
      diagnoses: {
        Row: DatabaseDiagnosis;
        Insert: Omit<DatabaseDiagnosis, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabaseDiagnosis, 'id' | 'created_at'>>;
      };
      prescriptions: {
        Row: DatabasePrescription;
        Insert: Omit<DatabasePrescription, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabasePrescription, 'id' | 'created_at'>>;
      };
      tests_ordered: {
        Row: DatabaseTestOrdered;
        Insert: Omit<DatabaseTestOrdered, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabaseTestOrdered, 'id' | 'created_at'>>;
      };
      test_results: {
        Row: DatabaseTestResult;
        Insert: Omit<DatabaseTestResult, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabaseTestResult, 'id' | 'created_at'>>;
      };
      bills: {
        Row: DatabaseBill;
        Insert: Omit<DatabaseBill, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseBill, 'id' | 'created_at' | 'updated_at'>>;
      };
      bill_items: {
        Row: DatabaseBillItem;
        Insert: Omit<DatabaseBillItem, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabaseBillItem, 'id' | 'created_at'>>;
      };
      payment_records: {
        Row: DatabasePaymentRecord;
        Insert: Omit<DatabasePaymentRecord, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabasePaymentRecord, 'id' | 'created_at'>>;
      };
      ocr_uploads: {
        Row: DatabaseOcrUpload;
        Insert: Omit<DatabaseOcrUpload, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabaseOcrUpload, 'id' | 'created_at'>>;
      };
      ocr_results: {
        Row: DatabaseOcrResult;
        Insert: Omit<DatabaseOcrResult, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabaseOcrResult, 'id' | 'created_at'>>;
      };
      clinic_settings: {
        Row: DatabaseClinicSetting;
        Insert: Omit<DatabaseClinicSetting, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseClinicSetting, 'id' | 'created_at' | 'updated_at'>>;
      };
      medicines_master: {
        Row: DatabaseMedicineMaster;
        Insert: Omit<DatabaseMedicineMaster, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseMedicineMaster, 'id' | 'created_at' | 'updated_at'>>;
      };
      medicine_generic_name_reviews: {
        Row: GenericNameReview;
        Insert: GenericNameReview;
        Update: Partial<GenericNameReview>;
      };
      tests_master: {
        Row: DatabaseTestMaster;
        Insert: Omit<DatabaseTestMaster, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseTestMaster, 'id' | 'created_at' | 'updated_at'>>;
      };
      suppliers: {
        Row: DatabaseSupplier;
        Insert: Omit<DatabaseSupplier, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseSupplier, 'id' | 'created_at' | 'updated_at'>>;
      };
      pharmacy_inward_receipts: {
        Row: DatabasePharmacyInwardReceipt;
        Insert: Omit<DatabasePharmacyInwardReceipt, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabasePharmacyInwardReceipt, 'id' | 'created_at' | 'updated_at'>>;
      };
      pharmacy_inward_items: {
        Row: DatabasePharmacyInwardItem;
        Insert: Omit<DatabasePharmacyInwardItem, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabasePharmacyInwardItem, 'id' | 'created_at'>>;
      };
      pharmacy_dispensed_items: {
        Row: DatabasePharmacyDispensedItem;
        Insert: Omit<DatabasePharmacyDispensedItem, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabasePharmacyDispensedItem, 'id' | 'created_at'>>;
      };
      stock_movement_log: {
        Row: DatabaseStockMovementLog;
        Insert: Omit<DatabaseStockMovementLog, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabaseStockMovementLog, 'id' | 'created_at'>>;
      };
      clinic_medicine_prices: {
        Row: DatabaseClinicMedicinePrice;
        Insert: Omit<DatabaseClinicMedicinePrice, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseClinicMedicinePrice, 'id' | 'created_at' | 'updated_at'>>;
      };
      clinic_test_prices: {
        Row: DatabaseClinicTestPrice;
        Insert: Omit<DatabaseClinicTestPrice, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseClinicTestPrice, 'id' | 'created_at' | 'updated_at'>>;
      };
      sent_messages_log: {
        Row: DatabaseSentMessageLog;
        Insert: Omit<DatabaseSentMessageLog, 'id' | 'created_at'>;
        Update: Partial<Omit<DatabaseSentMessageLog, 'id' | 'created_at'>>;
      };
      examination_templates: {
        Row: DatabaseExaminationTemplate;
        Insert: Omit<DatabaseExaminationTemplate, 'id' | 'created_at' | 'updated_at'>;
        Update: Partial<Omit<DatabaseExaminationTemplate, 'id' | 'created_at' | 'updated_at'>>;
      };
    };
  };
}

let supabase: ReturnType<typeof createClient<Database>> | null = null;

try {
  if (supabaseUrl && supabaseAnonKey) {
    supabase = createClient<Database>(supabaseUrl, supabaseAnonKey, {
      auth: {
        debug: import.meta.env.DEV,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      },
      global: {
        headers: {
          'X-Client-Info': 'opd-management-app'
        }
      }
    });
  } else {
    supabase = null;
  }
} catch (error) {
  if (import.meta.env.DEV) {
    console.error('Failed to initialize Supabase client:', error);
  }
  supabase = null;
}

export { supabase };

// Database interface definitions
export interface DatabaseRole {
  id: string;
  name: string;
  description?: string;
  permissions: string[];
  created_at: string;
}

export interface DatabaseProfile {
  id: string;
  user_id?: string;
  role_id: string;
  clinic_id?: string;
  name: string;
  email: string;
  phone?: string;
  specialization?: string;
  qualification?: string;
  registration_no?: string;
  role_name: string;
  permissions: string[];
  consultation_fee?: number;
  follow_up_fee?: number;
  emergency_fee?: number;
  is_active: boolean;
  is_open_for_consultation: boolean;
  doctor_availability?: {
    [key: string]: {
      isOpen: boolean;
      startTime: string;
      endTime: string;
      breakStart?: string;
      breakEnd?: string;
    };
  };
  created_at: string;
  updated_at: string;
}

export interface DatabasePatient {
  id: string;
  patient_number: string;
  name: string;
  phone: string;
  age: number | null;
  date_of_birth?: string | null;
  gender: 'male' | 'female' | 'other';
  address: string | null;
  emergency_contact: string | null;
  blood_group?: string;
  allergies?: string[];
  created_at: string;
  last_visit?: string;
  clinic_id?: string;
  // ABHA fields
  abha_number?: string;
  abha_address?: string;
  abha_linked_at?: string;
  abha_consent_given?: boolean;
  abha_consent_at?: string;
  mobile_verified?: boolean;
  is_hidden?: boolean;
  hidden_at?: string;
}

export interface DatabaseAppointment {
  id: string;
  patient_id: string;
  doctor_id: string;
  appointment_date: string;
  duration: number;
  status: 'Scheduled' | 'Confirmed' | 'Arrived' | 'In_Progress' | 'Completed' | 'Cancelled' | 'No_Show';
  appointment_type: 'Consultation' | 'Follow_Up' | 'Emergency' | 'Routine_Checkup';
  notes?: string;
  created_at: string;
  updated_at: string;
  clinic_id?: string;
  /** Who created it: front desk, a patient self-booking, or an external HIMS sync. */
  booking_source?: 'staff' | 'public' | 'hims';
  /** Opaque reference given to a self-booking patient. */
  public_ref?: string | null;
}

export interface DatabaseVisit {
  id: string;
  visit_type?: VisitType | null;
  pdf_url?: string | null;
  pdf_generated_at?: string | null;
  print_pdf_url?: string | null;
  print_pdf_generated_at?: string | null;
  compact_print_pdf_url?: string | null;
  patient_id: string;
  doctor_id: string | null;
  appointment_id?: string;
  date: string;
  chief_complaint?: string;
  vitals?: {
    temperature?: number;
    bloodPressure?: string;
    pulse?: number;
    weight?: number;
    height?: number;
    respiratoryRate?: number;
    oxygenSaturation?: number;
  };
  physical_examination?: {
    sections?: Array<{
      id: string;
      title: string;
      fields: Array<{
        key: string;
        label: string;
        type: 'text' | 'select' | 'toggle' | 'textarea';
        value: string | boolean;
        options?: string[];
        placeholder?: string;
      }>;
    }>;
    aiGenerated?: boolean;
    specialization?: string;
    generatedAt?: string;
  };
  advice?: string[];
  follow_up_date?: string;
  doctor_notes?: string;
  case_image_url?: string;
  created_at: string;
  updated_at: string;
  clinic_id?: string;
  clinic_settings?: any; // For joins
}

export interface DatabaseSymptom {
  id: string;
  visit_id: string;
  name: string;
  severity?: 'mild' | 'moderate' | 'severe';
  duration?: string;
  notes?: string;
  created_at: string;
}

export interface DatabaseDiagnosis {
  id: string;
  visit_id: string;
  name: string;
  icd10_code?: string;
  is_primary: boolean;
  notes?: string;
  created_at: string;
}

export interface DatabasePrescription {
  id: string;
  visit_id: string;
  medicine: string;
  dosage: string;
  frequency: string;
  duration: string;
  instructions: string;
  quantity?: number;
  refills?: number;
  route?: string | null;
  created_at: string;
}

export interface DatabaseTestOrdered {
  id: string;
  visit_id: string;
  test_id?: string | null;
  testName: string;
  test_type: 'lab' | 'radiology' | 'procedure' | 'other';
  instructions?: string;
  urgency: 'routine' | 'urgent' | 'stat';
  status: 'ordered' | 'sample_collected' | 'in_progress' | 'completed' | 'cancelled';
  ordered_date: string;
  expected_date?: string;
  created_at: string;
}

export interface DatabaseTestResult {
  id: string;
  test_ordered_id: string;
  visit_id: string;
  result: string;
  normal_range?: string;
  is_abnormal: boolean;
  result_date: string;
  report_url?: string;
  notes?: string;
  created_at: string;
}

export interface DatabaseBill {
  id: string;
  visit_id: string | null;
  patient_id: string;
  bill_number: string;
  total_amount: number;
  paid_amount: number;
  balance_amount: number;
  status: 'pending' | 'partial' | 'paid' | 'overdue' | 'cancelled';
  payment_method?: 'cash' | 'card' | 'upi' | 'cheque' | 'net_banking' | 'wallet' | 'online';
  bill_date: string;
  due_date?: string;
  notes?: string;
  bill_type?: 'opd' | 'pharmacy' | 'ipd';
  overall_discount_type?: 'percent' | 'amount';
  overall_discount_value?: number;
  overall_discount_amount?: number;
  taxable_amount?: number;
  discount_amount?: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
  round_off?: number;
  total_refunded_amount: number;
  refund_status: 'not_requested' | 'pending' | 'partial' | 'refunded';
  last_refund_at?: string;
  cancelled_at?: string;
  cancelled_by?: string;
  cancellation_reason?: string;
  refund_notes?: string;
  pdf_url?: string; // URL to stored PDF in Supabase Storage
  created_at: string;
  updated_at: string;
  clinic_id?: string;
}

export interface DatabaseBillItem {
  id: string;
  bill_id: string;
  item_type: 'consultation' | 'procedure' | 'medicine' | 'test' | 'other';
  item_name: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  discount?: number;
  discount_type?: 'percent' | 'amount' | null;
  overall_discount_amount?: number;
  sale_discount_percent?: number | null;
  tax?: number;
  refunded_quantity?: number;
  refunded_amount?: number;
  last_refund_reason?: string;
  created_at: string;
  clinic_id?: string;
  medicine_id?: string | null;
  batch_id?: string | null;
  batch_number?: string | null;
  expiry_date?: string | null;
  hsn_code?: string | null;
  gst_rate?: number;
  mrp?: number | null;
  /** Pack size at the time of billing. */
  pack_size?: number;
  /** Quantity as printed on the invoice, in billed_unit. */
  billed_quantity?: number | null;
  /** Unit that billed_quantity and unit_price are both in. */
  billed_unit?: string | null;
  taxable_amount?: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
}

export interface DatabasePaymentRecord {
  id: string;
  bill_id: string;
  payment_date: string;
  payment_method: 'cash' | 'card' | 'upi' | 'cheque' | 'net_banking' | 'wallet';
  amount: number;
  card_reference?: string;
  cheque_number?: string;
  bank_name?: string;
  notes?: string;
  received_by: string;
  clinic_id: string;
  record_type: 'payment' | 'refund' | 'adjustment';
  refund_request_id?: string;
  reason?: string;
  approved_by?: string;
  created_at: string;
}

export interface DatabaseRefundRequest {
  id: string;
  bill_id: string;
  patient_id: string;
  clinic_id: string;
  source_type: 'bill' | 'pharmacy_dispense';
  total_amount: number;
  refund_method?: 'cash' | 'card' | 'upi' | 'cheque' | 'net_banking' | 'wallet';
  reason?: string;
  status: 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'paid' | 'cancelled';
  initiated_by?: string;
  approved_by?: string;
  approved_at?: string;
  paid_at?: string;
  metadata?: Record<string, any>;
  inventory_actions?: Record<string, any>;
  created_at: string;
  updated_at: string;
}

export interface DatabaseOcrUpload {
  id: string;
  file_name: string;
  file_url: string;
  file_size: number;
  mime_type: string;
  uploaded_by: string;
  status: 'uploaded' | 'processing' | 'completed' | 'failed';
  created_at: string;
  processed_at?: string;
}

export interface DatabaseOcrResult {
  id: string;
  ocr_upload_id: string;
  raw_text: string;
  cleaned_medical_text?: string;
  extracted_data: {
    symptoms: string[];
    vitals: {
      temperature?: string;
      bloodPressure?: string;
      pulse?: string;
      weight?: string;
      height?: string;
      respiratoryRate?: string;
      oxygenSaturation?: string;
    };
    diagnoses: string[];
    prescriptions: Array<{
      medicine: string;
      dosage: string;
      frequency: string;
      duration: string;
      instructions: string;
    }>;
    testsOrdered: string[];
    advice: string[];
    chiefComplaint?: string;
    doctorNotes?: string;
  };
  confidence: number;
  processing_time: number;
  created_at: string;
  validation_report?: any;
}

export interface DatabaseClinicSetting {
  id: string;
  clinic_name: string;
  address: string;
  phone: string;
  email?: string;
  website?: string;
  logo_url?: string;
  registration_number?: string;
  tax_id?: string;
  gstin?: string | null;
  gst_state_code?: string | null;
  drug_license_number?: string | null;
  pharmacy_gst_scheme?: 'regular' | 'composition';
  pharmacy_prices_include_gst?: boolean;
  pharmacy_invoice_prefix?: string;
  consultation_fee: number;
  follow_up_fee: number;
  emergency_fee: number;
  appointment_duration: number;
  working_hours: {
    [key: string]: {
      isOpen: boolean;
      startTime: string;
      endTime: string;
      breakStart?: string;
      breakEnd?: string;
    };
  };
  currency: string;
  timezone: string;
  created_at: string;
  updated_at: string;
  blueticks_api_key?: string;
  enable_manual_whatsapp_send?: boolean;
  enable_blueticks_api_send?: boolean;
  enable_ai_review_suggestion?: boolean;
  enable_simple_thank_you?: boolean;
  enable_ai_thank_you?: boolean;
  enable_gmb_link_only?: boolean;
  gmb_link?: string;
  whatsapp_shared_session_user_id?: string | null;
  clinic_tier?: 'basic' | 'silver' | 'gold';
  ipd_enabled?: boolean;
  waiting_sequence_enabled?: boolean;
  save_voice_recordings?: boolean;
  lab_test_integration_enabled?: boolean;
  lims_api_url?: string;
  lims_api_key?: string;
  prescription_frequencies?: Array<{ code: string; label: string; timesPerDay: number | null }>;
  appointment_types?: Array<{ id: string; label: string; duration: number; color: string; feeType?: string; customFee?: number; fee?: number }>;
  whatsapp_templates?: Record<string, string>;
  pdf_header_url?: string;
  pdf_footer_url?: string;
  pdf_margins?: string;
  pdf_print_margins?: string;
  invoice_paper_size?: 'A4' | 'A5';
  invoice_margins?: string;
  pdf_letterhead_mode?: 'bands' | 'full';
  pdf_letterhead_url?: string;
  pdf_letterhead_spacing?: { top: number; bottom: number; left: number; right: number };
  pdf_print_branding?: boolean;
  // Public self-booking
  public_slug?: string | null;
  public_booking_enabled?: boolean;
  appointment_config?: PublicBookingPolicy | null;
  // ABDM identity. These mirror what ABDM/HFR holds for this facility — they
  // are ABDM's values, not ours, so they are displayed and never edited here.
  hfr_facility_id?: string | null;
  abdm_hip_id?: string | null;
  abdm_hip_name?: string | null;
  abdm_counter_code?: string | null;
}

export interface DatabaseMedicineMaster {
  id: string;
  name: string;
  generic_name?: string;
  brand_name?: string;
  category: string;
  dosage_form: string;
  strength?: string;
  manufacturer?: string;
  description?: string;
  side_effects?: string[];
  contraindications?: string[];
  current_stock: number;
  reorder_level: number;
  batch_number?: string;
  expiry_date?: string;
  rack_location?: string | null;
  barcode?: string | null;
  is_chronic?: boolean;
  is_nrx?: boolean;
  is_schedule_h1?: boolean;
  hsn_code?: string | null;
  gst_rate?: number;
  /** Dispense units in one stocked unit: 10 for a strip of 10 tablets. */
  pack_size?: number;
  /** Label of the stocked, priced unit: Strip, Bottle, Vial. */
  stock_unit?: string | null;
  /** Label of the unit handed over the counter: Tablet, ml. */
  dispense_unit?: string | null;
  /** False when the pack may only leave whole. */
  allow_loose_sale?: boolean;
  clinic_id: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DatabaseTestMaster {
  id: string;
  name: string;
  category: string;
  type: 'lab' | 'radiology' | 'procedure' | 'other';
  normal_range?: string;
  units?: string;
  description?: string;
  preparation_instructions?: string;
  clinic_id?: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DatabaseSupplier {
  id: string;
  name: string;
  contact_person?: string;
  phone?: string;
  email?: string;
  address?: string;
  gstin?: string | null;
  state_code?: string | null;
  drug_license_number?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DatabasePharmacyInwardReceipt {
  id: string;
  supplier_id?: string;
  invoice_number?: string;
  receipt_date: string;
  total_amount: number;
  uploaded_by: string;
  invoice_file_url?: string;
  status: 'uploaded' | 'processing' | 'completed' | 'failed';
  remarks?: string;
  supplier_invoice_date?: string | null;
  is_interstate?: boolean;
  taxable_amount?: number;
  discount_amount?: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
  round_off?: number;
  grand_total?: number;
  created_at: string;
  clinic_id?: string;
  updated_at: string;
}

export interface DatabasePharmacyInwardItem {
  effective_unit_cost?: number;
  id: string;
  receipt_id: string;
  medicine_id: string;
  quantity: number;
  unit_cost_price: number;
  total_cost_price: number;
  batch_number?: string;
  expiry_date?: string;
  batch_id?: string | null;
  /** Dispense units in one purchased pack, from the distributor invoice. */
  pack_size?: number | null;
  hsn_code?: string | null;
  gst_rate?: number;
  mrp?: number | null;
  discount_percent?: number;
  discount_amount?: number;
  free_quantity?: number;
  taxable_amount?: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
  line_total?: number;
  clinic_id?: string;
  created_at: string;
}

export interface DatabasePharmacyDispensedItem {
  id: string;
  visit_id: string;
  prescription_id?: string;
  medicine_id: string;
  quantity: number;
  dispensed_by: string;
  dispense_date: string;
  selling_price_at_dispense?: number;
  total_selling_price?: number;
  batch_number?: string;
  batch_id?: string | null;
  bill_id?: string | null;
  hsn_code?: string | null;
  gst_rate?: number;
  mrp?: number | null;
  discount_amount?: number;
  taxable_amount?: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
  refunded_quantity?: number;
  refund_request_id?: string | null;
  /** Pack size at the time of the sale, so an old row still reads correctly. */
  pack_size?: number;
  /** Quantity as charged, in billed_unit (5 tablets, or 2 strips). */
  billed_quantity?: number | null;
  /** Unit that billed_quantity and selling_price_at_dispense are both in. */
  billed_unit?: string | null;
  clinic_id?: string;
  created_at: string;
}

export interface DatabaseMedicineBatch {
  effective_cost?: number;
  id: string;
  clinic_id: string;
  medicine_id: string;
  batch_number: string;
  expiry_date?: string | null;
  mrp?: number | null;
  purchase_rate?: number | null;
  quantity: number;
  supplier_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DatabasePharmacyDebitNote {
  credit_type?: 'gst_credit' | 'commercial_credit' | 'stock_only';
  credit_reference?: string | null;
  credit_date?: string | null;
  id: string;
  clinic_id: string;
  supplier_id: string;
  debit_note_number: string;
  note_date: string;
  against_receipt_id?: string | null;
  reason?: string | null;
  is_interstate: boolean;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  round_off: number;
  grand_total: number;
  created_by?: string | null;
  created_at: string;
}

export interface DatabasePharmacyDebitNoteItem {
  inward_item_id?: string | null;
  paid_quantity?: number;
  free_quantity?: number;
  credit_amount?: number;
  id: string;
  clinic_id: string;
  debit_note_id: string;
  medicine_id: string;
  batch_id?: string | null;
  batch_number?: string | null;
  quantity: number;
  unit_rate: number;
  hsn_code?: string | null;
  gst_rate: number;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  line_total: number;
  created_at: string;
}

export interface DatabaseStockMovementLog {
  id: string;
  medicine_id: string;
  movement_type: 'inward' | 'outward' | 'adjustment' | 'return';
  quantity_change: number;
  new_stock_level: number;
  reference_id?: string;
  reference_type?: string;
  moved_by: string;
  movement_date: string;
  clinic_id: string;
  remarks?: string;
  created_at: string;
}

export interface DatabaseClinicMedicinePrice {
  id: string;
  clinic_id: string;
  medicine_id: string;
  selling_price: number;
  cost_price: number;
  created_at: string;
  updated_at: string;
}

export interface DatabaseClinicTestPrice {
  id: string;
  refunded_quantity?: number;
  refund_request_id?: string;
  clinic_id: string;
  test_id: string;
  price: number;
  cost: number;
  created_at: string;
  updated_at: string;
}

export interface DatabaseSentMessageLog {
  id: string;
  patient_id: string;
  visit_id?: string;
  message_type: string;
  sent_at: string;
  message_content: string;
  status: 'sent' | 'failed' | 'pending';
  delivery_method: 'manual_whatsapp' | 'blueticks_api';
  error_details?: string;
  sent_by?: string;
  created_at: string;
}

export interface DatabaseExaminationTemplate {
  id: string;
  clinic_id: string;
  name: string;
  description?: string;
  specialization?: string;
  template_data: {
    sections: Array<{
      id: string;
      title: string;
      fields: Array<{
        key: string;
        label: string;
        type: 'text' | 'select' | 'toggle' | 'textarea';
        value: string | boolean;
        options?: string[];
        placeholder?: string;
      }>;
    }>;
  };
  is_active: boolean;
  usage_count: number;
  created_by?: string;
  created_at: string;
  updated_at: string;
}
