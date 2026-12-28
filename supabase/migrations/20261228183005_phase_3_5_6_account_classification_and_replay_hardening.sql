-- Phase 3.5.6 Corrective Hardening:
-- 1. Classify passwordless signups into private.patient_only_accounts directly inside private.handle_new_user()
--    so OTP accounts cannot bypass isolation via updateUser({ password }) without calling enroll_patient_portal_account().
-- 2. Serialize mark_patient_only_account() and provision_clinic_with_owner() under the shared 'clinic_create:<uid>' advisory lock.
-- 3. Require valid active auth.sessions + non-null recent amr method ('otp', 'magiclink', 'password') in assert_recent_online_auth()
--    and require active auth.sessions in get_my_online_appointment_details() (fail closed if amr or session_id is missing).
-- 4. Allow idempotent online booking replays even after clinic/doctor toggles turn off while strictly blocking revoked-link replays
--    on both existing-link and first-visit online booking requests.

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_raw_name text := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(new.raw_user_meta_data ->> 'full_name', ''), E'[\x01-\x1F\x7F]+', ' ', 'g'));
  v_prefix text := pg_catalog.btrim(pg_catalog.regexp_replace(split_part(coalesce(new.email, ''), '@', 1), E'[\x01-\x1F\x7F]+', ' ', 'g'));
  v_name text := case
    when pg_catalog.char_length(v_raw_name) >= 2 then pg_catalog.left(v_raw_name, 100)
    when pg_catalog.char_length(v_prefix) >= 2 then pg_catalog.left(v_prefix, 100)
    else 'Patient User'
  end;
  v_phone text := nullif(pg_catalog.btrim(coalesce(new.phone, new.raw_user_meta_data ->> 'phone', '')), '');
  v_avatar text := nullif(pg_catalog.btrim(coalesce(new.raw_user_meta_data ->> 'avatar_url', '')), '');
begin
  if v_phone is not null and not (pg_catalog.char_length(v_phone) between 7 and 20 and v_phone ~ '^\+?[0-9][0-9\s\-]{5,18}[0-9]$') then
    v_phone := null;
  end if;

  if v_avatar is not null and (
    pg_catalog.char_length(v_avatar) > 2048
    or v_avatar ~ E'[\x01-\x1F\x7F]'
    or v_avatar !~* '^https://[a-z0-9.-]+\.[a-z]{2,63}(?::[0-9]{1,5})?(?:/[^\s<>"''`\\]*)?$'
  ) then
    v_avatar := null;
  end if;

  insert into public.profiles (id, full_name, phone, avatar_url)
  values (new.id, v_name, v_phone, v_avatar)
  on conflict (id) do nothing;

  if coalesce(new.encrypted_password, '') = ''
     and not exists (select 1 from public.clinic_members cm where cm.user_id = new.id)
     and not exists (select 1 from public.clinics c where c.created_by = new.id) then
    insert into private.patient_only_accounts (user_id, created_source)
    values (new.id, 'online_booking')
    on conflict (user_id) do nothing;
  end if;

  return new;
end;
$function$;

create or replace function private.mark_patient_only_account(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_has_password boolean := false;
begin
  if p_user_id is null then
    return false;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clinic_create:' || p_user_id::text, 0)
  );

  if exists (select 1 from public.clinic_members cm where cm.user_id = p_user_id)
     or exists (select 1 from public.clinics c where c.created_by = p_user_id) then
    return false;
  end if;

  select (coalesce(u.encrypted_password, '') <> '')
  into v_has_password
  from auth.users u
  where u.id = p_user_id;

  if not found or v_has_password then
    return false;
  end if;

  insert into private.patient_only_accounts (user_id, created_source)
  values (p_user_id, 'online_booking')
  on conflict (user_id) do nothing;

  return true;
end;
$function$;

revoke all on function private.mark_patient_only_account(uuid) from public, anon, authenticated;

create or replace function private.provision_clinic_with_owner(
  p_name text,
  p_slug text,
  p_email text default null::text,
  p_phone text default null::text,
  p_address text default null::text,
  p_city text default null::text,
  p_state text default null::text,
  p_pincode text default null::text,
  p_timezone text default 'Asia/Kolkata'::text,
  p_currency text default 'INR'::text,
  p_appointment_duration integer default 15,
  p_online_booking_enabled boolean default false,
  p_idempotency_key uuid default null::uuid,
  p_require_no_existing_clinic boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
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

  -- Serialize classification vs clinic provisioning before eligibility check.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('clinic_create:' || v_user_id::text, 0)
  );

  -- Check eligibility BEFORE idempotency replay so suspended/unverified/patient-only accounts never bypass restrictions.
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
$function$;

