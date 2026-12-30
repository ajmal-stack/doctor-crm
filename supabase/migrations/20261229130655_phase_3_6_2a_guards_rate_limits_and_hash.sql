-- =============================================================================
-- Phase 3.6 Part 2a — Tidy Appointment Guard, Phase 3.6 Rate-Limit Buckets,
-- and Mutation Idempotency Hash Function
-- =============================================================================

create or replace function private.guard_appointment_invariants()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_only_actor_nullified boolean := false;
begin
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Direct appointment mutations are prohibited'
      using errcode = '42501';
  end if;

  if not pg_catalog.isfinite(new.start_at) or not pg_catalog.isfinite(new.end_at) then
    raise exception 'Appointment timestamps must be finite'
      using errcode = '22023';
  end if;

  if new.appointment_date is distinct from (new.start_at at time zone new.timezone)::date then
    raise exception 'Appointment date must match clinic-local start date'
      using errcode = '22023';
  end if;

  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id
       or old.clinic_id is distinct from new.clinic_id
       or old.appointment_code is distinct from new.appointment_code
       or old.patient_id is distinct from new.patient_id
       or old.clinic_doctor_id is distinct from new.clinic_doctor_id
       or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.doctor_user_id is distinct from new.doctor_user_id
       or old.currency is distinct from new.currency
       or old.timezone is distinct from new.timezone
       or old.booking_source is distinct from new.booking_source
       or old.booking_actor_type is distinct from new.booking_actor_type
       or old.online_patient_link_id is distinct from new.online_patient_link_id
       or old.idempotency_key is distinct from new.idempotency_key
       or old.request_hash is distinct from new.request_hash
       or old.request_hash_version is distinct from new.request_hash_version
       or old.created_by is distinct from new.created_by
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable appointment identity fields cannot be modified'
        using errcode = '42501';
    end if;

    v_only_actor_nullified :=
      current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
      and old.status is not distinct from new.status
      and old.version is not distinct from new.version
      and old.appointment_date is not distinct from new.appointment_date
      and old.start_at is not distinct from new.start_at
      and old.end_at is not distinct from new.end_at
      and old.appointment_duration_minutes is not distinct from new.appointment_duration_minutes
      and old.consultation_fee is not distinct from new.consultation_fee
      and old.schedule_version is not distinct from new.schedule_version
      and old.reschedule_count is not distinct from new.reschedule_count
      and old.patient_reschedule_count is not distinct from new.patient_reschedule_count
      and old.last_rescheduled_at is not distinct from new.last_rescheduled_at
      and old.last_rescheduled_by_actor_type is not distinct from new.last_rescheduled_by_actor_type
      and old.last_reschedule_reason_code is not distinct from new.last_reschedule_reason_code
      and old.cancelled_at is not distinct from new.cancelled_at
      and old.cancelled_by_actor_type is not distinct from new.cancelled_by_actor_type
      and old.cancellation_reason_code is not distinct from new.cancellation_reason_code
      and (new.updated_by is null or old.updated_by is not distinct from new.updated_by)
      and (new.last_rescheduled_by is null or old.last_rescheduled_by is not distinct from new.last_rescheduled_by)
      and (new.cancelled_by is null or old.cancelled_by is not distinct from new.cancelled_by)
      and (
        (old.updated_by is not null and new.updated_by is null)
        or (old.last_rescheduled_by is not null and new.last_rescheduled_by is null)
        or (old.cancelled_by is not null and new.cancelled_by is null)
      );

    if v_only_actor_nullified then
      return new;
    end if;

    if old.status is distinct from 'scheduled'::public.appointment_status then
      raise exception 'Terminal appointments cannot transition further'
        using errcode = '42501';
    end if;

    if new.version <> old.version + 1 then
      raise exception 'Appointment version must increment sequentially on lifecycle update'
        using errcode = '42501';
    end if;

    if new.status = 'cancelled'::public.appointment_status then
      if old.appointment_date is distinct from new.appointment_date
         or old.start_at is distinct from new.start_at
         or old.end_at is distinct from new.end_at
         or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
         or old.consultation_fee is distinct from new.consultation_fee
         or old.schedule_version is distinct from new.schedule_version
         or old.reschedule_count is distinct from new.reschedule_count
         or old.patient_reschedule_count is distinct from new.patient_reschedule_count
         or old.last_rescheduled_at is distinct from new.last_rescheduled_at
         or old.last_rescheduled_by is distinct from new.last_rescheduled_by
         or old.last_rescheduled_by_actor_type is distinct from new.last_rescheduled_by_actor_type
         or old.last_reschedule_reason_code is distinct from new.last_reschedule_reason_code
         or new.cancelled_at is null
         or new.cancelled_by_actor_type is null
         or new.cancelled_by_actor_type not in ('clinic_staff', 'patient_account')
         or new.cancellation_reason_code is null then
        raise exception 'Appointment booking and reschedule snapshots cannot be altered during cancellation'
          using errcode = '42501';
      end if;
    elsif new.status = 'scheduled'::public.appointment_status then
      if new.reschedule_count <> old.reschedule_count + 1
         or new.patient_reschedule_count not in (old.patient_reschedule_count, old.patient_reschedule_count + 1)
         or new.start_at is not distinct from old.start_at
         or new.last_rescheduled_at is null
         or new.last_rescheduled_by_actor_type is null
         or new.last_rescheduled_by_actor_type not in ('clinic_staff', 'patient_account')
         or (new.last_rescheduled_by_actor_type = 'clinic_staff' and new.patient_reschedule_count <> old.patient_reschedule_count)
         or (new.last_rescheduled_by_actor_type = 'patient_account' and new.patient_reschedule_count <> old.patient_reschedule_count + 1)
         or new.last_reschedule_reason_code is null
         or new.cancelled_at is not null
         or new.cancelled_by is not null
         or new.cancelled_by_actor_type is not null
         or new.cancellation_reason_code is not null then
        raise exception 'Invalid appointment reschedule transition invariants'
          using errcode = '42501';
      end if;
    else
      raise exception 'Unsupported appointment status transition'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function private.guard_appointment_invariants()
  from public, anon, authenticated, service_role;

