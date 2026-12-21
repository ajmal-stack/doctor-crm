-- Phase 2.1: Multi-tenant Doctor CRM Database Foundation
-- Target: public.profiles, clinics, clinic_members, platform_admins, clinic_invitations, clinic_settings, audit_logs
-- Evolves starter schema cleanly without resetting the database or using blind DROP CASCADE.

-- 1. Safety guard: abort immediately if any deprecated starter table contains rows
do $$
begin
  if exists (select 1 from public.interactions) then
    raise exception 'Aborting Phase 2.1 migration: public.interactions is not empty.';
  end if;
  if exists (select 1 from public.appointments) then
    raise exception 'Aborting Phase 2.1 migration: public.appointments is not empty.';
  end if;
  if exists (select 1 from public.patients) then
    raise exception 'Aborting Phase 2.1 migration: public.patients is not empty.';
  end if;
  if exists (select 1 from public.doctors) then
    raise exception 'Aborting Phase 2.1 migration: public.doctors is not empty.';
  end if;
end $$;

-- 2. Drop empty starter clinical tables in reverse foreign-key dependency order (no CASCADE)
drop table if exists public.interactions;
drop table if exists public.appointments;
drop table if exists public.patients;
drop table if exists public.doctors;

-- 3. Evolve public.profiles (remove clinic/platform role and duplicate auth email)
drop policy if exists "profiles_select_own" on public.profiles;
drop policy if exists "profiles_insert_own" on public.profiles;
drop policy if exists "profiles_update_own" on public.profiles;

alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles drop column if exists role;
alter table public.profiles drop column if exists email;

-- Reusable updated_at trigger function
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Update auth.users -> public.profiles sync trigger without email or role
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
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    nullif(coalesce(new.phone, new.raw_user_meta_data ->> 'phone', ''), ''),
    nullif(new.raw_user_meta_data ->> 'avatar_url', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function private.handle_new_user() from public, anon, authenticated, service_role;

-- 4. PostgreSQL enum types for multi-tenant clinics, RBAC, and invitations
create type public.clinic_status as enum ('active', 'inactive', 'suspended');
create type public.clinic_role as enum ('owner', 'manager', 'doctor', 'receptionist');
create type public.clinic_member_status as enum ('active', 'inactive', 'suspended');
create type public.invitation_status as enum ('pending', 'accepted', 'revoked', 'expired');

-- 5. Foundation tables in dependency order

-- 5a. Clinics
create table public.clinics (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 2 and 160),
  slug text not null unique check (
    slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
    and char_length(slug) between 2 and 80
  ),
  email text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone text,
  address text,
  city text,
  state text,
  pincode text check (pincode is null or char_length(trim(pincode)) between 4 and 12),
  status public.clinic_status not null default 'active',
  created_by uuid not null default auth.uid() references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index clinics_created_by_idx on public.clinics (created_by);
create index clinics_status_created_at_idx on public.clinics (status, created_at desc);

create trigger set_clinics_updated_at
  before update on public.clinics
  for each row
  execute function public.set_updated_at();

-- 5b. Clinic Members (Profiles <-> Clinics many-to-many with clinic-scoped RBAC)
create table public.clinic_members (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role public.clinic_role not null,
  status public.clinic_member_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinic_members_clinic_id_user_id_key unique (clinic_id, user_id)
);

-- Note: clinic_members_clinic_id_user_id_key already indexes leftmost column clinic_id
create index clinic_members_user_id_status_idx on public.clinic_members (user_id, status);

create trigger set_clinic_members_updated_at
  before update on public.clinic_members
  for each row
  execute function public.set_updated_at();

-- 5c. Platform Admins (Profiles -> Platform Admins 1:0..1)
create table public.platform_admins (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- 5d. Clinic Invitations (hashed tokens only, never plaintext)
create table public.clinic_invitations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  invited_by uuid not null default auth.uid() references public.profiles(id) on delete restrict,
  email text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role public.clinic_role not null,
  token_hash text not null unique check (char_length(token_hash) >= 32),
  status public.invitation_status not null default 'pending',
  expires_at timestamptz not null default (now() + interval '7 days'),
  created_at timestamptz not null default now(),
  constraint clinic_invitations_expires_after_created_check check (expires_at > created_at)
);

create index clinic_invitations_clinic_id_status_idx on public.clinic_invitations (clinic_id, status);
create index clinic_invitations_invited_by_idx on public.clinic_invitations (invited_by);
create index clinic_invitations_lower_email_status_idx on public.clinic_invitations (lower(email), status);
create unique index clinic_invitations_pending_email_uidx
  on public.clinic_invitations (clinic_id, lower(email))
  where status = 'pending';

-- 5e. Clinic Settings (Clinics -> Clinic Settings 1:1)
create table public.clinic_settings (
  clinic_id uuid primary key references public.clinics(id) on delete cascade,
  timezone text not null default 'Asia/Kolkata' check (char_length(trim(timezone)) > 0),
  currency text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  logo_url text,
  appointment_duration integer not null default 15 check (appointment_duration between 5 and 240),
  online_booking_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

create trigger set_clinic_settings_updated_at
  before update on public.clinic_settings
  for each row
  execute function public.set_updated_at();

-- 5f. Audit Logs (immutable append-only trail; preserves history via ON DELETE SET NULL)
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid references public.clinics(id) on delete set null,
  actor_id uuid references public.profiles(id) on delete set null,
  action text not null check (char_length(trim(action)) > 0),
  entity_type text not null check (char_length(trim(entity_type)) > 0),
  entity_id text,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);

create index audit_logs_clinic_id_created_at_idx on public.audit_logs (clinic_id, created_at desc);
create index audit_logs_actor_id_idx on public.audit_logs (actor_id);
create index audit_logs_entity_idx on public.audit_logs (entity_type, entity_id);
create index audit_logs_metadata_gin_idx on public.audit_logs using gin (metadata jsonb_path_ops);

-- 6. Security helper functions in unexposed private schema (avoid RLS recursion)
create or replace function private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.platform_admins pa
    where pa.user_id = (select auth.uid())
  );
