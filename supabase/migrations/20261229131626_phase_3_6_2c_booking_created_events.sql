create or replace function private.execute_appointment_booking(
  p_actor_user_id uuid,
  p_actor_type text,
  p_clinic_id uuid,
  p_patient_id uuid,
  p_clinic_doctor_id uuid,
  p_booking_source public.appointment_booking_source,
  p_start_at timestamptz,
  p_expected_schedule_version integer,
  p_idempotency_key uuid,
  p_expected_fee numeric,
  p_request_hash text,
  p_caller_member_id uuid default null,
  p_online_patient_link_id uuid default null,
  p_new_patient jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_tz text := 'Asia/Kolkata';
  v_cur text := 'INR';
  v_cd_member_id uuid;
  v_caller public.clinic_members;
  v_doc_member public.clinic_members;
  v_cd public.clinic_doctors;
  v_existing public.appointments;
  v_created_event public.appointment_events;
  v_orig_fee numeric(10, 2);
  v_v1_hash text;
  v_patient_id uuid := p_patient_id;
  v_patient_code text;
  v_patient_name text;
  v_link_id uuid := p_online_patient_link_id;
  v_patient public.patients;
  v_link public.patient_account_links;
  v_min_lead integer := 0;
  v_max_days integer := 90;
  v_max_active integer := null;
  v_active_cnt integer := 0;
  v_rel public.patient_account_link_relation;
  v_live_now timestamptz;
  v_cutoff timestamptz;
  v_clinic_today date;
  v_appt_date date;
  v_slot record;
  v_conflict boolean := false;
  v_code text;
  v_created public.appointments;
  v_doc_name text;
  v_np record;
  v_err text;
  v_con text;
begin
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for appointment booking.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_cur := coalesce(v_cs.currency, 'INR');

  select cd.clinic_member_id into v_cd_member_id
  from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = p_clinic_doctor_id;

  if p_actor_type = 'clinic_staff' then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id in (p_caller_member_id, coalesce(v_cd_member_id, p_caller_member_id))
    order by cm.id asc for share;

    select * into v_caller from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.id = p_caller_member_id;
    if not found or v_caller.status is distinct from 'active'::public.clinic_member_status
       or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can book appointments.');
    end if;
  elsif v_cd_member_id is not null then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id = v_cd_member_id for share;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('appointment_idempotency:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select * into v_existing from public.appointments a
  where a.clinic_id = p_clinic_id and a.idempotency_key = p_idempotency_key;

  if found then
    if v_existing.created_by is distinct from p_actor_user_id
       or v_existing.booking_actor_type is distinct from p_actor_type
       or v_existing.booking_source is distinct from p_booking_source then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key belongs to another booking attempt. Start a fresh booking.');
    end if;
    if v_existing.request_hash_version = 1 then
      if p_booking_source <> 'staff'::public.appointment_booking_source or p_patient_id is null then
        return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key conflicts with an existing appointment.');
      end if;
      v_v1_hash := private.compute_appointment_request_hash(p_clinic_id, p_patient_id, p_clinic_doctor_id, p_start_at, p_expected_schedule_version, p_expected_fee);
      if v_existing.request_hash is distinct from v_v1_hash then
        return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key was already used with different appointment details.');
      end if;
    elsif v_existing.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key was already used with different appointment details.');
    end if;

    select * into v_created_event from public.appointment_events ae
    where ae.clinic_id = p_clinic_id
      and ae.appointment_id = v_existing.id
      and ae.event_type = 'created'::public.appointment_event_type;
    v_orig_fee := coalesce(v_created_event.new_consultation_fee, v_existing.consultation_fee);

    if v_orig_fee is distinct from p_expected_fee then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key conflicts with the previously recorded fee amount.');
    end if;

    if v_existing.booking_source = 'online'::public.appointment_booking_source then
      select * into v_link from public.patient_account_links pal
      where pal.clinic_id = p_clinic_id
        and pal.id = v_existing.online_patient_link_id
        and pal.user_id = p_actor_user_id
        and pal.link_status = 'active'::public.patient_account_link_status;
      if not found then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Your link to this patient profile has been revoked.');
      end if;
    end if;

    select p.patient_code, p.full_name into v_patient_code, v_patient_name
    from public.patients p where p.clinic_id = p_clinic_id and p.id = v_existing.patient_id;
    select dp.professional_name into v_doc_name
    from public.doctor_profiles dp where dp.id = v_existing.doctor_profile_id;

    return private.rpc_success_response('Existing appointment returned for idempotent retry.', pg_catalog.jsonb_build_object(
      'id', v_existing.id, 'clinic_id', v_existing.clinic_id, 'appointment_code', v_existing.appointment_code,
      'patient_id', v_existing.patient_id, 'patient_code', v_patient_code, 'patient_full_name', v_patient_name,
      'clinic_doctor_id', v_existing.clinic_doctor_id, 'doctor_professional_name', v_doc_name,
      'appointment_date', v_existing.appointment_date, 'start_at', v_existing.start_at, 'end_at', v_existing.end_at,
      'appointment_duration_minutes', v_existing.appointment_duration_minutes, 'consultation_fee', v_existing.consultation_fee,
      'currency', v_existing.currency, 'timezone', v_existing.timezone, 'schedule_version', v_existing.schedule_version,
      'status', v_existing.status, 'booking_source', v_existing.booking_source, 'booking_actor_type', v_existing.booking_actor_type,
      'online_patient_link_id', v_existing.online_patient_link_id, 'version', v_existing.version,
      'reschedule_count', v_existing.reschedule_count, 'patient_reschedule_count', v_existing.patient_reschedule_count,
      'created_at', v_existing.created_at,
      'idempotent_replay', true,
      'superseded_by_later_changes', (v_existing.version > 1)
    ));
  end if;

  if p_booking_source = 'online'::public.appointment_booking_source then
    if not private.is_online_booking_enabled_for_clinic(p_clinic_id) then
      return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service booking is currently unavailable for this clinic.');
    end if;
    v_min_lead := coalesce(v_cs.online_booking_min_lead_minutes, 60);
    v_max_days := coalesce(v_cs.online_booking_max_days, 14);
    v_max_active := coalesce(v_cs.online_booking_max_active_per_user, 3);
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('online_cap:' || p_clinic_id::text), pg_catalog.hashtext(p_actor_user_id::text));
    select count(*)::integer into v_active_cnt from public.appointments a
    where a.clinic_id = p_clinic_id and a.created_by = p_actor_user_id
      and a.booking_source = 'online'::public.appointment_booking_source
      and a.status = 'scheduled'::public.appointment_status and a.end_at > pg_catalog.clock_timestamp();
    if v_active_cnt >= v_max_active then
      return private.rpc_error_response(409, 'BOOKING_LIMIT_REACHED', pg_catalog.format('You can hold at most %s upcoming online appointments at this clinic.', v_max_active));
    end if;
  end if;

  if v_cd_member_id is null then raise exception 'Doctor not found' using errcode = 'P0002'; end if;
  select * into v_cd from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = p_clinic_doctor_id for share;
  if not found then raise exception 'Doctor not found' using errcode = 'P0002'; end if;
  select * into v_doc_member from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.id = v_cd.clinic_member_id;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_doc_member.status is distinct from 'active'::public.clinic_member_status
     or v_doc_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(409, 'DOCTOR_UNAVAILABLE', 'This doctor is currently inactive or restricted and cannot accept new bookings.');
  end if;
  if p_booking_source = 'online'::public.appointment_booking_source and v_cd.online_booking_enabled is distinct from true then
    return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service booking is disabled for this doctor.');
  end if;
  if v_cd.schedule_version is distinct from p_expected_schedule_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Doctor schedule changed since slots were loaded. Refresh available times before confirming.');
  end if;
  if v_cd.consultation_fee is distinct from p_expected_fee then
    return private.rpc_error_response_with_data(409, 'FEE_CHANGED',
      pg_catalog.format('Consultation fee changed to %s %s while preparing this booking. Please review and confirm the updated fee.', v_cur, pg_catalog.btrim(pg_catalog.to_char(v_cd.consultation_fee, 'FM999999990.00'))),
      pg_catalog.jsonb_build_object('current_fee', v_cd.consultation_fee, 'currency', v_cur, 'appointment_duration_minutes', v_cd.appointment_duration, 'schedule_version', v_cd.schedule_version));
  end if;

  if v_patient_id is not null then
    select * into v_patient from public.patients p where p.clinic_id = p_clinic_id and p.id = v_patient_id for share;
    if not found then raise exception 'Patient not found' using errcode = 'P0002'; end if;
    if v_patient.status is distinct from 'active'::public.patient_status then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Archived patients cannot be booked for new appointments.');
    end if;
    v_patient_code := v_patient.patient_code;
    v_patient_name := v_patient.full_name;
    if p_booking_source = 'online'::public.appointment_booking_source then
      select * into v_link from public.patient_account_links pal
      where pal.clinic_id = p_clinic_id and pal.id = p_online_patient_link_id
        and pal.patient_id = v_patient_id and pal.user_id = p_actor_user_id
        and pal.link_status = 'active'::public.patient_account_link_status for share;
      if not found then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Selected patient profile is not actively linked to your verified account.');
      end if;
    end if;
  else
    if p_booking_source is distinct from 'online'::public.appointment_booking_source or p_new_patient is null then
      raise exception 'Patient selection is required' using errcode = '22023';
    end if;
    v_rel := (p_new_patient ->> 'relationship_label')::public.patient_account_link_relation;
    if v_rel = 'self'::public.patient_account_link_relation then
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('online_self_link:' || p_clinic_id::text), pg_catalog.hashtext(p_actor_user_id::text));
      if exists (select 1 from public.patient_account_links pal where pal.clinic_id = p_clinic_id and pal.user_id = p_actor_user_id and pal.link_status = 'active'::public.patient_account_link_status and pal.relationship_label = 'self'::public.patient_account_link_relation) then
        return private.rpc_error_response(409, 'CONFLICT', 'A Self profile is already linked to your account at this clinic. Select it instead of creating a duplicate Self record.');
      end if;
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('doctor_booking'), pg_catalog.hashtext(v_cd.doctor_profile_id::text));
  v_live_now := pg_catalog.clock_timestamp();
  v_cutoff := v_live_now + pg_catalog.make_interval(mins => greatest(0, v_min_lead));
  v_clinic_today := (v_live_now at time zone v_tz)::date;
  v_appt_date := (p_start_at at time zone v_tz)::date;

  if v_appt_date < v_clinic_today then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Appointments cannot be booked in the past.');
  end if;
  if v_appt_date > (v_clinic_today + v_max_days) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', pg_catalog.format('Appointments can only be booked up to %s calendar days ahead.', v_max_days));
  end if;

  select cs.slot_date, cs.slot_start_at, cs.slot_end_at, cs.duration_minutes, cs.schedule_version, cs.clinic_timezone
  into v_slot from private.list_doctor_candidate_slots(p_clinic_id, v_cd.id, v_cd.appointment_duration, v_cd.schedule_version, v_tz, v_appt_date, v_appt_date, v_cutoff) cs
  where cs.slot_start_at = p_start_at limit 1;

  if not found then
    return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot is unavailable or outside the booking window. Refresh available slots and choose another time.');
  end if;

  select exists(select 1 from public.appointments a where a.doctor_profile_id = v_cd.doctor_profile_id and a.status in ('scheduled','checked_in','in_progress','completed') and pg_catalog.tstzrange(a.start_at, a.end_at, '[)') && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')) into v_conflict;
  if v_conflict then
    return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot is no longer available for this doctor.');
  end if;

  if v_patient_id is not null then
    select exists(select 1 from public.appointments a where a.clinic_id = p_clinic_id and a.patient_id = v_patient_id and a.status in ('scheduled','checked_in','in_progress','completed') and pg_catalog.tstzrange(a.start_at, a.end_at, '[)') && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')) into v_conflict;
    if v_conflict then
      return private.rpc_error_response(409, 'PATIENT_CONFLICT', 'This patient already has an overlapping appointment during the selected time.');
    end if;
  else
    select * into v_np from private.create_online_patient_and_link(
      p_clinic_id, p_actor_user_id, p_new_patient ->> 'verified_email',
      p_new_patient ->> 'full_name', (p_new_patient ->> 'date_of_birth')::date, (p_new_patient ->> 'approximate_birth_year')::integer,
      (p_new_patient ->> 'gender')::public.patient_gender, p_new_patient ->> 'phone', p_new_patient ->> 'address',
      p_new_patient ->> 'emergency_contact_name', p_new_patient ->> 'emergency_contact_phone',
      (p_new_patient ->> 'emergency_contact_relation')::public.patient_contact_relation, v_rel, p_new_patient ->> 'privacy_notice_version'
    );
    v_patient_id := v_np.patient_id;
    v_patient_code := v_np.patient_code;
    v_patient_name := v_np.patient_full_name;
    v_link_id := v_np.link_id;
  end if;

  v_code := private.next_appointment_code(p_clinic_id);
  insert into public.appointments (
    clinic_id, appointment_code, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id,
    appointment_date, start_at, end_at, appointment_duration_minutes, consultation_fee, currency, timezone,
    schedule_version, status, booking_source, booking_actor_type, request_hash_version, online_patient_link_id,
    idempotency_key, request_hash, version, created_by, updated_by
  ) values (
    p_clinic_id, v_code, v_patient_id, v_cd.id, v_cd.doctor_profile_id, v_cd.user_id,
    v_slot.slot_date, v_slot.slot_start_at, v_slot.slot_end_at, v_slot.duration_minutes, v_cd.consultation_fee, v_cur, v_tz,
    v_cd.schedule_version, 'scheduled'::public.appointment_status, p_booking_source, p_actor_type, 2, v_link_id,
    p_idempotency_key, p_request_hash, 1, p_actor_user_id, p_actor_user_id
  ) returning * into v_created;

  insert into public.appointment_events (
    clinic_id, appointment_id, event_type, appointment_version, previous_status, new_status,
    new_appointment_date, new_start_at, new_end_at, new_duration_minutes, new_consultation_fee,
    new_schedule_version, new_reschedule_count, new_patient_reschedule_count,
    currency, timezone, reason_code, actor_id, actor_type, actor_role, mutation_idempotency_key, created_at
  ) values (
    v_created.clinic_id, v_created.id, 'created'::public.appointment_event_type, 1, null, v_created.status,
    v_created.appointment_date, v_created.start_at, v_created.end_at, v_created.appointment_duration_minutes, v_created.consultation_fee,
    v_created.schedule_version, 0, 0,
    v_created.currency, v_created.timezone, null, p_actor_user_id, p_actor_type,
    case when p_actor_type = 'patient_account' then 'patient_account' else v_caller.role::text end,
    null, v_created.created_at
  );

  select dp.professional_name into v_doc_name from public.doctor_profiles dp where dp.id = v_cd.doctor_profile_id;
  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'appointment.created', 'appointment', v_created.id::text,
    pg_catalog.jsonb_build_object(
      'appointment_code', v_created.appointment_code, 'patient_id', v_created.patient_id,
      'clinic_doctor_id', v_created.clinic_doctor_id, 'doctor_profile_id', v_created.doctor_profile_id,
      'appointment_date', v_created.appointment_date, 'start_at', v_created.start_at, 'end_at', v_created.end_at,
      'appointment_duration_minutes', v_created.appointment_duration_minutes, 'consultation_fee', v_created.consultation_fee,
      'currency', v_created.currency, 'schedule_version', v_created.schedule_version, 'booking_source', v_created.booking_source,
      'booking_actor_type', v_created.booking_actor_type, 'online_patient_link_id', v_created.online_patient_link_id,
      'request_hash_version', v_created.request_hash_version, 'status', v_created.status
    )
  );

  return private.rpc_success_response('Appointment scheduled successfully.', pg_catalog.jsonb_build_object(
    'id', v_created.id, 'clinic_id', v_created.clinic_id, 'appointment_code', v_created.appointment_code,
    'patient_id', v_created.patient_id, 'patient_code', v_patient_code, 'patient_full_name', v_patient_name,
    'clinic_doctor_id', v_created.clinic_doctor_id, 'doctor_professional_name', v_doc_name,
    'appointment_date', v_created.appointment_date, 'start_at', v_created.start_at, 'end_at', v_created.end_at,
    'appointment_duration_minutes', v_created.appointment_duration_minutes, 'consultation_fee', v_created.consultation_fee,
    'currency', v_created.currency, 'timezone', v_created.timezone, 'schedule_version', v_created.schedule_version,
    'status', v_created.status, 'booking_source', v_created.booking_source, 'booking_actor_type', v_created.booking_actor_type,
    'online_patient_link_id', v_created.online_patient_link_id, 'version', v_created.version,
    'reschedule_count', v_created.reschedule_count, 'patient_reschedule_count', v_created.patient_reschedule_count,
    'created_at', v_created.created_at,
    'idempotent_replay', false,
    'superseded_by_later_changes', false
  ));
exception
  when sqlstate 'P0002' then return private.rpc_error_response(404, 'NOT_FOUND', 'Requested patient or clinic doctor was not found.');
  when sqlstate '54000' then return private.rpc_error_response(409, 'COUNTER_EXHAUSTED', 'Clinic reference capacity has been reached.');
  when sqlstate '23P01' or sqlstate '23505' then
    get stacked diagnostics v_con = constraint_name;
    if v_con = 'appointments_patient_no_overlap' then return private.rpc_error_response(409, 'PATIENT_CONFLICT', 'This patient already has an overlapping appointment during the selected time.');
    elsif v_con = 'appointments_practitioner_no_overlap' then return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot was booked concurrently. Please choose another time.');
    elsif v_con = 'patient_account_links_one_active_self_idx' then return private.rpc_error_response(409, 'CONFLICT', 'A Self profile is already linked to your account at this clinic.');
    else return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Appointment booking conflicted with a concurrent update. Please reload and try again.');
    end if;
  when sqlstate '22023' or sqlstate '23514' or sqlstate '22003' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid appointment booking payload.'));
  when sqlstate '40P01' or sqlstate '40001' then return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Appointment booking conflicted with another transaction. Please retry.');
end;
$function$;
