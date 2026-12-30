-- =============================================================================
-- Phase 3.6 Part 3b — Staff & Patient Rescheduling Engine and Wrappers
-- =============================================================================

create or replace function private.execute_appointment_reschedule(
  p_actor_user_id uuid,
  p_actor_type text,
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_new_start_at timestamptz,
  p_expected_schedule_version integer,
  p_expected_fee numeric,
  p_expected_duration_minutes integer,
  p_reason_code public.appointment_change_reason,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_request_hash text,
  p_caller_member_id uuid default null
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
  v_peek record;
  v_caller public.clinic_members;
  v_actor_role text;
  v_idem private.appointment_mutation_idempotency;
  v_cd public.clinic_doctors;
  v_doc_member public.clinic_members;
  v_patient public.patients;
  v_link public.patient_account_links;
  v_appt public.appointments;
  v_updated public.appointments;
  v_event_id uuid;
  v_now timestamptz;
  v_cutoff_resched timestamptz;
  v_cutoff_minutes integer := 120;
  v_max_patient_resched integer := 2;
  v_min_lead integer := 0;
  v_max_days integer := 90;
  v_cutoff_new_slot timestamptz;
  v_clinic_today date;
  v_new_appt_date date;
  v_slot record;
  v_conflict boolean := false;
  v_mut_snapshot jsonb;
  v_current_snapshot jsonb;
  v_err text;
  v_con text;
begin
  -- Rank 1: clinics FOR SHARE
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for appointment modifications.');
  end if;

  -- Rank 2: clinic_settings FOR SHARE
  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_cur := coalesce(v_cs.currency, 'INR');

  -- Peek immutable fields without row lock
  select
    a.clinic_doctor_id,
    a.doctor_profile_id,
    a.patient_id,
    a.booking_source,
    a.booking_actor_type,
    a.created_by,
    a.online_patient_link_id,
    cd.clinic_member_id
  into v_peek
  from public.appointments a
  left join public.clinic_doctors cd
    on cd.clinic_id = a.clinic_id and cd.id = a.clinic_doctor_id
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id;

  -- Rank 3: clinic_members ascending FOR SHARE
  if p_actor_type = 'clinic_staff' then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (p_caller_member_id, coalesce(v_peek.clinic_member_id, p_caller_member_id))
    order by cm.id asc for share;

    select * into v_caller from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id = p_caller_member_id;
    if not found or v_caller.status is distinct from 'active'::public.clinic_member_status
       or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can reschedule appointments.');
    end if;
    v_actor_role := v_caller.role::text;
  else
    if v_peek.clinic_member_id is not null then
      perform cm.id from public.clinic_members cm
      where cm.clinic_id = p_clinic_id and cm.id = v_peek.clinic_member_id for share;
    end if;
    v_actor_role := 'patient_account';
  end if;

  -- Rank 4a: Mutation idempotency advisory lock + replay
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('appointment_mut_idempotency:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select * into v_idem
  from private.appointment_mutation_idempotency ami
  where ami.clinic_id = p_clinic_id and ami.idempotency_key = p_idempotency_key;

  if found then
    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.actor_type is distinct from p_actor_type
       or v_idem.operation_type is distinct from 'reschedule'
       or v_idem.appointment_id is distinct from p_appointment_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This reschedule request key conflicts with another appointment operation.');
    end if;

    if p_actor_type = 'patient_account' then
      if v_peek.online_patient_link_id is null
         or v_peek.booking_source is distinct from 'online'::public.appointment_booking_source
         or v_peek.booking_actor_type is distinct from 'patient_account'
         or v_peek.created_by is distinct from p_actor_user_id then
        return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
      end if;

      select * into v_link
      from public.patient_account_links pal
      where pal.clinic_id = p_clinic_id
        and pal.id = v_peek.online_patient_link_id
        and pal.patient_id = v_peek.patient_id
        and pal.user_id = p_actor_user_id
        and pal.link_status = 'active'::public.patient_account_link_status
      for share;
      if not found then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Your link to this patient profile is inactive or revoked.');
      end if;
    end if;

    select * into v_appt from public.appointments a
    where a.clinic_id = p_clinic_id and a.id = p_appointment_id;
    if not found then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Appointment not found.');
    end if;

    v_current_snapshot := pg_catalog.jsonb_build_object(
      'id', v_appt.id,
      'clinic_id', v_appt.clinic_id,
      'appointment_code', v_appt.appointment_code,
      'status', v_appt.status,
      'version', v_appt.version,
      'appointment_date', v_appt.appointment_date,
      'start_at', v_appt.start_at,
      'end_at', v_appt.end_at,
      'appointment_duration_minutes', v_appt.appointment_duration_minutes,
      'consultation_fee', v_appt.consultation_fee,
      'currency', v_appt.currency,
      'timezone', v_appt.timezone,
      'schedule_version', v_appt.schedule_version,
      'booking_source', v_appt.booking_source,
      'reschedule_count', v_appt.reschedule_count,
      'patient_reschedule_count', v_appt.patient_reschedule_count,
      'last_rescheduled_at', v_appt.last_rescheduled_at,
      'last_reschedule_reason_code', v_appt.last_reschedule_reason_code,
      'cancelled_at', v_appt.cancelled_at,
      'cancellation_reason_code', v_appt.cancellation_reason_code
    );

    return private.rpc_success_response(
      'Existing reschedule result returned for idempotent retry.',
      v_current_snapshot || pg_catalog.jsonb_build_object(
        'appointment_event_id', v_idem.appointment_event_id,
        'event_type', 'rescheduled',
        'reason_code', v_idem.response_snapshot ->> 'reason_code',
        'actor_type', v_idem.actor_type,
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_appt.version is distinct from v_idem.resulting_version),
        'replayed_mutation', v_idem.response_snapshot,
        'current_appointment', v_current_snapshot
      )
    );
  end if;

  if v_peek.clinic_doctor_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested appointment was not found.');
  end if;

  if p_actor_type = 'patient_account' then
    if v_peek.booking_source is distinct from 'online'::public.appointment_booking_source
       or v_peek.booking_actor_type is distinct from 'patient_account'
       or v_peek.created_by is distinct from p_actor_user_id
       or v_peek.online_patient_link_id is null then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
    end if;

    if not private.is_online_booking_enabled_for_clinic(p_clinic_id) then
      return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service rescheduling is currently unavailable for this clinic.');
    end if;
  end if;

  -- Rank 4b: online_cap advisory lock preserving global lock order
  if v_peek.booking_source = 'online'::public.appointment_booking_source
     and v_peek.created_by is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('online_cap:' || p_clinic_id::text),
      pg_catalog.hashtext(v_peek.created_by::text)
    );
  end if;

  -- Rank 5: clinic_doctors FOR SHARE
  select * into v_cd from public.clinic_doctors cd
  where cd.clinic_id = p_clinic_id and cd.id = v_peek.clinic_doctor_id for share;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Associated clinic doctor was not found.');
  end if;

  select * into v_doc_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.id = v_cd.clinic_member_id;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_doc_member.status is distinct from 'active'::public.clinic_member_status
     or v_doc_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(409, 'DOCTOR_UNAVAILABLE', 'This doctor is currently inactive or restricted and cannot accept rescheduled appointments.');
  end if;

  if p_actor_type = 'patient_account' and v_cd.online_booking_enabled is distinct from true then
    return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service booking is disabled for this doctor.');
  end if;

  if v_cd.schedule_version is distinct from p_expected_schedule_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Doctor schedule changed since slots were loaded. Refresh available times before confirming.');
  end if;

  if v_cd.consultation_fee is distinct from p_expected_fee
     or v_cd.appointment_duration is distinct from p_expected_duration_minutes then
    return private.rpc_error_response_with_data(
      409,
      'FEE_CHANGED',
      case
        when v_cd.consultation_fee is distinct from p_expected_fee
             and v_cd.appointment_duration is distinct from p_expected_duration_minutes then
          pg_catalog.format(
            'Consultation fee (%s %s) and duration (%s min) changed since reschedule started. Please review and confirm the updated terms.',
            v_cur, pg_catalog.btrim(pg_catalog.to_char(v_cd.consultation_fee, 'FM999999990.00')), v_cd.appointment_duration
          )
        when v_cd.consultation_fee is distinct from p_expected_fee then
          pg_catalog.format(
            'Consultation fee changed to %s %s while preparing this reschedule. Please review and confirm the updated fee.',
            v_cur, pg_catalog.btrim(pg_catalog.to_char(v_cd.consultation_fee, 'FM999999990.00'))
          )
        else
          pg_catalog.format(
            'Consultation duration changed to %s minutes while preparing this reschedule. Please review and confirm the updated slot duration.',
            v_cd.appointment_duration
          )
      end,
      pg_catalog.jsonb_build_object(
        'current_fee', v_cd.consultation_fee,
        'currency', v_cur,
        'appointment_duration_minutes', v_cd.appointment_duration,
        'schedule_version', v_cd.schedule_version,
        'fee_changed', (v_cd.consultation_fee is distinct from p_expected_fee),
        'duration_changed', (v_cd.appointment_duration is distinct from p_expected_duration_minutes)
      )
    );
  end if;

  -- Rank 6: patients & patient_account_links FOR SHARE (archived patient cannot reschedule)
  select * into v_patient from public.patients p
  where p.clinic_id = p_clinic_id and p.id = v_peek.patient_id for share;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Patient record was not found.');
  end if;
  if v_patient.status is distinct from 'active'::public.patient_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Archived patients cannot be rescheduled. Restore the patient profile first or cancel the appointment.');
  end if;

  if p_actor_type = 'patient_account' then
    select * into v_link
    from public.patient_account_links pal
    where pal.clinic_id = p_clinic_id
      and pal.id = v_peek.online_patient_link_id
      and pal.patient_id = v_peek.patient_id
      and pal.user_id = p_actor_user_id
    for share;

    if not found then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
    end if;
    if v_link.link_status is distinct from 'active'::public.patient_account_link_status then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Your link to this patient profile is inactive or revoked.');
    end if;
  end if;

  -- Rank 7a: doctor_booking advisory lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('doctor_booking'),
    pg_catalog.hashtext(v_cd.doctor_profile_id::text)
  );

  -- Rank 7b: appointments FOR UPDATE
  select * into v_appt
  from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
  for update;

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Requested appointment was not found.');
  end if;

  if p_actor_type = 'patient_account' and (
       v_appt.booking_source is distinct from 'online'::public.appointment_booking_source
       or v_appt.booking_actor_type is distinct from 'patient_account'
       or v_appt.created_by is distinct from p_actor_user_id
       or v_appt.online_patient_link_id is null
     ) then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Online appointment was not found for your verified account.');
  end if;

  if v_appt.status is distinct from 'scheduled'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Only scheduled appointments can be rescheduled.');
  end if;

  if v_appt.version is distinct from p_expected_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Appointment details changed since loaded. Refresh and review the latest appointment state.');
  end if;

  v_now := pg_catalog.clock_timestamp();

  -- Universal strict pre-start rule for both staff and patient
  if v_appt.start_at <= v_now then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Appointments cannot be rescheduled at or after their scheduled start time.');
  end if;

  if p_new_start_at is not distinct from v_appt.start_at then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Choose a different consultation slot than the current appointment time.');
  end if;

  if v_appt.reschedule_count >= 100 then
    return private.rpc_error_response(409, 'RESCHEDULE_LIMIT_REACHED', 'Maximum reschedule limit reached for this appointment.');
  end if;

  if p_actor_type = 'patient_account' then
    if coalesce(v_cs.allow_patient_self_rescheduling, true) is distinct from true then
      return private.rpc_error_response(403, 'POLICY_RESTRICTED', 'Online self-service rescheduling is currently disabled by clinic policy. Please contact the clinic desk.');
    end if;

    v_cutoff_minutes := greatest(0, coalesce(v_cs.patient_reschedule_cutoff_minutes, 120));
    v_cutoff_resched := v_appt.start_at - pg_catalog.make_interval(mins => v_cutoff_minutes);
    if v_now > v_cutoff_resched then
      return private.rpc_error_response_with_data(
        409,
        'POLICY_WINDOW_EXPIRED',
        pg_catalog.format('Online rescheduling requires at least %s minutes notice before start time. Please contact the clinic desk.', v_cutoff_minutes),
        pg_catalog.jsonb_build_object('cutoff_minutes', v_cutoff_minutes, 'deadline_at', v_cutoff_resched)
      );
    end if;

    v_max_patient_resched := greatest(0, coalesce(v_cs.max_patient_reschedules_per_appointment, 2));
    if v_appt.patient_reschedule_count >= v_max_patient_resched then
      return private.rpc_error_response_with_data(
        409,
        'RESCHEDULE_LIMIT_REACHED',
        case
          when v_max_patient_resched = 0 then 'Online self-service rescheduling is capped at 0 changes for this clinic. Please contact the clinic desk.'
          else pg_catalog.format('You have reached the clinic limit of %s online reschedules for this appointment. Please contact the clinic desk for further changes.', v_max_patient_resched)
        end,
        pg_catalog.jsonb_build_object(
          'max_patient_reschedules_per_appointment', v_max_patient_resched,
          'patient_reschedule_count', v_appt.patient_reschedule_count
        )
      );
    end if;

    v_min_lead := greatest(0, coalesce(v_cs.online_booking_min_lead_minutes, 60));
    v_max_days := coalesce(v_cs.online_booking_max_days, 14);
  else
    v_min_lead := 0;
    v_max_days := 90;
  end if;

  v_cutoff_new_slot := v_now + pg_catalog.make_interval(mins => v_min_lead);
  v_clinic_today := (v_now at time zone v_tz)::date;
  v_new_appt_date := (p_new_start_at at time zone v_tz)::date;

  if v_new_appt_date < v_clinic_today then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Appointments cannot be rescheduled into the past.');
  end if;
  if v_new_appt_date > (v_clinic_today + v_max_days) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', pg_catalog.format('Appointments can only be rescheduled up to %s calendar days ahead.', v_max_days));
  end if;

  select cs.slot_date, cs.slot_start_at, cs.slot_end_at, cs.duration_minutes, cs.schedule_version, cs.clinic_timezone
  into v_slot
  from private.list_doctor_candidate_slots(
    p_clinic_id, v_cd.id, v_cd.appointment_duration, v_cd.schedule_version,
    v_tz, v_new_appt_date, v_new_appt_date, v_cutoff_new_slot
  ) cs
  where cs.slot_start_at = p_new_start_at
  limit 1;

  if not found then
    return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot is unavailable or outside the booking window. Refresh available slots and choose another time.');
  end if;

  -- Global practitioner overlap exclusion excluding target appointment ID
  select exists (
    select 1 from public.appointments a
    where a.doctor_profile_id = v_cd.doctor_profile_id
      and a.id <> v_appt.id
      and a.status in ('scheduled', 'checked_in', 'in_progress', 'completed')
      and pg_catalog.tstzrange(a.start_at, a.end_at, '[)')
          && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')
  ) into v_conflict;

  if v_conflict then
    return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot is no longer available for this doctor.');
  end if;

  -- Same-clinic patient overlap exclusion excluding target appointment ID
  select exists (
    select 1 from public.appointments a
    where a.clinic_id = p_clinic_id
      and a.patient_id = v_appt.patient_id
      and a.id <> v_appt.id
      and a.status in ('scheduled', 'checked_in', 'in_progress', 'completed')
      and pg_catalog.tstzrange(a.start_at, a.end_at, '[)')
          && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')
  ) into v_conflict;

  if v_conflict then
    return private.rpc_error_response(409, 'PATIENT_CONFLICT', 'This patient already has another overlapping appointment during the selected time.');
  end if;

  -- Rank 8-10: In-place atomic update + append event + idempotency + audit log
  update public.appointments a
  set
    appointment_date = v_slot.slot_date,
    start_at = v_slot.slot_start_at,
    end_at = v_slot.slot_end_at,
    appointment_duration_minutes = v_slot.duration_minutes,
    consultation_fee = v_cd.consultation_fee,
    schedule_version = v_cd.schedule_version,
    version = v_appt.version + 1,
    reschedule_count = v_appt.reschedule_count + 1,
    patient_reschedule_count = case
      when p_actor_type = 'patient_account' then v_appt.patient_reschedule_count + 1
      else v_appt.patient_reschedule_count
    end,
    last_rescheduled_at = v_now,
    last_rescheduled_by = p_actor_user_id,
    last_rescheduled_by_actor_type = p_actor_type,
    last_reschedule_reason_code = p_reason_code,
    updated_by = p_actor_user_id
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
  returning * into v_updated;

  insert into public.appointment_events (
    clinic_id, appointment_id, event_type, appointment_version,
    previous_status, new_status,
    previous_appointment_date, previous_start_at, previous_end_at,
    previous_duration_minutes, previous_consultation_fee, previous_schedule_version,
    previous_reschedule_count, previous_patient_reschedule_count,
    new_appointment_date, new_start_at, new_end_at,
    new_duration_minutes, new_consultation_fee, new_schedule_version,
    new_reschedule_count, new_patient_reschedule_count,
    currency, timezone, reason_code, actor_id, actor_type, actor_role,
    mutation_idempotency_key, created_at
  ) values (
    v_updated.clinic_id, v_updated.id, 'rescheduled'::public.appointment_event_type, v_updated.version,
    v_appt.status, v_updated.status,
    v_appt.appointment_date, v_appt.start_at, v_appt.end_at,
    v_appt.appointment_duration_minutes, v_appt.consultation_fee, v_appt.schedule_version,
    v_appt.reschedule_count, v_appt.patient_reschedule_count,
    v_updated.appointment_date, v_updated.start_at, v_updated.end_at,
    v_updated.appointment_duration_minutes, v_updated.consultation_fee, v_updated.schedule_version,
    v_updated.reschedule_count, v_updated.patient_reschedule_count,
    v_updated.currency, v_updated.timezone, p_reason_code, p_actor_user_id, p_actor_type, v_actor_role,
    p_idempotency_key, v_now
  ) returning id into v_event_id;

  v_mut_snapshot := pg_catalog.jsonb_build_object(
    'id', v_updated.id,
    'clinic_id', v_updated.clinic_id,
    'appointment_code', v_updated.appointment_code,
    'appointment_event_id', v_event_id,
    'event_type', 'rescheduled',
    'status', v_updated.status,
    'version', v_updated.version,
    'appointment_date', v_updated.appointment_date,
    'start_at', v_updated.start_at,
    'end_at', v_updated.end_at,
    'appointment_duration_minutes', v_updated.appointment_duration_minutes,
    'consultation_fee', v_updated.consultation_fee,
    'currency', v_updated.currency,
    'timezone', v_updated.timezone,
    'schedule_version', v_updated.schedule_version,
    'booking_source', v_updated.booking_source,
    'reschedule_count', v_updated.reschedule_count,
    'patient_reschedule_count', v_updated.patient_reschedule_count,
    'last_rescheduled_at', v_updated.last_rescheduled_at,
    'last_reschedule_reason_code', v_updated.last_reschedule_reason_code,
    'cancelled_at', v_updated.cancelled_at,
    'cancellation_reason_code', v_updated.cancellation_reason_code,
    'reason_code', p_reason_code,
    'actor_type', p_actor_type
  );

  insert into private.appointment_mutation_idempotency (
    clinic_id, appointment_id, actor_user_id, actor_type, operation_type,
    idempotency_key, request_hash, expected_version, resulting_version,
    appointment_event_id, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated.id, p_actor_user_id, p_actor_type, 'reschedule',
    p_idempotency_key, p_request_hash, p_expected_version, v_updated.version,
    v_event_id, v_mut_snapshot, v_now
  );

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'appointment.rescheduled', 'appointment', v_updated.id::text,
    pg_catalog.jsonb_build_object(
      'appointment_code', v_updated.appointment_code,
      'event_id', v_event_id,
      'appointment_version', v_updated.version,
      'actor_type', p_actor_type,
      'actor_role', v_actor_role,
      'reason_code', p_reason_code,
      'previous_appointment_date', v_appt.appointment_date,
      'previous_start_at', v_appt.start_at,
      'previous_end_at', v_appt.end_at,
      'previous_duration_minutes', v_appt.appointment_duration_minutes,
      'previous_consultation_fee', v_appt.consultation_fee,
      'previous_schedule_version', v_appt.schedule_version,
      'new_appointment_date', v_updated.appointment_date,
      'new_start_at', v_updated.start_at,
      'new_end_at', v_updated.end_at,
      'new_duration_minutes', v_updated.appointment_duration_minutes,
      'new_consultation_fee', v_updated.consultation_fee,
      'new_schedule_version', v_updated.schedule_version,
      'reschedule_count', v_updated.reschedule_count,
      'patient_reschedule_count', v_updated.patient_reschedule_count,
      'idempotency_key', p_idempotency_key
    )
  );

  return private.rpc_success_response(
    'Appointment rescheduled successfully.',
    v_mut_snapshot || pg_catalog.jsonb_build_object(
      'idempotent_replay', false,
      'superseded_by_later_changes', false,
      'replayed_mutation', v_mut_snapshot,
      'current_appointment', v_mut_snapshot
    )
  );
