create or replace function private.get_account_portal_status()
returns table (account_type text, can_create_clinic boolean, has_active_membership boolean, has_restricted_membership boolean, is_patient_only boolean)
language plpgsql stable security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_has_pw boolean := false;
  v_active boolean := false;
  v_restricted boolean := false;
  v_po boolean := false;
  v_type text := 'clinic_onboarding_eligible';
begin
  if v_user_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select (coalesce(u.encrypted_password, '') <> '') into v_has_pw from auth.users u where u.id = v_user_id;
  select exists (select 1 from public.clinic_members cm join public.clinics c on c.id = cm.clinic_id where cm.user_id = v_user_id and cm.status = 'active' and c.status = 'active') into v_active;
  select exists (select 1 from public.clinic_members cm join public.clinics c on c.id = cm.clinic_id where cm.user_id = v_user_id and (cm.status in ('inactive','suspended') or c.status in ('inactive','suspended'))) into v_restricted;
  select exists (select 1 from private.patient_only_accounts po where po.user_id = v_user_id) into v_po;
  if v_active or v_restricted then v_type := 'clinic_member';
  elsif v_po or not coalesce(v_has_pw, false) then v_type := 'patient_only';
  end if;
  return query select v_type, (v_type = 'clinic_onboarding_eligible' and private.can_create_clinic()), v_active, v_restricted, (v_type = 'patient_only');
end;
$function$;
revoke all on function private.get_account_portal_status() from public, anon, authenticated;
grant execute on function private.get_account_portal_status() to authenticated;

create or replace function public.get_account_portal_status()
returns table (account_type text, can_create_clinic boolean, has_active_membership boolean, has_restricted_membership boolean, is_patient_only boolean)
language sql stable set search_path to ''
as $function$ select * from private.get_account_portal_status(); $function$;
revoke all on function public.get_account_portal_status() from public, anon;
grant execute on function public.get_account_portal_status() to authenticated;
