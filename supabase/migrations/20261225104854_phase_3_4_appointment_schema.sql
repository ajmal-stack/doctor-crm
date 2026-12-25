-- =============================================================================
-- Phase 3.4 Part 1 — Appointment Schema, Counters, Global/Patient Exclusion,
-- Immutability, RLS, Rate-Limit Buckets, and Shared Candidate Slot Helper
-- Strictly additive migration preserving all existing data and contracts.
-- =============================================================================

-- 1. Prerequisites & Enums
alter table public.clinic_doctors
  add constraint clinic_doctors_clinic_id_doctor_user_key
  unique (clinic_id, id, doctor_profile_id, user_id);

create type public.appointment_status as enum (
  'scheduled',
  'checked_in',
  'in_progress',
  'completed',
  'cancelled',
  'no_show'
);

create type public.appointment_booking_source as enum (
  'staff',
  'walk_in',
  'online'
);

-- 2. Private Per-Clinic Appointment Counter Table
create table private.clinic_appointment_counters (
  clinic_id uuid primary key references public.clinics(id) on delete cascade,
  last_value bigint not null default 0 check (last_value >= 0 and last_value <= 9999999999),
  updated_at timestamptz not null default now()
);

alter table private.clinic_appointment_counters enable row level security;
revoke all on table private.clinic_appointment_counters
  from public, anon, authenticated;
grant all on table private.clinic_appointment_counters
  to postgres, service_role;

create policy "clinic_appointment_counters_deny_all"
  on private.clinic_appointment_counters
  for all
  to public
  using (false)
  with check (false);

-- 3. Public Appointments Table
create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  appointment_code text not null check (appointment_code ~ '^APT-[0-9]{6,10}$'),
  patient_id uuid not null,
  clinic_doctor_id uuid not null,
  doctor_profile_id uuid not null,
  doctor_user_id uuid not null,
  appointment_date date not null,
  start_at timestamptz not null,
  end_at timestamptz not null,
  appointment_duration_minutes integer not null,
  consultation_fee numeric(10, 2) not null check (
    consultation_fee >= 0.00
    and consultation_fee <= 1000000.00
    and consultation_fee = pg_catalog.round(consultation_fee, 2)
  ),
  currency text not null default 'INR' check (currency = 'INR'),
  timezone text not null default 'Asia/Kolkata' check (timezone = 'Asia/Kolkata'),
  schedule_version integer not null check (schedule_version >= 1),
  status public.appointment_status not null default 'scheduled',
  booking_source public.appointment_booking_source not null default 'staff',
  idempotency_key uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  version integer not null default 1 check (version >= 1),
  created_by uuid not null references public.profiles(id) on delete restrict,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint appointments_clinic_id_id_key unique (clinic_id, id),
  constraint appointments_clinic_code_key unique (clinic_id, appointment_code),
  constraint appointments_clinic_idempotency_key unique (clinic_id, idempotency_key),
  constraint appointments_patient_fkey
    foreign key (clinic_id, patient_id)
    references public.patients(clinic_id, id)
    on delete restrict,
  constraint appointments_clinic_doctor_fkey
    foreign key (clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    references public.clinic_doctors(clinic_id, id, doctor_profile_id, user_id)
    on delete restrict,
  constraint appointments_duration_bounds_check check (
    appointment_duration_minutes in (10, 15, 20, 30)
    and pg_catalog.isfinite(start_at)
    and pg_catalog.isfinite(end_at)
    and end_at > start_at
    and pg_catalog.date_part('second', start_at at time zone 'UTC') = 0
    and pg_catalog.date_part('second', end_at at time zone 'UTC') = 0
    and extract(epoch from (end_at - start_at)) = (appointment_duration_minutes * 60)::double precision
  ),
  constraint appointments_phase34_status_check check (
    status = 'scheduled'::public.appointment_status
  ),
  constraint appointments_phase34_source_check check (
    booking_source = 'staff'::public.appointment_booking_source
  ),
  constraint appointments_practitioner_no_overlap exclude using gist (
    doctor_profile_id extensions.gist_uuid_ops with =,
    pg_catalog.tstzrange(start_at, end_at, '[)') with &&
  ) where (status in ('scheduled', 'checked_in', 'in_progress', 'completed')),
  constraint appointments_patient_no_overlap exclude using gist (
    clinic_id extensions.gist_uuid_ops with =,
    patient_id extensions.gist_uuid_ops with =,
    pg_catalog.tstzrange(start_at, end_at, '[)') with &&
  ) where (status in ('scheduled', 'checked_in', 'in_progress', 'completed'))
);

