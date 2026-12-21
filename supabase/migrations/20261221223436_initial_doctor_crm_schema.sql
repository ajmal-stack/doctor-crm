-- Initial Doctor CRM schema: profiles, doctors, patients, appointments, interactions
-- Follows Postgres & Supabase security/performance best practices.

create schema if not exists private;

-- Updated-at trigger helper (SECURITY INVOKER, empty search_path)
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

-- 1. Profiles (1:1 with auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text not null default '',
  role text not null default 'doctor' check (role in ('admin', 'doctor', 'staff')),
  phone text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger set_profiles_updated_at
  before update on public.profiles
  for each row
  execute function public.set_updated_at();

-- Automatically provision a profile row when a new auth user signs up
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function private.handle_new_user() from public, anon, authenticated, service_role;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function private.handle_new_user();

-- 2. Doctors
create table if not exists public.doctors (
  id bigint generated always as identity primary key,
  user_id uuid unique references public.profiles(id) on delete set null,
  created_by uuid not null default auth.uid() references public.profiles(id) on delete restrict,
  full_name text not null,
  specialty text not null,
  license_number text unique,
  email text,
  phone text,
  consultation_fee numeric(10, 2) not null default 0 check (consultation_fee >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists doctors_created_by_idx on public.doctors (created_by);
create index if not exists doctors_active_specialty_idx on public.doctors (is_active, specialty);

create trigger set_doctors_updated_at
  before update on public.doctors
  for each row
  execute function public.set_updated_at();

-- 3. Patients
create table if not exists public.patients (
  id bigint generated always as identity primary key,
  primary_doctor_id bigint references public.doctors(id) on delete set null,
  created_by uuid not null default auth.uid() references public.profiles(id) on delete restrict,
  full_name text not null,
  email text,
  phone text,
  date_of_birth date,
  gender text check (gender in ('male', 'female', 'other', 'prefer_not_to_say')),
  lead_status text not null default 'new' check (lead_status in ('new', 'contacted', 'scheduled', 'active', 'inactive')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists patients_primary_doctor_id_idx on public.patients (primary_doctor_id);
create index if not exists patients_created_by_idx on public.patients (created_by);
create index if not exists patients_lead_status_created_at_idx on public.patients (lead_status, created_at desc);

create trigger set_patients_updated_at
  before update on public.patients
  for each row
  execute function public.set_updated_at();

-- 4. Appointments
create table if not exists public.appointments (
  id bigint generated always as identity primary key,
  doctor_id bigint not null references public.doctors(id) on delete restrict,
  patient_id bigint not null references public.patients(id) on delete cascade,
  created_by uuid not null default auth.uid() references public.profiles(id) on delete restrict,
  scheduled_at timestamptz not null,
  duration_minutes integer not null default 30 check (duration_minutes > 0 and duration_minutes <= 480),
  status text not null default 'scheduled' check (status in ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show')),
  visit_type text not null default 'in_person' check (visit_type in ('in_person', 'telehealth', 'follow_up')),
  reason text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists appointments_doctor_id_scheduled_at_idx on public.appointments (doctor_id, scheduled_at);
create index if not exists appointments_patient_id_scheduled_at_idx on public.appointments (patient_id, scheduled_at desc);
create index if not exists appointments_created_by_idx on public.appointments (created_by);
create index if not exists appointments_status_scheduled_at_idx on public.appointments (status, scheduled_at);

create trigger set_appointments_updated_at
  before update on public.appointments
  for each row
  execute function public.set_updated_at();

-- 5. Interactions (CRM timeline & follow-ups)
create table if not exists public.interactions (
  id bigint generated always as identity primary key,
  patient_id bigint not null references public.patients(id) on delete cascade,
  doctor_id bigint references public.doctors(id) on delete set null,
  appointment_id bigint references public.appointments(id) on delete set null,
  created_by uuid not null default auth.uid() references public.profiles(id) on delete restrict,
  channel text not null check (channel in ('call', 'email', 'sms', 'whatsapp', 'in_person', 'note')),
  direction text not null default 'outbound' check (direction in ('inbound', 'outbound', 'internal')),
  subject text,
  summary text not null,
  follow_up_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists interactions_patient_id_created_at_idx on public.interactions (patient_id, created_at desc);
create index if not exists interactions_doctor_id_idx on public.interactions (doctor_id);
create index if not exists interactions_appointment_id_idx on public.interactions (appointment_id);
create index if not exists interactions_created_by_idx on public.interactions (created_by);
create index if not exists interactions_follow_up_at_idx on public.interactions (follow_up_at) where follow_up_at is not null;

create trigger set_interactions_updated_at
  before update on public.interactions
  for each row
  execute function public.set_updated_at();

-- Explicit Data API privileges (opt-in required on Supabase 2026+ projects)
revoke all on table public.profiles from anon, public;
revoke all on table public.doctors from anon, public;
revoke all on table public.patients from anon, public;
revoke all on table public.appointments from anon, public;
revoke all on table public.interactions from anon, public;

grant select, insert, update on table public.profiles to authenticated;
grant all on table public.profiles to service_role;

grant select, insert, update, delete on table public.doctors to authenticated, service_role;
grant select, insert, update, delete on table public.patients to authenticated, service_role;
grant select, insert, update, delete on table public.appointments to authenticated, service_role;
grant select, insert, update, delete on table public.interactions to authenticated, service_role;

grant usage, select on all sequences in schema public to authenticated, service_role;

-- Row Level Security
alter table public.profiles enable row level security;
alter table public.doctors enable row level security;
alter table public.patients enable row level security;
alter table public.appointments enable row level security;
alter table public.interactions enable row level security;

-- Profiles RLS
create policy "profiles_select_own"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = id);

create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check ((select auth.uid()) = id);

create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- Doctors RLS
create policy "doctors_select_owner_or_creator"
  on public.doctors for select
  to authenticated
  using (
    (select auth.uid()) = user_id
    or (select auth.uid()) = created_by
  );

create policy "doctors_insert_creator"
  on public.doctors for insert
  to authenticated
  with check ((select auth.uid()) = created_by);

create policy "doctors_update_owner_or_creator"
  on public.doctors for update
  to authenticated
  using (
    (select auth.uid()) = user_id
    or (select auth.uid()) = created_by
  )
  with check (
    (select auth.uid()) = user_id
    or (select auth.uid()) = created_by
  );

create policy "doctors_delete_creator"
  on public.doctors for delete
  to authenticated
  using ((select auth.uid()) = created_by);

-- Patients RLS
create policy "patients_select_accessible"
  on public.patients for select
  to authenticated
  using (
    (select auth.uid()) = created_by
    or exists (
      select 1 from public.doctors d
      where d.id = primary_doctor_id
        and d.user_id = (select auth.uid())
    )
  );

create policy "patients_insert_creator"
  on public.patients for insert
  to authenticated
  with check ((select auth.uid()) = created_by);

create policy "patients_update_accessible"
  on public.patients for update
  to authenticated
  using (
    (select auth.uid()) = created_by
    or exists (
      select 1 from public.doctors d
      where d.id = primary_doctor_id
        and d.user_id = (select auth.uid())
    )
  )
  with check (
    (select auth.uid()) = created_by
    or exists (
      select 1 from public.doctors d
      where d.id = primary_doctor_id
        and d.user_id = (select auth.uid())
    )
  );

create policy "patients_delete_creator"
  on public.patients for delete
  to authenticated
  using ((select auth.uid()) = created_by);

-- Appointments RLS
create policy "appointments_select_accessible"
  on public.appointments for select
  to authenticated
  using (
    (select auth.uid()) = created_by
    or exists (
      select 1 from public.doctors d
      where d.id = doctor_id
        and d.user_id = (select auth.uid())
    )
  );

create policy "appointments_insert_creator"
  on public.appointments for insert
  to authenticated
  with check ((select auth.uid()) = created_by);

create policy "appointments_update_accessible"
  on public.appointments for update
  to authenticated
  using (
    (select auth.uid()) = created_by
    or exists (
      select 1 from public.doctors d
      where d.id = doctor_id
        and d.user_id = (select auth.uid())
    )
  )
  with check (
    (select auth.uid()) = created_by
    or exists (
      select 1 from public.doctors d
      where d.id = doctor_id
        and d.user_id = (select auth.uid())
    )
  );

create policy "appointments_delete_creator"
  on public.appointments for delete
  to authenticated
  using ((select auth.uid()) = created_by);

-- Interactions RLS
create policy "interactions_select_accessible"
  on public.interactions for select
  to authenticated
  using (
    (select auth.uid()) = created_by
    or exists (
      select 1 from public.doctors d
      where d.id = doctor_id
        and d.user_id = (select auth.uid())
    )
  );

create policy "interactions_insert_creator"
  on public.interactions for insert
  to authenticated
  with check ((select auth.uid()) = created_by);

create policy "interactions_update_accessible"
  on public.interactions for update
  to authenticated
  using (
    (select auth.uid()) = created_by
    or exists (
      select 1 from public.doctors d
      where d.id = doctor_id
        and d.user_id = (select auth.uid())
    )
  )
  with check (
    (select auth.uid()) = created_by
    or exists (
      select 1 from public.doctors d
      where d.id = doctor_id
        and d.user_id = (select auth.uid())
    )
  );

create policy "interactions_delete_creator"
  on public.interactions for delete
  to authenticated
  using ((select auth.uid()) = created_by);
