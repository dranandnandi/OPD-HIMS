/**
 * Public self-booking policy, stored in clinic_settings.appointment_config.
 * Absent keys fall back to defaults inside the `public-booking` edge function,
 * so a null or empty config is valid and means "use sensible defaults".
 */
export interface PublicBookingPolicy {
  /** Earliest bookable slot, in hours from now. */
  leadTimeHours?: number;
  /** How many days ahead the public date strip runs. */
  horizonDays?: number;
  /** Bookings allowed per phone number per rolling day. */
  maxPerPhonePerDay?: number;
  /** true = land as 'Confirmed'; false = 'Scheduled' for reception to vet. */
  autoConfirm?: boolean;
  /** Appointment type labels the public may book. null/absent = all of them. */
  allowedTypeLabels?: string[] | null;
  /** Clinic-local "YYYY-MM-DD" dates that take no bookings. */
  blackoutDates?: string[];
  /** Free text shown at the top of the public page. */
  noticeText?: string;
  /**
   * Regional language shown alongside English on the public page, e.g. 'hi'.
   * '' / absent = English only. Codes come from REGIONAL_LANGUAGES in
   * components/PublicBooking/i18n.ts.
   */
  language?: string;
}

export interface Patient {
  id: string;
  patientNumber?: string;
  patient_number?: string;
  name: string;
  phone: string;
  age: number | null;
  date_of_birth?: string | null;
  gender: 'male' | 'female' | 'other';
  address: string | null;
  emergency_contact?: string;
  blood_group?: string;
  allergies?: string[];
  referred_by?: string;
  /** Notes carried over from the clinic's pre-app register (e.g. old diagnosis). */
  old_record_notes?: string | null;
  createdAt: Date;
  lastVisit?: Date;
  // ABHA (Ayushman Bharat Health Account) fields — ABDM compliance
  abha_number?: string;
  abha_address?: string;
  abha_linked_at?: Date;
  abha_consent_given?: boolean;
  mobile_verified?: boolean;
  is_hidden?: boolean;
  hidden_at?: Date;
}

export interface ABHAProfile {
  abhaNumber: string;
  abhaAddress: string;
  name: string;
  gender: string;
  dob: string;
  mobile: string;
}

export * from './whatsapp';

export interface Role {
  id: string;
  name: string;
  description?: string;
  permissions: string[];
  createdAt: Date;
}

export interface Profile {
  id: string;
  userId?: string;
  roleId: string; // Keep for reference to roles table
  clinicId?: string;
  name: string;
  email: string;
  phone?: string;
  specialization?: string;
  qualification?: string;
  registrationNo?: string;
  roleName: string; // Denormalized from roles table
  permissions: string[]; // Denormalized from roles table
  consultationFee?: number;
  followUpFee?: number;
  emergencyFee?: number;
  isActive: boolean;
  isOpenForConsultation: boolean;
  doctorAvailability?: {
    [key: string]: {
      isOpen: boolean;
      startTime: string;
      endTime: string;
      breakStart?: string;
      breakEnd?: string;
    };
  };
  createdAt: Date;
  updatedAt: Date;
  role?: Role; // Only populated when explicitly joined
  clinic?: ClinicSetting;
}

export interface Appointment {
  id: string;
  patientId: string;
  doctorId: string;
  appointmentDate: Date;
  duration: number;
  status: 'Scheduled' | 'Confirmed' | 'Arrived' | 'In_Progress' | 'Completed' | 'Cancelled' | 'No_Show';
  appointmentType: 'Consultation' | 'Follow_Up' | 'Emergency' | 'Routine_Checkup';
  notes?: string;
  waitingConditionType?: string;
  /** Defaults to 'staff'; 'public' means the patient booked it themselves. */
  bookingSource?: 'staff' | 'public' | 'hims';
  createdAt: Date;
  updatedAt: Date;
  patient?: Patient;
  doctor?: Profile;
}

// Physical Examination Types
export interface ExaminationField {
  key: string;
  label: string;
  type: 'text' | 'select' | 'toggle' | 'textarea';
  value: string | boolean;
  options?: string[];
  placeholder?: string;
}

export interface ExaminationSection {
  id: string;
  title: string;
  fields: ExaminationField[];
}

export interface PhysicalExamination {
  sections: ExaminationSection[];
  aiGenerated?: boolean;
  specialization?: string;
  generatedAt?: Date;
  templateId?: string;
  templateName?: string;
}

