-- =============================================================================
-- Phase 3.4 Part 2B — Transactional Booking & Authorized Appointment RPCs
-- Creates private/public wrappers for create_appointment,
-- get_clinic_appointments, get_clinic_appointment_details, and
-- get_clinic_appointment_summary.
-- =============================================================================

create or replace function private.rpc_error_response_with_data(
  p_status integer,
  p_code text,
  p_message text,
  p_data jsonb default null,
  p_retry_after integer default null
)
returns jsonb
language plpgsql
set search_path to ''
as $$
begin
  perform pg_catalog.set_config('response.status', p_status::text, true);
  if p_retry_after is not null and p_retry_after > 0 then
    perform pg_catalog.set_config(
      'response.headers',
      pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('Retry-After', p_retry_after::text)
      )::text,
      true
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', false,
    'status', p_status,
    'code', p_code,
    'message', p_message,
    'retry_after_seconds', p_retry_after,
    'data', p_data
  );
end;
$$;

revoke all on function private.rpc_error_response_with_data(integer, text, text, jsonb, integer)
  from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 1. create_appointment (Transactional Staff Booking RPC)
-- -----------------------------------------------------------------------------

create or replace function private.create_appointment(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_clinic_doctor_id uuid,
  p_start_at timestamptz,
  p_expected_schedule_version integer,
  p_idempotency_key uuid,
  p_expected_consultation_fee numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_clinic_currency text := 'INR';
  v_caller_id uuid;
  v_caller public.clinic_members;
  v_cd_member_id uuid;
  v_doc_member public.clinic_members;
  v_cd public.clinic_doctors;
  v_patient public.patients;
  v_rl record;
  v_expected_fee numeric(10, 2) := null;
  v_request_hash text;
  v_existing public.appointments;
  v_live_now timestamptz;
  v_clinic_today date;
  v_appointment_date date;
  v_slot record;
  v_conflict_exists boolean := false;
  v_appointment_code text;
  v_created public.appointments;
  v_doc_name text;
  v_err_msg text;
  v_constraint text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null
     or p_patient_id is null
     or p_clinic_doctor_id is null
     or p_start_at is null
     or p_idempotency_key is null then
    return private.rpc_error_response(
      400,
      'VALIDATION_ERROR',
      'Clinic, patient, doctor, start time, and idempotency key are required.'
    );
  end if;

  if p_expected_schedule_version is null or p_expected_schedule_version < 1 then
    return private.rpc_error_response(
      400,
      'VALIDATION_ERROR',
      'A valid schedule version is required to book an appointment.'
    );
  end if;

  if not pg_catalog.isfinite(p_start_at) then
    return private.rpc_error_response(
      400,
      'VALIDATION_ERROR',
      'Appointment start timestamp must be finite.'
    );
  end if;

  if p_expected_consultation_fee is not null then
    if p_expected_consultation_fee = 'NaN'::numeric
       or p_expected_consultation_fee = 'Infinity'::numeric
       or p_expected_consultation_fee = '-Infinity'::numeric
       or p_expected_consultation_fee < 0.00
       or p_expected_consultation_fee > 1000000.00
       or p_expected_consultation_fee <> pg_catalog.round(p_expected_consultation_fee, 2) then
      return private.rpc_error_response(
        400,
        'VALIDATION_ERROR',
        'Expected consultation fee must be a finite non-negative amount with at most 2 decimal places.'
      );
    end if;
    v_expected_fee := pg_catalog.round(p_expected_consultation_fee, 2);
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
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for appointment booking.');
  end if;

  select cm.id
  into v_caller_id
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in (
      'owner'::public.clinic_role,
      'manager'::public.clinic_role,
      'receptionist'::public.clinic_role
    );

  if not found or v_caller_id is null then
    return private.rpc_error_response(
      403,
      'FORBIDDEN',
      'Only active clinic owners, managers, and receptionists can book appointments.'
    );
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('appointment_create', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many appointment booking requests. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    v_request_hash := private.compute_appointment_request_hash(
      p_clinic_id,
      p_patient_id,
      p_clinic_doctor_id,
      p_start_at,
      p_expected_schedule_version
    );

    -- Lock hierarchy:
    --   1. clinics row (FOR SHARE)
    --   2. clinic_members rows ordered by id ASC (FOR SHARE)
    --   3. per-clinic idempotency advisory lock
    --   4. clinic_doctors row (FOR SHARE)
    --   5. patients row (FOR SHARE)
    --   6. global practitioner advisory lock
    --   7. private.clinic_appointment_counters row (FOR UPDATE inside next_appointment_code)
    select *
    into v_clinic
    from public.clinics c
    where c.id = p_clinic_id
    for share;

    if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for appointment booking.');
    end if;

    select coalesce(cs.timezone, 'Asia/Kolkata'), coalesce(cs.currency, 'INR')
    into v_clinic_tz, v_clinic_currency
    from public.clinic_settings cs
    where cs.clinic_id = p_clinic_id
    for share;

    v_clinic_tz := coalesce(v_clinic_tz, 'Asia/Kolkata');
    v_clinic_currency := coalesce(v_clinic_currency, 'INR');

    select cd.clinic_member_id
    into v_cd_member_id
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id
      and cd.id = p_clinic_doctor_id;

    perform cm.id
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (v_caller_id, coalesce(v_cd_member_id, v_caller_id))
    order by cm.id asc
    for share;

    select *
    into v_caller
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id = v_caller_id;

    if not found
       or v_caller.status is distinct from 'active'::public.clinic_member_status
       or v_caller.role not in (
         'owner'::public.clinic_role,
         'manager'::public.clinic_role,
         'receptionist'::public.clinic_role
       ) then
      return private.rpc_error_response(
        403,
        'FORBIDDEN',
        'Only active clinic owners, managers, and receptionists can book appointments.'
      );
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('appointment_idempotency:' || p_clinic_id::text),
      pg_catalog.hashtext(p_idempotency_key::text)
    );

    select *
    into v_existing
    from public.appointments a
    where a.clinic_id = p_clinic_id
      and a.idempotency_key = p_idempotency_key;

    if found then
      if v_existing.request_hash is distinct from v_request_hash then
        return private.rpc_error_response(
          409,
          'IDEMPOTENCY_CONFLICT',
          'This booking request key was already used with different appointment details. Start a fresh booking attempt.'
        );
      end if;

      if v_expected_fee is not null and v_existing.consultation_fee is distinct from v_expected_fee then
        return private.rpc_error_response(
          409,
          'IDEMPOTENCY_CONFLICT',
          'This booking request key conflicts with the previously recorded fee amount.'
        );
      end if;

      return private.rpc_success_response(
        'Existing appointment returned for idempotent retry.',
        pg_catalog.jsonb_build_object(
          'id', v_existing.id,
          'clinic_id', v_existing.clinic_id,
          'appointment_code', v_existing.appointment_code,
          'patient_id', v_existing.patient_id,
          'clinic_doctor_id', v_existing.clinic_doctor_id,
          'appointment_date', v_existing.appointment_date,
          'start_at', v_existing.start_at,
          'end_at', v_existing.end_at,
          'appointment_duration_minutes', v_existing.appointment_duration_minutes,
          'consultation_fee', v_existing.consultation_fee,
          'currency', v_existing.currency,
          'timezone', v_existing.timezone,
          'schedule_version', v_existing.schedule_version,
          'status', v_existing.status,
          'booking_source', v_existing.booking_source,
          'version', v_existing.version,
          'created_at', v_existing.created_at,
          'idempotent_replay', true
        )
      );
    end if;

    if v_cd_member_id is null then
      raise exception 'Doctor association not found in this clinic'
        using errcode = 'P0002';
    end if;

    select *
    into v_cd
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id
      and cd.id = p_clinic_doctor_id
    for share;

    if not found then
      raise exception 'Doctor association not found in this clinic'
        using errcode = 'P0002';
    end if;

    select *
    into v_doc_member
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id = v_cd.clinic_member_id;

    if not found
       or v_cd.status is distinct from 'active'::public.clinic_doctor_status
       or v_doc_member.status is distinct from 'active'::public.clinic_member_status
       or v_doc_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
      return private.rpc_error_response(
        409,
        'DOCTOR_UNAVAILABLE',
        'This doctor is currently inactive or restricted and cannot accept new bookings.'
      );
    end if;

    if v_cd.schedule_version is distinct from p_expected_schedule_version then
      return private.rpc_error_response(
        409,
        'STALE_WRITE',
        'Doctor schedule changed since slots were loaded. Refresh available times before confirming.'
      );
    end if;

    if v_expected_fee is not null and v_cd.consultation_fee is distinct from v_expected_fee then
      return private.rpc_error_response_with_data(
        409,
        'FEE_CHANGED',
        pg_catalog.format(
          'Consultation fee changed to %s %s while preparing this booking. Please review and confirm the updated fee.',
          v_clinic_currency,
          pg_catalog.trim(to_char(v_cd.consultation_fee, 'FM999999990.00'))
        ),
        pg_catalog.jsonb_build_object(
          'current_fee', v_cd.consultation_fee,
          'currency', v_clinic_currency,
          'appointment_duration_minutes', v_cd.appointment_duration,
          'schedule_version', v_cd.schedule_version
        )
      );
    end if;

    select *
    into v_patient
    from public.patients p
    where p.clinic_id = p_clinic_id
      and p.id = p_patient_id
    for share;

    if not found then
      raise exception 'Patient not found in this clinic'
        using errcode = 'P0002';
    end if;

    if v_patient.status is distinct from 'active'::public.patient_status then
      return private.rpc_error_response(
        409,
        'INVALID_STATE',
        'Archived patients cannot be booked for new appointments. Restore the patient record first.'
      );
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('doctor_booking'),
      pg_catalog.hashtext(v_cd.doctor_profile_id::text)
    );

    -- Measure current wall-clock time AFTER acquiring concurrency locks so delayed
    -- transactions cannot book a slot whose start timestamp has already passed.
    v_live_now := pg_catalog.clock_timestamp();
    v_clinic_today := (v_live_now at time zone v_clinic_tz)::date;
    v_appointment_date := (p_start_at at time zone v_clinic_tz)::date;

    if v_appointment_date < v_clinic_today then
      return private.rpc_error_response(
        400,
        'VALIDATION_ERROR',
        'Appointments cannot be booked in the past.'
      );
    end if;

    if v_appointment_date > (v_clinic_today + 90) then
      return private.rpc_error_response(
        400,
        'VALIDATION_ERROR',
        'Appointments can only be booked up to 90 calendar days ahead.'
      );
    end if;

    select
      cs.slot_date,
      cs.slot_start_at,
      cs.slot_end_at,
      cs.duration_minutes,
      cs.schedule_version,
      cs.clinic_timezone
    into v_slot
    from private.list_doctor_candidate_slots(
      p_clinic_id,
      v_cd.id,
      v_cd.appointment_duration,
      v_cd.schedule_version,
      v_clinic_tz,
      v_appointment_date,
      v_appointment_date,
      v_live_now
    ) cs
    where cs.slot_start_at = p_start_at
    limit 1;

    if not found then
      return private.rpc_error_response(
        409,
        'SLOT_UNAVAILABLE',
        'Selected consultation slot is unavailable or has already passed. Refresh available slots and choose another time.'
      );
    end if;

    select exists(
      select 1
      from public.appointments a
      where a.doctor_profile_id = v_cd.doctor_profile_id
        and a.status in ('scheduled', 'checked_in', 'in_progress', 'completed')
        and pg_catalog.tstzrange(a.start_at, a.end_at, '[)')
            && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')
    ) into v_conflict_exists;

    if v_conflict_exists then
      return private.rpc_error_response(
        409,
        'SLOT_UNAVAILABLE',
        'Selected consultation slot is no longer available for this doctor. Please choose another available time.'
      );
    end if;

    select exists(
      select 1
      from public.appointments a
      where a.clinic_id = p_clinic_id
        and a.patient_id = v_patient.id
        and a.status in ('scheduled', 'checked_in', 'in_progress', 'completed')
        and pg_catalog.tstzrange(a.start_at, a.end_at, '[)')
            && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')
    ) into v_conflict_exists;

    if v_conflict_exists then
      return private.rpc_error_response(
        409,
        'PATIENT_CONFLICT',
        'This patient already has an overlapping appointment during the selected time.'
      );
    end if;

    v_appointment_code := private.next_appointment_code(p_clinic_id);

    insert into public.appointments (
      clinic_id,
      appointment_code,
      patient_id,
      clinic_doctor_id,
      doctor_profile_id,
      doctor_user_id,
      appointment_date,
      start_at,
      end_at,
      appointment_duration_minutes,
      consultation_fee,
      currency,
      timezone,
      schedule_version,
      status,
      booking_source,
      idempotency_key,
      request_hash,
      version,
      created_by,
      updated_by
    )
    values (
      p_clinic_id,
      v_appointment_code,
      v_patient.id,
      v_cd.id,
      v_cd.doctor_profile_id,
      v_cd.user_id,
      v_slot.slot_date,
      v_slot.slot_start_at,
      v_slot.slot_end_at,
      v_slot.duration_minutes,
      v_cd.consultation_fee,
      v_clinic_currency,
      v_clinic_tz,
      v_cd.schedule_version,
      'scheduled'::public.appointment_status,
      'staff'::public.appointment_booking_source,
      p_idempotency_key,
      v_request_hash,
      1,
      v_user_id,
      v_user_id
    )
    returning * into v_created;

    select dp.professional_name
    into v_doc_name
    from public.doctor_profiles dp
    where dp.id = v_cd.doctor_profile_id;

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
      'appointment.created',
      'appointment',
      v_created.id::text,
      pg_catalog.jsonb_build_object(
        'appointment_code', v_created.appointment_code,
        'patient_id', v_created.patient_id,
        'clinic_doctor_id', v_created.clinic_doctor_id,
        'doctor_profile_id', v_created.doctor_profile_id,
        'appointment_date', v_created.appointment_date,
        'start_at', v_created.start_at,
        'end_at', v_created.end_at,
        'appointment_duration_minutes', v_created.appointment_duration_minutes,
        'consultation_fee', v_created.consultation_fee,
        'currency', v_created.currency,
        'schedule_version', v_created.schedule_version,
        'booking_source', v_created.booking_source,
        'status', v_created.status
      )
    );

    return private.rpc_success_response(
      'Appointment scheduled successfully.',
      pg_catalog.jsonb_build_object(
        'id', v_created.id,
        'clinic_id', v_created.clinic_id,
        'appointment_code', v_created.appointment_code,
        'patient_id', v_created.patient_id,
        'patient_code', v_patient.patient_code,
        'patient_full_name', v_patient.full_name,
        'clinic_doctor_id', v_created.clinic_doctor_id,
        'doctor_professional_name', v_doc_name,
        'appointment_date', v_created.appointment_date,
        'start_at', v_created.start_at,
        'end_at', v_created.end_at,
        'appointment_duration_minutes', v_created.appointment_duration_minutes,
        'consultation_fee', v_created.consultation_fee,
        'currency', v_created.currency,
        'timezone', v_created.timezone,
        'schedule_version', v_created.schedule_version,
        'status', v_created.status,
        'booking_source', v_created.booking_source,
        'version', v_created.version,
        'created_at', v_created.created_at,
        'idempotent_replay', false
      )
    );
  exception
    when sqlstate 'P0002' then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Requested patient or clinic doctor was not found.');
    when sqlstate '54000' then
      return private.rpc_error_response(
        409,
        'COUNTER_EXHAUSTED',
        'Clinic appointment reference limit has been reached.'
      );
    when sqlstate '23P01' or sqlstate '23505' then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint = 'appointments_patient_no_overlap' then
        return private.rpc_error_response(
          409,
          'PATIENT_CONFLICT',
          'This patient already has an overlapping appointment during the selected time.'
        );
      elsif v_constraint = 'appointments_practitioner_no_overlap' then
        return private.rpc_error_response(
          409,
          'SLOT_UNAVAILABLE',
          'Selected consultation slot was booked concurrently. Please choose another available time.'
        );
      else
        return private.rpc_error_response(
          409,
          'CONCURRENCY_CONFLICT',
          'Appointment booking conflicted with a concurrent update. Please reload and try again.'
        );
      end if;
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(
        400,
        'VALIDATION_ERROR',
        coalesce(nullif(v_err_msg, ''), 'Invalid appointment booking payload.')
      );
    when sqlstate '40P01' or sqlstate '40001' then
      return private.rpc_error_response(
        409,
        'CONCURRENCY_CONFLICT',
        'Appointment booking conflicted with another transaction. Please retry.'
      );
  end;
