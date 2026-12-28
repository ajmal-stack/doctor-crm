create or replace function private.create_online_appointment(
  p_clinic_id uuid, p_clinic_doctor_id uuid, p_start_at timestamptz,
  p_expected_schedule_version integer, p_idempotency_key uuid,
  p_expected_consultation_fee numeric, p_patient_id uuid default null,
  p_new_patient jsonb default null, p_privacy_notice_version text default null,
  p_privacy_acknowledged boolean default false
)
returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_notice_ver text := nullif(pg_catalog.btrim(coalesce(p_privacy_notice_version, '')), '');
  v_fee numeric(10, 2);
  v_cs_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_clinic_year integer;
  v_rl record;
  v_link public.patient_account_links;
  v_full_name text;
  v_dob date := null;
  v_approx_year integer := null;
  v_gender public.patient_gender := null;
  v_phone text := null;
  v_raw_phone text;
  v_address text := null;
  v_emerg_name text := null;
  v_raw_emerg_phone text;
  v_emerg_phone text := null;
  v_emerg_rel public.patient_contact_relation := null;
  v_rel public.patient_account_link_relation;
  v_norm_new jsonb := null;
  v_hash text;
begin
  select * into v_auth from private.assert_recent_online_auth(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(403, v_auth.code, v_auth.message);
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null or p_start_at is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, doctor, slot start time, and idempotency key are required.');
  end if;
  if p_expected_schedule_version is null or p_expected_schedule_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid schedule version is required.');
  end if;
  if not pg_catalog.isfinite(p_start_at) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Appointment start timestamp must be finite.');
  end if;
  if p_expected_consultation_fee is null or p_expected_consultation_fee = 'NaN'::numeric
     or p_expected_consultation_fee = 'Infinity'::numeric or p_expected_consultation_fee = '-Infinity'::numeric
     or p_expected_consultation_fee < 0.00 or p_expected_consultation_fee > 1000000.00
     or p_expected_consultation_fee <> pg_catalog.round(p_expected_consultation_fee, 2) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Confirmed consultation fee must be a finite non-negative amount.');
  end if;
  v_fee := pg_catalog.round(p_expected_consultation_fee, 2);

  if coalesce(p_privacy_acknowledged, false) is distinct from true or v_notice_ver is null or pg_catalog.char_length(v_notice_ver) < 2 or pg_catalog.char_length(v_notice_ver) > 40 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Acknowledge the clinic privacy notice before confirming your online appointment.');
  end if;

  if not private.is_online_booking_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service booking is currently unavailable for this clinic.');
  end if;

  if (p_patient_id is null) = (p_new_patient is null) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Provide either an existing linked patient profile or new patient registration details.');
  end if;

  perform private.mark_patient_only_account(v_user_id);

  select * into v_rl from private.consume_rate_limit('online_appointment_create', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many online booking attempts for this clinic. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_rl from private.consume_rate_limit('online_appointment_create_global', v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many online booking attempts. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  if p_patient_id is not null then
    select * into v_link from public.patient_account_links pal
    where pal.clinic_id = p_clinic_id and pal.patient_id = p_patient_id and pal.user_id = v_user_id and pal.link_status = 'active'::public.patient_account_link_status;
    if not found then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Selected patient profile is not actively linked to your verified account at this clinic.');
    end if;

    v_hash := private.compute_appointment_request_hash_v2(
      v_user_id, p_clinic_id, p_clinic_doctor_id, 'online'::public.appointment_booking_source,
      p_start_at, p_expected_schedule_version, v_fee, p_patient_id,
      null, null, null, null, null, null, null, null, null, null, v_notice_ver, true
    );

    return private.execute_appointment_booking(
      v_user_id, 'patient_account', p_clinic_id, p_patient_id, p_clinic_doctor_id,
      'online'::public.appointment_booking_source, p_start_at, p_expected_schedule_version,
      p_idempotency_key, v_fee, v_hash, null, v_link.id, null
    );
  end if;

  begin
    select coalesce(cs.timezone, 'Asia/Kolkata') into v_cs_tz from public.clinic_settings cs where cs.clinic_id = p_clinic_id;
    v_clinic_today := (pg_catalog.clock_timestamp() at time zone coalesce(v_cs_tz, 'Asia/Kolkata'))::date;
    v_clinic_year := extract(year from v_clinic_today)::integer;

    v_rel := nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'relationship_label', '')), '')::public.patient_account_link_relation;
    if v_rel is null then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Specify who this appointment is for (Self or Dependent).');
    end if;

    v_full_name := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_new_patient ->> 'full_name', ''), '\s+', ' ', 'g'));
    if pg_catalog.char_length(v_full_name) < 1 or pg_catalog.char_length(v_full_name) > 120 or v_full_name ~ E'[\x01-\x1F\x7F]' then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Patient full name must be between 1 and 120 valid characters.');
    end if;

    if nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'date_of_birth', '')), '') is not null then
      v_dob := (p_new_patient ->> 'date_of_birth')::date;
    end if;
    if nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'approximate_birth_year', '')), '') is not null then
      v_approx_year := (p_new_patient ->> 'approximate_birth_year')::integer;
    end if;
    if v_dob is not null and v_approx_year is not null then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Provide either date of birth or approximate age, not both.');
    end if;
    if v_dob is not null and (v_dob < date '1900-01-01' or v_dob > v_clinic_today) then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Date of birth must be between 1900-01-01 and today.');
    end if;
    if v_approx_year is not null and (v_approx_year < 1900 or v_approx_year > v_clinic_year) then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Approximate birth year is out of valid range.');
    end if;

    if nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'gender', '')), '') is not null then
      v_gender := (p_new_patient ->> 'gender')::public.patient_gender;
    end if;

    v_raw_phone := pg_catalog.btrim(coalesce(p_new_patient ->> 'phone', ''));
    if v_raw_phone <> '' then
      v_phone := private.normalize_indian_phone(v_raw_phone);
      if v_phone is null then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Enter a valid 10-digit Indian phone number.');
      end if;
    end if;

    v_address := nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'address', '')), '');
    if v_address is not null and (pg_catalog.char_length(v_address) > 300 or v_address ~ E'[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]') then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Address must be 300 characters or fewer.');
    end if;

    v_emerg_name := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_new_patient ->> 'emergency_contact_name', ''), '\s+', ' ', 'g')), '');
    if v_emerg_name is not null and (pg_catalog.char_length(v_emerg_name) > 120 or v_emerg_name ~ E'[\x01-\x1F\x7F]') then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Emergency contact name must be 120 characters or fewer.');
    end if;

    v_raw_emerg_phone := pg_catalog.btrim(coalesce(p_new_patient ->> 'emergency_contact_phone', ''));
    if v_raw_emerg_phone <> '' then
      v_emerg_phone := private.normalize_indian_phone(v_raw_emerg_phone);
      if v_emerg_phone is null then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Enter a valid 10-digit Indian emergency contact phone number.');
      end if;
    end if;

    if nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'emergency_contact_relation', '')), '') is not null then
      v_emerg_rel := (p_new_patient ->> 'emergency_contact_relation')::public.patient_contact_relation;
    end if;
    if v_emerg_rel is not null and v_emerg_name is null and v_emerg_phone is null then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Enter an emergency contact name or phone when specifying relation.');
    end if;
  exception
    when invalid_text_representation or datetime_field_overflow then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Invalid patient profile field format.');
  end;

  v_norm_new := pg_catalog.jsonb_build_object(
    'full_name', v_full_name, 'date_of_birth', v_dob, 'approximate_birth_year', v_approx_year,
    'gender', v_gender, 'phone', v_phone, 'address', v_address,
    'emergency_contact_name', v_emerg_name, 'emergency_contact_phone', v_emerg_phone,
    'emergency_contact_relation', v_emerg_rel, 'relationship_label', v_rel,
    'verified_email', v_auth.verified_email, 'privacy_notice_version', v_notice_ver
  );

  v_hash := private.compute_appointment_request_hash_v2(
    v_user_id, p_clinic_id, p_clinic_doctor_id, 'online'::public.appointment_booking_source,
    p_start_at, p_expected_schedule_version, v_fee, null,
    v_full_name, v_dob, v_approx_year, v_gender, v_phone, v_address,
    v_emerg_name, v_emerg_phone, v_emerg_rel, v_rel, v_notice_ver, true
  );

  return private.execute_appointment_booking(
    v_user_id, 'patient_account', p_clinic_id, null, p_clinic_doctor_id,
    'online'::public.appointment_booking_source, p_start_at, p_expected_schedule_version,
    p_idempotency_key, v_fee, v_hash, null, null, v_norm_new
  );