create index idx_appointments_clinic_doctor_fk
  on public.appointments (clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id, start_at);

create index idx_appointments_clinic_patient_date
  on public.appointments (clinic_id, patient_id, appointment_date, start_at);

create index idx_appointments_clinic_date_start
  on public.appointments (clinic_id, appointment_date, start_at, id);

create index idx_appointments_clinic_doctor_user_date
  on public.appointments (clinic_id, doctor_user_id, appointment_date, start_at, id);

create index idx_appointments_created_by
  on public.appointments (created_by);

create index idx_appointments_updated_by
  on public.appointments (updated_by)
  where updated_by is not null;

-- 4. Updated-at & Strict Phase 3.4 Immutability Trigger
create trigger set_appointments_updated_at
  before update on public.appointments
  for each row
  execute function public.set_updated_at();

create or replace function private.guard_appointment_invariants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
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
       or old.appointment_date is distinct from new.appointment_date
       or old.start_at is distinct from new.start_at
       or old.end_at is distinct from new.end_at
       or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
       or old.consultation_fee is distinct from new.consultation_fee
       or old.currency is distinct from new.currency
       or old.timezone is distinct from new.timezone
       or old.schedule_version is distinct from new.schedule_version
       or old.status is distinct from new.status
       or old.booking_source is distinct from new.booking_source
       or old.idempotency_key is distinct from new.idempotency_key
       or old.request_hash is distinct from new.request_hash
       or old.version is distinct from new.version
       or old.created_by is distinct from new.created_by
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable appointment fields cannot be modified'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.guard_appointment_invariants()
  from public, anon, authenticated, service_role;

create trigger guard_appointment_invariants
  before insert or update on public.appointments
  for each row
  execute function private.guard_appointment_invariants();

-- 5. RPC-Only Access & Defense-in-Depth RLS
alter table public.appointments enable row level security;
revoke all on table public.appointments from public, anon, authenticated;
grant all on table public.appointments to service_role;

create policy "appointments_select_authorized"
  on public.appointments for select
  to authenticated
  using (
    private.has_clinic_role(clinic_id, array['owner', 'manager', 'receptionist']::public.clinic_role[])
    or (
      private.has_clinic_role(clinic_id, array['doctor']::public.clinic_role[])
      and doctor_user_id = (select auth.uid())
      and private.is_active_clinic_practitioner(clinic_id)
    )
  );

