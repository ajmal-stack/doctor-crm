alter table public.appointments drop constraint if exists appointments_phase34_source_check;

alter table public.appointments
  add column if not exists booking_actor_type text not null default 'clinic_staff',
  add column if not exists request_hash_version smallint not null default 1,
  add column if not exists online_patient_link_id uuid null;

alter table public.appointments
  drop constraint if exists appointments_actor_type_check,
  drop constraint if exists appointments_source_actor_check,
  drop constraint if exists appointments_request_hash_version_check,
  drop constraint if exists appointments_online_patient_link_fkey;

alter table public.appointments
  add constraint appointments_actor_type_check check (booking_actor_type in ('clinic_staff', 'patient_account')),
  add constraint appointments_source_actor_check check (
    (booking_source in ('staff'::public.appointment_booking_source, 'walk_in'::public.appointment_booking_source) and booking_actor_type = 'clinic_staff' and online_patient_link_id is null)
    or (booking_source = 'online'::public.appointment_booking_source and booking_actor_type = 'patient_account' and online_patient_link_id is not null)
  ),
  add constraint appointments_request_hash_version_check check (request_hash_version in (1, 2)),
  add constraint appointments_online_patient_link_fkey foreign key (clinic_id, online_patient_link_id) references public.patient_account_links(clinic_id, id) on delete restrict;

create index if not exists idx_appointments_clinic_source_date_start on public.appointments (clinic_id, booking_source, appointment_date, start_at, id);
create index if not exists idx_appointments_clinic_online_actor on public.appointments (clinic_id, created_by, status, start_at) where booking_source = 'online'::public.appointment_booking_source;
create index if not exists idx_appointments_online_patient_link on public.appointments (clinic_id, online_patient_link_id) where online_patient_link_id is not null;
