-- =============================================================================
-- Phase 3.1 — Doctor Profile Management & Clinic Doctor Associations
-- Strictly additive migration preserving all Phase 1 & Phase 2 tables/contracts.
-- =============================================================================

-- 1. New clinical association status enum & additive composite FK support
create type public.clinic_doctor_status as enum ('active', 'inactive', 'suspended');

alter table public.clinic_members
  add constraint clinic_members_clinic_user_id_key unique (clinic_id, user_id, id);

-- 2. Practitioner Professional Profiles (1:0..1 with public.profiles, self-owned)
create table public.doctor_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.profiles(id) on delete restrict,
  professional_name text not null check (
    pg_catalog.char_length(pg_catalog.btrim(professional_name)) between 2 and 120
    and professional_name = pg_catalog.btrim(professional_name)
    and professional_name !~ E'[\\x01-\\x1F\\x7F]'
  ),
  specialization text not null check (
    pg_catalog.char_length(pg_catalog.btrim(specialization)) between 2 and 120
    and specialization = pg_catalog.btrim(specialization)
    and specialization !~ E'[\\x01-\\x1F\\x7F]'
  ),
  qualifications text not null check (
    pg_catalog.char_length(pg_catalog.btrim(qualifications)) between 2 and 240
    and qualifications = pg_catalog.btrim(qualifications)
    and qualifications !~ E'[\\x01-\\x1F\\x7F]'
  ),
  registration_number text check (
    registration_number is null
    or (
      registration_number = upper(pg_catalog.btrim(registration_number))
      and registration_number !~ '\s'
      and pg_catalog.char_length(registration_number) between 3 and 64
      and registration_number ~ '^[A-Z0-9][A-Z0-9/\-]{1,62}[A-Z0-9]$'
    )
  ),
  registration_council text check (
    registration_council is null
    or (
      registration_council = pg_catalog.btrim(registration_council)
      and pg_catalog.char_length(registration_council) between 2 and 120
      and registration_council !~ E'[\\x01-\\x1F\\x7F]'
    )
  ),
  years_of_experience integer check (
    years_of_experience is null or years_of_experience between 0 and 80
  ),
  bio text check (
    bio is null
    or (
      bio = pg_catalog.btrim(bio)
      and pg_catalog.char_length(bio) between 1 and 1500
      and bio !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint doctor_profiles_id_user_id_key unique (id, user_id),
  constraint doctor_profiles_reg_pair_check check (
    (registration_number is null and registration_council is null)
    or (registration_number is not null and registration_council is not null)
  )
);

-- Non-unique credential lookup index: self-reported unverified credentials must never block
-- legitimate practitioner registration while supporting future admin/HPR lookup.
create index doctor_profiles_reg_lookup_idx
  on public.doctor_profiles (lower(registration_council), registration_number)
  where registration_number is not null and registration_council is not null;

create trigger set_doctor_profiles_updated_at
  before update on public.doctor_profiles
  for each row
  execute function public.set_updated_at();

-- 3. Clinic Doctor Associations (Clinics <-> Doctor Profiles via matching Clinic Member)
create table public.clinic_doctors (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  doctor_profile_id uuid not null,
  clinic_member_id uuid not null,
  user_id uuid not null,
  consultation_fee numeric(10, 2) not null default 0.00 check (
    consultation_fee >= 0.00
    and consultation_fee <= 1000000.00
    and consultation_fee = round(consultation_fee, 2)
  ),
  appointment_duration integer not null default 15 check (
    appointment_duration in (10, 15, 20, 30)
  ),
  online_booking_enabled boolean not null default false check (
    online_booking_enabled = false
  ),
  status public.clinic_doctor_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinic_doctors_doctor_user_fkey
    foreign key (doctor_profile_id, user_id)
    references public.doctor_profiles(id, user_id) on delete restrict,
  constraint clinic_doctors_member_composite_fkey
    foreign key (clinic_id, user_id, clinic_member_id)
    references public.clinic_members(clinic_id, user_id, id) on delete restrict,
  constraint clinic_doctors_clinic_doctor_key unique (clinic_id, doctor_profile_id),
  constraint clinic_doctors_clinic_member_key unique (clinic_id, clinic_member_id),
  constraint clinic_doctors_clinic_id_id_key unique (clinic_id, id)
);

create index clinic_doctors_clinic_status_idx
  on public.clinic_doctors (clinic_id, status);
create index clinic_doctors_doctor_profile_idx
  on public.clinic_doctors (doctor_profile_id);
create index clinic_doctors_user_id_idx
  on public.clinic_doctors (user_id);

create trigger set_clinic_doctors_updated_at
  before update on public.clinic_doctors
  for each row
  execute function public.set_updated_at();

-- 4. Private Security Helper Functions (No platform admin unrestricted clinical access)
create or replace function private.has_eligible_doctor_membership(
  p_user_id uuid default auth.uid()
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.clinic_members cm
    join public.clinics c on c.id = cm.clinic_id
    where cm.user_id = p_user_id
      and cm.status = 'active'::public.clinic_member_status
      and cm.role in ('owner'::public.clinic_role, 'doctor'::public.clinic_role)
      and c.status = 'active'::public.clinic_status
  );
$$;

revoke all on function private.has_eligible_doctor_membership(uuid)
  from public, anon;
grant execute on function private.has_eligible_doctor_membership(uuid)
  to authenticated, service_role;

create or replace function private.can_view_doctor_profile(p_doctor_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.doctor_profiles dp
    where dp.id = p_doctor_profile_id
      and dp.user_id = (select auth.uid())
  )
  or exists (
    select 1
    from public.clinic_doctors cd
    where cd.doctor_profile_id = p_doctor_profile_id
      and (
        private.has_clinic_role(cd.clinic_id, array['owner', 'manager']::public.clinic_role[])
        or (
          cd.status = 'active'::public.clinic_doctor_status
          and private.is_clinic_member(cd.clinic_id)
        )
      )
  );
$$;

revoke all on function private.can_view_doctor_profile(uuid)
  from public, anon;
grant execute on function private.can_view_doctor_profile(uuid)
  to authenticated, service_role;

-- 5. Least-Privilege Table Grants & RLS Policies
alter table public.doctor_profiles enable row level security;
alter table public.clinic_doctors enable row level security;

revoke all on table public.doctor_profiles from public, anon, authenticated;
grant select on table public.doctor_profiles to authenticated;
grant all on table public.doctor_profiles to service_role;

revoke all on table public.clinic_doctors from public, anon, authenticated;
grant select on table public.clinic_doctors to authenticated;
grant all on table public.clinic_doctors to service_role;

create policy "doctor_profiles_select_authorized"
  on public.doctor_profiles for select
  to authenticated
  using (private.can_view_doctor_profile(id));

create policy "clinic_doctors_select_authorized"
  on public.clinic_doctors for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    or private.has_clinic_role(clinic_id, array['owner', 'manager']::public.clinic_role[])
    or (
      status = 'active'::public.clinic_doctor_status
      and private.is_clinic_member(clinic_id)
    )
  );

