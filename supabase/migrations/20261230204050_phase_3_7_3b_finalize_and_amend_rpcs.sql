-- =============================================================================
-- Phase 3.7 Part 3b — Finalize Consultation & Immutable Amendment RPCs
-- Enforces atomic visit finalization + appointment completion + Rx issuance,
-- original-treating-doctor-only amendments, and Rx supersession within the
-- exact same (clinic_id, visit_id, patient_id).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. finalize_patient_visit
-- ---------------------------------------------------------------------------
create or replace function private.execute_finalize_patient_visit(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_visit_version integer,
  p_expected_appointment_version integer,
  p_confirm_finalize boolean,
  p_idempotency_key uuid,
  p_request_hash text
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_peek record;
  v_caller public.clinic_members;
  v_cd public.clinic_doctors;
  v_dp public.doctor_profiles;
  v_appt public.appointments;
  v_updated_appt public.appointments;
  v_visit public.patient_visits;
  v_updated_visit public.patient_visits;
  v_idem private.visit_mutation_idempotency;
  v_draft_rx public.visit_prescriptions;
  v_rx_items_count integer := 0;
  v_dx_count integer := 0;
  v_vitals_count integer := 0;
  v_inv_count integer := 0;
  v_rx_code text := null;
  v_issued_rx_id uuid := null;
  v_clinic_addr text;
  v_reg_snapshot text;
  v_event_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_snapshot jsonb;
  v_err text;
begin
  if p_confirm_finalize is distinct from true then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Explicit confirmation is required before finalizing a clinical consultation.');
  end if;

  -- Rank 1: clinics FOR SHARE
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  -- Rank 2: clinic_settings FOR SHARE
  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;

  select pv.patient_id, pv.clinic_doctor_id, pv.appointment_id, cd.clinic_member_id as doc_member_id
  into v_peek
  from public.patient_visits pv
  join public.clinic_doctors cd on cd.clinic_id = pv.clinic_id and cd.id = pv.clinic_doctor_id
  where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;

  -- Rank 3: clinic_members ascending FOR SHARE
  select * into v_caller from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = p_actor_user_id;
  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Active treating practitioner access is required.');
  end if;

  perform cm.id from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.id in (v_caller.id, coalesce(v_peek.doc_member_id, v_caller.id))
  order by cm.id asc for share;

  select * into v_caller from public.clinic_members cm where cm.id = v_caller.id;
  if v_caller.status is distinct from 'active'::public.clinic_member_status
     or v_caller.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active practicing doctors or practicing owners can finalize consultations.');
  end if;

  -- Rank 4: Advisory idempotency lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('visit_mut_idempotency:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select * into v_idem from private.visit_mutation_idempotency vmi
  where vmi.clinic_id = p_clinic_id and vmi.idempotency_key = p_idempotency_key;

  if found then
    if not private.is_active_clinic_practitioner(p_clinic_id, p_actor_user_id) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Active practitioner association is required.');
    end if;
    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.operation_type is distinct from 'finalize'
       or v_idem.visit_id is distinct from p_visit_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This finalization request key conflicts with another operation.');
    end if;

    select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;
    select * into v_appt from public.appointments a where a.clinic_id = p_clinic_id and a.id = v_visit.appointment_id;
    if not found or v_visit.id is null or v_visit.doctor_user_id is distinct from p_actor_user_id then
      return private.rpc_error_response(403, 'FORBIDDEN', 'You are not authorized for this consultation.');
    end if;

    return private.rpc_success_response(
      'Consultation already finalized; returning current state.',
      pg_catalog.jsonb_build_object(
        'visit_id', v_visit.id,
        'visit_code', v_visit.visit_code,
        'visit_status', v_visit.status,
        'visit_version', v_visit.version,
        'appointment_id', v_appt.id,
        'appointment_code', v_appt.appointment_code,
        'appointment_status', v_appt.status,
        'appointment_version', v_appt.version,
        'prescription_id', v_idem.response_snapshot ->> 'prescription_id',
        'prescription_code', v_idem.response_snapshot ->> 'prescription_code',
        'finalized_at', v_visit.finalized_at,
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_visit.version > v_idem.resulting_version)
      )
    );
  end if;

  if v_peek.clinic_doctor_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Consultation visit was not found.');
  end if;

  -- Rank 5: clinic_doctors & doctor_profiles FOR SHARE
  select * into v_cd from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = v_peek.clinic_doctor_id for share;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_cd.user_id is distinct from p_actor_user_id
     or v_cd.clinic_member_id is distinct from v_caller.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the assigned active treating practitioner can finalize this consultation.');
  end if;

  select * into v_dp from public.doctor_profiles dp where dp.id = v_cd.doctor_profile_id for share;
  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Professional doctor profile is missing.');
  end if;

  -- Rank 6: patients FOR SHARE (Section 3: allow completing an already-started consultation if patient archived)
  perform pt.id from public.patients pt where pt.clinic_id = p_clinic_id and pt.id = v_peek.patient_id for share;

  -- Rank 7: appointments FOR UPDATE
  select * into v_appt from public.appointments a where a.clinic_id = p_clinic_id and a.id = v_peek.appointment_id for update;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Underlying appointment was not found.');
  end if;
  if v_appt.status is distinct from 'in_progress'::public.appointment_status then
    return private.rpc_error_response(409, 'INVALID_STATE', pg_catalog.format('Only in-progress consultations can be completed (current status: %s).', v_appt.status));
  end if;
  if v_appt.version is distinct from p_expected_appointment_version then
    return private.rpc_error_response_with_data(
      409, 'STALE_WRITE', 'Appointment version changed before completion. Reload before finalizing.',
      pg_catalog.jsonb_build_object('current_appointment_version', v_appt.version)
    );
  end if;

  -- Rank 8: patient_visits FOR UPDATE
  select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = p_visit_id for update;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Consultation visit was not found.');
  end if;
  if v_visit.doctor_user_id is distinct from p_actor_user_id or v_visit.clinic_doctor_id is distinct from v_cd.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the assigned practitioner can finalize this consultation.');
  end if;
  if v_visit.status is distinct from 'draft'::public.visit_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'This consultation has already been finalized.');
  end if;
  if v_visit.version is distinct from p_expected_visit_version then
    return private.rpc_error_response_with_data(
      409, 'STALE_WRITE', 'Draft visit changed before completion. Reload latest saved draft and review before finalizing.',
      pg_catalog.jsonb_build_object('current_visit_version', v_visit.version)
    );
  end if;

  -- Rank 9: Inspect draft prescription & validate minimum clinical content
  select * into v_draft_rx
  from public.visit_prescriptions vp
  where vp.clinic_id = p_clinic_id and vp.visit_id = p_visit_id and vp.status = 'draft'::public.prescription_status
  for update;

  if v_draft_rx.id is not null then
    select count(*)::integer into v_rx_items_count
    from public.prescription_items pi
    where pi.clinic_id = p_clinic_id and pi.prescription_id = v_draft_rx.id;

    if v_rx_items_count = 0 then
      if v_draft_rx.general_instructions is not null then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Add at least one medicine item before issuing a prescription, or clear prescription general instructions.');
      end if;
      delete from public.visit_prescriptions vp where vp.clinic_id = p_clinic_id and vp.id = v_draft_rx.id;
      v_draft_rx.id := null;
    end if;
  end if;

  select count(*)::integer into v_dx_count from public.visit_diagnoses vd where vd.clinic_id = p_clinic_id and vd.visit_id = p_visit_id;
  select count(*)::integer into v_vitals_count from public.visit_vitals vv where vv.clinic_id = p_clinic_id and vv.visit_id = p_visit_id and vv.is_voided = false;
  select count(*)::integer into v_inv_count from public.visit_investigations vi where vi.clinic_id = p_clinic_id and vi.visit_id = p_visit_id;

  if v_visit.chief_complaints is null
     and v_visit.clinical_examination is null
     and v_visit.clinical_assessment is null
     and v_visit.treatment_plan is null
     and v_dx_count = 0
     and v_rx_items_count = 0
     and v_inv_count = 0
     and v_vitals_count = 0 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Record at least one clinical observation, complaint, finding, diagnosis, prescription, or plan before finalizing.');
  end if;

  v_now := pg_catalog.clock_timestamp();
  v_clinic_addr := pg_catalog.btrim(concat_ws(', ', nullif(pg_catalog.btrim(v_clinic.address), ''), nullif(pg_catalog.btrim(v_clinic.city), ''), nullif(pg_catalog.btrim(v_clinic.state), ''), nullif(pg_catalog.btrim(v_clinic.pincode), '')));
  v_reg_snapshot := case
    when v_dp.registration_number is not null and v_dp.registration_council is not null
      then v_dp.registration_number || ' (' || v_dp.registration_council || ' — Self-reported, unverified)'
    when v_dp.registration_number is not null
      then v_dp.registration_number || ' (Self-reported, unverified)'
    else null
  end;

  -- Rank 10: Allocate RX-* ONLY if medicines exist
  if v_draft_rx.id is not null and v_rx_items_count > 0 then
    v_rx_code := private.allocate_prescription_code(p_clinic_id);
    update public.visit_prescriptions vp
    set
      prescription_code = v_rx_code,
      status = 'issued'::public.prescription_status,
      prescriber_name_snapshot = v_dp.professional_name,
      prescriber_qualifications_snapshot = v_dp.qualifications,
      prescriber_specialization_snapshot = v_dp.specialization,
      prescriber_reg_number_snapshot = v_dp.registration_number,
      prescriber_reg_council_snapshot = v_dp.registration_council,
      prescriber_reg_verified = false,
      clinic_name_snapshot = v_clinic.name,
      clinic_address_snapshot = nullif(v_clinic_addr, ''),
      clinic_phone_snapshot = v_clinic.phone,
      issued_at = v_now,
      issued_by = p_actor_user_id
    where vp.clinic_id = p_clinic_id and vp.id = v_draft_rx.id
    returning vp.id into v_issued_rx_id;
  end if;

  -- Rank 11: Finalize patient_visits + complete appointment + paired event
  update public.patient_visits pv
  set
    status = 'finalized'::public.visit_status,
    version = v_visit.version + 1,
    finalized_at = v_now,
    finalized_by = p_actor_user_id,
    finalizing_doctor_name_snapshot = v_dp.professional_name,
    finalizing_doctor_qualifications_snapshot = v_dp.qualifications,
    finalizing_doctor_specialization_snapshot = v_dp.specialization,
    finalizing_doctor_reg_number_snapshot = v_dp.registration_number,
    finalizing_doctor_reg_council_snapshot = v_dp.registration_council,
    finalizing_doctor_reg_verified = false,
    updated_by = p_actor_user_id
  where pv.clinic_id = p_clinic_id and pv.id = p_visit_id
  returning * into v_updated_visit;

  update public.appointments a
  set
    status = 'completed'::public.appointment_status,
    version = v_appt.version + 1,
    updated_by = p_actor_user_id
  where a.clinic_id = p_clinic_id and a.id = v_appt.id
  returning * into v_updated_appt;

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
    v_updated_appt.clinic_id, v_updated_appt.id, 'consultation_completed'::public.appointment_event_type, v_updated_appt.version,
    v_appt.status, v_updated_appt.status,
    v_appt.appointment_date, v_appt.start_at, v_appt.end_at,
    v_appt.appointment_duration_minutes, v_appt.consultation_fee, v_appt.schedule_version,
    v_appt.reschedule_count, v_appt.patient_reschedule_count,
    v_updated_appt.appointment_date, v_updated_appt.start_at, v_updated_appt.end_at,
    v_updated_appt.appointment_duration_minutes, v_updated_appt.consultation_fee, v_updated_appt.schedule_version,
    v_updated_appt.reschedule_count, v_updated_appt.patient_reschedule_count,
    v_updated_appt.currency, v_updated_appt.timezone, null, p_actor_user_id, 'clinic_staff', v_caller.role::text,
    p_idempotency_key, v_now
  ) returning id into v_event_id;

  insert into private.appointment_mutation_idempotency (
    clinic_id, appointment_id, actor_user_id, actor_type, operation_type,
    idempotency_key, request_hash, expected_version, resulting_version,
    appointment_event_id, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated_appt.id, p_actor_user_id, 'clinic_staff', 'complete_consultation',
    p_idempotency_key, p_request_hash, p_expected_appointment_version, v_updated_appt.version,
    v_event_id, pg_catalog.jsonb_build_object(
      'appointment_id', v_updated_appt.id,
      'appointment_code', v_updated_appt.appointment_code,
      'status', v_updated_appt.status,
      'version', v_updated_appt.version,
      'visit_id', v_updated_visit.id,
      'visit_code', v_updated_visit.visit_code
    ),
    v_now
  );

  -- Strict minimal non-clinical idempotency snapshot
  v_snapshot := pg_catalog.jsonb_build_object(
    'visit_id', v_updated_visit.id,
    'visit_code', v_updated_visit.visit_code,
    'visit_status', v_updated_visit.status,
    'visit_version', v_updated_visit.version,
    'appointment_id', v_updated_appt.id,
    'appointment_code', v_updated_appt.appointment_code,
    'appointment_status', v_updated_appt.status,
    'appointment_version', v_updated_appt.version,
    'prescription_id', v_issued_rx_id,
    'prescription_code', v_rx_code,
    'finalized_at', v_updated_visit.finalized_at
  );

  insert into private.visit_mutation_idempotency (
    clinic_id, visit_id, idempotency_key, operation_type, actor_user_id,
    expected_version, resulting_version, request_hash, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated_visit.id, p_idempotency_key, 'finalize', p_actor_user_id,
    p_expected_visit_version, v_updated_visit.version, p_request_hash, v_snapshot, v_now
  );

  -- Non-clinical audit log records
  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'visit.finalized', 'patient_visit', v_updated_visit.id::text,
    pg_catalog.jsonb_build_object(
      'visit_code', v_updated_visit.visit_code,
      'visit_version', v_updated_visit.version,
      'appointment_id', v_updated_appt.id,
      'appointment_code', v_updated_appt.appointment_code,
      'appointment_version', v_updated_appt.version,
      'patient_id', v_updated_visit.patient_id,
      'prescription_issued', (v_issued_rx_id is not null),
      'prescription_code', v_rx_code,
      'diagnoses_count', v_dx_count,
      'investigations_count', v_inv_count,
      'actor_role', v_caller.role::text
    )
  );

  if v_issued_rx_id is not null then
    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, p_actor_user_id, 'visit.prescription_issued', 'visit_prescription', v_issued_rx_id::text,
      pg_catalog.jsonb_build_object(
        'prescription_code', v_rx_code,
        'visit_id', v_updated_visit.id,
        'visit_code', v_updated_visit.visit_code,
        'patient_id', v_updated_visit.patient_id,
        'items_count', v_rx_items_count,
        'reg_verified', false
      )
    );
  end if;

  return private.rpc_success_response(
    'Consultation finalized cleanly.',
    v_snapshot || pg_catalog.jsonb_build_object('idempotent_replay', false, 'superseded_by_later_changes', false)
  );
