-- Phase 3.7.9b: Complete clinical launch gate across clinical read RPCs and add
-- non-member anti-enumeration gate check across clinical mutator & reader wrappers.

create or replace function private.check_clinical_launch_gate(
  p_clinic_id uuid,
  p_user_id uuid
)
returns table(allowed boolean, status integer, code text, message text)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_clinic public.clinics;
  v_is_member boolean := false;
begin
  if p_clinic_id is null or p_user_id is null then
    return query select false, 403, 'FORBIDDEN'::text, 'Clinic is unavailable.'::text;
    return;
  end if;

  -- Rank 1a: Lock clinic FOR SHARE before Rank 1b feature-flag / allowlist locks
  select * into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return query select false, 403, 'FORBIDDEN'::text, 'Clinic is unavailable.'::text;
    return;
  end if;

  -- Rank 1b: Transactional FOR SHARE lock on flag and QA allowlist
  if private.is_clinical_consultations_enabled_for_clinic(p_clinic_id) then
    return query select true, 200, 'OK'::text, 'OK'::text;
    return;
  end if;

  -- Non-members must receive generic FORBIDDEN so private QA allowlist contents
  -- cannot be enumerated by comparing FORBIDDEN vs FEATURE_DISABLED responses.
  select exists(
    select 1
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.user_id = p_user_id
      and cm.status = 'active'::public.clinic_member_status
  ) into v_is_member;

  if not v_is_member then
    return query select false, 403, 'FORBIDDEN'::text, 'Clinic access is restricted.'::text;
    return;
  end if;

  return query select
    false,
    403,
    'FEATURE_DISABLED'::text,
    'Clinical consultation features are not currently enabled for this clinic.'::text;
end;
$function$;

revoke all on function private.check_clinical_launch_gate(uuid, uuid)
  from public, anon, authenticated, service_role;

