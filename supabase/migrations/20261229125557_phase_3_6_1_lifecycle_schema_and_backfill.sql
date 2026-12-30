-- =============================================================================
-- Phase 3.6 Part 1 — Lifecycle Schema, Clinic Policies, Append-Only History,
-- Private Mutation Idempotency, and Backfill of Existing Created Events
-- Strictly additive forward-only migration preserving all existing records.
-- =============================================================================

-- 1. Lifecycle Enums
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'appointment_event_type'
  ) then
    create type public.appointment_event_type as enum (
      'created',
      'rescheduled',
      'cancelled'
    );
  end if;

  if not exists (
    select 1 from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'appointment_change_reason'
  ) then
    create type public.appointment_change_reason as enum (
      'patient_request',
      'patient_schedule_conflict',
      'other_personal_reason',
      'doctor_unavailable',
      'clinic_holiday_or_closure',
      'clinic_schedule_adjustment',
      'booked_in_error',
      'duplicate_booking',
      'administrative_cancellation',
      'patient_requested_via_desk'
    );
  end if;
end $$;

-- 2. Configurable Clinic Appointment Policies (with Optimistic policy_version)
alter table public.clinic_settings
  add column if not exists allow_patient_self_cancellation boolean not null default true,
  add column if not exists allow_patient_self_rescheduling boolean not null default true,
  add column if not exists patient_cancellation_cutoff_minutes integer not null default 120,
  add column if not exists patient_reschedule_cutoff_minutes integer not null default 120,
  add column if not exists max_patient_reschedules_per_appointment smallint not null default 2,
  add column if not exists policy_version integer not null default 1;

alter table public.clinic_settings
  drop constraint if exists clinic_settings_cancel_cutoff_check,
  drop constraint if exists clinic_settings_reschedule_cutoff_check,
  drop constraint if exists clinic_settings_max_reschedules_check,
  drop constraint if exists clinic_settings_policy_version_check;

alter table public.clinic_settings
  add constraint clinic_settings_cancel_cutoff_check check (
    patient_cancellation_cutoff_minutes in (0, 30, 60, 120, 240, 360, 720, 1440, 2880)
  ),
  add constraint clinic_settings_reschedule_cutoff_check check (
    patient_reschedule_cutoff_minutes in (0, 30, 60, 120, 240, 360, 720, 1440, 2880)
  ),
  add constraint clinic_settings_max_reschedules_check check (
    max_patient_reschedules_per_appointment between 0 and 5
  ),
  add constraint clinic_settings_policy_version_check check (
    policy_version >= 1
  );

-- 3. Extend public.appointments Lifecycle Metadata & Separated Reschedule Counters
alter table public.appointments
  drop constraint if exists appointments_phase34_status_check;

alter table public.appointments
  add column if not exists reschedule_count integer not null default 0,
  add column if not exists patient_reschedule_count integer not null default 0,
  add column if not exists last_rescheduled_at timestamptz null,
  add column if not exists last_rescheduled_by uuid null references public.profiles(id) on delete set null,
  add column if not exists last_rescheduled_by_actor_type text null,
  add column if not exists last_reschedule_reason_code public.appointment_change_reason null,
  add column if not exists cancelled_at timestamptz null,
  add column if not exists cancelled_by uuid null references public.profiles(id) on delete set null,
  add column if not exists cancelled_by_actor_type text null,
  add column if not exists cancellation_reason_code public.appointment_change_reason null;

alter table public.appointments
  drop constraint if exists appointments_phase36_status_check,
  drop constraint if exists appointments_last_rescheduled_actor_type_check,
  drop constraint if exists appointments_cancelled_actor_type_check,
  drop constraint if exists appointments_reschedule_fields_check,
  drop constraint if exists appointments_cancellation_fields_check;