exception
  when sqlstate '22023' or sqlstate '23514' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid consultation finalization request.'));
  when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
    return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Finalization conflicted with a concurrent update. Reload and verify latest state.');
end;
$function$;

revoke all on function private.execute_finalize_patient_visit(uuid, uuid, uuid, integer, integer, boolean, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function private.finalize_patient_visit(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_visit_version integer,
  p_expected_appointment_version integer,
  p_confirm_finalize boolean,
  p_idempotency_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_rl record;
  v_hash text;
begin
  if p_clinic_id is null or p_visit_id is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, visit, and idempotency key are required.');
  end if;
  if p_expected_visit_version is null or p_expected_visit_version < 1 or p_expected_appointment_version is null or p_expected_appointment_version < 2 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid visit and appointment versions are required.');
  end if;
  if p_confirm_finalize is distinct from true then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Explicit confirmation is required to finalize the consultation.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('visit_finalize', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many finalization requests. Wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_visit_mutation_hash(
    v_user_id, 'finalize', p_clinic_id, p_visit_id, p_expected_visit_version,
    pg_catalog.jsonb_build_object(
      'expected_appointment_version', p_expected_appointment_version,
      'confirm_finalize', p_confirm_finalize
    )
  );

  return private.execute_finalize_patient_visit(
    v_user_id, p_clinic_id, p_visit_id, p_expected_visit_version,
    p_expected_appointment_version, p_confirm_finalize, p_idempotency_key, v_hash
  );
end;
$function$;

revoke all on function private.finalize_patient_visit(uuid, uuid, integer, integer, boolean, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.finalize_patient_visit(uuid, uuid, integer, integer, boolean, uuid) to authenticated;

create or replace function public.finalize_patient_visit(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_visit_version integer,
  p_expected_appointment_version integer,
  p_confirm_finalize boolean,
  p_idempotency_key uuid
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.finalize_patient_visit(
    p_clinic_id, p_visit_id, p_expected_visit_version,
    p_expected_appointment_version, p_confirm_finalize, p_idempotency_key
  );
$function$;

revoke all on function public.finalize_patient_visit(uuid, uuid, integer, integer, boolean, uuid) from public, anon;
grant execute on function public.finalize_patient_visit(uuid, uuid, integer, integer, boolean, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. amend_finalized_visit (Original Active Treating Practitioner Only)
-- ---------------------------------------------------------------------------
create or replace function private.execute_amend_finalized_visit(
  p_actor_user_id uuid,
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_visit_version integer,
  p_idempotency_key uuid,
  p_request_hash text,
  p_target_section text,
  p_correction_type text,
  p_reason_text text,
  p_amendment_text text,
  p_replacement_general_instructions text,
  p_replacement_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_peek record;
  v_caller public.clinic_members;
  v_cd public.clinic_doctors;
  v_dp public.doctor_profiles;
  v_visit public.patient_visits;
  v_updated_visit public.patient_visits;
  v_idem private.visit_mutation_idempotency;
  v_old_rx public.visit_prescriptions;
  v_new_rx_id uuid := null;
  v_new_rx_code text := null;
  v_amendment public.visit_amendments;
  v_items_count integer := 0;
  v_elem jsonb;
  v_idx integer := 0;
  v_clinic_addr text;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_snapshot jsonb;
  v_err text;
begin
  if p_correction_type = 'prescription_revision' then
    if p_target_section is distinct from 'prescription' then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Prescription revisions must target the prescription section.');
    end if;
    if p_replacement_items is null or jsonb_typeof(p_replacement_items) is distinct from 'array' or jsonb_array_length(p_replacement_items) < 1 or jsonb_array_length(p_replacement_items) > 50 then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Provide between 1 and 50 medicine items when issuing a replacement prescription.');
    end if;
    v_items_count := jsonb_array_length(p_replacement_items);
  elsif p_replacement_items is not null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Replacement prescription items are only valid for prescription revisions.');
  end if;

  -- Rank 1: clinics FOR SHARE
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  -- Rank 2: clinic_settings FOR SHARE
  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;

  select pv.patient_id, pv.clinic_doctor_id, pv.appointment_id, cd.clinic_member_id as doc_member_id
  into v_peek
  from public.patient_visits pv
  join public.clinic_doctors cd on cd.clinic_id = pv.clinic_id and cd.id = pv.clinic_doctor_id
  where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;

  -- Rank 3: clinic_members ascending FOR SHARE
  select * into v_caller from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = p_actor_user_id;
  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Active treating practitioner access is required to amend clinical records.');
  end if;

  perform cm.id from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.id in (v_caller.id, coalesce(v_peek.doc_member_id, v_caller.id))
  order by cm.id asc for share;

  select * into v_caller from public.clinic_members cm where cm.id = v_caller.id;
  if v_caller.status is distinct from 'active'::public.clinic_member_status
     or v_caller.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active treating practitioners can amend finalized visits.');
  end if;

  -- Rank 4: Advisory idempotency lock
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('visit_mut_idempotency:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select * into v_idem from private.visit_mutation_idempotency vmi
  where vmi.clinic_id = p_clinic_id and vmi.idempotency_key = p_idempotency_key;

  if found then
    if not private.is_active_clinic_practitioner(p_clinic_id, p_actor_user_id) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Active practitioner association is required.');
    end if;
    if v_idem.actor_user_id is distinct from p_actor_user_id
       or v_idem.operation_type is distinct from 'amend'
       or v_idem.visit_id is distinct from p_visit_id
       or v_idem.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This amendment request key conflicts with another operation.');
    end if;

    select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;
    if not found or v_visit.doctor_user_id is distinct from p_actor_user_id then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only the original active treating practitioner can access this amendment replay.');
    end if;

    return private.rpc_success_response(
      'Amendment already recorded; returning current visit metadata.',
      v_idem.response_snapshot || pg_catalog.jsonb_build_object(
        'current_visit_version', v_visit.version,
        'idempotent_replay', true,
        'superseded_by_later_changes', (v_visit.version > v_idem.resulting_version)
      )
    );
  end if;

  if v_peek.clinic_doctor_id is null then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Consultation visit was not found.');
  end if;

  -- Rank 5: clinic_doctors & doctor_profiles FOR SHARE
  select * into v_cd from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = v_peek.clinic_doctor_id for share;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_cd.user_id is distinct from p_actor_user_id
     or v_cd.clinic_member_id is distinct from v_caller.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the original active treating practitioner can amend this finalized visit.');
  end if;

  select * into v_dp from public.doctor_profiles dp where dp.id = v_cd.doctor_profile_id for share;
  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Professional doctor profile is required.');
  end if;

  -- Rank 6: patients FOR SHARE
  perform pt.id from public.patients pt where pt.clinic_id = p_clinic_id and pt.id = v_peek.patient_id for share;

  -- Rank 7: appointments FOR SHARE
  perform a.id from public.appointments a where a.clinic_id = p_clinic_id and a.id = v_peek.appointment_id for share;

  -- Rank 8: patient_visits FOR UPDATE
  select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = p_visit_id for update;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Consultation visit was not found.');
  end if;
  if v_visit.doctor_user_id is distinct from p_actor_user_id or v_visit.clinic_doctor_id is distinct from v_cd.id then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only the original active treating practitioner can amend finalized records.');
  end if;
  if v_visit.status is distinct from 'finalized'::public.visit_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Only finalized visits require amendments. Edit active drafts directly.');
  end if;
  if v_visit.version is distinct from p_expected_visit_version then
    return private.rpc_error_response_with_data(
      409, 'STALE_WRITE', 'Finalized record changed since loaded. Reload before submitting an amendment.',
      pg_catalog.jsonb_build_object('current_version', v_visit.version)
    );
  end if;

  v_now := pg_catalog.clock_timestamp();

  -- Rank 9: Optional replacement prescription supersession within exact same (clinic_id, visit_id, patient_id)
  if p_correction_type = 'prescription_revision' then
    select * into v_old_rx
    from public.visit_prescriptions vp
    where vp.clinic_id = p_clinic_id
      and vp.visit_id = p_visit_id
      and vp.status = 'issued'::public.prescription_status
    for update;

    v_new_rx_code := private.allocate_prescription_code(p_clinic_id);
    v_clinic_addr := pg_catalog.btrim(concat_ws(', ', nullif(pg_catalog.btrim(v_clinic.address), ''), nullif(pg_catalog.btrim(v_clinic.city), ''), nullif(pg_catalog.btrim(v_clinic.state), ''), nullif(pg_catalog.btrim(v_clinic.pincode), '')));

    -- Temporarily insert as 'draft' so immutable prescription_items trigger allows inserting items, then issue atomically before COMMIT!
    insert into public.visit_prescriptions (
      clinic_id, visit_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id,
      status, supersedes_prescription_id,
      general_instructions, created_by
    ) values (
      p_clinic_id, p_visit_id, v_visit.patient_id, v_cd.id, v_cd.doctor_profile_id, p_actor_user_id,
      'draft'::public.prescription_status, v_old_rx.id,
      private.clean_optional_clinical_text(p_replacement_general_instructions), p_actor_user_id
    ) returning id into v_new_rx_id;

    v_idx := 0;
    for v_elem in select * from pg_catalog.jsonb_array_elements(p_replacement_items) loop
      v_idx := v_idx + 1;
      insert into public.prescription_items (
        clinic_id, prescription_id, sort_order, medicine_name, strength, dosage, route,
        frequency, duration_text, duration_days, quantity_text, special_instructions
      ) values (
        p_clinic_id,
        v_new_rx_id,
        v_idx,
        pg_catalog.btrim(coalesce(v_elem ->> 'medicine_name', '')),
        private.clean_optional_clinical_text(v_elem ->> 'strength'),
        pg_catalog.btrim(coalesce(v_elem ->> 'dosage', '')),
        lower(pg_catalog.btrim(coalesce(v_elem ->> 'route', ''))),
        pg_catalog.btrim(coalesce(v_elem ->> 'frequency', '')),
        pg_catalog.btrim(coalesce(v_elem ->> 'duration_text', '')),
        case when coalesce(v_elem ->> 'duration_days', '') ~ '^\d+$' then (v_elem ->> 'duration_days')::integer else null end,
        private.clean_optional_clinical_text(v_elem ->> 'quantity_text'),
        private.clean_optional_clinical_text(v_elem ->> 'special_instructions')
      );
    end loop;

    if v_old_rx.id is not null then
      update public.visit_prescriptions vp
      set
        status = 'superseded'::public.prescription_status,
        superseded_at = v_now,
        superseded_by = p_actor_user_id,
        superseded_reason = pg_catalog.btrim(p_reason_text)
      where vp.clinic_id = p_clinic_id and vp.id = v_old_rx.id;
    end if;

    update public.visit_prescriptions vp
    set
      prescription_code = v_new_rx_code,
      status = 'issued'::public.prescription_status,
      prescriber_name_snapshot = v_dp.professional_name,
      prescriber_qualifications_snapshot = v_dp.qualifications,
      prescriber_specialization_snapshot = v_dp.specialization,
      prescriber_reg_number_snapshot = v_dp.registration_number,
      prescriber_reg_council_snapshot = v_dp.registration_council,
      prescriber_reg_verified = false,
      clinic_name_snapshot = v_clinic.name,
      clinic_address_snapshot = nullif(v_clinic_addr, ''),
      clinic_phone_snapshot = v_clinic.phone,
      issued_at = v_now,
      issued_by = p_actor_user_id
    where vp.clinic_id = p_clinic_id and vp.id = v_new_rx_id;
  end if;

  -- Increment amendment counter & optimistic visit version while preserving original finalized content
  update public.patient_visits pv
  set
    version = v_visit.version + 1,
    amendment_count = v_visit.amendment_count + 1,
    last_amended_at = v_now,
    last_amended_by = p_actor_user_id,
    updated_by = p_actor_user_id
  where pv.clinic_id = p_clinic_id and pv.id = p_visit_id
  returning * into v_updated_visit;

  insert into public.visit_amendments (
    clinic_id, visit_id, amendment_number, target_section, correction_type,
    reason_text, amendment_text, new_prescription_id,
    amended_by, amended_by_clinic_doctor_id, amended_by_doctor_profile_id, amended_by_doctor_user_id,
    amended_by_name_snapshot, amended_at
  ) values (
    p_clinic_id, p_visit_id, v_updated_visit.amendment_count, p_target_section, p_correction_type,
    pg_catalog.btrim(p_reason_text), pg_catalog.btrim(p_amendment_text), v_new_rx_id,
    p_actor_user_id, v_cd.id, v_cd.doctor_profile_id, p_actor_user_id,
    v_dp.professional_name, v_now
  ) returning * into v_amendment;

  v_snapshot := pg_catalog.jsonb_build_object(
    'visit_id', v_updated_visit.id,
    'visit_code', v_updated_visit.visit_code,
    'visit_status', v_updated_visit.status,
    'visit_version', v_updated_visit.version,
    'amendment_id', v_amendment.id,
    'amendment_number', v_amendment.amendment_number,
    'target_section', v_amendment.target_section,
    'correction_type', v_amendment.correction_type,
    'new_prescription_id', v_new_rx_id,
    'new_prescription_code', v_new_rx_code,
    'amended_at', v_amendment.amended_at
  );

  insert into private.visit_mutation_idempotency (
    clinic_id, visit_id, idempotency_key, operation_type, actor_user_id,
    expected_version, resulting_version, request_hash, response_snapshot, created_at
  ) values (
    p_clinic_id, v_updated_visit.id, p_idempotency_key, 'amend', p_actor_user_id,
    p_expected_visit_version, v_updated_visit.version, p_request_hash, v_snapshot, v_now
  );

  -- Minimal non-clinical audit metadata only
  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'visit.amended', 'patient_visit', v_updated_visit.id::text,
    pg_catalog.jsonb_build_object(
      'visit_code', v_updated_visit.visit_code,
      'visit_version', v_updated_visit.version,
      'amendment_id', v_amendment.id,
      'amendment_number', v_amendment.amendment_number,
      'target_section', v_amendment.target_section,
      'correction_type', v_amendment.correction_type,
      'new_prescription_id', v_new_rx_id,
      'new_prescription_code', v_new_rx_code,
      'patient_id', v_updated_visit.patient_id,
      'actor_role', v_caller.role::text
    )
  );

  if v_new_rx_id is not null then
    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, p_actor_user_id, 'visit.prescription_superseded_and_issued', 'visit_prescription', v_new_rx_id::text,
      pg_catalog.jsonb_build_object(
        'prescription_code', v_new_rx_code,
        'supersedes_prescription_id', v_old_rx.id,
        'visit_id', v_updated_visit.id,
        'visit_code', v_updated_visit.visit_code,
        'patient_id', v_updated_visit.patient_id,
        'items_count', v_items_count,
        'reg_verified', false
      )
    );
  end if;

  return private.rpc_success_response(
    'Clinical amendment recorded successfully.',
    v_snapshot || pg_catalog.jsonb_build_object('idempotent_replay', false, 'superseded_by_later_changes', false)
  );
exception
  when sqlstate '22023' or sqlstate '22P02' or sqlstate '23514' or sqlstate '23502' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid clinical amendment request.'));
  when sqlstate '40P01' or sqlstate '40001' or sqlstate '23505' then
    return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Amendment conflicted with a concurrent update. Reload and verify latest state.');
end;
$function$;

revoke all on function private.execute_amend_finalized_visit(
  uuid, uuid, uuid, integer, uuid, text, text, text, text, text, text, jsonb
) from public, anon, authenticated, service_role;

create or replace function private.amend_finalized_visit(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_visit_version integer,
  p_idempotency_key uuid,
  p_target_section text,
  p_correction_type text,
  p_reason_text text,
  p_amendment_text text,
  p_replacement_general_instructions text default null,
  p_replacement_items jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_rl record;
  v_section text := lower(pg_catalog.btrim(coalesce(p_target_section, '')));
  v_ctype text := lower(pg_catalog.btrim(coalesce(p_correction_type, '')));
  v_hash text;
begin
  if p_clinic_id is null or p_visit_id is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, visit, and idempotency key are required.');
  end if;
  if p_expected_visit_version is null or p_expected_visit_version < 2 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid finalized visit version is required.');
  end if;
  if pg_catalog.char_length(pg_catalog.btrim(coalesce(p_reason_text, ''))) < 3
     or pg_catalog.char_length(pg_catalog.btrim(coalesce(p_amendment_text, ''))) < 2 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Provide both an amendment reason and addendum note.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('visit_amend', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many amendment requests. Wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_hash := private.compute_visit_mutation_hash(
    v_user_id, 'amend', p_clinic_id, p_visit_id, p_expected_visit_version,
    pg_catalog.jsonb_build_object(
      'target_section', v_section,
      'correction_type', v_ctype,
      'reason_text', pg_catalog.btrim(p_reason_text),
      'amendment_text', pg_catalog.btrim(p_amendment_text),
      'rx_instr', private.clean_optional_clinical_text(p_replacement_general_instructions),
      'rx_items', p_replacement_items
    )
  );

  return private.execute_amend_finalized_visit(
    v_user_id, p_clinic_id, p_visit_id, p_expected_visit_version, p_idempotency_key, v_hash,
    v_section, v_ctype, p_reason_text, p_amendment_text,
    p_replacement_general_instructions, p_replacement_items
  );
end;
$function$;

revoke all on function private.amend_finalized_visit(
  uuid, uuid, integer, uuid, text, text, text, text, text, jsonb
) from public, anon, authenticated, service_role;
grant execute on function private.amend_finalized_visit(
  uuid, uuid, integer, uuid, text, text, text, text, text, jsonb
) to authenticated;

create or replace function public.amend_finalized_visit(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_visit_version integer,
  p_idempotency_key uuid,
  p_target_section text,
  p_correction_type text,
  p_reason_text text,
  p_amendment_text text,
  p_replacement_general_instructions text default null,
  p_replacement_items jsonb default null
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.amend_finalized_visit(
    p_clinic_id, p_visit_id, p_expected_visit_version, p_idempotency_key,
    p_target_section, p_correction_type, p_reason_text, p_amendment_text,
    p_replacement_general_instructions, p_replacement_items
  );
$function$;

revoke all on function public.amend_finalized_visit(
  uuid, uuid, integer, uuid, text, text, text, text, text, jsonb
) from public, anon;
grant execute on function public.amend_finalized_visit(
  uuid, uuid, integer, uuid, text, text, text, text, text, jsonb
) to authenticated;