-- 6. Practitioner Eligibility & Lifecycle Synchronization Triggers
create or replace function private.guard_clinic_doctor_invariants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_clinic_status public.clinic_status;
  v_member record;
begin
  if tg_op = 'UPDATE' then
    if old.clinic_id is distinct from new.clinic_id
       or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.clinic_member_id is distinct from new.clinic_member_id
       or old.user_id is distinct from new.user_id then
      raise exception 'Clinic doctor association identity fields cannot be reassigned'
        using errcode = '42501';
    end if;
  end if;

  if new.status = 'active'::public.clinic_doctor_status then
    select c.status
    into v_clinic_status
    from public.clinics c
    where c.id = new.clinic_id
    for share;

    if not found or v_clinic_status is distinct from 'active'::public.clinic_status then
      raise exception 'Clinic must be active for an active doctor association'
        using errcode = 'P0001';
    end if;

    select cm.status, cm.role
    into v_member
    from public.clinic_members cm
    where cm.id = new.clinic_member_id
      and cm.clinic_id = new.clinic_id
      and cm.user_id = new.user_id
    for share;

    if not found
       or v_member.status is distinct from 'active'::public.clinic_member_status
       or v_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
      raise exception 'Doctor association requires an active owner or doctor membership'
        using errcode = 'P0001';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.guard_clinic_doctor_invariants()
  from public, anon, authenticated, service_role;

drop trigger if exists guard_clinic_doctor_invariants on public.clinic_doctors;
create trigger guard_clinic_doctor_invariants
  before insert or update on public.clinic_doctors
  for each row
  execute function private.guard_clinic_doctor_invariants();

create or replace function private.sync_clinic_doctor_on_member_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cd public.clinic_doctors;
  v_target_status public.clinic_doctor_status := null;
  v_reason text := null;
  v_actor_id uuid := (select auth.uid());
begin
  -- Never automatically reactivate clinic_doctors on membership reactivation or role promotion.
  select cd.*
  into v_cd
  from public.clinic_doctors cd
  where cd.clinic_id = new.clinic_id
    and cd.clinic_member_id = new.id
  for update;

  if not found then
    return null;
  end if;

  if new.status = 'inactive'::public.clinic_member_status then
    if v_cd.status <> 'inactive'::public.clinic_doctor_status then
      v_target_status := 'inactive'::public.clinic_doctor_status;
      v_reason := 'member_deactivated';
    end if;
  elsif new.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    if v_cd.status <> 'inactive'::public.clinic_doctor_status then
      v_target_status := 'inactive'::public.clinic_doctor_status;
      v_reason := 'member_role_ineligible';
    end if;
  elsif new.status = 'suspended'::public.clinic_member_status then
    if v_cd.status = 'active'::public.clinic_doctor_status then
      v_target_status := 'suspended'::public.clinic_doctor_status;
      v_reason := 'member_suspended';
    end if;
  end if;

  if v_target_status is not null then
    update public.clinic_doctors cd
    set status = v_target_status
    where cd.id = v_cd.id;

    insert into public.audit_logs (
      clinic_id,
      actor_id,
      action,
      entity_type,
      entity_id,
      metadata
    )
    values (
      v_cd.clinic_id,
      v_actor_id,
      'clinic_doctor.status_updated',
      'clinic_doctor',
      v_cd.id::text,
      pg_catalog.jsonb_build_object(
        'old_status', v_cd.status,
        'new_status', v_target_status,
        'reason', v_reason,
        'target_user_id', v_cd.user_id,
        'clinic_member_id', v_cd.clinic_member_id
      )
    );
  end if;

  return null;
end;
$$;

revoke all on function private.sync_clinic_doctor_on_member_change()
  from public, anon, authenticated, service_role;

drop trigger if exists sync_clinic_doctor_on_member_change on public.clinic_members;
create trigger sync_clinic_doctor_on_member_change
  after update of status, role on public.clinic_members
  for each row
  execute function private.sync_clinic_doctor_on_member_change();

-- 7. Extend Rate-Limit Bucket Configuration (Preserving all Phase 2.5 buckets)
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
    when 'doctor_profile_write' then
      v_limit := 10;
      v_window_seconds := 600;
    when 'clinic_doctor_manage' then
      v_limit := 30;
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

-- 8. Private RPC Cores + Public SECURITY INVOKER Wrappers

