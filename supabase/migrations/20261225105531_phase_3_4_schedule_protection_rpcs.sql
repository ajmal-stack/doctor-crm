-- =============================================================================
-- Phase 3.4 Part 2A — Shared Slot Filtering & Future-Booking Protection
-- Updates get_doctor_available_slots, replace_doctor_weekly_schedule,
-- replace_doctor_date_schedule, and update_clinic_doctor_settings.
-- =============================================================================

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
  v_live_now timestamptz := pg_catalog.clock_timestamp();
  v_clinic_today date;
  v_caller public.clinic_members;
  v_rl record;
  v_doc record;
  v_loop_start date;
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

  v_clinic_today := (v_live_now at time zone v_clinic_tz)::date;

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
    cd.doctor_profile_id,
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

  if not found
     or v_doc.doctor_status is distinct from 'active'::public.clinic_doctor_status
     or v_doc.member_status is distinct from 'active'::public.clinic_member_status
     or v_doc.member_role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role)
     or (v_caller.role = 'doctor'::public.clinic_role and v_doc.user_id is distinct from v_user_id) then
    return;
  end if;

  v_loop_start := greatest(p_start_date, v_clinic_today);

  return query
  select
    cs.slot_date,
    cs.slot_start_at,
    cs.slot_end_at,
    cs.start_local_time,
    cs.end_local_time,
    cs.duration_minutes,
    cs.schedule_source,
    cs.schedule_version,
    cs.clinic_timezone
  from private.list_doctor_candidate_slots(
    p_clinic_id,
    v_doc.id,
    v_doc.appointment_duration,
    v_doc.schedule_version,
    v_clinic_tz,
    v_loop_start,
    p_end_date,
    v_live_now
  ) cs
  where not exists (
    select 1
    from public.appointments a
    where a.doctor_profile_id = v_doc.doctor_profile_id
      and a.status in ('scheduled', 'checked_in', 'in_progress', 'completed')
      and pg_catalog.tstzrange(a.start_at, a.end_at, '[)')
          && pg_catalog.tstzrange(cs.slot_start_at, cs.slot_end_at, '[)')
  );
end;
$function$;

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
  v_clinic_tz text := 'Asia/Kolkata';
  v_caller_id uuid;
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
  v_conflict_count integer := 0;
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

  select * into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for schedule updates.');
  end if;

  select cm.id into v_caller_id
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role);

  if not found or v_caller_id is null then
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

    select *
    into v_clinic
    from public.clinics c
    where c.id = p_clinic_id
    for share;

    if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for schedule updates.');
    end if;

    select coalesce(cs.timezone, 'Asia/Kolkata')
    into v_clinic_tz
    from public.clinic_settings cs
    where cs.clinic_id = p_clinic_id;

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
      and cm.id in (v_caller_id, v_target_member_id)
    order by cm.id asc
    for share;

    select * into v_caller
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id = v_caller_id;

    if not found
       or v_caller.status is distinct from 'active'::public.clinic_member_status
       or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners and managers can manage doctor schedules.');
    end if;

    select * into v_target_member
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
    into v_conflict_count
    from public.appointments a
    where a.clinic_id = p_clinic_id
      and a.clinic_doctor_id = v_cd.id
      and a.status in ('scheduled', 'checked_in', 'in_progress')
      and a.end_at > pg_catalog.clock_timestamp()
      and not exists (
        select 1
        from public.doctor_schedule_exceptions e
        where e.clinic_id = p_clinic_id
          and e.clinic_doctor_id = v_cd.id
          and e.exception_date = a.appointment_date
      )
      and not exists (
        select 1
        from public.doctor_weekly_availability w
        where w.clinic_id = p_clinic_id
          and w.clinic_doctor_id = v_cd.id
          and w.day_of_week = pg_catalog.date_part('dow', a.appointment_date)::smallint
          and w.start_minute <= (
            pg_catalog.date_part('hour', a.start_at at time zone v_clinic_tz)::integer * 60
            + pg_catalog.date_part('minute', a.start_at at time zone v_clinic_tz)::integer
          )
          and (
            pg_catalog.date_part('hour', a.start_at at time zone v_clinic_tz)::integer * 60
            + pg_catalog.date_part('minute', a.start_at at time zone v_clinic_tz)::integer
            + a.appointment_duration_minutes
          ) <= w.end_minute
      );

    if v_conflict_count > 0 then
      raise exception '%', pg_catalog.format(
        'Weekly hours cannot be updated because %s existing future appointment(s) would fall outside availability.',
        v_conflict_count
      ) using errcode = 'P0001';
    end if;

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
    when sqlstate 'P0001' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(409, 'BOOKED_APPOINTMENTS_CONFLICT', coalesce(nullif(v_err_msg, ''), 'Existing future appointments conflict with the updated schedule.'));
    when sqlstate '23P01' then
      return private.rpc_error_response(409, 'OVERLAP_CONFLICT', 'Schedule shifts on the same weekday cannot overlap.');
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid weekly schedule input.'));
    when sqlstate '40P01' or sqlstate '40001' then
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Schedule update conflicted with another transaction. Please try again.');
  end;
