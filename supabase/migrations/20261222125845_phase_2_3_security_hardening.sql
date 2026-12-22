-- Phase 2.3 Security Hardening Migration
-- 1. Enforce database-level MVP clinic ownership quota (separate from ordinary staff memberships & initial onboarding eligibility)
-- 2. Revoke direct INSERT on public.clinics from authenticated/anon and protect idempotency metadata columns
-- 3. Add canonical SHA-256 payload hash verification for onboarding idempotency (without fabricating historical hashes)
-- 4. Eliminate forgeable app.clinic_* transaction-local GUCs and add strict temporary MVP CHECK constraints on public.clinic_settings

-- Pre-flight check: abort cleanly if any existing settings row violates MVP constraints
do $$
begin
  if exists (
    select 1
    from public.clinic_settings cs
    where cs.timezone is distinct from 'Asia/Kolkata'
       or cs.currency is distinct from 'INR'
       or cs.appointment_duration not in (10, 15, 20, 30)
       or cs.online_booking_enabled is distinct from false
  ) then
    raise exception 'Aborting Phase 2.3 hardening migration: existing clinic_settings row violates MVP constraints.';
  end if;
end $$;

-- 1. Add nullable canonical request hash column for idempotent replay verification
alter table public.clinics
  add column if not exists onboarding_request_hash text;

alter table public.clinics
  drop constraint if exists clinics_onboarding_request_hash_format_check;

alter table public.clinics
  add constraint clinics_onboarding_request_hash_format_check
  check (
    (onboarding_idempotency_key is null and onboarding_request_hash is null)
    or (
      onboarding_idempotency_key is not null
      and (
        onboarding_request_hash is null
        or onboarding_request_hash ~ '^[0-9a-f]{64}$'
      )
    )
  );

-- 2. Add strict temporary MVP CHECK constraints on public.clinic_settings
-- Note: Temporary MVP constraints (timezone='Asia/Kolkata', currency='INR',
-- appointment_duration in (10,15,20,30), online_booking_enabled=false) can be
-- dropped and relaxed independently in future multi-region / online-booking migrations.
alter table public.clinic_settings
  drop constraint if exists clinic_settings_mvp_timezone_check,
  drop constraint if exists clinic_settings_mvp_currency_check,
  drop constraint if exists clinic_settings_mvp_appointment_duration_check,
  drop constraint if exists clinic_settings_mvp_online_booking_check;

alter table public.clinic_settings
  add constraint clinic_settings_mvp_timezone_check
    check (timezone = 'Asia/Kolkata'),
  add constraint clinic_settings_mvp_currency_check
    check (currency = 'INR'),
  add constraint clinic_settings_mvp_appointment_duration_check
    check (appointment_duration in (10, 15, 20, 30)),
  add constraint clinic_settings_mvp_online_booking_check
    check (online_booking_enabled = false);

-- 3. Harden table privileges across all 7 foundation tables (revoke Supabase default ALL from authenticated/anon/public)
revoke all on table public.profiles from public, anon, authenticated;
grant select, insert, update on table public.profiles to authenticated;
grant all on table public.profiles to service_role;

drop policy if exists "clinics_insert_creator" on public.clinics;
revoke all on table public.clinics from public, anon, authenticated;
grant select on table public.clinics to authenticated;
grant update (name, slug, email, phone, address, city, state, pincode, status)
  on table public.clinics to authenticated;
grant all on table public.clinics to service_role;

revoke all on table public.clinic_members from public, anon, authenticated;
grant select, insert, update, delete on table public.clinic_members to authenticated;
grant all on table public.clinic_members to service_role;

revoke all on table public.platform_admins from public, anon, authenticated;
grant select on table public.platform_admins to authenticated;
grant all on table public.platform_admins to service_role;

revoke all on table public.clinic_invitations from public, anon, authenticated;
grant select, insert, update, delete on table public.clinic_invitations to authenticated;
grant all on table public.clinic_invitations to service_role;

revoke all on table public.clinic_settings from public, anon, authenticated;
grant select on table public.clinic_settings to authenticated;
grant update (timezone, currency, logo_url, appointment_duration, online_booking_enabled)
  on table public.clinic_settings to authenticated;
grant all on table public.clinic_settings to service_role;

revoke all on table public.audit_logs from public, anon, authenticated;
grant select, insert on table public.audit_logs to authenticated;
grant all on table public.audit_logs to service_role;

-- 4. Ownership quota & canonical request hash helpers in unexposed private schema
create or replace function private.max_clinics_per_user(
  p_user_id uuid default null
)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  -- MVP default limit: 1 owned clinic per user.
  -- Future subscription/billing migrations can resolve plan entitlements for p_user_id here.
  select 1;
$$;

revoke all on function private.max_clinics_per_user(uuid) from public, anon, authenticated;
grant execute on function private.max_clinics_per_user(uuid) to service_role;

