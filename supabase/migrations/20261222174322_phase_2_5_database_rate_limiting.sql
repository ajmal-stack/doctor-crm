-- =============================================================================
-- Phase 2.5 Part 2 — PostgreSQL Rate Limiting & Transaction-Safe RPC Contracts
-- Addresses: H-02 (server-side fixed-window rate limits, outer commit + inner
-- subtransaction business rollback, PostgREST response.status/Retry-After,
-- zero unthrottled legacy overloads).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Internal Rate-Limit Storage & Indexed Bounded Cleanup (private schema)
-- ---------------------------------------------------------------------------
create table if not exists private.rate_limits (
  bucket text not null,
  subject text not null,
  window_start timestamptz not null,
  attempts integer not null check (attempts >= 0),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rate_limits_pkey primary key (bucket, subject, window_start)
);

create index if not exists rate_limits_expires_at_idx
  on private.rate_limits (expires_at);

revoke all on table private.rate_limits
  from public, anon, authenticated;
grant all on table private.rate_limits
  to postgres, service_role;

create or replace function private.cleanup_expired_rate_limits(
  p_grace_interval interval default interval '1 hour',
  p_batch_limit integer default 1000
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_jwt_role text := coalesce(nullif((select auth.role()), ''), '');
  v_role_setting text := coalesce(nullif(pg_catalog.current_setting('role', true), ''), 'none');
  v_is_direct_privileged_session boolean := (
    v_uid is null
    and v_jwt_role = ''
    and v_role_setting in ('none', 'postgres', 'service_role', 'supabase_admin')
    and session_user in ('postgres', 'service_role', 'supabase_admin')
  );
  v_is_service_role boolean := (
    v_jwt_role = 'service_role'
    or v_role_setting = 'service_role'
  );
  v_is_platform_admin boolean := (
    v_uid is not null
    and v_jwt_role = 'authenticated'
    and private.is_platform_admin()
  );
  v_deleted integer := 0;
begin
  if not (v_is_direct_privileged_session or v_is_service_role or v_is_platform_admin) then
    raise exception 'Platform administrator privileges required'
      using errcode = '42501';
  end if;

  with target as (
    select rl.ctid
    from private.rate_limits rl
    where rl.expires_at <= now() - greatest(coalesce(p_grace_interval, interval '1 hour'), interval '0 seconds')
    order by rl.expires_at asc
    limit greatest(1, least(coalesce(p_batch_limit, 1000), 10000))
  )
  delete from private.rate_limits rl
  using target t
  where rl.ctid = t.ctid;

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function private.cleanup_expired_rate_limits(interval, integer)
  from public, anon, authenticated;
grant execute on function private.cleanup_expired_rate_limits(interval, integer)
  to postgres, service_role;

-- ---------------------------------------------------------------------------
-- 2. Server-Controlled Rate-Limit Engine & Response Helpers
-- ---------------------------------------------------------------------------
create or replace function private.consume_rate_limit(
  p_bucket text,
  p_subject text
)
returns table (
  allowed boolean,
  attempts integer,
  limit_value integer,
  retry_after_seconds integer,
  window_reset_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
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
    when 'slug_check' then
      v_limit := 30;
      v_window_seconds := 60;
    when 'clinic_create' then
      v_limit := 10;
      v_window_seconds := 600;
    when 'invite_write' then
      v_limit := 20;
      v_window_seconds := 3600;
    when 'invite_inspect' then
      v_limit := 30;
      v_window_seconds := 600;
    when 'invite_accept' then
      v_limit := 30;
      v_window_seconds := 600;
    when 'staff_revoke' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'staff_role_update' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'staff_status_update' then
      v_limit := 60;
      v_window_seconds := 600;
    else
      raise exception 'Unsupported rate-limit bucket'
        using errcode = '22023';
  end case;

  if v_subject = '' or pg_catalog.char_length(v_subject) > 256 then
    raise exception 'Invalid rate-limit subject'
      using errcode = '22023';
  end if;

  v_epoch := floor(extract(epoch from v_now))::bigint;
  v_window_start := pg_catalog.to_timestamp((v_epoch / v_window_seconds) * v_window_seconds);
  v_expires_at := v_window_start + pg_catalog.make_interval(secs => v_window_seconds);
  v_retry_after := greatest(1, ceil(extract(epoch from (v_expires_at - v_now)))::integer);

  insert into private.rate_limits as rl (
    bucket,
    subject,
    window_start,
    attempts,
    expires_at,
    created_at,
    updated_at
  )
  values (
    p_bucket,
    v_subject,
    v_window_start,
    1,
    v_expires_at,
    v_now,
    v_now
  )
  on conflict (bucket, subject, window_start) do update
  set
    attempts = least(rl.attempts + 1, v_limit + 1),
    updated_at = v_now
  returning rl.attempts into v_attempts;

  -- Bounded opportunistic expiry purge only on ~10% of new window allocations
  if v_attempts = 1 and pg_catalog.random() < 0.1 then
    with stale as (
      select rl.ctid
      from private.rate_limits rl
      where rl.expires_at <= v_now - interval '1 hour'
      order by rl.expires_at asc
      limit 25
    )
    delete from private.rate_limits rl
    using stale s
    where rl.ctid = s.ctid;
  end if;

  return query
  select
    (v_attempts <= v_limit) as allowed,
    v_attempts as attempts,
    v_limit as limit_value,
    case
      when v_attempts <= v_limit then 0
      else v_retry_after
    end as retry_after_seconds,
    v_expires_at as window_reset_at;
end;
$$;

revoke all on function private.consume_rate_limit(text, text)
  from public, anon, authenticated;

create or replace function private.rpc_success_response(
  p_message text,
  p_data jsonb
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'ok', true,
    'status', 200,
    'code', 'OK',
    'message', p_message,
    'retry_after_seconds', null,
    'data', p_data
  );
$$;

revoke all on function private.rpc_success_response(text, jsonb)
  from public, anon, authenticated;

create or replace function private.rpc_error_response(
  p_status integer,
  p_code text,
  p_message text,
  p_retry_after integer default null
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform pg_catalog.set_config('response.status', p_status::text, true);
  if p_retry_after is not null and p_retry_after > 0 then
    perform pg_catalog.set_config(
      'response.headers',
      pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('Retry-After', p_retry_after::text)
      )::text,
      true
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', false,
    'status', p_status,
    'code', p_code,
    'message', p_message,
    'retry_after_seconds', p_retry_after,
    'data', null
  );
end;
$$;

revoke all on function private.rpc_error_response(integer, text, text, integer)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Read-Shaped Throttled RPCs (VOLATILE, Same Return Contracts)
-- ---------------------------------------------------------------------------
create or replace function private.is_clinic_slug_available(p_slug text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_slug text := lower(pg_catalog.btrim(coalesce(p_slug, '')));
  v_rl record;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('slug_check', v_user_id::text);

  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many workspace slug checks. Please wait before trying again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object(
        'status', 429,
        'headers', pg_catalog.json_build_object('Retry-After', v_rl.retry_after_seconds::text)
      )::text;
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

revoke all on function private.is_clinic_slug_available(text)
  from public, anon;
grant execute on function private.is_clinic_slug_available(text)
  to authenticated, service_role;

create or replace function public.check_clinic_slug_available(p_slug text)
returns boolean
language sql
volatile
set search_path = ''
as $$
  select private.is_clinic_slug_available(p_slug);
$$;

revoke all on function public.check_clinic_slug_available(text)
  from public, anon;
grant execute on function public.check_clinic_slug_available(text)
  to authenticated, service_role;

create or replace function private.inspect_clinic_invitation(p_token_hash text)
returns table (
  invitation_state text,
  clinic_name text,
  clinic_slug text,
  role public.clinic_role,
  expires_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_rl record;
  v_auth_email text;
  v_email_confirmed boolean := false;
  v_token_hash text := lower(pg_catalog.btrim(coalesce(p_token_hash, '')));
  v_invite public.clinic_invitations;
  v_clinic public.clinics;
  v_inviter_active boolean := false;
  v_existing_member public.clinic_members;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('invite_inspect', v_user_id::text);

  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many invitation inspection attempts. Please wait before trying again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object(
        'status', 429,
        'headers', pg_catalog.json_build_object('Retry-After', v_rl.retry_after_seconds::text)
      )::text;
  end if;

  select lower(pg_catalog.btrim(coalesce(u.email, ''))), (u.email_confirmed_at is not null)
  into v_auth_email, v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not v_email_confirmed then
    raise exception 'Verified email is required'
      using errcode = '42501';
  end if;

  if v_token_hash !~ '^[0-9a-f]{64}$' then
    return query select 'invalid'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  select *
  into v_invite
  from public.clinic_invitations ci
  where ci.token_hash = v_token_hash;

  if not found then
    return query select 'invalid'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  if v_auth_email is distinct from v_invite.email then
    return query select 'email_mismatch'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  if v_invite.status = 'revoked'::public.invitation_status then
    return query select 'revoked'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  if v_invite.status = 'accepted'::public.invitation_status then
    return query select 'accepted'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  if v_invite.status = 'expired'::public.invitation_status or v_invite.expires_at <= now() then
    return query select 'expired'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = v_invite.clinic_id;

  select exists (
    select 1
    from public.clinic_members cm
    where cm.clinic_id = v_invite.clinic_id
      and cm.user_id = v_invite.invited_by
      and cm.role = 'owner'::public.clinic_role
      and cm.status = 'active'::public.clinic_member_status
  )
  into v_inviter_active;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status or not v_inviter_active then
    return query select 'clinic_unavailable'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    return;
  end if;

  select *
  into v_existing_member
  from public.clinic_members cm
  where cm.clinic_id = v_invite.clinic_id
    and cm.user_id = v_user_id;

  if found then
    if v_existing_member.status = 'active'::public.clinic_member_status then
      return query select 'already_member'::text, v_clinic.name, v_clinic.slug, v_existing_member.role, v_invite.expires_at;
    else
      return query select 'restricted_member'::text, null::text, null::text, null::public.clinic_role, null::timestamptz;
    end if;
    return;
  end if;

  return query select 'valid'::text, v_clinic.name, v_clinic.slug, v_invite.role, v_invite.expires_at;
end;
$$;

revoke all on function private.inspect_clinic_invitation(text)
  from public, anon;
grant execute on function private.inspect_clinic_invitation(text)
  to authenticated, service_role;

create or replace function public.inspect_clinic_invitation(p_token_hash text)
returns table (
  invitation_state text,
  clinic_name text,
  clinic_slug text,
  role public.clinic_role,
  expires_at timestamptz
)
language sql
volatile
set search_path = ''
as $$
  select * from private.inspect_clinic_invitation(p_token_hash);
$$;

revoke all on function public.inspect_clinic_invitation(text)
  from public, anon;
grant execute on function public.inspect_clinic_invitation(text)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Drop Legacy Mutating Signatures Cleanly (Zero Unthrottled Overloads)
-- ---------------------------------------------------------------------------
drop function if exists public.create_clinic_with_owner(text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean);
drop function if exists private.provision_clinic_with_owner(text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean);
drop function if exists public.create_clinic_invitation(uuid, text, public.clinic_role, text, integer);
drop function if exists private.create_clinic_invitation(uuid, text, public.clinic_role, text, integer);
drop function if exists public.revoke_clinic_invitation(uuid);
drop function if exists private.revoke_clinic_invitation(uuid);
drop function if exists public.regenerate_clinic_invitation(uuid, text, integer);
drop function if exists private.regenerate_clinic_invitation(uuid, text, integer);
drop function if exists public.accept_clinic_invitation(text);
drop function if exists private.accept_clinic_invitation(text);
drop function if exists public.update_clinic_member_role(uuid, public.clinic_role);
drop function if exists private.update_clinic_member_role(uuid, public.clinic_role);
drop function if exists public.update_clinic_member_status(uuid, public.clinic_member_status);
drop function if exists private.update_clinic_member_status(uuid, public.clinic_member_status);

-- ---------------------------------------------------------------------------
-- 5. Recreate All 7 Mutating RPCs with Outer Rate-Limit + Inner Subtransaction
-- ---------------------------------------------------------------------------

-- 5a. Clinic Onboarding Provisioning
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
returns jsonb
language plpgsql
volatile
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
  v_rl record;
  v_err_msg text;
  v_err_lower text;
begin
  -- p_require_no_existing_clinic is ignored intentionally; quota/eligibility remain server-enforced.
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required to create a clinic');
  end if;

  -- Check eligibility BEFORE idempotency replay so suspended/unverified accounts never bypass restrictions.
  if not private.can_create_clinic() then
    select * into v_rl from private.consume_rate_limit('clinic_create', v_user_id::text);
    if not v_rl.allowed then
      return private.rpc_error_response(
        429,
        'RATE_LIMITED',
        'Too many clinic creation attempts. Please wait before trying again.',
        v_rl.retry_after_seconds
      );
    end if;
    return private.rpc_error_response(403, 'MEMBERSHIP_RESTRICTED', 'Account is not eligible to create a clinic');
  end if;

  -- Compute deterministic canonical hash; allow identical idempotent retries before consuming quota.
  if p_idempotency_key is not null then
    v_request_hash := private.compute_clinic_onboarding_hash(
      v_name, v_slug, v_email, v_phone, v_address, v_city, v_state, v_pincode,
      v_timezone, v_currency, p_appointment_duration, p_online_booking_enabled
    );

    select *
    into v_clinic
    from public.clinics c
    where c.created_by = v_user_id
      and c.onboarding_idempotency_key = p_idempotency_key;

    if found
       and v_clinic.onboarding_request_hash is not null
       and v_clinic.onboarding_request_hash = v_request_hash then
      return private.rpc_success_response('Clinic workspace retrieved', pg_catalog.to_jsonb(v_clinic));
    end if;
  end if;

  -- Outer transaction: consume rate limit before atomic business subtransaction.
  select * into v_rl from private.consume_rate_limit('clinic_create', v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many clinic creation attempts. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('clinic_create:' || v_user_id::text, 0)
    );

    if v_name is null or pg_catalog.char_length(v_name) < 2 or pg_catalog.char_length(v_name) > 160 then
      raise exception 'Invalid clinic name' using errcode = '22023';
    end if;

    if v_slug is null
       or v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
       or pg_catalog.char_length(v_slug) < 2
       or pg_catalog.char_length(v_slug) > 80 then
      raise exception 'Invalid clinic workspace slug' using errcode = '22023';
    end if;

    if private.is_reserved_clinic_slug(v_slug) then
      raise exception 'Workspace slug is reserved' using errcode = '22023';
    end if;

    if v_phone is not null and v_phone !~ '^\+91[1-9][0-9]{9}$' then
      raise exception 'Invalid clinic phone number' using errcode = '22023';
    end if;

    if v_timezone is distinct from 'Asia/Kolkata' then
      raise exception 'Unsupported or null clinic timezone' using errcode = '22023';
    end if;

    if v_currency is distinct from 'INR' then
      raise exception 'Unsupported or null clinic currency' using errcode = '22023';
    end if;

    if p_appointment_duration is null or p_appointment_duration not in (10, 15, 20, 30) then
      raise exception 'Unsupported or null appointment duration' using errcode = '22023';
    end if;

    if p_online_booking_enabled is distinct from false then
      raise exception 'Online booking cannot be enabled during MVP onboarding' using errcode = '22023';
    end if;

    if v_request_hash is null then
      v_request_hash := private.compute_clinic_onboarding_hash(
        v_name, v_slug, v_email, v_phone, v_address, v_city, v_state, v_pincode,
        v_timezone, v_currency, p_appointment_duration, p_online_booking_enabled
      );
    end if;

    if p_idempotency_key is not null then
      select *
      into v_clinic
      from public.clinics c
      where c.created_by = v_user_id
        and c.onboarding_idempotency_key = p_idempotency_key;

      if found then
        if v_clinic.onboarding_request_hash is null then
          raise exception 'Historical clinic record cannot replay idempotency key' using errcode = '22023';
        end if;
        if v_clinic.onboarding_request_hash is distinct from v_request_hash then
          raise exception 'Idempotency key conflict' using errcode = '23505';
        end if;
        return private.rpc_success_response('Clinic workspace retrieved', pg_catalog.to_jsonb(v_clinic));
      end if;
    end if;

    if private.owned_clinic_count(v_user_id) >= private.max_clinics_per_user(v_user_id) then
      raise exception 'Clinic ownership limit reached' using errcode = 'P0001';
    end if;

    if exists (
      select 1
      from public.clinic_members cm
      where cm.user_id = v_user_id
    ) then
      raise exception 'User already belongs to a clinic' using errcode = 'P0001';
    end if;

    insert into public.clinics (
      id, name, slug, email, phone, address, city, state, pincode,
      onboarding_idempotency_key, onboarding_request_hash, created_by
    )
    values (
      v_clinic_id, v_name, v_slug, v_email, v_phone, v_address, v_city, v_state, v_pincode,
      p_idempotency_key,
      case when p_idempotency_key is not null then v_request_hash else null end,
      v_user_id
    );

    update public.clinic_settings cs
    set
      timezone = v_timezone,
      currency = v_currency,
      appointment_duration = p_appointment_duration,
      online_booking_enabled = p_online_booking_enabled
    where cs.clinic_id = v_clinic_id;

    if not found then
      raise exception 'Failed to apply clinic preferences' using errcode = 'P0002';
    end if;

    insert into public.audit_logs (
      clinic_id, actor_id, action, entity_type, entity_id, metadata
    )
    values (
      v_clinic_id,
      v_user_id,
      'clinic.settings_initialized',
      'clinic_settings',
      v_clinic_id::text,
      pg_catalog.jsonb_build_object(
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

    return private.rpc_success_response('Clinic created successfully', pg_catalog.to_jsonb(v_clinic));
  exception
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%workspace slug is reserved%' or v_err_lower like '%clinics_slug_reserved_check%' then
        return private.rpc_error_response(400, 'RESERVED_SLUG', 'This workspace slug is reserved. Please choose another.');
      elsif v_err_lower like '%idempotency%' then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'This onboarding request cannot reuse the historical submission key.');
      end if;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'One or more clinic details did not meet validation requirements.');
    when sqlstate '23505' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%idempotency%' then
        return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This onboarding submission conflicts with a previous request for the same idempotency key.');
      end if;
      return private.rpc_error_response(409, 'DUPLICATE_SLUG', 'Another clinic is already using that workspace slug. Please choose another.');
    when sqlstate 'P0001' or sqlstate 'P0002' then
      return private.rpc_error_response(409, 'ALREADY_ONBOARDED', 'You have already completed clinic onboarding or reached the current clinic limit.');
    when sqlstate '42501' then
      return private.rpc_error_response(403, 'MEMBERSHIP_RESTRICTED', 'You are not permitted to create a clinic with the current account status.');
    when sqlstate '23503' then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'User profile is required before creating a clinic.');
  end;
end;
$$;

revoke all on function private.provision_clinic_with_owner(text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean)
  from public, anon;
grant execute on function private.provision_clinic_with_owner(text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean)
  to authenticated, service_role;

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
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.provision_clinic_with_owner(
    p_name, p_slug, p_email, p_phone, p_address, p_city, p_state, p_pincode,
    p_timezone, p_currency, p_appointment_duration, p_online_booking_enabled,
    p_idempotency_key, p_require_no_existing_clinic
  );
$$;

revoke all on function public.create_clinic_with_owner(text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean)
  from public, anon;
grant execute on function public.create_clinic_with_owner(text, text, text, text, text, text, text, text, text, text, integer, boolean, uuid, boolean)
  to authenticated, service_role;

-- 5b. Staff Invitation Creation
create or replace function private.create_clinic_invitation(
  p_clinic_id uuid,
  p_email text,
  p_role public.clinic_role,
  p_token_hash text,
  p_expires_in_hours integer default 48
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_rl record;
  v_email text := lower(pg_catalog.btrim(coalesce(p_email, '')));
  v_token_hash text := lower(pg_catalog.btrim(coalesce(p_token_hash, '')));
  v_existing_member public.clinic_members;
  v_invite public.clinic_invitations;
  v_err_msg text;
  v_err_lower text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required');
  end if;

  if p_clinic_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic identifier is required');
  end if;

  if not exists (
    select 1
    from auth.users u
    where u.id = v_user_id
      and u.email_confirmed_at is not null
  ) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verified email is required to invite staff');
  end if;

  -- Verify clinic and active owner authorization BEFORE consuming clinic-scoped bucket.
  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for staff invitations');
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
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can invite staff');
  end if;

  -- Consume clinic-scoped rate limit in outer transaction.
  select *
  into v_rl
  from private.consume_rate_limit('invite_write', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many invitation operations. Please wait before sending another invitation.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    if v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' or pg_catalog.char_length(v_email) > 254 then
      raise exception 'Invalid invitation email address' using errcode = '22023';
    end if;

    if p_role is null or p_role not in ('manager', 'doctor', 'receptionist') then
      raise exception 'Invalid invitation role' using errcode = '22023';
    end if;

    if v_token_hash !~ '^[0-9a-f]{64}$' then
      raise exception 'Invalid invitation token hash' using errcode = '22023';
    end if;

    if p_expires_in_hours is null or p_expires_in_hours < 1 or p_expires_in_hours > 168 then
      raise exception 'Invalid invitation expiration duration' using errcode = '22023';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('invite:' || p_clinic_id::text || ':' || v_email, 0)
    );

    select cm.*
    into v_existing_member
    from auth.users u
    join public.clinic_members cm on cm.user_id = u.id
    where lower(u.email) = v_email
      and cm.clinic_id = p_clinic_id
    for share;

    if found then
      if v_existing_member.status = 'suspended'::public.clinic_member_status then
        raise exception 'suspended membership' using errcode = 'P0001';
      elsif v_existing_member.status = 'inactive'::public.clinic_member_status then
        raise exception 'inactive membership' using errcode = 'P0001';
      else
        raise exception 'already belongs' using errcode = '23505';
      end if;
    end if;

    update public.clinic_invitations ci
    set status = 'expired'::public.invitation_status
    where ci.clinic_id = p_clinic_id
      and lower(ci.email) = v_email
      and ci.status = 'pending'::public.invitation_status
      and ci.expires_at <= now();

    if exists (
      select 1
      from public.clinic_invitations ci
      where ci.clinic_id = p_clinic_id
        and lower(ci.email) = v_email
        and ci.status = 'pending'::public.invitation_status
    ) then
      raise exception 'pending invitation exists' using errcode = '23505';
    end if;

    insert into public.clinic_invitations (
      clinic_id, invited_by, email, role, token_hash, status, expires_at
    )
    values (
      p_clinic_id, v_user_id, v_email, p_role, v_token_hash,
      'pending'::public.invitation_status,
      now() + pg_catalog.make_interval(hours => p_expires_in_hours)
    )
    returning * into v_invite;

    insert into public.audit_logs (
      clinic_id, actor_id, action, entity_type, entity_id, metadata
    )
    values (
      p_clinic_id,
      v_user_id,
      'staff.invited',
      'clinic_invitation',
      v_invite.id::text,
      pg_catalog.jsonb_build_object(
        'invited_email', v_invite.email,
        'role', v_invite.role,
        'expires_at', v_invite.expires_at
      )
    );

    return private.rpc_success_response(
      'Invitation created successfully',
      pg_catalog.jsonb_build_object(
        'id', v_invite.id,
        'clinic_id', v_invite.clinic_id,
        'email', v_invite.email,
        'role', v_invite.role,
        'status', v_invite.status,
        'expires_at', v_invite.expires_at,
        'created_at', v_invite.created_at
      )
    );
  exception
    when sqlstate '22023' or sqlstate '23514' then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Please verify the submitted invitation values and retry.');
    when sqlstate '23505' then
      return private.rpc_error_response(409, 'CONFLICT', 'An active membership or pending invitation already exists for this email in the clinic.');
    when sqlstate 'P0001' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%suspended%' then
        return private.rpc_error_response(403, 'RESTRICTED_MEMBERSHIP', 'This user has a suspended membership in this clinic and cannot be re-invited.');
      end if;
      return private.rpc_error_response(403, 'RESTRICTED_MEMBERSHIP', 'This user holds an inactive membership record in this clinic and cannot be invited automatically.');
    when sqlstate '42501' then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can invite staff.');
    when sqlstate '23503' then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic or inviter profile reference is invalid.');
  end;
end;
$$;

revoke all on function private.create_clinic_invitation(uuid, text, public.clinic_role, text, integer)
  from public, anon;
grant execute on function private.create_clinic_invitation(uuid, text, public.clinic_role, text, integer)
  to authenticated, service_role;

create or replace function public.create_clinic_invitation(
  p_clinic_id uuid,
  p_email text,
  p_role public.clinic_role,
  p_token_hash text,
  p_expires_in_hours integer default 48
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.create_clinic_invitation(p_clinic_id, p_email, p_role, p_token_hash, p_expires_in_hours);
$$;

revoke all on function public.create_clinic_invitation(uuid, text, public.clinic_role, text, integer)
  from public, anon;
grant execute on function public.create_clinic_invitation(uuid, text, public.clinic_role, text, integer)
  to authenticated, service_role;

-- 5c. Staff Invitation Revocation
create or replace function private.revoke_clinic_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic_id uuid;
  v_invite_email text;
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_rl record;
  v_invite public.clinic_invitations;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required');
  end if;

  if p_invitation_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Invitation identifier is required');
  end if;

  select ci.clinic_id, ci.email
  into v_clinic_id, v_invite_email
  from public.clinic_invitations ci
  where ci.id = p_invitation_id;

  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Invitation not found');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable');
  end if;

  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = v_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can revoke invitations');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('staff_revoke', v_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many invitation revocation requests. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('invite:' || v_clinic_id::text || ':' || v_invite_email, 0)
    );

    select *
    into v_invite
    from public.clinic_invitations ci
    where ci.id = p_invitation_id
    for update;

    if not found or v_invite.status is distinct from 'pending'::public.invitation_status then
      raise exception 'Only pending invitations can be revoked' using errcode = 'P0001';
    end if;

    update public.clinic_invitations ci
    set
      status = 'revoked'::public.invitation_status,
      revoked_at = now(),
      revoked_by = v_user_id
    where ci.id = v_invite.id
    returning * into v_invite;

    insert into public.audit_logs (
      clinic_id, actor_id, action, entity_type, entity_id, metadata
    )
    values (
      v_clinic_id,
      v_user_id,
      'staff.invitation_revoked',
      'clinic_invitation',
      v_invite.id::text,
      pg_catalog.jsonb_build_object(
        'invited_email', v_invite.email,
        'role', v_invite.role,
        'previous_status', 'pending'
      )
    );

    return private.rpc_success_response(
      'Invitation revoked successfully',
      pg_catalog.jsonb_build_object(
        'id', v_invite.id,
        'clinic_id', v_invite.clinic_id,
        'email', v_invite.email,
        'role', v_invite.role,
        'status', v_invite.status,
        'revoked_at', v_invite.revoked_at
      )
    );
  exception
    when sqlstate 'P0001' or sqlstate 'P0002' then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Only pending invitations can be revoked.');
    when sqlstate '22023' or sqlstate '23514' then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Invalid invitation state transition.');
    when sqlstate '42501' then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can revoke invitations.');
  end;
end;
$$;

revoke all on function private.revoke_clinic_invitation(uuid)
  from public, anon;
grant execute on function private.revoke_clinic_invitation(uuid)
  to authenticated, service_role;

create or replace function public.revoke_clinic_invitation(p_invitation_id uuid)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.revoke_clinic_invitation(p_invitation_id);
$$;

revoke all on function public.revoke_clinic_invitation(uuid)
  from public, anon;
grant execute on function public.revoke_clinic_invitation(uuid)
  to authenticated, service_role;

-- 5d. Staff Invitation Regeneration
create or replace function private.regenerate_clinic_invitation(
  p_invitation_id uuid,
  p_new_token_hash text,
  p_expires_in_hours integer default 48
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_token_hash text := lower(pg_catalog.btrim(coalesce(p_new_token_hash, '')));
  v_clinic_id uuid;
  v_invite_email text;
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_rl record;
  v_old_invite public.clinic_invitations;
  v_new_invite public.clinic_invitations;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required');
  end if;

  if p_invitation_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Invitation identifier is required');
  end if;

  select ci.clinic_id, ci.email
  into v_clinic_id, v_invite_email
  from public.clinic_invitations ci
  where ci.id = p_invitation_id;

  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Invitation not found');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable');
  end if;

  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = v_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can regenerate invitations');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('invite_write', v_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many invitation operations. Please wait before regenerating another link.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    if v_token_hash !~ '^[0-9a-f]{64}$' then
      raise exception 'Invalid replacement token hash' using errcode = '22023';
    end if;

    if p_expires_in_hours is null or p_expires_in_hours < 1 or p_expires_in_hours > 168 then
      raise exception 'Invitation expiration must be between 1 and 168 hours' using errcode = '22023';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('invite:' || v_clinic_id::text || ':' || v_invite_email, 0)
    );

    if exists (
      select 1
      from auth.users u
      join public.clinic_members cm on cm.user_id = u.id
      where lower(u.email) = v_invite_email
        and cm.clinic_id = v_clinic_id
    ) then
      raise exception 'Cannot regenerate invitation because user has membership record' using errcode = 'P0001';
    end if;

    select *
    into v_old_invite
    from public.clinic_invitations ci
    where ci.id = p_invitation_id
    for update;

    if not found or v_old_invite.status is distinct from 'pending'::public.invitation_status then
      raise exception 'Only pending invitations can be regenerated' using errcode = 'P0001';
    end if;

    if v_old_invite.role not in ('manager', 'doctor', 'receptionist') then
      raise exception 'Invalid invitation role' using errcode = '22023';
    end if;

    update public.clinic_invitations ci
    set
      status = 'revoked'::public.invitation_status,
      revoked_at = now(),
      revoked_by = v_user_id
    where ci.id = v_old_invite.id;

    insert into public.clinic_invitations (
      clinic_id, invited_by, email, role, token_hash, status, expires_at
    )
    values (
      v_clinic_id, v_user_id, v_old_invite.email, v_old_invite.role, v_token_hash,
      'pending'::public.invitation_status,
      now() + pg_catalog.make_interval(hours => p_expires_in_hours)
    )
    returning * into v_new_invite;

    insert into public.audit_logs (
      clinic_id, actor_id, action, entity_type, entity_id, metadata
    )
    values (
      v_clinic_id,
      v_user_id,
      'staff.invitation_regenerated',
      'clinic_invitation',
      v_new_invite.id::text,
      pg_catalog.jsonb_build_object(
        'previous_invitation_id', v_old_invite.id,
        'new_invitation_id', v_new_invite.id,
        'invited_email', v_new_invite.email,
        'role', v_new_invite.role,
        'expires_at', v_new_invite.expires_at
      )
    );

    return private.rpc_success_response(
      'Invitation regenerated successfully',
      pg_catalog.jsonb_build_object(
        'id', v_new_invite.id,
        'clinic_id', v_new_invite.clinic_id,
        'email', v_new_invite.email,
        'role', v_new_invite.role,
        'status', v_new_invite.status,
        'expires_at', v_new_invite.expires_at,
        'created_at', v_new_invite.created_at
      )
    );
  exception
    when sqlstate '22023' or sqlstate '23514' then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Please verify the invitation regeneration parameters and retry.');
    when sqlstate '23505' then
      return private.rpc_error_response(409, 'CONFLICT', 'A conflicting invitation already exists.');
    when sqlstate 'P0001' or sqlstate 'P0002' then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Only pending invitations without existing memberships can be regenerated.');
    when sqlstate '42501' then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can regenerate invitations.');
  end;
end;
$$;

revoke all on function private.regenerate_clinic_invitation(uuid, text, integer)
  from public, anon;
grant execute on function private.regenerate_clinic_invitation(uuid, text, integer)
  to authenticated, service_role;

create or replace function public.regenerate_clinic_invitation(
  p_invitation_id uuid,
  p_new_token_hash text,
  p_expires_in_hours integer default 48
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.regenerate_clinic_invitation(p_invitation_id, p_new_token_hash, p_expires_in_hours);
$$;

revoke all on function public.regenerate_clinic_invitation(uuid, text, integer)
  from public, anon;
grant execute on function public.regenerate_clinic_invitation(uuid, text, integer)
  to authenticated, service_role;

-- 5e. Invitation Acceptance (Separate bucket from inspection)
create or replace function private.accept_clinic_invitation(p_token_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_rl record;
  v_auth_email text;
  v_email_confirmed boolean := false;
  v_token_hash text := lower(pg_catalog.btrim(coalesce(p_token_hash, '')));
  v_invite_id uuid;
  v_clinic_id uuid;
  v_invite_email text;
  v_clinic public.clinics;
  v_inviter_member public.clinic_members;
  v_invite public.clinic_invitations;
  v_existing_member public.clinic_members;
  v_new_member public.clinic_members;
  v_err_msg text;
  v_err_lower text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required to accept an invitation');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('invite_accept', v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many invitation acceptance attempts. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    select lower(pg_catalog.btrim(coalesce(u.email, ''))), (u.email_confirmed_at is not null)
    into v_auth_email, v_email_confirmed
    from auth.users u
    where u.id = v_user_id;

    if not found or not v_email_confirmed or v_auth_email = '' then
      raise exception 'Verified email is required to accept an invitation' using errcode = '42501';
    end if;

    if not exists (select 1 from public.profiles p where p.id = v_user_id) then
      raise exception 'User profile must exist before accepting an invitation' using errcode = '23503';
    end if;

    if v_token_hash !~ '^[0-9a-f]{64}$' then
      raise exception 'Invitation link is invalid' using errcode = '22023';
    end if;

    select ci.id, ci.clinic_id, ci.email
    into v_invite_id, v_clinic_id, v_invite_email
    from public.clinic_invitations ci
    where ci.token_hash = v_token_hash;

    if not found then
      raise exception 'Invitation link is invalid or unavailable' using errcode = 'P0002';
    end if;

    -- Lock order Level 1: clinics FOR SHARE
    select *
    into v_clinic
    from public.clinics c
    where c.id = v_clinic_id
    for share;

    if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
      raise exception 'This clinic is not currently active' using errcode = '42501';
    end if;

    -- Lock order Level 2: per-(clinic, email) advisory lock
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('invite:' || v_clinic_id::text || ':' || v_invite_email, 0)
    );

    -- Lock order Level 3: lock inviter membership FOR SHARE
    select *
    into v_inviter_member
    from public.clinic_members cm
    where cm.clinic_id = v_clinic_id
      and cm.user_id = (
        select ci.invited_by
        from public.clinic_invitations ci
        where ci.id = v_invite_id
      )
    for share;

    -- Lock order Level 4: lock invitation row FOR UPDATE
    select *
    into v_invite
    from public.clinic_invitations ci
    where ci.id = v_invite_id
    for update;

    if not found then
      raise exception 'Invitation link is invalid or unavailable' using errcode = 'P0002';
    end if;

    if v_auth_email is distinct from v_invite.email then
      raise exception 'Your signed-in email address does not match this invitation' using errcode = '42501';
    end if;

    if v_invite.status = 'revoked'::public.invitation_status then
      raise exception 'This invitation has been revoked' using errcode = 'P0001';
    end if;

    if v_invite.status = 'accepted'::public.invitation_status then
      raise exception 'This invitation has already been accepted' using errcode = 'P0001';
    end if;

    if v_invite.status = 'expired'::public.invitation_status or v_invite.expires_at <= now() then
      raise exception 'This invitation has expired' using errcode = 'P0001';
    end if;

    if v_inviter_member.id is null
       or v_inviter_member.role is distinct from 'owner'::public.clinic_role
       or v_inviter_member.status is distinct from 'active'::public.clinic_member_status then
      raise exception 'This invitation is no longer valid because the inviting clinic owner is not active' using errcode = '42501';
    end if;

    if v_invite.role not in ('manager', 'doctor', 'receptionist') then
      raise exception 'Invalid invitation role' using errcode = '22023';
    end if;

    select *
    into v_existing_member
    from public.clinic_members cm
    where cm.clinic_id = v_clinic_id
      and cm.user_id = v_user_id
    for update;

    if found then
      if v_existing_member.status = 'suspended'::public.clinic_member_status then
        raise exception 'Suspended memberships cannot be reactivated through an invitation' using errcode = '42501';
      elsif v_existing_member.status = 'inactive'::public.clinic_member_status then
        raise exception 'Deactivated memberships cannot be automatically reactivated through an invitation' using errcode = '42501';
      else
        raise exception 'You are already an active member of this clinic' using errcode = '23505';
      end if;
    end if;

    insert into public.clinic_members (
      clinic_id, user_id, role, status
    )
    values (
      v_clinic_id, v_user_id, v_invite.role, 'active'::public.clinic_member_status
    )
    returning * into v_new_member;

    update public.clinic_invitations ci
    set
      status = 'accepted'::public.invitation_status,
      accepted_at = now(),
      accepted_by = v_user_id
    where ci.id = v_invite.id;

    insert into public.audit_logs (
      clinic_id, actor_id, action, entity_type, entity_id, metadata
    )
    values (
      v_clinic_id,
      v_user_id,
      'staff.invitation_accepted',
      'clinic_member',
      v_new_member.id::text,
      pg_catalog.jsonb_build_object(
        'invitation_id', v_invite.id,
        'role', v_new_member.role
      )
    );

    return private.rpc_success_response(
      'Invitation accepted successfully',
      pg_catalog.jsonb_build_object(
        'membership_id', v_new_member.id,
        'clinic_id', v_clinic.id,
        'clinic_name', v_clinic.name,
        'clinic_slug', v_clinic.slug,
        'role', v_new_member.role,
        'status', v_new_member.status
      )
    );
  exception
    when sqlstate '22023' or sqlstate '23514' or sqlstate '23503' then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'This invitation token or user profile is invalid.');
    when sqlstate '23505' then
      return private.rpc_error_response(409, 'CONFLICT', 'You are already an active member of this clinic.');
    when sqlstate '42501' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%does not match%' then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Your signed-in email address does not match this invitation.');
      elsif v_err_lower like '%suspended%' then
        return private.rpc_error_response(403, 'RESTRICTED_MEMBERSHIP', 'Suspended memberships cannot be reactivated through an invitation.');
      elsif v_err_lower like '%deactivated%' then
        return private.rpc_error_response(403, 'RESTRICTED_MEMBERSHIP', 'Deactivated memberships cannot be automatically reactivated through an invitation.');
      elsif v_err_lower like '%verified email%' then
        return private.rpc_error_response(403, 'FORBIDDEN', 'A verified email address is required to accept an invitation.');
      elsif v_err_lower like '%inviting clinic owner%' then
        return private.rpc_error_response(403, 'FORBIDDEN', 'This invitation is no longer valid because the inviting clinic owner is not active.');
      elsif v_err_lower like '%not currently active%' then
        return private.rpc_error_response(403, 'FORBIDDEN', 'This clinic is not currently active.');
      end if;
      return private.rpc_error_response(403, 'FORBIDDEN', 'You are not authorized to accept this invitation.');
    when sqlstate 'P0001' or sqlstate 'P0002' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%revoked%' then
        return private.rpc_error_response(409, 'INVALID_STATE', 'This invitation has been revoked.');
      elsif v_err_lower like '%already been accepted%' then
        return private.rpc_error_response(409, 'INVALID_STATE', 'This invitation has already been accepted.');
      elsif v_err_lower like '%expired%' then
        return private.rpc_error_response(409, 'INVALID_STATE', 'This invitation has expired.');
      end if;
      return private.rpc_error_response(400, 'INVALID_STATE', 'Invitation link is invalid or unavailable.');
  end;
end;
$$;

revoke all on function private.accept_clinic_invitation(text)
  from public, anon;
grant execute on function private.accept_clinic_invitation(text)
  to authenticated, service_role;

create or replace function public.accept_clinic_invitation(p_token_hash text)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.accept_clinic_invitation(p_token_hash);
$$;

revoke all on function public.accept_clinic_invitation(text)
  from public, anon;
grant execute on function public.accept_clinic_invitation(text)
  to authenticated, service_role;

-- 5f. Staff Role Management
create or replace function private.update_clinic_member_role(
  p_membership_id uuid,
  p_new_role public.clinic_role
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic_id uuid;
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_rl record;
  v_target public.clinic_members;
  v_old_role public.clinic_role;
  v_err_msg text;
  v_err_lower text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required');
  end if;

  if p_membership_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Membership identifier is required');
  end if;

  select cm.clinic_id
  into v_clinic_id
  from public.clinic_members cm
  where cm.id = p_membership_id;

  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Staff membership not found');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for membership management');
  end if;

  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = v_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can change staff roles');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('staff_role_update', v_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many role update requests. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    if p_new_role is null or p_new_role not in ('manager', 'doctor', 'receptionist') then
      raise exception 'Staff role updates cannot assign the owner role' using errcode = '22023';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('clinic_owners:' || v_clinic_id::text, 0)
    );

    select *
    into v_target
    from public.clinic_members cm
    where cm.id = p_membership_id
      and cm.clinic_id = v_clinic_id
    for update;

    if not found then
      raise exception 'Staff membership not found' using errcode = '42501';
    end if;

    if v_target.user_id = v_user_id then
      raise exception 'You cannot change your own clinic role' using errcode = '42501';
    end if;

    if v_target.role = 'owner'::public.clinic_role then
      raise exception 'Clinic owner roles cannot be modified through staff management' using errcode = '42501';
    end if;

    if v_target.status is distinct from 'active'::public.clinic_member_status then
      raise exception 'Only active staff memberships can have their role updated' using errcode = 'P0001';
    end if;

    if v_target.role = p_new_role then
      raise exception 'Staff member already holds the selected role' using errcode = '22023';
    end if;

    v_old_role := v_target.role;

    update public.clinic_members cm
    set role = p_new_role
    where cm.id = v_target.id
    returning * into v_target;

    insert into public.audit_logs (
      clinic_id, actor_id, action, entity_type, entity_id, metadata
    )
    values (
      v_clinic_id,
      v_user_id,
      'staff.role_updated',
      'clinic_member',
      v_target.id::text,
      pg_catalog.jsonb_build_object(
        'target_user_id', v_target.user_id,
        'old_role', v_old_role,
        'new_role', v_target.role
      )
    );

    return private.rpc_success_response(
      'Staff role updated successfully',
      pg_catalog.jsonb_build_object(
        'id', v_target.id,
        'clinic_id', v_target.clinic_id,
        'user_id', v_target.user_id,
        'role', v_target.role,
        'status', v_target.status,
        'updated_at', v_target.updated_at
      )
    );
  exception
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%already holds%' then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'This staff member already holds the selected role.');
      elsif v_err_lower like '%owner role%' then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Staff role updates cannot assign the owner role.');
      end if;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Please select a valid role and retry.');
    when sqlstate '42501' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%own clinic role%' then
        return private.rpc_error_response(403, 'FORBIDDEN', 'You cannot change your own clinic role.');
      elsif v_err_lower like '%owner roles%' then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic owner roles cannot be modified through staff management.');
      end if;
      return private.rpc_error_response(403, 'FORBIDDEN', 'You are not authorized to modify this membership.');
    when sqlstate 'P0001' or sqlstate 'P0002' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%at least one active owner%' then
        return private.rpc_error_response(409, 'INVALID_STATE', 'A clinic must retain at least one active owner.');
      end if;
      return private.rpc_error_response(409, 'INVALID_STATE', 'Only active staff memberships can have their role updated.');
  end;
