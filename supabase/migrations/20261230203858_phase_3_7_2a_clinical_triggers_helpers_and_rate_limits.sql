-- =============================================================================
-- Phase 3.7 Part 2a — Triggers, Immutability Guards, Security Helpers,
-- Code Allocators, Payload Hashing, and Rate-Limit Buckets
-- =============================================================================

-- 1. Lock down direct table modifications on append-only amendments from service_role too
revoke insert, update, delete, truncate on table public.visit_amendments from service_role;

-- 2. Extend guard_appointment_invariants() and verify_appointment_event_paired()
create or replace function private.guard_appointment_invariants()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_only_actor_nullified boolean := false;
begin
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Direct appointment mutations are prohibited'
      using errcode = '42501';
  end if;

  if not pg_catalog.isfinite(new.start_at) or not pg_catalog.isfinite(new.end_at) then
    raise exception 'Appointment timestamps must be finite'
      using errcode = '22023';
  end if;

  if new.appointment_date is distinct from (new.start_at at time zone new.timezone)::date then
    raise exception 'Appointment date must match clinic-local start date'
      using errcode = '22023';
  end if;

  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id
       or old.clinic_id is distinct from new.clinic_id
       or old.appointment_code is distinct from new.appointment_code
       or old.patient_id is distinct from new.patient_id
       or old.clinic_doctor_id is distinct from new.clinic_doctor_id
       or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.doctor_user_id is distinct from new.doctor_user_id
       or old.currency is distinct from new.currency
       or old.timezone is distinct from new.timezone
       or old.booking_source is distinct from new.booking_source
       or old.booking_actor_type is distinct from new.booking_actor_type
       or old.online_patient_link_id is distinct from new.online_patient_link_id
       or old.idempotency_key is distinct from new.idempotency_key
       or old.request_hash is distinct from new.request_hash
       or old.request_hash_version is distinct from new.request_hash_version
       or old.created_by is distinct from new.created_by
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable appointment identity fields cannot be modified'
        using errcode = '42501';
    end if;

    v_only_actor_nullified :=
      current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
      and old.status is not distinct from new.status
      and old.version is not distinct from new.version
      and old.appointment_date is not distinct from new.appointment_date
      and old.start_at is not distinct from new.start_at
      and old.end_at is not distinct from new.end_at
      and old.appointment_duration_minutes is not distinct from new.appointment_duration_minutes
      and old.consultation_fee is not distinct from new.consultation_fee
      and old.schedule_version is not distinct from new.schedule_version
      and old.reschedule_count is not distinct from new.reschedule_count
      and old.patient_reschedule_count is not distinct from new.patient_reschedule_count
      and old.last_rescheduled_at is not distinct from new.last_rescheduled_at
      and old.last_rescheduled_by_actor_type is not distinct from new.last_rescheduled_by_actor_type
      and old.last_reschedule_reason_code is not distinct from new.last_reschedule_reason_code
      and old.cancelled_at is not distinct from new.cancelled_at
      and old.cancelled_by_actor_type is not distinct from new.cancelled_by_actor_type
      and old.cancellation_reason_code is not distinct from new.cancellation_reason_code
      and (new.updated_by is null or old.updated_by is not distinct from new.updated_by)
      and (new.last_rescheduled_by is null or old.last_rescheduled_by is not distinct from new.last_rescheduled_by)
      and (new.cancelled_by is null or old.cancelled_by is not distinct from new.cancelled_by)
      and (
        (old.updated_by is not null and new.updated_by is null)
        or (old.last_rescheduled_by is not null and new.last_rescheduled_by is null)
        or (old.cancelled_by is not null and new.cancelled_by is null)
      );

    if v_only_actor_nullified then
      return new;
    end if;

    if old.status not in ('scheduled'::public.appointment_status, 'in_progress'::public.appointment_status) then
      raise exception 'Terminal appointments cannot transition further'
        using errcode = '42501';
    end if;

    if new.version <> old.version + 1 then
      raise exception 'Appointment version must increment sequentially on lifecycle update'
        using errcode = '42501';
    end if;

    if old.status = 'scheduled'::public.appointment_status and new.status = 'cancelled'::public.appointment_status then
      if old.appointment_date is distinct from new.appointment_date
         or old.start_at is distinct from new.start_at
         or old.end_at is distinct from new.end_at
         or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
         or old.consultation_fee is distinct from new.consultation_fee
         or old.schedule_version is distinct from new.schedule_version
         or old.reschedule_count is distinct from new.reschedule_count
         or old.patient_reschedule_count is distinct from new.patient_reschedule_count
         or old.last_rescheduled_at is distinct from new.last_rescheduled_at
         or old.last_rescheduled_by is distinct from new.last_rescheduled_by
         or old.last_rescheduled_by_actor_type is distinct from new.last_rescheduled_by_actor_type
         or old.last_reschedule_reason_code is distinct from new.last_reschedule_reason_code
         or new.cancelled_at is null
         or new.cancelled_by_actor_type is null
         or new.cancelled_by_actor_type not in ('clinic_staff', 'patient_account')
         or new.cancellation_reason_code is null then
        raise exception 'Appointment booking and reschedule snapshots cannot be altered during cancellation'
          using errcode = '42501';
      end if;
    elsif old.status = 'scheduled'::public.appointment_status and new.status = 'scheduled'::public.appointment_status then
      if new.reschedule_count <> old.reschedule_count + 1
         or new.patient_reschedule_count not in (old.patient_reschedule_count, old.patient_reschedule_count + 1)
         or new.start_at is not distinct from old.start_at
         or new.last_rescheduled_at is null
         or new.last_rescheduled_by_actor_type is null
         or new.last_rescheduled_by_actor_type not in ('clinic_staff', 'patient_account')
         or (new.last_rescheduled_by_actor_type = 'clinic_staff' and new.patient_reschedule_count <> old.patient_reschedule_count)
         or (new.last_rescheduled_by_actor_type = 'patient_account' and new.patient_reschedule_count <> old.patient_reschedule_count + 1)
         or new.last_reschedule_reason_code is null
         or new.cancelled_at is not null
         or new.cancelled_by is not null
         or new.cancelled_by_actor_type is not null
         or new.cancellation_reason_code is not null then
        raise exception 'Invalid appointment reschedule transition invariants'
          using errcode = '42501';
      end if;
    elsif old.status = 'scheduled'::public.appointment_status and new.status = 'in_progress'::public.appointment_status then
      if old.appointment_date is distinct from new.appointment_date
         or old.start_at is distinct from new.start_at
         or old.end_at is distinct from new.end_at
         or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
         or old.consultation_fee is distinct from new.consultation_fee
         or old.schedule_version is distinct from new.schedule_version
         or old.reschedule_count is distinct from new.reschedule_count
         or old.patient_reschedule_count is distinct from new.patient_reschedule_count
         or old.last_rescheduled_at is distinct from new.last_rescheduled_at
         or old.last_rescheduled_by is distinct from new.last_rescheduled_by
         or old.last_rescheduled_by_actor_type is distinct from new.last_rescheduled_by_actor_type
         or old.last_reschedule_reason_code is distinct from new.last_reschedule_reason_code
         or new.cancelled_at is not null
         or new.cancelled_by is not null
         or new.cancelled_by_actor_type is not null
         or new.cancellation_reason_code is not null
         or new.updated_by is distinct from old.doctor_user_id then
        raise exception 'Invalid consultation start transition invariants'
          using errcode = '42501';
      end if;
    elsif old.status = 'in_progress'::public.appointment_status and new.status = 'completed'::public.appointment_status then
      if old.appointment_date is distinct from new.appointment_date
         or old.start_at is distinct from new.start_at
         or old.end_at is distinct from new.end_at
         or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
         or old.consultation_fee is distinct from new.consultation_fee
         or old.schedule_version is distinct from new.schedule_version
         or old.reschedule_count is distinct from new.reschedule_count
         or old.patient_reschedule_count is distinct from new.patient_reschedule_count
         or old.last_rescheduled_at is distinct from new.last_rescheduled_at
         or old.last_rescheduled_by is distinct from new.last_rescheduled_by
         or old.last_rescheduled_by_actor_type is distinct from new.last_rescheduled_by_actor_type
         or old.last_reschedule_reason_code is distinct from new.last_reschedule_reason_code
         or new.cancelled_at is not null
         or new.cancelled_by is not null
         or new.cancelled_by_actor_type is not null
         or new.cancellation_reason_code is not null
         or new.updated_by is distinct from old.doctor_user_id then
        raise exception 'Invalid consultation completion transition invariants'
          using errcode = '42501';
      end if;
    else
      raise exception 'Unsupported appointment status transition'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function private.guard_appointment_invariants()
  from public, anon, authenticated, service_role;