alter table public.appointments
  add constraint appointments_phase36_status_check check (
    status in ('scheduled'::public.appointment_status, 'cancelled'::public.appointment_status)
  ),
  add constraint appointments_last_rescheduled_actor_type_check check (
    last_rescheduled_by_actor_type is null
    or last_rescheduled_by_actor_type in ('clinic_staff', 'patient_account')
  ),
  add constraint appointments_cancelled_actor_type_check check (
    cancelled_by_actor_type is null
    or cancelled_by_actor_type in ('clinic_staff', 'patient_account')
  ),
  add constraint appointments_reschedule_fields_check check (
    reschedule_count >= 0
    and reschedule_count <= 100
    and patient_reschedule_count >= 0
    and patient_reschedule_count <= reschedule_count
    and (
      (
        reschedule_count = 0
        and patient_reschedule_count = 0
        and last_rescheduled_at is null
        and last_rescheduled_by is null
        and last_rescheduled_by_actor_type is null
        and last_reschedule_reason_code is null
      )
      or
      (
        reschedule_count > 0
        and last_rescheduled_at is not null
        and last_rescheduled_by_actor_type is not null
        and last_reschedule_reason_code is not null
      )
    )
  ),
  add constraint appointments_cancellation_fields_check check (
    (
      status = 'cancelled'::public.appointment_status
      and cancelled_at is not null
      and cancelled_by_actor_type is not null
      and cancellation_reason_code is not null
    )
    or
    (
      status <> 'cancelled'::public.appointment_status
      and cancelled_at is null
      and cancelled_by is null
      and cancelled_by_actor_type is null
      and cancellation_reason_code is null
    )
  );

create index if not exists idx_appointments_cancelled_by
  on public.appointments (cancelled_by)
  where cancelled_by is not null;

create index if not exists idx_appointments_last_rescheduled_by
  on public.appointments (last_rescheduled_by)
  where last_rescheduled_by is not null;