end;
$$;

revoke all on function private.update_clinic_member_role(uuid, public.clinic_role)
  from public, anon;
grant execute on function private.update_clinic_member_role(uuid, public.clinic_role)
  to authenticated, service_role;

create or replace function public.update_clinic_member_role(
  p_membership_id uuid,
  p_new_role public.clinic_role
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.update_clinic_member_role(p_membership_id, p_new_role);
$$;

revoke all on function public.update_clinic_member_role(uuid, public.clinic_role)
  from public, anon;
grant execute on function public.update_clinic_member_role(uuid, public.clinic_role)
  to authenticated, service_role;

-- 5g. Staff Membership Status Management
create or replace function private.update_clinic_member_status(
  p_membership_id uuid,
  p_new_status public.clinic_member_status
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic_id uuid;
  v_clinic public.clinics;
  v_owner_member public.clinic_members;
  v_rl record;
  v_target public.clinic_members;
  v_old_status public.clinic_member_status;
  v_audit_action text;
  v_err_msg text;
  v_err_lower text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required');
  end if;

  if p_membership_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Membership identifier is required');
  end if;

  select cm.clinic_id
  into v_clinic_id
  from public.clinic_members cm
  where cm.id = p_membership_id;

  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Staff membership not found');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = v_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for membership management');
  end if;

  select *
  into v_owner_member
  from public.clinic_members cm
  where cm.clinic_id = v_clinic_id
    and cm.user_id = v_user_id
  for share;

  if not found
     or v_owner_member.role is distinct from 'owner'::public.clinic_role
     or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can change staff membership statuses');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('staff_status_update', v_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many membership status updates. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    if p_new_status is null then
      raise exception 'Membership status is required' using errcode = '22023';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('clinic_owners:' || v_clinic_id::text, 0)
    );

    select *
    into v_target
    from public.clinic_members cm
    where cm.id = p_membership_id
      and cm.clinic_id = v_clinic_id
    for update;

    if not found then
      raise exception 'Staff membership not found' using errcode = '42501';
    end if;

    if v_target.user_id = v_user_id then
      raise exception 'You cannot change your own clinic membership status' using errcode = '42501';
    end if;

    if v_target.role = 'owner'::public.clinic_role then
      raise exception 'Clinic owner memberships cannot be modified or removed through staff management' using errcode = '42501';
    end if;

    v_old_status := v_target.status;

    if v_old_status = p_new_status then
      raise exception 'Staff member already has the selected membership status' using errcode = '22023';
    end if;

    if v_old_status = 'inactive'::public.clinic_member_status then
      raise exception 'Deactivated memberships cannot be restored in the current workflow' using errcode = 'P0001';
    end if;

    if v_old_status = 'active'::public.clinic_member_status and p_new_status = 'suspended'::public.clinic_member_status then
      v_audit_action := 'staff.suspended';
    elsif v_old_status = 'suspended'::public.clinic_member_status and p_new_status = 'active'::public.clinic_member_status then
      v_audit_action := 'staff.reactivated';
    elsif p_new_status = 'inactive'::public.clinic_member_status then
      v_audit_action := 'staff.deactivated';
    else
      raise exception 'Unsupported membership status transition' using errcode = '22023';
    end if;

    update public.clinic_members cm
    set status = p_new_status
    where cm.id = v_target.id
    returning * into v_target;

    insert into public.audit_logs (
      clinic_id, actor_id, action, entity_type, entity_id, metadata
    )
    values (
      v_clinic_id,
      v_user_id,
      v_audit_action,
      'clinic_member',
      v_target.id::text,
      pg_catalog.jsonb_build_object(
        'target_user_id', v_target.user_id,
        'role', v_target.role,
        'old_status', v_old_status,
        'new_status', v_target.status
      )
    );

    return private.rpc_success_response(
      'Staff membership status updated successfully',
      pg_catalog.jsonb_build_object(
        'id', v_target.id,
        'clinic_id', v_target.clinic_id,
        'user_id', v_target.user_id,
        'role', v_target.role,
        'status', v_target.status,
        'updated_at', v_target.updated_at
      )
    );
  exception
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%already has the selected%' then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'This staff member already has the selected membership status.');
      end if;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Unsupported membership status transition.');
    when sqlstate '42501' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%own clinic membership status%' then
        return private.rpc_error_response(403, 'FORBIDDEN', 'You cannot change your own clinic membership status.');
      elsif v_err_lower like '%owner memberships%' then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic owner memberships cannot be modified or removed through staff management.');
      end if;
      return private.rpc_error_response(403, 'FORBIDDEN', 'You are not authorized to change this membership status.');
    when sqlstate 'P0001' or sqlstate 'P0002' then
      get stacked diagnostics v_err_msg = message_text;
      v_err_lower := lower(coalesce(v_err_msg, ''));
      if v_err_lower like '%at least one active owner%' then
        return private.rpc_error_response(409, 'INVALID_STATE', 'A clinic must retain at least one active owner.');
      end if;
      return private.rpc_error_response(409, 'INVALID_STATE', 'Deactivated memberships cannot be restored in the current workflow.');
  end;
end;
$$;

revoke all on function private.update_clinic_member_status(uuid, public.clinic_member_status)
  from public, anon;
grant execute on function private.update_clinic_member_status(uuid, public.clinic_member_status)
  to authenticated, service_role;

create or replace function public.update_clinic_member_status(
  p_membership_id uuid,
  p_new_status public.clinic_member_status
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.update_clinic_member_status(p_membership_id, p_new_status);
$$;

revoke all on function public.update_clinic_member_status(uuid, public.clinic_member_status)
  from public, anon;
grant execute on function public.update_clinic_member_status(uuid, public.clinic_member_status)
  to authenticated, service_role;
