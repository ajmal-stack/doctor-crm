-- =============================================================================
-- Phase 3.7 Part 4b — Add Exact Composite FK Covering Indexes
-- Resolves Supabase Performance Advisor 0001_unindexed_foreign_keys notices.
-- =============================================================================

create index if not exists visit_prescriptions_visit_composite_idx
  on public.visit_prescriptions (
    clinic_id,
    visit_id,
    patient_id,
    clinic_doctor_id,
    doctor_profile_id,
    doctor_user_id
  );

create index if not exists visit_amendments_original_doctor_idx
  on public.visit_amendments (
    clinic_id,
    visit_id,
    amended_by_clinic_doctor_id,
    amended_by_doctor_profile_id,
    amended_by_doctor_user_id
  );
