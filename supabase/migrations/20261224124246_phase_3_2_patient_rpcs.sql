-- =============================================================================
-- Phase 3.2 Part 2 — Patient Management Private RPC Cores & Public Wrappers
-- =============================================================================

-- 1. Server-Paginated, Rate-Limited Patient Directory Search (Keyset Pagination)
create or replace function private.get_clinic_patients(
  p_clinic_id uuid,
  p_search text default null,
  p_status_filter public.patient_status default null,
  p_cursor_created_at timestamptz default null,
  p_cursor_id uuid default null,
  p_page_size integer default 20
)
returns table (
  id uuid,
  clinic_id uuid,
  patient_code text,
  full_name text,
  gender public.patient_gender,
  date_of_birth date,
  approximate_birth_year smallint,
  phone text,
  status public.patient_status,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  has_more boolean
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_can_view_history boolean := false;
  v_can_view_contact boolean := false;
  v_rl record;
  v_limit integer := least(greatest(coalesce(p_page_size, 20), 1), 50);
  v_search text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_search, ''), '\s+', ' ', 'g'));
  v_search_mode text := 'none';
  v_escaped text := '';
  v_normalized_phone text := null;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_clinic_id is null then
    raise exception 'Clinic identifier is required' using errcode = '22023';
  end if;

  if (p_cursor_created_at is null) is distinct from (p_cursor_id is null) then
    raise exception 'Provide both keyset cursor fields together' using errcode = '22023';
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    raise exception 'Verified email is required' using errcode = '42501';
  end if;

  select * into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable' using errcode = '42501';
  end if;

  select * into v_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status;

  if not found then
    raise exception 'You are not authorized to view patients for this clinic' using errcode = '42501';
  end if;

  if v_member.role = 'doctor'::public.clinic_role
     and not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
    raise exception 'An active clinic doctor association is required to view patients' using errcode = '42501';
  end if;

  v_can_view_history := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role);
  v_can_view_contact := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);

  select *
  into v_rl
  from private.consume_rate_limit('patient_directory_read', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many patient directory requests. Please wait before searching again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object(
        'status', 429,
        'headers', pg_catalog.json_build_object('Retry-After', v_rl.retry_after_seconds::text)
      )::text;
  end if;

  if pg_catalog.char_length(v_search) > 120 then
    raise exception 'Search query must be 120 characters or fewer' using errcode = '22023';
  end if;

  if v_search <> '' then
    if upper(v_search) ~ '^PAT-[0-9]{1,10}$' then
      v_search_mode := 'code_prefix';
      v_search := upper(v_search);
    else
      v_normalized_phone := case
        when v_can_view_contact then private.normalize_indian_phone(v_search)
        else null
      end;
      if v_normalized_phone is not null then
        v_search_mode := 'phone_exact';
      elsif pg_catalog.char_length(v_search) = 1 then
        v_search_mode := 'name_exact';
      else
        v_search_mode := 'name_prefix';
        v_escaped := pg_catalog.regexp_replace(v_search, '([%_\\])', '\\\1', 'g');
      end if;
    end if;
  end if;

  if not v_can_view_history and p_status_filter = 'archived'::public.patient_status then
    return;
  end if;

  return query
  with page_plus as (
    select
      p.id,
      p.clinic_id,
      p.patient_code,
      p.full_name,
      p.gender,
      p.date_of_birth,
      p.approximate_birth_year,
      case when v_can_view_contact then p.phone else null::text end as phone,
      p.status,
      p.version,
      p.created_at,
      p.updated_at
    from public.patients p
    where p.clinic_id = p_clinic_id
      and (
        case
          when v_can_view_history then (p_status_filter is null or p.status = p_status_filter)
          else p.status = 'active'::public.patient_status
        end
      )
      and (
        v_search_mode = 'none'
        or (v_search_mode = 'code_prefix' and upper(p.patient_code) like v_search || '%')
        or (v_search_mode = 'phone_exact' and p.phone = v_normalized_phone)
        or (v_search_mode = 'name_exact' and lower(p.full_name) = lower(v_search))
        or (v_search_mode = 'name_prefix' and lower(p.full_name) like lower(v_escaped) || '%' escape '\')
      )
      and (
        p_cursor_created_at is null
        or (p.created_at, p.id) < (p_cursor_created_at, p_cursor_id)
      )
    order by p.created_at desc, p.id desc
    limit v_limit + 1
  ),
  meta as (
    select (count(*) > v_limit) as has_more from page_plus
  )
  select
    pp.id,
    pp.clinic_id,
    pp.patient_code,
    pp.full_name,
    pp.gender,
    pp.date_of_birth,
    pp.approximate_birth_year,
    pp.phone,
    pp.status,
    pp.version,
    pp.created_at,
    pp.updated_at,
    m.has_more
  from page_plus pp
  cross join meta m
  order by pp.created_at desc, pp.id desc
  limit v_limit;
end;
$$;

revoke all on function private.get_clinic_patients(uuid, text, public.patient_status, timestamptz, uuid, integer)
  from public, anon;
grant execute on function private.get_clinic_patients(uuid, text, public.patient_status, timestamptz, uuid, integer)
  to authenticated, service_role;

create or replace function public.get_clinic_patients(
  p_clinic_id uuid,
  p_search text default null,
  p_status_filter public.patient_status default null,
  p_cursor_created_at timestamptz default null,
  p_cursor_id uuid default null,
  p_page_size integer default 20
)
returns table (
  id uuid,
  clinic_id uuid,
  patient_code text,
  full_name text,
  gender public.patient_gender,
  date_of_birth date,
  approximate_birth_year smallint,
  phone text,
  status public.patient_status,
  version integer,
  created_at timestamptz,
  updated_at timestamptz,
  has_more boolean
)
language sql
volatile
set search_path = ''
as $$
  select * from private.get_clinic_patients(
    p_clinic_id,
    p_search,
    p_status_filter,
    p_cursor_created_at,
    p_cursor_id,
    p_page_size
  );
$$;

revoke all on function public.get_clinic_patients(uuid, text, public.patient_status, timestamptz, uuid, integer)
  from public, anon;
grant execute on function public.get_clinic_patients(uuid, text, public.patient_status, timestamptz, uuid, integer)
  to authenticated, service_role;

-- 2. Single Patient Details Lookup (Rate-Limited, Role-Filtered, Audited on Success)
create or replace function private.get_clinic_patient_details(
  p_clinic_id uuid,
  p_patient_id uuid
)
returns table (
  id uuid,
  clinic_id uuid,
  patient_code text,
  full_name text,
  gender public.patient_gender,
  date_of_birth date,
  approximate_birth_year smallint,
  clinic_timezone text,
  phone text,
  email text,
  address text,
  emergency_contact_name text,
  emergency_contact_phone text,
  emergency_contact_relation public.patient_contact_relation,
  status public.patient_status,
  version integer,
  archived_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  created_by_name text,
  updated_by_name text
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_clinic_tz text := 'Asia/Kolkata';
  v_member public.clinic_members;
  v_can_view_history boolean := false;
  v_can_view_contact boolean := false;
  v_rl record;
  v_row public.patients;
  v_created_by_name text;
  v_updated_by_name text;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_clinic_id is null or p_patient_id is null then
    raise exception 'Clinic and patient identifiers are required' using errcode = '22023';
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    raise exception 'Verified email is required' using errcode = '42501';
  end if;

  select * into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable' using errcode = '42501';
  end if;

  select * into v_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status;

  if not found then
    raise exception 'You are not authorized to view patients for this clinic' using errcode = '42501';
  end if;

  if v_member.role = 'doctor'::public.clinic_role
     and not private.is_active_clinic_practitioner(p_clinic_id, v_user_id) then
    raise exception 'An active clinic doctor association is required to view patients' using errcode = '42501';
  end if;

  v_can_view_history := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role);
  v_can_view_contact := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);

  select *
  into v_rl
  from private.consume_rate_limit('patient_detail_read', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many patient detail requests. Please wait before trying again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object(
        'status', 429,
        'headers', pg_catalog.json_build_object('Retry-After', v_rl.retry_after_seconds::text)
      )::text;
  end if;

  select coalesce(cs.timezone, 'Asia/Kolkata')
  into v_clinic_tz
  from public.clinic_settings cs
  where cs.clinic_id = p_clinic_id;

  select p.*
  into v_row
  from public.patients p
  where p.clinic_id = p_clinic_id
    and p.id = p_patient_id
    and (
      v_can_view_history
      or p.status = 'active'::public.patient_status
    );

  if not found then
    return;
  end if;

  select nullif(pg_catalog.btrim(pr.full_name), '')
  into v_created_by_name
  from public.profiles pr
  where pr.id = v_row.created_by;

  if v_row.updated_by is not null then
    select nullif(pg_catalog.btrim(pr.full_name), '')
    into v_updated_by_name
    from public.profiles pr
    where pr.id = v_row.updated_by;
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
    p_clinic_id,
    v_user_id,
    'patient.viewed',
    'patient',
    v_row.id::text,
    pg_catalog.jsonb_build_object(
      'patient_code', v_row.patient_code,
      'actor_role', v_member.role,
      'contact_included', v_can_view_contact
    )
  );

  return query
  select
    v_row.id,
    v_row.clinic_id,
    v_row.patient_code,
    v_row.full_name,
    v_row.gender,
    v_row.date_of_birth,
    v_row.approximate_birth_year,
    v_clinic_tz,
    case when v_can_view_contact then v_row.phone else null::text end,
    case when v_can_view_contact then v_row.email else null::text end,
    case when v_can_view_contact then v_row.address else null::text end,
    case when v_can_view_contact then v_row.emergency_contact_name else null::text end,
    case when v_can_view_contact then v_row.emergency_contact_phone else null::text end,
    case when v_can_view_contact then v_row.emergency_contact_relation else null::public.patient_contact_relation end,
    v_row.status,
    v_row.version,
    v_row.archived_at,
    v_row.created_at,
    v_row.updated_at,
    v_created_by_name,
    v_updated_by_name;
end;
$$;

revoke all on function private.get_clinic_patient_details(uuid, uuid)
  from public, anon;
grant execute on function private.get_clinic_patient_details(uuid, uuid)
  to authenticated, service_role;

create or replace function public.get_clinic_patient_details(
  p_clinic_id uuid,
  p_patient_id uuid
)
returns table (
  id uuid,
  clinic_id uuid,
  patient_code text,
  full_name text,
  gender public.patient_gender,
  date_of_birth date,
  approximate_birth_year smallint,
  clinic_timezone text,
  phone text,
  email text,
  address text,
  emergency_contact_name text,
  emergency_contact_phone text,
  emergency_contact_relation public.patient_contact_relation,
  status public.patient_status,
  version integer,
  archived_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  created_by_name text,
  updated_by_name text
)
language sql
volatile
set search_path = ''
as $$
  select * from private.get_clinic_patient_details(p_clinic_id, p_patient_id);
$$;

revoke all on function public.get_clinic_patient_details(uuid, uuid)
  from public, anon;
grant execute on function public.get_clinic_patient_details(uuid, uuid)
  to authenticated, service_role;

-- 3. Non-Blocking Duplicate Detection with Archived Match Privacy
create or replace function private.check_patient_duplicates(
  p_clinic_id uuid,
  p_full_name text default null,
  p_phone text default null,
  p_date_of_birth date default null,
  p_patient_code text default null
)
returns table (
  patient_id uuid,
  patient_code text,
  full_name text,
  date_of_birth date,
  approximate_birth_year smallint,
  phone text,
  status public.patient_status,
  match_reasons text[],
  can_open_record boolean
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_can_view_history boolean := false;
  v_rl record;
  v_name text := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_full_name, ''), '\s+', ' ', 'g')), '');
  v_phone text := private.normalize_indian_phone(p_phone);
  v_code text := nullif(upper(pg_catalog.btrim(coalesce(p_patient_code, ''))), '');
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_clinic_id is null then
    raise exception 'Clinic identifier is required' using errcode = '22023';
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    raise exception 'Verified email is required' using errcode = '42501';
  end if;

  select * into v_clinic
  from public.clinics c
  where c.id = p_clinic_id;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    raise exception 'Clinic is unavailable' using errcode = '42501';
  end if;

  select * into v_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role);

  if not found then
    raise exception 'Only active clinic owners, managers, and receptionists can run duplicate patient checks'
      using errcode = '42501';
  end if;

  v_can_view_history := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role);

  select *
  into v_rl
  from private.consume_rate_limit('patient_duplicate_check', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object(
        'code', 'RATE_LIMITED',
        'message', 'Too many duplicate patient checks. Please wait before trying again.',
        'details', 'Rate limit exceeded',
        'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds)
      )::text,
      detail = pg_catalog.json_build_object(
        'status', 429,
        'headers', pg_catalog.json_build_object('Retry-After', v_rl.retry_after_seconds::text)
      )::text;
  end if;

  if v_code is null and v_phone is null and (v_name is null or p_date_of_birth is null) then
    return;
  end if;

  return query
  with scored as (
    select
      p.id as raw_id,
      p.patient_code as raw_code,
      p.full_name as raw_name,
      p.date_of_birth as raw_dob,
      p.approximate_birth_year as raw_approx_year,
      p.phone as raw_phone,
      p.status as raw_status,
      p.created_at,
      array_remove(array[
        case when v_code is not null and upper(p.patient_code) = v_code then 'Exact patient code match' end,
        case when v_phone is not null and p.phone = v_phone and v_name is not null and lower(p.full_name) = lower(v_name)
          then 'Matching phone number and patient name' end,
        case when v_name is not null and p_date_of_birth is not null and lower(p.full_name) = lower(v_name) and p.date_of_birth = p_date_of_birth
          then 'Matching full name and date of birth' end,
        case when v_phone is not null and p.phone = v_phone and (v_name is null or lower(p.full_name) <> lower(v_name))
          then 'Shared phone number' end
      ], null::text) as reasons,
      (
        (case when v_code is not null and upper(p.patient_code) = v_code then 100 else 0 end)
        + (case when v_phone is not null and p.phone = v_phone and v_name is not null and lower(p.full_name) = lower(v_name) then 90 else 0 end)
        + (case when v_name is not null and p_date_of_birth is not null and lower(p.full_name) = lower(v_name) and p.date_of_birth = p_date_of_birth then 80 else 0 end)
        + (case when v_phone is not null and p.phone = v_phone then 30 else 0 end)
      ) as match_score
    from public.patients p
    where p.clinic_id = p_clinic_id
      and (
        (v_code is not null and upper(p.patient_code) = v_code)
        or (v_phone is not null and p.phone = v_phone)
        or (
          v_name is not null
          and p_date_of_birth is not null
          and lower(p.full_name) = lower(v_name)
          and p.date_of_birth = p_date_of_birth
        )
      )
  )
  select
    case
      when s.raw_status = 'archived'::public.patient_status and not v_can_view_history then null::uuid
      else s.raw_id
    end as patient_id,
    case
      when s.raw_status = 'archived'::public.patient_status and not v_can_view_history then null::text
      else s.raw_code
    end as patient_code,
    case
      when s.raw_status = 'archived'::public.patient_status and not v_can_view_history then 'Archived clinic record match'
      else s.raw_name
    end as full_name,
    case
      when s.raw_status = 'archived'::public.patient_status and not v_can_view_history then null::date
      else s.raw_dob
    end as date_of_birth,
    case
      when s.raw_status = 'archived'::public.patient_status and not v_can_view_history then null::smallint
      else s.raw_approx_year
    end as approximate_birth_year,
    case
      when s.raw_status = 'archived'::public.patient_status and not v_can_view_history then null::text
      else s.raw_phone
    end as phone,
    s.raw_status as status,
    s.reasons as match_reasons,
    (s.raw_status = 'active'::public.patient_status or v_can_view_history) as can_open_record
  from scored s
  where cardinality(s.reasons) > 0
  order by s.match_score desc, s.raw_status asc, s.created_at desc, s.raw_id desc
  limit 5;
end;
$$;

revoke all on function private.check_patient_duplicates(uuid, text, text, date, text)
  from public, anon;
grant execute on function private.check_patient_duplicates(uuid, text, text, date, text)
  to authenticated, service_role;

create or replace function public.check_patient_duplicates(
  p_clinic_id uuid,
  p_full_name text default null,
  p_phone text default null,
  p_date_of_birth date default null,
  p_patient_code text default null
)
returns table (
  patient_id uuid,
  patient_code text,
  full_name text,
  date_of_birth date,
  approximate_birth_year smallint,
  phone text,
  status public.patient_status,
  match_reasons text[],
  can_open_record boolean
)
language sql
volatile
set search_path = ''
as $$
  select * from private.check_patient_duplicates(
    p_clinic_id,
    p_full_name,
    p_phone,
    p_date_of_birth,
    p_patient_code
  );
$$;

revoke all on function public.check_patient_duplicates(uuid, text, text, date, text)
  from public, anon;
grant execute on function public.check_patient_duplicates(uuid, text, text, date, text)
  to authenticated, service_role;

-- 4. Create Patient (Mandatory Idempotency, Clinic-TZ Aware, Concurrency-Safe Counter)
create or replace function private.create_patient(
  p_clinic_id uuid,
  p_idempotency_key uuid,
  p_full_name text,
  p_date_of_birth date default null,
  p_approximate_birth_year integer default null,
  p_gender public.patient_gender default null,
  p_phone text default null,
  p_email text default null,
  p_address text default null,
  p_emergency_contact_name text default null,
  p_emergency_contact_phone text default null,
  p_emergency_contact_relation public.patient_contact_relation default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_can_view_history boolean := false;
  v_clinic_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_clinic_year integer;
  v_rl record;
  v_full_name text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_full_name, ''), '\s+', ' ', 'g'));
  v_phone text;
  v_raw_phone text := pg_catalog.btrim(coalesce(p_phone, ''));
  v_email text := nullif(lower(pg_catalog.btrim(coalesce(p_email, ''))), '');
  v_address text := nullif(pg_catalog.btrim(coalesce(p_address, '')), '');
  v_emerg_name text := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_emergency_contact_name, ''), '\s+', ' ', 'g')), '');
  v_raw_emerg_phone text := pg_catalog.btrim(coalesce(p_emergency_contact_phone, ''));
  v_emerg_phone text;
  v_request_hash text;
  v_existing public.patients;
  v_patient_code text;
  v_created public.patients;
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic identifier is required.');
  end if;

  if p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A registration idempotency key is required.');
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verify your email address before registering patients.');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'This clinic is not currently active.');
  end if;

  select *
  into v_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role)
  for share;

  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can register patients.');
  end if;

  v_can_view_history := v_member.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role);

  select *
  into v_rl
  from private.consume_rate_limit('patient_create', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many patient registration attempts. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    select coalesce(cs.timezone, 'Asia/Kolkata')
    into v_clinic_tz
    from public.clinic_settings cs
    where cs.clinic_id = p_clinic_id;

    v_clinic_today := (now() at time zone coalesce(v_clinic_tz, 'Asia/Kolkata'))::date;
    v_clinic_year := extract(year from v_clinic_today)::integer;

    if pg_catalog.char_length(v_full_name) < 1
       or pg_catalog.char_length(v_full_name) > 120
       or v_full_name ~ E'[\\x01-\\x1F\\x7F]' then
      raise exception 'Patient full name must be between 1 and 120 valid characters'
        using errcode = '22023';
    end if;

    if p_date_of_birth is not null and p_approximate_birth_year is not null then
      raise exception 'Provide either exact date of birth or approximate age, not both'
        using errcode = '22023';
    end if;

    if p_date_of_birth is not null and (p_date_of_birth < date '1900-01-01' or p_date_of_birth > v_clinic_today) then
      raise exception 'Date of birth must be between 1900-01-01 and today in clinic timezone'
        using errcode = '22023';
    end if;

    if p_approximate_birth_year is not null and (p_approximate_birth_year < 1900 or p_approximate_birth_year > v_clinic_year) then
      raise exception 'Approximate birth year is out of valid range'
        using errcode = '22023';
    end if;

    if v_raw_phone <> '' then
      v_phone := private.normalize_indian_phone(v_raw_phone);
      if v_phone is null then
        raise exception 'Enter a valid 10-digit Indian phone number'
          using errcode = '22023';
      end if;
    else
      v_phone := null;
    end if;

    if v_email is not null and (
      pg_catalog.char_length(v_email) > 254
      or v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    ) then
      raise exception 'Enter a valid email address'
        using errcode = '22023';
    end if;

    if v_address is not null and (
      pg_catalog.char_length(v_address) > 300
      or v_address ~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    ) then
      raise exception 'Address must be 300 characters or fewer'
        using errcode = '22023';
    end if;

    if v_emerg_name is not null and (
      pg_catalog.char_length(v_emerg_name) > 120
      or v_emerg_name ~ E'[\\x01-\\x1F\\x7F]'
    ) then
      raise exception 'Emergency or guardian contact name must be between 1 and 120 valid characters'
        using errcode = '22023';
    end if;

    if v_raw_emerg_phone <> '' then
      v_emerg_phone := private.normalize_indian_phone(v_raw_emerg_phone);
      if v_emerg_phone is null then
        raise exception 'Enter a valid 10-digit Indian emergency contact phone number'
          using errcode = '22023';
      end if;
    else
      v_emerg_phone := null;
    end if;

    if p_emergency_contact_relation is not null
       and v_emerg_name is null
       and v_emerg_phone is null then
      raise exception 'Provide an emergency contact name or phone number when specifying relation'
        using errcode = '22023';
    end if;

    v_request_hash := private.compute_patient_registration_hash(
      p_clinic_id,
      v_full_name,
      p_date_of_birth,
      p_approximate_birth_year,
      p_gender,
      v_phone,
      v_email,
      v_address,
      v_emerg_name,
      v_emerg_phone,
      p_emergency_contact_relation
    );

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('patient_create:' || p_clinic_id::text || ':' || p_idempotency_key::text, 0)
    );

    select p.*
    into v_existing
    from public.patients p
    where p.clinic_id = p_clinic_id
      and p.registration_idempotency_key = p_idempotency_key;

    if found then
      if v_existing.registration_request_hash is distinct from v_request_hash then
        return private.rpc_error_response(
          409,
          'IDEMPOTENCY_CONFLICT',
          'This registration request key was already used with different patient details. Start a fresh form submission.'
        );
      end if;

      if v_existing.status = 'archived'::public.patient_status and not v_can_view_history then
        return private.rpc_error_response(
          409,
          'INVALID_STATE',
          'A patient registered with this request has since been archived. Contact a clinic owner or manager.'
        );
      end if;

      return private.rpc_success_response(
        'Patient registration retrieved.',
        pg_catalog.jsonb_build_object(
          'id', v_existing.id,
          'clinic_id', v_existing.clinic_id,
          'patient_code', v_existing.patient_code,
          'full_name', v_existing.full_name,
          'status', v_existing.status,
          'version', v_existing.version,
          'updated_at', v_existing.updated_at,
          'replayed', true
        )
      );
    end if;

    v_patient_code := private.next_patient_code(p_clinic_id);

    insert into public.patients (
      clinic_id,
      patient_code,
      full_name,
      date_of_birth,
      approximate_birth_year,
      gender,
      phone,
      email,
      address,
      emergency_contact_name,
      emergency_contact_phone,
      emergency_contact_relation,
      status,
      version,
      registration_idempotency_key,
      registration_request_hash,
      created_by,
      updated_by
    )
    values (
      p_clinic_id,
      v_patient_code,
      v_full_name,
      p_date_of_birth,
      p_approximate_birth_year::smallint,
      p_gender,
      v_phone,
      v_email,
      v_address,
      v_emerg_name,
      v_emerg_phone,
      p_emergency_contact_relation,
      'active'::public.patient_status,
      1,
      p_idempotency_key,
      v_request_hash,
      v_user_id,
      v_user_id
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
      'patient.created',
      'patient',
      v_created.id::text,
      pg_catalog.jsonb_build_object(
        'patient_code', v_created.patient_code,
        'has_phone', (v_created.phone is not null),
        'has_email', (v_created.email is not null),
        'has_dob', (v_created.date_of_birth is not null),
        'has_approximate_birth_year', (v_created.approximate_birth_year is not null),
        'has_emergency_contact', (v_created.emergency_contact_name is not null or v_created.emergency_contact_phone is not null)
      )
    );

    return private.rpc_success_response(
      'Patient registered successfully.',
      pg_catalog.jsonb_build_object(
        'id', v_created.id,
        'clinic_id', v_created.clinic_id,
        'patient_code', v_created.patient_code,
        'full_name', v_created.full_name,
        'status', v_created.status,
        'version', v_created.version,
        'created_at', v_created.created_at,
        'updated_at', v_created.updated_at,
        'replayed', false
      )
    );
  exception
    when sqlstate '54000' then
      return private.rpc_error_response(409, 'COUNTER_EXHAUSTED', 'Clinic patient identifier capacity has been reached.');
    when sqlstate '23505' then
      return private.rpc_error_response(409, 'CONFLICT', 'Concurrent patient registration conflict. Please refresh and check the patient list.');
    when sqlstate '22023' or sqlstate '23514' or sqlstate '22003' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid patient details.'));
  end;