end;
$function$;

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
  v_caller_id uuid;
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
  v_conflict_count integer := 0;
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

  select * into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for schedule updates.');
  end if;

  select cm.id into v_caller_id
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role);

  if not found or v_caller_id is null then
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

    select * into v_clinic
    from public.clinics c
    where c.id = p_clinic_id
    for share;

    if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for schedule updates.');
    end if;

    select coalesce(cs.timezone, 'Asia/Kolkata')
    into v_clinic_tz
    from public.clinic_settings cs
    where cs.clinic_id = p_clinic_id;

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
      and cm.id in (v_caller_id, v_target_member_id)
    order by cm.id asc
    for share;

    select * into v_caller
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id = v_caller_id;

    if not found
       or v_caller.status is distinct from 'active'::public.clinic_member_status
       or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners and managers can manage date exceptions.');
    end if;

    select * into v_target_member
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

    v_clinic_today := (pg_catalog.clock_timestamp() at time zone v_clinic_tz)::date;

    if p_exception_date < v_clinic_today then
      raise exception 'Past dates cannot be modified using date schedule exceptions'
        using errcode = '22023';
    end if;

    if p_exception_date > (v_clinic_today + 365) then
      raise exception 'Date exceptions can only be created up to 365 days ahead'
        using errcode = '22023';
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

      select count(*)::integer
      into v_conflict_count
      from public.appointments a
      where a.clinic_id = p_clinic_id
        and a.clinic_doctor_id = v_cd.id
        and a.appointment_date = p_exception_date
        and a.status in ('scheduled', 'checked_in', 'in_progress')
        and a.end_at > pg_catalog.clock_timestamp()
        and not exists (
          select 1
          from public.doctor_weekly_availability w
          where w.clinic_id = p_clinic_id
            and w.clinic_doctor_id = v_cd.id
            and w.day_of_week = pg_catalog.date_part('dow', p_exception_date)::smallint
            and w.start_minute <= (
              pg_catalog.date_part('hour', a.start_at at time zone v_clinic_tz)::integer * 60
              + pg_catalog.date_part('minute', a.start_at at time zone v_clinic_tz)::integer
            )
            and (
              pg_catalog.date_part('hour', a.start_at at time zone v_clinic_tz)::integer * 60
              + pg_catalog.date_part('minute', a.start_at at time zone v_clinic_tz)::integer
              + a.appointment_duration_minutes
            ) <= w.end_minute
        );

      if v_conflict_count > 0 then
        raise exception '%', pg_catalog.format(
          'Cannot restore weekly schedule on %s because %s existing future appointment(s) fall outside recurring hours.',
          p_exception_date::text,
          v_conflict_count
        ) using errcode = 'P0001';
      end if;
    elsif v_mode = 'full_day_off' then
      select count(*)::integer
      into v_conflict_count
      from public.appointments a
      where a.clinic_id = p_clinic_id
        and a.clinic_doctor_id = v_cd.id
        and a.appointment_date = p_exception_date
        and a.status in ('scheduled', 'checked_in', 'in_progress')
        and a.end_at > pg_catalog.clock_timestamp();

      if v_conflict_count > 0 then
        raise exception '%', pg_catalog.format(
          'Cannot mark %s as full-day unavailable because %s existing future appointment(s) exist on this date.',
          p_exception_date::text,
          v_conflict_count
        ) using errcode = 'P0001';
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

      select count(*)::integer
      into v_conflict_count
      from public.appointments a
      where a.clinic_id = p_clinic_id
        and a.clinic_doctor_id = v_cd.id
        and a.appointment_date = p_exception_date
        and a.status in ('scheduled', 'checked_in', 'in_progress')
        and a.end_at > pg_catalog.clock_timestamp()
        and not exists (
          select 1
          from public.doctor_schedule_exceptions e
          where e.clinic_id = p_clinic_id
            and e.clinic_doctor_id = v_cd.id
            and e.exception_date = p_exception_date
            and e.exception_type = 'custom_window'::public.schedule_exception_type
            and e.effective_start_minute <= (
              pg_catalog.date_part('hour', a.start_at at time zone v_clinic_tz)::integer * 60
              + pg_catalog.date_part('minute', a.start_at at time zone v_clinic_tz)::integer
            )
            and (
              pg_catalog.date_part('hour', a.start_at at time zone v_clinic_tz)::integer * 60
              + pg_catalog.date_part('minute', a.start_at at time zone v_clinic_tz)::integer
              + a.appointment_duration_minutes
            ) <= e.effective_end_minute
        );

      if v_conflict_count > 0 then
        raise exception '%', pg_catalog.format(
          'Custom windows on %s cannot be saved because %s existing future appointment(s) fall outside them.',
          p_exception_date::text,
          v_conflict_count
        ) using errcode = 'P0001';
      end if;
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
    when sqlstate 'P0001' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(409, 'BOOKED_APPOINTMENTS_CONFLICT', coalesce(nullif(v_err_msg, ''), 'Existing future appointments conflict with the requested override.'));
    when sqlstate '23P01' then
      return private.rpc_error_response(409, 'OVERLAP_CONFLICT', 'Custom windows on the same date cannot overlap or conflict with a full-day off entry.');
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid date exception configuration.'));
    when sqlstate '40P01' or sqlstate '40001' then
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Schedule update conflicted with another transaction. Please try again.');
  end;
