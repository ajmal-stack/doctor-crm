-- Phase 3.7.5: Fix heterogeneous record field compilation in deferred trigger
-- private.verify_prescription_visit_state() so patient_visits updates never attempt
-- compile-time NEW.visit_id field resolution. Also enforce that draft visits cannot hold
-- issued or superseded prescriptions.

create or replace function private.verify_prescription_visit_state()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_row jsonb := pg_catalog.to_jsonb(coalesce(new, old));
  v_clinic_id uuid := nullif(v_row ->> 'clinic_id', '')::uuid;
  v_visit_id uuid := case
    when tg_table_name = 'patient_visits' then nullif(v_row ->> 'id', '')::uuid
    else nullif(v_row ->> 'visit_id', '')::uuid
  end;
  v_visit_status public.visit_status;
begin
  if v_clinic_id is null or v_visit_id is null then
    return null;
  end if;

  select pv.status into v_visit_status
  from public.patient_visits pv
  where pv.clinic_id = v_clinic_id and pv.id = v_visit_id;

  if not found then
    return null;
  end if;

  if v_visit_status = 'draft'::public.visit_status then
    if exists (
      select 1 from public.visit_prescriptions vp
      where vp.clinic_id = v_clinic_id
        and vp.visit_id = v_visit_id
        and vp.status in ('issued'::public.prescription_status, 'superseded'::public.prescription_status)
    ) then
      raise exception 'Draft clinical visits cannot hold issued or superseded prescriptions'
        using errcode = '42501';
    end if;
  elsif v_visit_status = 'finalized'::public.visit_status then
    if exists (
      select 1 from public.visit_prescriptions vp
      where vp.clinic_id = v_clinic_id
        and vp.visit_id = v_visit_id
        and vp.status = 'draft'::public.prescription_status
    ) then
      raise exception 'Finalized clinical visits cannot retain draft prescriptions'
        using errcode = '42501';
    end if;

    if exists (
      select 1 from public.visit_prescriptions vp
      where vp.clinic_id = v_clinic_id
        and vp.visit_id = v_visit_id
        and vp.status in ('issued'::public.prescription_status, 'superseded'::public.prescription_status)
        and not exists (
          select 1 from public.prescription_items pi
          where pi.clinic_id = vp.clinic_id and pi.prescription_id = vp.id
        )
    ) then
      raise exception 'Issued prescriptions must contain at least one medicine item'
        using errcode = '22023';
    end if;

    if exists (
      select 1 from public.visit_prescriptions vp
      join public.visit_prescriptions prev
        on prev.clinic_id = vp.clinic_id
       and prev.visit_id = vp.visit_id
       and prev.id = vp.supersedes_prescription_id
      where vp.clinic_id = v_clinic_id
        and vp.visit_id = v_visit_id
        and prev.status is distinct from 'superseded'::public.prescription_status
    ) then
      raise exception 'Superseded predecessor prescription must be marked superseded'
        using errcode = '42501';
    end if;
  end if;

  return null;
end;
$function$;

revoke all on function private.verify_prescription_visit_state()
  from public, anon, authenticated, service_role;
