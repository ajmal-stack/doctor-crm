create or replace function private.get_my_online_appointment_details_by_slug(p_clinic_slug text, p_appointment_id uuid)
returns table(
  id uuid, clinic_id uuid, clinic_name text, clinic_slug text, clinic_city text, clinic_state text,
  public_booking_display_address text, public_booking_contact_phone text,
  appointment_code text, appointment_date date, start_at timestamptz, end_at timestamptz,
  appointment_duration_minutes integer, consultation_fee numeric, currency text, timezone text,
  status public.appointment_status, booking_source public.appointment_booking_source,
  patient_code text, patient_full_name text, relationship_label public.patient_account_link_relation,
  doctor_professional_name text, doctor_specialization text, doctor_qualifications text,
  created_at timestamptz
)
language plpgsql security definer set search_path to ''
as $function$
declare
  v_slug text := lower(pg_catalog.btrim(coalesce(p_clinic_slug, '')));
  v_clinic_id uuid;
begin
  if v_slug = '' or p_appointment_id is null then
    return;
  end if;

  select c.id into v_clinic_id from public.clinics c where c.slug = v_slug and c.status = 'active'::public.clinic_status;
  if not found then
    return;
  end if;

  return query select * from private.get_my_online_appointment_details(v_clinic_id, p_appointment_id);
end;
$function$;

revoke all on function private.get_my_online_appointment_details_by_slug(text, uuid) from public, anon, authenticated;
grant execute on function private.get_my_online_appointment_details_by_slug(text, uuid) to authenticated;

create or replace function public.get_my_online_appointment_details_by_slug(p_clinic_slug text, p_appointment_id uuid)
returns table(
  id uuid, clinic_id uuid, clinic_name text, clinic_slug text, clinic_city text, clinic_state text,
  public_booking_display_address text, public_booking_contact_phone text,
  appointment_code text, appointment_date date, start_at timestamptz, end_at timestamptz,
  appointment_duration_minutes integer, consultation_fee numeric, currency text, timezone text,
  status public.appointment_status, booking_source public.appointment_booking_source,
  patient_code text, patient_full_name text, relationship_label public.patient_account_link_relation,
  doctor_professional_name text, doctor_specialization text, doctor_qualifications text,
  created_at timestamptz
)
language sql set search_path to ''
as $function$ select * from private.get_my_online_appointment_details_by_slug(p_clinic_slug, p_appointment_id); $function$;

revoke all on function public.get_my_online_appointment_details_by_slug(text, uuid) from public, anon;
grant execute on function public.get_my_online_appointment_details_by_slug(text, uuid) to authenticated;
