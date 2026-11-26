-- ============================================================================
-- A place for what a clinic knew about a patient before it used this app.
--
-- Clinics arrive with a paper or spreadsheet register: old file number, name,
-- phone, and a one-line diagnosis. The first three map onto existing patient
-- columns. The diagnosis does not -- in this schema a diagnosis belongs to a
-- visit, and an imported register has no visit dates, doctors or bills to hang
-- one on. Inventing a visit per patient would put thousands of undated
-- consultations into visit counts and reports.
--
-- old_record_notes is free text carried over from the old register, shown on
-- the patient card. Nullable, no default: patients registered in the app
-- simply do not have one.
--
-- Safe to re-run.
-- ============================================================================

ALTER TABLE public.patients
  ADD COLUMN IF NOT EXISTS old_record_notes text;

COMMENT ON COLUMN public.patients.old_record_notes IS
  'Free-text notes carried over from the clinic''s pre-app register (e.g. old diagnosis). '
  'Set by imports; NULL for patients registered in the app.';
