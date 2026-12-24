-- Phase 3.3: Doctor Availability and Scheduling
-- Install btree_gist in extensions, add schedule_version to clinic_doctors,
-- create doctor_weekly_availability and doctor_schedule_exceptions with GiST exclusion
-- constraints, bounded persistent rate limits, updated doctor RPCs, and 5 schedule RPCs.

create extension if not exists btree_gist with schema extensions;

create type public.schedule_exception_type as enum (
  'full_day_off',
  'custom_window'
);

create type public.schedule_exception_reason as enum (
  'doctor_leave',
  'clinic_holiday',
  'partial_leave',
  'extra_hours',
  'schedule_override'
);

alter table public.clinic_doctors
  add column schedule_version integer not null default 1
  constraint clinic_doctors_schedule_version_check check (schedule_version >= 1);

create table public.doctor_weekly_availability (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  clinic_doctor_id uuid not null,
  day_of_week smallint not null
    constraint doctor_weekly_availability_day_check check (day_of_week >= 0 and day_of_week <= 6),
  start_time time not null,
  end_time time not null,
  start_minute integer generated always as (
    (pg_catalog.date_part('epoch', start_time))::integer / 60
  ) stored,
  end_minute integer generated always as (
    (pg_catalog.date_part('epoch', end_time))::integer / 60
  ) stored,
  created_by uuid not null references public.profiles (id) on delete restrict,
  updated_by uuid references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint doctor_weekly_availability_clinic_doctor_fkey
    foreign key (clinic_id, clinic_doctor_id)
    references public.clinic_doctors (clinic_id, id)
    on delete restrict,
  constraint doctor_weekly_availability_whole_minute_check check (
    pg_catalog.date_part('second', start_time) = 0
    and pg_catalog.date_part('second', end_time) = 0
  ),
  constraint doctor_weekly_availability_time_order_check check (
    start_time >= time '00:00:00'
    and end_time <= time '24:00:00'
    and start_time < end_time
  ),
  constraint doctor_weekly_availability_minute_bounds_check check (
    start_minute >= 0
    and end_minute <= 1440
    and start_minute < end_minute
  ),
  constraint doctor_weekly_availability_no_overlap exclude using gist (
    clinic_doctor_id extensions.gist_uuid_ops with =,
    day_of_week extensions.gist_int2_ops with =,
    pg_catalog.int4range(start_minute, end_minute, '[)') with &&
  )
);

create index idx_doctor_weekly_availability_lookup
  on public.doctor_weekly_availability (clinic_id, clinic_doctor_id, day_of_week, start_minute);

create index idx_doctor_weekly_availability_created_by
  on public.doctor_weekly_availability (created_by);

create index idx_doctor_weekly_availability_updated_by
  on public.doctor_weekly_availability (updated_by)
  where updated_by is not null;

create table public.doctor_schedule_exceptions (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  clinic_doctor_id uuid not null,
  exception_date date not null,
  exception_type public.schedule_exception_type not null,
  reason_category public.schedule_exception_reason not null,
  start_time time,
  end_time time,
  effective_start_minute integer generated always as (
    case
      when exception_type = 'full_day_off'::public.schedule_exception_type then 0
      else (pg_catalog.date_part('epoch', start_time))::integer / 60
    end
  ) stored,
  effective_end_minute integer generated always as (
    case
      when exception_type = 'full_day_off'::public.schedule_exception_type then 1440
      else (pg_catalog.date_part('epoch', end_time))::integer / 60
    end
  ) stored,
  created_by uuid not null references public.profiles (id) on delete restrict,
  updated_by uuid references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint doctor_schedule_exceptions_clinic_doctor_fkey
    foreign key (clinic_id, clinic_doctor_id)
    references public.clinic_doctors (clinic_id, id)
    on delete restrict,
  constraint doctor_schedule_exceptions_shape_check check (
    (
      exception_type = 'full_day_off'::public.schedule_exception_type
      and start_time is null
      and end_time is null
      and reason_category in (
        'doctor_leave'::public.schedule_exception_reason,
        'clinic_holiday'::public.schedule_exception_reason,
        'schedule_override'::public.schedule_exception_reason
      )
      and effective_start_minute = 0
      and effective_end_minute = 1440
    )
    or (
      exception_type = 'custom_window'::public.schedule_exception_type
      and start_time is not null
      and end_time is not null
      and pg_catalog.date_part('second', start_time) = 0
      and pg_catalog.date_part('second', end_time) = 0
      and start_time >= time '00:00:00'
      and end_time <= time '24:00:00'
      and start_time < end_time
      and effective_start_minute >= 0
      and effective_end_minute <= 1440
      and effective_start_minute < effective_end_minute
    )
  ),
  constraint doctor_schedule_exceptions_no_overlap exclude using gist (
    clinic_doctor_id extensions.gist_uuid_ops with =,
    exception_date extensions.gist_date_ops with =,
    pg_catalog.int4range(effective_start_minute, effective_end_minute, '[)') with &&
  )
);

create index idx_doctor_schedule_exceptions_lookup
  on public.doctor_schedule_exceptions (clinic_id, clinic_doctor_id, exception_date, effective_start_minute);

create index idx_doctor_schedule_exceptions_created_by
  on public.doctor_schedule_exceptions (created_by);

create index idx_doctor_schedule_exceptions_updated_by
  on public.doctor_schedule_exceptions (updated_by)
  where updated_by is not null;

alter table public.doctor_weekly_availability enable row level security;
alter table public.doctor_schedule_exceptions enable row level security;

create policy doctor_weekly_availability_deny_direct
  on public.doctor_weekly_availability
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);

create policy doctor_schedule_exceptions_deny_direct
  on public.doctor_schedule_exceptions
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);

revoke all on table public.doctor_weekly_availability from public, anon, authenticated;
revoke all on table public.doctor_schedule_exceptions from public, anon, authenticated;

grant select, insert, update, delete on table public.doctor_weekly_availability to service_role;
grant select, insert, update, delete on table public.doctor_schedule_exceptions to service_role;

create or replace function private.guard_schedule_row_immutability()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if new.id is distinct from old.id
     or new.clinic_id is distinct from old.clinic_id
     or new.clinic_doctor_id is distinct from old.clinic_doctor_id
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'Schedule identity and audit fields cannot be modified'
      using errcode = '42501';
  end if;
  return new;
end;
$function$;

create trigger set_doctor_weekly_availability_updated_at
  before update on public.doctor_weekly_availability
  for each row execute function public.set_updated_at();