create or replace function private.verify_appointment_event_paired()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_expected_event public.appointment_event_type;
  v_expected_actor_type text;
  v_expected_actor_id uuid;
  v_expected_reason public.appointment_change_reason;
begin
  if tg_op = 'INSERT' then
    if not exists (
      select 1
      from public.appointment_events ae
      where ae.clinic_id = new.clinic_id
        and ae.appointment_id = new.id
        and ae.event_type = 'created'::public.appointment_event_type
        and ae.appointment_version = 1
        and ae.new_status = new.status
        and ae.new_appointment_date = new.appointment_date
        and ae.new_start_at = new.start_at
        and ae.new_end_at = new.end_at
        and ae.new_duration_minutes = new.appointment_duration_minutes
        and ae.new_consultation_fee = new.consultation_fee
        and ae.new_schedule_version = new.schedule_version
        and ae.new_reschedule_count = 0
        and ae.new_patient_reschedule_count = 0
    ) then
      raise exception 'Appointment insert must pair with a matching created lifecycle event'
        using errcode = '42501';
    end if;
    return null;
  end if;

  if tg_op = 'UPDATE' then
    if old.status is not distinct from new.status
       and old.version is not distinct from new.version
       and old.appointment_date is not distinct from new.appointment_date
       and old.start_at is not distinct from new.start_at
       and old.end_at is not distinct from new.end_at
       and old.appointment_duration_minutes is not distinct from new.appointment_duration_minutes
       and old.consultation_fee is not distinct from new.consultation_fee
       and old.schedule_version is not distinct from new.schedule_version
       and old.reschedule_count is not distinct from new.reschedule_count
       and old.patient_reschedule_count is not distinct from new.patient_reschedule_count
       and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null
       and (
         (old.updated_by is not null and new.updated_by is null)
         or (old.last_rescheduled_by is not null and new.last_rescheduled_by is null)
         or (old.cancelled_by is not null and new.cancelled_by is null)
       ) then
      return null;
    end if;

    if new.status = 'cancelled'::public.appointment_status then
      v_expected_event := 'cancelled'::public.appointment_event_type;
      v_expected_actor_type := new.cancelled_by_actor_type;
      v_expected_actor_id := new.cancelled_by;
      v_expected_reason := new.cancellation_reason_code;
    elsif new.status = 'in_progress'::public.appointment_status then
      v_expected_event := 'consultation_started'::public.appointment_event_type;
      v_expected_actor_type := 'clinic_staff';
      v_expected_actor_id := new.updated_by;
      v_expected_reason := null;
    elsif new.status = 'completed'::public.appointment_status then
      v_expected_event := 'consultation_completed'::public.appointment_event_type;
      v_expected_actor_type := 'clinic_staff';
      v_expected_actor_id := new.updated_by;
      v_expected_reason := null;
    else
      v_expected_event := 'rescheduled'::public.appointment_event_type;
      v_expected_actor_type := new.last_rescheduled_by_actor_type;
      v_expected_actor_id := new.last_rescheduled_by;
      v_expected_reason := new.last_reschedule_reason_code;
    end if;

    if not exists (
      select 1
      from public.appointment_events ae
      where ae.clinic_id = new.clinic_id
        and ae.appointment_id = new.id
        and ae.appointment_version = new.version
        and ae.event_type = v_expected_event
        and ae.previous_status = old.status
        and ae.previous_appointment_date = old.appointment_date
        and ae.previous_start_at = old.start_at
        and ae.previous_end_at = old.end_at
        and ae.previous_duration_minutes = old.appointment_duration_minutes
        and ae.previous_consultation_fee = old.consultation_fee
        and ae.previous_schedule_version = old.schedule_version
        and ae.previous_reschedule_count = old.reschedule_count
        and ae.previous_patient_reschedule_count = old.patient_reschedule_count
        and ae.new_status = new.status
        and ae.new_appointment_date = new.appointment_date
        and ae.new_start_at = new.start_at
        and ae.new_end_at = new.end_at
        and ae.new_duration_minutes = new.appointment_duration_minutes
        and ae.new_consultation_fee = new.consultation_fee
        and ae.new_schedule_version = new.schedule_version
        and ae.new_reschedule_count = new.reschedule_count
        and ae.new_patient_reschedule_count = new.patient_reschedule_count
        and ae.reason_code is not distinct from v_expected_reason
        and ae.actor_type = v_expected_actor_type
        and ae.actor_id is not distinct from v_expected_actor_id
    ) then
      raise exception 'Appointment lifecycle update must pair with a matching immutable lifecycle event'
        using errcode = '42501';
    end if;

    if new.status = 'in_progress'::public.appointment_status then
      if not exists (
        select 1 from public.patient_visits pv
        where pv.clinic_id = new.clinic_id
          and pv.appointment_id = new.id
          and pv.status = 'draft'::public.visit_status
      ) then
        raise exception 'In-progress consultation appointment must pair with a draft patient visit'
          using errcode = '42501';
      end if;
    elsif new.status = 'completed'::public.appointment_status then
      if not exists (
        select 1 from public.patient_visits pv
        where pv.clinic_id = new.clinic_id
          and pv.appointment_id = new.id
          and pv.status = 'finalized'::public.visit_status
      ) then
        raise exception 'Completed appointment must pair with a finalized patient visit'
          using errcode = '42501';
      end if;
    end if;

    return null;
  end if;

  return null;
