create or replace function private.get_online_booking_launch_status()
returns table(global_launch_enabled boolean)
language sql stable security definer set search_path to ''
as $function$
  select private.is_global_online_booking_launch_enabled();
$function$;
revoke all on function private.get_online_booking_launch_status() from public, anon, authenticated;
grant execute on function private.get_online_booking_launch_status() to authenticated;

create or replace function public.get_online_booking_launch_status()
returns table(global_launch_enabled boolean)
language sql stable set search_path to ''
as $function$ select * from private.get_online_booking_launch_status(); $function$;
revoke all on function public.get_online_booking_launch_status() from public, anon;
grant execute on function public.get_online_booking_launch_status() to authenticated;

create or replace function private.associate_doctor_with_clinic(
  p_clinic_id uuid, p_clinic_member_id uuid, p_consultation_fee numeric default 0.00,
  p_appointment_duration integer default null, p_online_booking_enabled boolean default false
)
returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic public.clinics;
  v_clinic_settings public.clinic_settings;
  v_owner_member public.clinic_members;
  v_target_member public.clinic_members;
  v_doctor_profile public.doctor_profiles;
  v_rl record;
  v_fee numeric(10, 2);
  v_duration integer;
  v_online_enabled boolean := coalesce(p_online_booking_enabled, false);
  v_created public.clinic_doctors;
  v_err_msg text;
begin
  if v_user_id is null then return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.'); end if;
  if p_clinic_id is null or p_clinic_member_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and staff member identifiers are required.');
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for doctor management.');
  end if;

  select * into v_owner_member from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id for share;
  if not found or v_owner_member.role is distinct from 'owner'::public.clinic_role or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can associate doctors.');
  end if;

  select * into v_rl from private.consume_rate_limit('clinic_doctor_manage', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many doctor management updates. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  begin
    if p_consultation_fee is null or p_consultation_fee = 'NaN'::numeric or p_consultation_fee = 'Infinity'::numeric
       or p_consultation_fee = '-Infinity'::numeric or p_consultation_fee < 0.00 or p_consultation_fee > 1000000.00
       or p_consultation_fee <> round(p_consultation_fee, 2) then
      raise exception 'Consultation fee must be a finite amount between 0.00 and 1000000.00 with at most 2 decimal places' using errcode = '22023';
    end if;
    v_fee := round(p_consultation_fee, 2);

    select * into v_clinic_settings from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
    v_duration := coalesce(p_appointment_duration, v_clinic_settings.appointment_duration, 15);
    if v_duration not in (10, 15, 20, 30) then
      raise exception 'Appointment duration must be 10, 15, 20, or 30 minutes' using errcode = '22023';
    end if;

    select * into v_target_member from public.clinic_members cm where cm.id = p_clinic_member_id and cm.clinic_id = p_clinic_id for share;
    if not found then raise exception 'Selected staff member does not belong to this clinic' using errcode = '42501'; end if;
    if v_target_member.status is distinct from 'active'::public.clinic_member_status or v_target_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
      raise exception 'Doctor association requires an active owner or doctor membership' using errcode = '40901';
    end if;

    select * into v_doctor_profile from public.doctor_profiles dp where dp.user_id = v_target_member.user_id for share;
    if not found then raise exception 'This staff member must complete their professional doctor profile before being associated' using errcode = 'P0002'; end if;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('clinic_doctor:' || p_clinic_id::text || ':' || v_target_member.user_id::text, 0));
    if exists (select 1 from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and (cd.doctor_profile_id = v_doctor_profile.id or cd.clinic_member_id = v_target_member.id)) then
      raise exception 'This doctor is already associated with the clinic' using errcode = '23505';
    end if;

    insert into public.clinic_doctors (
      clinic_id, doctor_profile_id, clinic_member_id, user_id,
      consultation_fee, appointment_duration, online_booking_enabled, status
    ) values (
      p_clinic_id, v_doctor_profile.id, v_target_member.id, v_target_member.user_id,
      v_fee, v_duration, v_online_enabled, 'active'::public.clinic_doctor_status
    ) returning * into v_created;

    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, v_user_id, 'clinic_doctor.associated', 'clinic_doctor', v_created.id::text,
      pg_catalog.jsonb_build_object(
        'doctor_profile_id', v_created.doctor_profile_id, 'clinic_member_id', v_created.clinic_member_id,
        'target_user_id', v_created.user_id, 'consultation_fee', v_created.consultation_fee,
        'appointment_duration', v_created.appointment_duration,
        'online_booking_enabled', v_created.online_booking_enabled, 'status', v_created.status
      )
    );

    return private.rpc_success_response('Doctor associated with clinic successfully.', pg_catalog.jsonb_build_object(
      'id', v_created.id, 'clinic_id', v_created.clinic_id, 'consultation_fee', v_created.consultation_fee,
      'appointment_duration', v_created.appointment_duration, 'online_booking_enabled', v_created.online_booking_enabled,
      'status', v_created.status, 'created_at', v_created.created_at
    ));
  exception
    when sqlstate '42501' then return private.rpc_error_response(403, 'FORBIDDEN', 'Selected staff member does not belong to this active clinic.');
    when sqlstate '40901' then return private.rpc_error_response(409, 'INVALID_STATE', 'Only active clinic owners or doctors can be associated as practicing doctors.');
    when sqlstate 'P0002' then return private.rpc_error_response(409, 'PROFILE_REQUIRED', 'This staff member must create their own professional doctor profile before clinic association.');
    when sqlstate '23505' then return private.rpc_error_response(409, 'CONFLICT', 'This doctor already has an association in this clinic. Manage status or configuration from their profile.');
    when sqlstate '22023' or sqlstate '23514' or sqlstate 'P0001' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid clinic doctor settings.'));
  end;