-- 8a. Get own professional profile (accessible before clinic association once eligible)
create or replace function private.get_own_doctor_profile()
returns table (
  id uuid,
  professional_name text,
  specialization text,
  qualifications text,
  registration_number text,
  registration_council text,
  years_of_experience integer,
  bio text,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  return query
  select
    dp.id,
    dp.professional_name,
    dp.specialization,
    dp.qualifications,
    dp.registration_number,
    dp.registration_council,
    dp.years_of_experience,
    dp.bio,
    dp.created_at,
    dp.updated_at
  from public.doctor_profiles dp
  where dp.user_id = v_user_id;
end;
$$;

revoke all on function private.get_own_doctor_profile()
  from public, anon;
grant execute on function private.get_own_doctor_profile()
  to authenticated, service_role;

create or replace function public.get_own_doctor_profile()
returns table (
  id uuid,
  professional_name text,
  specialization text,
  qualifications text,
  registration_number text,
  registration_council text,
  years_of_experience integer,
  bio text,
  created_at timestamptz,
  updated_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select * from private.get_own_doctor_profile();
$$;

revoke all on function public.get_own_doctor_profile()
  from public, anon;
grant execute on function public.get_own_doctor_profile()
  to authenticated, service_role;

-- 8b. Owner-scoped eligible clinic member lookup (zero global doctor discovery, zero email/PII)
create or replace function private.get_associable_clinic_doctors(p_clinic_id uuid)
returns table (
  clinic_member_id uuid,
  member_role public.clinic_role,
  professional_name text,
  specialization text,
  qualifications text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if not private.has_clinic_role(p_clinic_id, array['owner']::public.clinic_role[]) then
    raise exception 'Only active clinic owners can view eligible unassociated doctors'
      using errcode = '42501';
  end if;

  return query
  select
    cm.id as clinic_member_id,
    cm.role as member_role,
    dp.professional_name,
    dp.specialization,
    dp.qualifications
  from public.clinic_members cm
  join public.clinics c on c.id = cm.clinic_id
  join public.doctor_profiles dp on dp.user_id = cm.user_id
  where cm.clinic_id = p_clinic_id
    and c.status = 'active'::public.clinic_status
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'doctor'::public.clinic_role)
    and not exists (
      select 1
      from public.clinic_doctors cd
      where cd.clinic_id = cm.clinic_id
        and cd.doctor_profile_id = dp.id
    )
  order by dp.professional_name asc;
end;
$$;

revoke all on function private.get_associable_clinic_doctors(uuid)
  from public, anon;
grant execute on function private.get_associable_clinic_doctors(uuid)
  to authenticated, service_role;

create or replace function public.get_associable_clinic_doctors(p_clinic_id uuid)
returns table (
  clinic_member_id uuid,
  member_role public.clinic_role,
  professional_name text,
  specialization text,
  qualifications text
)
language sql
stable
set search_path = ''
as $$
  select * from private.get_associable_clinic_doctors(p_clinic_id);
$$;

revoke all on function public.get_associable_clinic_doctors(uuid)
  from public, anon;
grant execute on function public.get_associable_clinic_doctors(uuid)
  to authenticated, service_role;

-- 8c. Authorized Clinic Doctor Directory (excludes email, phone, unrelated clinic memberships)
create or replace function private.get_clinic_doctors(p_clinic_id uuid)
returns table (
  clinic_doctor_id uuid,
  clinic_id uuid,
  is_own_profile boolean,
  member_role public.clinic_role,
  member_status public.clinic_member_status,
  doctor_status public.clinic_doctor_status,
  professional_name text,
  specialization text,
  qualifications text,
  registration_number text,
  registration_council text,
  years_of_experience integer,
  bio text,
  avatar_url text,
  consultation_fee numeric(10, 2),
  appointment_duration integer,
  currency text,
  online_booking_enabled boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_can_view_history boolean;
begin
  if v_user_id is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if not private.is_clinic_member(p_clinic_id) then
    raise exception 'You are not authorized to view doctors for this clinic'
      using errcode = '42501';
  end if;

  v_can_view_history := private.has_clinic_role(
    p_clinic_id,
    array['owner', 'manager']::public.clinic_role[]
  );

  return query
  select
    cd.id as clinic_doctor_id,
    cd.clinic_id,
    (cd.user_id = v_user_id) as is_own_profile,
    cm.role as member_role,
    cm.status as member_status,
    cd.status as doctor_status,
    dp.professional_name,
    dp.specialization,
    dp.qualifications,
    dp.registration_number,
    dp.registration_council,
    dp.years_of_experience,
    dp.bio,
    p.avatar_url,
    cd.consultation_fee,
    cd.appointment_duration,
    cs.currency,
    cd.online_booking_enabled,
    cd.created_at,
    cd.updated_at
  from public.clinic_doctors cd
  join public.clinics c on c.id = cd.clinic_id
  join public.clinic_settings cs on cs.clinic_id = cd.clinic_id
  join public.clinic_members cm on cm.id = cd.clinic_member_id and cm.clinic_id = cd.clinic_id
  join public.doctor_profiles dp on dp.id = cd.doctor_profile_id and dp.user_id = cd.user_id
  join public.profiles p on p.id = cd.user_id
  where cd.clinic_id = p_clinic_id
    and c.status = 'active'::public.clinic_status
    and (
      v_can_view_history
      or cd.user_id = v_user_id
      or (
        cd.status = 'active'::public.clinic_doctor_status
        and cm.status = 'active'::public.clinic_member_status
      )
    )
  order by
    case cd.status
      when 'active'::public.clinic_doctor_status then 0
      when 'suspended'::public.clinic_doctor_status then 1
      else 2
    end,
    dp.professional_name asc;
end;
$$;

revoke all on function private.get_clinic_doctors(uuid)
  from public, anon;
grant execute on function private.get_clinic_doctors(uuid)
  to authenticated, service_role;

create or replace function public.get_clinic_doctors(p_clinic_id uuid)
returns table (
  clinic_doctor_id uuid,
  clinic_id uuid,
  is_own_profile boolean,
  member_role public.clinic_role,
  member_status public.clinic_member_status,
  doctor_status public.clinic_doctor_status,
  professional_name text,
  specialization text,
  qualifications text,
  registration_number text,
  registration_council text,
  years_of_experience integer,
  bio text,
  avatar_url text,
  consultation_fee numeric(10, 2),
  appointment_duration integer,
  currency text,
  online_booking_enabled boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select * from private.get_clinic_doctors(p_clinic_id);
$$;

revoke all on function public.get_clinic_doctors(uuid)
  from public, anon;
grant execute on function public.get_clinic_doctors(uuid)
  to authenticated, service_role;

-- 8d. Single Clinic Doctor Detail Lookup
create or replace function private.get_clinic_doctor_details(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid
)
returns table (
  clinic_doctor_id uuid,
  clinic_id uuid,
  is_own_profile boolean,
  member_role public.clinic_role,
  member_status public.clinic_member_status,
  doctor_status public.clinic_doctor_status,
  professional_name text,
  specialization text,
  qualifications text,
  registration_number text,
  registration_council text,
  years_of_experience integer,
  bio text,
  avatar_url text,
  consultation_fee numeric(10, 2),
  appointment_duration integer,
  currency text,
  online_booking_enabled boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return query
  select d.*
  from private.get_clinic_doctors(p_clinic_id) d
  where d.clinic_doctor_id = p_clinic_doctor_id;
end;
$$;

revoke all on function private.get_clinic_doctor_details(uuid, uuid)
  from public, anon;
grant execute on function private.get_clinic_doctor_details(uuid, uuid)
  to authenticated, service_role;

create or replace function public.get_clinic_doctor_details(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid
)
returns table (
  clinic_doctor_id uuid,
  clinic_id uuid,
  is_own_profile boolean,
  member_role public.clinic_role,
  member_status public.clinic_member_status,
  doctor_status public.clinic_doctor_status,
  professional_name text,
  specialization text,
  qualifications text,
  registration_number text,
  registration_council text,
  years_of_experience integer,
  bio text,
  avatar_url text,
  consultation_fee numeric(10, 2),
  appointment_duration integer,
  currency text,
  online_booking_enabled boolean,
  created_at timestamptz,
  updated_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select * from private.get_clinic_doctor_details(p_clinic_id, p_clinic_doctor_id);
$$;

revoke all on function public.get_clinic_doctor_details(uuid, uuid)
  from public, anon;
grant execute on function public.get_clinic_doctor_details(uuid, uuid)
  to authenticated, service_role;

-- 8e. Strictly Self-Service Professional Profile Creation
create or replace function private.create_doctor_profile(
  p_professional_name text,
  p_specialization text,
  p_qualifications text,
  p_registration_number text default null,
  p_registration_council text default null,
  p_years_of_experience integer default null,
  p_bio text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_rl record;
  v_email_confirmed boolean := false;
  v_name text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_professional_name, ''), '\s+', ' ', 'g'));
  v_spec text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_specialization, ''), '\s+', ' ', 'g'));
  v_qual text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_qualifications, ''), '\s+', ' ', 'g'));
  v_reg_num text := nullif(upper(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(p_registration_number, '')), '\s+', '', 'g')), '');
  v_reg_council text := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_registration_council, ''), '\s+', ' ', 'g')), '');
  v_bio text := nullif(pg_catalog.btrim(coalesce(p_bio, '')), '');
  v_created public.doctor_profiles;
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('doctor_profile_write', v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many doctor profile updates. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    select (u.email_confirmed_at is not null)
    into v_email_confirmed
    from auth.users u
    where u.id = v_user_id;

    if not coalesce(v_email_confirmed, false) then
      raise exception 'Verify your email address before creating a professional profile'
        using errcode = '42501';
    end if;

    if not private.has_eligible_doctor_membership(v_user_id) then
      raise exception 'An active clinic owner or doctor membership is required to create a professional doctor profile'
        using errcode = '42501';
    end if;

    if pg_catalog.char_length(v_name) < 2 or pg_catalog.char_length(v_name) > 120
       or v_name ~ E'[\\x01-\\x1F\\x7F]' then
      raise exception 'Professional name must be between 2 and 120 characters'
        using errcode = '22023';
    end if;

    if pg_catalog.char_length(v_spec) < 2 or pg_catalog.char_length(v_spec) > 120
       or v_spec ~ E'[\\x01-\\x1F\\x7F]' then
      raise exception 'Specialization must be between 2 and 120 characters'
        using errcode = '22023';
    end if;

    if pg_catalog.char_length(v_qual) < 2 or pg_catalog.char_length(v_qual) > 240
       or v_qual ~ E'[\\x01-\\x1F\\x7F]' then
      raise exception 'Qualifications must be between 2 and 240 characters'
        using errcode = '22023';
    end if;

    if (v_reg_num is null) is distinct from (v_reg_council is null) then
      raise exception 'Enter both registration number and medical council together, or leave both blank'
        using errcode = '22023';
    end if;

    if v_reg_num is not null and (
      pg_catalog.char_length(v_reg_num) < 3
      or pg_catalog.char_length(v_reg_num) > 64
      or v_reg_num !~ '^[A-Z0-9][A-Z0-9/\-]{1,62}[A-Z0-9]$'
    ) then
      raise exception 'Registration number must be 3 to 64 alphanumeric characters (hyphens and slashes permitted)'
        using errcode = '22023';
    end if;

    if v_reg_council is not null and (
      pg_catalog.char_length(v_reg_council) < 2
      or pg_catalog.char_length(v_reg_council) > 120
      or v_reg_council ~ E'[\\x01-\\x1F\\x7F]'
    ) then
      raise exception 'Registration council must be between 2 and 120 characters'
        using errcode = '22023';
    end if;

    if p_years_of_experience is not null and (p_years_of_experience < 0 or p_years_of_experience > 80) then
      raise exception 'Years of experience must be between 0 and 80'
        using errcode = '22023';
    end if;

    if v_bio is not null and (
      pg_catalog.char_length(v_bio) > 1500
      or v_bio ~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    ) then
      raise exception 'Biography must be 1500 characters or fewer'
        using errcode = '22023';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('doctor_profile:' || v_user_id::text, 0)
    );

    if exists (
      select 1 from public.doctor_profiles dp where dp.user_id = v_user_id
    ) then
      raise exception 'A professional doctor profile already exists for your account'
        using errcode = '23505';
    end if;

    insert into public.doctor_profiles (
      user_id,
      professional_name,
      specialization,
      qualifications,
      registration_number,
      registration_council,
      years_of_experience,
      bio
    )
    values (
      v_user_id,
      v_name,
      v_spec,
      v_qual,
      v_reg_num,
      v_reg_council,
      p_years_of_experience,
      v_bio
    )
    returning * into v_created;

    insert into public.audit_logs (
      clinic_id,
      actor_id,
      action,
      entity_type,
      entity_id,
      metadata
    )
    values (
      null,
      v_user_id,
      'doctor_profile.created',
      'doctor_profile',
      v_created.id::text,
      pg_catalog.jsonb_build_object(
        'target_user_id', v_created.user_id,
        'has_registration_details', (v_created.registration_number is not null),
        'has_bio', (v_created.bio is not null)
      )
    );

    return private.rpc_success_response(
      'Doctor professional profile created successfully.',
      pg_catalog.jsonb_build_object(
        'id', v_created.id,
        'professional_name', v_created.professional_name,
        'specialization', v_created.specialization,
        'qualifications', v_created.qualifications,
        'registration_number', v_created.registration_number,
        'registration_council', v_created.registration_council,
        'years_of_experience', v_created.years_of_experience,
        'bio', v_created.bio,
        'created_at', v_created.created_at,
        'updated_at', v_created.updated_at
      )
    );
  exception
    when sqlstate '42501' then
      get stacked diagnostics v_err_msg = message_text;
      if lower(coalesce(v_err_msg, '')) like '%verify your email%' then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Verify your email address before creating a professional profile.');
      end if;
      return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic owner or doctor membership is required to create a doctor profile.');
    when sqlstate '23505' then
      return private.rpc_error_response(409, 'CONFLICT', 'A professional doctor profile already exists for your account.');
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid doctor profile details.'));
  end;