end;
$function$;

revoke all on function private.verify_appointment_event_paired()
  from public, anon, authenticated, service_role;

-- 3. Clinical table immutability & guard triggers
create or replace function private.guard_patient_visit_invariants()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_only_actor_nullified boolean := false;
begin
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Direct patient visit mutations are prohibited'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    if current_user in ('postgres', 'supabase_admin')
       and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null then
      return old;
    end if;
    raise exception 'Patient visit records cannot be deleted through application workflows'
      using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id
       or old.clinic_id is distinct from new.clinic_id
       or old.appointment_id is distinct from new.appointment_id
       or old.patient_id is distinct from new.patient_id
       or old.clinic_doctor_id is distinct from new.clinic_doctor_id
       or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.doctor_user_id is distinct from new.doctor_user_id
       or old.visit_code is distinct from new.visit_code
       or old.visit_date is distinct from new.visit_date
       or old.timezone is distinct from new.timezone
       or old.started_at is distinct from new.started_at
       or old.created_by is distinct from new.created_by
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable patient visit identity fields cannot be modified'
        using errcode = '42501';
    end if;

    v_only_actor_nullified :=
      current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
      and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null
      and old.status is not distinct from new.status
      and old.version is not distinct from new.version
      and old.amendment_count is not distinct from new.amendment_count
      and old.finalized_at is not distinct from new.finalized_at
      and old.last_amended_at is not distinct from new.last_amended_at
      and old.chief_complaints is not distinct from new.chief_complaints
      and old.history_of_present_illness is not distinct from new.history_of_present_illness
      and old.reported_medical_history is not distinct from new.reported_medical_history
      and old.reported_allergies is not distinct from new.reported_allergies
      and old.confirmed_medical_history is not distinct from new.confirmed_medical_history
      and old.confirmed_allergies is not distinct from new.confirmed_allergies
      and old.blood_group is not distinct from new.blood_group
      and old.clinical_examination is not distinct from new.clinical_examination
      and old.clinical_assessment is not distinct from new.clinical_assessment
      and old.treatment_plan is not distinct from new.treatment_plan
      and old.follow_up_instructions is not distinct from new.follow_up_instructions
      and old.recommended_follow_up_date is not distinct from new.recommended_follow_up_date
      and old.finalizing_doctor_name_snapshot is not distinct from new.finalizing_doctor_name_snapshot
      and old.finalizing_doctor_qualifications_snapshot is not distinct from new.finalizing_doctor_qualifications_snapshot
      and old.finalizing_doctor_specialization_snapshot is not distinct from new.finalizing_doctor_specialization_snapshot
      and old.finalizing_doctor_reg_number_snapshot is not distinct from new.finalizing_doctor_reg_number_snapshot
      and old.finalizing_doctor_reg_council_snapshot is not distinct from new.finalizing_doctor_reg_council_snapshot
      and old.finalizing_doctor_reg_verified is not distinct from new.finalizing_doctor_reg_verified
      and (
        (old.updated_by is not null and new.updated_by is null)
        or (old.finalized_by is not null and new.finalized_by is null)
        or (old.last_amended_by is not null and new.last_amended_by is null)
      );

    if v_only_actor_nullified then
      return new;
    end if;

    if new.version <> old.version + 1 then
      raise exception 'Visit version must increment sequentially on mutation'
        using errcode = '42501';
    end if;

    if old.status = 'finalized'::public.visit_status then
      if new.status is distinct from 'finalized'::public.visit_status
         or old.chief_complaints is distinct from new.chief_complaints
         or old.history_of_present_illness is distinct from new.history_of_present_illness
         or old.reported_medical_history is distinct from new.reported_medical_history
         or old.reported_allergies is distinct from new.reported_allergies
         or old.confirmed_medical_history is distinct from new.confirmed_medical_history
         or old.confirmed_allergies is distinct from new.confirmed_allergies
         or old.blood_group is distinct from new.blood_group
         or old.clinical_examination is distinct from new.clinical_examination
         or old.clinical_assessment is distinct from new.clinical_assessment
         or old.treatment_plan is distinct from new.treatment_plan
         or old.follow_up_instructions is distinct from new.follow_up_instructions
         or old.recommended_follow_up_date is distinct from new.recommended_follow_up_date
         or old.finalized_at is distinct from new.finalized_at
         or old.finalized_by is distinct from new.finalized_by
         or old.finalizing_doctor_name_snapshot is distinct from new.finalizing_doctor_name_snapshot
         or old.finalizing_doctor_qualifications_snapshot is distinct from new.finalizing_doctor_qualifications_snapshot
         or old.finalizing_doctor_specialization_snapshot is distinct from new.finalizing_doctor_specialization_snapshot
         or old.finalizing_doctor_reg_number_snapshot is distinct from new.finalizing_doctor_reg_number_snapshot
         or old.finalizing_doctor_reg_council_snapshot is distinct from new.finalizing_doctor_reg_council_snapshot
         or old.finalizing_doctor_reg_verified is distinct from new.finalizing_doctor_reg_verified
         or new.amendment_count <> old.amendment_count + 1
         or new.last_amended_at is null then
        raise exception 'Finalized clinical visit records cannot be silently modified; record an amendment instead'
          using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function private.guard_patient_visit_invariants()
  from public, anon, authenticated, service_role;