-- Update 5 mutator wrappers to use private.check_clinical_launch_gate()
create or replace function private.start_patient_visit(
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_appointment_version integer,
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
  v_gate record;
  v_hash text;
begin
  if p_clinic_id is null or p_appointment_id is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, appointment, and idempotency key are required.');
  end if;
  if p_expected_appointment_version is null or p_expected_appointment_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid appointment version is required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('visit_start', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many consultation start requests. Wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  v_hash := private.compute_visit_mutation_hash(
    v_user_id, 'start', p_clinic_id, p_appointment_id, p_expected_appointment_version, '{}'::jsonb
  );

  return private.execute_start_patient_visit(
    v_user_id, p_clinic_id, p_appointment_id, p_expected_appointment_version, p_idempotency_key, v_hash
  );
end;
$function$;

create or replace function private.update_patient_visit_draft(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_chief_complaints text default null::text,
  p_history_of_present_illness text default null::text,
  p_reported_medical_history text default null::text,
  p_reported_allergies text default null::text,
  p_confirmed_medical_history text default null::text,
  p_confirmed_allergies text default null::text,
  p_blood_group public.patient_blood_group default null::public.patient_blood_group,
  p_clinical_examination text default null::text,
  p_clinical_assessment text default null::text,
  p_treatment_plan text default null::text,
  p_follow_up_instructions text default null::text,
  p_recommended_follow_up_date date default null::date,
  p_diagnoses jsonb default '[]'::jsonb,
  p_prescription_general_instructions text default null::text,
  p_prescription_items jsonb default '[]'::jsonb,
  p_investigations jsonb default '[]'::jsonb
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
  v_gate record;
  v_hash text;
begin
  if p_clinic_id is null or p_visit_id is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, visit, and idempotency key are required.');
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid draft version is required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('visit_draft_write', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many draft save requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  v_hash := private.compute_visit_mutation_hash(
    v_user_id, 'draft_save', p_clinic_id, p_visit_id, p_expected_version,
    pg_catalog.jsonb_build_object(
      'chief_complaints', private.clean_optional_clinical_text(p_chief_complaints),
      'hpi', private.clean_optional_clinical_text(p_history_of_present_illness),
      'rmh', private.clean_optional_clinical_text(p_reported_medical_history),
      'ra', private.clean_optional_clinical_text(p_reported_allergies),
      'cmh', private.clean_optional_clinical_text(p_confirmed_medical_history),
      'ca', private.clean_optional_clinical_text(p_confirmed_allergies),
      'bg', p_blood_group::text,
      'exam', private.clean_optional_clinical_text(p_clinical_examination),
      'assess', private.clean_optional_clinical_text(p_clinical_assessment),
      'plan', private.clean_optional_clinical_text(p_treatment_plan),
      'fu', private.clean_optional_clinical_text(p_follow_up_instructions),
      'fud', p_recommended_follow_up_date::text,
      'dx', coalesce(p_diagnoses, '[]'::jsonb),
      'rx_instr', private.clean_optional_clinical_text(p_prescription_general_instructions),
      'rx', coalesce(p_prescription_items, '[]'::jsonb),
      'inv', coalesce(p_investigations, '[]'::jsonb)
    )
  );

  return private.execute_update_patient_visit_draft(
    v_user_id, p_clinic_id, p_visit_id, p_expected_version, p_idempotency_key, v_hash,
    p_chief_complaints, p_history_of_present_illness, p_reported_medical_history, p_reported_allergies,
    p_confirmed_medical_history, p_confirmed_allergies, p_blood_group, p_clinical_examination,
    p_clinical_assessment, p_treatment_plan, p_follow_up_instructions, p_recommended_follow_up_date,
    p_diagnoses, p_prescription_general_instructions, p_prescription_items, p_investigations
  );
end;
$function$;

create or replace function private.save_visit_vitals(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_mode text default 'record'::text,
  p_bp_systolic_mmhg smallint default null::smallint,
  p_bp_diastolic_mmhg smallint default null::smallint,
  p_pulse_bpm smallint default null::smallint,
  p_respiratory_rate smallint default null::smallint,
  p_temperature_c numeric default null::numeric,
  p_spo2_pct smallint default null::smallint,
  p_weight_kg numeric default null::numeric,
  p_height_cm numeric default null::numeric,
  p_notes text default null::text,
  p_void_vital_id uuid default null::uuid,
  p_void_reason text default null::text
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
  v_gate record;
  v_mode text := lower(pg_catalog.btrim(coalesce(p_mode, 'record')));
  v_hash text;
begin
  if p_clinic_id is null or p_visit_id is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, visit, and idempotency key are required.');
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Valid draft version is required.');
  end if;
  if v_mode not in ('record', 'void') then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Invalid vitals operation mode.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('visit_vitals_write', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many vitals updates. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  v_hash := private.compute_visit_mutation_hash(
    v_user_id, 'vitals_save', p_clinic_id, p_visit_id, p_expected_version,
    pg_catalog.jsonb_build_object(
      'mode', v_mode,
      'sys', p_bp_systolic_mmhg,
      'dia', p_bp_diastolic_mmhg,
      'pulse', p_pulse_bpm,
      'rr', p_respiratory_rate,
      'temp', p_temperature_c,
      'spo2', p_spo2_pct,
      'wt', p_weight_kg,
      'ht', p_height_cm,
      'notes', private.clean_optional_clinical_text(p_notes),
      'void_id', p_void_vital_id::text,
      'void_reason', private.clean_optional_clinical_text(p_void_reason)
    )
  );

  return private.execute_save_visit_vitals(
    v_user_id, p_clinic_id, p_visit_id, p_expected_version, p_idempotency_key, v_hash, v_mode,
    p_bp_systolic_mmhg, p_bp_diastolic_mmhg, p_pulse_bpm, p_respiratory_rate,
    p_temperature_c, p_spo2_pct, p_weight_kg, p_height_cm, p_notes, p_void_vital_id, p_void_reason
  );
end;
$function$;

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
  v_gate record;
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

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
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

create or replace function private.amend_finalized_visit(
  p_clinic_id uuid,
  p_visit_id uuid,
  p_expected_visit_version integer,
  p_idempotency_key uuid,
  p_target_section text,
  p_correction_type text,
  p_reason_text text,
  p_amendment_text text,
  p_replacement_general_instructions text default null::text,
  p_replacement_items jsonb default null::jsonb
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
  v_gate record;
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

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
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

-- 1. Enforce launch gate in private.get_patient_visit
create or replace function private.get_patient_visit(
  p_clinic_id uuid,
  p_visit_id uuid default null::uuid,
  p_appointment_id uuid default null::uuid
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
  v_gate record;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_caller_cd public.clinic_doctors;
  v_visit public.patient_visits;
  v_appt public.appointments;
  v_patient public.patients;
  v_doc_profile public.doctor_profiles;
  v_prior record;
  v_vitals jsonb;
  v_diagnoses jsonb;
  v_prescriptions jsonb;
  v_investigations jsonb;
  v_amendments jsonb;
begin
  if p_clinic_id is null or (p_visit_id is null and p_appointment_id is null) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and visit or appointment identifier are required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('visit_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many clinical visit read requests. Wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  select * into v_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;

  if not found or v_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, v_user_id, 'clinical.access_denied', 'patient_visit', coalesce(p_visit_id::text, p_appointment_id::text),
      pg_catalog.jsonb_build_object('reason', 'non_clinical_role', 'actor_role', coalesce(v_member.role::text, 'none'))
    );
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinical records require an active practicing practitioner association.');
  end if;

  select * into v_caller_cd
  from public.clinic_doctors cd
  where cd.clinic_id = p_clinic_id
    and cd.clinic_member_id = v_member.id
    and cd.user_id = v_user_id
    and cd.status = 'active'::public.clinic_doctor_status;

  if not found then
    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, v_user_id, 'clinical.access_denied', 'patient_visit', coalesce(p_visit_id::text, p_appointment_id::text),
      pg_catalog.jsonb_build_object('reason', 'no_active_practitioner_profile', 'actor_role', v_member.role::text)
    );
    return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic practitioner association is required to access clinical records.');
  end if;

  if p_visit_id is not null then
    select * into v_visit from public.patient_visits pv
    where pv.clinic_id = p_clinic_id and pv.id = p_visit_id;
  else
    select * into v_visit from public.patient_visits pv
    where pv.clinic_id = p_clinic_id and pv.appointment_id = p_appointment_id;
  end if;

  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Clinical consultation visit was not found.');
  end if;

  if v_visit.status = 'draft'::public.visit_status then
    if v_visit.doctor_user_id is distinct from v_user_id
       or v_visit.clinic_doctor_id is distinct from v_caller_cd.id then
      insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
        p_clinic_id, v_user_id, 'clinical.access_denied', 'patient_visit', v_visit.id::text,
        pg_catalog.jsonb_build_object('reason', 'other_doctor_draft_blocked', 'visit_code', v_visit.visit_code)
      );
      return private.rpc_error_response(403, 'FORBIDDEN', 'Unfinished consultation drafts are private to the treating practitioner.');
    end if;
  elsif not private.has_patient_care_relationship(p_clinic_id, v_visit.patient_id, v_user_id) then
    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, v_user_id, 'clinical.access_denied', 'patient_visit', v_visit.id::text,
      pg_catalog.jsonb_build_object('reason', 'no_care_relationship', 'visit_code', v_visit.visit_code)
    );
    return private.rpc_error_response(403, 'FORBIDDEN', 'You do not have an active care relationship for this patient''s clinical records.');
  end if;

  select * into v_appt from public.appointments a where a.clinic_id = p_clinic_id and a.id = v_visit.appointment_id;
  select * into v_patient from public.patients pt where pt.clinic_id = p_clinic_id and pt.id = v_visit.patient_id;
  select * into v_doc_profile from public.doctor_profiles dp where dp.id = v_visit.doctor_profile_id;

  select
    pv2.visit_code,
    pv2.visit_date,
    pv2.confirmed_allergies,
    pv2.confirmed_medical_history,
    pv2.blood_group,
    pv2.finalizing_doctor_name_snapshot
  into v_prior
  from public.patient_visits pv2
  where pv2.clinic_id = p_clinic_id
    and pv2.patient_id = v_visit.patient_id
    and pv2.id is distinct from v_visit.id
    and pv2.status = 'finalized'::public.visit_status
  order by pv2.finalized_at desc, pv2.id desc
  limit 1;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', vv.id,
    'recorded_at', vv.recorded_at,
    'recorded_by_name', pr_rec.full_name,
    'bp_systolic_mmhg', vv.bp_systolic_mmhg,
    'bp_diastolic_mmhg', vv.bp_diastolic_mmhg,
    'pulse_bpm', vv.pulse_bpm,
    'respiratory_rate', vv.respiratory_rate,
    'temperature_c', vv.temperature_c,
    'spo2_pct', vv.spo2_pct,
    'weight_kg', vv.weight_kg,
    'height_cm', vv.height_cm,
    'bmi_kg_m2', vv.bmi_kg_m2,
    'notes', vv.notes,
    'is_voided', vv.is_voided,
    'void_reason', vv.void_reason,
    'voided_at', vv.voided_at,
    'voided_by_name', pr_void.full_name
  ) order by vv.recorded_at asc, vv.id asc), '[]'::jsonb)
  into v_vitals
  from public.visit_vitals vv
  left join public.profiles pr_rec on pr_rec.id = vv.recorded_by
  left join public.profiles pr_void on pr_void.id = vv.voided_by
  where vv.clinic_id = p_clinic_id and vv.visit_id = v_visit.id;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', vd.id,
    'sort_order', vd.sort_order,
    'diagnosis_type', vd.diagnosis_type,
    'certainty', vd.certainty,
    'diagnosis_text', vd.diagnosis_text,
    'clinical_notes', vd.clinical_notes
  ) order by vd.sort_order asc), '[]'::jsonb)
  into v_diagnoses
  from public.visit_diagnoses vd
  where vd.clinic_id = p_clinic_id and vd.visit_id = v_visit.id;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', vp.id,
    'prescription_code', vp.prescription_code,
    'status', vp.status,
    'supersedes_prescription_id', vp.supersedes_prescription_id,
    'prescriber_name_snapshot', coalesce(vp.prescriber_name_snapshot, v_doc_profile.professional_name),
    'prescriber_qualifications_snapshot', coalesce(vp.prescriber_qualifications_snapshot, v_doc_profile.qualifications),
    'prescriber_specialization_snapshot', coalesce(vp.prescriber_specialization_snapshot, v_doc_profile.specialization),
    'prescriber_reg_number_snapshot', coalesce(vp.prescriber_reg_number_snapshot, v_doc_profile.registration_number),
    'prescriber_reg_council_snapshot', coalesce(vp.prescriber_reg_council_snapshot, v_doc_profile.registration_council),
    'prescriber_reg_verified', vp.prescriber_reg_verified,
    'clinic_name_snapshot', coalesce(vp.clinic_name_snapshot, v_clinic.name),
    'clinic_address_snapshot', vp.clinic_address_snapshot,
    'clinic_phone_snapshot', vp.clinic_phone_snapshot,
    'general_instructions', vp.general_instructions,
    'issued_at', vp.issued_at,
    'superseded_at', vp.superseded_at,
    'superseded_reason', vp.superseded_reason,
    'items', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', pi.id,
        'sort_order', pi.sort_order,
        'medicine_name', pi.medicine_name,
        'strength', pi.strength,
        'dosage', pi.dosage,
        'route', pi.route,
        'frequency', pi.frequency,
        'duration_text', pi.duration_text,
        'duration_days', pi.duration_days,
        'quantity_text', pi.quantity_text,
        'special_instructions', pi.special_instructions
      ) order by pi.sort_order asc), '[]'::jsonb)
      from public.prescription_items pi
      where pi.clinic_id = vp.clinic_id and pi.prescription_id = vp.id
    )
  ) order by vp.created_at asc), '[]'::jsonb)
  into v_prescriptions
  from public.visit_prescriptions vp
  where vp.clinic_id = p_clinic_id and vp.visit_id = v_visit.id;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', vi.id,
    'sort_order', vi.sort_order,
    'category', vi.category,
    'test_name', vi.test_name,
    'clinical_indication', vi.clinical_indication,
    'urgency', vi.urgency,
    'special_instructions', vi.special_instructions
  ) order by vi.sort_order asc), '[]'::jsonb)
  into v_investigations
  from public.visit_investigations vi
  where vi.clinic_id = p_clinic_id and vi.visit_id = v_visit.id;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', va.id,
    'amendment_number', va.amendment_number,
    'target_section', va.target_section,
    'correction_type', va.correction_type,
    'reason_text', va.reason_text,
    'amendment_text', va.amendment_text,
    'new_prescription_id', va.new_prescription_id,
    'new_prescription_code', rx_new.prescription_code,
    'amended_by_name_snapshot', va.amended_by_name_snapshot,
    'amended_at', va.amended_at
  ) order by va.amendment_number asc), '[]'::jsonb)
  into v_amendments
  from public.visit_amendments va
  left join public.visit_prescriptions rx_new
    on rx_new.clinic_id = va.clinic_id and rx_new.id = va.new_prescription_id
  where va.clinic_id = p_clinic_id and va.visit_id = v_visit.id;

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, v_user_id, 'visit.viewed', 'patient_visit', v_visit.id::text,
    pg_catalog.jsonb_build_object(
      'visit_code', v_visit.visit_code,
      'visit_status', v_visit.status,
      'patient_id', v_visit.patient_id,
      'is_treating_doctor', (v_visit.doctor_user_id = v_user_id),
      'actor_role', v_member.role::text
    )
  );

  return private.rpc_success_response(
    'Clinical visit retrieved.',
    pg_catalog.jsonb_build_object(
      'visit', pg_catalog.jsonb_build_object(
        'id', v_visit.id,
        'clinic_id', v_visit.clinic_id,
        'clinic_name', v_clinic.name,
        'appointment_id', v_visit.appointment_id,
        'visit_code', v_visit.visit_code,
        'status', v_visit.status,
        'version', v_visit.version,
        'visit_date', v_visit.visit_date,
        'timezone', v_visit.timezone,
        'started_at', v_visit.started_at,
        'finalized_at', v_visit.finalized_at,
        'finalizing_doctor_name_snapshot', v_visit.finalizing_doctor_name_snapshot,
        'finalizing_doctor_qualifications_snapshot', v_visit.finalizing_doctor_qualifications_snapshot,
        'finalizing_doctor_specialization_snapshot', v_visit.finalizing_doctor_specialization_snapshot,
        'finalizing_doctor_reg_number_snapshot', v_visit.finalizing_doctor_reg_number_snapshot,
        'finalizing_doctor_reg_council_snapshot', v_visit.finalizing_doctor_reg_council_snapshot,
        'finalizing_doctor_reg_verified', v_visit.finalizing_doctor_reg_verified,
        'amendment_count', v_visit.amendment_count,
        'last_amended_at', v_visit.last_amended_at,
        'updated_at', v_visit.updated_at,
        'is_treating_practitioner', (v_visit.doctor_user_id = v_user_id and v_visit.clinic_doctor_id = v_caller_cd.id),
        'chief_complaints', v_visit.chief_complaints,
        'history_of_present_illness', v_visit.history_of_present_illness,
        'reported_medical_history', v_visit.reported_medical_history,
        'reported_allergies', v_visit.reported_allergies,
        'confirmed_medical_history', v_visit.confirmed_medical_history,
        'confirmed_allergies', v_visit.confirmed_allergies,
        'blood_group', v_visit.blood_group,
        'clinical_examination', v_visit.clinical_examination,
        'clinical_assessment', v_visit.clinical_assessment,
        'treatment_plan', v_visit.treatment_plan,
        'follow_up_instructions', v_visit.follow_up_instructions,
        'recommended_follow_up_date', v_visit.recommended_follow_up_date
      ),
      'appointment', pg_catalog.jsonb_build_object(
        'id', v_appt.id,
        'appointment_code', v_appt.appointment_code,
        'status', v_appt.status,
        'version', v_appt.version,
        'appointment_date', v_appt.appointment_date,
        'start_at', v_appt.start_at,
        'end_at', v_appt.end_at,
        'appointment_duration_minutes', v_appt.appointment_duration_minutes,
        'booking_source', v_appt.booking_source
      ),
      'patient', pg_catalog.jsonb_build_object(
        'id', v_patient.id,
        'patient_code', v_patient.patient_code,
        'full_name', v_patient.full_name,
        'gender', v_patient.gender,
        'date_of_birth', v_patient.date_of_birth,
        'approximate_birth_year', v_patient.approximate_birth_year,
        'status', v_patient.status
      ),
      'doctor', pg_catalog.jsonb_build_object(
        'clinic_doctor_id', v_visit.clinic_doctor_id,
        'doctor_profile_id', v_visit.doctor_profile_id,
        'professional_name', v_doc_profile.professional_name,
        'specialization', v_doc_profile.specialization,
        'qualifications', v_doc_profile.qualifications,
        'registration_number', v_doc_profile.registration_number,
        'registration_council', v_doc_profile.registration_council,
        'registration_verified', false
      ),
      'prior_clinical_reference', case
        when v_prior.visit_code is not null then pg_catalog.jsonb_build_object(
          'visit_code', v_prior.visit_code,
          'visit_date', v_prior.visit_date,
          'confirmed_allergies', v_prior.confirmed_allergies,
          'confirmed_medical_history', v_prior.confirmed_medical_history,
          'blood_group', v_prior.blood_group,
          'doctor_name', v_prior.finalizing_doctor_name_snapshot
        )
        else null
      end,
      'vitals', v_vitals,
      'diagnoses', v_diagnoses,
      'prescriptions', v_prescriptions,
      'investigations', v_investigations,
      'amendments', v_amendments
    )
  );