-- 6. Extend rate-limit buckets
create or replace function private.consume_rate_limit(p_bucket text, p_subject text)
returns table(
  allowed boolean,
  attempts integer,
  limit_value integer,
  retry_after_seconds integer,
  window_reset_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_limit integer;
  v_window_seconds integer;
  v_subject text := pg_catalog.btrim(coalesce(p_subject, ''));
  v_now timestamptz := now();
  v_epoch bigint;
  v_window_start timestamptz;
  v_expires_at timestamptz;
  v_retry_after integer;
  v_attempts integer;
begin
  case p_bucket
    when 'slug_check' then
      v_limit := 30;
      v_window_seconds := 60;
    when 'clinic_create' then
      v_limit := 10;
      v_window_seconds := 600;
    when 'invite_write' then
      v_limit := 20;
      v_window_seconds := 3600;
    when 'invite_inspect' then
      v_limit := 30;
      v_window_seconds := 600;
    when 'invite_accept' then
      v_limit := 30;
      v_window_seconds := 600;
    when 'staff_revoke' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'staff_role_update' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'staff_status_update' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'doctor_profile_write' then
      v_limit := 10;
      v_window_seconds := 600;
    when 'clinic_doctor_manage' then
      v_limit := 30;
      v_window_seconds := 600;
    when 'patient_create' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'patient_update' then
      v_limit := 90;
      v_window_seconds := 600;
    when 'patient_status_update' then
      v_limit := 30;
      v_window_seconds := 600;
    when 'patient_duplicate_check' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'patient_directory_read' then
      v_limit := 120;
      v_window_seconds := 600;
    when 'patient_detail_read' then
      v_limit := 90;
      v_window_seconds := 600;
    when 'schedule_read' then
      v_limit := 120;
      v_window_seconds := 600;
    when 'schedule_slots_read' then
      v_limit := 180;
      v_window_seconds := 600;
    when 'schedule_write' then
      v_limit := 30;
      v_window_seconds := 600;
    when 'schedule_exception_write' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'appointment_create' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'appointment_list_read' then
      v_limit := 120;
      v_window_seconds := 600;
    when 'appointment_detail_read' then
      v_limit := 90;
      v_window_seconds := 600;
    when 'appointment_summary_read' then
      v_limit := 120;
      v_window_seconds := 600;
    else
      raise exception 'Unsupported rate-limit bucket'
        using errcode = '22023';
  end case;

  if v_subject = '' or pg_catalog.char_length(v_subject) > 256 then
    raise exception 'Invalid rate-limit subject'
      using errcode = '22023';
  end if;

  v_epoch := pg_catalog.floor(extract(epoch from v_now))::bigint;
  v_window_start := pg_catalog.to_timestamp((v_epoch / v_window_seconds) * v_window_seconds);
  v_expires_at := v_window_start + pg_catalog.make_interval(secs => v_window_seconds);
  v_retry_after := greatest(1, pg_catalog.ceil(extract(epoch from (v_expires_at - v_now)))::integer);

  insert into private.rate_limits as rl (
    bucket,
    subject,
    window_start,
    attempts,
    expires_at,
    created_at,
    updated_at
  )
  values (
    p_bucket,
    v_subject,
    v_window_start,
    1,
    v_expires_at,
    v_now,
    v_now
  )
  on conflict (bucket, subject, window_start) do update
  set
    attempts = least(rl.attempts + 1, v_limit + 1),
    updated_at = v_now
  returning rl.attempts into v_attempts;

  if v_attempts = 1 and pg_catalog.random() < 0.1 then
    with stale as (
      select rl.ctid
      from private.rate_limits rl
      where rl.expires_at <= v_now - interval '1 hour'
      order by rl.expires_at asc
      limit 25
    )
    delete from private.rate_limits rl
    using stale s
    where rl.ctid = s.ctid;
  end if;

  return query
  select
    (v_attempts <= v_limit) as allowed,
    v_attempts as attempts,
    v_limit as limit_value,
    case
      when v_attempts <= v_limit then 0
      else v_retry_after
    end as retry_after_seconds,
    v_expires_at as window_reset_at;
end;
$function$;

-- 7. Internal Helpers: Counter, Request Hash & Shared Candidate Slot Engine
create or replace function private.next_appointment_code(p_clinic_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_next bigint;
begin
  insert into private.clinic_appointment_counters as cac (clinic_id, last_value, updated_at)
  values (p_clinic_id, 1, now())
  on conflict (clinic_id) do update
    set last_value = cac.last_value + 1,
        updated_at = now()
    where cac.last_value < 9999999999
  returning cac.last_value into v_next;

  if not found then
    raise exception 'Clinic appointment reference limit has been reached'
      using errcode = '54000';
  end if;

  return 'APT-' || pg_catalog.lpad(
    v_next::text,
    greatest(6, pg_catalog.char_length(v_next::text)),
    '0'
  );
end;
$$;

revoke all on function private.next_appointment_code(uuid)
  from public, anon, authenticated, service_role;

create or replace function private.compute_appointment_request_hash(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_clinic_doctor_id uuid,
  p_start_at timestamptz,
  p_expected_schedule_version integer
)
returns text
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.encode(
    extensions.digest(
      pg_catalog.jsonb_build_object(
        'clinic_id', p_clinic_id::text,
        'patient_id', p_patient_id::text,
        'clinic_doctor_id', p_clinic_doctor_id::text,
        'start_at_utc', pg_catalog.to_char(p_start_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'expected_schedule_version', p_expected_schedule_version
      )::text,
      'sha256'
    ),
    'hex'
  );
$$;

revoke all on function private.compute_appointment_request_hash(uuid, uuid, uuid, timestamptz, integer)
  from public, anon, authenticated, service_role;

create or replace function private.list_doctor_candidate_slots(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_duration_minutes integer,
  p_schedule_version integer,
  p_clinic_tz text,
  p_start_date date,
  p_end_date date,
  p_live_now timestamptz
)
returns table(
  slot_date date,
  slot_start_at timestamptz,
  slot_end_at timestamptz,
  start_local_time text,
  end_local_time text,
  duration_minutes integer,
  schedule_source text,
  schedule_version integer,
  clinic_timezone text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cur_date date := p_start_date;
  v_has_exceptions boolean;
  v_has_full_day_off boolean;
  v_int record;
  v_cur_min integer;
  v_end_min integer;
  v_slot_start timestamptz;
  v_slot_end timestamptz;
  v_emitted integer := 0;
  v_max_slots constant integer := 5000;
begin
  while v_cur_date <= p_end_date loop
    select
      count(*) > 0,
      coalesce(bool_or(e.exception_type = 'full_day_off'::public.schedule_exception_type), false)
    into v_has_exceptions, v_has_full_day_off
    from public.doctor_schedule_exceptions e
    where e.clinic_id = p_clinic_id
      and e.clinic_doctor_id = p_clinic_doctor_id
      and e.exception_date = v_cur_date;

    if not v_has_full_day_off then
      for v_int in
        select
          src.start_min,
          src.end_min,
          src.source_kind
        from (
          select
            e.effective_start_minute as start_min,
            e.effective_end_minute as end_min,
            'custom_window'::text as source_kind
          from public.doctor_schedule_exceptions e
          where v_has_exceptions
            and e.clinic_id = p_clinic_id
            and e.clinic_doctor_id = p_clinic_doctor_id
            and e.exception_date = v_cur_date
            and e.exception_type = 'custom_window'::public.schedule_exception_type

          union all

          select
            w.start_minute as start_min,
            w.end_minute as end_min,
            'weekly'::text as source_kind
          from public.doctor_weekly_availability w
          where not v_has_exceptions
            and w.clinic_id = p_clinic_id
            and w.clinic_doctor_id = p_clinic_doctor_id
            and w.day_of_week = pg_catalog.date_part('dow', v_cur_date)::smallint
        ) src
        order by src.start_min asc
      loop
        v_cur_min := v_int.start_min;
        while v_cur_min + p_duration_minutes <= v_int.end_min loop
          v_end_min := v_cur_min + p_duration_minutes;
          v_slot_start := (
            v_cur_date::timestamp + pg_catalog.make_interval(mins => v_cur_min)
          ) at time zone p_clinic_tz;
          v_slot_end := (
            (v_cur_date + (v_end_min / 1440))::timestamp
            + pg_catalog.make_interval(mins => (v_end_min % 1440))
          ) at time zone p_clinic_tz;

          if v_slot_start > p_live_now then
            v_emitted := v_emitted + 1;
            if v_emitted > v_max_slots then
              raise exception 'Calculated slot response exceeded maximum bounded limit'
                using errcode = '22023';
            end if;

            slot_date := v_cur_date;
            slot_start_at := v_slot_start;
            slot_end_at := v_slot_end;
            start_local_time :=
              pg_catalog.lpad((v_cur_min / 60)::text, 2, '0')
              || ':'
              || pg_catalog.lpad((v_cur_min % 60)::text, 2, '0');
            end_local_time :=
              pg_catalog.lpad((v_end_min / 60)::text, 2, '0')
              || ':'
              || pg_catalog.lpad((v_end_min % 60)::text, 2, '0');
            duration_minutes := p_duration_minutes;
            schedule_source := v_int.source_kind;
            schedule_version := p_schedule_version;
            clinic_timezone := p_clinic_tz;
            return next;
          end if;

          v_cur_min := v_cur_min + p_duration_minutes;
        end loop;
      end loop;
    end if;

    v_cur_date := v_cur_date + 1;
  end loop;
end;
$$;

revoke all on function private.list_doctor_candidate_slots(uuid, uuid, integer, integer, text, date, date, timestamptz)
  from public, anon, authenticated, service_role;

