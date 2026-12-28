create or replace function private.assert_recent_online_auth(p_user_id uuid)
returns table (ok boolean, code text, message text, verified_email text)
language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_email text;
  v_confirmed timestamptz;
  v_jwt jsonb := coalesce(auth.jwt(), '{}'::jsonb);
  v_sid_text text := nullif(pg_catalog.btrim(coalesce(v_jwt ->> 'session_id', '')), '');
  v_sid uuid := null;
  v_session_created timestamptz;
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

  if v_sid_text is not null and v_sid_text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_sid := v_sid_text::uuid;
    select s.created_at, s.not_after into v_session_created, v_session_not_after
    from auth.sessions s where s.id = v_sid and s.user_id = p_user_id;
    if not found or (v_session_not_after is not null and v_session_not_after <= pg_catalog.clock_timestamp()) then
      return query select false, 'REAUTH_REQUIRED'::text, 'Your verification session is no longer active. Verify a fresh email code to continue.'::text, null::text;
      return;
    end if;
  end if;

  if jsonb_typeof(v_jwt -> 'amr') = 'array' then
    select max((elem ->> 'timestamp')::bigint) into v_amr_max
    from pg_catalog.jsonb_array_elements(v_jwt -> 'amr') elem
    where (elem ->> 'method') in ('otp', 'magiclink', 'password')
      and coalesce(elem ->> 'timestamp', '') ~ '^\d+$';
  end if;

  if v_amr_max is not null then
    if v_amr_max < v_cutoff_epoch then
      return query select false, 'REAUTH_REQUIRED'::text, 'For security, verify a fresh email code before confirming an online appointment.'::text, null::text;
      return;
    end if;
  elsif v_session_created is null or v_session_created < (pg_catalog.clock_timestamp() - interval '30 minutes') then
    return query select false, 'REAUTH_REQUIRED'::text, 'For security, verify a fresh email code before confirming an online appointment.'::text, null::text;
    return;
  end if;

  return query select true, 'OK'::text, 'Verified'::text, v_email;
end;
$function$;

revoke all on function private.assert_recent_online_auth(uuid) from public, anon, authenticated;