$$;

create or replace function private.is_clinic_member(p_clinic_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.clinic_members cm
    where cm.clinic_id = p_clinic_id
      and cm.user_id = (select auth.uid())
      and cm.status = 'active'
  );
$$;

create or replace function private.has_clinic_role(
  p_clinic_id uuid,
  p_roles public.clinic_role[]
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
    where cm.clinic_id = p_clinic_id
      and cm.user_id = (select auth.uid())
      and cm.status = 'active'
      and cm.role = any(p_roles)
  );
$$;

create or replace function private.shares_active_clinic(p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.clinic_members me
    join public.clinic_members them
      on them.clinic_id = me.clinic_id
    where me.user_id = (select auth.uid())
      and me.status = 'active'
      and them.user_id = p_profile_id
      and them.status = 'active'
  );
$$;

grant usage on schema private to authenticated;

revoke all on function private.is_platform_admin() from public, anon;
revoke all on function private.is_clinic_member(uuid) from public, anon;
revoke all on function private.has_clinic_role(uuid, public.clinic_role[]) from public, anon;
revoke all on function private.shares_active_clinic(uuid) from public, anon;

grant execute on function private.is_platform_admin() to authenticated;
grant execute on function private.is_clinic_member(uuid) to authenticated;
grant execute on function private.has_clinic_role(uuid, public.clinic_role[]) to authenticated;
grant execute on function private.shares_active_clinic(uuid) to authenticated;

