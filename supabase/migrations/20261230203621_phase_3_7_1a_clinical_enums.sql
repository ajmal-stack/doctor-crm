-- =============================================================================
-- Phase 3.7 Part 1a — Consultation Lifecycle Event Enums & Clinical Enum Types
-- Strictly additive enum extension committed before constraints reference
-- newly added public.appointment_event_type literals (55P04 safety).
-- =============================================================================

alter type public.appointment_event_type add value if not exists 'consultation_started';
alter type public.appointment_event_type add value if not exists 'consultation_completed';

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'visit_status'
  ) then
    create type public.visit_status as enum ('draft', 'finalized');
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'diagnosis_type'
  ) then
    create type public.diagnosis_type as enum ('primary', 'secondary');
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'diagnosis_certainty'
  ) then
    create type public.diagnosis_certainty as enum ('provisional', 'confirmed');
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'prescription_status'
  ) then
    create type public.prescription_status as enum ('draft', 'issued', 'superseded');
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'investigation_category'
  ) then
    create type public.investigation_category as enum (
      'laboratory',
      'imaging',
      'diagnostic_procedure',
      'other'
    );
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'investigation_urgency'
  ) then
    create type public.investigation_urgency as enum ('routine', 'urgent');
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'patient_blood_group'
  ) then
    create type public.patient_blood_group as enum (
      'A+',
      'A-',
      'B+',
      'B-',
      'AB+',
      'AB-',
      'O+',
      'O-',
      'unknown'
    );
  end if;
end $$;