end;
$$;

revoke all on function private.create_patient(
  uuid, uuid, text, date, integer, public.patient_gender, text, text, text, text, text, public.patient_contact_relation
) from public, anon;
grant execute on function private.create_patient(
  uuid, uuid, text, date, integer, public.patient_gender, text, text, text, text, text, public.patient_contact_relation
) to authenticated, service_role;

create or replace function public.create_patient(
  p_clinic_id uuid,
  p_idempotency_key uuid,
  p_full_name text,
  p_date_of_birth date default null,
  p_approximate_birth_year integer default null,
  p_gender public.patient_gender default null,
  p_phone text default null,
  p_email text default null,
  p_address text default null,
  p_emergency_contact_name text default null,
  p_emergency_contact_phone text default null,
  p_emergency_contact_relation public.patient_contact_relation default null
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.create_patient(
    p_clinic_id,
    p_idempotency_key,
    p_full_name,
    p_date_of_birth,
    p_approximate_birth_year,
    p_gender,
    p_phone,
    p_email,
    p_address,
    p_emergency_contact_name,
    p_emergency_contact_phone,
    p_emergency_contact_relation
  );
$$;

revoke all on function public.create_patient(
  uuid, uuid, text, date, integer, public.patient_gender, text, text, text, text, text, public.patient_contact_relation
) from public, anon;
grant execute on function public.create_patient(
  uuid, uuid, text, date, integer, public.patient_gender, text, text, text, text, text, public.patient_contact_relation
) to authenticated, service_role;

-- 5. Update Patient Demographics (Mandatory Optimistic Version Lock)
create or replace function private.update_patient(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_expected_version integer,
  p_full_name text,
  p_date_of_birth date default null,
  p_approximate_birth_year integer default null,
  p_gender public.patient_gender default null,
  p_phone text default null,
  p_email text default null,
  p_address text default null,
  p_emergency_contact_name text default null,
  p_emergency_contact_phone text default null,
  p_emergency_contact_relation public.patient_contact_relation default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_clinic_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_clinic_year integer;
  v_rl record;
  v_full_name text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_full_name, ''), '\s+', ' ', 'g'));
  v_raw_phone text := pg_catalog.btrim(coalesce(p_phone, ''));
  v_phone text;
  v_email text := nullif(lower(pg_catalog.btrim(coalesce(p_email, ''))), '');
  v_address text := nullif(pg_catalog.btrim(coalesce(p_address, '')), '');
  v_emerg_name text := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_emergency_contact_name, ''), '\s+', ' ', 'g')), '');
  v_raw_emerg_phone text := pg_catalog.btrim(coalesce(p_emergency_contact_phone, ''));
  v_emerg_phone text;
  v_existing public.patients;
  v_updated public.patients;
  v_changed_fields text[] := array[]::text[];
  v_err_msg text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_patient_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and patient identifiers are required.');
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid record version is required to update patient details.');
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verify your email address before updating patients.');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'This clinic is not currently active.');
  end if;

  select *
  into v_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role)
  for share;

  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can update patients.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('patient_update', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many patient profile updates. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    select coalesce(cs.timezone, 'Asia/Kolkata')
    into v_clinic_tz
    from public.clinic_settings cs
    where cs.clinic_id = p_clinic_id;

    v_clinic_today := (now() at time zone coalesce(v_clinic_tz, 'Asia/Kolkata'))::date;
    v_clinic_year := extract(year from v_clinic_today)::integer;

    if pg_catalog.char_length(v_full_name) < 1
       or pg_catalog.char_length(v_full_name) > 120
       or v_full_name ~ E'[\\x01-\\x1F\\x7F]' then
      raise exception 'Patient full name must be between 1 and 120 valid characters'
        using errcode = '22023';
    end if;

    if p_date_of_birth is not null and p_approximate_birth_year is not null then
      raise exception 'Provide either exact date of birth or approximate age, not both'
        using errcode = '22023';
    end if;

    if p_date_of_birth is not null and (p_date_of_birth < date '1900-01-01' or p_date_of_birth > v_clinic_today) then
      raise exception 'Date of birth must be between 1900-01-01 and today in clinic timezone'
        using errcode = '22023';
    end if;

    if p_approximate_birth_year is not null and (p_approximate_birth_year < 1900 or p_approximate_birth_year > v_clinic_year) then
      raise exception 'Approximate birth year is out of valid range'
        using errcode = '22023';
    end if;

    if v_raw_phone <> '' then
      v_phone := private.normalize_indian_phone(v_raw_phone);
      if v_phone is null then
        raise exception 'Enter a valid 10-digit Indian phone number'
          using errcode = '22023';
      end if;
    else
      v_phone := null;
    end if;

    if v_email is not null and (
      pg_catalog.char_length(v_email) > 254
      or v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    ) then
      raise exception 'Enter a valid email address'
        using errcode = '22023';
    end if;

    if v_address is not null and (
      pg_catalog.char_length(v_address) > 300
      or v_address ~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    ) then
      raise exception 'Address must be 300 characters or fewer'
        using errcode = '22023';
    end if;

    if v_emerg_name is not null and (
      pg_catalog.char_length(v_emerg_name) > 120
      or v_emerg_name ~ E'[\\x01-\\x1F\\x7F]'
    ) then
      raise exception 'Emergency or guardian contact name must be between 1 and 120 valid characters'
        using errcode = '22023';
    end if;

    if v_raw_emerg_phone <> '' then
      v_emerg_phone := private.normalize_indian_phone(v_raw_emerg_phone);
      if v_emerg_phone is null then
        raise exception 'Enter a valid 10-digit Indian emergency contact phone number'
          using errcode = '22023';
      end if;
    else
      v_emerg_phone := null;
    end if;

    if p_emergency_contact_relation is not null
       and v_emerg_name is null
       and v_emerg_phone is null then
      raise exception 'Provide an emergency contact name or phone number when specifying relation'
        using errcode = '22023';
    end if;

    select p.*
    into v_existing
    from public.patients p
    where p.clinic_id = p_clinic_id
      and p.id = p_patient_id
    for update;

    if not found then
      raise exception 'Patient record not found in this clinic'
        using errcode = 'P0002';
    end if;

    if v_existing.status = 'archived'::public.patient_status then
      raise exception 'Restore this archived patient before modifying details'
        using errcode = 'P0001';
    end if;

    if v_existing.version is distinct from p_expected_version then
      raise exception 'This patient record was updated by another team member. Refresh the page and review the latest details before saving again.'
        using errcode = '40901';
    end if;

    if v_existing.full_name is distinct from v_full_name then
      v_changed_fields := array_append(v_changed_fields, 'full_name');
    end if;
    if v_existing.date_of_birth is distinct from p_date_of_birth then
      v_changed_fields := array_append(v_changed_fields, 'date_of_birth');
    end if;
    if v_existing.approximate_birth_year is distinct from (p_approximate_birth_year::smallint) then
      v_changed_fields := array_append(v_changed_fields, 'approximate_birth_year');
    end if;
    if v_existing.gender is distinct from p_gender then
      v_changed_fields := array_append(v_changed_fields, 'gender');
    end if;
    if v_existing.phone is distinct from v_phone then
      v_changed_fields := array_append(v_changed_fields, 'phone');
    end if;
    if v_existing.email is distinct from v_email then
      v_changed_fields := array_append(v_changed_fields, 'email');
    end if;
    if v_existing.address is distinct from v_address then
      v_changed_fields := array_append(v_changed_fields, 'address');
    end if;
    if v_existing.emergency_contact_name is distinct from v_emerg_name then
      v_changed_fields := array_append(v_changed_fields, 'emergency_contact_name');
    end if;
    if v_existing.emergency_contact_phone is distinct from v_emerg_phone then
      v_changed_fields := array_append(v_changed_fields, 'emergency_contact_phone');
    end if;
    if v_existing.emergency_contact_relation is distinct from p_emergency_contact_relation then
      v_changed_fields := array_append(v_changed_fields, 'emergency_contact_relation');
    end if;

    if coalesce(array_length(v_changed_fields, 1), 0) = 0 then
      return private.rpc_success_response(
        'No changes detected.',
        pg_catalog.jsonb_build_object(
          'id', v_existing.id,
          'clinic_id', v_existing.clinic_id,
          'patient_code', v_existing.patient_code,
          'version', v_existing.version,
          'updated_at', v_existing.updated_at
        )
      );
    end if;

    update public.patients p
    set
      full_name = v_full_name,
      date_of_birth = p_date_of_birth,
      approximate_birth_year = p_approximate_birth_year::smallint,
      gender = p_gender,
      phone = v_phone,
      email = v_email,
      address = v_address,
      emergency_contact_name = v_emerg_name,
      emergency_contact_phone = v_emerg_phone,
      emergency_contact_relation = p_emergency_contact_relation,
      updated_by = v_user_id,
      version = v_existing.version + 1
    where p.id = v_existing.id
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
      'patient.updated',
      'patient',
      v_updated.id::text,
      pg_catalog.jsonb_build_object(
        'patient_code', v_updated.patient_code,
        'changed_fields', pg_catalog.to_jsonb(v_changed_fields),
        'new_version', v_updated.version
      )
    );

    return private.rpc_success_response(
      'Patient details updated successfully.',
      pg_catalog.jsonb_build_object(
        'id', v_updated.id,
        'clinic_id', v_updated.clinic_id,
        'patient_code', v_updated.patient_code,
        'version', v_updated.version,
        'updated_at', v_updated.updated_at
      )
    );
  exception
    when sqlstate 'P0002' then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Patient record not found in this clinic.');
    when sqlstate 'P0001' then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Restore this archived patient before modifying details.');
    when sqlstate '40901' then
      return private.rpc_error_response(409, 'STALE_WRITE', 'This patient record was updated by another user. Refresh the page and review the latest details before saving again.');
    when sqlstate '22023' or sqlstate '23514' or sqlstate '22003' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid patient details.'));
  end;