end;
$function$;

-- 2. Enforce launch gate in private.get_visit_prescription
create or replace function private.get_visit_prescription(
  p_clinic_id uuid,
  p_prescription_id uuid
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
  v_gate record;
  v_clinic public.clinics;
  v_rx public.visit_prescriptions;
  v_visit public.patient_visits;
  v_patient public.patients;
  v_supersedes_code text := null;
  v_replaced_by record;
  v_items jsonb;
begin
  if p_clinic_id is null or p_prescription_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and prescription identifiers are required.');
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(v_auth.status, v_auth.code, v_auth.message);
  end if;

  select * into v_rl from private.consume_rate_limit('visit_prescription_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many prescription view requests. Wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    return private.rpc_error_response(v_gate.status, v_gate.code, v_gate.message);
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  if not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinical prescription access requires an active practitioner association.');
  end if;

  select * into v_rx from public.visit_prescriptions vp where vp.clinic_id = p_clinic_id and vp.id = p_prescription_id;
  if not found then
    return private.rpc_error_response(404, 'NOT_FOUND', 'Prescription was not found.');
  end if;

  select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.id = v_rx.visit_id;

  if v_rx.status = 'draft'::public.prescription_status or v_visit.status = 'draft'::public.visit_status then
    return private.rpc_error_response(409, 'INVALID_STATE', 'Prescriptions can only be opened for printing after consultation finalization and issuance.');
  end if;

  if not private.has_patient_care_relationship(p_clinic_id, v_rx.patient_id, v_user_id) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'An active patient care relationship is required to view this prescription.');
  end if;

  select * into v_patient from public.patients pt where pt.clinic_id = p_clinic_id and pt.id = v_rx.patient_id;

  if v_rx.supersedes_prescription_id is not null then
    select vp2.prescription_code into v_supersedes_code
    from public.visit_prescriptions vp2
    where vp2.clinic_id = p_clinic_id and vp2.id = v_rx.supersedes_prescription_id;
  end if;

  select vp3.id, vp3.prescription_code into v_replaced_by
  from public.visit_prescriptions vp3
  where vp3.clinic_id = p_clinic_id and vp3.supersedes_prescription_id = v_rx.id;

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'id', pi.id,
    'sort_order', pi.sort_order,
    'medicine_name', pi.medicine_name,
    'strength', pi.strength,
    'dosage', pi.dosage,
    'route', pi.route,
    'frequency', pi.frequency,
    'duration_text', pi.duration_text,
    'duration_days', pi.duration_days,
    'quantity_text', pi.quantity_text,
    'special_instructions', pi.special_instructions
  ) order by pi.sort_order asc), '[]'::jsonb)
  into v_items
  from public.prescription_items pi
  where pi.clinic_id = p_clinic_id and pi.prescription_id = v_rx.id;

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, v_user_id, 'visit.prescription_viewed', 'visit_prescription', v_rx.id::text,
    pg_catalog.jsonb_build_object(
      'prescription_code', v_rx.prescription_code,
      'visit_id', v_rx.visit_id,
      'visit_code', v_visit.visit_code,
      'patient_id', v_rx.patient_id,
      'status', v_rx.status
    )
  );

  return private.rpc_success_response(
    'Prescription loaded.',
    pg_catalog.jsonb_build_object(
      'id', v_rx.id,
      'clinic_id', v_rx.clinic_id,
      'visit_id', v_rx.visit_id,
      'visit_code', v_visit.visit_code,
      'visit_date', v_visit.visit_date,
      'timezone', v_visit.timezone,
      'prescription_code', v_rx.prescription_code,
      'status', v_rx.status,
      'issued_at', v_rx.issued_at,
      'superseded_at', v_rx.superseded_at,
      'superseded_reason', v_rx.superseded_reason,
      'supersedes_prescription_id', v_rx.supersedes_prescription_id,
      'supersedes_prescription_code', v_supersedes_code,
      'replaced_by_prescription_id', v_replaced_by.id,
      'replaced_by_prescription_code', v_replaced_by.prescription_code,
      'clinic_name_snapshot', v_rx.clinic_name_snapshot,
      'clinic_address_snapshot', v_rx.clinic_address_snapshot,
      'clinic_phone_snapshot', v_rx.clinic_phone_snapshot,
      'prescriber_name_snapshot', v_rx.prescriber_name_snapshot,
      'prescriber_qualifications_snapshot', v_rx.prescriber_qualifications_snapshot,
      'prescriber_specialization_snapshot', v_rx.prescriber_specialization_snapshot,
      'prescriber_reg_number_snapshot', v_rx.prescriber_reg_number_snapshot,
      'prescriber_reg_council_snapshot', v_rx.prescriber_reg_council_snapshot,
      'prescriber_reg_verified', v_rx.prescriber_reg_verified,
      'digital_signature_applied', false,
      'general_instructions', v_rx.general_instructions,
      'confirmed_allergies', v_visit.confirmed_allergies,
      'follow_up_instructions', v_visit.follow_up_instructions,
      'recommended_follow_up_date', v_visit.recommended_follow_up_date,
      'patient', pg_catalog.jsonb_build_object(
        'id', v_patient.id,
        'patient_code', v_patient.patient_code,
        'full_name', v_patient.full_name,
        'gender', v_patient.gender,
        'date_of_birth', v_patient.date_of_birth,
        'approximate_birth_year', v_patient.approximate_birth_year
      ),
      'items', v_items
    )
  );
