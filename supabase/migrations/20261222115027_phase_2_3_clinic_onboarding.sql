-- Phase 2.3: Atomic clinic onboarding preferences, idempotency, and suspension guards

-- 1. Add onboarding idempotency key to clinics (preserves future multi-clinic ownership)
alter table public.clinics
  add column if not exists onboarding_idempotency_key uuid;

create unique index if not exists clinics_created_by_idempotency_uidx
  on public.clinics (created_by, onboarding_idempotency_key)
  where onboarding_idempotency_key is not null;

-- 2. Allow authenticated users to inspect their own membership status (including inactive/suspended)
drop policy if exists "clinic_members_select_same_clinic_or_admin" on public.clinic_members;
create policy "clinic_members_select_same_clinic_or_admin"
  on public.clinic_members for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    or private.is_clinic_member(clinic_id)
    or private.is_platform_admin()
  );

-- 3. Eligibility helper preventing unverified accounts or suspended/inactive members from creating clinics
create or replace function private.can_create_clinic()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select auth.uid()) is not null
    and exists (
      select 1
      from auth.users u
      join public.profiles p on p.id = u.id
      where u.id = (select auth.uid())
        and u.email_confirmed_at is not null
    )
    and not exists (
      select 1
      from public.clinic_members cm
      join public.clinics c on c.id = cm.clinic_id
      where cm.user_id = (select auth.uid())
        and (
          cm.status in ('inactive', 'suspended')
          or c.status in ('inactive', 'suspended')
        )
    );
$$;

revoke all on function private.can_create_clinic() from public, anon;
grant execute on function private.can_create_clinic() to authenticated, service_role;

-- Enforce eligibility check on direct INSERT into public.clinics as well
drop policy if exists "clinics_insert_creator" on public.clinics;
create policy "clinics_insert_creator"
  on public.clinics for insert
  to authenticated
  with check (
    (select auth.uid()) = created_by
    and status = 'active'
    and private.can_create_clinic()
  );

-- 4. Update atomic AFTER INSERT clinic trigger to honor transaction-local preference settings
create or replace function private.handle_new_clinic()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_timezone text := coalesce(
    nullif(trim(current_setting('app.clinic_timezone', true)), ''),
    'Asia/Kolkata'
  );
  v_currency text := upper(coalesce(
    nullif(trim(current_setting('app.clinic_currency', true)), ''),
    'INR'
  ));
  v_duration_text text := nullif(trim(current_setting('app.clinic_appointment_duration', true)), '');
  v_duration integer := coalesce(v_duration_text::integer, 15);
  v_online_booking text := nullif(trim(current_setting('app.clinic_online_booking_enabled', true)), '');
  v_online_booking_enabled boolean := coalesce(v_online_booking::boolean, false);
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
    v_timezone,
    v_currency,
    v_duration,
    v_online_booking_enabled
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
      'timezone', v_timezone,
      'currency', v_currency,
      'appointment_duration', v_duration,
      'online_booking_enabled', v_online_booking_enabled,
      'onboarding_mode', 'single_doctor'
    )
  );

  return new;
end;
$$;

revoke all on function private.handle_new_clinic() from public, anon, authenticated, service_role;

-- 5. Replace 8-arg create_clinic_with_owner with backward-compatible atomic RPC supporting preferences & idempotency
drop function if exists public.create_clinic_with_owner(
  text, text, text, text, text, text, text, text
);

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
  p_require_no_existing_clinic boolean default false
)
returns public.clinics
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic_id uuid := gen_random_uuid();
  v_clinic public.clinics;
  v_slug text := lower(trim(coalesce(p_slug, '')));
  v_timezone text := coalesce(nullif(trim(coalesce(p_timezone, '')), ''), 'Asia/Kolkata');
  v_currency text := upper(coalesce(nullif(trim(coalesce(p_currency, '')), ''), 'INR'));
  v_duration integer := coalesce(p_appointment_duration, 15);
  v_online_booking boolean := coalesce(p_online_booking_enabled, false);
begin
  if v_user_id is null then
    raise exception 'Authentication required to create a clinic'
      using errcode = '42501';
  end if;

  -- Serialize concurrent onboarding submissions per user
  perform pg_advisory_xact_lock(hashtext(v_user_id::text));

  -- Return already-provisioned clinic on idempotent retry
  if p_idempotency_key is not null then
    select *
    into v_clinic
    from public.clinics c
    where c.created_by = v_user_id
      and c.onboarding_idempotency_key = p_idempotency_key;

    if found then
      return v_clinic;
    end if;
  end if;

  if not private.can_create_clinic() then
    raise exception 'Account is not eligible to create a clinic'
      using errcode = '42501';
  end if;

  if p_require_no_existing_clinic and exists (
    select 1
    from public.clinic_members cm
    where cm.user_id = v_user_id
  ) then
    raise exception 'User already belongs to a clinic'
      using errcode = 'P0001';
  end if;

  if v_duration not in (10, 15, 20, 30) then
    raise exception 'Unsupported appointment duration'
      using errcode = '22023';
  end if;

  if v_timezone <> 'Asia/Kolkata' then
    raise exception 'Unsupported clinic timezone'
      using errcode = '22023';
  end if;

  if v_currency <> 'INR' then
    raise exception 'Unsupported clinic currency'
      using errcode = '22023';
  end if;

  perform set_config('app.clinic_timezone', v_timezone, true);
  perform set_config('app.clinic_currency', v_currency, true);
  perform set_config('app.clinic_appointment_duration', v_duration::text, true);
  perform set_config('app.clinic_online_booking_enabled', v_online_booking::text, true);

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
    created_by
  )
  values (
    v_clinic_id,
    trim(coalesce(p_name, '')),
    v_slug,
    nullif(lower(trim(coalesce(p_email, ''))), ''),
    nullif(trim(coalesce(p_phone, '')), ''),
    nullif(trim(coalesce(p_address, '')), ''),
    nullif(trim(coalesce(p_city, '')), ''),
    nullif(trim(coalesce(p_state, '')), ''),
    nullif(trim(coalesce(p_pincode, '')), ''),
    p_idempotency_key,
    v_user_id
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

-- 6. Authenticated-only boolean slug availability check (reveals zero clinic details)
create or replace function public.check_clinic_slug_available(p_slug text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_slug text := lower(trim(coalesce(p_slug, '')));
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if not private.can_create_clinic() then
    return false;
  end if;

  if v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
     or char_length(v_slug) < 2
     or char_length(v_slug) > 80 then
    return false;
  end if;

  return not exists (
    select 1
    from public.clinics c
    where c.slug = v_slug
  );
end;
$$;

revoke all on function public.check_clinic_slug_available(text) from public, anon;
grant execute on function public.check_clinic_slug_available(text) to authenticated, service_role;