-- 4. Append-Only Operational Lifecycle History Table (public.appointment_events)
create table public.appointment_events (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  appointment_id uuid not null,
  event_type public.appointment_event_type not null,
  appointment_version integer not null check (appointment_version >= 1),
  previous_status public.appointment_status null,
  new_status public.appointment_status not null,
  previous_appointment_date date null,
  previous_start_at timestamptz null,
  previous_end_at timestamptz null,
  previous_duration_minutes integer null,
  previous_consultation_fee numeric(10, 2) null,
  previous_schedule_version integer null,
  previous_reschedule_count integer null,
  previous_patient_reschedule_count integer null,
  new_appointment_date date not null,
  new_start_at timestamptz not null,
  new_end_at timestamptz not null,
  new_duration_minutes integer not null,
  new_consultation_fee numeric(10, 2) not null,
  new_schedule_version integer not null check (new_schedule_version >= 1),
  new_reschedule_count integer not null check (new_reschedule_count >= 0 and new_reschedule_count <= 100),
  new_patient_reschedule_count integer not null check (new_patient_reschedule_count >= 0 and new_patient_reschedule_count <= new_reschedule_count),
  currency text not null default 'INR' check (currency = 'INR'),
  timezone text not null default 'Asia/Kolkata' check (timezone = 'Asia/Kolkata'),
  reason_code public.appointment_change_reason null,
  actor_id uuid null references public.profiles(id) on delete set null,
  actor_type text not null check (actor_type in ('clinic_staff', 'patient_account')),
  actor_role text null check (
    actor_role is null
    or actor_role in ('owner', 'manager', 'receptionist', 'patient_account')
  ),
  mutation_idempotency_key uuid null,
  created_at timestamptz not null default now(),
  constraint appointment_events_appointment_fkey
    foreign key (clinic_id, appointment_id)
    references public.appointments(clinic_id, id)
    on delete restrict,
  constraint appointment_events_clinic_appt_ver_key
    unique (clinic_id, appointment_id, appointment_version),
  constraint appointment_events_clinic_appt_id_ver_key
    unique (clinic_id, appointment_id, id, appointment_version),
  constraint appointment_events_new_snapshot_check check (
    new_duration_minutes in (10, 15, 20, 30)
    and pg_catalog.isfinite(new_start_at)
    and pg_catalog.isfinite(new_end_at)
    and new_end_at > new_start_at
    and extract(epoch from (new_end_at - new_start_at)) = (new_duration_minutes * 60)::double precision
    and new_appointment_date = (new_start_at at time zone timezone)::date
    and new_consultation_fee >= 0.00
    and new_consultation_fee <= 1000000.00
    and new_consultation_fee = pg_catalog.round(new_consultation_fee, 2)
  ),
  constraint appointment_events_prev_snapshot_bounds_check check (
    previous_status is null
    or (
      previous_appointment_date is not null
      and previous_start_at is not null
      and previous_end_at is not null
      and previous_duration_minutes in (10, 15, 20, 30)
      and pg_catalog.isfinite(previous_start_at)
      and pg_catalog.isfinite(previous_end_at)
      and previous_end_at > previous_start_at
      and extract(epoch from (previous_end_at - previous_start_at)) = (previous_duration_minutes * 60)::double precision
      and previous_appointment_date = (previous_start_at at time zone timezone)::date
      and previous_consultation_fee is not null
      and previous_consultation_fee >= 0.00
      and previous_consultation_fee <= 1000000.00
      and previous_consultation_fee = pg_catalog.round(previous_consultation_fee, 2)
      and previous_schedule_version is not null
      and previous_schedule_version >= 1
      and previous_reschedule_count is not null
      and previous_reschedule_count >= 0
      and previous_reschedule_count <= 100
      and previous_patient_reschedule_count is not null
      and previous_patient_reschedule_count >= 0
      and previous_patient_reschedule_count <= previous_reschedule_count
    )
  ),
  constraint appointment_events_shape_check check (
    (
      event_type = 'created'::public.appointment_event_type
      and appointment_version = 1
      and previous_status is null
      and previous_appointment_date is null
      and previous_start_at is null
      and previous_end_at is null
      and previous_duration_minutes is null
      and previous_consultation_fee is null
      and previous_schedule_version is null
      and previous_reschedule_count is null
      and previous_patient_reschedule_count is null
      and new_status = 'scheduled'::public.appointment_status
      and new_reschedule_count = 0
      and new_patient_reschedule_count = 0
      and reason_code is null
      and mutation_idempotency_key is null
    )
    or
    (
      event_type = 'rescheduled'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status = 'scheduled'::public.appointment_status
      and new_status = 'scheduled'::public.appointment_status
      and new_start_at is distinct from previous_start_at
      and new_reschedule_count = previous_reschedule_count + 1
      and (
        (actor_type = 'clinic_staff' and new_patient_reschedule_count = previous_patient_reschedule_count)
        or (actor_type = 'patient_account' and new_patient_reschedule_count = previous_patient_reschedule_count + 1)
      )
      and reason_code is not null
      and mutation_idempotency_key is not null
    )
    or
    (
      event_type = 'cancelled'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status = 'scheduled'::public.appointment_status
      and new_status = 'cancelled'::public.appointment_status
      and new_appointment_date = previous_appointment_date
      and new_start_at = previous_start_at
      and new_end_at = previous_end_at
      and new_duration_minutes = previous_duration_minutes
      and new_consultation_fee = previous_consultation_fee
      and new_schedule_version = previous_schedule_version
      and new_reschedule_count = previous_reschedule_count
      and new_patient_reschedule_count = previous_patient_reschedule_count
      and reason_code is not null
      and mutation_idempotency_key is not null
    )
  )
);

-- Note: appointment_events_clinic_appt_ver_key already creates a B-tree index on
-- (clinic_id, appointment_id, appointment_version) serving ordered timeline reads.
create unique index appointment_events_one_created_idx
  on public.appointment_events (clinic_id, appointment_id)
  where event_type = 'created'::public.appointment_event_type;