end;
$$;

revoke all on function private.update_patient(
  uuid, uuid, integer, text, date, integer, public.patient_gender, text, text, text, text, text, public.patient_contact_relation
) from public, anon;
grant execute on function private.update_patient(
  uuid, uuid, integer, text, date, integer, public.patient_gender, text, text, text, text, text, public.patient_contact_relation
) to authenticated, service_role;

create or replace function public.update_patient(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_expected_version integer,
  p_full_name text,
  p_date_of_birth date default null,
  p_approximate_birth_year integer default null,
  p_gender public.patient_gender default null,
  p_phone text default null,
  p_email text default null,
  p_address text default null,
  p_emergency_contact_name text default null,
  p_emergency_contact_phone text default null,
  p_emergency_contact_relation public.patient_contact_relation default null
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.update_patient(
    p_clinic_id,
    p_patient_id,
    p_expected_version,
    p_full_name,
    p_date_of_birth,
    p_approximate_birth_year,
    p_gender,
    p_phone,
    p_email,
    p_address,
    p_emergency_contact_name,
    p_emergency_contact_phone,
    p_emergency_contact_relation
  );
$$;

revoke all on function public.update_patient(
  uuid, uuid, integer, text, date, integer, public.patient_gender, text, text, text, text, text, public.patient_contact_relation
) from public, anon;
grant execute on function public.update_patient(
  uuid, uuid, integer, text, date, integer, public.patient_gender, text, text, text, text, text, public.patient_contact_relation
) to authenticated, service_role;

-- 6. Archive / Restore Patient (Owner & Manager Only + Mandatory Optimistic Version Lock)
create or replace function private.update_patient_status(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_new_status public.patient_status,
  p_expected_version integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_clinic public.clinics;
  v_member public.clinic_members;
  v_rl record;
  v_existing public.patients;
  v_updated public.patients;
  v_audit_action text;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  if p_clinic_id is null or p_patient_id is null or p_new_status is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, patient identifier, and target status are required.');
  end if;

  if p_expected_version is null or p_expected_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid record version is required to change patient status.');
  end if;

  select (u.email_confirmed_at is not null)
  into v_email_confirmed
  from auth.users u
  where u.id = v_user_id;

  if not coalesce(v_email_confirmed, false) then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Verify your email address before updating patient status.');
  end if;

  select *
  into v_clinic
  from public.clinics c
  where c.id = p_clinic_id
  for share;

  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'This clinic is not currently active.');
  end if;

  select *
  into v_member
  from public.clinic_members cm
  where cm.clinic_id = p_clinic_id
    and cm.user_id = v_user_id
    and cm.status = 'active'::public.clinic_member_status
    and cm.role in ('owner'::public.clinic_role, 'manager'::public.clinic_role)
  for share;

  if not found then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners and managers can archive or restore patients.');
  end if;

  select *
  into v_rl
  from private.consume_rate_limit('patient_status_update', p_clinic_id::text || ':' || v_user_id::text);

  if not v_rl.allowed then
    return private.rpc_error_response(
      429,
      'RATE_LIMITED',
      'Too many patient status changes. Please wait before trying again.',
      v_rl.retry_after_seconds
    );
  end if;

  begin
    select p.*
    into v_existing
    from public.patients p
    where p.clinic_id = p_clinic_id
      and p.id = p_patient_id
    for update;

    if not found then
      raise exception 'Patient record not found in this clinic'
        using errcode = 'P0002';
    end if;

    if v_existing.version is distinct from p_expected_version then
      raise exception 'This patient record was updated by another user. Refresh and try again.'
        using errcode = '40901';
    end if;

    if v_existing.status = p_new_status then
      raise exception 'Patient is already in the selected status'
        using errcode = '22023';
    end if;

    if p_new_status = 'archived'::public.patient_status then
      v_audit_action := 'patient.archived';
      update public.patients p
      set
        status = 'archived'::public.patient_status,
        archived_at = now(),
        archived_by = v_user_id,
        updated_by = v_user_id,
        version = v_existing.version + 1
      where p.id = v_existing.id
      returning * into v_updated;
    else
      v_audit_action := 'patient.restored';
      update public.patients p
      set
        status = 'active'::public.patient_status,
        archived_at = null,
        archived_by = null,
        updated_by = v_user_id,
        version = v_existing.version + 1
      where p.id = v_existing.id
      returning * into v_updated;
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
      p_clinic_id,
      v_user_id,
      v_audit_action,
      'patient',
      v_updated.id::text,
      pg_catalog.jsonb_build_object(
        'patient_code', v_updated.patient_code,
        'previous_status', v_existing.status,
        'new_status', v_updated.status,
        'new_version', v_updated.version
      )
    );

    return private.rpc_success_response(
      case
        when p_new_status = 'archived'::public.patient_status then 'Patient archived successfully.'
        else 'Patient restored successfully.'
      end,
      pg_catalog.jsonb_build_object(
        'id', v_updated.id,
        'clinic_id', v_updated.clinic_id,
        'patient_code', v_updated.patient_code,
        'status', v_updated.status,
        'version', v_updated.version,
        'archived_at', v_updated.archived_at,
        'updated_at', v_updated.updated_at
      )
    );
  exception
    when sqlstate 'P0002' then
      return private.rpc_error_response(404, 'NOT_FOUND', 'Patient record not found in this clinic.');
    when sqlstate '40901' then
      return private.rpc_error_response(409, 'STALE_WRITE', 'This patient record was modified by another team member. Refresh the page before changing status.');
    when sqlstate '22023' then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Patient already has the selected status.');
  end;
end;
$$;

revoke all on function private.update_patient_status(uuid, uuid, public.patient_status, integer)
  from public, anon;
grant execute on function private.update_patient_status(uuid, uuid, public.patient_status, integer)
  to authenticated, service_role;

create or replace function public.update_patient_status(
  p_clinic_id uuid,
  p_patient_id uuid,
  p_new_status public.patient_status,
  p_expected_version integer
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select private.update_patient_status(p_clinic_id, p_patient_id, p_new_status, p_expected_version);
$$;

revoke all on function public.update_patient_status(uuid, uuid, public.patient_status, integer)
  from public, anon;
grant execute on function public.update_patient_status(uuid, uuid, public.patient_status, integer)
  to authenticated, service_role;
