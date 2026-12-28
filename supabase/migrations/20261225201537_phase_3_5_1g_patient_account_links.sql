create table if not exists public.patient_account_links (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  patient_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete restrict,
  relationship_label public.patient_account_link_relation not null default 'self'::public.patient_account_link_relation,
  link_status public.patient_account_link_status not null default 'active'::public.patient_account_link_status,
  verified_email text not null,
  verification_method public.online_verification_mode not null default 'email_otp'::public.online_verification_mode,
  privacy_notice_version text not null,
  privacy_acknowledged_at timestamptz not null default now(),
  linked_at timestamptz not null default now(),
  revoked_at timestamptz null,
  created_by uuid not null references public.profiles(id) on delete restrict,
  updated_at timestamptz not null default now(),
  constraint patient_account_links_patient_fkey foreign key (clinic_id, patient_id) references public.patients(clinic_id, id) on delete restrict,
  constraint patient_account_links_clinic_id_id_key unique (clinic_id, id),
  constraint patient_account_links_clinic_patient_key unique (clinic_id, patient_id),
  constraint patient_account_links_verified_email_check check (
    verified_email = lower(pg_catalog.btrim(verified_email)) and pg_catalog.char_length(verified_email) between 3 and 254 and verified_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  ),
  constraint patient_account_links_privacy_version_check check (
    privacy_notice_version = pg_catalog.btrim(privacy_notice_version) and pg_catalog.char_length(privacy_notice_version) between 2 and 40
  ),
  constraint patient_account_links_status_revoked_check check (
    (link_status = 'active'::public.patient_account_link_status and revoked_at is null)
    or (link_status = 'revoked'::public.patient_account_link_status and revoked_at is not null)
  )
);
