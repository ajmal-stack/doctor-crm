create or replace function private.compute_appointment_request_hash_v2(
  p_actor_user_id uuid, p_clinic_id uuid, p_clinic_doctor_id uuid,
  p_booking_source public.appointment_booking_source, p_start_at timestamptz,
  p_expected_schedule_version integer, p_expected_consultation_fee numeric,
  p_patient_id uuid default null, p_patient_full_name text default null,
  p_patient_date_of_birth date default null, p_patient_approximate_birth_year integer default null,
  p_patient_gender public.patient_gender default null, p_patient_phone text default null,
  p_patient_address text default null, p_patient_emergency_contact_name text default null,
  p_patient_emergency_contact_phone text default null,
  p_patient_emergency_contact_relation public.patient_contact_relation default null,
  p_relationship_label public.patient_account_link_relation default null,
  p_privacy_notice_version text default null, p_privacy_acknowledged boolean default null
)
returns text language sql immutable set search_path to ''
as $function$
  select pg_catalog.encode(
    extensions.digest(
      pg_catalog.jsonb_build_object(
        'hash_version', 2,
        'actor_user_id', p_actor_user_id::text,
        'clinic_id', p_clinic_id::text,
        'clinic_doctor_id', p_clinic_doctor_id::text,
        'booking_source', p_booking_source::text,
        'start_at_utc', pg_catalog.to_char(p_start_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'expected_schedule_version', p_expected_schedule_version,
        'expected_consultation_fee', pg_catalog.btrim(pg_catalog.to_char(pg_catalog.round(p_expected_consultation_fee, 2), 'FM999999990.00')),
        'patient_id', case when p_patient_id is null then null else p_patient_id::text end,
        'privacy_notice_version', coalesce(p_privacy_notice_version, ''),
        'privacy_acknowledged', coalesce(p_privacy_acknowledged, false),
        'patient_payload', case when p_patient_id is not null then null::jsonb else pg_catalog.jsonb_build_object(
          'full_name', coalesce(p_patient_full_name, ''),
          'date_of_birth', case when p_patient_date_of_birth is null then null else pg_catalog.to_char(p_patient_date_of_birth, 'YYYY-MM-DD') end,
          'approximate_birth_year', p_patient_approximate_birth_year,
          'gender', case when p_patient_gender is null then null else p_patient_gender::text end,
          'phone', coalesce(p_patient_phone, ''),
          'address', coalesce(p_patient_address, ''),
          'emergency_contact_name', coalesce(p_patient_emergency_contact_name, ''),
          'emergency_contact_phone', coalesce(p_patient_emergency_contact_phone, ''),
          'emergency_contact_relation', case when p_patient_emergency_contact_relation is null then null else p_patient_emergency_contact_relation::text end,
          'relationship_label', case when p_relationship_label is null then null else p_relationship_label::text end
        ) end
      )::text,
      'sha256'
    ),
    'hex'
  );
$function$;

revoke all on function private.compute_appointment_request_hash_v2(
  uuid, uuid, uuid, public.appointment_booking_source, timestamptz, integer, numeric,
  uuid, text, date, integer, public.patient_gender, text, text, text, text,
  public.patient_contact_relation, public.patient_account_link_relation, text, boolean
) from public, anon, authenticated;