-- 7. Atomic clinic onboarding function (creates clinic + initial owner membership + settings + audit log)
create or replace function public.create_clinic_with_owner(
  p_name text,
  p_slug text,
  p_email text default null,
  p_phone text default null,
  p_address text default null,
  p_city text default null,
  p_state text default null,
  p_pincode text default null
)
returns public.clinics
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic public.clinics;
begin
  if v_user_id is null then
    raise exception 'Authentication required to create a clinic'
      using errcode = '42501';
  end if;

  if not exists (select 1 from public.profiles p where p.id = v_user_id) then
    raise exception 'User profile must exist before creating a clinic'
      using errcode = '23503';
  end if;

  insert into public.clinics (
    name,
    slug,
    email,
    phone,
    address,
    city,
    state,
    pincode,
    created_by
  )
  values (
    trim(p_name),
    lower(trim(p_slug)),
    nullif(trim(coalesce(p_email, '')), ''),
    nullif(trim(coalesce(p_phone, '')), ''),
    nullif(trim(coalesce(p_address, '')), ''),
    nullif(trim(coalesce(p_city, '')), ''),
    nullif(trim(coalesce(p_state, '')), ''),
    nullif(trim(coalesce(p_pincode, '')), ''),
    v_user_id
  )
  returning * into v_clinic;

  insert into public.clinic_members (clinic_id, user_id, role, status)
  values (v_clinic.id, v_user_id, 'owner', 'active');

  insert into public.clinic_settings (clinic_id)
  values (v_clinic.id);

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
  values (
    v_clinic.id,
    v_user_id,
    'clinic.created',
    'clinic',
    v_clinic.id::text,
    jsonb_build_object('slug', v_clinic.slug)
  );

  return v_clinic;
end;
$$;

revoke all on function public.create_clinic_with_owner(
  text, text, text, text, text, text, text, text
) from public, anon;

grant execute on function public.create_clinic_with_owner(
  text, text, text, text, text, text, text, text
) to authenticated, service_role;

-- 8. Explicit least-privilege Data API grants (opt-in required on Supabase 2026+)
revoke all on table public.profiles from anon, public;
revoke all on table public.clinics from anon, public;
revoke all on table public.clinic_members from anon, public;
revoke all on table public.platform_admins from anon, public;
revoke all on table public.clinic_invitations from anon, public;
revoke all on table public.clinic_settings from anon, public;
revoke all on table public.audit_logs from anon, public;

grant select, insert, update on table public.profiles to authenticated;
grant all on table public.profiles to service_role;

grant select, update on table public.clinics to authenticated;
grant all on table public.clinics to service_role;

grant select, insert, update, delete on table public.clinic_members to authenticated;
grant all on table public.clinic_members to service_role;

grant select on table public.platform_admins to authenticated;
grant all on table public.platform_admins to service_role;

grant select, insert, update, delete on table public.clinic_invitations to authenticated;
grant all on table public.clinic_invitations to service_role;

grant select, update on table public.clinic_settings to authenticated;
grant all on table public.clinic_settings to service_role;

grant select, insert on table public.audit_logs to authenticated;
grant all on table public.audit_logs to service_role;

-- 9. Row Level Security (deny-by-default on all 7 foundation tables)
alter table public.profiles enable row level security;
alter table public.clinics enable row level security;
alter table public.clinic_members enable row level security;
alter table public.platform_admins enable row level security;
alter table public.clinic_invitations enable row level security;
alter table public.clinic_settings enable row level security;
alter table public.audit_logs enable row level security;

-- Profiles RLS
create policy "profiles_select_own_or_clinic_teammate_or_admin"
  on public.profiles for select
  to authenticated
  using (
    (select auth.uid()) = id
    or private.shares_active_clinic(id)
    or private.is_platform_admin()
  );

create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check ((select auth.uid()) = id);

create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- Clinics RLS (creation goes exclusively through atomic create_clinic_with_owner or service_role)
create policy "clinics_select_member_or_admin"
  on public.clinics for select
  to authenticated
  using (
    private.is_clinic_member(id)
    or private.is_platform_admin()
  );

create policy "clinics_update_owner_or_manager_or_admin"
  on public.clinics for update
  to authenticated
  using (
    private.has_clinic_role(id, array['owner', 'manager']::public.clinic_role[])
    or private.is_platform_admin()
  )
  with check (
    private.has_clinic_role(id, array['owner', 'manager']::public.clinic_role[])
    or private.is_platform_admin()
  );

-- Clinic Members RLS (strict anti-escalation: users cannot self-assign privileged roles)
create policy "clinic_members_select_same_clinic_or_admin"
  on public.clinic_members for select
  to authenticated
  using (
    private.is_clinic_member(clinic_id)
    or private.is_platform_admin()
  );

