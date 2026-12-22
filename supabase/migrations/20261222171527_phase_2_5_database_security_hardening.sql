-- =============================================================================
-- Phase 2.5 — Core Database Security Hardening Migration
-- Addresses: H-01, M-01, M-04, L-03, L-04, I-01
-- Preserves: all non-QA records, Phase 2.3/2.4 RPC contracts, ON DELETE RESTRICT
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. H-01: Audit Log Integrity and Immutability
-- ---------------------------------------------------------------------------
revoke insert, update, delete, truncate on table public.audit_logs
  from public, anon, authenticated;

drop policy if exists audit_logs_insert_scoped on public.audit_logs;

alter table public.audit_logs
  drop constraint if exists audit_logs_metadata_size_check;

alter table public.audit_logs
  add constraint audit_logs_metadata_size_check
  check (pg_catalog.pg_column_size(metadata) <= 16384);

create or replace function private.prevent_audit_log_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- Block ordinary API roles and unprivileged callers even if table grants change later.
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Audit logs are append-only and cannot be modified or deleted'
      using errcode = '42501';
  end if;

  -- Preserve auth.users -> profiles -> audit_logs(actor_id) ON DELETE SET NULL cascade
  -- triggered by supabase.auth.admin.deleteUser() without allowing arbitrary modifications.
  if current_user = 'supabase_auth_admin' then
    if tg_op = 'UPDATE'
       and old.id is not distinct from new.id
       and old.clinic_id is not distinct from new.clinic_id
       and old.action is not distinct from new.action
       and old.entity_type is not distinct from new.entity_type
       and old.entity_id is not distinct from new.entity_id
       and old.metadata is not distinct from new.metadata
       and old.created_at is not distinct from new.created_at
       and old.actor_id is not null
       and new.actor_id is null then
      return new;
    end if;

    raise exception 'Audit logs are append-only and cannot be modified or deleted'
      using errcode = '42501';
  end if;

  -- Allow only privileged maintenance roles (postgres, service_role, supabase_admin),
  -- including internal RI ON DELETE SET NULL cascades from clinics/profiles maintenance.
  if current_user not in ('postgres', 'service_role', 'supabase_admin') then
    raise exception 'Audit logs are append-only and cannot be modified or deleted'
      using errcode = '42501';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function private.prevent_audit_log_mutation()
  from public, anon, authenticated;

drop trigger if exists prevent_audit_log_mutation on public.audit_logs;
create trigger prevent_audit_log_mutation
  before update or delete on public.audit_logs
  for each row
  execute function private.prevent_audit_log_mutation();

-- ---------------------------------------------------------------------------
-- 2. M-01: Profile Privilege Lockdown, Constraints & Integrity Monitoring
-- ---------------------------------------------------------------------------
revoke insert, update, delete, truncate on table public.profiles
  from public, anon, authenticated;

grant select on table public.profiles to authenticated;
grant update (full_name, phone, avatar_url) on table public.profiles to authenticated;

drop policy if exists profiles_insert_own on public.profiles;

alter table public.profiles
  drop constraint if exists profiles_full_name_check,
  drop constraint if exists profiles_phone_check,
  drop constraint if exists profiles_avatar_url_check;

alter table public.profiles
  add constraint profiles_full_name_check
  check (
    pg_catalog.char_length(pg_catalog.btrim(full_name)) >= 2
    and pg_catalog.char_length(pg_catalog.btrim(full_name)) <= 100
    and full_name !~ E'[\\x01-\\x1F\\x7F]'
  ),
  add constraint profiles_phone_check
  check (
    phone is null
    or (
      pg_catalog.char_length(pg_catalog.btrim(phone)) between 7 and 20
      and pg_catalog.btrim(phone) ~ '^\+?[0-9][0-9\s\-]{5,18}[0-9]$'
    )
  ),
  add constraint profiles_avatar_url_check
  check (
    avatar_url is null
    or (
      pg_catalog.char_length(avatar_url) <= 2048
      and avatar_url = pg_catalog.btrim(avatar_url)
      and avatar_url !~ E'[\\x01-\\x1F\\x7F]'
      and avatar_url ~* E'^https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\\.[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\\s<>"''`\\\\]*)?$'
    )
  );

