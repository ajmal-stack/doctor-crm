-- Fix authorization check inside SECURITY DEFINER private.get_user_profile_integrity_summary()
-- Never rely on current_user inside a SECURITY DEFINER function owned by postgres.
create or replace function private.get_user_profile_integrity_summary()
returns table (
  auth_users_count bigint,
  profiles_count bigint,
  missing_profiles_count bigint,
  orphan_profiles_count bigint,
  checked_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_jwt_role text := coalesce(nullif((select auth.role()), ''), '');
  v_role_setting text := coalesce(nullif(pg_catalog.current_setting('role', true), ''), 'none');
  v_is_direct_privileged_session boolean := (
    v_uid is null
    and v_jwt_role = ''
    and v_role_setting in ('none', 'postgres', 'service_role', 'supabase_admin')
    and session_user in ('postgres', 'service_role', 'supabase_admin')
  );
  v_is_service_role boolean := (
    v_jwt_role = 'service_role'
    or v_role_setting = 'service_role'
  );
  v_is_platform_admin boolean := (
    v_uid is not null
    and v_jwt_role = 'authenticated'
    and private.is_platform_admin()
  );
begin
  if not (v_is_direct_privileged_session or v_is_service_role or v_is_platform_admin) then
    raise exception 'Platform administrator privileges required'
      using errcode = '42501';
  end if;

  return query
  select
    (select count(*) from auth.users)::bigint as auth_users_count,
    (select count(*) from public.profiles)::bigint as profiles_count,
    (
      select count(*)
      from auth.users u
      where not exists (
        select 1
        from public.profiles p
        where p.id = u.id
      )
    )::bigint as missing_profiles_count,
    (
      select count(*)
      from public.profiles p
      where not exists (
        select 1
        from auth.users u
        where u.id = p.id
      )
    )::bigint as orphan_profiles_count,
    now() as checked_at;
end;
$$;