end;
$$;

revoke all on function private.create_appointment(
  uuid, uuid, uuid, timestamptz, integer, uuid, numeric
) from public, anon, authenticated;

create or replace function public.create_appointment(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_clinic_doctor_id uuid,
  p_start_at timestamptz,
  p_expected_schedule_version integer,
  p_idempotency_key uuid,
  p_expected_consultation_fee numeric default null
)
returns jsonb
language sql
security invoker
set search_path to ''
as $$
  select private.create_appointment(
    p_clinic_id,
    p_patient_id,
    p_clinic_doctor_id,
    p_start_at,
    p_expected_schedule_version,
    p_idempotency_key,
    p_expected_consultation_fee
  );
$$;

revoke all on function public.create_appointment(
  uuid, uuid, uuid, timestamptz, integer, uuid, numeric
) from public, anon;
grant execute on function public.create_appointment(
  uuid, uuid, uuid, timestamptz, integer, uuid, numeric
) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. get_clinic_appointments (Bounded 31-day Keyset Directory RPC)
-- -----------------------------------------------------------------------------

create or replace function private.get_clinic_appointments(
  p_clinic_id uuid,
  p_start_date date default null,
  p_end_date date default null,
  p_clinic_doctor_id uuid default null,
  p_patient_id uuid default null,
  p_status public.appointment_status default null,
  p_cursor_start_at timestamptz default null,
  p_cursor_id uuid default null,
  p_page_size integer default 25
)
returns table(
  id uuid,
  clinic_id uuid,
  appointment_code text,
  appointment_date date,
  start_at timestamptz,
  end_at timestamptz,
  appointment_duration_minutes integer,
  consultation_fee numeric,
  currency text,
  timezone text,
  schedule_version integer,
  status public.appointment_status,
  booking_source public.appointment_booking_source,
  patient_id uuid,
  patient_code text,
  patient_full_name text,
  patient_status public.patient_status,
  patient_phone text,
  clinic_doctor_id uuid,
  doctor_professional_name text,
  doctor_specialization text,
  doctor_status public.clinic_doctor_status,
  created_at timestamptz,
  updated_at timestamptz,
  has_more boolean
)
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_can_view_contact boolean := false;
  v_rl record;
  v_start_date date;
  v_end_date date;
  v_limit integer := least(greatest(coalesce(p_page_size, 25), 1), 50);
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_clinic_id is null then
    raise exception 'Clinic identifier is required' using errcode = '22023';
  end if;

  if (p_start_date is null) is distinct from (p_end_date is null) then
    raise exception 'Provide both start date and end date together' using errcode = '22023';
  end if;

  if (p_cursor_start_at is null) is distinct from (p_cursor_id is null) then
    raise exception 'Provide both keyset cursor fields together' using errcode = '22023';
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    raise exception 'Verified email is required' using errcode = '42501';
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable' using errcode = '42501';
  end if;

  select *
  into v_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status;

  if not found or v_member.role not in (
    'owner'::public.clinic_role,
    'manager'::public.clinic_role,
    'receptionist'::public.clinic_role,
    'doctor'::public.clinic_role
  ) then
    raise exception 'You are not authorized to view appointments for this clinic'
      using errcode = '42501';
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
      raise exception 'An active clinic doctor association is required to view appointments'
        using errcode = '42501';
    end if;

    select cd.id
    into v_caller_cd_id
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id
      and cd.user_id = v_user_id
      and cd.status = 'active'::public.clinic_doctor_status;

    if v_caller_cd_id is null then
      raise exception 'An active clinic doctor association is required to view appointments'
        using errcode = '42501';
    end if;
  end if;

  v_can_view_contact := v_member.role in (
    'owner'::public.clinic_role,
    'manager'::public.clinic_role,
    'receptionist'::public.clinic_role
  );

  select coalesce(cs.timezone, 'Asia/Kolkata')
  into v_clinic_tz
  from public.clinic_settings cs
  where cs.clinic_id = p_clinic_id;

  v_clinic_tz := coalesce(v_clinic_tz, 'Asia/Kolkata');
  v_clinic_today := (pg_catalog.clock_timestamp() at time zone v_clinic_tz)::date;

  if p_start_date is null then
    v_start_date := v_clinic_today;
    v_end_date := v_clinic_today + 6;
  else
    v_start_date := p_start_date;
    v_end_date := p_end_date;
  end if;

  if v_start_date > v_end_date then
    raise exception 'Start date must be on or before end date' using errcode = '22023';
  end if;

  if (v_end_date - v_start_date + 1) > 31 then
    raise exception 'Appointment directory queries are limited to 31 calendar days inclusive'
      using errcode = '22023';
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('appointment_list_read', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many appointment directory requests. Please wait before trying again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object(
        'status', 429,
        'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text)
      )::text;
  end if;

  return query
  with page_plus as (
    select
      a.id,
      a.clinic_id,
      a.appointment_code,
      a.appointment_date,
      a.start_at,
      a.end_at,
      a.appointment_duration_minutes,
      a.consultation_fee,
      a.currency,
      a.timezone,
      a.schedule_version,
      a.status,
      a.booking_source,
      a.patient_id,
      p.patient_code,
      p.full_name as patient_full_name,
      p.status as patient_status,
      case when v_can_view_contact then p.phone else null::text end as patient_phone,
      a.clinic_doctor_id,
      dp.professional_name as doctor_professional_name,
      dp.specialization as doctor_specialization,
      cd.status as doctor_status,
      a.created_at,
      a.updated_at
    from public.appointments a
    join public.patients p
      on p.clinic_id = a.clinic_id and p.id = a.patient_id
    join public.clinic_doctors cd
      on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
    join public.doctor_profiles dp
      on dp.id = a.doctor_profile_id
    where a.clinic_id = p_clinic_id
      and a.appointment_date between v_start_date and v_end_date
      and (
        v_member.role <> 'doctor'::public.clinic_role
        or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id)
      )
      and (p_clinic_doctor_id is null or a.clinic_doctor_id = p_clinic_doctor_id)
      and (p_patient_id is null or a.patient_id = p_patient_id)
      and (p_status is null or a.status = p_status)
      and (
        p_cursor_start_at is null
        or (a.start_at, a.id) > (p_cursor_start_at, p_cursor_id)
      )
    order by a.start_at asc, a.id asc
    limit v_limit + 1
  ),
  meta as (
    select (count(*) > v_limit) as has_more from page_plus
  )
  select
    pp.id,
    pp.clinic_id,
    pp.appointment_code,
    pp.appointment_date,
    pp.start_at,
    pp.end_at,
    pp.appointment_duration_minutes,
    pp.consultation_fee,
    pp.currency,
    pp.timezone,
    pp.schedule_version,
    pp.status,
    pp.booking_source,
    pp.patient_id,
    pp.patient_code,
    pp.patient_full_name,
    pp.patient_status,
    pp.patient_phone,
    pp.clinic_doctor_id,
    pp.doctor_professional_name,
    pp.doctor_specialization,
    pp.doctor_status,
    pp.created_at,
    pp.updated_at,
    m.has_more
  from page_plus pp
  cross join meta m
  order by pp.start_at asc, pp.id asc
  limit v_limit;
