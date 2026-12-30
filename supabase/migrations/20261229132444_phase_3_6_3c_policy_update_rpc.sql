-- =============================================================================
-- Phase 3.6 Part 3c — Owner-Only Clinic Cancellation & Rescheduling Policy RPC
-- =============================================================================

create or replace function private.update_clinic_appointment_policies(
  p_clinic_id uuid,
  p_allow_patient_self_cancellation boolean,
  p_allow_patient_self_rescheduling boolean,
  p_patient_cancellation_cutoff_minutes integer,
  p_patient_reschedule_cutoff_minutes integer,
  p_max_patient_reschedules_per_appointment smallint,
  p_expected_policy_version integer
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
  v_member public.clinic_members;
  v_rl record;
  v_old public.clinic_settings;
  v_new public.clinic_settings;
  v_err text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null
     or p_allow_patient_self_cancellation is null
     or p_allow_patient_self_rescheduling is null
     or p_patient_cancellation_cutoff_minutes is null
     or p_patient_reschedule_cutoff_minutes is null
     or p_max_patient_reschedules_per_appointment is null
     or p_expected_policy_version is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'All appointment policy fields and policy version are required.');
  end if;

  if p_expected_policy_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid policy version is required.');
  end if;

  if p_patient_cancellation_cutoff_minutes not in (0, 30, 60, 120, 240, 360, 720, 1440, 2880) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Patient cancellation cutoff must be 0, 30, 60, 120, 240, 360, 720, 1440, or 2880 minutes.');
  end if;

  if p_patient_reschedule_cutoff_minutes not in (0, 30, 60, 120, 240, 360, 720, 1440, 2880) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Patient reschedule cutoff must be 0, 30, 60, 120, 240, 360, 720, 1440, or 2880 minutes.');
  end if;

  if p_max_patient_reschedules_per_appointment < 0 or p_max_patient_reschedules_per_appointment > 5 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Maximum patient self-service reschedules per appointment must be between 0 and 5.');
  end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed
  from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verified email is required.');
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for policy updates.');
  end if;

  select * into v_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id for share;
  if not found or v_member.role is distinct from 'owner'::public.clinic_role
     or v_member.status is distinct from 'active'::public.clinic_member_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can update cancellation and rescheduling policies.');
  end if;

  select * into v_rl from private.consume_rate_limit('clinic_policy_write', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many policy update requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  begin
    select * into v_old from public.clinic_settings cs
    where cs.clinic_id = p_clinic_id for update;
    if not found then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Clinic settings record not found.');
    end if;

    if v_old.policy_version is distinct from p_expected_policy_version then
      return private.rpc_error_response(409, 'STALE_WRITE', 'Clinic appointment policies changed since you loaded this page. Refresh and review the latest policies.');
    end if;

    update public.clinic_settings cs
    set
      allow_patient_self_cancellation = p_allow_patient_self_cancellation,
      allow_patient_self_rescheduling = p_allow_patient_self_rescheduling,
      patient_cancellation_cutoff_minutes = p_patient_cancellation_cutoff_minutes,
      patient_reschedule_cutoff_minutes = p_patient_reschedule_cutoff_minutes,
      max_patient_reschedules_per_appointment = p_max_patient_reschedules_per_appointment,
      policy_version = v_old.policy_version + 1
    where cs.clinic_id = p_clinic_id
    returning * into v_new;

    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, v_user_id, 'clinic.appointment_policies_updated', 'clinic_settings', p_clinic_id::text,
      pg_catalog.jsonb_build_object(
        'old_policy_version', v_old.policy_version,
        'new_policy_version', v_new.policy_version,
        'old_allow_patient_self_cancellation', v_old.allow_patient_self_cancellation,
        'new_allow_patient_self_cancellation', v_new.allow_patient_self_cancellation,
        'old_allow_patient_self_rescheduling', v_old.allow_patient_self_rescheduling,
        'new_allow_patient_self_rescheduling', v_new.allow_patient_self_rescheduling,
        'old_patient_cancellation_cutoff_minutes', v_old.patient_cancellation_cutoff_minutes,
        'new_patient_cancellation_cutoff_minutes', v_new.patient_cancellation_cutoff_minutes,
        'old_patient_reschedule_cutoff_minutes', v_old.patient_reschedule_cutoff_minutes,
        'new_patient_reschedule_cutoff_minutes', v_new.patient_reschedule_cutoff_minutes,
        'old_max_patient_reschedules_per_appointment', v_old.max_patient_reschedules_per_appointment,
        'new_max_patient_reschedules_per_appointment', v_new.max_patient_reschedules_per_appointment
      )
    );

    return private.rpc_success_response(
      'Clinic cancellation and rescheduling policies saved.',
      pg_catalog.jsonb_build_object(
        'clinic_id', v_new.clinic_id,
        'allow_patient_self_cancellation', v_new.allow_patient_self_cancellation,
        'allow_patient_self_rescheduling', v_new.allow_patient_self_rescheduling,
        'patient_cancellation_cutoff_minutes', v_new.patient_cancellation_cutoff_minutes,
        'patient_reschedule_cutoff_minutes', v_new.patient_reschedule_cutoff_minutes,
        'max_patient_reschedules_per_appointment', v_new.max_patient_reschedules_per_appointment,
        'policy_version', v_new.policy_version,
        'updated_at', v_new.updated_at
      )
    );
  exception
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid clinic appointment policy settings.'));
    when sqlstate '40P01' or sqlstate '40001' then
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Policy update conflicted with another update. Please retry.');
  end;
end;
$function$;

revoke all on function private.update_clinic_appointment_policies(
  uuid, boolean, boolean, integer, integer, smallint, integer
) from public, anon, authenticated, service_role;
grant execute on function private.update_clinic_appointment_policies(
  uuid, boolean, boolean, integer, integer, smallint, integer
) to authenticated;

create or replace function public.update_clinic_appointment_policies(
  p_clinic_id uuid,
  p_allow_patient_self_cancellation boolean,
  p_allow_patient_self_rescheduling boolean,
  p_patient_cancellation_cutoff_minutes integer,
  p_patient_reschedule_cutoff_minutes integer,
  p_max_patient_reschedules_per_appointment smallint,
  p_expected_policy_version integer
)
returns jsonb
language sql
set search_path to ''
as $function$
  select private.update_clinic_appointment_policies(
    p_clinic_id,
    p_allow_patient_self_cancellation,
    p_allow_patient_self_rescheduling,
    p_patient_cancellation_cutoff_minutes,
    p_patient_reschedule_cutoff_minutes,
    p_max_patient_reschedules_per_appointment,
    p_expected_policy_version
  );
$function$;

revoke all on function public.update_clinic_appointment_policies(
  uuid, boolean, boolean, integer, integer, smallint, integer
) from public, anon;
grant execute on function public.update_clinic_appointment_policies(
  uuid, boolean, boolean, integer, integer, smallint, integer
) to authenticated;
