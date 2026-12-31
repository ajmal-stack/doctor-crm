-- Phase 3.7.8: Close UPDATE bypass in private.prevent_visit_amendment_mutation() and
-- tighten immutable clinical fields inside private.guard_visit_prescription_invariants()
-- ON DELETE SET NULL actor cleanup branch.

create or replace function private.prevent_visit_amendment_mutation()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if current_user in ('anon', 'authenticated', 'authenticator', 'service_role') then
    raise exception 'Clinical amendments are append-only and cannot be modified or deleted'
      using errcode = '42501';
  end if;

  if tg_op = 'UPDATE'
     and current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
     and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null
     and old.id is not distinct from new.id
     and old.clinic_id is not distinct from new.clinic_id
     and old.visit_id is not distinct from new.visit_id
     and old.amendment_number is not distinct from new.amendment_number
     and old.target_section is not distinct from new.target_section
     and old.correction_type is not distinct from new.correction_type
     and old.reason_text is not distinct from new.reason_text
     and old.amendment_text is not distinct from new.amendment_text
     and old.new_prescription_id is not distinct from new.new_prescription_id
     and old.amended_by_clinic_doctor_id is not distinct from new.amended_by_clinic_doctor_id
     and old.amended_by_doctor_profile_id is not distinct from new.amended_by_doctor_profile_id
     and old.amended_by_doctor_user_id is not distinct from new.amended_by_doctor_user_id
     and old.amended_by_name_snapshot is not distinct from new.amended_by_name_snapshot
     and old.amended_at is not distinct from new.amended_at
     and old.created_at is not distinct from new.created_at
     and old.amended_by is not null
     and new.amended_by is null then
    return new;
  end if;

  if tg_op = 'DELETE'
     and current_user in ('postgres', 'supabase_admin')
     and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null then
    return old;
  end if;

  raise exception 'Clinical amendments are immutable'
    using errcode = '42501';
end;
$function$;

revoke all on function private.prevent_visit_amendment_mutation()
  from public, anon, authenticated, service_role;

create or replace function private.guard_visit_prescription_invariants()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_visit_status public.visit_status;
begin
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Direct prescription mutations are prohibited'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    if current_user in ('postgres', 'supabase_admin')
       and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null then
      return old;
    end if;
    if old.status is distinct from 'draft'::public.prescription_status then
      raise exception 'Issued or superseded prescriptions cannot be deleted'
        using errcode = '42501';
    end if;
    select pv.status into v_visit_status
    from public.patient_visits pv
    where pv.clinic_id = old.clinic_id and pv.id = old.visit_id;
    if v_visit_status is distinct from 'draft'::public.visit_status then
      raise exception 'Prescriptions on finalized visits cannot be deleted'
        using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id
       or old.clinic_id is distinct from new.clinic_id
       or old.visit_id is distinct from new.visit_id
       or old.patient_id is distinct from new.patient_id
       or old.clinic_doctor_id is distinct from new.clinic_doctor_id
       or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.doctor_user_id is distinct from new.doctor_user_id
       or old.supersedes_prescription_id is distinct from new.supersedes_prescription_id
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable prescription identity fields cannot be modified'
        using errcode = '42501';
    end if;

    if current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
       and nullif(pg_catalog.current_setting('request.jwt.claims', true), '') is null
       and old.status is not distinct from new.status
       and old.prescription_code is not distinct from new.prescription_code
       and old.prescriber_name_snapshot is not distinct from new.prescriber_name_snapshot
       and old.prescriber_qualifications_snapshot is not distinct from new.prescriber_qualifications_snapshot
       and old.prescriber_specialization_snapshot is not distinct from new.prescriber_specialization_snapshot
       and old.prescriber_reg_number_snapshot is not distinct from new.prescriber_reg_number_snapshot
       and old.prescriber_reg_council_snapshot is not distinct from new.prescriber_reg_council_snapshot
       and old.prescriber_reg_verified is not distinct from new.prescriber_reg_verified
       and old.clinic_name_snapshot is not distinct from new.clinic_name_snapshot
       and old.clinic_address_snapshot is not distinct from new.clinic_address_snapshot
       and old.clinic_phone_snapshot is not distinct from new.clinic_phone_snapshot
       and old.general_instructions is not distinct from new.general_instructions
       and old.issued_at is not distinct from new.issued_at
       and old.superseded_at is not distinct from new.superseded_at
       and old.superseded_reason is not distinct from new.superseded_reason
       and (new.created_by is not distinct from old.created_by or (old.created_by is not null and new.created_by is null))
       and (new.issued_by is not distinct from old.issued_by or (old.issued_by is not null and new.issued_by is null))
       and (new.superseded_by is not distinct from old.superseded_by or (old.superseded_by is not null and new.superseded_by is null))
       and (
         (old.issued_by is not null and new.issued_by is null)
         or (old.superseded_by is not null and new.superseded_by is null)
         or (old.created_by is not null and new.created_by is null)
       ) then
      return new;
    end if;

    if old.status = 'superseded'::public.prescription_status then
      raise exception 'Superseded prescriptions are immutable'
        using errcode = '42501';
    elsif old.status = 'issued'::public.prescription_status then
      if new.status is distinct from 'superseded'::public.prescription_status
         or old.prescription_code is distinct from new.prescription_code
         or old.prescriber_name_snapshot is distinct from new.prescriber_name_snapshot
         or old.prescriber_qualifications_snapshot is distinct from new.prescriber_qualifications_snapshot
         or old.prescriber_specialization_snapshot is distinct from new.prescriber_specialization_snapshot
         or old.prescriber_reg_number_snapshot is distinct from new.prescriber_reg_number_snapshot
         or old.prescriber_reg_council_snapshot is distinct from new.prescriber_reg_council_snapshot
         or old.prescriber_reg_verified is distinct from new.prescriber_reg_verified
         or old.clinic_name_snapshot is distinct from new.clinic_name_snapshot
         or old.clinic_address_snapshot is distinct from new.clinic_address_snapshot
         or old.clinic_phone_snapshot is distinct from new.clinic_phone_snapshot
         or old.general_instructions is distinct from new.general_instructions
         or old.issued_at is distinct from new.issued_at
         or old.issued_by is distinct from new.issued_by
         or new.superseded_at is null
         or new.superseded_reason is null then
        raise exception 'Issued prescriptions may only be superseded via clinical amendment without modifying original content'
          using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$function$;

revoke all on function private.guard_visit_prescription_invariants()
  from public, anon, authenticated, service_role;