// Examination Template (clinic-level reusable templates)
export interface ExaminationTemplate {
  id: string;
  clinicId: string;
  name: string;
  description?: string;
  specialization?: string;
  templateData: {
    sections: ExaminationSection[];
  };
  isActive: boolean;
  usageCount: number;
  createdBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

// Voice Transcript Types
export interface VoiceTranscript {
  id: string;
  visitId: string;
  transcript: string;
  extractedData?: {
    symptoms?: Array<{
      name: string;
      location?: string | null;
      duration?: string | null;
      severity?: 'mild' | 'moderate' | 'severe' | null;
      pattern?: string | null;
      character?: string | null;
      associatedSymptoms?: string[] | null;
      aggravatingFactors?: string | null;
      relievingFactors?: string | null;
    }>;
    vitals?: {
      temperature?: string | null;
      bloodPressure?: string | null;
      pulse?: string | null;
      weight?: string | null;
      height?: string | null;
      oxygenSaturation?: string | null;
      respiratoryRate?: string | null;
    };
    /**
     * Findings keyed by examination section id → field key, matching the
     * template the doctor loaded (or the standard OPD schema when none is).
     * Legacy flat shapes ({ general: "…" }) are still accepted by the mapper.
     */
    examination?: Record<string, unknown>;
    diagnoses?: Array<{
      name: string;
      icd10Code?: string | null;
      isPrimary?: boolean;
      notes?: string | null;
    } | string>;
    prescriptions?: Array<{
      medicine: string;
      dosage?: string | null;
      frequency?: string | null;
      duration?: string | null;
      instructions?: string | null;
      route?: string | null;
    }>;
    testsOrdered?: Array<{
      testName: string;
      testType?: 'lab' | 'imaging' | 'procedure';
      urgency?: 'routine' | 'urgent';
      instructions?: string | null;
    }>;
    advice?: string[];
    followUp?: {
      duration?: string | null;
      instructions?: string | null;
      warningSignsToWatch?: string[] | null;
    };
    chiefComplaint?: string | null;
    /** History, allergies, counselling — clinically relevant but not a structured field. */
    doctorNotes?: string | null;
    /** Anything the AI could not place; the mapper parks these in Doctor Notes. */
    unmappedFindings?: Array<{ label: string; value: string }>;
    suggestedDiagnoses?: Array<{
      name: string;
      likelihood?: 'high' | 'medium' | 'low' | string | null;
      reasoning?: string | null;
    }>;
  };
  suggestedDiagnoses?: Array<{
    name: string;
    likelihood?: 'high' | 'medium' | 'low';
    reasoning?: string;
  }>;
  chiefComplaint?: string;
  confidence?: {
    transcription?: number;
    extraction?: number;
  };
  syncStatus: 'pending' | 'synced' | 'failed';
  deviceId?: string;
  createdAt: Date;
  syncedAt?: Date;
}

export interface VisitImage {
  id: string;
  url: string;
  /** Clinical category. 'video', 'voice_note' and 'document' cover non-image attachments. */
  imageType: 'case_paper' | 'lab_report' | 'clinical_photo' | 'xray' | 'video' | 'voice_note' | 'document' | 'other';
  label?: string;
  context?: string;       // Doctor's specific focus for AI e.g. "Check for cartilage destruction"
  aiAnalysis?: string;
  mimeType?: string;      // Recorded on upload so videos/PDFs render with the right player
  fileSize?: number;      // Bytes, for display only
  durationSeconds?: number; // Audio/video length, for display only
  uploadedAt: string;
  /** Original file retained when a clinic letterhead copy replaces this tile. */
  reportSource?: Pick<VisitImage, 'url' | 'mimeType' | 'imageType' | 'label' | 'fileSize'>;
  performingLab?: string;
  reportGeneratedAt?: string;
}

export type VisitType = 'new' | 'follow_up' | 'emergency';

export interface Visit {
  /** Exact database timestamp for detecting a stale edit without losing precision. */
  saveVersion?: string;
  id: string;
  patientId: string;
  doctorId: string | null;
  appointmentId?: string;
  /** Null/absent means a historical visit has not been classified. */
  visitType?: VisitType | null;
  date: Date;
  chiefComplaint: string;
  symptoms: Symptom[];
  vitals: {
    temperature?: number;
    bloodPressure?: string;
    pulse?: number;
    weight?: number;
    height?: number;
    respiratoryRate?: number;
    oxygenSaturation?: number;
  };
  physicalExamination?: PhysicalExamination;
  diagnoses: Diagnosis[];
  prescriptions: Prescription[];
  testsOrdered: TestOrdered[];
  testResults: TestResult[];
  advice: string[];
  adviceLanguage?: string;
  adviceRegional?: string;
  followUpDate?: Date;
  doctorNotes: string;
  caseImageUrl?: string;
  visitImages?: VisitImage[];
  pdf_url?: string; // URL to the stored display PDF in Supabase Storage
  pdf_generated_at?: Date; // Timestamp of display PDF generation
  print_pdf_url?: string; // URL to grayscale print version for letterhead
  print_pdf_generated_at?: Date; // Timestamp of print PDF generation
  compact_print_pdf_url?: string; // URL to compact 1-page print version
  createdAt: Date;
  updatedAt: Date;
  patient?: Patient;
  doctor?: Profile;
}

export interface Symptom {
  id: string;
  visitId: string;
  name: string;
  severity?: 'mild' | 'moderate' | 'severe';
  duration?: string;
  notes?: string;
  createdAt: Date;
}

export interface Diagnosis {
  id: string;
  visitId: string;
  name: string;
  icd10Code?: string;
  isPrimary: boolean;
  notes?: string;
  createdAt: Date;
}

export interface Prescription {
  id: string;
  visitId: string;
  medicineId?: string;
  medicine: string;
  dosage: string;
  frequency: string;
  duration: string;
  instructions: string;
  quantity?: number;
  refills?: number;
  route?: string;
  createdAt: Date;
}

export interface TestOrdered {
  id: string;
  visitId: string;
  testId?: string;
  testName: string;
  testType: 'lab' | 'radiology' | 'procedure' | 'other';
  instructions?: string;
  urgency: 'routine' | 'urgent' | 'stat';
  status: 'ordered' | 'sample_collected' | 'in_progress' | 'completed' | 'cancelled';
  orderedDate: Date;
  expectedDate?: Date;
  createdAt: Date;
}

export interface TestResult {
  id: string;
  testOrderedId: string;
  visitId: string;
  result: string;
  normalRange?: string;
  isAbnormal: boolean;
  resultDate: Date;
  reportUrl?: string;
  notes?: string;
  createdAt: Date;
  testOrdered?: TestOrdered;
}

export type PaymentRecordType = 'payment' | 'refund' | 'adjustment';

export interface PaymentRecord {
  id: string;
  billId: string;
  paymentDate: Date;
  paymentMethod: 'cash' | 'card' | 'upi' | 'cheque' | 'net_banking' | 'wallet';
  amount: number;
  cardReference?: string;
  chequeNumber?: string;
  bankName?: string;
  notes?: string;
  receivedBy: string;
  receivedByProfile?: Profile;
  recordType: PaymentRecordType;
  refundRequestId?: string;
  reason?: string;
  approvedBy?: string;
  createdAt: Date;
}

export type BillType = 'opd' | 'pharmacy' | 'ipd';

export interface Bill {
  /** Exact database timestamp for conditional PDF cache writes. */
  sourceUpdatedAt?: string;
  id: string;
  visitId: string | null;
  patientId: string;
  billNumber: string;
  totalAmount: number;
  paidAmount: number;
  balanceAmount: number;
  paymentStatus: 'pending' | 'partial' | 'paid' | 'overdue' | 'cancelled';
  // 'online' is legacy data only — payment_records' CHECK constraint rejects it
  paymentMethod?: 'cash' | 'card' | 'upi' | 'cheque' | 'net_banking' | 'wallet' | 'online';
  billDate: Date;
  dueDate?: Date;
  notes?: string;
  totalRefundedAmount: number;
  refundStatus: 'not_requested' | 'pending' | 'partial' | 'refunded';
  lastRefundAt?: Date;
  refundNotes?: string;
  cancelledAt?: Date;
  cancelledBy?: string;
  cancellationReason?: string;
  pdfUrl?: string; // URL to the stored display PDF in Supabase Storage
  printPdfUrl?: string; // URL to grayscale print version for letterhead
  /** 'opd' (default consultation bill), 'pharmacy' (GST tax invoice), 'ipd' */
  billType?: BillType;
  overallDiscountType?: 'percent' | 'amount';
  overallDiscountValue?: number;
  overallDiscountAmount?: number;
  taxableAmount?: number;
  discountAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  roundOff?: number;
  createdAt: Date;
  updatedAt: Date;
  billItems: BillItem[];
  paymentRecords?: PaymentRecord[];
  refundRequests?: RefundRequest[];
  patient?: Patient;
  visit?: Visit;
}

/** One person's takings over the counter for a day. Refunds are negative. */
export interface CollectorCollectionRow {
  userId: string | null;
  userName: string;
  gross: number;
  refunds: number;
  net: number;
  count: number;
  byMethod: { [method: string]: number };
}

export interface DailyPaymentSummary {
  date: Date;
  // Method totals are net of refunds taken back through that same method.
  cash: number;
  card: number;
  upi: number;
  cheque: number;
  net_banking: number;
  wallet: number;
  /** Collections before refunds. */
  gross: number;
  /** Refunds paid out, carried as a negative number. */
  refunds: number;
  /** gross + refunds - what the clinic actually holds for the day. */
  total: number;
  transactionCount: number;
  refundCount: number;
  paymentBreakdown: {
    method: string;
    amount: number;
    count: number;
  }[];
  collectorBreakdown: CollectorCollectionRow[];
}

export interface EnhancedDailyReport {
  date: Date;
  /** Collections before refunds. */
  gross: number;
  /** Refunds paid out, carried as a negative number. */
  refunds: number;
  /** gross + refunds. */
  totalCollection: number;
  transactionCount: number;
  refundCount: number;
  averageTransactionValue: number;
  /** Open balance across all bills as at now - a position, not a daily flow. */
  outstandingBalance: number;