end;
$$;

revoke all on function private.get_clinic_appointments(
  uuid, date, date, uuid, uuid, public.appointment_status, timestamptz, uuid, integer
) from public, anon, authenticated;

create or replace function public.get_clinic_appointments(
  p_clinic_id uuid,
  p_start_date date default null,
  p_end_date date default null,
  p_clinic_doctor_id uuid default null,
  p_patient_id uuid default null,
  p_status public.appointment_status default null,
  p_cursor_start_at timestamptz default null,
  p_cursor_id uuid default null,
  p_page_size integer default 25
)
returns table(
  id uuid,
  clinic_id uuid,
  appointment_code text,
  appointment_date date,
  start_at timestamptz,
  end_at timestamptz,
  appointment_duration_minutes integer,
  consultation_fee numeric,
  currency text,
  timezone text,
  schedule_version integer,
  status public.appointment_status,
  booking_source public.appointment_booking_source,
  patient_id uuid,
  patient_code text,
  patient_full_name text,
  patient_status public.patient_status,
  patient_phone text,
  clinic_doctor_id uuid,
  doctor_professional_name text,
  doctor_specialization text,
  doctor_status public.clinic_doctor_status,
  created_at timestamptz,
  updated_at timestamptz,
  has_more boolean
)
language sql
security invoker
set search_path to ''
as $$
  select *
  from private.get_clinic_appointments(
    p_clinic_id,
    p_start_date,
    p_end_date,
    p_clinic_doctor_id,
    p_patient_id,
    p_status,
    p_cursor_start_at,
    p_cursor_id,
    p_page_size
  );
