-- =============================================================================
-- Phase 3.4 Final Hardening — Require Explicit Consultation Fee Confirmation &
-- Include Confirmed Fee in Canonical Idempotency Request Hash
-- =============================================================================

drop function if exists public.create_appointment(
  uuid, uuid, uuid, timestamptz, integer, uuid, numeric
);

drop function if exists private.create_appointment(
  uuid, uuid, uuid, timestamptz, integer, uuid, numeric
);

drop function if exists private.compute_appointment_request_hash(
  uuid, uuid, uuid, timestamptz, integer
);

create or replace function private.compute_appointment_request_hash(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_clinic_doctor_id uuid,
  p_start_at timestamptz,
  p_expected_schedule_version integer,
  p_expected_consultation_fee numeric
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
        'expected_schedule_version', p_expected_schedule_version,
        'expected_consultation_fee', pg_catalog.btrim(
          pg_catalog.to_char(pg_catalog.round(p_expected_consultation_fee, 2), 'FM999999990.00')
        )
      )::text,
      'sha256'
    ),
    'hex'
  );
$$;

revoke all on function private.compute_appointment_request_hash(
  uuid, uuid, uuid, timestamptz, integer, numeric
) from public, anon, authenticated, service_role;

create or replace function private.create_appointment(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_clinic_doctor_id uuid,
  p_start_at timestamptz,
  p_expected_schedule_version integer,
  p_idempotency_key uuid,
  p_expected_consultation_fee numeric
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
  v_expected_fee numeric(10, 2);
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

  if p_expected_consultation_fee is null then
    return private.rpc_error_response(
      400,
      'VALIDATION_ERROR',
      'Confirmed consultation fee is required to book an appointment.'
    );
  end if;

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
      p_expected_schedule_version,
      v_expected_fee
    );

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

      if v_existing.consultation_fee is distinct from v_expected_fee then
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

    if v_cd.consultation_fee is distinct from v_expected_fee then
      return private.rpc_error_response_with_data(
        409,
        'FEE_CHANGED',
        pg_catalog.format(
          'Consultation fee changed to %s %s while preparing this booking. Please review and confirm the updated fee.',
          v_clinic_currency,
          pg_catalog.btrim(pg_catalog.to_char(v_cd.consultation_fee, 'FM999999990.00'))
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
) from public, anon;
grant execute on function private.create_appointment(
  uuid, uuid, uuid, timestamptz, integer, uuid, numeric
) to authenticated, service_role;

create or replace function public.create_appointment(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_clinic_doctor_id uuid,
  p_start_at timestamptz,
  p_expected_schedule_version integer,
  p_idempotency_key uuid,
  p_expected_consultation_fee numeric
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

notify pgrst, 'reload schema';
