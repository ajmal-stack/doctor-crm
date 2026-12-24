-- =============================================================================
-- Phase 3.2 Part 1 — Patient Schema, Counters, Triggers, RLS & Rate Buckets
-- Strictly additive migration preserving all Phase 1–3.1 objects.
-- =============================================================================

-- 1. New Patient Enums
create type public.patient_status as enum ('active', 'archived');
create type public.patient_gender as enum ('male', 'female', 'other', 'prefer_not_to_say');
create type public.patient_contact_relation as enum (
  'parent', 'spouse', 'child', 'sibling', 'guardian', 'other'
);

-- 2. Internal Per-Clinic Patient Sequence Counters (private schema only)
create table private.clinic_patient_counters (
  clinic_id uuid primary key references public.clinics(id) on delete cascade,
  last_value bigint not null default 0 check (last_value >= 0 and last_value <= 9999999999),
  updated_at timestamptz not null default now()
);

alter table private.clinic_patient_counters enable row level security;
revoke all on table private.clinic_patient_counters
  from public, anon, authenticated;
grant all on table private.clinic_patient_counters
  to postgres, service_role;

-- 3. Clinic-Scoped Patient Demographics Table (no global identity, no blood_group, no clinical data)
create table public.patients (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  patient_code text not null check (patient_code ~ '^PAT-[0-9]{6,10}$'),
  full_name text not null check (
    pg_catalog.char_length(pg_catalog.btrim(full_name)) between 1 and 120
    and full_name = pg_catalog.btrim(full_name)
    and full_name !~ E'[\\x01-\\x1F\\x7F]'
  ),
  date_of_birth date check (
    date_of_birth is null
    or (date_of_birth >= date '1900-01-01' and date_of_birth <= current_date + 1)
  ),
  approximate_birth_year smallint check (
    approximate_birth_year is null
    or (
      approximate_birth_year >= 1900
      and approximate_birth_year <= extract(year from (current_date + 1))::integer
    )
  ),
  gender public.patient_gender,
  phone text check (
    phone is null or phone ~ '^\+91[1-9][0-9]{9}$'
  ),
  email text check (
    email is null
    or (
      email = lower(pg_catalog.btrim(email))
      and pg_catalog.char_length(email) <= 254
      and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    )
  ),
  address text check (
    address is null
    or (
      address = pg_catalog.btrim(address)
      and pg_catalog.char_length(address) between 1 and 300
      and address !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  emergency_contact_name text check (
    emergency_contact_name is null
    or (
      pg_catalog.char_length(pg_catalog.btrim(emergency_contact_name)) between 1 and 120
      and emergency_contact_name = pg_catalog.btrim(emergency_contact_name)
      and emergency_contact_name !~ E'[\\x01-\\x1F\\x7F]'
    )
  ),
  emergency_contact_phone text check (
    emergency_contact_phone is null or emergency_contact_phone ~ '^\+91[1-9][0-9]{9}$'
  ),
  emergency_contact_relation public.patient_contact_relation,
  status public.patient_status not null default 'active',
  version integer not null default 1 check (version >= 1),
  registration_idempotency_key uuid,
  registration_request_hash text check (
    registration_request_hash is null or registration_request_hash ~ '^[0-9a-f]{64}$'
  ),
  created_by uuid not null references public.profiles(id) on delete restrict,
  updated_by uuid references public.profiles(id) on delete set null,
  archived_by uuid references public.profiles(id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint patients_clinic_code_key unique (clinic_id, patient_code),
  constraint patients_clinic_id_id_key unique (clinic_id, id),
  constraint patients_dob_approx_xor_check check (
    not (date_of_birth is not null and approximate_birth_year is not null)
  ),
  constraint patients_emergency_relation_check check (
    emergency_contact_relation is null
    or emergency_contact_name is not null
    or emergency_contact_phone is not null
  ),
  constraint patients_status_archived_check check (
    (status = 'active'::public.patient_status and archived_at is null and archived_by is null)
    or (status = 'archived'::public.patient_status and archived_at is not null)
  ),
  constraint patients_idempotency_pair_check check (
    (registration_idempotency_key is null) = (registration_request_hash is null)
  )
);

create index patients_clinic_status_created_idx
  on public.patients (clinic_id, status, created_at desc, id desc);
create index patients_clinic_phone_idx
  on public.patients (clinic_id, phone) where phone is not null;
create index patients_clinic_lower_name_idx
  on public.patients (clinic_id, lower(full_name) text_pattern_ops);
create index patients_clinic_dob_idx
  on public.patients (clinic_id, date_of_birth) where date_of_birth is not null;
create unique index patients_clinic_idempotency_key_idx
  on public.patients (clinic_id, registration_idempotency_key)
  where registration_idempotency_key is not null;
create index patients_created_by_idx
  on public.patients (created_by);
create index patients_updated_by_idx
  on public.patients (updated_by) where updated_by is not null;
create index patients_archived_by_idx
  on public.patients (archived_by) where archived_by is not null;

create trigger set_patients_updated_at
  before update on public.patients
  for each row
  execute function public.set_updated_at();

-- 4. Immutability BEFORE Trigger (blocks cross-clinic reassignment & immutable columns)
create or replace function private.guard_patient_invariants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.id is distinct from new.id
     or old.clinic_id is distinct from new.clinic_id
     or old.patient_code is distinct from new.patient_code
     or old.created_by is distinct from new.created_by
     or old.created_at is distinct from new.created_at
     or old.registration_idempotency_key is distinct from new.registration_idempotency_key
     or old.registration_request_hash is distinct from new.registration_request_hash then
    raise exception 'Immutable patient identity fields cannot be modified'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function private.guard_patient_invariants()
  from public, anon, authenticated, service_role;

drop trigger if exists guard_patient_invariants on public.patients;
create trigger guard_patient_invariants
  before update on public.patients
  for each row
  execute function private.guard_patient_invariants();

-- 5. Active Practitioner Helper & Strict RPC-Only Table Grants + Defense-in-Depth RLS
create or replace function private.is_active_clinic_practitioner(
  p_clinic_id uuid,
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
    from public.clinics c
    join public.clinic_members cm on cm.clinic_id = c.id
    join public.clinic_doctors cd
      on cd.clinic_id = c.id
     and cd.clinic_member_id = cm.id
     and cd.user_id = cm.user_id
    where c.id = p_clinic_id
      and c.status = 'active'::public.clinic_status
      and cm.user_id = p_user_id
      and cm.status = 'active'::public.clinic_member_status
      and cm.role in ('owner'::public.clinic_role, 'doctor'::public.clinic_role)
      and cd.status = 'active'::public.clinic_doctor_status
  );
$$;

revoke all on function private.is_active_clinic_practitioner(uuid, uuid)
  from public, anon;
grant execute on function private.is_active_clinic_practitioner(uuid, uuid)
  to authenticated, service_role;

alter table public.patients enable row level security;

revoke all on table public.patients from public, anon, authenticated;
grant all on table public.patients to service_role;

create policy "patients_select_authorized"
  on public.patients for select
  to authenticated
  using (
    (
      private.has_clinic_role(clinic_id, array['owner', 'manager']::public.clinic_role[])
      or (
        status = 'active'::public.patient_status
        and (
          private.has_clinic_role(clinic_id, array['receptionist']::public.clinic_role[])
          or (
            private.has_clinic_role(clinic_id, array['doctor']::public.clinic_role[])
            and private.is_active_clinic_practitioner(clinic_id)
          )
        )
      )
    )
  );

-- 6. Internal Patient Helpers (Normalization, Hashing, Counter Allocation)
create or replace function private.normalize_indian_phone(p_raw text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_compact text := pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(p_raw, '')), '[\s\-().]+', '', 'g');
  v_match text[];
  v_digits text;
begin
  if v_compact = '' then
    return null;
  end if;

  if v_compact !~ '^\+?\d+$' then
    return null;
  end if;

  v_match := pg_catalog.regexp_match(v_compact, '^(?:\+?91|0)?([6-9]\d{9})$');
  if v_match is null then
    v_match := pg_catalog.regexp_match(v_compact, '^(?:\+?91|0)([1-9]\d{9})$');
  end if;

  if v_match is null then
    return null;
  end if;

  v_digits := v_match[1];
  if v_digits is null or v_digits ~ '^(\d)\1{9}$' then
    return null;
  end if;

  return '+91' || v_digits;
end;
$$;

revoke all on function private.normalize_indian_phone(text)
  from public, anon;
grant execute on function private.normalize_indian_phone(text)
  to service_role;

create or replace function private.compute_patient_registration_hash(
  p_clinic_id uuid,
  p_full_name text,
  p_date_of_birth date,
  p_approximate_birth_year integer,
  p_gender public.patient_gender,
  p_phone text,
  p_email text,
  p_address text,
  p_emergency_contact_name text,
  p_emergency_contact_phone text,
  p_emergency_contact_relation public.patient_contact_relation
)
returns text
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.encode(
    extensions.digest(
      convert_to(
        pg_catalog.jsonb_build_object(
          'clinic_id', p_clinic_id,
          'full_name', p_full_name,
          'date_of_birth', p_date_of_birth,
          'approximate_birth_year', p_approximate_birth_year,
          'gender', p_gender,
          'phone', p_phone,
          'email', p_email,
          'address', p_address,
          'emergency_contact_name', p_emergency_contact_name,
          'emergency_contact_phone', p_emergency_contact_phone,
          'emergency_contact_relation', p_emergency_contact_relation
        )::text,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  );
$$;

revoke all on function private.compute_patient_registration_hash(
  uuid, text, date, integer, public.patient_gender, text, text, text, text, text, public.patient_contact_relation
) from public, anon, authenticated;
grant execute on function private.compute_patient_registration_hash(
  uuid, text, date, integer, public.patient_gender, text, text, text, text, text, public.patient_contact_relation
) to service_role;

create or replace function private.next_patient_code(p_clinic_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_next bigint;
begin
  insert into private.clinic_patient_counters as cpc (clinic_id, last_value, updated_at)
  values (p_clinic_id, 1, now())
  on conflict (clinic_id) do update
    set last_value = cpc.last_value + 1,
        updated_at = now()
    where cpc.last_value < 9999999999
  returning cpc.last_value into v_next;

  if not found then
    raise exception 'Clinic patient identifier limit has been reached'
      using errcode = '54000';
  end if;

  return 'PAT-' || pg_catalog.lpad(
    v_next::text,
    pg_catalog.greatest(6, pg_catalog.char_length(v_next::text)),
    '0'
  );
end;
$$;

revoke all on function private.next_patient_code(uuid)
  from public, anon, authenticated;
grant execute on function private.next_patient_code(uuid)
  to service_role;

-- 7. Extend Rate-Limit Buckets (preserving all Phase 2.5 and Phase 3.1 buckets)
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
    when 'patient_create' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'patient_update' then
      v_limit := 90;
      v_window_seconds := 600;
    when 'patient_status_update' then
      v_limit := 30;
      v_window_seconds := 600;
    when 'patient_duplicate_check' then
      v_limit := 60;
      v_window_seconds := 600;
    when 'patient_directory_read' then
      v_limit := 120;
      v_window_seconds := 600;
    when 'patient_detail_read' then
      v_limit := 90;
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