create or replace function private.assert_recent_online_auth(p_user_id uuid)
returns table (ok boolean, code text, message text, verified_email text)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_email text;
  v_confirmed timestamptz;
  v_jwt jsonb := coalesce(auth.jwt(), '{}'::jsonb);
  v_sid_text text := nullif(pg_catalog.btrim(coalesce(v_jwt ->> 'session_id', '')), '');
  v_sid uuid := null;
  v_session_not_after timestamptz;
  v_amr_max bigint := null;
  v_cutoff_epoch bigint := pg_catalog.floor(extract(epoch from (pg_catalog.clock_timestamp() - interval '30 minutes')))::bigint;
begin
  if p_user_id is null then
    return query select false, 'FORBIDDEN'::text, 'Please verify your email to continue.'::text, null::text;
    return;
  end if;

  select nullif(lower(pg_catalog.btrim(u.email)), ''), u.email_confirmed_at
  into v_email, v_confirmed from auth.users u where u.id = p_user_id;

  if not found or v_confirmed is null or v_email is null then
    return query select false, 'FORBIDDEN'::text, 'A verified email address is required for online booking.'::text, null::text;
    return;
  end if;

  if v_sid_text is null or v_sid_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return query select false, 'REAUTH_REQUIRED'::text, 'Your verification session is no longer active. Verify a fresh email code to continue.'::text, null::text;
    return;
  end if;

  v_sid := v_sid_text::uuid;
  select s.not_after into v_session_not_after
  from auth.sessions s where s.id = v_sid and s.user_id = p_user_id;
  if not found or (v_session_not_after is not null and v_session_not_after <= pg_catalog.clock_timestamp()) then
    return query select false, 'REAUTH_REQUIRED'::text, 'Your verification session is no longer active. Verify a fresh email code to continue.'::text, null::text;
    return;
  end if;

  if jsonb_typeof(v_jwt -> 'amr') = 'array' then
    select max((elem ->> 'timestamp')::bigint) into v_amr_max
    from pg_catalog.jsonb_array_elements(v_jwt -> 'amr') elem
    where (elem ->> 'method') in ('otp', 'magiclink', 'password')
      and coalesce(elem ->> 'timestamp', '') ~ '^\d+$';
  end if;

  -- Fail closed if AMR evidence is absent, unaccepted (e.g. recovery), or older than 30 minutes
  if v_amr_max is null or v_amr_max < v_cutoff_epoch then
    return query select false, 'REAUTH_REQUIRED'::text, 'For security, verify a fresh email code before confirming an online appointment.'::text, null::text;
    return;
  end if;

  return query select true, 'OK'::text, 'Verified'::text, v_email;
end;
$function$;

revoke all on function private.assert_recent_online_auth(uuid) from public, anon, authenticated;

