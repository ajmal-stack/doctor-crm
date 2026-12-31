-- Phase 3.7.7: Restore authenticated EXECUTE grant on private.get_patient_visit_history()
-- and make private.guard_clinical_child_immutability() schema-safe across all clinical child tables.

grant execute on function private.get_patient_visit_history(
  uuid, uuid, integer, timestamp with time zone, uuid
) to authenticated;

create or replace function private.guard_clinical_child_immutability()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then pg_catalog.to_jsonb(new) else null end;
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then pg_catalog.to_jsonb(old) else null end;
  v_row jsonb := coalesce(v_new, v_old);
  v_clinic_id uuid := nullif(v_row ->> 'clinic_id', '')::uuid;
  v_visit_id uuid := nullif(v_row ->> 'visit_id', '')::uuid;
  v_prescription_id uuid := nullif(v_row ->> 'prescription_id', '')::uuid;
  v_visit_status public.visit_status;
  v_rx_status public.prescription_status;
begin
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Direct clinical record mutations are prohibited'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE'
     and current_user in ('postgres', 'supabase_admin')
     and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null then
    return old;
  end if;

  if tg_table_name = 'prescription_items' then
    select vp.status into v_rx_status
    from public.visit_prescriptions vp
    where vp.clinic_id = v_clinic_id
      and vp.id = v_prescription_id;

    if v_rx_status is distinct from 'draft'::public.prescription_status then
      raise exception 'Issued or superseded prescription items are immutable'
        using errcode = '42501';
    end if;
    return coalesce(new, old);
  end if;

  select pv.status into v_visit_status
  from public.patient_visits pv
  where pv.clinic_id = v_clinic_id
    and pv.id = v_visit_id;

  -- Allow foreign-key ON DELETE SET NULL cleanup for staff actor references
  if tg_op = 'UPDATE'
     and current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
     and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null then
    if tg_table_name = 'visit_vitals'
       and (v_old - 'recorded_by' - 'voided_by') = (v_new - 'recorded_by' - 'voided_by')
       and (
         ((v_old ->> 'recorded_by') is not null and (v_new ->> 'recorded_by') is null)
         or ((v_old ->> 'voided_by') is not null and (v_new ->> 'voided_by') is null)
       ) then
      return new;
    elsif tg_table_name in ('visit_diagnoses', 'visit_investigations')
       and (v_old - 'created_by') = (v_new - 'created_by')
       and (v_old ->> 'created_by') is not null
       and (v_new ->> 'created_by') is null then
      return new;
    end if;
  end if;

  if v_visit_status is distinct from 'draft'::public.visit_status then
    raise exception 'Clinical observations, diagnoses, and investigations cannot be altered after consultation finalization'
      using errcode = '42501';
  end if;

  if tg_table_name = 'visit_vitals' and tg_op = 'UPDATE' then
    if (v_old - 'is_voided' - 'void_reason' - 'voided_by' - 'voided_at')
         is distinct from (v_new - 'is_voided' - 'void_reason' - 'voided_by' - 'voided_at')
       or coalesce((v_old ->> 'is_voided')::boolean, false) = true
       or coalesce((v_new ->> 'is_voided')::boolean, false) is distinct from true then
      raise exception 'Vital measurements cannot be edited in place; only active draft vitals can be voided'
        using errcode = '42501';
    end if;
  elsif tg_table_name = 'visit_vitals' and tg_op = 'DELETE' then
    raise exception 'Vital observations cannot be deleted; void erroneous entries instead'
      using errcode = '42501';
  end if;

  return coalesce(new, old);
end;
$function$;

revoke all on function private.guard_clinical_child_immutability()
  from public, anon, authenticated, service_role;