  // Payment method breakdown, net of refunds through the same method
  paymentMethods: {
    method: string;
    amount: number;
    count: number;
    percentage: number;
  }[];

  // Who took the money
  collectorBreakdown: CollectorCollectionRow[];

  // Category mix of the bills collected against today, each bill counted once
  serviceCategories: {
    category: 'consultation' | 'procedure' | 'medicine' | 'test' | 'other';
    amount: number;
    count: number;
    percentage: number;
  }[];

  // Peak hours analysis
  peakHours: {
    hour: number;
    amount: number;
    count: number;
  }[];

  // Daily trend
  hourlyBreakdown: {
    hour: string;
    amount: number;
    transactions: number;
  }[];
}

export interface BillItem {
  id: string;
  billId: string;
  itemType: 'consultation' | 'procedure' | 'medicine' | 'test' | 'other';
  itemName: string;
  /** Stocked units; fractional on a loose pharmacy sale (0.5 of a strip). */
  quantity: number;
  /** Pack size at the time of billing. */
  packSize?: number;
  /** Quantity as printed on the invoice, in billedUnit. */
  billedQuantity?: number;
  /** Unit that billedQuantity and unitPrice are both in. */
  billedUnit?: string;
  /** Rate per billed unit (per tablet on a loose sale, per pack otherwise). */
  unitPrice: number;
  totalPrice: number;
  discount?: number;
  /** OPD: discount is the selected value. Pharmacy: discount is always rupees. */
  discountType?: 'percent' | 'amount';
  /** Share of the overall discount, already included in totalPrice. */
  overallDiscountAmount?: number;
  /** Explicit customer sale percentage; absent on legacy amount-only invoices. */
  saleDiscountPercent?: number;
  tax?: number;
  refundedQuantity?: number;
  refundedAmount?: number;
  lastRefundReason?: string;
  createdAt: Date;
  // Pharmacy / GST line detail (populated on pharmacy bills)
  medicineId?: string;
  batchId?: string;
  batchNumber?: string;
  expiryDate?: Date;
  hsnCode?: string;
  gstRate?: number;
  mrp?: number;
  taxableAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
}

export interface RefundRequest {
  id: string;
  billId: string;
  patientId: string;
  clinicId: string;
  sourceType: 'bill' | 'pharmacy_dispense';
  totalAmount: number;
  refundMethod?: 'cash' | 'card' | 'upi' | 'cheque' | 'net_banking' | 'wallet';
  reason?: string;
  status: 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'paid' | 'cancelled';
  initiatedBy?: string;
  approvedBy?: string;
  approvedAt?: Date;
  paidAt?: Date;
  metadata?: Record<string, any>;
  inventoryActions?: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

export interface OcrUpload {
  id: string;
  fileName: string;
  fileUrl: string;
  fileSize: number;
  mimeType: string;
  uploadedBy: string;
  status: 'uploaded' | 'processing' | 'completed' | 'failed';
  createdAt: Date;
  processedAt?: Date;
}

export interface OCRValidationReport {
  isValid: boolean;
  missingFields: string[];
  errors: string[];
  recommendations: string[];
  qualityScore: number;
  completenessScore: number;
  accuracyScore: number;
  details: {
    symptomsValidation: { found: number; issues: string[] };
    vitalsValidation: { found: number; issues: string[] };
    diagnosesValidation: { found: number; issues: string[] };
    prescriptionsValidation: { found: number; issues: string[] };
    adviceValidation: { found: number; issues: string[] };
  };
}

export interface OcrResult {
  id: string;
  ocrUploadId: string;
  rawText: string;
  cleanedMedicalText?: string;
  extractedData: {
    symptoms: Array<Omit<Symptom, 'id' | 'visitId' | 'createdAt'>>;
    vitals: {
      temperature?: string;
      bloodPressure?: string;
      pulse?: string;
      weight?: string;
      height?: string;
      respiratoryRate?: string;
      oxygenSaturation?: string;
    };
    /** Findings keyed by examination section id → field key. */
    examination?: Record<string, unknown>;
    diagnoses: Array<Omit<Diagnosis, 'id' | 'visitId' | 'createdAt'>>;
    prescriptions: Array<Omit<Prescription, 'id' | 'visitId' | 'createdAt'>>;
    testsOrdered: Array<Omit<TestOrdered, 'id' | 'visitId' | 'createdAt'>>;
    advice: string[];
    followUp?: {
      duration?: string | null;
      instructions?: string | null;
      warningSignsToWatch?: string[] | null;
    } | null;
    chiefComplaint?: string;
    doctorNotes?: string;
    /** Clinically relevant content that matched no structured field — goes to Doctor Notes. */
    unmappedFindings?: Array<{ label: string; value: string }>;
  };
  confidence: number;
  processingTime: number;
  createdAt: Date;
  validationReport?: OCRValidationReport;
  /** The stored case-paper file the extraction came from, so it can be attached to the visit. */
  sourceFile?: {
    url: string;
    name: string;
    mimeType?: string;
    size?: number;
  };
}

// How generated PDFs are branded.
//   'bands' — separate header + footer images placed in PDF.co's header/footer
//             bands, with API margins reserving room for them (the default).
//   'full'  — one A4 letterhead image painted full-bleed behind every page.
// The two are mutually exclusive; see supabase/functions/generate-pdf-from-html.
export type PdfLetterheadMode = 'bands' | 'full';

// Content inset in px for full letterhead mode. top/bottom become repeating
// page spacers, left/right become CSS padding.
export interface PdfLetterheadSpacing {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface ClinicSetting {
  id: string;
  clinicName: string;
  address: string;
  phone: string;
  email?: string;
  website?: string;
  logoUrl?: string;
  registrationNumber?: string;
  taxId?: string;
  // GST identity for the pharmacy tax invoice and reports
  gstin?: string;
  gstStateCode?: string;
  drugLicenseNumber?: string;
  pharmacyGstScheme?: 'regular' | 'composition';
  /** Selling prices (MRP) already include GST; tax is backed out. Default true. */
  pharmacyPricesIncludeGst?: boolean;
  /** Prefix of the pharmacy invoice series, e.g. 'PH' -> PH/26-27/00001 */
  pharmacyInvoicePrefix?: string;
  consultationFee: number;
  followUpFee: number;
  emergencyFee: number;
  appointmentDuration: number;
  workingHours: {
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
  createdAt: Date;
  updatedAt: Date;
  blueticksApiKey?: string;
  // PDF Settings
  pdfHeaderUrl?: string;
  pdfFooterUrl?: string;
  pdfMargins?: string;
  pdfPrintMargins?: string;
  invoicePaperSize?: 'A4' | 'A5';
  invoiceMargins?: string;
  // Full-page letterhead (alternative to the header/footer band images above)
  pdfLetterheadMode?: PdfLetterheadMode;
  pdfLetterheadUrl?: string;
  pdfLetterheadSpacing?: PdfLetterheadSpacing;
  // Print / compact-print copies carry no branding by default (they target
  // pre-printed letterhead paper). Opt in to get it in black and white.
  pdfPrintBranding?: boolean;
  // WhatsApp and AI Review Settings
  enableManualWhatsappSend?: boolean;
  enableBlueticksApiSend?: boolean;
  enableAiReviewSuggestion?: boolean;
  enableSimpleThankYou?: boolean;
  enableAiThankYou?: boolean;
  enableGmbLinkOnly?: boolean;
  gmbLink?: string;
  // WhatsApp Shared Session
  whatsappSharedSessionUserId?: string | null; // null = sharing switched off
  // Subscription tier
  clinicTier?: 'basic' | 'silver' | 'gold';
  // IPD module access (platform-managed, like clinicTier)
  ipdEnabled?: boolean;
  // Keep the dictation audio as a visit attachment. Off by default: the
  // transcript is saved either way, only the recording itself is discarded.
  saveVoiceRecordings?: boolean;
  // Waiting Sequence
  waitingSequenceEnabled?: boolean;
  // Public self-booking: /book/<publicSlug> serves an unauthenticated
  // appointment page when publicBookingEnabled is true.
  publicSlug?: string | null;
  publicBookingEnabled?: boolean;
  publicBookingPolicy?: PublicBookingPolicy | null;
  // ABDM / HFR identity for this clinic.
  //
  // HIP ID is per-clinic (ABDM mints one per facility x bridge), which is why
  // it lives here and not in an app-wide config. All four are ABDM's record of
  // us, mirrored for display — the app never authors them.
  hfrFacilityId?: string | null;
  abdmHipId?: string | null;
  /** Patient-facing: the name shown in the ABHA app, not `clinicName`. */
  abdmHipName?: string | null;
  /** Which reception desk a scan-and-share QR belongs to. Defaults to '1'. */
  abdmCounterCode?: string | null;
  // Lab Test Integration
  labTestIntegrationEnabled?: boolean;
  // LIMS Outbound Integration (sending orders to external LIMS)
  limsApiUrl?: string;
  limsApiKey?: string;
  // WhatsApp Message Templates
  whatsappTemplates?: {
    visit_prescription?: string;
    invoice_generated?: string;
    appointment_reminder?: string;
    follow_up_reminder?: string;
    appointment_confirmation?: string;
    thank_you?: string;
  };
  // Prescription Frequencies
  prescriptionFrequencies?: Array<{
    code: string;
    label: string;
    timesPerDay: number | null;
  }>;
  // Appointment Types
  appointmentTypes?: Array<{
    id: string;
    label: string;
    duration: number;
    color: string;
    fee?: number;
  }>;
}

export interface Review {
  id: string;
  patientId: string;
  patientName: string;
  contactNumber: string;
  appointmentDate: string;
  treatment?: string;
  aiReviewText?: string;
  aiReviewFirstMessageSent?: boolean;
  visitId?: string;
  doctorId?: string;
  doctorName?: string;
  createdAt: Date;
  updatedAt: Date;
  // Message tracking fields
  followUpSent?: boolean;
  thankYouSent?: boolean;
  lastMessageSentAt?: Date;
}

export interface ReviewRequestTemplate {
  id: string;
  name: string;
  templateType: 'ai_integrated' | 'simple_thank_you' | 'ai_second' | 'follow_up' | 'gmb_link_only';
  messageTemplate: string;
  description: string;
}

export interface MedicineMaster {
  id: string;
  name: string;
  genericName?: string;
  brandName?: string;
  category: string;
  dosageForm: string;
  strength?: string;
  manufacturer?: string;
  description?: string;
  sideEffects?: string[];
  contraindications?: string[];
  currentStock: number;
  reorderLevel: number;
  batchNumber?: string;
  expiryDate?: Date;
  /** Shelf / rack / sticker label so the pharmacist can find the SKU. */
  rackLocation?: string;
  /** Pack barcode (EAN-13 / GS1), scanned once and matched at the counter. */
  barcode?: string;
  /** Long-term medicine: refill reminder is pre-ticked when sold. */
  isChronic?: boolean;
  isNrx?: boolean;
  isScheduleH1?: boolean;
  hsnCode?: string;
  /** Default GST % for the SKU (12 for most medicines). */
  gstRate?: number;
  /**
   * Dispense units in one stocked unit: 10 for a strip of 10 tablets. Stock,
   * purchase and MRP are all per stocked unit; 1 means the two are the same.
   */
  packSize?: number;
  /** Label of the stocked, priced unit: Strip, Bottle, Vial. */
  stockUnit?: string;
  /** Label of the unit handed over the counter: Tablet, Capsule, ml. */
  dispenseUnit?: string;
  /** False for a SKU that may only leave in whole packs. */
  allowLooseSale?: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface TestMaster {
  id: string;
  name: string;
  category: string;
  type: 'lab' | 'radiology' | 'procedure' | 'other';
  normalRange?: string;
  units?: string;
  description?: string;
  preparationInstructions?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface AnalyticsData {
  totalPatients: number;
  todayVisits: number;
  totalVisits: number;
  topDiagnoses: { name: string; count: number }[];
  topMedicines: { name: string; count: number }[];
  monthlyVisits: { month: string; visits: number }[];
}

export type AnalyticsRangeKey = '30d' | '3m' | '6m' | '1y';

export interface AnalyticsRange {
  startDate: string;
  endDate: string;
  previousStartDate: string;
  previousEndDate: string;
  bucket: 'day' | 'month';
  timezone: string;
}

export interface AnalyticsSummary {
  range: AnalyticsRange;
  metrics: {
    totalPatients: number;
    newPatients: number;
    previousNewPatients: number;
    todayVisits: number;
    totalVisits: number;
    previousTotalVisits: number;
    avgDailyVisits: number;
    followupsDue: number;
    netRevenue: number;
    previousNetRevenue: number;
    todayRevenue: number;
    paymentCount: number;
    outstandingBalance: number;
    avgConsultationFee: number;
  };
  visitTrend: { period: string; visits: number }[];
  revenueTrend: { period: string; revenue: number }[];
  topDiagnoses: { name: string; count: number }[];
  topMedicines: { name: string; count: number }[];
  appointmentStatuses: { status: string; count: number }[];
  paymentMethods: { method: string; amount: number; count: number }[];
  serviceCategories: { category: string; amount: number; count: number }[];
  peakVisitHours: { hour: number; count: number }[];
}

export interface Supplier {
  id: string;
  name: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  gstin?: string;
  stateCode?: string;
  drugLicenseNumber?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface PharmacyInwardReceipt {
  id: string;
  supplierId?: string;
  invoiceNumber?: string;
  receiptDate: Date;
  /** Date printed on the supplier's invoice (drives the GST period). */
  supplierInvoiceDate?: Date;
  totalAmount: number;
  uploadedBy: string;
  invoiceFileUrl?: string;
  status: 'uploaded' | 'processing' | 'completed' | 'failed';
  remarks?: string;
  isInterstate?: boolean;
  taxableAmount?: number;
  discountAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  roundOff?: number;
  grandTotal?: number;
  createdAt: Date;
  updatedAt: Date;
  supplier?: Supplier;
  inwardItems?: PharmacyInwardItem[];
}

export interface PharmacyInwardItem {
  effectiveUnitCost?: number;
  id: string;
  receiptId: string;
  medicineId: string;
  /** Paid packs invoiced; freeQuantity is additional stock. */
  quantity: number;
  /** Dispense units in one purchased pack, from the distributor invoice. */
  packSize?: number;
  /** GST-exclusive purchase rate per pack */
  unitCostPrice: number;
  totalCostPrice: number;
  batchNumber?: string;
  expiryDate?: Date;
  batchId?: string;
  hsnCode?: string;
  gstRate?: number;
  mrp?: number;
  discountPercent?: number;
  /** Flat rupee discount on the line, applied after the % discount */
  discountAmount?: number;
  freeQuantity?: number;
  taxableAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  lineTotal?: number;
  createdAt: Date;
  medicine?: MedicineMaster;
}

export interface PharmacyDispensedItem {
  id: string;
  /** Null for an over-the-counter sale (no visit). */
  visitId?: string | null;
  prescriptionId?: string;
  medicineId: string;
  controlledSaleDetails?: ControlledSaleDetails;
  /** Stocked units consumed; 0.5 when half a strip was sold. */
  quantity: number;
  /** Pack size as it stood at the sale, so an old row still reads correctly. */
  packSize?: number;
  /** Quantity as charged, in billedUnit: 5 tablets, or 2 whole strips. */
  billedQuantity?: number;
  /** Unit that billedQuantity and sellingPriceAtDispense are both in. */
  billedUnit?: string;
  dispensedBy: string;
  dispenseDate: Date;
  /** Rate per billed unit: per dispense unit on a loose sale, per pack otherwise. */
  sellingPriceAtDispense?: number;
  totalSellingPrice?: number;
  batchNumber?: string;
  batchId?: string;
  billId?: string;
  hsnCode?: string;
  gstRate?: number;
  mrp?: number;
  discountAmount?: number;
  taxableAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  originalPrescriptionName?: string;
  isMatched?: boolean;
  refundedQuantity?: number;
  refundRequestId?: string;
  createdAt: Date;
  medicine?: MedicineMaster;
  dispensedByProfile?: Profile;
}

export interface MedicineBatch {
  effectiveCost?: number;
  id: string;
  clinicId: string;
  medicineId: string;
  batchNumber: string;
  expiryDate?: Date;
  /** MRP of one stocked unit (the whole pack). */
  mrp?: number;
  purchaseRate?: number;
  /** Stocked units on hand; fractional once a pack has been broken. */
  quantity: number;
  supplierId?: string;
  createdAt: Date;
  updatedAt: Date;
  medicine?: MedicineMaster;
}

export interface PharmacyDebitNoteItem {
  inwardItemId?: string;
  paidQuantity?: number;
  freeQuantity?: number;
  creditAmount?: number;
  id: string;
  debitNoteId: string;
  medicineId: string;
  batchId?: string;
  batchNumber?: string;
  quantity: number;
  unitRate: number;
  hsnCode?: string;
  gstRate: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  lineTotal: number;
  medicine?: MedicineMaster;
}

export type SupplierCreditType = 'gst_credit' | 'commercial_credit' | 'stock_only';

export interface PharmacyDebitNote {
  creditType?: SupplierCreditType;
  creditReference?: string;
  creditDate?: string;
  id: string;
  clinicId: string;
  supplierId: string;
  debitNoteNumber: string;
  noteDate: Date;
  againstReceiptId?: string;
  reason?: string;
  isInterstate: boolean;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  roundOff: number;
  grandTotal: number;
  createdBy?: string;
  createdAt: Date;
  supplier?: Supplier;
  items?: PharmacyDebitNoteItem[];
}

/** One medicine on a customer return (credit note against a pharmacy invoice). */
export interface PharmacySaleReturnItem {
  id: string;
  billItemId: string;
  medicineId: string;
  itemName: string;
  batchNumber?: string;
  /** Stocked units put back (or written off when not restocked). */
  quantity: number;
  /** As invoiced: tablets on a loose sale, packs otherwise. */
  billedQuantity: number;
  billedUnit?: string;
  restocked: boolean;
  hsnCode?: string;
  gstRate: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  lineTotal: number;
}

export interface PharmacySaleReturn {
  id: string;
  billId: string;
  billNumber?: string;
  patientName?: string;
  patientPhone?: string;
  returnNumber: string;
  /** yyyy-mm-dd, clinic-local. */
  returnDate: string;
  reason: string;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  roundOff: number;
  totalAmount: number;
  /** Part of the credit note set against the invoice's unpaid balance. */
  creditApplied: number;
  /** Part owed back to the customer in money. */
  refundDue: number;
  refundMethod?: RefundRequest['refundMethod'];
  refundStatus?: RefundRequest['status'];
  createdAt: Date;
  items: PharmacySaleReturnItem[];
}

// --- GST report rows (from the gst_* SQL functions) ---
export interface GstOutwardSummaryRow {
  kind: 'sale' | 'credit_note';
  gstRate: number;
  invoiceCount: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalAmount: number;
}

export interface GstHsnSummaryRow {
  hsnCode: string;
  gstRate: number;
  quantity: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalAmount: number;
}

export interface GstInwardRegisterRow {
  kind: 'purchase' | 'debit_note';
  documentId: string;
  documentNumber?: string;
  documentDate: Date;
  supplierName?: string;
  supplierGstin?: string;
  isInterstate: boolean;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalAmount: number;
}

export interface GstOutwardRegisterRow {
  billId: string;
  billNumber: string;
  billDate: Date;
  patientName?: string;
  status: string;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  roundOff: number;
  totalAmount: number;
  refundedAmount: number;
}

export interface StockMovementLog {
  id: string;
  medicineId: string;
  movementType: 'inward' | 'outward' | 'adjustment' | 'return';
  quantityChange: number;
  newStockLevel: number;
  referenceId?: string;
  referenceType?: string;
  movedBy: string;
  movementDate: Date;
  remarks?: string;
  createdAt: Date;
  medicine?: MedicineMaster;
  movedByProfile?: Profile;
}

export interface StockAlert {
  id: string;
  medicineId: string;
  alertType: 'low_stock' | 'expiring_soon';
  message: string;
  createdAt: Date;
  isResolved: boolean;
  resolvedAt?: Date;
  resolvedBy?: string;
  medicine?: MedicineMaster;
}

export interface ClinicMedicinePrice {
  id: string;
  clinicId: string;
  medicineId: string;
  sellingPrice: number;
  costPrice: number;
  createdAt: Date;
  updatedAt: Date;
  medicine?: MedicineMaster;
  clinic?: ClinicSetting;
}

export interface ClinicTestPrice {
  id: string;
  clinicId: string;
  testId: string;
  price: number;
  cost: number;
  createdAt: Date;
  updatedAt: Date;
  test?: TestMaster;
  clinic?: ClinicSetting;
}

export interface MedicineWithPrice extends MedicineMaster {
  sellingPrice?: number;
  costPrice?: number;
  /** Supplier on the earliest-expiring batch that still has stock. */
  supplierName?: string;
}

export interface TestWithPrice extends TestMaster {
  price?: number;
  cost?: number;
}

export interface SentMessageLog {
  id: string;
  patientId: string;
  visitId?: string;
  messageType: string;
  sentAt: Date;
  messageContent: string;
  status: 'sent' | 'failed' | 'pending';
  deliveryMethod: 'manual_whatsapp' | 'blueticks_api';
  errorDetails?: string;
  sentBy?: string;
  createdAt: Date;
}

export interface AppointmentType {
  id: string;
  label: string;
  duration: number;
  color: string;
  feeType: 'consultation' | 'followup' | 'emergency' | 'custom';
  customFee?: number; // Only used when feeType is 'custom'
}

/** Captured at supply, independently of later patient/master edits. */
export interface ControlledSaleDetails {
  prescriptionVerified?: boolean;
  patientName?: string;
  patientAddress?: string;
  prescriberName?: string;
  prescriberAddress?: string;
  prescriptionReference?: string;
  prescriptionDate?: string;
  pharmacistName?: string;
  pharmacistRegistration?: string;
}
export interface ControlledSaleRecord {
  id: number;
  clinic_name: string;
  drug_license_number: string | null;
  supplied_at: string;
  is_nrx: boolean;
  is_schedule_h1: boolean;
  medicine_name: string;
  manufacturer: string | null;
  batch_number: string | null;
  expiry_date: string | null;
  quantity: number;
  unit: string;
  mrp: number | null;
  bill_number: string | null;
  details: ControlledSaleDetails;
}
