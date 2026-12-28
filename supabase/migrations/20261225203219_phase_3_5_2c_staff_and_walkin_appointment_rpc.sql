drop function if exists public.create_appointment(uuid, uuid, uuid, timestamptz, integer, uuid, numeric);
drop function if exists private.create_appointment(uuid, uuid, uuid, timestamptz, integer, uuid, numeric);

create or replace function private.create_appointment(
  p_clinic_id uuid, p_patient_id uuid, p_clinic_doctor_id uuid,
  p_start_at timestamptz, p_expected_schedule_version integer,
  p_idempotency_key uuid, p_expected_consultation_fee numeric,
  p_booking_source public.appointment_booking_source default 'staff'::public.appointment_booking_source
)
returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_caller_id uuid;
  v_rl record;
  v_fee numeric(10, 2);
  v_hash text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_booking_source is null or p_booking_source not in ('staff'::public.appointment_booking_source, 'walk_in'::public.appointment_booking_source) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Staff booking accepts only staff desk or walk-in booking sources.');
  end if;

  if p_clinic_id is null or p_patient_id is null or p_clinic_doctor_id is null or p_start_at is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, patient, doctor, start time, and idempotency key are required.');
  end if;

  if p_expected_schedule_version is null or p_expected_schedule_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid schedule version is required to book an appointment.');
  end if;

  if not pg_catalog.isfinite(p_start_at) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Appointment start timestamp must be finite.');
  end if;

  if p_expected_consultation_fee is null
     or p_expected_consultation_fee = 'NaN'::numeric
     or p_expected_consultation_fee = 'Infinity'::numeric
     or p_expected_consultation_fee = '-Infinity'::numeric
     or p_expected_consultation_fee < 0.00
     or p_expected_consultation_fee > 1000000.00
     or p_expected_consultation_fee <> pg_catalog.round(p_expected_consultation_fee, 2) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Confirmed consultation fee must be a finite non-negative amount with at most 2 decimal places.');
  end if;
  v_fee := pg_catalog.round(p_expected_consultation_fee, 2);

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verified email is required.');
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for appointment booking.');
  end if;

  select cm.id into v_caller_id from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);
  if not found or v_caller_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can book appointments.');
  end if;

  select * into v_rl from private.consume_rate_limit('appointment_create', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many appointment booking requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_appointment_request_hash_v2(
    v_user_id, p_clinic_id, p_clinic_doctor_id, p_booking_source, p_start_at,
    p_expected_schedule_version, v_fee, p_patient_id
  );

  return private.execute_appointment_booking(
    v_user_id, 'clinic_staff', p_clinic_id, p_patient_id, p_clinic_doctor_id,
    p_booking_source, p_start_at, p_expected_schedule_version, p_idempotency_key,
    v_fee, v_hash, v_caller_id, null, null
  );
end;
$function$;

revoke all on function private.create_appointment(uuid, uuid, uuid, timestamptz, integer, uuid, numeric, public.appointment_booking_source) from public, anon, authenticated;
grant execute on function private.create_appointment(uuid, uuid, uuid, timestamptz, integer, uuid, numeric, public.appointment_booking_source) to authenticated;

create or replace function public.create_appointment(
  p_clinic_id uuid, p_patient_id uuid, p_clinic_doctor_id uuid,
  p_start_at timestamptz, p_expected_schedule_version integer,
  p_idempotency_key uuid, p_expected_consultation_fee numeric,
  p_booking_source public.appointment_booking_source default 'staff'::public.appointment_booking_source
)
returns jsonb language sql set search_path to ''
as $function$
  select private.create_appointment(
    p_clinic_id, p_patient_id, p_clinic_doctor_id, p_start_at,
    p_expected_schedule_version, p_idempotency_key, p_expected_consultation_fee, p_booking_source
  );
$function$;

revoke all on function public.create_appointment(uuid, uuid, uuid, timestamptz, integer, uuid, numeric, public.appointment_booking_source) from public, anon;
grant execute on function public.create_appointment(uuid, uuid, uuid, timestamptz, integer, uuid, numeric, public.appointment_booking_source) to authenticated;