create or replace function private.consume_rate_limit(p_bucket text, p_subject text)
returns table(
  allowed boolean,
  attempts integer,
  limit_value integer,
  retry_after_seconds integer,
  window_reset_at timestamp with time zone
)
language plpgsql
security definer
set search_path to ''
as $function$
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
    when 'slug_check' then v_limit := 30; v_window_seconds := 60;
    when 'clinic_create' then v_limit := 10; v_window_seconds := 600;
    when 'invite_write' then v_limit := 20; v_window_seconds := 3600;
    when 'invite_inspect' then v_limit := 30; v_window_seconds := 600;
    when 'invite_accept' then v_limit := 30; v_window_seconds := 600;
    when 'staff_revoke' then v_limit := 60; v_window_seconds := 600;
    when 'staff_role_update' then v_limit := 60; v_window_seconds := 600;
    when 'staff_status_update' then v_limit := 60; v_window_seconds := 600;
    when 'doctor_profile_write' then v_limit := 10; v_window_seconds := 600;
    when 'clinic_doctor_manage' then v_limit := 30; v_window_seconds := 600;
    when 'patient_create' then v_limit := 60; v_window_seconds := 600;
    when 'patient_update' then v_limit := 90; v_window_seconds := 600;
    when 'patient_status_update' then v_limit := 30; v_window_seconds := 600;
    when 'patient_duplicate_check' then v_limit := 60; v_window_seconds := 600;
    when 'patient_directory_read' then v_limit := 120; v_window_seconds := 600;
    when 'patient_detail_read' then v_limit := 90; v_window_seconds := 600;
    when 'schedule_read' then v_limit := 120; v_window_seconds := 600;
    when 'schedule_slots_read' then v_limit := 180; v_window_seconds := 600;
    when 'schedule_write' then v_limit := 30; v_window_seconds := 600;
    when 'schedule_exception_write' then v_limit := 60; v_window_seconds := 600;
    when 'appointment_create' then v_limit := 60; v_window_seconds := 600;
    when 'appointment_list_read' then v_limit := 120; v_window_seconds := 600;
    when 'appointment_detail_read' then v_limit := 90; v_window_seconds := 600;
    when 'appointment_summary_read' then v_limit := 120; v_window_seconds := 600;
    when 'appointment_cancel' then v_limit := 30; v_window_seconds := 600;
    when 'appointment_reschedule' then v_limit := 30; v_window_seconds := 600;
    when 'appointment_history_read' then v_limit := 90; v_window_seconds := 600;
    when 'clinic_policy_write' then v_limit := 20; v_window_seconds := 600;
    when 'public_anon_profile_read' then v_limit := 300; v_window_seconds := 60;
    when 'public_anon_slots_read' then v_limit := 600; v_window_seconds := 60;
    when 'public_user_slots_read' then v_limit := 60; v_window_seconds := 60;
    when 'public_invalid_slug' then v_limit := 120; v_window_seconds := 60;
    when 'online_patient_list_read' then v_limit := 60; v_window_seconds := 600;
    when 'online_appointment_create' then v_limit := 10; v_window_seconds := 600;
    when 'online_appointment_create_global' then v_limit := 20; v_window_seconds := 600;
    when 'online_detail_read' then v_limit := 90; v_window_seconds := 600;
    when 'online_appointment_list_read' then v_limit := 60; v_window_seconds := 600;
    when 'online_appointment_history_read' then v_limit := 90; v_window_seconds := 600;
    when 'online_appointment_cancel' then v_limit := 15; v_window_seconds := 600;
    when 'online_appointment_cancel_global' then v_limit := 25; v_window_seconds := 600;
    when 'online_appointment_reschedule' then v_limit := 15; v_window_seconds := 600;
    when 'online_appointment_reschedule_global' then v_limit := 25; v_window_seconds := 600;
    when 'online_reschedule_slots_read' then v_limit := 60; v_window_seconds := 60;
    when 'online_reschedule_slots_read_global' then v_limit := 120; v_window_seconds := 60;
    when 'clinic_settings_write' then v_limit := 20; v_window_seconds := 600;
    when 'account_portal_enroll' then v_limit := 20; v_window_seconds := 600;
    else raise exception 'Unsupported rate-limit bucket' using errcode = '22023';
  end case;

  if v_subject = '' or pg_catalog.char_length(v_subject) > 256 then
    raise exception 'Invalid rate-limit subject' using errcode = '22023';
  end if;

  v_epoch := pg_catalog.floor(extract(epoch from v_now))::bigint;
  v_window_start := pg_catalog.to_timestamp((v_epoch / v_window_seconds) * v_window_seconds);
  v_expires_at := v_window_start + pg_catalog.make_interval(secs => v_window_seconds);
  v_retry_after := greatest(1, pg_catalog.ceil(extract(epoch from (v_expires_at - v_now)))::integer);

  insert into private.rate_limits as rl (bucket, subject, window_start, attempts, expires_at, created_at, updated_at)
  values (p_bucket, v_subject, v_window_start, 1, v_expires_at, v_now, v_now)
  on conflict (bucket, subject, window_start) do update
  set attempts = least(rl.attempts + 1, v_limit + 1), updated_at = v_now
  returning rl.attempts into v_attempts;

  if v_attempts = 1 and pg_catalog.random() < 0.1 then
    with stale as (
      select rl.ctid from private.rate_limits rl
      where rl.expires_at <= v_now - interval '1 hour'
      order by rl.expires_at asc limit 25
    )
    delete from private.rate_limits rl using stale s where rl.ctid = s.ctid;
  end if;

  return query
  select (v_attempts <= v_limit), v_attempts, v_limit,
         case when v_attempts <= v_limit then 0 else v_retry_after end,
         v_expires_at;
