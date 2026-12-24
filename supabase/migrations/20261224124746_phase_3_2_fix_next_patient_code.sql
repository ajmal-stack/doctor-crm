-- =============================================================================
-- Phase 3.2 Corrective Migration — Unqualified GREATEST() AST expression in
-- private.next_patient_code() + explicit deny-all policy on private.clinic_patient_counters.
-- =============================================================================

create or replace function private.next_patient_code(p_clinic_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_next bigint;
begin
  insert into private.clinic_patient_counters as cpc (clinic_id, last_value, updated_at)
  values (p_clinic_id, 1, now())
  on conflict (clinic_id) do update
    set last_value = cpc.last_value + 1,
        updated_at = now()
    where cpc.last_value < 9999999999
  returning cpc.last_value into v_next;

  if not found then
    raise exception 'Clinic patient identifier limit has been reached'
      using errcode = '54000';
  end if;

  return 'PAT-' || pg_catalog.lpad(
    v_next::text,
    greatest(6, pg_catalog.char_length(v_next::text)),
    '0'
  );
end;
$$;

revoke all on function private.next_patient_code(uuid)
  from public, anon, authenticated;
grant execute on function private.next_patient_code(uuid)
  to service_role;

create policy "clinic_patient_counters_deny_all"
  on private.clinic_patient_counters
  for all
  to public
  using (false)
  with check (false);