create trigger guard_doctor_weekly_availability_immutability
  before update on public.doctor_weekly_availability
  for each row execute function private.guard_schedule_row_immutability();

create trigger set_doctor_schedule_exceptions_updated_at
  before update on public.doctor_schedule_exceptions
  for each row execute function public.set_updated_at();

create trigger guard_doctor_schedule_exceptions_immutability
  before update on public.doctor_schedule_exceptions
  for each row execute function private.guard_schedule_row_immutability();

create or replace function private.parse_schedule_time_text(
  p_raw text,
  p_allow_2400 boolean default false
)
returns time
language plpgsql
immutable
set search_path to ''
as $function$
declare
  v_trimmed text;
begin
  if p_raw is null then
    raise exception 'Time value is required'
      using errcode = '22023';
  end if;

  v_trimmed := pg_catalog.btrim(p_raw);

  if p_allow_2400 then
    if v_trimmed !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)(:00)?$' then
      raise exception 'Invalid end time format. Use whole minutes from 00:01 to 24:00.'
        using errcode = '22023';
    end if;
  else
    if v_trimmed !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:00)?$' then
      raise exception 'Invalid start time format. Use whole minutes from 00:00 to 23:59.'
        using errcode = '22023';
    end if;
  end if;

  if pg_catalog.char_length(v_trimmed) = 5 then
    v_trimmed := v_trimmed || ':00';
  end if;

  return v_trimmed::time;
end;
$function$;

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
set search_path to ''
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

-- Update get_clinic_doctors / get_clinic_doctor_details to expose schedule_version
drop function if exists public.get_clinic_doctor_details(uuid, uuid);
drop function if exists private.get_clinic_doctor_details(uuid, uuid);
drop function if exists public.get_clinic_doctors(uuid);
drop function if exists private.get_clinic_doctors(uuid);

