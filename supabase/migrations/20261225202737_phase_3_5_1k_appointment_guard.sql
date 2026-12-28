create or replace function private.guard_appointment_invariants()
returns trigger language plpgsql security definer set search_path to ''
as $function$
begin
  if not pg_catalog.isfinite(new.start_at) or not pg_catalog.isfinite(new.end_at) then
    raise exception 'Appointment timestamps must be finite' using errcode = '22023';
  end if;
  if new.appointment_date is distinct from (new.start_at at time zone new.timezone)::date then
    raise exception 'Appointment date must match clinic-local start date' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id or old.clinic_id is distinct from new.clinic_id
       or old.appointment_code is distinct from new.appointment_code or old.patient_id is distinct from new.patient_id
       or old.clinic_doctor_id is distinct from new.clinic_doctor_id or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.doctor_user_id is distinct from new.doctor_user_id or old.appointment_date is distinct from new.appointment_date
       or old.start_at is distinct from new.start_at or old.end_at is distinct from new.end_at
       or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
       or old.consultation_fee is distinct from new.consultation_fee or old.currency is distinct from new.currency
       or old.timezone is distinct from new.timezone or old.schedule_version is distinct from new.schedule_version
       or old.status is distinct from new.status or old.booking_source is distinct from new.booking_source
       or old.booking_actor_type is distinct from new.booking_actor_type
       or old.request_hash_version is distinct from new.request_hash_version
       or old.online_patient_link_id is distinct from new.online_patient_link_id
       or old.idempotency_key is distinct from new.idempotency_key or old.request_hash is distinct from new.request_hash
       or old.version is distinct from new.version or old.created_by is distinct from new.created_by
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable appointment fields cannot be modified' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$function$;
