-- Move privileged SECURITY DEFINER provisioning body into unexposed private schema
-- while keeping public.create_clinic_with_owner(...) as a thin SECURITY INVOKER wrapper
-- matching the project pattern in 20261222115109_harden_slug_check_security_invoker.sql.

create or replace function private.provision_clinic_with_owner(
  p_name text,
  p_slug text,
  p_email text default null,
  p_phone text default null,
  p_address text default null,
  p_city text default null,
  p_state text default null,
  p_pincode text default null,
  p_timezone text default 'Asia/Kolkata',
  p_currency text default 'INR',
  p_appointment_duration integer default 15,
  p_online_booking_enabled boolean default false,
  p_idempotency_key uuid default null,
  p_require_no_existing_clinic boolean default true
)
returns public.clinics
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic_id uuid := gen_random_uuid();
  v_clinic public.clinics;
  v_name text := pg_catalog.btrim(p_name);
  v_slug text := lower(pg_catalog.btrim(p_slug));
  v_email text := nullif(lower(pg_catalog.btrim(coalesce(p_email, ''))), '');
  v_phone text := nullif(pg_catalog.btrim(coalesce(p_phone, '')), '');
  v_address text := nullif(pg_catalog.btrim(coalesce(p_address, '')), '');
  v_city text := nullif(pg_catalog.btrim(coalesce(p_city, '')), '');
  v_state text := nullif(pg_catalog.btrim(coalesce(p_state, '')), '');
  v_pincode text := nullif(pg_catalog.btrim(coalesce(p_pincode, '')), '');
  v_timezone text := pg_catalog.btrim(p_timezone);
  v_currency text := upper(pg_catalog.btrim(p_currency));
  v_request_hash text;
begin
  -- Note: p_require_no_existing_clinic is ignored intentionally; initial onboarding & quota are enforced server-side.
  if v_user_id is null then
    raise exception 'Authentication required to create a clinic'
      using errcode = '42501';
  end if;

  if not private.can_create_clinic() then
    raise exception 'Account is not eligible to create a clinic'
      using errcode = '42501';
  end if;

  -- Serialize all concurrent onboarding requests per authenticated user
  perform pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clinic_create:' || v_user_id::text, 0)
  );

  -- Strict parameter validation (reject NULL or invalid MVP preferences)
  if v_name is null or pg_catalog.char_length(v_name) < 2 or pg_catalog.char_length(v_name) > 160 then
    raise exception 'Invalid clinic name'
      using errcode = '22023';
  end if;

  if v_slug is null
     or v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
     or pg_catalog.char_length(v_slug) < 2
     or pg_catalog.char_length(v_slug) > 80 then
    raise exception 'Invalid clinic workspace slug'
      using errcode = '22023';
  end if;

  if v_timezone is distinct from 'Asia/Kolkata' then
    raise exception 'Unsupported or null clinic timezone'
      using errcode = '22023';
  end if;

  if v_currency is distinct from 'INR' then
    raise exception 'Unsupported or null clinic currency'
      using errcode = '22023';
  end if;

  if p_appointment_duration is null or p_appointment_duration not in (10, 15, 20, 30) then
    raise exception 'Unsupported or null appointment duration'
      using errcode = '22023';
  end if;

  if p_online_booking_enabled is distinct from false then
    raise exception 'Online booking cannot be enabled during MVP onboarding'
      using errcode = '22023';
  end if;

  v_request_hash := private.compute_clinic_onboarding_hash(
    v_name,
    v_slug,
    v_email,
    v_phone,
    v_address,
    v_city,
    v_state,
    v_pincode,
    v_timezone,
    v_currency,
    p_appointment_duration,
    p_online_booking_enabled
  );

  -- Verify idempotent replay BEFORE checking quota so safe network retries still succeed
  if p_idempotency_key is not null then
    select *
    into v_clinic
    from public.clinics c
    where c.created_by = v_user_id
      and c.onboarding_idempotency_key = p_idempotency_key;

    if found then
      if v_clinic.onboarding_request_hash is null then
        raise exception 'Idempotency key cannot be replayed because this historical clinic record has no stored request hash'
          using errcode = '22023';
      end if;

      if v_clinic.onboarding_request_hash is distinct from v_request_hash then
        raise exception 'Idempotency key conflict: request payload differs from the original submission'
          using errcode = '23505';
      end if;

      return v_clinic;
    end if;
  end if;

  -- Enforce ownership quota separately from ordinary clinic memberships
  if private.owned_clinic_count(v_user_id) >= private.max_clinics_per_user(v_user_id) then
    raise exception 'Clinic ownership limit reached for the current plan'
      using errcode = 'P0001';
  end if;

  -- Preserve Phase 2.3 initial onboarding eligibility separately from ownership quota
  if exists (
    select 1
    from public.clinic_members cm
    where cm.user_id = v_user_id
  ) then
    raise exception 'User already belongs to a clinic'
      using errcode = 'P0001';
  end if;

  insert into public.clinics (
    id,
    name,
    slug,
    email,
    phone,
    address,
    city,
    state,
    pincode,
    onboarding_idempotency_key,
    onboarding_request_hash,
    created_by
  )
  values (
    v_clinic_id,
    v_name,
    v_slug,
    v_email,
    v_phone,
    v_address,
    v_city,
    v_state,
    v_pincode,
    p_idempotency_key,
    case
      when p_idempotency_key is not null then v_request_hash
      else null
    end,
    v_user_id
  );

  -- Apply validated preferences in the same atomic transaction; any failure rolls back everything
  update public.clinic_settings cs
  set
    timezone = v_timezone,
    currency = v_currency,
    appointment_duration = p_appointment_duration,
    online_booking_enabled = p_online_booking_enabled
  where cs.clinic_id = v_clinic_id;

  if not found then
    raise exception 'Failed to apply clinic preferences'
      using errcode = 'P0002';
  end if;

  insert into public.audit_logs (
    clinic_id,
    actor_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    v_clinic_id,
    v_user_id,
    'clinic.settings_initialized',
    'clinic_settings',
    v_clinic_id::text,
    jsonb_build_object(
      'timezone', v_timezone,
      'currency', v_currency,
      'appointment_duration', p_appointment_duration,
      'online_booking_enabled', p_online_booking_enabled
    )
  );

  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id;

  return v_clinic;
end;
$$;

revoke all on function private.provision_clinic_with_owner(
  text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean
) from public, anon;

grant execute on function private.provision_clinic_with_owner(
  text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean
) to authenticated, service_role;

create or replace function public.create_clinic_with_owner(
  p_name text,
  p_slug text,
  p_email text default null,
  p_phone text default null,
  p_address text default null,
  p_city text default null,
  p_state text default null,
  p_pincode text default null,
  p_timezone text default 'Asia/Kolkata',
  p_currency text default 'INR',
  p_appointment_duration integer default 15,
  p_online_booking_enabled boolean default false,
  p_idempotency_key uuid default null,
  p_require_no_existing_clinic boolean default true
)
returns public.clinics
language sql
security invoker
set search_path = ''
as $$
  select private.provision_clinic_with_owner(
    p_name,
    p_slug,
    p_email,
    p_phone,
    p_address,
    p_city,
    p_state,
    p_pincode,
    p_timezone,
    p_currency,
    p_appointment_duration,
    p_online_booking_enabled,
    p_idempotency_key,
    p_require_no_existing_clinic
  );
$$;

revoke all on function public.create_clinic_with_owner(
  text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean
) from public, anon;

grant execute on function public.create_clinic_with_owner(
  text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean
) to authenticated, service_role;
