drop policy if exists patient_account_links_deny_all on public.patient_account_links;
create policy patient_account_links_deny_all on public.patient_account_links
  as restrictive for all to anon, authenticated using (false) with check (false);

create or replace function private.guard_patient_account_link_invariants()
returns trigger language plpgsql security definer set search_path to ''
as $function$
begin
  if old.id is distinct from new.id or old.clinic_id is distinct from new.clinic_id
     or old.patient_id is distinct from new.patient_id or old.user_id is distinct from new.user_id
     or old.verified_email is distinct from new.verified_email or old.verification_method is distinct from new.verification_method
     or old.linked_at is distinct from new.linked_at or old.created_by is distinct from new.created_by then
    raise exception 'Immutable patient account link fields cannot be modified' using errcode = '42501';
  end if;
  if old.link_status = 'revoked'::public.patient_account_link_status and new.link_status = 'active'::public.patient_account_link_status then
    raise exception 'Revoked patient account links cannot be reactivated' using errcode = '42501';
  end if;
  return new;
end;
$function$;
revoke all on function private.guard_patient_account_link_invariants() from public, anon, authenticated;

drop trigger if exists guard_patient_account_link_invariants on public.patient_account_links;
create trigger guard_patient_account_link_invariants before update on public.patient_account_links
  for each row execute function private.guard_patient_account_link_invariants();

drop trigger if exists set_patient_account_links_updated_at on public.patient_account_links;
create trigger set_patient_account_links_updated_at before update on public.patient_account_links
  for each row execute function public.set_updated_at();
