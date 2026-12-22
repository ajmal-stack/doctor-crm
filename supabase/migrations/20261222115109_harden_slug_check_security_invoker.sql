-- Move SECURITY DEFINER slug lookup to private schema and keep public wrapper SECURITY INVOKER

create or replace function private.is_clinic_slug_available(p_slug text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_slug text := lower(trim(coalesce(p_slug, '')));
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required'
      using errcode = '42501';
  end if;

  if not private.can_create_clinic() then
    return false;
  end if;

  if v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
     or char_length(v_slug) < 2
     or char_length(v_slug) > 80 then
    return false;
  end if;

  return not exists (
    select 1
    from public.clinics c
    where c.slug = v_slug
  );
end;
$$;

revoke all on function private.is_clinic_slug_available(text) from public, anon;
grant execute on function private.is_clinic_slug_available(text) to authenticated, service_role;

create or replace function public.check_clinic_slug_available(p_slug text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.is_clinic_slug_available(p_slug);
$$;

revoke all on function public.check_clinic_slug_available(text) from public, anon;
grant execute on function public.check_clinic_slug_available(text) to authenticated, service_role;