create index idx_appointment_events_actor_id
  on public.appointment_events (actor_id)
  where actor_id is not null;

alter table public.appointment_events enable row level security;
revoke all on table public.appointment_events from public, anon, authenticated, service_role;
grant all on table public.appointment_events to postgres;
grant select on table public.appointment_events to service_role;

create policy "appointment_events_deny_all"
  on public.appointment_events
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);

-- 5. Backfill Exactly One Created Event per Existing Appointment (Without Fabricating Roles)
insert into public.appointment_events (
  clinic_id,
  appointment_id,
  event_type,
  appointment_version,
  previous_status,
  new_status,
  new_appointment_date,
  new_start_at,
  new_end_at,
  new_duration_minutes,
  new_consultation_fee,
  new_schedule_version,
  new_reschedule_count,
  new_patient_reschedule_count,
  currency,
  timezone,
  reason_code,
  actor_id,
  actor_type,
  actor_role,
  mutation_idempotency_key,
  created_at
)
select
  a.clinic_id,
  a.id,
  'created'::public.appointment_event_type,
  1,
  null,
  a.status,
  a.appointment_date,
  a.start_at,
  a.end_at,
  a.appointment_duration_minutes,
  a.consultation_fee,
  a.schedule_version,
  0,
  0,
  a.currency,
  a.timezone,
  null,
  a.created_by,
  a.booking_actor_type,
  case
    when a.booking_actor_type = 'patient_account' then 'patient_account'
    else null::text
  end,
  null,
  a.created_at
from public.appointments a
where not exists (
  select 1
  from public.appointment_events ae
  where ae.clinic_id = a.clinic_id
    and ae.appointment_id = a.id
    and ae.event_type = 'created'::public.appointment_event_type
);

-- 6. SECURITY INVOKER Lifecycle Immutability & Transition Triggers (No Session GUCs)
create or replace function private.prevent_appointment_event_mutation()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
begin
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Appointment lifecycle history is append-only and cannot be modified or deleted'
      using errcode = '42501';
  end if;

  if current_user = 'supabase_auth_admin' then
    if tg_op = 'UPDATE'
       and old.id is not distinct from new.id
       and old.clinic_id is not distinct from new.clinic_id
       and old.appointment_id is not distinct from new.appointment_id
       and old.event_type is not distinct from new.event_type
       and old.appointment_version is not distinct from new.appointment_version
       and old.previous_status is not distinct from new.previous_status
       and old.new_status is not distinct from new.new_status
       and old.previous_appointment_date is not distinct from new.previous_appointment_date
       and old.previous_start_at is not distinct from new.previous_start_at
       and old.previous_end_at is not distinct from new.previous_end_at
       and old.previous_duration_minutes is not distinct from new.previous_duration_minutes
       and old.previous_consultation_fee is not distinct from new.previous_consultation_fee
       and old.previous_schedule_version is not distinct from new.previous_schedule_version
       and old.previous_reschedule_count is not distinct from new.previous_reschedule_count
       and old.previous_patient_reschedule_count is not distinct from new.previous_patient_reschedule_count
       and old.new_appointment_date is not distinct from new.new_appointment_date
       and old.new_start_at is not distinct from new.new_start_at
       and old.new_end_at is not distinct from new.new_end_at
       and old.new_duration_minutes is not distinct from new.new_duration_minutes
       and old.new_consultation_fee is not distinct from new.new_consultation_fee
       and old.new_schedule_version is not distinct from new.new_schedule_version
       and old.new_reschedule_count is not distinct from new.new_reschedule_count
       and old.new_patient_reschedule_count is not distinct from new.new_patient_reschedule_count
       and old.currency is not distinct from new.currency
       and old.timezone is not distinct from new.timezone
       and old.reason_code is not distinct from new.reason_code
       and old.actor_type is not distinct from new.actor_type
       and old.actor_role is not distinct from new.actor_role
       and old.mutation_idempotency_key is not distinct from new.mutation_idempotency_key
       and old.created_at is not distinct from new.created_at
       and old.actor_id is not null
       and new.actor_id is null then
      return new;
    end if;

    raise exception 'Appointment lifecycle history is append-only and cannot be modified or deleted'
      using errcode = '42501';
  end if;

  if current_user not in ('postgres', 'supabase_admin') then
    raise exception 'Appointment lifecycle history is append-only and cannot be modified or deleted'
      using errcode = '42501';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$function$;

