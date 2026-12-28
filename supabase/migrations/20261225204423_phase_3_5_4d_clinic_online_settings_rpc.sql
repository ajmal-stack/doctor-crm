create or replace function private.update_clinic_online_booking_settings(
  p_clinic_id uuid, p_online_booking_enabled boolean,
  p_min_lead_minutes integer default 60, p_max_days integer default 14,
  p_max_active_per_user integer default 3,
  p_public_booking_display_address text default null,
  p_public_booking_contact_phone text default null
)
returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_rl record;
  v_old public.clinic_settings;
  v_new public.clinic_settings;
  v_addr text := nullif(pg_catalog.btrim(coalesce(p_public_booking_display_address, '')), '');
  v_raw_phone text := pg_catalog.btrim(coalesce(p_public_booking_contact_phone, ''));
  v_phone text := null;
  v_err text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;
  if p_clinic_id is null or p_online_booking_enabled is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic identifier and online booking toggle are required.');
  end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verified email is required.');
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for settings changes.');
  end if;

  select * into v_member from public.clinic_members cm
  where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id for share;
  if not found or v_member.role is distinct from 'owner'::public.clinic_role
     or v_member.status is distinct from 'active'::public.clinic_member_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can update clinic online booking settings.');
  end if;

  select * into v_rl from private.consume_rate_limit('clinic_settings_write', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many clinic settings updates. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  begin
    if coalesce(p_min_lead_minutes, 60) not in (0, 15, 30, 60, 120, 240, 1440) then
      raise exception 'Minimum lead time must be 0, 15, 30, 60, 120, 240, or 1440 minutes' using errcode = '22023';
    end if;
    if p_max_days is null or p_max_days < 1 or p_max_days > 30 then
      raise exception 'Advance booking window must be between 1 and 30 calendar days' using errcode = '22023';
    end if;
    if p_max_active_per_user is null or p_max_active_per_user < 1 or p_max_active_per_user > 5 then
      raise exception 'Maximum active online bookings per patient account must be between 1 and 5' using errcode = '22023';
    end if;
    if v_addr is not null and (pg_catalog.char_length(v_addr) < 2 or pg_catalog.char_length(v_addr) > 300 or v_addr ~ E'[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]') then
      raise exception 'Public booking display address must be between 2 and 300 valid characters' using errcode = '22023';
    end if;
    if v_raw_phone <> '' then
      v_phone := private.normalize_indian_phone(v_raw_phone);
      if v_phone is null then
        raise exception 'Enter a valid 10-digit Indian phone number for public reception desk display' using errcode = '22023';
      end if;
    end if;

    select * into v_old from public.clinic_settings cs where cs.clinic_id = p_clinic_id for update;
    if not found then
      raise exception 'Clinic settings record not found' using errcode = 'P0002';
    end if;

    update public.clinic_settings cs set
      online_booking_enabled = p_online_booking_enabled,
      online_booking_min_lead_minutes = p_min_lead_minutes,
      online_booking_max_days = p_max_days,
      online_booking_max_active_per_user = p_max_active_per_user,
      online_booking_verification_mode = 'email_otp'::public.online_verification_mode,
      public_booking_display_address = v_addr,
      public_booking_contact_phone = v_phone
    where cs.clinic_id = p_clinic_id
    returning * into v_new;

    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
    values (
      p_clinic_id, v_user_id, 'clinic.online_booking_settings_updated', 'clinic_settings', p_clinic_id::text,
      pg_catalog.jsonb_build_object(
        'old_online_booking_enabled', v_old.online_booking_enabled,
        'new_online_booking_enabled', v_new.online_booking_enabled,
        'min_lead_minutes', v_new.online_booking_min_lead_minutes,
        'max_days', v_new.online_booking_max_days,
        'max_active_per_user', v_new.online_booking_max_active_per_user,
        'has_public_address', (v_new.public_booking_display_address is not null),
        'has_public_phone', (v_new.public_booking_contact_phone is not null)
      )
    );

    return private.rpc_success_response(
      'Clinic online booking settings saved.',
      pg_catalog.jsonb_build_object(
        'clinic_id', v_new.clinic_id,
        'online_booking_enabled', v_new.online_booking_enabled,
        'online_booking_min_lead_minutes', v_new.online_booking_min_lead_minutes,
        'online_booking_max_days', v_new.online_booking_max_days,
        'online_booking_max_active_per_user', v_new.online_booking_max_active_per_user,
        'online_booking_verification_mode', v_new.online_booking_verification_mode,
        'public_booking_display_address', v_new.public_booking_display_address,
        'public_booking_contact_phone', v_new.public_booking_contact_phone,
        'global_launch_enabled', private.is_global_online_booking_launch_enabled(),
        'updated_at', v_new.updated_at
      )
    );
  exception
    when sqlstate 'P0002' then return private.rpc_error_response(404, 'NOT_FOUND', 'Clinic settings not found.');
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid online booking settings.'));
  end;
end;
$function$;

revoke all on function private.update_clinic_online_booking_settings(uuid, boolean, integer, integer, integer, text, text) from public, anon, authenticated;
grant execute on function private.update_clinic_online_booking_settings(uuid, boolean, integer, integer, integer, text, text) to authenticated;

create or replace function public.update_clinic_online_booking_settings(
  p_clinic_id uuid, p_online_booking_enabled boolean,
  p_min_lead_minutes integer default 60, p_max_days integer default 14,
  p_max_active_per_user integer default 3,
  p_public_booking_display_address text default null,
  p_public_booking_contact_phone text default null
)
returns jsonb language sql set search_path to ''
as $function$
  select private.update_clinic_online_booking_settings(
    p_clinic_id, p_online_booking_enabled, p_min_lead_minutes, p_max_days,
    p_max_active_per_user, p_public_booking_display_address, p_public_booking_contact_phone
  );
$function$;

revoke all on function public.update_clinic_online_booking_settings(uuid, boolean, integer, integer, integer, text, text) from public, anon;
grant execute on function public.update_clinic_online_booking_settings(uuid, boolean, integer, integer, integer, text, text) to authenticated;