end;
$function$;

revoke all on function private.consume_rate_limit(text, text)
  from public, anon, authenticated, service_role;

create or replace function private.compute_appointment_mutation_hash(
  p_actor_user_id uuid,
  p_actor_type text,
  p_operation_type text,
  p_clinic_id uuid,
  p_appointment_id uuid,
  p_expected_version integer,
  p_reason_code public.appointment_change_reason,
  p_new_start_at timestamptz default null,
  p_expected_schedule_version integer default null,
  p_expected_fee numeric default null,
  p_expected_duration_minutes integer default null
)
returns text
language sql
immutable
set search_path to ''
as $function$
  select pg_catalog.encode(
    extensions.digest(
      pg_catalog.jsonb_build_object(
        'hash_version', 1,
        'actor_user_id', p_actor_user_id::text,
        'actor_type', p_actor_type,
        'operation_type', p_operation_type,
        'clinic_id', p_clinic_id::text,
        'appointment_id', p_appointment_id::text,
        'expected_version', p_expected_version,
        'reason_code', p_reason_code::text,
        'new_start_at_utc', case
          when p_new_start_at is null then null
          else pg_catalog.to_char(p_new_start_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        end,
        'expected_schedule_version', p_expected_schedule_version,
        'expected_fee', case
          when p_expected_fee is null then null
          else pg_catalog.btrim(pg_catalog.to_char(pg_catalog.round(p_expected_fee, 2), 'FM999999990.00'))
        end,
        'expected_duration_minutes', p_expected_duration_minutes
      )::text,
      'sha256'
    ),
    'hex'
  );
$function$;

revoke all on function private.compute_appointment_mutation_hash(
  uuid, text, text, uuid, uuid, integer, public.appointment_change_reason,
  timestamptz, integer, numeric, integer
) from public, anon, authenticated, service_role;