-- Preserve handle_new_user() behavior while trimming values consistently with TypeScript
-- signup validation so malformed metadata fails constraints atomically with auth.users.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, phone, avatar_url)
  values (
    new.id,
    pg_catalog.btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')),
    nullif(pg_catalog.btrim(coalesce(new.phone, new.raw_user_meta_data ->> 'phone', '')), ''),
    nullif(pg_catalog.btrim(coalesce(new.raw_user_meta_data ->> 'avatar_url', '')), '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create or replace function private.get_user_profile_integrity_summary()
returns table (
  auth_users_count bigint,
  profiles_count bigint,
  missing_profiles_count bigint,
  orphan_profiles_count bigint,
  checked_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_jwt_role text := coalesce((select auth.role()), '');
  v_is_authorized boolean := (
    current_user in ('postgres', 'service_role', 'supabase_admin')
    or v_jwt_role = 'service_role'
    or (v_uid is not null and private.is_platform_admin())
  );
begin
  if not v_is_authorized then
    raise exception 'Platform administrator privileges required'
      using errcode = '42501';
  end if;

  return query
  select
    (select count(*) from auth.users)::bigint as auth_users_count,
    (select count(*) from public.profiles)::bigint as profiles_count,
    (
      select count(*)
      from auth.users u
      where not exists (
        select 1
        from public.profiles p
        where p.id = u.id
      )
    )::bigint as missing_profiles_count,
    (
      select count(*)
      from public.profiles p
      where not exists (
        select 1
        from auth.users u
        where u.id = p.id
      )
    )::bigint as orphan_profiles_count,
    now() as checked_at;
end;
$$;

revoke all on function private.get_user_profile_integrity_summary()
  from public, anon;
grant execute on function private.get_user_profile_integrity_summary()
  to authenticated, service_role;

create or replace function public.get_user_profile_integrity_summary()
returns table (
  auth_users_count bigint,
  profiles_count bigint,
  missing_profiles_count bigint,
  orphan_profiles_count bigint,
  checked_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select * from private.get_user_profile_integrity_summary();
$$;

revoke all on function public.get_user_profile_integrity_summary()
  from public, anon;
grant execute on function public.get_user_profile_integrity_summary()
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. M-04: Clinic & Settings Direct Mutation Lockdown + Validation Constraints
-- ---------------------------------------------------------------------------
revoke insert, update, delete, truncate on table public.clinics
  from public, anon, authenticated;
revoke insert, update, delete, truncate on table public.clinic_settings
  from public, anon, authenticated;

drop policy if exists clinics_update_owner_only on public.clinics;
drop policy if exists clinic_settings_update_owner_only on public.clinic_settings;

create or replace function private.is_reserved_clinic_slug(p_slug text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select lower(pg_catalog.btrim(coalesce(p_slug, ''))) = any (array[
    'admin',
    'api',
    'app',
    'auth',
    'billing',
    'callback',
    'clinic',
    'clinics',
    'confirm',
    'dashboard',
    'doctor',
    'doctors',
    'forgot-password',
    'health',
    'help',
    'invite',
    'login',
    'logout',
    'onboarding',
    'patient',
    'patients',
    'platform',
    'post-auth',
    'privacy',
    'register',
    'reset-password',
    'settings',
    'signup',
    'support',
    'terms',
    'verify-email'
  ]);
$$;

revoke all on function private.is_reserved_clinic_slug(text)
  from public, anon;
grant execute on function private.is_reserved_clinic_slug(text)
  to authenticated, service_role;

alter table public.clinics
  drop constraint if exists clinics_slug_reserved_check,
  drop constraint if exists clinics_phone_check;

alter table public.clinics
  add constraint clinics_slug_reserved_check
  check (
    not (
      lower(slug) = any (array[
        'admin',
        'api',
        'app',
        'auth',
        'billing',
        'callback',
        'clinic',
        'clinics',
        'confirm',
        'dashboard',
        'doctor',
        'doctors',
        'forgot-password',
        'health',
        'help',
        'invite',
        'login',
        'logout',
        'onboarding',
        'patient',
        'patients',
        'platform',
        'post-auth',
        'privacy',
        'register',
        'reset-password',
        'settings',
        'signup',
        'support',
        'terms',
        'verify-email'
      ])
    )
  ),
  add constraint clinics_phone_check
  check (
    phone is null
    or pg_catalog.btrim(phone) ~ '^\+91[1-9][0-9]{9}$'
  );

alter table public.clinic_settings
  drop constraint if exists clinic_settings_logo_url_check;

alter table public.clinic_settings
  add constraint clinic_settings_logo_url_check
  check (
    logo_url is null
    or (
      pg_catalog.char_length(logo_url) <= 2048
      and logo_url = pg_catalog.btrim(logo_url)
      and logo_url !~ E'[\\x01-\\x1F\\x7F]'
      and logo_url ~* E'^https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\\.[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\\s<>"''`\\\\]*)?$'
    )
  );

-- Align slug check and provisioning RPC with reserved slug and phone constraints
create or replace function private.is_clinic_slug_available(p_slug text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_slug text := lower(pg_catalog.btrim(coalesce(p_slug, '')));
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if not private.can_create_clinic() then
    return false;
  end if;

  if v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
     or pg_catalog.char_length(v_slug) < 2
     or pg_catalog.char_length(v_slug) > 80
     or private.is_reserved_clinic_slug(v_slug) then
    return false;
  end if;

  return not exists (
    select 1
    from public.clinics c
    where c.slug = v_slug
  );
end;
$$;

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

  -- Strict parameter validation (reject NULL, reserved slugs, or invalid MVP preferences)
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

  if private.is_reserved_clinic_slug(v_slug) then
    raise exception 'Workspace slug is reserved'
      using errcode = '22023';
  end if;

  if v_phone is not null and v_phone !~ '^\+91[1-9][0-9]{9}$' then
    raise exception 'Invalid clinic phone number'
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

-- ---------------------------------------------------------------------------
-- 4. L-03: Invitation State & Timestamp Consistency (SET NULL compatible)
-- ---------------------------------------------------------------------------
alter table public.clinic_invitations
  drop constraint if exists clinic_invitations_status_timestamps_check;

alter table public.clinic_invitations
  add constraint clinic_invitations_status_timestamps_check
  check (
    (
      status = 'pending'::public.invitation_status
      and accepted_at is null
      and accepted_by is null
      and revoked_at is null
      and revoked_by is null
    )
    or (
      status = 'expired'::public.invitation_status
      and accepted_at is null
      and accepted_by is null
      and revoked_at is null
      and revoked_by is null
    )
    or (
      status = 'accepted'::public.invitation_status
      and accepted_at is not null
      and accepted_at >= created_at
      and revoked_at is null
      and revoked_by is null
    )
    or (
      status = 'revoked'::public.invitation_status
      and revoked_at is not null
      and revoked_at >= created_at
      and accepted_at is null
      and accepted_by is null
    )
  );

-- ---------------------------------------------------------------------------
-- 5. L-04: Future Tenant Integrity Key & Trigger Function Privilege Cleanup
-- ---------------------------------------------------------------------------
alter table public.clinic_members
  drop constraint if exists clinic_members_clinic_id_id_key;

alter table public.clinic_members
  add constraint clinic_members_clinic_id_id_key unique (clinic_id, id);

revoke all on function public.set_updated_at()
  from public, anon;

-- ---------------------------------------------------------------------------
-- 6. I-01: Future Default Privilege Hardening (Migration Role: postgres)
-- ---------------------------------------------------------------------------
alter default privileges for role postgres in schema public
  revoke all on tables from public, anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from public, anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from public, anon, authenticated;

alter default privileges for role postgres in schema private
  revoke all on tables from public, anon, authenticated;
alter default privileges for role postgres in schema private
  revoke all on sequences from public, anon, authenticated;
alter default privileges for role postgres in schema private
  revoke all on functions from public, anon, authenticated;