end;
$function$;

-- 3. Enforce launch gate in private.get_patient_visit_history
create or replace function private.get_patient_visit_history(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_limit integer default 15,
  p_cursor_started_at timestamp with time zone default null::timestamp with time zone,
  p_cursor_id uuid default null::uuid
)
returns table(
  visit_id uuid,
  clinic_id uuid,
  appointment_id uuid,
  appointment_code text,
  visit_code text,
  visit_status public.visit_status,
  visit_date date,
  timezone text,
  started_at timestamp with time zone,
  finalized_at timestamp with time zone,
  clinic_doctor_id uuid,
  doctor_name text,
  doctor_specialization text,
  is_own_visit boolean,
  chief_complaints text,
  confirmed_allergies text,
  blood_group public.patient_blood_group,
  primary_diagnosis text,
  diagnoses_summary text[],
  active_prescription_id uuid,
  active_prescription_code text,
  prescription_items_count integer,
  investigations_count integer,
  recommended_follow_up_date date,
  amendment_count integer,
  has_more boolean
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_rl record;
  v_gate record;
  v_limit integer := least(greatest(coalesce(p_limit, 15), 1), 25);
begin
  if p_clinic_id is null or p_patient_id is null then
    raise exception 'Clinic and patient identifiers are required' using errcode = '22023';
  end if;
  if (p_cursor_started_at is null) is distinct from (p_cursor_id is null) then
    raise exception 'Provide both keyset cursor fields together' using errcode = '22023';
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    if v_auth.status = 401 then
      raise sqlstate 'PGRST' using
        message = pg_catalog.json_build_object('code', v_auth.code, 'message', v_auth.message)::text,
        detail = pg_catalog.json_build_object('status', 401)::text;
    end if;
    raise exception '%', v_auth.message using errcode = '42501';
  end if;

  select * into v_rl from private.consume_rate_limit('visit_history_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many patient history requests. Wait before trying again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', v_gate.code,
        'message', v_gate.message
      )::text,
      detail = pg_catalog.json_build_object('status', v_gate.status)::text;
  end if;

  if not private.has_patient_care_relationship(p_clinic_id, p_patient_id, v_user_id) then
    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, v_user_id, 'clinical.access_denied', 'patient_visit_history', p_patient_id::text,
      pg_catalog.jsonb_build_object('reason', 'no_care_relationship')
    );
    raise exception 'Clinical visit history requires an active practitioner care relationship in this clinic' using errcode = '42501';
  end if;

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, v_user_id, 'visit.history_viewed', 'patient', p_patient_id::text,
    pg_catalog.jsonb_build_object('limit', v_limit)
  );

  return query
  with page_plus as (
    select
      pv.id as visit_id,
      pv.clinic_id,
      pv.appointment_id,
      a.appointment_code,
      pv.visit_code,
      pv.status as visit_status,
      pv.visit_date,
      pv.timezone,
      pv.started_at,
      pv.finalized_at,
      pv.clinic_doctor_id,
      coalesce(pv.finalizing_doctor_name_snapshot, dp.professional_name) as doctor_name,
      coalesce(pv.finalizing_doctor_specialization_snapshot, dp.specialization) as doctor_specialization,
      (pv.doctor_user_id = v_user_id) as is_own_visit,
      pv.chief_complaints,
      pv.confirmed_allergies,
      pv.blood_group,
      (
        select vd.diagnosis_text
        from public.visit_diagnoses vd
        where vd.clinic_id = pv.clinic_id and vd.visit_id = pv.id
          and vd.diagnosis_type = 'primary'::public.diagnosis_type
        limit 1
      ) as primary_diagnosis,
      coalesce((
        select array_agg(vd.diagnosis_text || ' (' || vd.certainty::text || ')' order by vd.sort_order asc)
        from public.visit_diagnoses vd
        where vd.clinic_id = pv.clinic_id and vd.visit_id = pv.id
      ), array[]::text[]) as diagnoses_summary,
      rx_active.id as active_prescription_id,
      rx_active.prescription_code as active_prescription_code,
      coalesce((
        select count(*)::integer
        from public.prescription_items pi
        where pi.clinic_id = pv.clinic_id and pi.prescription_id = rx_active.id
      ), 0) as prescription_items_count,
      coalesce((
        select count(*)::integer
        from public.visit_investigations vi
        where vi.clinic_id = pv.clinic_id and vi.visit_id = pv.id
      ), 0) as investigations_count,
      pv.recommended_follow_up_date,
      pv.amendment_count
    from public.patient_visits pv
    join public.appointments a on a.clinic_id = pv.clinic_id and a.id = pv.appointment_id
    join public.doctor_profiles dp on dp.id = pv.doctor_profile_id
    left join lateral (
      select vp.id, vp.prescription_code
      from public.visit_prescriptions vp
      where vp.clinic_id = pv.clinic_id and vp.visit_id = pv.id
        and vp.status in ('issued'::public.prescription_status, 'draft'::public.prescription_status)
      order by (vp.status = 'issued'::public.prescription_status) desc, vp.created_at desc
      limit 1
    ) rx_active on true
    where pv.clinic_id = p_clinic_id
      and pv.patient_id = p_patient_id
      and (pv.status = 'finalized'::public.visit_status or pv.doctor_user_id = v_user_id)
      and (p_cursor_started_at is null or (pv.started_at, pv.id) < (p_cursor_started_at, p_cursor_id))
    order by pv.started_at desc, pv.id desc
    limit v_limit + 1
  ),
  meta as (select (count(*) > v_limit) as has_more from page_plus)
  select
    pp.visit_id, pp.clinic_id, pp.appointment_id, pp.appointment_code, pp.visit_code,
    pp.visit_status, pp.visit_date, pp.timezone, pp.started_at, pp.finalized_at,
    pp.clinic_doctor_id, pp.doctor_name, pp.doctor_specialization, pp.is_own_visit,
    pp.chief_complaints, pp.confirmed_allergies, pp.blood_group, pp.primary_diagnosis,
    pp.diagnoses_summary, pp.active_prescription_id, pp.active_prescription_code,
    pp.prescription_items_count, pp.investigations_count, pp.recommended_follow_up_date,
    pp.amendment_count, m.has_more
  from page_plus pp cross join meta m
  order by pp.started_at desc, pp.visit_id desc
  limit v_limit;
