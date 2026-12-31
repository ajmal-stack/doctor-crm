-- Phase 3.7.9: Default-disabled clinical production launch gate across DB schema and clinical RPCs.

insert into private.platform_feature_flags (flag_key, enabled, description)
values (
  'clinical_consultations_launch_enabled',
  false,
  'Global MVP safety switch for Phase 3.7 clinical consultations, vitals, prescriptions, history, and amendments.'
)
on conflict (flag_key) do nothing;

create table if not exists private.clinical_qa_clinics (
  clinic_id uuid primary key references public.clinics(id) on delete cascade,
  note text not null default 'Isolated QA fixture clinic for Phase 3.7 verification',
  created_at timestamptz not null default now()
);

alter table private.clinical_qa_clinics enable row level security;
revoke all on table private.clinical_qa_clinics from public, anon, authenticated;

drop policy if exists clinical_qa_clinics_deny_all on private.clinical_qa_clinics;
create policy clinical_qa_clinics_deny_all
  on private.clinical_qa_clinics
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);

create or replace function private.is_global_clinical_consultations_launch_enabled()
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(
    (
      select ff.enabled
      from private.platform_feature_flags ff
      where ff.flag_key = 'clinical_consultations_launch_enabled'
    ),
    false
  );
$function$;

revoke all on function private.is_global_clinical_consultations_launch_enabled()
  from public, anon, authenticated, service_role;

create or replace function private.is_clinical_consultations_enabled_for_clinic(p_clinic_id uuid)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_global boolean := false;
begin
  if p_clinic_id is null then
    return false;
  end if;

  -- Rank 1a: Active clinic lock FOR SHARE
  perform c.id
  from public.clinics c
  where c.id = p_clinic_id
    and c.status = 'active'::public.clinic_status
  for share;

  if not found then
    return false;
  end if;

  -- Rank 1b: Transactional FOR SHARE lock on global clinical launch flag and QA allowlist
  select ff.enabled into v_global
  from private.platform_feature_flags ff
  where ff.flag_key = 'clinical_consultations_launch_enabled'
  for share;

  if not found or v_global is distinct from true then
    v_global := false;
  end if;

  if v_global = true then
    return true;
  end if;

  perform qa.clinic_id
  from private.clinical_qa_clinics qa
  where qa.clinic_id = p_clinic_id
  for share;

  return found;
end;
$function$;

revoke all on function private.is_clinical_consultations_enabled_for_clinic(uuid)
  from public, anon, authenticated, service_role;

create or replace function private.get_clinical_consultation_launch_status()
returns table(global_launch_enabled boolean)
language sql
stable
security definer
set search_path to ''
as $function$
  select private.is_global_clinical_consultations_launch_enabled();
$function$;

revoke all on function private.get_clinical_consultation_launch_status()
  from public, anon, authenticated, service_role;
grant execute on function private.get_clinical_consultation_launch_status()
  to authenticated;

create or replace function public.get_clinical_consultation_launch_status()
returns table(global_launch_enabled boolean)
language sql
stable
set search_path to ''
as $function$
  select * from private.get_clinical_consultation_launch_status();
$function$;

revoke all on function public.get_clinical_consultation_launch_status()
  from public, anon, service_role;
grant execute on function public.get_clinical_consultation_launch_status()
  to authenticated;

create or replace function private.get_clinic_clinical_consultation_status(p_clinic_id uuid)
returns table(clinical_consultations_enabled boolean)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_gate_enabled boolean := false;
  v_is_member boolean := false;
begin
  if p_clinic_id is null then
    return query select false;
    return;
  end if;

  select * into v_auth from private.assert_active_staff_session(v_user_id);
  if not v_auth.ok then
    return query select false;
    return;
  end if;

  v_gate_enabled := private.is_clinical_consultations_enabled_for_clinic(p_clinic_id);

  select exists(
    select 1
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.user_id = v_user_id
      and cm.status = 'active'::public.clinic_member_status
  ) into v_is_member;

  return query select (v_gate_enabled and v_is_member);
end;
$function$;

revoke all on function private.get_clinic_clinical_consultation_status(uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.get_clinic_clinical_consultation_status(uuid)
  to authenticated;

create or replace function public.get_clinic_clinical_consultation_status(p_clinic_id uuid)
returns table(clinical_consultations_enabled boolean)
language sql
set search_path to ''
as $function$
  select * from private.get_clinic_clinical_consultation_status(p_clinic_id);
$function$;

revoke all on function public.get_clinic_clinical_consultation_status(uuid)
  from public, anon, service_role;
grant execute on function public.get_clinic_clinical_consultation_status(uuid)
  to authenticated;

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
  v_clinic public.clinics;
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

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  if not private.is_clinical_consultations_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'FEATURE_DISABLED', 'Clinical consultation features are not currently enabled for this clinic.');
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
  v_clinic public.clinics;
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

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  if not private.is_clinical_consultations_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'FEATURE_DISABLED', 'Clinical consultation features are not currently enabled for this clinic.');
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
  v_clinic public.clinics;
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

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  if not private.is_clinical_consultations_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'FEATURE_DISABLED', 'Clinical consultation features are not currently enabled for this clinic.');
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
  v_clinic public.clinics;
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

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  if not private.is_clinical_consultations_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'FEATURE_DISABLED', 'Clinical consultation features are not currently enabled for this clinic.');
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
  v_clinic public.clinics;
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

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable.');
  end if;

  if not private.is_clinical_consultations_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'FEATURE_DISABLED', 'Clinical consultation features are not currently enabled for this clinic.');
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