exception
  when sqlstate '23P01' or sqlstate '23505' then
    get stacked diagnostics v_con = constraint_name;
    if v_con = 'appointments_patient_no_overlap' then
      return private.rpc_error_response(409, 'PATIENT_CONFLICT', 'This patient already has another overlapping appointment during the selected time.');
    elsif v_con = 'appointments_practitioner_no_overlap' then
      return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot was booked concurrently. Please choose another time.');
    else
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Reschedule conflicted with a concurrent appointment update. Refresh and try again.');
    end if;
  when sqlstate '22023' or sqlstate '23514' or sqlstate '22003' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid reschedule payload.'));
  when sqlstate '40P01' or sqlstate '40001' then
    return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Reschedule conflicted with another transaction. Refresh and try again.');
end;
$function$;

revoke all on function private.execute_appointment_reschedule(
  uuid, text, uuid, uuid, timestamptz, integer, numeric, integer,
  public.appointment_change_reason, integer, uuid, text, uuid
) from public, anon, authenticated, service_role;

create or replace function private.reschedule_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_new_start_at timestamptz,
  p_expected_schedule_version integer,
  p_expected_consultation_fee numeric,
  p_expected_duration_minutes integer,
  p_reason_code public.appointment_change_reason,
  p_expected_version integer,
  p_idempotency_key uuid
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
  v_caller_id uuid;
  v_rl record;
  v_fee numeric(10, 2);
  v_hash text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_appointment_id is null or p_new_start_at is null
     or p_reason_code is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, appointment, new slot start time, reschedule reason, and idempotency key are required.');
  end if;

  if p_expected_schedule_version is null or p_expected_schedule_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid schedule version is required.');
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid appointment version is required.');
  end if;

  if p_expected_duration_minutes is null or p_expected_duration_minutes not in (10, 15, 20, 30) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Confirmed slot duration must be 10, 15, 20, or 30 minutes.');
  end if;

  if not pg_catalog.isfinite(p_new_start_at) then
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
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select cm.id into v_caller_id from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);
  if not found or v_caller_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can reschedule appointments.');
  end if;

  select * into v_rl from private.consume_rate_limit('appointment_reschedule', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many reschedule requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_appointment_mutation_hash(
    v_user_id, 'clinic_staff', 'reschedule', p_clinic_id, p_appointment_id,
    p_expected_version, p_reason_code, p_new_start_at,
    p_expected_schedule_version, v_fee, p_expected_duration_minutes
  );

  return private.execute_appointment_reschedule(
    v_user_id, 'clinic_staff', p_clinic_id, p_appointment_id, p_new_start_at,
    p_expected_schedule_version, v_fee, p_expected_duration_minutes, p_reason_code,
    p_expected_version, p_idempotency_key, v_hash, v_caller_id
  );
end;
$function$;

revoke all on function private.reschedule_appointment(
  uuid, uuid, timestamptz, integer, numeric, integer, public.appointment_change_reason, integer, uuid
) from public, anon, authenticated, service_role;
grant execute on function private.reschedule_appointment(
  uuid, uuid, timestamptz, integer, numeric, integer, public.appointment_change_reason, integer, uuid
) to authenticated;

create or replace function public.reschedule_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_new_start_at timestamptz,
  p_expected_schedule_version integer,
  p_expected_consultation_fee numeric,
  p_expected_duration_minutes integer,
  p_reason_code public.appointment_change_reason,
  p_expected_version integer,
  p_idempotency_key uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.reschedule_appointment(
    p_clinic_id, p_appointment_id, p_new_start_at, p_expected_schedule_version,
    p_expected_consultation_fee, p_expected_duration_minutes, p_reason_code,
    p_expected_version, p_idempotency_key
  );
$function$;

revoke all on function public.reschedule_appointment(
  uuid, uuid, timestamptz, integer, numeric, integer, public.appointment_change_reason, integer, uuid
) from public, anon;
grant execute on function public.reschedule_appointment(
  uuid, uuid, timestamptz, integer, numeric, integer, public.appointment_change_reason, integer, uuid
) to authenticated;

create or replace function private.reschedule_my_online_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_new_start_at timestamptz,
  p_expected_schedule_version integer,
  p_expected_consultation_fee numeric,
  p_expected_duration_minutes integer,
  p_reason_code public.appointment_change_reason,
  p_expected_version integer,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_rl record;
  v_auth record;
  v_fee numeric(10, 2);
  v_hash text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verify your email to manage your online appointment.');
  end if;

  if p_clinic_id is null or p_appointment_id is null or p_new_start_at is null
     or p_reason_code is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, appointment, new slot start time, reschedule reason, and idempotency key are required.');
  end if;

  if p_expected_schedule_version is null or p_expected_schedule_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid schedule version is required.');
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid appointment version is required.');
  end if;

  if p_expected_duration_minutes is null or p_expected_duration_minutes not in (10, 15, 20, 30) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Confirmed slot duration must be 10, 15, 20, or 30 minutes.');
  end if;

  if not pg_catalog.isfinite(p_new_start_at) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Appointment start timestamp must be finite.');
  end if;

  if p_reason_code not in (
    'patient_request'::public.appointment_change_reason,
    'patient_schedule_conflict'::public.appointment_change_reason,
    'other_personal_reason'::public.appointment_change_reason
  ) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Select a valid patient self-service reschedule reason.');
  end if;

  if p_expected_consultation_fee is null
     or p_expected_consultation_fee = 'NaN'::numeric
     or p_expected_consultation_fee = 'Infinity'::numeric
     or p_expected_consultation_fee = '-Infinity'::numeric
     or p_expected_consultation_fee < 0.00
     or p_expected_consultation_fee > 1000000.00
     or p_expected_consultation_fee <> pg_catalog.round(p_expected_consultation_fee, 2) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Confirmed consultation fee must be a finite non-negative amount.');
  end if;
  v_fee := pg_catalog.round(p_expected_consultation_fee, 2);

  -- Global per-user throttle before auth.sessions / clinic / appointment joins
  select * into v_rl from private.consume_rate_limit('online_appointment_reschedule_global', v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many online reschedule attempts. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_auth from private.assert_recent_online_auth(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(403, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('online_appointment_reschedule', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many reschedule attempts for this clinic. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_appointment_mutation_hash(
    v_user_id, 'patient_account', 'reschedule', p_clinic_id, p_appointment_id,
    p_expected_version, p_reason_code, p_new_start_at,
    p_expected_schedule_version, v_fee, p_expected_duration_minutes
  );

  return private.execute_appointment_reschedule(
    v_user_id, 'patient_account', p_clinic_id, p_appointment_id, p_new_start_at,
    p_expected_schedule_version, v_fee, p_expected_duration_minutes, p_reason_code,
    p_expected_version, p_idempotency_key, v_hash, null
  );
end;
$function$;

revoke all on function private.reschedule_my_online_appointment(
  uuid, uuid, timestamptz, integer, numeric, integer, public.appointment_change_reason, integer, uuid
) from public, anon, authenticated, service_role;
grant execute on function private.reschedule_my_online_appointment(
  uuid, uuid, timestamptz, integer, numeric, integer, public.appointment_change_reason, integer, uuid
) to authenticated;

create or replace function public.reschedule_my_online_appointment(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_new_start_at timestamptz,
  p_expected_schedule_version integer,
  p_expected_consultation_fee numeric,
  p_expected_duration_minutes integer,
  p_reason_code public.appointment_change_reason,
  p_expected_version integer,
  p_idempotency_key uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.reschedule_my_online_appointment(
    p_clinic_id, p_appointment_id, p_new_start_at, p_expected_schedule_version,
    p_expected_consultation_fee, p_expected_duration_minutes, p_reason_code,
    p_expected_version, p_idempotency_key
  );
$function$;

revoke all on function public.reschedule_my_online_appointment(
  uuid, uuid, timestamptz, integer, numeric, integer, public.appointment_change_reason, integer, uuid
) from public, anon;
grant execute on function public.reschedule_my_online_appointment(
  uuid, uuid, timestamptz, integer, numeric, integer, public.appointment_change_reason, integer, uuid
) to authenticated;