drop trigger if exists guard_patient_visit_invariants on public.patient_visits;
create trigger guard_patient_visit_invariants
  before insert or update or delete on public.patient_visits
  for each row
  execute function private.guard_patient_visit_invariants();

create or replace function private.guard_clinical_child_immutability()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_visit_status public.visit_status;
  v_rx_status public.prescription_status;
begin
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Direct clinical record mutations are prohibited'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE'
     and current_user in ('postgres', 'supabase_admin')
     and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null then
    return old;
  end if;

  if tg_table_name = 'prescription_items' then
    select vp.status into v_rx_status
    from public.visit_prescriptions vp
    where vp.clinic_id = coalesce(new.clinic_id, old.clinic_id)
      and vp.id = coalesce(new.prescription_id, old.prescription_id);

    if v_rx_status is distinct from 'draft'::public.prescription_status then
      raise exception 'Issued or superseded prescription items are immutable'
        using errcode = '42501';
    end if;
    return coalesce(new, old);
  end if;

  select pv.status into v_visit_status
  from public.patient_visits pv
  where pv.clinic_id = coalesce(new.clinic_id, old.clinic_id)
    and pv.id = coalesce(new.visit_id, old.visit_id);

  if tg_op = 'UPDATE'
     and current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
     and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null then
    if tg_table_name = 'visit_vitals'
       and old.id is not distinct from new.id
       and old.clinic_id is not distinct from new.clinic_id
       and old.visit_id is not distinct from new.visit_id
       and old.is_voided is not distinct from new.is_voided
       and old.void_reason is not distinct from new.void_reason
       and old.voided_at is not distinct from new.voided_at
       and old.bp_systolic_mmhg is not distinct from new.bp_systolic_mmhg
       and old.bp_diastolic_mmhg is not distinct from new.bp_diastolic_mmhg
       and ((old.recorded_by is not null and new.recorded_by is null) or (old.voided_by is not null and new.voided_by is null)) then
      return new;
    elsif tg_table_name in ('visit_diagnoses', 'visit_investigations')
       and old.id is not distinct from new.id
       and old.clinic_id is not distinct from new.clinic_id
       and old.visit_id is not distinct from new.visit_id
       and old.created_by is not null
       and new.created_by is null then
      return new;
    end if;
  end if;

  if v_visit_status is distinct from 'draft'::public.visit_status then
    raise exception 'Clinical observations, diagnoses, and investigations cannot be altered after consultation finalization'
      using errcode = '42501';
  end if;

  if tg_table_name = 'visit_vitals' and tg_op = 'UPDATE' then
    if old.id is distinct from new.id
       or old.clinic_id is distinct from new.clinic_id
       or old.visit_id is distinct from new.visit_id
       or old.recorded_at is distinct from new.recorded_at
       or old.recorded_by is distinct from new.recorded_by
       or old.bp_systolic_mmhg is distinct from new.bp_systolic_mmhg
       or old.bp_diastolic_mmhg is distinct from new.bp_diastolic_mmhg
       or old.pulse_bpm is distinct from new.pulse_bpm
       or old.respiratory_rate is distinct from new.respiratory_rate
       or old.temperature_c is distinct from new.temperature_c
       or old.spo2_pct is distinct from new.spo2_pct
       or old.weight_kg is distinct from new.weight_kg
       or old.height_cm is distinct from new.height_cm
       or old.bmi_kg_m2 is distinct from new.bmi_kg_m2
       or old.notes is distinct from new.notes
       or old.created_at is distinct from new.created_at
       or old.is_voided = true
       or new.is_voided is distinct from true then
      raise exception 'Vital measurements cannot be edited in place; only active draft vitals can be voided'
        using errcode = '42501';
    end if;
  elsif tg_table_name = 'visit_vitals' and tg_op = 'DELETE' then
    raise exception 'Vital observations cannot be deleted; void erroneous entries instead'
      using errcode = '42501';
  end if;

  return coalesce(new, old);