$$;

revoke all on function public.get_clinic_appointments(
  uuid, date, date, uuid, uuid, public.appointment_status, timestamptz, uuid, integer
) from public, anon;
grant execute on function public.get_clinic_appointments(
  uuid, date, date, uuid, uuid, public.appointment_status, timestamptz, uuid, integer
) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. get_clinic_appointment_details (Audited Detail RPC with Contact Gating)
-- -----------------------------------------------------------------------------

create or replace function private.get_clinic_appointment_details(
  p_clinic_id uuid,
  p_appointment_id uuid
)
returns table(
  id uuid,
  clinic_id uuid,
  appointment_code text,
  appointment_date date,
  start_at timestamptz,
  end_at timestamptz,
  appointment_duration_minutes integer,
  consultation_fee numeric,
  currency text,
  timezone text,
  schedule_version integer,
  status public.appointment_status,
  booking_source public.appointment_booking_source,
  version integer,
  patient_id uuid,
  patient_code text,
  patient_full_name text,
  patient_gender public.patient_gender,
  patient_date_of_birth date,
  patient_approximate_birth_year smallint,
  patient_phone text,
  patient_email text,
  patient_status public.patient_status,
  clinic_doctor_id uuid,
  doctor_professional_name text,
  doctor_specialization text,
  doctor_qualifications text,
  doctor_registration_number text,
  doctor_registration_council text,
  doctor_status public.clinic_doctor_status,
  doctor_member_status public.clinic_member_status,
  created_by_name text,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_can_view_contact boolean := false;
  v_rl record;
  v_row record;
  v_created_by_name text;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_clinic_id is null or p_appointment_id is null then
    raise exception 'Clinic and appointment identifiers are required' using errcode = '22023';
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    raise exception 'Verified email is required' using errcode = '42501';
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable' using errcode = '42501';
  end if;

  select *
  into v_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status;

  if not found or v_member.role not in (
    'owner'::public.clinic_role,
    'manager'::public.clinic_role,
    'receptionist'::public.clinic_role,
    'doctor'::public.clinic_role
  ) then
    raise exception 'You are not authorized to view appointments for this clinic'
      using errcode = '42501';
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
      raise exception 'An active clinic doctor association is required to view appointments'
        using errcode = '42501';
    end if;

    select cd.id
    into v_caller_cd_id
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id
      and cd.user_id = v_user_id
      and cd.status = 'active'::public.clinic_doctor_status;

    if v_caller_cd_id is null then
      raise exception 'An active clinic doctor association is required to view appointments'
        using errcode = '42501';
    end if;
  end if;

  v_can_view_contact := v_member.role in (
    'owner'::public.clinic_role,
    'manager'::public.clinic_role,
    'receptionist'::public.clinic_role
  );

  select *
  into v_rl
  from private.consume_rate_limit('appointment_detail_read', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many appointment detail requests. Please wait before trying again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object(
        'status', 429,
        'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text)
      )::text;
  end if;

  select
    a.id,
    a.clinic_id,
    a.appointment_code,
    a.appointment_date,
    a.start_at,
    a.end_at,
    a.appointment_duration_minutes,
    a.consultation_fee,
    a.currency,
    a.timezone,
    a.schedule_version,
    a.status,
    a.booking_source,
    a.version,
    a.patient_id,
    p.patient_code,
    p.full_name as patient_full_name,
    p.gender as patient_gender,
    p.date_of_birth as patient_date_of_birth,
    p.approximate_birth_year as patient_approximate_birth_year,
    p.phone as patient_phone,
    p.email as patient_email,
    p.status as patient_status,
    a.clinic_doctor_id,
    dp.professional_name as doctor_professional_name,
    dp.specialization as doctor_specialization,
    dp.qualifications as doctor_qualifications,
    dp.registration_number as doctor_registration_number,
    dp.registration_council as doctor_registration_council,
    cd.status as doctor_status,
    cm_doc.status as doctor_member_status,
    a.created_by,
    a.created_at,
    a.updated_at
  into v_row
  from public.appointments a
  join public.patients p
    on p.clinic_id = a.clinic_id and p.id = a.patient_id
  join public.clinic_doctors cd
    on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  join public.clinic_members cm_doc
    on cm_doc.clinic_id = cd.clinic_id and cm_doc.id = cd.clinic_member_id
  join public.doctor_profiles dp
    on dp.id = a.doctor_profile_id
  where a.clinic_id = p_clinic_id
    and a.id = p_appointment_id
    and (
      v_member.role <> 'doctor'::public.clinic_role
      or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id)
    );

  if not found then
    return;
  end if;

  select nullif(pg_catalog.btrim(pr.full_name), '')
  into v_created_by_name
  from public.profiles pr
  where pr.id = v_row.created_by;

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
    'appointment.viewed',
    'appointment',
    v_row.id::text,
    pg_catalog.jsonb_build_object(
      'appointment_code', v_row.appointment_code,
      'actor_role', v_member.role,
      'contact_included', v_can_view_contact
    )
  );

  return query
  select
    v_row.id,
    v_row.clinic_id,
    v_row.appointment_code,
    v_row.appointment_date,
    v_row.start_at,
    v_row.end_at,
    v_row.appointment_duration_minutes,
    v_row.consultation_fee,
    v_row.currency,
    v_row.timezone,
    v_row.schedule_version,
    v_row.status,
    v_row.booking_source,
    v_row.version,
    v_row.patient_id,
    v_row.patient_code,
    v_row.patient_full_name,
    v_row.patient_gender,
    v_row.patient_date_of_birth,
    v_row.patient_approximate_birth_year,
    case when v_can_view_contact then v_row.patient_phone else null::text end,
    case when v_can_view_contact then v_row.patient_email else null::text end,
    v_row.patient_status,
    v_row.clinic_doctor_id,
    v_row.doctor_professional_name,
    v_row.doctor_specialization,
    v_row.doctor_qualifications,
    v_row.doctor_registration_number,
    v_row.doctor_registration_council,
    v_row.doctor_status,
    v_row.doctor_member_status,
    v_created_by_name,
    v_row.created_at,
    v_row.updated_at;