create policy "clinic_members_insert_by_owner_or_manager"
  on public.clinic_members for insert
  to authenticated
  with check (
    private.is_platform_admin()
    or private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
    or (
      private.has_clinic_role(clinic_id, array['manager']::public.clinic_role[])
      and role in ('doctor', 'receptionist')
    )
  );

create policy "clinic_members_update_by_owner_or_manager"
  on public.clinic_members for update
  to authenticated
  using (
    private.is_platform_admin()
    or private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
    or (
      private.has_clinic_role(clinic_id, array['manager']::public.clinic_role[])
      and role in ('doctor', 'receptionist')
    )
  )
  with check (
    private.is_platform_admin()
    or private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
    or (
      private.has_clinic_role(clinic_id, array['manager']::public.clinic_role[])
      and role in ('doctor', 'receptionist')
    )
  );

create policy "clinic_members_delete_by_owner_or_admin"
  on public.clinic_members for delete
  to authenticated
  using (
    private.is_platform_admin()
    or (
      private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
      and user_id <> (select auth.uid())
    )
  );

-- Platform Admins RLS (read-only self/admin visibility; writes denied to all clients)
create policy "platform_admins_select_self_or_admin"
  on public.platform_admins for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    or private.is_platform_admin()
  );

-- Clinic Invitations RLS
create policy "clinic_invitations_select_owner_or_manager"
  on public.clinic_invitations for select
  to authenticated
  using (
    private.has_clinic_role(clinic_id, array['owner', 'manager']::public.clinic_role[])
    or private.is_platform_admin()
  );

create policy "clinic_invitations_insert_owner_or_manager"
  on public.clinic_invitations for insert
  to authenticated
  with check (
    (select auth.uid()) = invited_by
    and (
      private.is_platform_admin()
      or private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
      or (
        private.has_clinic_role(clinic_id, array['manager']::public.clinic_role[])
        and role in ('doctor', 'receptionist')
      )
    )
  );

create policy "clinic_invitations_update_owner_or_manager"
  on public.clinic_invitations for update
  to authenticated
  using (
    private.has_clinic_role(clinic_id, array['owner', 'manager']::public.clinic_role[])
    or private.is_platform_admin()
  )
  with check (
    private.is_platform_admin()
    or private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
    or (
      private.has_clinic_role(clinic_id, array['manager']::public.clinic_role[])
      and role in ('doctor', 'receptionist')
    )
  );

create policy "clinic_invitations_delete_owner_or_admin"
  on public.clinic_invitations for delete
  to authenticated
  using (
    private.has_clinic_role(clinic_id, array['owner']::public.clinic_role[])
    or private.is_platform_admin()
  );

-- Clinic Settings RLS
create policy "clinic_settings_select_member_or_admin"
  on public.clinic_settings for select
  to authenticated
  using (
    private.is_clinic_member(clinic_id)
    or private.is_platform_admin()
  );

create policy "clinic_settings_update_owner_or_manager_or_admin"
  on public.clinic_settings for update
  to authenticated
  using (
    private.has_clinic_role(clinic_id, array['owner', 'manager']::public.clinic_role[])
    or private.is_platform_admin()
  )
  with check (
    private.has_clinic_role(clinic_id, array['owner', 'manager']::public.clinic_role[])
    or private.is_platform_admin()
  );

-- Audit Logs RLS (append-only; updates and deletes denied to all non-service clients)
create policy "audit_logs_select_clinic_owner_manager_or_admin"
  on public.audit_logs for select
  to authenticated
  using (
    (
      clinic_id is not null
      and private.has_clinic_role(clinic_id, array['owner', 'manager']::public.clinic_role[])
    )
    or private.is_platform_admin()
  );

create policy "audit_logs_insert_scoped"
  on public.audit_logs for insert
  to authenticated
  with check (
    (select auth.uid()) = actor_id
    and (
      (clinic_id is not null and private.is_clinic_member(clinic_id))
      or (clinic_id is null and private.is_platform_admin())
    )
  );