create or replace function private.get_my_online_appointment_details(p_clinic_id uuid, p_appointment_id uuid)
returns table(
  id uuid, clinic_id uuid, clinic_name text, clinic_slug text, clinic_city text, clinic_state text,
  public_booking_display_address text, public_booking_contact_phone text,
  appointment_code text, appointment_date date, start_at timestamptz, end_at timestamptz,
  appointment_duration_minutes integer, consultation_fee numeric, currency text, timezone text,
  status public.appointment_status, booking_source public.appointment_booking_source,
  patient_code text, patient_full_name text, relationship_label public.patient_account_link_relation,
  doctor_professional_name text, doctor_specialization text, doctor_qualifications text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_email_confirmed boolean := false;
  v_sid_text text := nullif(pg_catalog.btrim(coalesce(auth.jwt() ->> 'session_id', '')), '');
  v_sid uuid := null;
  v_not_after timestamptz;
  v_rl record;
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_clinic_id is null or p_appointment_id is null then raise exception 'Clinic and appointment identifiers are required' using errcode = '22023'; end if;

  select (u.email_confirmed_at is not null) into v_email_confirmed from auth.users u where u.id = v_user_id;
  if not coalesce(v_email_confirmed, false) then raise exception 'Verified email is required' using errcode = '42501'; end if;

  if v_sid_text is null or v_sid_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Active session required' using errcode = '42501';
  end if;

  v_sid := v_sid_text::uuid;
  select s.not_after into v_not_after from auth.sessions s where s.id = v_sid and s.user_id = v_user_id;
  if not found or (v_not_after is not null and v_not_after <= pg_catalog.clock_timestamp()) then
    raise exception 'Active session required' using errcode = '42501';
  end if;

  select * into v_rl from private.consume_rate_limit('online_detail_read', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    raise sqlstate 'PGRST' using
      message = pg_catalog.json_build_object('code', 'RATE_LIMITED', 'message', 'Too many confirmation requests. Please wait before trying again.', 'details', 'Rate limit exceeded', 'hint', pg_catalog.format('Retry after %s seconds', v_rl.retry_after_seconds))::text,
      detail = pg_catalog.json_build_object('status', 429, 'headers', pg_catalog.jsonb_build_object('Retry-After', v_rl.retry_after_seconds::text))::text;
  end if;

  return query
  select
    a.id, a.clinic_id, c.name, c.slug, c.city, c.state,
    cs.public_booking_display_address, cs.public_booking_contact_phone,
    a.appointment_code, a.appointment_date, a.start_at, a.end_at,
    a.appointment_duration_minutes, a.consultation_fee, a.currency, a.timezone,
    a.status, a.booking_source, p.patient_code, p.full_name, pal.relationship_label,
    dp.professional_name, dp.specialization, dp.qualifications, a.created_at
  from public.appointments a
  join public.clinics c on c.id = a.clinic_id
  join public.clinic_settings cs on cs.clinic_id = c.id
  join public.patients p on p.clinic_id = a.clinic_id and p.id = a.patient_id
  join public.patient_account_links pal on pal.clinic_id = a.clinic_id and pal.id = a.online_patient_link_id
  join public.doctor_profiles dp on dp.id = a.doctor_profile_id
  where a.clinic_id = p_clinic_id
    and a.id = p_appointment_id
    and c.status = 'active'::public.clinic_status
    and a.booking_source = 'online'::public.appointment_booking_source
    and a.booking_actor_type = 'patient_account'
    and a.created_by = v_user_id
    and pal.user_id = v_user_id
    and pal.link_status = 'active'::public.patient_account_link_status
    and p.status = 'active'::public.patient_status;
end;
$function$;

create or replace function private.execute_appointment_booking(
  p_actor_user_id uuid,
  p_actor_type text,
  p_clinic_id uuid,
  p_patient_id uuid,
  p_clinic_doctor_id uuid,
  p_booking_source public.appointment_booking_source,
  p_start_at timestamptz,
  p_expected_schedule_version integer,
  p_idempotency_key uuid,
  p_expected_fee numeric,
  p_request_hash text,
  p_caller_member_id uuid default null::uuid,
  p_online_patient_link_id uuid default null::uuid,
  p_new_patient jsonb default null::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_clinic public.clinics;
  v_cs public.clinic_settings;
  v_tz text := 'Asia/Kolkata';
  v_cur text := 'INR';
  v_cd_member_id uuid;
  v_caller public.clinic_members;
  v_doc_member public.clinic_members;
  v_cd public.clinic_doctors;
  v_existing public.appointments;
  v_v1_hash text;
  v_patient_id uuid := p_patient_id;
  v_patient_code text;
  v_patient_name text;
  v_link_id uuid := p_online_patient_link_id;
  v_patient public.patients;
  v_link public.patient_account_links;
  v_min_lead integer := 0;
  v_max_days integer := 90;
  v_max_active integer := null;
  v_active_cnt integer := 0;
  v_rel public.patient_account_link_relation;
  v_live_now timestamptz;
  v_cutoff timestamptz;
  v_clinic_today date;
  v_appt_date date;
  v_slot record;
  v_conflict boolean := false;
  v_code text;
  v_created public.appointments;
  v_doc_name text;
  v_np record;
  v_err text;
  v_con text;
begin
  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for appointment booking.');
  end if;

  select * into v_cs from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
  v_tz := coalesce(v_cs.timezone, 'Asia/Kolkata');
  v_cur := coalesce(v_cs.currency, 'INR');

  select cd.clinic_member_id into v_cd_member_id
  from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = p_clinic_doctor_id;

  if p_actor_type = 'clinic_staff' then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id in (p_caller_member_id, coalesce(v_cd_member_id, p_caller_member_id))
    order by cm.id asc for share;

    select * into v_caller from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.id = p_caller_member_id;
    if not found or v_caller.status is distinct from 'active'::public.clinic_member_status
       or v_caller.role not in ('owner'::public.clinic_role, 'manager'::public.clinic_role, 'receptionist'::public.clinic_role) then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners, managers, and receptionists can book appointments.');
    end if;
  elsif v_cd_member_id is not null then
    perform cm.id from public.clinic_members cm
    where cm.clinic_id = p_clinic_id and cm.id = v_cd_member_id for share;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('appointment_idempotency:' || p_clinic_id::text),
    pg_catalog.hashtext(p_idempotency_key::text)
  );

  select * into v_existing from public.appointments a
  where a.clinic_id = p_clinic_id and a.idempotency_key = p_idempotency_key;

  if found then
    if v_existing.created_by is distinct from p_actor_user_id
       or v_existing.booking_actor_type is distinct from p_actor_type
       or v_existing.booking_source is distinct from p_booking_source then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key belongs to another booking attempt. Start a fresh booking.');
    end if;
    if v_existing.request_hash_version = 1 then
      if p_booking_source <> 'staff'::public.appointment_booking_source or p_patient_id is null then
        return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key conflicts with an existing appointment.');
      end if;
      v_v1_hash := private.compute_appointment_request_hash(p_clinic_id, p_patient_id, p_clinic_doctor_id, p_start_at, p_expected_schedule_version, p_expected_fee);
      if v_existing.request_hash is distinct from v_v1_hash then
        return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key was already used with different appointment details.');
      end if;
    elsif v_existing.request_hash is distinct from p_request_hash then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key was already used with different appointment details.');
    end if;
    if v_existing.consultation_fee is distinct from p_expected_fee then
      return private.rpc_error_response(409, 'IDEMPOTENCY_CONFLICT', 'This booking request key conflicts with the previously recorded fee amount.');
    end if;

    if v_existing.booking_source = 'online'::public.appointment_booking_source then
      select * into v_link from public.patient_account_links pal
      where pal.clinic_id = p_clinic_id
        and pal.id = v_existing.online_patient_link_id
        and pal.user_id = p_actor_user_id
        and pal.link_status = 'active'::public.patient_account_link_status;
      if not found then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Your link to this patient profile has been revoked.');
      end if;
    end if;

    select p.patient_code, p.full_name into v_patient_code, v_patient_name
    from public.patients p where p.clinic_id = p_clinic_id and p.id = v_existing.patient_id;
    select dp.professional_name into v_doc_name
    from public.doctor_profiles dp where dp.id = v_existing.doctor_profile_id;

    return private.rpc_success_response('Existing appointment returned for idempotent retry.', pg_catalog.jsonb_build_object(
      'id', v_existing.id, 'clinic_id', v_existing.clinic_id, 'appointment_code', v_existing.appointment_code,
      'patient_id', v_existing.patient_id, 'patient_code', v_patient_code, 'patient_full_name', v_patient_name,
      'clinic_doctor_id', v_existing.clinic_doctor_id, 'doctor_professional_name', v_doc_name,
      'appointment_date', v_existing.appointment_date, 'start_at', v_existing.start_at, 'end_at', v_existing.end_at,
      'appointment_duration_minutes', v_existing.appointment_duration_minutes, 'consultation_fee', v_existing.consultation_fee,
      'currency', v_existing.currency, 'timezone', v_existing.timezone, 'schedule_version', v_existing.schedule_version,
      'status', v_existing.status, 'booking_source', v_existing.booking_source, 'booking_actor_type', v_existing.booking_actor_type,
      'online_patient_link_id', v_existing.online_patient_link_id, 'version', v_existing.version, 'created_at', v_existing.created_at,
      'idempotent_replay', true
    ));
  end if;

  if p_booking_source = 'online'::public.appointment_booking_source then
    if not private.is_online_booking_enabled_for_clinic(p_clinic_id) then
      return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service booking is currently unavailable for this clinic.');
    end if;
    v_min_lead := coalesce(v_cs.online_booking_min_lead_minutes, 60);
    v_max_days := coalesce(v_cs.online_booking_max_days, 14);
    v_max_active := coalesce(v_cs.online_booking_max_active_per_user, 3);
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('online_cap:' || p_clinic_id::text), pg_catalog.hashtext(p_actor_user_id::text));
    select count(*)::integer into v_active_cnt from public.appointments a
    where a.clinic_id = p_clinic_id and a.created_by = p_actor_user_id
      and a.booking_source = 'online'::public.appointment_booking_source
      and a.status = 'scheduled'::public.appointment_status and a.end_at > pg_catalog.clock_timestamp();
    if v_active_cnt >= v_max_active then
      return private.rpc_error_response(409, 'BOOKING_LIMIT_REACHED', pg_catalog.format('You can hold at most %s upcoming online appointments at this clinic.', v_max_active));
    end if;
  end if;

  if v_cd_member_id is null then raise exception 'Doctor not found' using errcode = 'P0002'; end if;
  select * into v_cd from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and cd.id = p_clinic_doctor_id for share;
  if not found then raise exception 'Doctor not found' using errcode = 'P0002'; end if;
  select * into v_doc_member from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.id = v_cd.clinic_member_id;
  if not found or v_cd.status is distinct from 'active'::public.clinic_doctor_status
     or v_doc_member.status is distinct from 'active'::public.clinic_member_status
     or v_doc_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
    return private.rpc_error_response(409, 'DOCTOR_UNAVAILABLE', 'This doctor is currently inactive or restricted and cannot accept new bookings.');
  end if;
  if p_booking_source = 'online'::public.appointment_booking_source and v_cd.online_booking_enabled is distinct from true then
    return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service booking is disabled for this doctor.');
  end if;
  if v_cd.schedule_version is distinct from p_expected_schedule_version then
    return private.rpc_error_response(409, 'STALE_WRITE', 'Doctor schedule changed since slots were loaded. Refresh available times before confirming.');
  end if;
  if v_cd.consultation_fee is distinct from p_expected_fee then
    return private.rpc_error_response_with_data(409, 'FEE_CHANGED',
      pg_catalog.format('Consultation fee changed to %s %s while preparing this booking. Please review and confirm the updated fee.', v_cur, pg_catalog.btrim(pg_catalog.to_char(v_cd.consultation_fee, 'FM999999990.00'))),
      pg_catalog.jsonb_build_object('current_fee', v_cd.consultation_fee, 'currency', v_cur, 'appointment_duration_minutes', v_cd.appointment_duration, 'schedule_version', v_cd.schedule_version));
  end if;

  if v_patient_id is not null then
    select * into v_patient from public.patients p where p.clinic_id = p_clinic_id and p.id = v_patient_id for share;
    if not found then raise exception 'Patient not found' using errcode = 'P0002'; end if;
    if v_patient.status is distinct from 'active'::public.patient_status then
      return private.rpc_error_response(409, 'INVALID_STATE', 'Archived patients cannot be booked for new appointments.');
    end if;
    v_patient_code := v_patient.patient_code;
    v_patient_name := v_patient.full_name;
    if p_booking_source = 'online'::public.appointment_booking_source then
      select * into v_link from public.patient_account_links pal
      where pal.clinic_id = p_clinic_id and pal.id = p_online_patient_link_id
        and pal.patient_id = v_patient_id and pal.user_id = p_actor_user_id
        and pal.link_status = 'active'::public.patient_account_link_status for share;
      if not found then
        return private.rpc_error_response(403, 'FORBIDDEN', 'Selected patient profile is not actively linked to your verified account.');
      end if;
    end if;
  else
    if p_booking_source is distinct from 'online'::public.appointment_booking_source or p_new_patient is null then
      raise exception 'Patient selection is required' using errcode = '22023';
    end if;
    v_rel := (p_new_patient ->> 'relationship_label')::public.patient_account_link_relation;
    if v_rel = 'self'::public.patient_account_link_relation then
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('online_self_link:' || p_clinic_id::text), pg_catalog.hashtext(p_actor_user_id::text));
      if exists (select 1 from public.patient_account_links pal where pal.clinic_id = p_clinic_id and pal.user_id = p_actor_user_id and pal.link_status = 'active'::public.patient_account_link_status and pal.relationship_label = 'self'::public.patient_account_link_relation) then
        return private.rpc_error_response(409, 'CONFLICT', 'A Self profile is already linked to your account at this clinic. Select it instead of creating a duplicate Self record.');
      end if;
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('doctor_booking'), pg_catalog.hashtext(v_cd.doctor_profile_id::text));
  v_live_now := pg_catalog.clock_timestamp();
  v_cutoff := v_live_now + pg_catalog.make_interval(mins => greatest(0, v_min_lead));
  v_clinic_today := (v_live_now at time zone v_tz)::date;
  v_appt_date := (p_start_at at time zone v_tz)::date;

  if v_appt_date < v_clinic_today then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Appointments cannot be booked in the past.');
  end if;
  if v_appt_date > (v_clinic_today + v_max_days) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', pg_catalog.format('Appointments can only be booked up to %s calendar days ahead.', v_max_days));
  end if;

  select cs.slot_date, cs.slot_start_at, cs.slot_end_at, cs.duration_minutes, cs.schedule_version, cs.clinic_timezone
  into v_slot from private.list_doctor_candidate_slots(p_clinic_id, v_cd.id, v_cd.appointment_duration, v_cd.schedule_version, v_tz, v_appt_date, v_appt_date, v_cutoff) cs
  where cs.slot_start_at = p_start_at limit 1;

  if not found then
    return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot is unavailable or outside the booking window. Refresh available slots and choose another time.');
  end if;

  select exists(select 1 from public.appointments a where a.doctor_profile_id = v_cd.doctor_profile_id and a.status in ('scheduled','checked_in','in_progress','completed') and pg_catalog.tstzrange(a.start_at, a.end_at, '[)') && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')) into v_conflict;
  if v_conflict then
    return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot is no longer available for this doctor.');
  end if;

  if v_patient_id is not null then
    select exists(select 1 from public.appointments a where a.clinic_id = p_clinic_id and a.patient_id = v_patient_id and a.status in ('scheduled','checked_in','in_progress','completed') and pg_catalog.tstzrange(a.start_at, a.end_at, '[)') && pg_catalog.tstzrange(v_slot.slot_start_at, v_slot.slot_end_at, '[)')) into v_conflict;
    if v_conflict then
      return private.rpc_error_response(409, 'PATIENT_CONFLICT', 'This patient already has an overlapping appointment during the selected time.');
    end if;
  else
    select * into v_np from private.create_online_patient_and_link(
      p_clinic_id, p_actor_user_id, p_new_patient ->> 'verified_email',
      p_new_patient ->> 'full_name', (p_new_patient ->> 'date_of_birth')::date, (p_new_patient ->> 'approximate_birth_year')::integer,
      (p_new_patient ->> 'gender')::public.patient_gender, p_new_patient ->> 'phone', p_new_patient ->> 'address',
      p_new_patient ->> 'emergency_contact_name', p_new_patient ->> 'emergency_contact_phone',
      (p_new_patient ->> 'emergency_contact_relation')::public.patient_contact_relation, v_rel, p_new_patient ->> 'privacy_notice_version'
    );
    v_patient_id := v_np.patient_id;
    v_patient_code := v_np.patient_code;
    v_patient_name := v_np.patient_full_name;
    v_link_id := v_np.link_id;
  end if;

  v_code := private.next_appointment_code(p_clinic_id);
  insert into public.appointments (
    clinic_id, appointment_code, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id,
    appointment_date, start_at, end_at, appointment_duration_minutes, consultation_fee, currency, timezone,
    schedule_version, status, booking_source, booking_actor_type, request_hash_version, online_patient_link_id,
    idempotency_key, request_hash, version, created_by, updated_by
  ) values (
    p_clinic_id, v_code, v_patient_id, v_cd.id, v_cd.doctor_profile_id, v_cd.user_id,
    v_slot.slot_date, v_slot.slot_start_at, v_slot.slot_end_at, v_slot.duration_minutes, v_cd.consultation_fee, v_cur, v_tz,
    v_cd.schedule_version, 'scheduled'::public.appointment_status, p_booking_source, p_actor_type, 2, v_link_id,
    p_idempotency_key, p_request_hash, 1, p_actor_user_id, p_actor_user_id
  ) returning * into v_created;

  select dp.professional_name into v_doc_name from public.doctor_profiles dp where dp.id = v_cd.doctor_profile_id;
  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
    p_clinic_id, p_actor_user_id, 'appointment.created', 'appointment', v_created.id::text,
    pg_catalog.jsonb_build_object(
      'appointment_code', v_created.appointment_code, 'patient_id', v_created.patient_id,
      'clinic_doctor_id', v_created.clinic_doctor_id, 'doctor_profile_id', v_created.doctor_profile_id,
      'appointment_date', v_created.appointment_date, 'start_at', v_created.start_at, 'end_at', v_created.end_at,
      'appointment_duration_minutes', v_created.appointment_duration_minutes, 'consultation_fee', v_created.consultation_fee,
      'currency', v_created.currency, 'schedule_version', v_created.schedule_version, 'booking_source', v_created.booking_source,
      'booking_actor_type', v_created.booking_actor_type, 'online_patient_link_id', v_created.online_patient_link_id,
      'request_hash_version', v_created.request_hash_version, 'status', v_created.status
    )
  );

  return private.rpc_success_response('Appointment scheduled successfully.', pg_catalog.jsonb_build_object(
    'id', v_created.id, 'clinic_id', v_created.clinic_id, 'appointment_code', v_created.appointment_code,
    'patient_id', v_created.patient_id, 'patient_code', v_patient_code, 'patient_full_name', v_patient_name,
    'clinic_doctor_id', v_created.clinic_doctor_id, 'doctor_professional_name', v_doc_name,
    'appointment_date', v_created.appointment_date, 'start_at', v_created.start_at, 'end_at', v_created.end_at,
    'appointment_duration_minutes', v_created.appointment_duration_minutes, 'consultation_fee', v_created.consultation_fee,
    'currency', v_created.currency, 'timezone', v_created.timezone, 'schedule_version', v_created.schedule_version,
    'status', v_created.status, 'booking_source', v_created.booking_source, 'booking_actor_type', v_created.booking_actor_type,
    'online_patient_link_id', v_created.online_patient_link_id, 'version', v_created.version, 'created_at', v_created.created_at,
    'idempotent_replay', false
  ));