end;
$$;

revoke all on function private.get_clinic_appointment_details(uuid, uuid)
  from public, anon, authenticated;

create or replace function public.get_clinic_appointment_details(
  p_clinic_id uuid,
  p_appointment_id uuid
)
returns table(
  id uuid,
  clinic_id uuid,
  appointment_code text,
  appointment_date date,
  start_at timestamptz,
  end_at timestamptz,
  appointment_duration_minutes integer,
  consultation_fee numeric,
  currency text,
  timezone text,
  schedule_version integer,
  status public.appointment_status,
  booking_source public.appointment_booking_source,
  version integer,
  patient_id uuid,
  patient_code text,
  patient_full_name text,
  patient_gender public.patient_gender,
  patient_date_of_birth date,
  patient_approximate_birth_year smallint,
  patient_phone text,
  patient_email text,
  patient_status public.patient_status,
  clinic_doctor_id uuid,
  doctor_professional_name text,
  doctor_specialization text,
  doctor_qualifications text,
  doctor_registration_number text,
  doctor_registration_council text,
  doctor_status public.clinic_doctor_status,
  doctor_member_status public.clinic_member_status,
  created_by_name text,
  created_at timestamptz,
  updated_at timestamptz
)
language sql
security invoker
set search_path to ''
as $$
  select *
  from private.get_clinic_appointment_details(p_clinic_id, p_appointment_id);