end;
$function$;

revoke all on function private.create_online_appointment(
  uuid, uuid, timestamptz, integer, uuid, numeric, uuid, jsonb, text, boolean
) from public, anon, authenticated;
grant execute on function private.create_online_appointment(
  uuid, uuid, timestamptz, integer, uuid, numeric, uuid, jsonb, text, boolean
) to authenticated;

create or replace function public.create_online_appointment(
  p_clinic_id uuid, p_clinic_doctor_id uuid, p_start_at timestamptz,
  p_expected_schedule_version integer, p_idempotency_key uuid,
  p_expected_consultation_fee numeric, p_patient_id uuid default null,
  p_new_patient jsonb default null, p_privacy_notice_version text default null,
  p_privacy_acknowledged boolean default false
)
returns jsonb language sql set search_path to ''
as $function$
  select private.create_online_appointment(
    p_clinic_id, p_clinic_doctor_id, p_start_at, p_expected_schedule_version,
    p_idempotency_key, p_expected_consultation_fee, p_patient_id, p_new_patient,
    p_privacy_notice_version, p_privacy_acknowledged
  );
$function$;

revoke all on function public.create_online_appointment(
  uuid, uuid, timestamptz, integer, uuid, numeric, uuid, jsonb, text, boolean
) from public, anon;
grant execute on function public.create_online_appointment(
  uuid, uuid, timestamptz, integer, uuid, numeric, uuid, jsonb, text, boolean
) to authenticated;