end;
$function$;

revoke all on function private.guard_clinical_child_immutability()
  from public, anon, authenticated, service_role;

create trigger guard_visit_vitals_immutability
  before insert or update or delete on public.visit_vitals
  for each row execute function private.guard_clinical_child_immutability();
create trigger guard_visit_diagnoses_immutability
  before insert or update or delete on public.visit_diagnoses
  for each row execute function private.guard_clinical_child_immutability();
create trigger guard_prescription_items_immutability
  before insert or update or delete on public.prescription_items
  for each row execute function private.guard_clinical_child_immutability();
create trigger guard_visit_investigations_immutability
  before insert or update or delete on public.visit_investigations
  for each row execute function private.guard_clinical_child_immutability();

create or replace function private.guard_visit_prescription_invariants()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_visit_status public.visit_status;
begin
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Direct prescription mutations are prohibited'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    if current_user in ('postgres', 'supabase_admin')
       and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null then
      return old;
    end if;
    if old.status is distinct from 'draft'::public.prescription_status then
      raise exception 'Issued or superseded prescriptions cannot be deleted'
        using errcode = '42501';
    end if;
    select pv.status into v_visit_status
    from public.patient_visits pv
    where pv.clinic_id = old.clinic_id and pv.id = old.visit_id;
    if v_visit_status is distinct from 'draft'::public.visit_status then
      raise exception 'Prescriptions on finalized visits cannot be deleted'
        using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id
       or old.clinic_id is distinct from new.clinic_id
       or old.visit_id is distinct from new.visit_id
       or old.patient_id is distinct from new.patient_id
       or old.clinic_doctor_id is distinct from new.clinic_doctor_id
       or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.doctor_user_id is distinct from new.doctor_user_id
       or old.supersedes_prescription_id is distinct from new.supersedes_prescription_id
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable prescription identity fields cannot be modified'
        using errcode = '42501';
    end if;

    if current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
       and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null
       and old.status is not distinct from new.status
       and old.prescription_code is not distinct from new.prescription_code
       and old.issued_at is not distinct from new.issued_at
       and old.superseded_at is not distinct from new.superseded_at
       and old.superseded_reason is not distinct from new.superseded_reason
       and ((old.issued_by is not null and new.issued_by is null) or (old.superseded_by is not null and new.superseded_by is null) or (old.created_by is not null and new.created_by is null)) then
      return new;
    end if;

    if old.status = 'superseded'::public.prescription_status then
      raise exception 'Superseded prescriptions are immutable'
        using errcode = '42501';
    elsif old.status = 'issued'::public.prescription_status then
      if new.status is distinct from 'superseded'::public.prescription_status
         or old.prescription_code is distinct from new.prescription_code
         or old.prescriber_name_snapshot is distinct from new.prescriber_name_snapshot
         or old.prescriber_qualifications_snapshot is distinct from new.prescriber_qualifications_snapshot
         or old.prescriber_specialization_snapshot is distinct from new.prescriber_specialization_snapshot
         or old.prescriber_reg_number_snapshot is distinct from new.prescriber_reg_number_snapshot
         or old.prescriber_reg_council_snapshot is distinct from new.prescriber_reg_council_snapshot
         or old.prescriber_reg_verified is distinct from new.prescriber_reg_verified
         or old.clinic_name_snapshot is distinct from new.clinic_name_snapshot
         or old.clinic_address_snapshot is distinct from new.clinic_address_snapshot
         or old.clinic_phone_snapshot is distinct from new.clinic_phone_snapshot
         or old.general_instructions is distinct from new.general_instructions
         or old.issued_at is distinct from new.issued_at
         or old.issued_by is distinct from new.issued_by
         or new.superseded_at is null
         or new.superseded_reason is null then
        raise exception 'Issued prescriptions may only be superseded via clinical amendment without modifying original content'
          using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function private.guard_visit_prescription_invariants()
  from public, anon, authenticated, service_role;

create trigger guard_visit_prescription_invariants
  before insert or update or delete on public.visit_prescriptions
  for each row execute function private.guard_visit_prescription_invariants();