$$;

revoke all on function public.get_clinic_appointment_details(uuid, uuid)
  from public, anon;
grant execute on function public.get_clinic_appointment_details(uuid, uuid)
  to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. get_clinic_appointment_summary (Overview & Role-Scoped Operational Counts)
-- -----------------------------------------------------------------------------

create or replace function private.get_clinic_appointment_summary(
  p_clinic_id uuid
)
returns table(
  clinic_id uuid,
  clinic_timezone text,
  clinic_today date,
  today_total integer,
  today_scheduled integer,
  upcoming_7_days_scheduled integer,
  scope text
)
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_rl record;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_clinic_id is null then
    raise exception 'Clinic identifier is required' using errcode = '22023';
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    raise exception 'Verified email is required' using errcode = '42501';
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable' using errcode = '42501';
  end if;

  select *
  into v_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status;

  if not found or v_member.role not in (
    'owner'::public.clinic_role,
    'manager'::public.clinic_role,
    'receptionist'::public.clinic_role,
    'doctor'::public.clinic_role
  ) then
    raise exception 'You are not authorized to view appointment metrics for this clinic'
      using errcode = '42501';
  end if;

  if v_member.role = 'doctor'::public.clinic_role then
    if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
      raise exception 'An active clinic doctor association is required' using errcode = '42501';
    end if;

    select cd.id
    into v_caller_cd_id
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id
      and cd.user_id = v_user_id
      and cd.status = 'active'::public.clinic_doctor_status;

    if v_caller_cd_id is null then
      raise exception 'An active clinic doctor association is required' using errcode = '42501';
    end if;
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('appointment_summary_read', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many appointment summary requests. Please wait before trying again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object(
        'status', 429,
        'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text)
      )::text;
  end if;

  select coalesce(cs.timezone, 'Asia/Kolkata')
  into v_clinic_tz
  from public.clinic_settings cs
  where cs.clinic_id = p_clinic_id;

  v_clinic_tz := coalesce(v_clinic_tz, 'Asia/Kolkata');
  v_clinic_today := (pg_catalog.clock_timestamp() at time zone v_clinic_tz)::date;

  return query
  select
    p_clinic_id as clinic_id,
    v_clinic_tz as clinic_timezone,
    v_clinic_today as clinic_today,
    coalesce(count(*) filter (where a.appointment_date = v_clinic_today), 0)::integer as today_total,
    coalesce(count(*) filter (
      where a.appointment_date = v_clinic_today
        and a.status = 'scheduled'::public.appointment_status
    ), 0)::integer as today_scheduled,
    coalesce(count(*) filter (
      where a.appointment_date between v_clinic_today and (v_clinic_today + 6)
        and a.status = 'scheduled'::public.appointment_status
    ), 0)::integer as upcoming_7_days_scheduled,
    case
      when v_member.role = 'doctor'::public.clinic_role then 'own'
      else 'clinic'
    end as scope
  from public.appointments a
  where a.clinic_id = p_clinic_id
    and a.appointment_date between v_clinic_today and (v_clinic_today + 6)
    and (
      v_member.role <> 'doctor'::public.clinic_role
      or (a.clinic_doctor_id = v_caller_cd_id and a.doctor_user_id = v_user_id)
    );
end;
$$;

revoke all on function private.get_clinic_appointment_summary(uuid)
  from public, anon, authenticated;

create or replace function public.get_clinic_appointment_summary(
  p_clinic_id uuid
)
returns table(
  clinic_id uuid,
  clinic_timezone text,
  clinic_today date,
  today_total integer,
  today_scheduled integer,
  upcoming_7_days_scheduled integer,
  scope text
)
language sql
security invoker
set search_path to ''
as $$
  select *
  from private.get_clinic_appointment_summary(p_clinic_id);
$$;

revoke all on function public.get_clinic_appointment_summary(uuid)
  from public, anon;
grant execute on function public.get_clinic_appointment_summary(uuid)
  to authenticated, service_role;