create or replace function private.owned_clinic_count(p_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  -- Counts only clinic ownership roles so doctor, receptionist, and manager memberships
  -- do not permanently consume clinic ownership quota.
  select count(*)::integer
  from public.clinic_members cm
  where cm.user_id = p_user_id
    and cm.role = 'owner';
$$;

revoke all on function private.owned_clinic_count(uuid) from public, anon, authenticated;
grant execute on function private.owned_clinic_count(uuid) to service_role;

create or replace function private.compute_clinic_onboarding_hash(
  p_name text,
  p_slug text,
  p_email text,
  p_phone text,
  p_address text,
  p_city text,
  p_state text,
  p_pincode text,
  p_timezone text,
  p_currency text,
  p_appointment_duration integer,
  p_online_booking_enabled boolean
)
returns text
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        (pg_catalog.jsonb_build_object(
          'address', nullif(pg_catalog.btrim(coalesce(p_address, '')), ''),
          'appointment_duration', p_appointment_duration,
          'city', nullif(pg_catalog.btrim(coalesce(p_city, '')), ''),
          'currency', upper(coalesce(pg_catalog.btrim(p_currency), '')),
          'email', nullif(lower(pg_catalog.btrim(coalesce(p_email, ''))), ''),
          'name', pg_catalog.btrim(coalesce(p_name, '')),
          'online_booking_enabled', p_online_booking_enabled,
          'phone', nullif(pg_catalog.btrim(coalesce(p_phone, '')), ''),
          'pincode', nullif(pg_catalog.btrim(coalesce(p_pincode, '')), ''),
          'slug', lower(pg_catalog.btrim(coalesce(p_slug, ''))),
          'state', nullif(pg_catalog.btrim(coalesce(p_state, '')), ''),
          'timezone', pg_catalog.btrim(coalesce(p_timezone, ''))
        ))::text,
        'UTF8'
      )
    ),
    'hex'
  );
$$;

revoke all on function private.compute_clinic_onboarding_hash(
  text, text, text, text, text, text, text, text, text, text, integer, boolean
) from public, anon, authenticated;
grant execute on function private.compute_clinic_onboarding_hash(
  text, text, text, text, text, text, text, text, text, text, integer, boolean
) to service_role;

-- 5. Shared BEFORE INSERT trigger guaranteeing concurrency serialization on all remaining clinic creation paths
create or replace function private.handle_before_clinic_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_auth_uid uuid := (select auth.uid());
begin
  if new.created_by is null then
    raise exception 'Clinic creator identity is required'
      using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clinic_create:' || new.created_by::text, 0)
  );

  new.name := pg_catalog.btrim(coalesce(new.name, ''));
  new.slug := lower(pg_catalog.btrim(coalesce(new.slug, '')));
  new.email := nullif(lower(pg_catalog.btrim(coalesce(new.email, ''))), '');
  new.phone := nullif(pg_catalog.btrim(coalesce(new.phone, '')), '');
  new.address := nullif(pg_catalog.btrim(coalesce(new.address, '')), '');
  new.city := nullif(pg_catalog.btrim(coalesce(new.city, '')), '');
  new.state := nullif(pg_catalog.btrim(coalesce(new.state, '')), '');
  new.pincode := nullif(pg_catalog.btrim(coalesce(new.pincode, '')), '');

  if v_auth_uid is not null then
    if new.created_by <> v_auth_uid then
      raise exception 'Clinic creator must match authenticated user'
        using errcode = '42501';
    end if;

    if new.status is distinct from 'active'::public.clinic_status then
      raise exception 'New clinics must be created with active status'
        using errcode = '22023';
    end if;

    if not private.can_create_clinic() then
      raise exception 'Account is not eligible to create a clinic'
        using errcode = '42501';
    end if;

    if private.owned_clinic_count(new.created_by) >= private.max_clinics_per_user(new.created_by) then
      raise exception 'Clinic ownership limit reached for the current plan'
        using errcode = 'P0001';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.handle_before_clinic_insert() from public, anon, authenticated, service_role;

drop trigger if exists before_clinic_insert_guard on public.clinics;
create trigger before_clinic_insert_guard
  before insert on public.clinics
  for each row
  execute function private.handle_before_clinic_insert();

-- 6. Remove forgeable app.clinic_* GUCs from handle_new_clinic(); create safe default settings
create or replace function private.handle_new_clinic()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.clinic_members (clinic_id, user_id, role, status)
  values (new.id, new.created_by, 'owner', 'active');

  insert into public.clinic_settings (
    clinic_id,
    timezone,
    currency,
    appointment_duration,
    online_booking_enabled
  )
  values (
    new.id,
    'Asia/Kolkata',
    'INR',
    15,
    false
  );

  insert into public.audit_logs (
    clinic_id,
    actor_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    new.id,
    new.created_by,
    'clinic.created',
    'clinic',
    new.id::text,
    jsonb_build_object(
      'slug', new.slug,
      'onboarding_mode', 'single_doctor'
    )
  );

  return new;
end;
$$;

revoke all on function private.handle_new_clinic() from public, anon, authenticated, service_role;

-- 7. Single controlled atomic provisioning RPC (SECURITY DEFINER, strict auth + quota + SHA-256 idempotency)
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

revoke all on function public.create_clinic_with_owner(
  text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean
) from public, anon;

grant execute on function public.create_clinic_with_owner(
  text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean
) to authenticated, service_role;