create or replace function private.verify_prescription_visit_state()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_visit_id uuid := case when tg_table_name = 'patient_visits' then coalesce(new.id, old.id) else coalesce(new.visit_id, old.visit_id) end;
  v_clinic_id uuid := coalesce(new.clinic_id, old.clinic_id);
  v_visit_status public.visit_status;
begin
  select pv.status into v_visit_status
  from public.patient_visits pv
  where pv.clinic_id = v_clinic_id and pv.id = v_visit_id;

  if not found then
    return null;
  end if;

  if v_visit_status = 'finalized'::public.visit_status then
    if exists (
      select 1 from public.visit_prescriptions vp
      where vp.clinic_id = v_clinic_id
        and vp.visit_id = v_visit_id
        and vp.status = 'draft'::public.prescription_status
    ) then
      raise exception 'Finalized clinical visits cannot retain draft prescriptions'
        using errcode = '42501';
    end if;

    if exists (
      select 1 from public.visit_prescriptions vp
      where vp.clinic_id = v_clinic_id
        and vp.visit_id = v_visit_id
        and vp.status in ('issued'::public.prescription_status, 'superseded'::public.prescription_status)
        and not exists (
          select 1 from public.prescription_items pi
          where pi.clinic_id = vp.clinic_id and pi.prescription_id = vp.id
        )
    ) then
      raise exception 'Issued prescriptions must contain at least one medicine item'
        using errcode = '22023';
    end if;

    if exists (
      select 1 from public.visit_prescriptions vp
      join public.visit_prescriptions prev
        on prev.clinic_id = vp.clinic_id
       and prev.visit_id = vp.visit_id
       and prev.id = vp.supersedes_prescription_id
      where vp.clinic_id = v_clinic_id
        and vp.visit_id = v_visit_id
        and prev.status is distinct from 'superseded'::public.prescription_status
    ) then
      raise exception 'Superseded predecessor prescription must be marked superseded'
        using errcode = '42501';
    end if;
  end if;

  return null;
end;
$function$;

revoke all on function private.verify_prescription_visit_state()
  from public, anon, authenticated, service_role;

create constraint trigger verify_prescription_visit_state_rx
  after insert or update on public.visit_prescriptions
  deferrable initially deferred
  for each row execute function private.verify_prescription_visit_state();

create constraint trigger verify_prescription_visit_state_visit
  after update on public.patient_visits
  deferrable initially deferred
  for each row execute function private.verify_prescription_visit_state();

create or replace function private.prevent_visit_amendment_mutation()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
begin
  if current_user in ('anon', 'authenticated', 'authenticator', 'service_role') then
    raise exception 'Clinical amendments are append-only and cannot be modified or deleted'
      using errcode = '42501';
  end if;

  if tg_op = 'UPDATE'
     and current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
     and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null
     and old.id is not distinct from new.id
     and old.clinic_id is not distinct from new.clinic_id
     and old.visit_id is not distinct from new.visit_id
     and old.amendment_number is not distinct from new.amendment_number
     and old.target_section is not distinct from new.target_section
     and old.correction_type is not distinct from new.correction_type
     and old.reason_text is not distinct from new.reason_text
     and old.amendment_text is not distinct from new.amendment_text
     and old.new_prescription_id is not distinct from new.new_prescription_id
     and old.amended_by_clinic_doctor_id is not distinct from new.amended_by_clinic_doctor_id
     and old.amended_by_doctor_profile_id is not distinct from new.amended_by_doctor_profile_id
     and old.amended_by_doctor_user_id is not distinct from new.amended_by_doctor_user_id
     and old.amended_by_name_snapshot is not distinct from new.amended_by_name_snapshot
     and old.amended_at is not distinct from new.amended_at
     and old.created_at is not distinct from new.created_at
     and old.amended_by is not null
     and new.amended_by is null then
    return new;
  end if;

  if current_user in ('postgres', 'supabase_admin')
     and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null then
    return coalesce(new, old);
  end if;

  raise exception 'Clinical amendments are immutable'
    using errcode = '42501';
end;
$function$;

revoke all on function private.prevent_visit_amendment_mutation()
  from public, anon, authenticated, service_role;

create trigger prevent_visit_amendment_mutation
  before update or delete on public.visit_amendments
  for each row execute function private.prevent_visit_amendment_mutation();

-- 4. Wait-free Auth Session Check, Care Relationship Helper, Code Allocators & Hashing
create or replace function private.assert_active_staff_session(p_user_id uuid)
returns table(ok boolean, status integer, code text, message text)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_confirmed timestamptz;
  v_banned_until timestamptz;
  v_sid_text text := nullif(pg_catalog.btrim(coalesce(auth.jwt() ->> 'session_id', '')), '');
  v_sid uuid;
  v_not_after timestamptz;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if p_user_id is null then
    return query select false, 401, 'UNAUTHENTICATED'::text, 'Authentication required.'::text;
    return;
  end if;

  select u.email_confirmed_at, u.banned_until
  into v_confirmed, v_banned_until
  from auth.users u
  where u.id = p_user_id;

  if not found or (v_banned_until is not null and v_banned_until > v_now) then
    return query select false, 403, 'FORBIDDEN'::text, 'Account is unavailable or suspended.'::text;
    return;
  end if;

  if v_confirmed is null then
    return query select false, 403, 'FORBIDDEN'::text, 'Verified email address is required.'::text;
    return;
  end if;

  if v_sid_text is null or v_sid_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return query select false, 401, 'UNAUTHENTICATED'::text, 'An active authenticated session is required.'::text;
    return;
  end if;

  v_sid := v_sid_text::uuid;
  select s.not_after into v_not_after
  from auth.sessions s
  where s.id = v_sid and s.user_id = p_user_id;

  if not found or (v_not_after is not null and v_not_after <= v_now) then
    return query select false, 401, 'UNAUTHENTICATED'::text, 'Your session is no longer active. Sign in again to continue.'::text;
    return;
  end if;

  return query select true, 200, 'OK'::text, 'Active'::text;