exception
  when sqlstate 'P0002' then return private.rpc_error_response(404, 'NOT_FOUND', 'Requested patient or clinic doctor was not found.');
  when sqlstate '54000' then return private.rpc_error_response(409, 'COUNTER_EXHAUSTED', 'Clinic reference capacity has been reached.');
  when sqlstate '23P01' or sqlstate '23505' then
    get stacked diagnostics v_con = constraint_name;
    if v_con = 'appointments_patient_no_overlap' then return private.rpc_error_response(409, 'PATIENT_CONFLICT', 'This patient already has an overlapping appointment during the selected time.');
    elsif v_con = 'appointments_practitioner_no_overlap' then return private.rpc_error_response(409, 'SLOT_UNAVAILABLE', 'Selected consultation slot was booked concurrently. Please choose another time.');
    elsif v_con = 'patient_account_links_one_active_self_idx' then return private.rpc_error_response(409, 'CONFLICT', 'A Self profile is already linked to your account at this clinic.');
    else return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Appointment booking conflicted with a concurrent update. Please reload and try again.');
    end if;
  when sqlstate '22023' or sqlstate '23514' or sqlstate '22003' then
    get stacked diagnostics v_err = message_text;
    return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err, ''), 'Invalid appointment booking payload.'));
  when sqlstate '40P01' or sqlstate '40001' then return private.rpc_error_response(409, 'CONCURRENCY_CONFLICT', 'Appointment booking conflicted with another transaction. Please retry.');
