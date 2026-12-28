create or replace function private.consume_rate_limit(p_bucket text, p_subject text)
returns table(allowed boolean, attempts integer, limit_value integer, retry_after_seconds integer, window_reset_at timestamptz)
language plpgsql security definer set search_path to ''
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
    when 'public_anon_profile_read' then v_limit := 300; v_window_seconds := 60;
    when 'public_anon_slots_read' then v_limit := 600; v_window_seconds := 60;
    when 'public_user_slots_read' then v_limit := 60; v_window_seconds := 60;
    when 'public_invalid_slug' then v_limit := 120; v_window_seconds := 60;
    when 'online_patient_list_read' then v_limit := 60; v_window_seconds := 600;
    when 'online_appointment_create' then v_limit := 10; v_window_seconds := 600;
    when 'online_appointment_create_global' then v_limit := 20; v_window_seconds := 600;
    when 'online_detail_read' then v_limit := 90; v_window_seconds := 600;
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