end;
$function$;

revoke all on function private.assert_active_staff_session(uuid)
  from public, anon, authenticated, service_role;

create or replace function private.has_patient_care_relationship(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_user_id uuid default auth.uid()
)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select
    p_clinic_id is not null
    and p_patient_id is not null
    and p_user_id is not null
    and private.is_active_clinic_practitioner(p_clinic_id, p_user_id)
    and exists (
      select 1
      from public.patients pt
      where pt.clinic_id = p_clinic_id
        and pt.id = p_patient_id
    )
    and (
      exists (
        select 1
        from public.appointments a
        where a.clinic_id = p_clinic_id
          and a.patient_id = p_patient_id
          and a.doctor_user_id = p_user_id
          and a.status in (
            'scheduled'::public.appointment_status,
            'checked_in'::public.appointment_status,
            'in_progress'::public.appointment_status,
            'completed'::public.appointment_status
          )
      )
      or exists (
        select 1
        from public.patient_visits pv
        where pv.clinic_id = p_clinic_id
          and pv.patient_id = p_patient_id
          and pv.doctor_user_id = p_user_id
      )
    );
$function$;

revoke all on function private.has_patient_care_relationship(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.allocate_visit_code(p_clinic_id uuid)
returns text
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_next bigint;
begin
  insert into private.clinic_visit_counters (clinic_id, last_number, updated_at)
  values (p_clinic_id, 1, pg_catalog.clock_timestamp())
  on conflict (clinic_id) do update
  set last_number = private.clinic_visit_counters.last_number + 1,
      updated_at = pg_catalog.clock_timestamp()
  returning last_number into v_next;

  return 'VIS-' || pg_catalog.lpad(v_next::text, greatest(6, pg_catalog.length(v_next::text)), '0');
end;
$function$;

revoke all on function private.allocate_visit_code(uuid)
  from public, anon, authenticated, service_role;

create or replace function private.allocate_prescription_code(p_clinic_id uuid)
returns text
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_next bigint;
begin
  insert into private.clinic_prescription_counters (clinic_id, last_number, updated_at)
  values (p_clinic_id, 1, pg_catalog.clock_timestamp())
  on conflict (clinic_id) do update
  set last_number = private.clinic_prescription_counters.last_number + 1,
      updated_at = pg_catalog.clock_timestamp()
  returning last_number into v_next;

  return 'RX-' || pg_catalog.lpad(v_next::text, greatest(6, pg_catalog.length(v_next::text)), '0');
end;
$function$;

revoke all on function private.allocate_prescription_code(uuid)
  from public, anon, authenticated, service_role;

create or replace function private.compute_visit_mutation_hash(
  p_actor_user_id uuid,
  p_operation_type text,
  p_clinic_id uuid,
  p_target_id uuid,
  p_expected_version integer,
  p_payload jsonb default '{}'::jsonb
)
returns text
language sql
immutable
set search_path to ''
as $function$
  select pg_catalog.encode(
    extensions.digest(
      pg_catalog.jsonb_build_object(
        'hash_version', 1,
        'actor_user_id', p_actor_user_id::text,
        'operation_type', p_operation_type,
        'clinic_id', p_clinic_id::text,
        'target_id', p_target_id::text,
        'expected_version', p_expected_version,
        'payload', coalesce(p_payload, '{}'::jsonb)
      )::text,
      'sha256'
    ),
    'hex'
  );
$function$;

revoke all on function private.compute_visit_mutation_hash(uuid, text, uuid, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;

-- 5. Expand consume_rate_limit() with Phase 3.7 Clinical Buckets
create or replace function private.consume_rate_limit(p_bucket text, p_subject text)
returns table(
  allowed boolean,
  attempts integer,
  limit_value integer,
  retry_after_seconds integer,
  window_reset_at timestamp with time zone
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_limit integer;
  v_window_seconds integer;
  v_subject text := pg_catalog.btrim(coalesce(p_subject, ''));
  v_now timestamptz := now();
  v_epoch bigint;
  v_window_start timestamptz;
  v_expires_at timestamptz;
  v_retry_after integer;
  v_attempts integer;
begin
  case p_bucket
    when 'slug_check' then v_limit := 30; v_window_seconds := 60;
    when 'clinic_create' then v_limit := 10; v_window_seconds := 600;
    when 'invite_write' then v_limit := 20; v_window_seconds := 3600;
    when 'invite_inspect' then v_limit := 30; v_window_seconds := 600;
    when 'invite_accept' then v_limit := 30; v_window_seconds := 600;
    when 'staff_revoke' then v_limit := 60; v_window_seconds := 600;
    when 'staff_role_update' then v_limit := 60; v_window_seconds := 600;
    when 'staff_status_update' then v_limit := 60; v_window_seconds := 600;
    when 'doctor_profile_write' then v_limit := 10; v_window_seconds := 600;
    when 'clinic_doctor_manage' then v_limit := 30; v_window_seconds := 600;
    when 'patient_create' then v_limit := 60; v_window_seconds := 600;
    when 'patient_update' then v_limit := 90; v_window_seconds := 600;
    when 'patient_status_update' then v_limit := 30; v_window_seconds := 600;
    when 'patient_duplicate_check' then v_limit := 60; v_window_seconds := 600;
    when 'patient_directory_read' then v_limit := 120; v_window_seconds := 600;
    when 'patient_detail_read' then v_limit := 90; v_window_seconds := 600;
    when 'schedule_read' then v_limit := 120; v_window_seconds := 600;
    when 'schedule_slots_read' then v_limit := 180; v_window_seconds := 600;
    when 'schedule_write' then v_limit := 30; v_window_seconds := 600;
    when 'schedule_exception_write' then v_limit := 60; v_window_seconds := 600;
    when 'appointment_create' then v_limit := 60; v_window_seconds := 600;
    when 'appointment_list_read' then v_limit := 120; v_window_seconds := 600;
    when 'appointment_detail_read' then v_limit := 90; v_window_seconds := 600;
    when 'appointment_summary_read' then v_limit := 120; v_window_seconds := 600;
    when 'appointment_cancel' then v_limit := 30; v_window_seconds := 600;
    when 'appointment_reschedule' then v_limit := 30; v_window_seconds := 600;
    when 'appointment_history_read' then v_limit := 90; v_window_seconds := 600;
    when 'clinic_policy_write' then v_limit := 20; v_window_seconds := 600;
    when 'public_anon_profile_read' then v_limit := 300; v_window_seconds := 60;
    when 'public_anon_slots_read' then v_limit := 600; v_window_seconds := 60;
    when 'public_user_slots_read' then v_limit := 60; v_window_seconds := 60;
    when 'public_invalid_slug' then v_limit := 120; v_window_seconds := 60;
    when 'online_patient_list_read' then v_limit := 60; v_window_seconds := 600;
    when 'online_appointment_create' then v_limit := 10; v_window_seconds := 600;
    when 'online_appointment_create_global' then v_limit := 20; v_window_seconds := 600;
    when 'online_detail_read' then v_limit := 90; v_window_seconds := 600;
    when 'online_appointment_list_read' then v_limit := 60; v_window_seconds := 600;
    when 'online_appointment_history_read' then v_limit := 90; v_window_seconds := 600;
    when 'online_appointment_cancel' then v_limit := 15; v_window_seconds := 600;
    when 'online_appointment_cancel_global' then v_limit := 25; v_window_seconds := 600;
    when 'online_appointment_reschedule' then v_limit := 15; v_window_seconds := 600;
    when 'online_appointment_reschedule_global' then v_limit := 25; v_window_seconds := 600;
    when 'online_reschedule_slots_read' then v_limit := 60; v_window_seconds := 60;
    when 'online_reschedule_slots_read_global' then v_limit := 120; v_window_seconds := 60;
    when 'clinic_settings_write' then v_limit := 20; v_window_seconds := 600;
    when 'account_portal_enroll' then v_limit := 20; v_window_seconds := 600;
    -- Phase 3.7 clinical rate limits
    when 'visit_start' then v_limit := 30; v_window_seconds := 600;
    when 'visit_read' then v_limit := 120; v_window_seconds := 600;
    when 'visit_draft_write' then v_limit := 120; v_window_seconds := 600;
    when 'visit_vitals_write' then v_limit := 90; v_window_seconds := 600;
    when 'visit_finalize' then v_limit := 30; v_window_seconds := 600;
    when 'visit_history_read' then v_limit := 90; v_window_seconds := 600;
    when 'visit_prescription_read' then v_limit := 90; v_window_seconds := 600;
    when 'visit_amend' then v_limit := 30; v_window_seconds := 600;
    else raise exception 'Unsupported rate-limit bucket' using errcode = '22023';
  end case;

  if v_subject = '' or pg_catalog.char_length(v_subject) > 256 then
    raise exception 'Invalid rate-limit subject' using errcode = '22023';
  end if;

  v_epoch := pg_catalog.floor(extract(epoch from v_now))::bigint;
  v_window_start := pg_catalog.to_timestamp((v_epoch / v_window_seconds) * v_window_seconds);
  v_expires_at := v_window_start + pg_catalog.make_interval(secs => v_window_seconds);
  v_retry_after := greatest(1, pg_catalog.ceil(extract(epoch from (v_expires_at - v_now)))::integer);

  insert into private.rate_limits as rl (bucket, subject, window_start, attempts, expires_at, created_at, updated_at)
  values (p_bucket, v_subject, v_window_start, 1, v_expires_at, v_now, v_now)
  on conflict (bucket, subject, window_start) do update
  set attempts = least(rl.attempts + 1, v_limit + 1), updated_at = v_now
  returning rl.attempts into v_attempts;

  if v_attempts = 1 and pg_catalog.random() < 0.1 then
    with stale as (
      select rl.ctid from private.rate_limits rl
      where rl.expires_at <= v_now - interval '1 hour'
      order by rl.expires_at asc limit 25
    )
    delete from private.rate_limits rl using stale s where rl.ctid = s.ctid;
  end if;

  return query
  select (v_attempts <= v_limit), v_attempts, v_limit,
         case when v_attempts <= v_limit then 0 else v_retry_after end,
         v_expires_at;
end;
$function$;

revoke all on function private.consume_rate_limit(text, text)
  from public, anon, authenticated, service_role;