end;
$$;

revoke all on function private.create_doctor_profile(text, text, text, text, text, integer, text)
  from public, anon;
grant execute on function private.create_doctor_profile(text, text, text, text, text, integer, text)
  to authenticated, service_role;

create or replace function public.create_doctor_profile(
  p_professional_name text,
  p_specialization text,
  p_qualifications text,
  p_registration_number text default null,
  p_registration_council text default null,
  p_years_of_experience integer default null,
  p_bio text default null
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.create_doctor_profile(
    p_professional_name,
    p_specialization,
    p_qualifications,
    p_registration_number,
    p_registration_council,
    p_years_of_experience,
    p_bio
  );
$$;

revoke all on function public.create_doctor_profile(text, text, text, text, text, integer, text)
  from public, anon;
grant execute on function public.create_doctor_profile(text, text, text, text, text, integer, text)
  to authenticated, service_role;

-- 8f. Strictly Self-Service Professional Profile Update
create or replace function private.update_doctor_profile(
  p_professional_name text,
  p_specialization text,
  p_qualifications text,
  p_registration_number text default null,
  p_registration_council text default null,
  p_years_of_experience integer default null,
  p_bio text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_rl record;
  v_email_confirmed boolean := false;
  v_name text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_professional_name, ''), '\s+', ' ', 'g'));
  v_spec text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_specialization, ''), '\s+', ' ', 'g'));
  v_qual text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_qualifications, ''), '\s+', ' ', 'g'));
  v_reg_num text := nullif(upper(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(p_registration_number, '')), '\s+', '', 'g')), '');
  v_reg_council text := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_registration_council, ''), '\s+', ' ', 'g')), '');
  v_bio text := nullif(pg_catalog.btrim(coalesce(p_bio, '')), '');
  v_existing public.doctor_profiles;
  v_updated public.doctor_profiles;
  v_changed_fields text[] := array[]::text[];
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('doctor_profile_write', v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many doctor profile updates. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    select (u.email_confirmed_at is not null)
    into v_email_confirmed
    from auth.users u
    where u.id = v_user_id;

    if not coalesce(v_email_confirmed, false) then
      raise exception 'Verify your email address before updating a professional profile'
        using errcode = '42501';
    end if;

    if not private.has_eligible_doctor_membership(v_user_id) then
      raise exception 'An active clinic owner or doctor membership is required to edit your professional profile'
        using errcode = '42501';
    end if;

    if pg_catalog.char_length(v_name) < 2 or pg_catalog.char_length(v_name) > 120
       or v_name ~ E'[\\x01-\\x1F\\x7F]' then
      raise exception 'Professional name must be between 2 and 120 characters'
        using errcode = '22023';
    end if;

    if pg_catalog.char_length(v_spec) < 2 or pg_catalog.char_length(v_spec) > 120
       or v_spec ~ E'[\\x01-\\x1F\\x7F]' then
      raise exception 'Specialization must be between 2 and 120 characters'
        using errcode = '22023';
    end if;

    if pg_catalog.char_length(v_qual) < 2 or pg_catalog.char_length(v_qual) > 240
       or v_qual ~ E'[\\x01-\\x1F\\x7F]' then
      raise exception 'Qualifications must be between 2 and 240 characters'
        using errcode = '22023';
    end if;

    if (v_reg_num is null) is distinct from (v_reg_council is null) then
      raise exception 'Enter both registration number and medical council together, or leave both blank'
        using errcode = '22023';
    end if;

    if v_reg_num is not null and (
      pg_catalog.char_length(v_reg_num) < 3
      or pg_catalog.char_length(v_reg_num) > 64
      or v_reg_num !~ '^[A-Z0-9][A-Z0-9/\-]{1,62}[A-Z0-9]$'
    ) then
      raise exception 'Registration number must be 3 to 64 alphanumeric characters (hyphens and slashes permitted)'
        using errcode = '22023';
    end if;

    if v_reg_council is not null and (
      pg_catalog.char_length(v_reg_council) < 2
      or pg_catalog.char_length(v_reg_council) > 120
      or v_reg_council ~ E'[\\x01-\\x1F\\x7F]'
    ) then
      raise exception 'Registration council must be between 2 and 120 characters'
        using errcode = '22023';
    end if;

    if p_years_of_experience is not null and (p_years_of_experience < 0 or p_years_of_experience > 80) then
      raise exception 'Years of experience must be between 0 and 80'
        using errcode = '22023';
    end if;

    if v_bio is not null and (
      pg_catalog.char_length(v_bio) > 1500
      or v_bio ~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    ) then
      raise exception 'Biography must be 1500 characters or fewer'
        using errcode = '22023';
    end if;

    select dp.*
    into v_existing
    from public.doctor_profiles dp
    where dp.user_id = v_user_id
    for update;

    if not found then
      raise exception 'Doctor professional profile not found for your account'
        using errcode = 'P0002';
    end if;

    if v_existing.professional_name is distinct from v_name then
      v_changed_fields := array_append(v_changed_fields, 'professional_name');
    end if;
    if v_existing.specialization is distinct from v_spec then
      v_changed_fields := array_append(v_changed_fields, 'specialization');
    end if;
    if v_existing.qualifications is distinct from v_qual then
      v_changed_fields := array_append(v_changed_fields, 'qualifications');
    end if;
    if v_existing.registration_number is distinct from v_reg_num then
      v_changed_fields := array_append(v_changed_fields, 'registration_number');
    end if;
    if v_existing.registration_council is distinct from v_reg_council then
      v_changed_fields := array_append(v_changed_fields, 'registration_council');
    end if;
    if v_existing.years_of_experience is distinct from p_years_of_experience then
      v_changed_fields := array_append(v_changed_fields, 'years_of_experience');
    end if;
    if v_existing.bio is distinct from v_bio then
      v_changed_fields := array_append(v_changed_fields, 'bio');
    end if;

    update public.doctor_profiles dp
    set
      professional_name = v_name,
      specialization = v_spec,
      qualifications = v_qual,
      registration_number = v_reg_num,
      registration_council = v_reg_council,
      years_of_experience = p_years_of_experience,
      bio = v_bio
    where dp.id = v_existing.id
    returning * into v_updated;

    if coalesce(array_length(v_changed_fields, 1), 0) > 0 then
      insert into public.audit_logs (
        clinic_id,
        actor_id,
        action,
        entity_type,
        entity_id,
        metadata
      )
      values (
        null,
        v_user_id,
        'doctor_profile.updated',
        'doctor_profile',
        v_updated.id::text,
        pg_catalog.jsonb_build_object(
          'target_user_id', v_updated.user_id,
          'changed_fields', pg_catalog.to_jsonb(v_changed_fields)
        )
      );
    end if;

    return private.rpc_success_response(
      'Doctor professional profile updated successfully.',
      pg_catalog.jsonb_build_object(
        'id', v_updated.id,
        'professional_name', v_updated.professional_name,
        'specialization', v_updated.specialization,
        'qualifications', v_updated.qualifications,
        'registration_number', v_updated.registration_number,
        'registration_council', v_updated.registration_council,
        'years_of_experience', v_updated.years_of_experience,
        'bio', v_updated.bio,
        'created_at', v_updated.created_at,
        'updated_at', v_updated.updated_at
      )
    );
  exception
    when sqlstate '42501' then
      get stacked diagnostics v_err_msg = message_text;
      if lower(coalesce(v_err_msg, '')) like '%verify your email%' then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Verify your email address before updating a professional profile.');
      end if;
      return private.rpc_error_response(403, 'FORBIDDEN', 'An active clinic owner or doctor membership is required to edit your doctor profile.');
    when sqlstate 'P0002' then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Create your professional doctor profile before updating it.');
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid doctor profile details.'));
  end;
end;
$$;

revoke all on function private.update_doctor_profile(text, text, text, text, text, integer, text)
  from public, anon;
grant execute on function private.update_doctor_profile(text, text, text, text, text, integer, text)
  to authenticated, service_role;

create or replace function public.update_doctor_profile(
  p_professional_name text,
  p_specialization text,
  p_qualifications text,
  p_registration_number text default null,
  p_registration_council text default null,
  p_years_of_experience integer default null,
  p_bio text default null
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.update_doctor_profile(
    p_professional_name,
    p_specialization,
    p_qualifications,
    p_registration_number,
    p_registration_council,
    p_years_of_experience,
    p_bio
  );
$$;

revoke all on function public.update_doctor_profile(text, text, text, text, text, integer, text)
  from public, anon;
grant execute on function public.update_doctor_profile(text, text, text, text, text, integer, text)
  to authenticated, service_role;

-- 8g. Owner-Only Associate Eligible Clinic Member into Clinic Doctors
create or replace function private.associate_doctor_with_clinic(
  p_clinic_id uuid,
  p_clinic_member_id uuid,
  p_consultation_fee numeric default 0.00,
  p_appointment_duration integer default null,
  p_online_booking_enabled boolean default false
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
  v_clinic_settings public.clinic_settings;
  v_owner_member public.clinic_members;
  v_target_member public.clinic_members;
  v_doctor_profile public.doctor_profiles;
  v_rl record;
  v_fee numeric(10, 2);
  v_duration integer;
  v_created public.clinic_doctors;
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_clinic_member_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and staff member identifiers are required.');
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
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can associate doctors.');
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
       or p_consultation_fee <> round(p_consultation_fee, 2) then
      raise exception 'Consultation fee must be a finite amount between 0.00 and 1000000.00 with at most 2 decimal places'
        using errcode = '22023';
    end if;
    v_fee := round(p_consultation_fee, 2);

    select *
    into v_clinic_settings
    from public.clinic_settings cs
    where cs.clinic_id = p_clinic_id
    for share;

    v_duration := coalesce(p_appointment_duration, v_clinic_settings.appointment_duration, 15);
    if v_duration not in (10, 15, 20, 30) then
      raise exception 'Appointment duration must be 10, 15, 20, or 30 minutes'
        using errcode = '22023';
    end if;

    select *
    into v_target_member
    from public.clinic_members cm
    where cm.id = p_clinic_member_id
      and cm.clinic_id = p_clinic_id
    for share;

    if not found then
      raise exception 'Selected staff member does not belong to this clinic'
        using errcode = '42501';
    end if;

    if v_target_member.status is distinct from 'active'::public.clinic_member_status
       or v_target_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
      raise exception 'Doctor association requires an active owner or doctor membership'
        using errcode = '40901';
    end if;

    select *
    into v_doctor_profile
    from public.doctor_profiles dp
    where dp.user_id = v_target_member.user_id
    for share;

    if not found then
      raise exception 'This staff member must complete their professional doctor profile before being associated'
        using errcode = 'P0002';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('clinic_doctor:' || p_clinic_id::text || ':' || v_target_member.user_id::text, 0)
    );

    if exists (
      select 1
      from public.clinic_doctors cd
      where cd.clinic_id = p_clinic_id
        and (cd.doctor_profile_id = v_doctor_profile.id or cd.clinic_member_id = v_target_member.id)
    ) then
      raise exception 'This doctor is already associated with the clinic'
        using errcode = '23505';
    end if;

    insert into public.clinic_doctors (
      clinic_id,
      doctor_profile_id,
      clinic_member_id,
      user_id,
      consultation_fee,
      appointment_duration,
      online_booking_enabled,
      status
    )
    values (
      p_clinic_id,
      v_doctor_profile.id,
      v_target_member.id,
      v_target_member.user_id,
      v_fee,
      v_duration,
      false,
      'active'::public.clinic_doctor_status
    )
    returning * into v_created;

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
      'clinic_doctor.associated',
      'clinic_doctor',
      v_created.id::text,
      pg_catalog.jsonb_build_object(
        'doctor_profile_id', v_created.doctor_profile_id,
        'clinic_member_id', v_created.clinic_member_id,
        'target_user_id', v_created.user_id,
        'consultation_fee', v_created.consultation_fee,
        'appointment_duration', v_created.appointment_duration,
        'status', v_created.status
      )
    );

    return private.rpc_success_response(
      'Doctor associated with clinic successfully.',
      pg_catalog.jsonb_build_object(
        'id', v_created.id,
        'clinic_id', v_created.clinic_id,
        'consultation_fee', v_created.consultation_fee,
        'appointment_duration', v_created.appointment_duration,
        'online_booking_enabled', v_created.online_booking_enabled,
        'status', v_created.status,
        'created_at', v_created.created_at
      )
    );
  exception
    when sqlstate '42501' then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Selected staff member does not belong to this active clinic.');
    when sqlstate '40901' then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Only active clinic owners or doctors can be associated as practicing doctors.');
    when sqlstate 'P0002' then
      return private.rpc_error_response(409, 'PROFILE_REQUIRED', 'This staff member must create their own professional doctor profile before clinic association.');
    when sqlstate '23505' then
      return private.rpc_error_response(409, 'CONFLICT', 'This doctor already has an association in this clinic. Manage status or configuration from their profile.');
    when sqlstate '22023' or sqlstate '23514' or sqlstate 'P0001' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid clinic doctor settings.'));
  end;
end;
$$;

revoke all on function private.associate_doctor_with_clinic(uuid, uuid, numeric, integer, boolean)
  from public, anon;
grant execute on function private.associate_doctor_with_clinic(uuid, uuid, numeric, integer, boolean)
  to authenticated, service_role;

create or replace function public.associate_doctor_with_clinic(
  p_clinic_id uuid,
  p_clinic_member_id uuid,
  p_consultation_fee numeric default 0.00,
  p_appointment_duration integer default null,
  p_online_booking_enabled boolean default false
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.associate_doctor_with_clinic(
    p_clinic_id,
    p_clinic_member_id,
    p_consultation_fee,
    p_appointment_duration,
    p_online_booking_enabled
  );
$$;

revoke all on function public.associate_doctor_with_clinic(uuid, uuid, numeric, integer, boolean)
  from public, anon;
grant execute on function public.associate_doctor_with_clinic(uuid, uuid, numeric, integer, boolean)
  to authenticated, service_role;

-- 8h. Owner-Only Clinic Practice Settings Update (Fee & Duration; Online Booking locked false)
create or replace function private.update_clinic_doctor_settings(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_consultation_fee numeric,
  p_appointment_duration integer,
  p_online_booking_enabled boolean default false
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
  v_existing public.clinic_doctors;
  v_updated public.clinic_doctors;
  v_fee numeric(10, 2);
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and doctor association identifiers are required.');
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
       or p_consultation_fee <> round(p_consultation_fee, 2) then
      raise exception 'Consultation fee must be a finite amount between 0.00 and 1000000.00 with at most 2 decimal places'
        using errcode = '22023';
    end if;
    v_fee := round(p_consultation_fee, 2);

    if p_appointment_duration is null or p_appointment_duration not in (10, 15, 20, 30) then
      raise exception 'Appointment duration must be 10, 15, 20, or 30 minutes'
        using errcode = '22023';
    end if;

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

    update public.clinic_doctors cd
    set
      consultation_fee = v_fee,
      appointment_duration = p_appointment_duration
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
          'new_duration', v_updated.appointment_duration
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

revoke all on function private.update_clinic_doctor_settings(uuid, uuid, numeric, integer, boolean)
  from public, anon;
grant execute on function private.update_clinic_doctor_settings(uuid, uuid, numeric, integer, boolean)
  to authenticated, service_role;

create or replace function public.update_clinic_doctor_settings(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_consultation_fee numeric,
  p_appointment_duration integer,
  p_online_booking_enabled boolean default false
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.update_clinic_doctor_settings(
    p_clinic_id,
    p_clinic_doctor_id,
    p_consultation_fee,
    p_appointment_duration,
    p_online_booking_enabled
  );
$$;

revoke all on function public.update_clinic_doctor_settings(uuid, uuid, numeric, integer, boolean)
  from public, anon;
grant execute on function public.update_clinic_doctor_settings(uuid, uuid, numeric, integer, boolean)
  to authenticated, service_role;

-- 8i. Owner-Only Clinic Doctor Status Transition (Monotonic lock order & explicit reactivation)
create or replace function private.update_clinic_doctor_status(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_new_status public.clinic_doctor_status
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
  v_target_member_id uuid;
  v_target_member public.clinic_members;
  v_rl record;
  v_existing public.clinic_doctors;
  v_updated public.clinic_doctors;
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null or p_new_status is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, doctor association, and target status are required.');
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
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can change clinic doctor statuses.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('clinic_doctor_manage', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many doctor status updates. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    -- Read immutable FK without locking clinic_doctors first, preserving strict lock order:
    -- clinics -> clinic_members -> clinic_doctors
    select cd.clinic_member_id
    into v_target_member_id
    from public.clinic_doctors cd
    where cd.id = p_clinic_doctor_id
      and cd.clinic_id = p_clinic_id;

    if not found or v_target_member_id is null then
      raise exception 'Doctor association not found in this clinic'
        using errcode = 'P0002';
    end if;

    select *
    into v_target_member
    from public.clinic_members cm
    where cm.id = v_target_member_id
      and cm.clinic_id = p_clinic_id
    for share;

    if not found then
      raise exception 'Associated clinic membership could not be resolved'
        using errcode = 'P0002';
    end if;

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

    if v_existing.status = p_new_status then
      raise exception 'Doctor association already has the selected status'
        using errcode = '22023';
    end if;

    if p_new_status = 'active'::public.clinic_doctor_status then
      if v_target_member.status is distinct from 'active'::public.clinic_member_status
         or v_target_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
        raise exception 'Member must hold an active clinic owner or doctor membership before clinical practice reactivation'
          using errcode = 'P0001';
      end if;
    elsif p_new_status = 'suspended'::public.clinic_doctor_status
          and v_existing.status = 'inactive'::public.clinic_doctor_status then
      raise exception 'Inactive doctor associations must be reactivated to active rather than suspended'
        using errcode = '22023';
    end if;

    update public.clinic_doctors cd
    set status = p_new_status
    where cd.id = v_existing.id
    returning * into v_updated;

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
      'clinic_doctor.status_updated',
      'clinic_doctor',
      v_updated.id::text,
      pg_catalog.jsonb_build_object(
        'target_user_id', v_updated.user_id,
        'clinic_member_id', v_updated.clinic_member_id,
        'old_status', v_existing.status,
        'new_status', v_updated.status,
        'reason', 'owner_action'
      )
    );

    return private.rpc_success_response(
      'Doctor clinic status updated successfully.',
      pg_catalog.jsonb_build_object(
        'id', v_updated.id,
        'clinic_id', v_updated.clinic_id,
        'status', v_updated.status,
        'updated_at', v_updated.updated_at
      )
    );
  exception
    when sqlstate 'P0002' then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Doctor association not found in this clinic.');
    when sqlstate 'P0001' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(409, 'INVALID_STATE', coalesce(nullif(v_err_msg, ''), 'Doctor association cannot be activated right now.'));
    when sqlstate '22023' or sqlstate '23514' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Unsupported doctor status transition.'));
  end;
end;
$$;

revoke all on function private.update_clinic_doctor_status(uuid, uuid, public.clinic_doctor_status)
  from public, anon;
grant execute on function private.update_clinic_doctor_status(uuid, uuid, public.clinic_doctor_status)
  to authenticated, service_role;

create or replace function public.update_clinic_doctor_status(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_new_status public.clinic_doctor_status
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.update_clinic_doctor_status(p_clinic_id, p_clinic_doctor_id, p_new_status);
$$;

revoke all on function public.update_clinic_doctor_status(uuid, uuid, public.clinic_doctor_status)
  from public, anon;
grant execute on function public.update_clinic_doctor_status(uuid, uuid, public.clinic_doctor_status)
  to authenticated, service_role;