create function private.get_clinic_doctors(p_clinic_id uuid)
returns table(
  clinic_doctor_id uuid,
  clinic_id uuid,
  is_own_profile boolean,
  member_role public.clinic_role,
  member_status public.clinic_member_status,
  doctor_status public.clinic_doctor_status,
  professional_name text,
  specialization text,
  qualifications text,
  registration_number text,
  registration_council text,
  years_of_experience integer,
  bio text,
  avatar_url text,
  consultation_fee numeric,
  appointment_duration integer,
  schedule_version integer,
  currency text,
  online_booking_enabled boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_can_view_history boolean;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if not private.is_clinic_member(p_clinic_id) then
    raise exception 'You are not authorized to view doctors for this clinic'
      using errcode = '42501';
  end if;

  v_can_view_history := private.has_clinic_role(
    p_clinic_id,
    array['owner', 'manager']::public.clinic_role[]
  );

  return query
  select
    cd.id as clinic_doctor_id,
    cd.clinic_id,
    (cd.user_id = v_user_id) as is_own_profile,
    cm.role as member_role,
    cm.status as member_status,
    cd.status as doctor_status,
    dp.professional_name,
    dp.specialization,
    dp.qualifications,
    dp.registration_number,
    dp.registration_council,
    dp.years_of_experience,
    dp.bio,
    p.avatar_url,
    cd.consultation_fee,
    cd.appointment_duration,
    cd.schedule_version,
    cs.currency,
    cd.online_booking_enabled,
    cd.created_at,
    cd.updated_at
  from public.clinic_doctors cd
  join public.clinics c on c.id = cd.clinic_id
  join public.clinic_settings cs on cs.clinic_id = cd.clinic_id
  join public.clinic_members cm on cm.id = cd.clinic_member_id and cm.clinic_id = cd.clinic_id
  join public.doctor_profiles dp on dp.id = cd.doctor_profile_id and dp.user_id = cd.user_id
  join public.profiles p on p.id = cd.user_id
  where cd.clinic_id = p_clinic_id
    and c.status = 'active'::public.clinic_status
    and (
      v_can_view_history
      or cd.user_id = v_user_id
      or (
        cd.status = 'active'::public.clinic_doctor_status
        and cm.status = 'active'::public.clinic_member_status
      )
    )
  order by
    case cd.status
      when 'active'::public.clinic_doctor_status then 0
      when 'suspended'::public.clinic_doctor_status then 1
      else 2
    end,
    dp.professional_name asc;
end;
$function$;

create function public.get_clinic_doctors(p_clinic_id uuid)
returns table(
  clinic_doctor_id uuid,
  clinic_id uuid,
  is_own_profile boolean,
  member_role public.clinic_role,
  member_status public.clinic_member_status,
  doctor_status public.clinic_doctor_status,
  professional_name text,
  specialization text,
  qualifications text,
  registration_number text,
  registration_council text,
  years_of_experience integer,
  bio text,
  avatar_url text,
  consultation_fee numeric,
  appointment_duration integer,
  schedule_version integer,
  currency text,
  online_booking_enabled boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language sql
stable
set search_path to ''
as $function$
  select * from private.get_clinic_doctors(p_clinic_id);
$function$;

create function private.get_clinic_doctor_details(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid
)
returns table(
  clinic_doctor_id uuid,
  clinic_id uuid,
  is_own_profile boolean,
  member_role public.clinic_role,
  member_status public.clinic_member_status,
  doctor_status public.clinic_doctor_status,
  professional_name text,
  specialization text,
  qualifications text,
  registration_number text,
  registration_council text,
  years_of_experience integer,
  bio text,
  avatar_url text,
  consultation_fee numeric,
  appointment_duration integer,
  schedule_version integer,
  currency text,
  online_booking_enabled boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  return query
  select d.*
  from private.get_clinic_doctors(p_clinic_id) d
  where d.clinic_doctor_id = p_clinic_doctor_id;
end;
$function$;

create function public.get_clinic_doctor_details(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid
)
returns table(
  clinic_doctor_id uuid,
  clinic_id uuid,
  is_own_profile boolean,
  member_role public.clinic_role,
  member_status public.clinic_member_status,
  doctor_status public.clinic_doctor_status,
  professional_name text,
  specialization text,
  qualifications text,
  registration_number text,
  registration_council text,
  years_of_experience integer,
  bio text,
  avatar_url text,
  consultation_fee numeric,
  appointment_duration integer,
  schedule_version integer,
  currency text,
  online_booking_enabled boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language sql
stable
set search_path to ''
as $function$
  select * from private.get_clinic_doctor_details(p_clinic_id, p_clinic_doctor_id);
$function$;

-- Update update_clinic_doctor_settings with expected_schedule_version, schedule_version bump on duration change, and deterministic member locking
drop function if exists public.update_clinic_doctor_settings(uuid, uuid, numeric, integer, boolean);
drop function if exists private.update_clinic_doctor_settings(uuid, uuid, numeric, integer, boolean);

create function private.update_clinic_doctor_settings(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_consultation_fee numeric,
  p_appointment_duration integer,
  p_online_booking_enabled boolean default false,
  p_expected_schedule_version integer default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_target_member_id uuid;
  v_rl record;
  v_existing public.clinic_doctors;
  v_updated public.clinic_doctors;
  v_fee numeric(10, 2);
  v_new_schedule_version integer;
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and doctor association identifiers are required.');
  end if;

  if p_expected_schedule_version is not null and p_expected_schedule_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Schedule version must be positive.');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for doctor management.');
  end if;

  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can update doctor practice settings.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('clinic_doctor_manage', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many doctor management updates. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    if coalesce(p_online_booking_enabled, false) is distinct from false then
      raise exception 'Online booking cannot be enabled in the current release'
        using errcode = '22023';
    end if;

    if p_consultation_fee is null
       or p_consultation_fee = 'NaN'::numeric
       or p_consultation_fee = 'Infinity'::numeric
       or p_consultation_fee = '-Infinity'::numeric
       or p_consultation_fee < 0.00
       or p_consultation_fee > 1000000.00
       or p_consultation_fee <> pg_catalog.round(p_consultation_fee, 2) then
      raise exception 'Consultation fee must be a finite amount between 0.00 and 1000000.00 with at most 2 decimal places'
        using errcode = '22023';
    end if;
    v_fee := pg_catalog.round(p_consultation_fee, 2);

    if p_appointment_duration is null or p_appointment_duration not in (10, 15, 20, 30) then
      raise exception 'Appointment duration must be 10, 15, 20, or 30 minutes'
        using errcode = '22023';
    end if;

    -- Lock caller & target clinic_members deterministically by id before clinic_doctors FOR UPDATE
    select cd.clinic_member_id
    into v_target_member_id
    from public.clinic_doctors cd
    where cd.id = p_clinic_doctor_id
      and cd.clinic_id = p_clinic_id;

    if not found or v_target_member_id is null then
      raise exception 'Doctor association not found in this clinic'
        using errcode = 'P0002';
    end if;

    perform cm.id
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (v_owner_member.id, v_target_member_id)
    order by cm.id asc
    for share;

    select *
    into v_existing
    from public.clinic_doctors cd
    where cd.id = p_clinic_doctor_id
      and cd.clinic_id = p_clinic_id
    for update;

    if not found then
      raise exception 'Doctor association not found in this clinic'
        using errcode = 'P0002';
    end if;

    if v_existing.status = 'inactive'::public.clinic_doctor_status then
      raise exception 'Reactivate this doctor association before modifying clinic settings'
        using errcode = 'P0001';
    end if;

    if p_expected_schedule_version is not null
       and v_existing.schedule_version is distinct from p_expected_schedule_version
       and p_appointment_duration is distinct from v_existing.appointment_duration then
      return private.rpc_error_response(
        409,
        'STALE_WRITE',
        'Schedule configuration changed in another session. Reload before modifying consultation duration.'
      );
    end if;

    v_new_schedule_version := case
      when p_appointment_duration is distinct from v_existing.appointment_duration
        then v_existing.schedule_version + 1
      else v_existing.schedule_version
    end;

    update public.clinic_doctors cd
    set
      consultation_fee = v_fee,
      appointment_duration = p_appointment_duration,
      schedule_version = v_new_schedule_version
    where cd.id = v_existing.id
    returning * into v_updated;

    if v_existing.consultation_fee is distinct from v_updated.consultation_fee
       or v_existing.appointment_duration is distinct from v_updated.appointment_duration then
      insert into public.audit_logs (
        clinic_id,
        actor_id,
        action,
        entity_type,
        entity_id,
        metadata
      )
      values (
        p_clinic_id,
        v_user_id,
        'clinic_doctor.settings_updated',
        'clinic_doctor',
        v_updated.id::text,
        pg_catalog.jsonb_build_object(
          'target_user_id', v_updated.user_id,
          'old_fee', v_existing.consultation_fee,
          'new_fee', v_updated.consultation_fee,
          'old_duration', v_existing.appointment_duration,
          'new_duration', v_updated.appointment_duration,
          'old_schedule_version', v_existing.schedule_version,
          'new_schedule_version', v_updated.schedule_version
        )
      );
    end if;

    return private.rpc_success_response(
      'Doctor clinic configuration updated successfully.',
      pg_catalog.jsonb_build_object(
        'id', v_updated.id,
        'clinic_id', v_updated.clinic_id,
        'consultation_fee', v_updated.consultation_fee,
        'appointment_duration', v_updated.appointment_duration,
        'schedule_version', v_updated.schedule_version,
        'online_booking_enabled', v_updated.online_booking_enabled,
        'status', v_updated.status,
        'updated_at', v_updated.updated_at
      )
    );
  exception
    when sqlstate 'P0002' then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Doctor association not found in this clinic.');
    when sqlstate 'P0001' then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Reactivate this doctor association before modifying clinic settings.');
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid clinic doctor settings.'));
  end;
end;
$function$;

create function public.update_clinic_doctor_settings(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_consultation_fee numeric,
  p_appointment_duration integer,
  p_online_booking_enabled boolean default false,
  p_expected_schedule_version integer default null
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.update_clinic_doctor_settings(
    p_clinic_id,
    p_clinic_doctor_id,
    p_consultation_fee,
    p_appointment_duration,
    p_online_booking_enabled,
    p_expected_schedule_version
  );
$function$;

-- 1) Read weekly availability and schedule metadata
create or replace function private.get_clinic_doctor_schedule(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_caller public.clinic_members;
  v_rl record;
  v_doc record;
  v_weekly_intervals jsonb := '[]'::jsonb;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and doctor association identifiers are required.');
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verified email is required.');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select *
  into v_caller
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status;

  if not found or v_caller.role not in (
    'owner'::public.clinic_role,
    'manager'::public.clinic_role,
    'receptionist'::public.clinic_role,
    'doctor'::public.clinic_role
  ) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'You are not authorized to view clinic schedules.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('schedule_read', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many schedule read requests. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  select coalesce(cs.timezone, 'Asia/Kolkata')
  into v_clinic_tz
  from public.clinic_settings cs
  where cs.clinic_id = p_clinic_id;

  select
    cd.id as clinic_doctor_id,
    cd.clinic_id,
    cd.user_id,
    cd.status as doctor_status,
    cd.appointment_duration,
    cd.schedule_version,
    cd.updated_at,
    cm.role as member_role,
    cm.status as member_status,
    dp.professional_name,
    dp.specialization
  into v_doc
  from public.clinic_doctors cd
  join public.clinic_members cm
    on cm.id = cd.clinic_member_id and cm.clinic_id = cd.clinic_id
  join public.doctor_profiles dp
    on dp.id = cd.doctor_profile_id and dp.user_id = cd.user_id
  where cd.clinic_id = p_clinic_id
    and cd.id = p_clinic_doctor_id
    and (
      v_caller.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role)
      or (
        v_caller.role = 'receptionist'::public.clinic_role
        and cd.status = 'active'::public.clinic_doctor_status
        and cm.status = 'active'::public.clinic_member_status
        and cm.role in ('owner'::public.clinic_role, 'doctor'::public.clinic_role)
      )
      or (
        v_caller.role = 'doctor'::public.clinic_role
        and cd.user_id = v_user_id
        and cd.status = 'active'::public.clinic_doctor_status
        and cm.status = 'active'::public.clinic_member_status
      )
    );

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Doctor schedule not found in this clinic.');
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', w.id,
        'day_of_week', w.day_of_week,
        'start_time', pg_catalog.lpad((w.start_minute / 60)::text, 2, '0') || ':' || pg_catalog.lpad((w.start_minute % 60)::text, 2, '0'),
        'end_time', pg_catalog.lpad((w.end_minute / 60)::text, 2, '0') || ':' || pg_catalog.lpad((w.end_minute % 60)::text, 2, '0'),
        'start_minute', w.start_minute,
        'end_minute', w.end_minute,
        'updated_at', w.updated_at
      )
      order by w.day_of_week asc, w.start_minute asc
    ),
    '[]'::jsonb
  )
  into v_weekly_intervals
  from public.doctor_weekly_availability w
  where w.clinic_id = p_clinic_id
    and w.clinic_doctor_id = v_doc.clinic_doctor_id;

  return private.rpc_success_response(
    'Doctor schedule loaded.',
    pg_catalog.jsonb_build_object(
      'clinic_doctor_id', v_doc.clinic_doctor_id,
      'clinic_id', v_doc.clinic_id,
      'is_own_profile', (v_doc.user_id = v_user_id),
      'professional_name', v_doc.professional_name,
      'specialization', v_doc.specialization,
      'doctor_status', v_doc.doctor_status,
      'member_role', v_doc.member_role,
      'member_status', v_doc.member_status,
      'appointment_duration', v_doc.appointment_duration,
      'schedule_version', v_doc.schedule_version,
      'clinic_timezone', v_clinic_tz,
      'clinic_today', ((now() at time zone v_clinic_tz)::date)::text,
      'weekly_intervals', v_weekly_intervals
    )
  );
end;
$function$;

create or replace function public.get_clinic_doctor_schedule(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.get_clinic_doctor_schedule(p_clinic_id, p_clinic_doctor_id);
$function$;

-- 2) Atomic replacement of all recurring weekly availability rows
create or replace function private.replace_doctor_weekly_schedule(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_expected_schedule_version integer,
  p_intervals jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_caller public.clinic_members;
  v_target_member_id uuid;
  v_target_member public.clinic_members;
  v_rl record;
  v_cd public.clinic_doctors;
  v_updated_cd public.clinic_doctors;
  v_elem jsonb;
  v_day smallint;
  v_start_time time;
  v_end_time time;
  v_day_counts integer[] := array[0, 0, 0, 0, 0, 0, 0];
  v_interval_count integer := 0;
  v_active_days_count integer := 0;
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and doctor association identifiers are required.');
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verified email is required.');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for schedule updates.');
  end if;

  select *
  into v_caller
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
  for share;

  if not found or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners and managers can manage doctor schedules.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('schedule_write', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many schedule updates. Please wait before saving again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    if p_expected_schedule_version is null or p_expected_schedule_version < 1 then
      raise exception 'Expected schedule version is required'
        using errcode = '22023';
    end if;

    if p_intervals is null or pg_catalog.jsonb_typeof(p_intervals) <> 'array' then
      raise exception 'Weekly schedule intervals must be provided as an array'
        using errcode = '22023';
    end if;

    v_interval_count := pg_catalog.jsonb_array_length(p_intervals);
    if v_interval_count > 84 then
      raise exception 'Weekly schedules cannot exceed 84 total intervals across 7 days'
        using errcode = '22023';
    end if;

    -- Lock target membership & caller membership deterministically before clinic_doctors FOR UPDATE
    select cd.clinic_member_id
    into v_target_member_id
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id
      and cd.id = p_clinic_doctor_id;

    if not found or v_target_member_id is null then
      raise exception 'Doctor schedule target not found in this clinic'
        using errcode = 'P0002';
    end if;

    perform cm.id
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (v_caller.id, v_target_member_id)
    order by cm.id asc
    for share;

    select *
    into v_target_member
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id = v_target_member_id;

    select *
    into v_cd
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id
      and cd.id = p_clinic_doctor_id
    for update;

    if not found then
      raise exception 'Doctor schedule target not found in this clinic'
        using errcode = 'P0002';
    end if;

    if v_cd.status is distinct from 'active'::public.clinic_doctor_status
       or v_target_member.status is distinct from 'active'::public.clinic_member_status
       or v_target_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
      return private.rpc_error_response(
        409,
        'INVALID_STATE',
        'Weekly schedules can only be updated while the clinic doctor association is active.'
      );
    end if;

    if v_cd.schedule_version is distinct from p_expected_schedule_version then
      return private.rpc_error_response(
        409,
        'STALE_WRITE',
        'This doctor schedule was updated by another session. Reload the latest schedule before saving.'
      );
    end if;

    delete from public.doctor_weekly_availability w
    where w.clinic_id = p_clinic_id
      and w.clinic_doctor_id = v_cd.id;

    for v_elem in
      select value
      from pg_catalog.jsonb_array_elements(p_intervals)
    loop
      if pg_catalog.jsonb_typeof(v_elem) <> 'object' then
        raise exception 'Each weekly schedule entry must be a JSON object'
          using errcode = '22023';
      end if;

      if pg_catalog.jsonb_typeof(v_elem->'day_of_week') <> 'number'
         or (v_elem->>'day_of_week') !~ '^[0-6]$' then
        raise exception 'day_of_week must be an integer between 0 (Sunday) and 6 (Saturday)'
          using errcode = '22023';
      end if;

      if pg_catalog.jsonb_typeof(v_elem->'start_time') <> 'string'
         or pg_catalog.jsonb_typeof(v_elem->'end_time') <> 'string' then
        raise exception 'start_time and end_time must be formatted as HH:MM strings'
          using errcode = '22023';
      end if;

      v_day := (v_elem->>'day_of_week')::smallint;
      v_day_counts[v_day + 1] := v_day_counts[v_day + 1] + 1;
      if v_day_counts[v_day + 1] > 12 then
        raise exception 'A maximum of 12 shifts per weekday is allowed'
          using errcode = '22023';
      end if;

      v_start_time := private.parse_schedule_time_text(v_elem->>'start_time', false);
      v_end_time := private.parse_schedule_time_text(v_elem->>'end_time', true);

      if v_start_time >= v_end_time then
        raise exception 'End time must be strictly after start time; overnight shifts are not supported'
          using errcode = '22023';
      end if;

      insert into public.doctor_weekly_availability (
        clinic_id,
        clinic_doctor_id,
        day_of_week,
        start_time,
        end_time,
        created_by,
        updated_by
      )
      values (
        p_clinic_id,
        v_cd.id,
        v_day,
        v_start_time,
        v_end_time,
        v_user_id,
        v_user_id
      );
    end loop;

    select count(*)::integer
    into v_active_days_count
    from unnest(v_day_counts) as dc
    where dc > 0;

    update public.clinic_doctors cd
    set schedule_version = v_cd.schedule_version + 1
    where cd.id = v_cd.id
    returning * into v_updated_cd;

    insert into public.audit_logs (
      clinic_id,
      actor_id,
      action,
      entity_type,
      entity_id,
      metadata
    )
    values (
      p_clinic_id,
      v_user_id,
      'doctor_schedule.weekly_replaced',
      'clinic_doctor',
      v_cd.id::text,
      pg_catalog.jsonb_build_object(
        'target_user_id', v_cd.user_id,
        'old_schedule_version', v_cd.schedule_version,
        'new_schedule_version', v_updated_cd.schedule_version,
        'interval_count', v_interval_count,
        'active_days_count', v_active_days_count
      )
    );

    return private.rpc_success_response(
      'Weekly schedule updated successfully.',
      pg_catalog.jsonb_build_object(
        'clinic_doctor_id', v_cd.id,
        'clinic_id', p_clinic_id,
        'schedule_version', v_updated_cd.schedule_version,
        'interval_count', v_interval_count,
        'active_days_count', v_active_days_count,
        'updated_at', v_updated_cd.updated_at
      )
    );
  exception
    when sqlstate 'P0002' then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Doctor schedule target not found in this clinic.');
    when sqlstate '23P01' then
      return private.rpc_error_response(409, 'OVERLAP_CONFLICT', 'Schedule shifts on the same weekday cannot overlap.');
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid weekly schedule input.'));
  end;
end;
$function$;

create or replace function public.replace_doctor_weekly_schedule(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_expected_schedule_version integer,
  p_intervals jsonb
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.replace_doctor_weekly_schedule(
    p_clinic_id,
    p_clinic_doctor_id,
    p_expected_schedule_version,
    p_intervals
  );
$function$;

-- 3) Read date-specific schedule exceptions (max 31 days inclusive)
create or replace function private.get_doctor_schedule_exceptions(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_start_date date,
  p_end_date date
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_caller public.clinic_members;
  v_rl record;
  v_doc record;
  v_exceptions jsonb := '[]'::jsonb;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null or p_start_date is null or p_end_date is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, doctor association, and date range are required.');
  end if;

  if p_start_date > p_end_date then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Start date must be on or before end date.');
  end if;

  if (p_end_date - p_start_date + 1) > 31 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Schedule exception queries are limited to 31 calendar days inclusive.');
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verified email is required.');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select *
  into v_caller
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status;

  if not found or v_caller.role not in (
    'owner'::public.clinic_role,
    'manager'::public.clinic_role,
    'receptionist'::public.clinic_role,
    'doctor'::public.clinic_role
  ) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'You are not authorized to view doctor schedule exceptions.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('schedule_read', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many schedule read requests. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  select coalesce(cs.timezone, 'Asia/Kolkata')
  into v_clinic_tz
  from public.clinic_settings cs
  where cs.clinic_id = p_clinic_id;

  v_clinic_today := (now() at time zone v_clinic_tz)::date;

  if p_end_date > (v_clinic_today + 365) or p_start_date < (v_clinic_today - 365) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Date range must stay within 365 days of the clinic calendar date.');
  end if;

  select
    cd.id as clinic_doctor_id,
    cd.schedule_version,
    cd.status as doctor_status
  into v_doc
  from public.clinic_doctors cd
  join public.clinic_members cm
    on cm.id = cd.clinic_member_id and cm.clinic_id = cd.clinic_id
  where cd.clinic_id = p_clinic_id
    and cd.id = p_clinic_doctor_id
    and (
      v_caller.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role)
      or (
        v_caller.role = 'receptionist'::public.clinic_role
        and cd.status = 'active'::public.clinic_doctor_status
        and cm.status = 'active'::public.clinic_member_status
        and cm.role in ('owner'::public.clinic_role, 'doctor'::public.clinic_role)
      )
      or (
        v_caller.role = 'doctor'::public.clinic_role
        and cd.user_id = v_user_id
        and cd.status = 'active'::public.clinic_doctor_status
        and cm.status = 'active'::public.clinic_member_status
      )
    );

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Doctor schedule not found in this clinic.');
  end if;

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', e.id,
        'exception_date', e.exception_date::text,
        'exception_type', e.exception_type,
        'reason_category', e.reason_category,
        'start_time', case
          when e.exception_type = 'full_day_off'::public.schedule_exception_type then null
          else pg_catalog.lpad((e.effective_start_minute / 60)::text, 2, '0') || ':' || pg_catalog.lpad((e.effective_start_minute % 60)::text, 2, '0')
        end,
        'end_time', case
          when e.exception_type = 'full_day_off'::public.schedule_exception_type then null
          else pg_catalog.lpad((e.effective_end_minute / 60)::text, 2, '0') || ':' || pg_catalog.lpad((e.effective_end_minute % 60)::text, 2, '0')
        end,
        'effective_start_minute', e.effective_start_minute,
        'effective_end_minute', e.effective_end_minute,
        'updated_at', e.updated_at
      )
      order by e.exception_date asc, e.effective_start_minute asc
    ),
    '[]'::jsonb
  )
  into v_exceptions
  from public.doctor_schedule_exceptions e
  where e.clinic_id = p_clinic_id
    and e.clinic_doctor_id = v_doc.clinic_doctor_id
    and e.exception_date >= p_start_date
    and e.exception_date <= p_end_date;

  return private.rpc_success_response(
    'Schedule exceptions loaded.',
    pg_catalog.jsonb_build_object(
      'clinic_doctor_id', v_doc.clinic_doctor_id,
      'clinic_id', p_clinic_id,
      'schedule_version', v_doc.schedule_version,
      'clinic_timezone', v_clinic_tz,
      'clinic_today', v_clinic_today::text,
      'start_date', p_start_date::text,
      'end_date', p_end_date::text,
      'exceptions', v_exceptions
    )
  );
