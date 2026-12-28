create or replace function private.enroll_patient_portal_account()
returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_rl record;
  v_marked boolean := false;
  v_status record;
begin
  if v_user_id is null then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.');
  end if;

  select * into v_rl from private.consume_rate_limit('account_portal_enroll', v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many requests. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  v_marked := private.mark_patient_only_account(v_user_id);
  select * into v_status from private.get_account_portal_status();

  return private.rpc_success_response(
    'Patient portal status checked.',
    pg_catalog.jsonb_build_object(
      'account_type', v_status.account_type,
      'is_patient_only', v_status.is_patient_only,
      'can_create_clinic', v_status.can_create_clinic,
      'marked_now', v_marked
    )
  );
end;
$function$;

revoke all on function private.enroll_patient_portal_account() from public, anon, authenticated;
grant execute on function private.enroll_patient_portal_account() to authenticated;

create or replace function public.enroll_patient_portal_account()
returns jsonb language sql set search_path to ''
as $function$ select private.enroll_patient_portal_account(); $function$;

revoke all on function public.enroll_patient_portal_account() from public, anon;
grant execute on function public.enroll_patient_portal_account() to authenticated;

create or replace function private.has_eligible_doctor_membership(p_user_id uuid default auth.uid())
returns boolean language sql stable security definer set search_path to ''
as $function$
  select exists (
    select 1
    from public.clinic_members cm
    join public.clinics c on c.id = cm.clinic_id
    join auth.users u on u.id = cm.user_id
    where cm.user_id = p_user_id
      and u.email_confirmed_at is not null
      and coalesce(u.encrypted_password, '') <> ''
      and not exists (select 1 from private.patient_only_accounts po where po.user_id = cm.user_id)
      and cm.status = 'active'::public.clinic_member_status
      and cm.role in ('owner'::public.clinic_role, 'doctor'::public.clinic_role)
      and c.status = 'active'::public.clinic_status
  );
$function$;
