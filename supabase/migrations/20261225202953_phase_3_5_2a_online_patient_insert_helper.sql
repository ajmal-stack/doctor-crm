create or replace function private.create_online_patient_and_link(
  p_clinic_id uuid, p_actor_user_id uuid, p_verified_email text,
  p_full_name text, p_dob date, p_approx_year integer,
  p_gender public.patient_gender, p_phone text, p_address text,
  p_emerg_name text, p_emerg_phone text,
  p_emerg_relation public.patient_contact_relation,
  p_relationship_label public.patient_account_link_relation,
  p_privacy_notice_version text
)
returns table (patient_id uuid, patient_code text, patient_full_name text, link_id uuid)
language plpgsql security definer set search_path to ''
as $function$
declare
  v_patient_code text;
  v_patient public.patients;
  v_link public.patient_account_links;
begin
  v_patient_code := private.next_patient_code(p_clinic_id);

  insert into public.patients (
    clinic_id, patient_code, full_name, date_of_birth, approximate_birth_year,
    gender, phone, email, address, emergency_contact_name, emergency_contact_phone,
    emergency_contact_relation, status, version, created_by, updated_by
  ) values (
    p_clinic_id, v_patient_code, p_full_name, p_dob, p_approx_year::smallint,
    p_gender, p_phone, p_verified_email, p_address, p_emerg_name, p_emerg_phone,
    p_emerg_relation, 'active'::public.patient_status, 1, p_actor_user_id, p_actor_user_id
  )
  returning * into v_patient;

  insert into public.patient_account_links (
    clinic_id, patient_id, user_id, relationship_label, link_status,
    verified_email, verification_method, privacy_notice_version, privacy_acknowledged_at, created_by
  ) values (
    p_clinic_id, v_patient.id, p_actor_user_id, p_relationship_label, 'active'::public.patient_account_link_status,
    p_verified_email, 'email_otp'::public.online_verification_mode, p_privacy_notice_version, now(), p_actor_user_id
  )
  returning * into v_link;

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
  values (
    p_clinic_id, p_actor_user_id, 'patient.created_online', 'patient', v_patient.id::text,
    pg_catalog.jsonb_build_object(
      'patient_code', v_patient.patient_code,
      'relationship_label', v_link.relationship_label,
      'privacy_notice_version', v_link.privacy_notice_version,
      'link_id', v_link.id
    )
  );

  insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata)
  values (
    p_clinic_id, p_actor_user_id, 'patient_account_link.created', 'patient_account_link', v_link.id::text,
    pg_catalog.jsonb_build_object(
      'patient_id', v_patient.id,
      'relationship_label', v_link.relationship_label,
      'verification_method', v_link.verification_method
    )
  );

  return query select v_patient.id, v_patient.patient_code, v_patient.full_name, v_link.id;
end;
$function$;

revoke all on function private.create_online_patient_and_link(
  uuid, uuid, text, text, date, integer, public.patient_gender, text, text,
  text, text, public.patient_contact_relation, public.patient_account_link_relation, text
) from public, anon, authenticated, service_role;