end;
$function$;

create or replace function public.get_doctor_schedule_exceptions(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_start_date date,
  p_end_date date
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.get_doctor_schedule_exceptions(
    p_clinic_id,
    p_clinic_doctor_id,
    p_start_date,
    p_end_date
  );
$function$;

-- 4) Atomic whole-date exception replacement (full_day_off | custom_windows | use_weekly_schedule)
create or replace function private.replace_doctor_date_schedule(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_exception_date date,
  p_expected_schedule_version integer,
  p_mode text,
  p_reason_category public.schedule_exception_reason default null,
  p_windows jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_caller public.clinic_members;
  v_target_member_id uuid;
  v_target_member public.clinic_members;
  v_rl record;
  v_cd public.clinic_doctors;
  v_updated_cd public.clinic_doctors;
  v_mode text := pg_catalog.btrim(coalesce(p_mode, ''));
  v_windows jsonb := coalesce(p_windows, '[]'::jsonb);
  v_window_count integer := 0;
  v_deleted_count integer := 0;
  v_elem jsonb;
  v_start_time time;
  v_end_time time;
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null or p_exception_date is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, doctor association, and exception date are required.');
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verified email is required.');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for schedule updates.');
  end if;

  select *
  into v_caller
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
  for share;

  if not found or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners and managers can manage date exceptions.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('schedule_exception_write', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many date exception updates. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    if p_expected_schedule_version is null or p_expected_schedule_version < 1 then
      raise exception 'Expected schedule version is required'
        using errcode = '22023';
    end if;

    if v_mode not in ('full_day_off', 'custom_windows', 'use_weekly_schedule') then
      raise exception 'Replacement mode must be full_day_off, custom_windows, or use_weekly_schedule'
        using errcode = '22023';
    end if;

    select coalesce(cs.timezone, 'Asia/Kolkata')
    into v_clinic_tz
    from public.clinic_settings cs
    where cs.clinic_id = p_clinic_id;

    v_clinic_today := (now() at time zone v_clinic_tz)::date;

    if p_exception_date < v_clinic_today then
      raise exception 'Past dates cannot be modified using date schedule exceptions'
        using errcode = '22023';
    end if;

    if p_exception_date > (v_clinic_today + 365) then
      raise exception 'Date exceptions can only be created up to 365 days ahead'
        using errcode = '22023';
    end if;

    if pg_catalog.jsonb_typeof(v_windows) <> 'array' then
      raise exception 'Custom windows must be provided as an array'
        using errcode = '22023';
    end if;

    v_window_count := pg_catalog.jsonb_array_length(v_windows);

    if v_mode = 'full_day_off' then
      if p_reason_category is null or p_reason_category not in (
        'doctor_leave'::public.schedule_exception_reason,
        'clinic_holiday'::public.schedule_exception_reason,
        'schedule_override'::public.schedule_exception_reason
      ) then
        raise exception 'Full-day off requires reason_category of doctor_leave, clinic_holiday, or schedule_override'
          using errcode = '22023';
      end if;
      if v_window_count <> 0 then
        raise exception 'Full-day off mode cannot include custom time windows'
          using errcode = '22023';
      end if;
    elsif v_mode = 'custom_windows' then
      if p_reason_category is null then
        raise exception 'Custom windows mode requires an operational reason category'
          using errcode = '22023';
      end if;
      if v_window_count < 1 then
        raise exception 'Custom windows require at least one window; select Restore Weekly Schedule instead'
          using errcode = '22023';
      end if;
      if v_window_count > 12 then
        raise exception 'A maximum of 12 custom windows per date is allowed'
          using errcode = '22023';
      end if;
    else
      if v_window_count <> 0 then
        raise exception 'Restoring weekly availability cannot include custom windows'
          using errcode = '22023';
      end if;
    end if;

    select cd.clinic_member_id
    into v_target_member_id
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id
      and cd.id = p_clinic_doctor_id;

    if not found or v_target_member_id is null then
      raise exception 'Doctor schedule target not found in this clinic'
        using errcode = 'P0002';
    end if;

    perform cm.id
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (v_caller.id, v_target_member_id)
    order by cm.id asc
    for share;

    select *
    into v_target_member
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id = v_target_member_id;

    select *
    into v_cd
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id
      and cd.id = p_clinic_doctor_id
    for update;

    if not found then
      raise exception 'Doctor schedule target not found in this clinic'
        using errcode = 'P0002';
    end if;

    if v_cd.status is distinct from 'active'::public.clinic_doctor_status
       or v_target_member.status is distinct from 'active'::public.clinic_member_status
       or v_target_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
      return private.rpc_error_response(
        409,
        'INVALID_STATE',
        'Date exceptions can only be modified while the clinic doctor association is active.'
      );
    end if;

    if v_cd.schedule_version is distinct from p_expected_schedule_version then
      return private.rpc_error_response(
        409,
        'STALE_WRITE',
        'This doctor schedule was updated by another session. Reload the latest schedule before saving.'
      );
    end if;

    delete from public.doctor_schedule_exceptions e
    where e.clinic_id = p_clinic_id
      and e.clinic_doctor_id = v_cd.id
      and e.exception_date = p_exception_date;
    get diagnostics v_deleted_count = row_count;

    if v_mode = 'use_weekly_schedule' then
      if v_deleted_count = 0 then
        raise exception 'No date-specific schedule exception exists on this date'
          using errcode = 'P0002';
      end if;
    elsif v_mode = 'full_day_off' then
      insert into public.doctor_schedule_exceptions (
        clinic_id,
        clinic_doctor_id,
        exception_date,
        exception_type,
        reason_category,
        start_time,
        end_time,
        created_by,
        updated_by
      )
      values (
        p_clinic_id,
        v_cd.id,
        p_exception_date,
        'full_day_off'::public.schedule_exception_type,
        p_reason_category,
        null,
        null,
        v_user_id,
        v_user_id
      );
    else
      for v_elem in
        select value
        from pg_catalog.jsonb_array_elements(v_windows)
      loop
        if pg_catalog.jsonb_typeof(v_elem) <> 'object'
           or pg_catalog.jsonb_typeof(v_elem->'start_time') <> 'string'
           or pg_catalog.jsonb_typeof(v_elem->'end_time') <> 'string' then
          raise exception 'Each custom window must include HH:MM start_time and end_time strings'
            using errcode = '22023';
        end if;

        v_start_time := private.parse_schedule_time_text(v_elem->>'start_time', false);
        v_end_time := private.parse_schedule_time_text(v_elem->>'end_time', true);

        if v_start_time >= v_end_time then
          raise exception 'End time must be strictly after start time; overnight shifts are not supported'
            using errcode = '22023';
        end if;

        insert into public.doctor_schedule_exceptions (
          clinic_id,
          clinic_doctor_id,
          exception_date,
          exception_type,
          reason_category,
          start_time,
          end_time,
          created_by,
          updated_by
        )
        values (
          p_clinic_id,
          v_cd.id,
          p_exception_date,
          'custom_window'::public.schedule_exception_type,
          p_reason_category,
          v_start_time,
          v_end_time,
          v_user_id,
          v_user_id
        );
      end loop;
    end if;

    update public.clinic_doctors cd
    set schedule_version = v_cd.schedule_version + 1
    where cd.id = v_cd.id
    returning * into v_updated_cd;

    insert into public.audit_logs (
      clinic_id,
      actor_id,
      action,
      entity_type,
      entity_id,
      metadata
    )
    values (
      p_clinic_id,
      v_user_id,
      'doctor_schedule.date_replaced',
      'clinic_doctor',
      v_cd.id::text,
      pg_catalog.jsonb_build_object(
        'target_user_id', v_cd.user_id,
        'exception_date', p_exception_date::text,
        'mode', v_mode,
        'reason_category', case when v_mode = 'use_weekly_schedule' then null else p_reason_category end,
        'window_count', v_window_count,
        'replaced_row_count', v_deleted_count,
        'old_schedule_version', v_cd.schedule_version,
        'new_schedule_version', v_updated_cd.schedule_version
      )
    );

    return private.rpc_success_response(
      case
        when v_mode = 'use_weekly_schedule' then 'Weekly schedule restored for selected date.'
        when v_mode = 'full_day_off' then 'Full-day unavailability saved.'
        else 'Custom schedule windows saved.'
      end,
      pg_catalog.jsonb_build_object(
        'clinic_doctor_id', v_cd.id,
        'clinic_id', p_clinic_id,
        'exception_date', p_exception_date::text,
        'mode', v_mode,
        'reason_category', case when v_mode = 'use_weekly_schedule' then null else p_reason_category end,
        'window_count', v_window_count,
        'schedule_version', v_updated_cd.schedule_version,
        'updated_at', v_updated_cd.updated_at
      )
    );
  exception
    when sqlstate 'P0002' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(404, 'NOT_FOUND', coalesce(nullif(v_err_msg, ''), 'Schedule record not found in this clinic.'));
    when sqlstate '23P01' then
      return private.rpc_error_response(409, 'OVERLAP_CONFLICT', 'Custom windows on the same date cannot overlap or conflict with a full-day off entry.');
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid date exception configuration.'));
  end;
end;
$function$;

create or replace function public.replace_doctor_date_schedule(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_exception_date date,
  p_expected_schedule_version integer,
  p_mode text,
  p_reason_category public.schedule_exception_reason default null,
  p_windows jsonb default '[]'::jsonb
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.replace_doctor_date_schedule(
    p_clinic_id,
    p_clinic_doctor_id,
    p_exception_date,
    p_expected_schedule_version,
    p_mode,
    p_reason_category,
    p_windows
  );
$function$;

-- 5) Dynamic slot generation RPC
create or replace function private.get_doctor_available_slots(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_start_date date,
  p_end_date date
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
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_now timestamptz := now();
  v_clinic_today date;
  v_caller public.clinic_members;
  v_rl record;
  v_doc record;
  v_loop_start date;
  v_cur_date date;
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
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null or p_start_date is null or p_end_date is null then
    raise exception 'Clinic, doctor association, and date range are required'
      using errcode = '22023';
  end if;

  if p_start_date > p_end_date then
    raise exception 'Start date must be on or before end date'
      using errcode = '22023';
  end if;

  if (p_end_date - p_start_date + 1) > 31 then
    raise exception 'Slot lookup queries are limited to 31 calendar days inclusive'
      using errcode = '22023';
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    raise exception 'Verified email is required'
      using errcode = '42501';
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable'
      using errcode = '42501';
  end if;

  select *
  into v_caller
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status;

  if not found or v_caller.role not in (
    'owner'::public.clinic_role,
    'manager'::public.clinic_role,
    'receptionist'::public.clinic_role,
    'doctor'::public.clinic_role
  ) then
    raise exception 'You are not authorized to view available slots for this clinic'
      using errcode = '42501';
  end if;

  select coalesce(cs.timezone, 'Asia/Kolkata')
  into v_clinic_tz
  from public.clinic_settings cs
  where cs.clinic_id = p_clinic_id;

  v_clinic_today := (v_now at time zone v_clinic_tz)::date;

  if p_end_date > (v_clinic_today + 90) then
    raise exception 'Slot preview horizon is limited to 90 days ahead'
      using errcode = '22023';
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('schedule_slots_read', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many slot preview requests. Please wait before trying again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object(
        'status', 429,
        'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text)
      )::text;
  end if;

  select
    cd.id,
    cd.user_id,
    cd.status as doctor_status,
    cd.appointment_duration,
    cd.schedule_version,
    cm.status as member_status,
    cm.role as member_role
  into v_doc
  from public.clinic_doctors cd
  join public.clinic_members cm
    on cm.id = cd.clinic_member_id and cm.clinic_id = cd.clinic_id
  where cd.clinic_id = p_clinic_id
    and cd.id = p_clinic_doctor_id;

  -- Return zero slots uniformly for unknown, cross-tenant, suspended/inactive practitioners,
  -- or doctor callers requesting a colleague's schedule.
  if not found
     or v_doc.doctor_status is distinct from 'active'::public.clinic_doctor_status
     or v_doc.member_status is distinct from 'active'::public.clinic_member_status
     or v_doc.member_role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role)
     or (v_caller.role = 'doctor'::public.clinic_role and v_doc.user_id is distinct from v_user_id) then
    return;
  end if;

  v_loop_start := greatest(p_start_date, v_clinic_today);
  v_cur_date := v_loop_start;

  while v_cur_date <= p_end_date loop
    select
      count(*) > 0,
      coalesce(bool_or(e.exception_type = 'full_day_off'::public.schedule_exception_type), false)
    into v_has_exceptions, v_has_full_day_off
    from public.doctor_schedule_exceptions e
    where e.clinic_id = p_clinic_id
      and e.clinic_doctor_id = v_doc.id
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
            and e.clinic_doctor_id = v_doc.id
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
            and w.clinic_doctor_id = v_doc.id
            and w.day_of_week = pg_catalog.date_part('dow', v_cur_date)::smallint
        ) src
        order by src.start_min asc
      loop
        v_cur_min := v_int.start_min;
        while v_cur_min + v_doc.appointment_duration <= v_int.end_min loop
          v_end_min := v_cur_min + v_doc.appointment_duration;
          v_slot_start := (
            v_cur_date::timestamp + pg_catalog.make_interval(mins => v_cur_min)
          ) at time zone v_clinic_tz;
          v_slot_end := (
            (v_cur_date + (v_end_min / 1440))::timestamp
            + pg_catalog.make_interval(mins => (v_end_min % 1440))
          ) at time zone v_clinic_tz;

          if v_slot_start > v_now then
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
            duration_minutes := v_doc.appointment_duration;
            schedule_source := v_int.source_kind;
            schedule_version := v_doc.schedule_version;
            clinic_timezone := v_clinic_tz;
            return next;
          end if;

          v_cur_min := v_cur_min + v_doc.appointment_duration;
        end loop;
      end loop;
    end if;

    v_cur_date := v_cur_date + 1;
  end loop;
end;
$function$;

create or replace function public.get_doctor_available_slots(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_start_date date,
  p_end_date date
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
language sql
set search_path to ''
as $function$
  select *
  from private.get_doctor_available_slots(
    p_clinic_id,
    p_clinic_doctor_id,
    p_start_date,
    p_end_date
  );
$function$;

-- Effective function execution privileges
revoke all on function private.guard_schedule_row_immutability() from public, anon, authenticated;
grant execute on function private.guard_schedule_row_immutability() to service_role;

revoke all on function private.parse_schedule_time_text(text, boolean) from public, anon, authenticated;
grant execute on function private.parse_schedule_time_text(text, boolean) to service_role;

revoke all on function private.get_clinic_doctors(uuid) from public, anon;
grant execute on function private.get_clinic_doctors(uuid) to authenticated, service_role;
revoke all on function public.get_clinic_doctors(uuid) from public, anon;
grant execute on function public.get_clinic_doctors(uuid) to authenticated, service_role;

revoke all on function private.get_clinic_doctor_details(uuid, uuid) from public, anon;
grant execute on function private.get_clinic_doctor_details(uuid, uuid) to authenticated, service_role;
revoke all on function public.get_clinic_doctor_details(uuid, uuid) from public, anon;
grant execute on function public.get_clinic_doctor_details(uuid, uuid) to authenticated, service_role;

revoke all on function private.update_clinic_doctor_settings(uuid, uuid, numeric, integer, boolean, integer) from public, anon;
grant execute on function private.update_clinic_doctor_settings(uuid, uuid, numeric, integer, boolean, integer) to authenticated, service_role;
revoke all on function public.update_clinic_doctor_settings(uuid, uuid, numeric, integer, boolean, integer) from public, anon;
grant execute on function public.update_clinic_doctor_settings(uuid, uuid, numeric, integer, boolean, integer) to authenticated, service_role;

revoke all on function private.get_clinic_doctor_schedule(uuid, uuid) from public, anon;
grant execute on function private.get_clinic_doctor_schedule(uuid, uuid) to authenticated, service_role;
revoke all on function public.get_clinic_doctor_schedule(uuid, uuid) from public, anon;
grant execute on function public.get_clinic_doctor_schedule(uuid, uuid) to authenticated, service_role;

revoke all on function private.replace_doctor_weekly_schedule(uuid, uuid, integer, jsonb) from public, anon;
grant execute on function private.replace_doctor_weekly_schedule(uuid, uuid, integer, jsonb) to authenticated, service_role;
revoke all on function public.replace_doctor_weekly_schedule(uuid, uuid, integer, jsonb) from public, anon;
grant execute on function public.replace_doctor_weekly_schedule(uuid, uuid, integer, jsonb) to authenticated, service_role;

revoke all on function private.get_doctor_schedule_exceptions(uuid, uuid, date, date) from public, anon;
grant execute on function private.get_doctor_schedule_exceptions(uuid, uuid, date, date) to authenticated, service_role;
revoke all on function public.get_doctor_schedule_exceptions(uuid, uuid, date, date) from public, anon;
grant execute on function public.get_doctor_schedule_exceptions(uuid, uuid, date, date) to authenticated, service_role;

revoke all on function private.replace_doctor_date_schedule(uuid, uuid, date, integer, text, public.schedule_exception_reason, jsonb) from public, anon;
grant execute on function private.replace_doctor_date_schedule(uuid, uuid, date, integer, text, public.schedule_exception_reason, jsonb) to authenticated, service_role;
revoke all on function public.replace_doctor_date_schedule(uuid, uuid, date, integer, text, public.schedule_exception_reason, jsonb) from public, anon;
grant execute on function public.replace_doctor_date_schedule(uuid, uuid, date, integer, text, public.schedule_exception_reason, jsonb) to authenticated, service_role;

revoke all on function private.get_doctor_available_slots(uuid, uuid, date, date) from public, anon;
grant execute on function private.get_doctor_available_slots(uuid, uuid, date, date) to authenticated, service_role;
revoke all on function public.get_doctor_available_slots(uuid, uuid, date, date) from public, anon;
grant execute on function public.get_doctor_available_slots(uuid, uuid, date, date) to authenticated, service_role;
