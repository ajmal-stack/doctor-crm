create or replace function private.mark_patient_only_account(p_user_id uuid)
returns boolean language plpgsql security definer set search_path to ''
as $function$
declare
  v_has_password boolean := false;
begin
  if p_user_id is null then return false; end if;
  if exists (select 1 from public.clinic_members cm where cm.user_id = p_user_id)
     or exists (select 1 from public.clinics c where c.created_by = p_user_id) then
    return false;
  end if;
  select (coalesce(u.encrypted_password, '') <> '') into v_has_password from auth.users u where u.id = p_user_id;
  if not found or v_has_password then return false; end if;
  insert into private.patient_only_accounts (user_id, created_source) values (p_user_id, 'online_booking') on conflict (user_id) do nothing;
  return true;
end;
$function$;
revoke all on function private.mark_patient_only_account(uuid) from public, anon, authenticated;

create or replace function private.can_create_clinic()
returns boolean language sql stable security definer set search_path to ''
as $function$
  select (select auth.uid()) is not null
    and exists (
      select 1 from auth.users u join public.profiles p on p.id = u.id
      where u.id = (select auth.uid()) and u.email_confirmed_at is not null and coalesce(u.encrypted_password, '') <> ''
    )
    and not exists (select 1 from private.patient_only_accounts po where po.user_id = (select auth.uid()))
    and not exists (
      select 1 from public.clinic_members cm join public.clinics c on c.id = cm.clinic_id
      where cm.user_id = (select auth.uid()) and (cm.status in ('inactive', 'suspended') or c.status in ('inactive', 'suspended'))
    );
$function$;
