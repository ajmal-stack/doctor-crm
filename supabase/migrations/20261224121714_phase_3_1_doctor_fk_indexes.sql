-- =============================================================================
-- Phase 3.1 — Covering Composite FK Indexes on public.clinic_doctors
-- Covers clinic_doctors_doctor_user_fkey and clinic_doctors_member_composite_fkey
-- while removing the redundant prefix index clinic_doctors_doctor_profile_idx.
-- =============================================================================

create index if not exists clinic_doctors_doctor_user_idx
  on public.clinic_doctors (doctor_profile_id, user_id);

drop index if exists public.clinic_doctors_doctor_profile_idx;

create index if not exists clinic_doctors_member_composite_idx
  on public.clinic_doctors (clinic_id, user_id, clinic_member_id);