end;
$function$;

revoke all on function private.get_patient_visit_history(uuid, uuid, integer, timestamp with time zone, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.get_patient_visit_history(uuid, uuid, integer, timestamp with time zone, uuid)
  to authenticated;

-- 4. Enforce launch gate in private.get_appointment_visit_stub
create or replace function private.get_appointment_visit_stub(
  p_clinic_id uuid,
  p_appointment_id uuid
)
returns table(
  has_visit boolean,
  visit_id uuid,
  visit_code text,
  visit_status public.visit_status,
  visit_started_at timestamp with time zone,
  visit_finalized_at timestamp with time zone,
  can_start_consultation boolean,
  can_open_clinical_workspace boolean,
  clinic_today date
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_gate record;
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_member public.clinic_members;
  v_caller_cd_id uuid := null;
  v_appt public.appointments;
  v_visit public.patient_visits;
  v_patient_status public.patient_status;
  v_today date;
begin
  if p_clinic_id is null or p_appointment_id is null then
    raise exception 'Clinic and appointment identifiers are required' using errcode = '22023';
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    if v_auth.status = 401 then
      raise sqlstate 'PGRST' using
        message = pg_catalog.json_build_object('code', v_auth.code, 'message', v_auth.message)::text,
        detail = pg_catalog.json_build_object('status', 401)::text;
    end if;
    raise exception '%', v_auth.message using errcode = '42501';
  end if;

  select * into v_gate from private.check_clinical_launch_gate(p_clinic_id, v_user_id);
  if not v_gate.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', v_gate.code,
        'message', v_gate.message
      )::text,
      detail = pg_catalog.json_build_object('status', v_gate.status)::text;
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable' using errcode = '42501';
  end if;

  select * into v_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.status = 'active'::public.clinic_member_status;
  if not found or v_member.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role, 'doctor'::public.clinic_role) then
    raise exception 'Unauthorized' using errcode = '42501';
  end if;

  if v_member.role in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    select cd.id into v_caller_cd_id
    from public.clinic_doctors cd
    where cd.clinic_id = p_clinic_id and cd.clinic_member_id = v_member.id and cd.user_id = v_user_id and cd.status = 'active'::public.clinic_doctor_status;
  end if;

  if v_member.role = 'doctor'::public.clinic_role and v_caller_cd_id is null then
    raise exception 'Active clinic practitioner association required' using errcode = '42501';
  end if;

  select * into v_appt from public.appointments a
  where a.clinic_id = p_clinic_id and a.id = p_appointment_id
    and (v_member.role <> 'doctor'::public.clinic_role or a.doctor_user_id = v_user_id);
  if not found then
    return;
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id;
  v_today := (pg_catalog.clock_timestamp() at time zone coalesce(v_cs.timezone, 'Asia/Kolkata'))::date;

  select pt.status into v_patient_status from public.patients pt where pt.clinic_id = p_clinic_id and pt.id = v_appt.patient_id;
  select * into v_visit from public.patient_visits pv where pv.clinic_id = p_clinic_id and pv.appointment_id = p_appointment_id;

  return query select
    (v_visit.id is not null) as has_visit,
    case when v_caller_cd_id is not null and (v_visit.doctor_user_id = v_user_id or (v_visit.status = 'finalized'::public.visit_status and private.has_patient_care_relationship(p_clinic_id, v_appt.patient_id, v_user_id))) then v_visit.id else null::uuid end as visit_id,
    v_visit.visit_code,
    v_visit.status as visit_status,
    v_visit.started_at as visit_started_at,
    v_visit.finalized_at as visit_finalized_at,
    (
      v_visit.id is null
      and v_caller_cd_id is not null
      and v_appt.clinic_doctor_id = v_caller_cd_id
      and v_appt.doctor_user_id = v_user_id
      and v_appt.status = 'scheduled'::public.appointment_status
      and v_appt.appointment_date = v_today
      and v_patient_status = 'active'::public.patient_status
    ) as can_start_consultation,
    (
      v_visit.id is not null
      and v_caller_cd_id is not null
      and (
        (v_visit.status = 'draft'::public.visit_status and v_visit.doctor_user_id = v_user_id and v_visit.clinic_doctor_id = v_caller_cd_id)
        or (v_visit.status = 'finalized'::public.visit_status and private.has_patient_care_relationship(p_clinic_id, v_appt.patient_id, v_user_id))
      )
    ) as can_open_clinical_workspace,
    v_today as clinic_today;
end;
$function$;

revoke all on function private.get_appointment_visit_stub(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.get_appointment_visit_stub(uuid, uuid)
  to authenticated;