end;
$function$;

create or replace function private.update_clinic_doctor_settings(
  p_clinic_id uuid, p_clinic_doctor_id uuid, p_consultation_fee numeric,
  p_appointment_duration integer, p_online_booking_enabled boolean default false,
  p_expected_schedule_version integer default null
)
returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic public.clinics;
  v_owner_id uuid;
  v_owner_member public.clinic_members;
  v_target_member_id uuid;
  v_rl record;
  v_existing public.clinic_doctors;
  v_updated public.clinic_doctors;
  v_fee numeric(10, 2);
  v_online_enabled boolean := coalesce(p_online_booking_enabled, false);
  v_new_schedule_version integer;
  v_future_count integer := 0;
  v_err_msg text;
begin
  if v_user_id is null then return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.'); end if;
  if p_clinic_id is null or p_clinic_doctor_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and doctor association identifiers are required.');
  end if;
  if p_expected_schedule_version is not null and p_expected_schedule_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Schedule version must be positive.');
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for doctor management.');
  end if;

  select cm.id into v_owner_id from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id and cm.role = 'owner'::public.clinic_role and cm.status = 'active'::public.clinic_member_status;
  if not found or v_owner_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can update doctor practice settings.');
  end if;

  select * into v_rl from private.consume_rate_limit('clinic_doctor_manage', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many doctor management updates. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  begin
    if p_consultation_fee is null or p_consultation_fee = 'NaN'::numeric or p_consultation_fee = 'Infinity'::numeric
       or p_consultation_fee = '-Infinity'::numeric or p_consultation_fee < 0.00 or p_consultation_fee > 1000000.00
       or p_consultation_fee <> pg_catalog.round(p_consultation_fee, 2) then
      raise exception 'Consultation fee must be a finite amount between 0.00 and 1000000.00 with at most 2 decimal places' using errcode = '22023';
    end if;
    v_fee := pg_catalog.round(p_consultation_fee, 2);

    if p_appointment_duration is null or p_appointment_duration not in (10, 15, 20, 30) then
      raise exception 'Appointment duration must be 10, 15, 20, or 30 minutes' using errcode = '22023';
    end if;

    select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
    if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for doctor management.');
    end if;

    select cd.clinic_member_id into v_target_member_id from public.clinic_doctors cd where cd.id = p_clinic_doctor_id and cd.clinic_id = p_clinic_id;
    if not found or v_target_member_id is null then raise exception 'Doctor association not found in this clinic' using errcode = 'P0002'; end if;

    perform cm.id from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.id in (v_owner_id, v_target_member_id) order by cm.id asc for share;
    select * into v_owner_member from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.id = v_owner_id;
    if not found or v_owner_member.role is distinct from 'owner'::public.clinic_role or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can update doctor practice settings.');
    end if;

    select * into v_existing from public.clinic_doctors cd where cd.id = p_clinic_doctor_id and cd.clinic_id = p_clinic_id for update;
    if not found then raise exception 'Doctor association not found in this clinic' using errcode = 'P0002'; end if;
    if v_existing.status = 'inactive'::public.clinic_doctor_status then
      raise exception 'Reactivate this doctor association before modifying clinic settings' using errcode = 'P0001';
    end if;

    if p_appointment_duration is distinct from v_existing.appointment_duration then
      if p_expected_schedule_version is null then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Expected schedule version is required when modifying consultation duration.');
      end if;
      if v_existing.schedule_version is distinct from p_expected_schedule_version then
        return private.rpc_error_response(409, 'STALE_WRITE', 'Schedule configuration changed in another session. Reload before modifying consultation duration.');
      end if;
      select count(*)::integer into v_future_count from public.appointments a
      where a.clinic_id = p_clinic_id and a.clinic_doctor_id = v_existing.id
        and a.status in ('scheduled', 'checked_in', 'in_progress') and a.end_at > pg_catalog.clock_timestamp();
      if v_future_count > 0 then
        return private.rpc_error_response(409, 'BOOKED_APPOINTMENTS_CONFLICT', pg_catalog.format('Consultation slot duration cannot change while %s existing future appointment(s) are booked for this doctor.', v_future_count));
      end if;
    elsif p_expected_schedule_version is not null and v_existing.schedule_version is distinct from p_expected_schedule_version then
      return private.rpc_error_response(409, 'STALE_WRITE', 'Doctor configuration was modified in another session. Reload before saving.');
    end if;

    v_new_schedule_version := case when p_appointment_duration is distinct from v_existing.appointment_duration then v_existing.schedule_version + 1 else v_existing.schedule_version end;

    update public.clinic_doctors cd set
      consultation_fee = v_fee,
      appointment_duration = p_appointment_duration,
      online_booking_enabled = v_online_enabled,
      schedule_version = v_new_schedule_version
    where cd.id = v_existing.id returning * into v_updated;

    if v_existing.consultation_fee is distinct from v_updated.consultation_fee
       or v_existing.appointment_duration is distinct from v_updated.appointment_duration
       or v_existing.online_booking_enabled is distinct from v_updated.online_booking_enabled then
      insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
        p_clinic_id, v_user_id, 'clinic_doctor.settings_updated', 'clinic_doctor', v_updated.id::text,
        pg_catalog.jsonb_build_object(
          'target_user_id', v_updated.user_id,
          'old_fee', v_existing.consultation_fee, 'new_fee', v_updated.consultation_fee,
          'old_duration', v_existing.appointment_duration, 'new_duration', v_updated.appointment_duration,
          'old_online_booking_enabled', v_existing.online_booking_enabled, 'new_online_booking_enabled', v_updated.online_booking_enabled,
          'old_schedule_version', v_existing.schedule_version, 'new_schedule_version', v_updated.schedule_version
        )
      );
    end if;

    return private.rpc_success_response('Doctor clinic configuration updated successfully.', pg_catalog.jsonb_build_object(
      'id', v_updated.id, 'clinic_id', v_updated.clinic_id, 'consultation_fee', v_updated.consultation_fee,
      'appointment_duration', v_updated.appointment_duration, 'schedule_version', v_updated.schedule_version,
      'online_booking_enabled', v_updated.online_booking_enabled, 'status', v_updated.status, 'updated_at', v_updated.updated_at
    ));
  exception
    when sqlstate 'P0002' then return private.rpc_error_response(404, 'NOT_FOUND', 'Doctor association not found in this clinic.');
    when sqlstate 'P0001' then return private.rpc_error_response(409, 'INVALID_STATE', 'Reactivate this doctor association before modifying clinic settings.');
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid clinic doctor settings.'));
    when sqlstate '40P01' or sqlstate '40001' then
      return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Doctor configuration update conflicted with another transaction. Please try again.');
  end;
end;
$function$;