end;
$function$;

create or replace function private.create_online_appointment(
  p_clinic_id uuid,
  p_clinic_doctor_id uuid,
  p_start_at timestamptz,
  p_expected_schedule_version integer,
  p_idempotency_key uuid,
  p_expected_consultation_fee numeric,
  p_patient_id uuid default null::uuid,
  p_new_patient jsonb default null::jsonb,
  p_privacy_notice_version text default null::text,
  p_privacy_acknowledged boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_auth record;
  v_notice_ver text := nullif(pg_catalog.btrim(coalesce(p_privacy_notice_version, '')), '');
  v_fee numeric(10, 2);
  v_cs_tz text := 'Asia/Kolkata';
  v_clinic_today date;
  v_clinic_year integer;
  v_rl record;
  v_link public.patient_account_links;
  v_full_name text;
  v_dob date := null;
  v_approx_year integer := null;
  v_gender public.patient_gender := null;
  v_phone text := null;
  v_raw_phone text;
  v_address text := null;
  v_emerg_name text := null;
  v_raw_emerg_phone text;
  v_emerg_phone text := null;
  v_emerg_rel public.patient_contact_relation := null;
  v_rel public.patient_account_link_relation;
  v_norm_new jsonb := null;
  v_hash text;
  v_is_own_replay boolean := false;
begin
  select * into v_auth from private.assert_recent_online_auth(v_user_id);
  if not v_auth.ok then
    return private.rpc_error_response(403, v_auth.code, v_auth.message);
  end if;

  if p_clinic_id is null or p_clinic_doctor_id is null or p_start_at is null or p_idempotency_key is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic, doctor, slot start time, and idempotency key are required.');
  end if;
  if p_expected_schedule_version is null or p_expected_schedule_version < 1 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'A valid schedule version is required.');
  end if;
  if not pg_catalog.isfinite(p_start_at) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Appointment start timestamp must be finite.');
  end if;
  if p_expected_consultation_fee is null or p_expected_consultation_fee = 'NaN'::numeric
     or p_expected_consultation_fee = 'Infinity'::numeric or p_expected_consultation_fee = '-Infinity'::numeric
     or p_expected_consultation_fee < 0.00 or p_expected_consultation_fee > 1000000.00
     or p_expected_consultation_fee <> pg_catalog.round(p_expected_consultation_fee, 2) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Confirmed consultation fee must be a finite non-negative amount.');
  end if;
  v_fee := pg_catalog.round(p_expected_consultation_fee, 2);

  if coalesce(p_privacy_acknowledged, false) is distinct from true or v_notice_ver is null or pg_catalog.char_length(v_notice_ver) < 2 or pg_catalog.char_length(v_notice_ver) > 40 then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Acknowledge the clinic privacy notice before confirming your online appointment.');
  end if;

  if (p_patient_id is null) = (p_new_patient is null) then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Provide either an existing linked patient profile or new patient registration details.');
  end if;

  select exists (
    select 1 from public.appointments a
    where a.clinic_id = p_clinic_id
      and a.idempotency_key = p_idempotency_key
      and a.created_by = v_user_id
      and a.booking_source = 'online'::public.appointment_booking_source
  ) into v_is_own_replay;

  if not v_is_own_replay and not private.is_online_booking_enabled_for_clinic(p_clinic_id) then
    return private.rpc_error_response(403, 'ONLINE_BOOKING_DISABLED', 'Online self-service booking is currently unavailable for this clinic.');
  end if;

  perform private.mark_patient_only_account(v_user_id);

  select * into v_rl from private.consume_rate_limit('online_appointment_create', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many online booking attempts for this clinic. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  select * into v_rl from private.consume_rate_limit('online_appointment_create_global', v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many online booking attempts. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  if p_patient_id is not null then
    select * into v_link from public.patient_account_links pal
    where pal.clinic_id = p_clinic_id and pal.patient_id = p_patient_id and pal.user_id = v_user_id and pal.link_status = 'active'::public.patient_account_link_status;
    if not found then
      return private.rpc_error_response(403, 'FORBIDDEN', 'Selected patient profile is not actively linked to your verified account at this clinic.');
    end if;

    v_hash := private.compute_appointment_request_hash_v2(
      v_user_id, p_clinic_id, p_clinic_doctor_id, 'online'::public.appointment_booking_source,
      p_start_at, p_expected_schedule_version, v_fee, p_patient_id,
      null, null, null, null, null, null, null, null, null, null, v_notice_ver, true
    );

    return private.execute_appointment_booking(
      v_user_id, 'patient_account', p_clinic_id, p_patient_id, p_clinic_doctor_id,
      'online'::public.appointment_booking_source, p_start_at, p_expected_schedule_version,
      p_idempotency_key, v_fee, v_hash, null, v_link.id, null
    );
  end if;

  begin
    select coalesce(cs.timezone, 'Asia/Kolkata') into v_cs_tz from public.clinic_settings cs where cs.clinic_id = p_clinic_id;
    v_clinic_today := (pg_catalog.clock_timestamp() at time zone coalesce(v_cs_tz, 'Asia/Kolkata'))::date;
    v_clinic_year := extract(year from v_clinic_today)::integer;

    v_rel := nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'relationship_label', '')), '')::public.patient_account_link_relation;
    if v_rel is null then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Specify who this appointment is for (Self or Dependent).');
    end if;

    v_full_name := pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_new_patient ->> 'full_name', ''), '\s+', ' ', 'g'));
    if pg_catalog.char_length(v_full_name) < 1 or pg_catalog.char_length(v_full_name) > 120 or v_full_name ~ E'[\x01-\x1F\x7F]' then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Patient full name must be between 1 and 120 valid characters.');
    end if;

    if nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'date_of_birth', '')), '') is not null then
      v_dob := (p_new_patient ->> 'date_of_birth')::date;
    end if;
    if nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'approximate_birth_year', '')), '') is not null then
      v_approx_year := (p_new_patient ->> 'approximate_birth_year')::integer;
    end if;
    if v_dob is not null and v_approx_year is not null then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Provide either date of birth or approximate age, not both.');
    end if;
    if v_dob is not null and (v_dob < date '1900-01-01' or v_dob > v_clinic_today) then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Date of birth must be between 1900-01-01 and today.');
    end if;
    if v_approx_year is not null and (v_approx_year < 1900 or v_approx_year > v_clinic_year) then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Approximate birth year is out of valid range.');
    end if;

    if nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'gender', '')), '') is not null then
      v_gender := (p_new_patient ->> 'gender')::public.patient_gender;
    end if;

    v_raw_phone := pg_catalog.btrim(coalesce(p_new_patient ->> 'phone', ''));
    if v_raw_phone <> '' then
      v_phone := private.normalize_indian_phone(v_raw_phone);
      if v_phone is null then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Enter a valid 10-digit Indian phone number.');
      end if;
    end if;

    v_address := nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'address', '')), '');
    if v_address is not null and (pg_catalog.char_length(v_address) > 300 or v_address ~ E'[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]') then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Address must be 300 characters or fewer.');
    end if;

    v_emerg_name := nullif(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(p_new_patient ->> 'emergency_contact_name', ''), '\s+', ' ', 'g')), '');
    if v_emerg_name is not null and (pg_catalog.char_length(v_emerg_name) > 120 or v_emerg_name ~ E'[\x01-\x1F\x7F]') then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Emergency contact name must be 120 characters or fewer.');
    end if;

    v_raw_emerg_phone := pg_catalog.btrim(coalesce(p_new_patient ->> 'emergency_contact_phone', ''));
    if v_raw_emerg_phone <> '' then
      v_emerg_phone := private.normalize_indian_phone(v_raw_emerg_phone);
      if v_emerg_phone is null then
        return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Enter a valid 10-digit Indian emergency contact phone number.');
      end if;
    end if;

    if nullif(pg_catalog.btrim(coalesce(p_new_patient ->> 'emergency_contact_relation', '')), '') is not null then
      v_emerg_rel := (p_new_patient ->> 'emergency_contact_relation')::public.patient_contact_relation;
    end if;
    if v_emerg_rel is not null and v_emerg_name is null and v_emerg_phone is null then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Enter an emergency contact name or phone when specifying relation.');
    end if;
  exception
    when invalid_text_representation or datetime_field_overflow then
      return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Invalid patient profile field format.');
  end;

  v_norm_new := pg_catalog.jsonb_build_object(
    'full_name', v_full_name, 'date_of_birth', v_dob, 'approximate_birth_year', v_approx_year,
    'gender', v_gender, 'phone', v_phone, 'address', v_address,
    'emergency_contact_name', v_emerg_name, 'emergency_contact_phone', v_emerg_phone,
    'emergency_contact_relation', v_emerg_rel, 'relationship_label', v_rel,
    'verified_email', v_auth.verified_email, 'privacy_notice_version', v_notice_ver
  );

  v_hash := private.compute_appointment_request_hash_v2(
    v_user_id, p_clinic_id, p_clinic_doctor_id, 'online'::public.appointment_booking_source,
    p_start_at, p_expected_schedule_version, v_fee, null,
    v_full_name, v_dob, v_approx_year, v_gender, v_phone, v_address,
    v_emerg_name, v_emerg_phone, v_emerg_rel, v_rel, v_notice_ver, true
  );

  return private.execute_appointment_booking(
    v_user_id, 'patient_account', p_clinic_id, null, p_clinic_doctor_id,
    'online'::public.appointment_booking_source, p_start_at, p_expected_schedule_version,
    p_idempotency_key, v_fee, v_hash, null, null, v_norm_new
  );
end;
$function$;