revoke all on function private.prevent_appointment_event_mutation()
  from public, anon, authenticated, service_role;

drop trigger if exists prevent_appointment_event_mutation on public.appointment_events;
create trigger prevent_appointment_event_mutation
  before update or delete on public.appointment_events
  for each row
  execute function private.prevent_appointment_event_mutation();

create or replace function private.guard_appointment_invariants()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_only_actor_nullified boolean := false;
begin
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Direct appointment mutations are prohibited'
      using errcode = '42501';
  end if;

  if not pg_catalog.isfinite(new.start_at) or not pg_catalog.isfinite(new.end_at) then
    raise exception 'Appointment timestamps must be finite'
      using errcode = '22023';
  end if;

  if new.appointment_date is distinct from (new.start_at at time zone new.timezone)::date then
    raise exception 'Appointment date must match clinic-local start date'
      using errcode = '22023';
  end if;

  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id
       or old.clinic_id is distinct from new.clinic_id
       or old.appointment_code is distinct from new.appointment_code
       or old.patient_id is distinct from new.patient_id
       or old.clinic_doctor_id is distinct from new.clinic_doctor_id
       or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.doctor_user_id is distinct from new.doctor_user_id
       or old.currency is distinct from new.currency
       or old.timezone is distinct from new.timezone
       or old.booking_source is distinct from new.booking_source
       or old.booking_actor_type is distinct from new.booking_actor_type
       or old.online_patient_link_id is distinct from new.online_patient_link_id
       or old.idempotency_key is distinct from new.idempotency_key
       or old.request_hash is distinct from new.request_hash
       or old.request_hash_version is distinct from new.request_hash_version
       or old.created_by is distinct from new.created_by
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable appointment identity fields cannot be modified'
        using errcode = '42501';
    end if;

    v_only_actor_nullified :=
      current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
      and old.status is not distinct from new.status
      and old.version is not distinct from new.version
      and old.appointment_date is not distinct from new.appointment_date
      and old.start_at is not distinct from new.start_at
      and old.end_at is not distinct from new.end_at
      and old.appointment_duration_minutes is not distinct from new.appointment_duration_minutes
      and old.consultation_fee is not distinct from new.consultation_fee
      and old.schedule_version is not distinct from new.schedule_version
      and old.reschedule_count is not distinct from new.reschedule_count
      and old.patient_reschedule_count is not distinct from new.patient_reschedule_count
      and old.last_rescheduled_at is not distinct from new.last_rescheduled_at
      and old.last_rescheduled_by_actor_type is not distinct from new.last_rescheduled_by_actor_type
      and old.last_reschedule_reason_code is not distinct from new.last_reschedule_reason_code
      and old.cancelled_at is not distinct from new.cancelled_at
      and old.cancelled_by_actor_type is not distinct from new.cancelled_by_actor_type
      and old.cancellation_reason_code is not distinct from new.cancellation_reason_code
      and (new.updated_by is null or old.updated_by is not distinct from new.updated_by)
      and (new.last_rescheduled_by is null or old.last_rescheduled_by is not distinct from new.last_rescheduled_by)
      and (new.cancelled_by is null or old.cancelled_by is not distinct from new.cancelled_by)
      and (
        (old.updated_by is not null and new.updated_by is null)
        or (old.last_rescheduled_by is not null and new.last_rescheduled_by is null)
        or (old.cancelled_by is not null and new.cancelled_by is null)
      );

    if v_only_actor_nullified then
      return new;
    end if;

    if old.status is distinct from 'scheduled'::public.appointment_status then
      raise exception 'Terminal appointments cannot transition further'
        using errcode = '42501';
    end if;

    if new.version <> old.version + 1 then
      raise exception 'Appointment version must increment sequentially on lifecycle update'
        using errcode = '42501';
    end if;

    if new.status = 'cancelled'::public.appointment_status then
      if old.appointment_date is distinct from new.appointment_date
         or old.start_at is distinct from new.start_at
         or old.end_at is distinct from new.end_at
         or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
         or old.consultation_fee is distinct from new.consultation_fee
         or old.schedule_version is distinct from new.schedule_version
         or old.reschedule_count is distinct from new.reschedule_count
         or old.patient_reschedule_count is distinct from new.patient_reschedule_count
         or old.last_rescheduled_at is not distinct from new.last_rescheduled_at and new.last_rescheduled_at is not null and false
         or old.last_rescheduled_at is distinct from new.last_rescheduled_at
         or old.last_rescheduled_by is distinct from new.last_rescheduled_by
         or old.last_rescheduled_by_actor_type is distinct from new.last_rescheduled_by_actor_type
         or old.last_reschedule_reason_code is distinct from new.last_reschedule_reason_code then
        raise exception 'Appointment booking and reschedule snapshots cannot be altered during cancellation'
          using errcode = '42501';
      end if;
    elsif new.status = 'scheduled'::public.appointment_status then
      if new.reschedule_count <> old.reschedule_count + 1
         or new.patient_reschedule_count not in (old.patient_reschedule_count, old.patient_reschedule_count + 1)
         or new.start_at is not distinct from old.start_at
         or new.cancelled_at is not null
         or new.cancelled_by is not null
         or new.cancelled_by_actor_type is not null
         or new.cancellation_reason_code is not null then
        raise exception 'Invalid appointment reschedule transition invariants'
          using errcode = '42501';
      end if;
    else
      raise exception 'Unsupported appointment status transition'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function private.guard_appointment_invariants()
  from public, anon, authenticated, service_role;

