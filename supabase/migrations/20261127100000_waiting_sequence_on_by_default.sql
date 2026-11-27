-- Waiting Room Sequence is on by default.
--
-- The flag only reveals the feature in the app (the condition picker on the
-- appointment form and the Waiting Sequences screen). It never sends anything
-- by itself: messages are queued only when front desk starts a sequence and the
-- clinic has active steps.

-- New clinics start with it on.
ALTER TABLE public.clinic_settings
  ALTER COLUMN waiting_sequence_enabled SET DEFAULT true;

-- Existing clinics were all created with the old default of false.
UPDATE public.clinic_settings
   SET waiting_sequence_enabled = true
 WHERE waiting_sequence_enabled = false;
