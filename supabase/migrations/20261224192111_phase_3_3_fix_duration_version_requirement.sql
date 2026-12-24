-- Phase 3.3 corrective migration: enforce optimistic concurrency when modifying appointment_duration

create or replace function private.update_clinic_doctor_settings(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_consultation_fee numeric,
  p_appointment_duration integer,
  p_online_booking_enabled boolean default false,
  p_expected_schedule_version integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_target_member_id uuid;
  v_rl record;
  v_existing public.clinic_doctors;
  v_updated public.clinic_doctors;
  v_fee numeric(10, 2);
  v_new_schedule_version integer;
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and doctor association identifiers are required.');
  end if;

  if p_expected_schedule_version is not null and p_expected_schedule_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Schedule version must be positive.');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for doctor management.');
  end if;

  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can update doctor practice settings.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('clinic_doctor_manage', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many doctor management updates. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    if coalesce(p_online_booking_enabled, false) is distinct from false then
      raise exception 'Online booking cannot be enabled in the current release'
        using errcode = '22023';
    end if;

    if p_consultation_fee is null
       or p_consultation_fee = 'NaN'::numeric
       or p_consultation_fee = 'Infinity'::numeric
       or p_consultation_fee = '-Infinity'::numeric
       or p_consultation_fee < 0.00
       or p_consultation_fee > 1000000.00
       or p_consultation_fee <> pg_catalog.round(p_consultation_fee, 2) then
      raise exception 'Consultation fee must be a finite amount between 0.00 and 1000000.00 with at most 2 decimal places'
        using errcode = '22023';
    end if;
    v_fee := pg_catalog.round(p_consultation_fee, 2);

    if p_appointment_duration is null or p_appointment_duration not in (10, 15, 20, 30) then
      raise exception 'Appointment duration must be 10, 15, 20, or 30 minutes'
        using errcode = '22023';
    end if;

    -- Lock caller & target clinic_members deterministically by id before clinic_doctors FOR UPDATE
    select cd.clinic_member_id
    into v_target_member_id
    from public.clinic_doctors cd
    where cd.id = p_clinic_doctor_id
      and cd.clinic_id = p_clinic_id;

    if not found or v_target_member_id is null then
      raise exception 'Doctor association not found in this clinic'
        using errcode = 'P0002';
    end if;

    perform cm.id
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.id in (v_owner_member.id, v_target_member_id)
    order by cm.id asc
    for share;

    select *
    into v_existing
    from public.clinic_doctors cd
    where cd.id = p_clinic_doctor_id
      and cd.clinic_id = p_clinic_id
    for update;

    if not found then
      raise exception 'Doctor association not found in this clinic'
        using errcode = 'P0002';
    end if;

    if v_existing.status = 'inactive'::public.clinic_doctor_status then
      raise exception 'Reactivate this doctor association before modifying clinic settings'
        using errcode = 'P0001';
    end if;

    if p_appointment_duration is distinct from v_existing.appointment_duration then
      if p_expected_schedule_version is null then
        return private.rpc_error_response(
          400,
          'VALIDATION_ERROR',
          'Expected schedule version is required when modifying consultation duration.'
        );
      end if;

      if v_existing.schedule_version is distinct from p_expected_schedule_version then
        return private.rpc_error_response(
          409,
          'STALE_WRITE',
          'Schedule configuration changed in another session. Reload before modifying consultation duration.'
        );
      end if;
    elsif p_expected_schedule_version is not null
          and v_existing.schedule_version is distinct from p_expected_schedule_version then
      return private.rpc_error_response(
        409,
        'STALE_WRITE',
        'Doctor configuration was modified in another session. Reload before saving.'
      );
    end if;

    v_new_schedule_version := case
      when p_appointment_duration is distinct from v_existing.appointment_duration
        then v_existing.schedule_version + 1
      else v_existing.schedule_version
    end;

    update public.clinic_doctors cd
    set
      consultation_fee = v_fee,
      appointment_duration = p_appointment_duration,
      schedule_version = v_new_schedule_version
    where cd.id = v_existing.id
    returning * into v_updated;

    if v_existing.consultation_fee is distinct from v_updated.consultation_fee
       or v_existing.appointment_duration is distinct from v_updated.appointment_duration then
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
        'clinic_doctor.settings_updated',
        'clinic_doctor',
        v_updated.id::text,
        pg_catalog.jsonb_build_object(
          'target_user_id', v_updated.user_id,
          'old_fee', v_existing.consultation_fee,
          'new_fee', v_updated.consultation_fee,
          'old_duration', v_existing.appointment_duration,
          'new_duration', v_updated.appointment_duration,
          'old_schedule_version', v_existing.schedule_version,
          'new_schedule_version', v_updated.schedule_version
        )
      );
    end if;

    return private.rpc_success_response(
      'Doctor clinic configuration updated successfully.',
      pg_catalog.jsonb_build_object(
        'id', v_updated.id,
        'clinic_id', v_updated.clinic_id,
        'consultation_fee', v_updated.consultation_fee,
        'appointment_duration', v_updated.appointment_duration,
        'schedule_version', v_updated.schedule_version,
        'online_booking_enabled', v_updated.online_booking_enabled,
        'status', v_updated.status,
        'updated_at', v_updated.updated_at
      )
    );
  exception
    when sqlstate 'P0002' then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Doctor association not found in this clinic.');
    when sqlstate 'P0001' then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Reactivate this doctor association before modifying clinic settings.');
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid clinic doctor settings.'));
  end;
end;
$$;