-- 7. Private Mutation Idempotency Table (4-Column Composite FK to appointment_events)
create table private.appointment_mutation_idempotency (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  appointment_id uuid not null,
  actor_user_id uuid not null references public.profiles(id) on delete cascade,
  actor_type text not null check (actor_type in ('clinic_staff', 'patient_account')),
  operation_type text not null check (operation_type in ('cancel', 'reschedule')),
  idempotency_key uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  expected_version integer not null check (expected_version >= 1),
  resulting_version integer not null check (resulting_version >= 2),
  appointment_event_id uuid not null,
  response_snapshot jsonb not null,
  created_at timestamptz not null default now(),
  constraint appointment_mut_idem_clinic_key
    unique (clinic_id, idempotency_key),
  constraint appointment_mut_idem_appt_fkey
    foreign key (clinic_id, appointment_id)
    references public.appointments(clinic_id, id)
    on delete restrict,
  constraint appointment_mut_idem_event_fkey
    foreign key (clinic_id, appointment_id, appointment_event_id, resulting_version)
    references public.appointment_events(clinic_id, appointment_id, id, appointment_version)
    on delete restrict
);

create index idx_appointment_mut_idem_event_fk
  on private.appointment_mutation_idempotency (clinic_id, appointment_id, appointment_event_id, resulting_version);

create index idx_appointment_mut_idem_actor
  on private.appointment_mutation_idempotency (actor_user_id);

alter table private.appointment_mutation_idempotency enable row level security;
revoke all on table private.appointment_mutation_idempotency
  from public, anon, authenticated, service_role;
grant all on table private.appointment_mutation_idempotency
  to postgres;

create policy "appointment_mut_idem_deny_all"
  on private.appointment_mutation_idempotency
  as restrictive
  for all
  to public
  using (false)
  with check (false);