end;
$function$;

create or replace function private.update_clinic_doctor_settings(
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
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic public.clinics;
  v_owner_id uuid;
  v_owner_member public.clinic_members;
  v_target_member_id uuid;
  v_rl record;
  v_existing public.clinic_doctors;
  v_updated public.clinic_doctors;
  v_fee numeric(10, 2);
  v_new_schedule_version integer;
  v_future_count integer := 0;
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

  select * into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for doctor management.');
  end if;

  select cm.id into v_owner_id
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.role = 'owner'::public.clinic_role
    and cm.status = 'active'::public.clinic_member_status;

  if not found or v_owner_id is null then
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

    select * into v_clinic
    from public.clinics c
    where c.id = p_clinic_id
    for share;

    if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for doctor management.');
    end if;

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
      and cm.id in (v_owner_id, v_target_member_id)
    order by cm.id asc
    for share;

    select * into v_owner_member
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id = v_owner_id;

    if not found
       or v_owner_member.role is distinct from 'owner'::public.clinic_role
       or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can update doctor practice settings.');
    end if;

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

    if p_appointment_duration is distinct from v_existing.appointment_duration then
      if p_expected_schedule_version is null then
        return private.rpc_error_response(
          400,
          'VALIDATION_ERROR',
          'Expected schedule version is required when modifying consultation duration.'
        );
      end if;

      if v_existing.schedule_version is distinct from p_expected_schedule_version then
        return private.rpc_error_response(
          409,
          'STALE_WRITE',
          'Schedule configuration changed in another session. Reload before modifying consultation duration.'
        );
      end if;

      select count(*)::integer
      into v_future_count
      from public.appointments a
      where a.clinic_id = p_clinic_id
        and a.clinic_doctor_id = v_existing.id
        and a.status in ('scheduled', 'checked_in', 'in_progress')
        and a.end_at > pg_catalog.clock_timestamp();

      if v_future_count > 0 then
        return private.rpc_error_response(
          409,
          'BOOKED_APPOINTMENTS_CONFLICT',
          pg_catalog.format(
            'Consultation slot duration cannot change while %s existing future appointment(s) are booked for this doctor.',
            v_future_count
          )
        );
      end if;
    elsif p_expected_schedule_version is not null
          and v_existing.schedule_version is distinct from p_expected_schedule_version then
      return private.rpc_error_response(
        409,
        'STALE_WRITE',
        'Doctor configuration was modified in another session. Reload before saving.'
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
    when sqlstate '40P01' or sqlstate '40001' then
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Doctor configuration update conflicted with another transaction. Please try again.');
  end;
end;
$$;

