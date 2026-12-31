-- =============================================================================
-- Phase 3.7 Part 1b — Clinical Tables, Composite Tenant FKs, Indexes & RLS
-- Strictly additive migration preserving all Phase 1-3.6 tables and records.
-- Enforces RPC-only clinical access: zero direct table access for anon/auth.
-- =============================================================================

-- 1. Extend appointments & appointment_events lifecycle constraints
alter table public.appointments
  drop constraint if exists appointments_phase36_status_check;

alter table public.appointments
  add constraint appointments_phase37_status_check check (
    status in (
      'scheduled'::public.appointment_status,
      'in_progress'::public.appointment_status,
      'completed'::public.appointment_status,
      'cancelled'::public.appointment_status
    )
  );

alter table public.appointments
  add constraint appointments_clinic_appt_patient_doctor_key unique (
    clinic_id,
    id,
    patient_id,
    clinic_doctor_id,
    doctor_profile_id,
    doctor_user_id
  );

alter table public.appointment_events
  drop constraint if exists appointment_events_actor_role_check;

alter table public.appointment_events
  add constraint appointment_events_actor_role_check check (
    actor_role is null
    or actor_role in ('owner', 'manager', 'doctor', 'receptionist', 'patient_account')
  );

alter table public.appointment_events
  drop constraint if exists appointment_events_shape_check;

alter table public.appointment_events
  add constraint appointment_events_shape_check check (
    (
      event_type = 'created'::public.appointment_event_type
      and appointment_version = 1
      and previous_status is null
      and previous_appointment_date is null
      and previous_start_at is null
      and previous_end_at is null
      and previous_duration_minutes is null
      and previous_consultation_fee is null
      and previous_schedule_version is null
      and previous_reschedule_count is null
      and previous_patient_reschedule_count is null
      and new_status = 'scheduled'::public.appointment_status
      and new_reschedule_count = 0
      and new_patient_reschedule_count = 0
      and reason_code is null
      and mutation_idempotency_key is null
    )
    or
    (
      event_type = 'rescheduled'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status = 'scheduled'::public.appointment_status
      and new_status = 'scheduled'::public.appointment_status
      and new_start_at is distinct from previous_start_at
      and new_reschedule_count = previous_reschedule_count + 1
      and (
        (actor_type = 'clinic_staff' and new_patient_reschedule_count = previous_patient_reschedule_count)
        or (actor_type = 'patient_account' and new_patient_reschedule_count = previous_patient_reschedule_count + 1)
      )
      and reason_code is not null
      and mutation_idempotency_key is not null
    )
    or
    (
      event_type = 'cancelled'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status = 'scheduled'::public.appointment_status
      and new_status = 'cancelled'::public.appointment_status
      and new_appointment_date = previous_appointment_date
      and new_start_at = previous_start_at
      and new_end_at = previous_end_at
      and new_duration_minutes = previous_duration_minutes
      and new_consultation_fee = previous_consultation_fee
      and new_schedule_version = previous_schedule_version
      and new_reschedule_count = previous_reschedule_count
      and new_patient_reschedule_count = previous_patient_reschedule_count
      and reason_code is not null
      and mutation_idempotency_key is not null
    )
    or
    (
      event_type = 'consultation_started'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status = 'scheduled'::public.appointment_status
      and new_status = 'in_progress'::public.appointment_status
      and actor_type = 'clinic_staff'
      and actor_role in ('owner', 'doctor')
      and new_appointment_date = previous_appointment_date
      and new_start_at = previous_start_at
      and new_end_at = previous_end_at
      and new_duration_minutes = previous_duration_minutes
      and new_consultation_fee = previous_consultation_fee
      and new_schedule_version = previous_schedule_version
      and new_reschedule_count = previous_reschedule_count
      and new_patient_reschedule_count = previous_patient_reschedule_count
      and reason_code is null
      and mutation_idempotency_key is not null
    )
    or
    (
      event_type = 'consultation_completed'::public.appointment_event_type
      and appointment_version >= 3
      and previous_status = 'in_progress'::public.appointment_status
      and new_status = 'completed'::public.appointment_status
      and actor_type = 'clinic_staff'
      and actor_role in ('owner', 'doctor')
      and new_appointment_date = previous_appointment_date
      and new_start_at = previous_start_at
      and new_end_at = previous_end_at
      and new_duration_minutes = previous_duration_minutes
      and new_consultation_fee = previous_consultation_fee
      and new_schedule_version = previous_schedule_version
      and new_reschedule_count = previous_reschedule_count
      and new_patient_reschedule_count = previous_patient_reschedule_count
      and reason_code is null
      and mutation_idempotency_key is not null
    )
  );

alter table private.appointment_mutation_idempotency
  drop constraint if exists appointment_mutation_idempotency_operation_type_check;

alter table private.appointment_mutation_idempotency
  add constraint appointment_mutation_idempotency_operation_type_check check (
    operation_type in ('cancel', 'reschedule', 'start_consultation', 'complete_consultation')
  );

-- 2. Private clinical counters & mutation idempotency tables
create table private.clinic_visit_counters (
  clinic_id uuid primary key references public.clinics(id) on delete restrict,
  last_number bigint not null default 0 check (last_number >= 0 and last_number <= 9999999999),
  updated_at timestamptz not null default now()
);

create table private.clinic_prescription_counters (
  clinic_id uuid primary key references public.clinics(id) on delete restrict,
  last_number bigint not null default 0 check (last_number >= 0 and last_number <= 9999999999),
  updated_at timestamptz not null default now()
);

-- 3. Seven normalized public clinical tables
create table public.patient_visits (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  appointment_id uuid not null,
  patient_id uuid not null,
  clinic_doctor_id uuid not null,
  doctor_profile_id uuid not null,
  doctor_user_id uuid not null,
  visit_code text not null check (visit_code ~ '^VIS-[0-9]{6,10}$'),
  status public.visit_status not null default 'draft',
  version integer not null default 1 check (version >= 1),

  -- Patient-reported intake (separated from clinician-verified findings)
  chief_complaints text check (
    chief_complaints is null
    or (
      chief_complaints = pg_catalog.btrim(chief_complaints)
      and pg_catalog.char_length(chief_complaints) between 1 and 1000
      and chief_complaints !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  history_of_present_illness text check (
    history_of_present_illness is null
    or (
      history_of_present_illness = pg_catalog.btrim(history_of_present_illness)
      and pg_catalog.char_length(history_of_present_illness) between 1 and 4000
      and history_of_present_illness !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  reported_medical_history text check (
    reported_medical_history is null
    or (
      reported_medical_history = pg_catalog.btrim(reported_medical_history)
      and pg_catalog.char_length(reported_medical_history) between 1 and 2000
      and reported_medical_history !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  reported_allergies text check (
    reported_allergies is null
    or (
      reported_allergies = pg_catalog.btrim(reported_allergies)
      and pg_catalog.char_length(reported_allergies) between 1 and 1000
      and reported_allergies !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),

  -- Doctor-confirmed clinical findings
  confirmed_medical_history text check (
    confirmed_medical_history is null
    or (
      confirmed_medical_history = pg_catalog.btrim(confirmed_medical_history)
      and pg_catalog.char_length(confirmed_medical_history) between 1 and 2000
      and confirmed_medical_history !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  confirmed_allergies text check (
    confirmed_allergies is null
    or (
      confirmed_allergies = pg_catalog.btrim(confirmed_allergies)
      and pg_catalog.char_length(confirmed_allergies) between 1 and 1000
      and confirmed_allergies !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  blood_group public.patient_blood_group,
  clinical_examination text check (
    clinical_examination is null
    or (
      clinical_examination = pg_catalog.btrim(clinical_examination)
      and pg_catalog.char_length(clinical_examination) between 1 and 4000
      and clinical_examination !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  clinical_assessment text check (
    clinical_assessment is null
    or (
      clinical_assessment = pg_catalog.btrim(clinical_assessment)
      and pg_catalog.char_length(clinical_assessment) between 1 and 3000
      and clinical_assessment !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  treatment_plan text check (
    treatment_plan is null
    or (
      treatment_plan = pg_catalog.btrim(treatment_plan)
      and pg_catalog.char_length(treatment_plan) between 1 and 3000
      and treatment_plan !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  follow_up_instructions text check (
    follow_up_instructions is null
    or (
      follow_up_instructions = pg_catalog.btrim(follow_up_instructions)
      and pg_catalog.char_length(follow_up_instructions) between 1 and 2000
      and follow_up_instructions !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  recommended_follow_up_date date,

  -- Lifecycle timestamps & immutable clinician finalization snapshot
  visit_date date not null,
  timezone text not null default 'Asia/Kolkata' check (timezone = 'Asia/Kolkata'),
  started_at timestamptz not null default pg_catalog.clock_timestamp(),
  finalized_at timestamptz,
  finalized_by uuid references public.profiles(id) on delete set null,
  finalizing_doctor_name_snapshot text,
  finalizing_doctor_qualifications_snapshot text,
  finalizing_doctor_specialization_snapshot text,
  finalizing_doctor_reg_number_snapshot text,
  finalizing_doctor_reg_council_snapshot text,
  finalizing_doctor_reg_verified boolean not null default false,
  amendment_count integer not null default 0 check (amendment_count >= 0),
  last_amended_at timestamptz,
  last_amended_by uuid references public.profiles(id) on delete set null,
  created_by uuid not null references public.profiles(id) on delete restrict,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint patient_visits_clinic_id_id_key unique (clinic_id, id),
  constraint patient_visits_clinic_appointment_key unique (clinic_id, appointment_id),
  constraint patient_visits_clinic_code_key unique (clinic_id, visit_code),
  constraint patient_visits_clinic_visit_patient_doctor_key unique (
    clinic_id, id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id
  ),
  constraint patient_visits_clinic_visit_doctor_key unique (
    clinic_id, id, clinic_doctor_id, doctor_profile_id, doctor_user_id
  ),
  constraint patient_visits_patient_fkey foreign key (clinic_id, patient_id)
    references public.patients(clinic_id, id) on delete restrict,
  constraint patient_visits_clinic_doctor_fkey foreign key (clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    references public.clinic_doctors(clinic_id, id, doctor_profile_id, user_id) on delete restrict,
  constraint patient_visits_appointment_composite_fkey foreign key (clinic_id, appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    references public.appointments(clinic_id, id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id) on delete restrict,
  constraint patient_visits_lifecycle_fields_check check (
    (
      status = 'draft'::public.visit_status
      and finalized_at is null
      and finalized_by is null
      and finalizing_doctor_name_snapshot is null
      and amendment_count = 0
      and last_amended_at is null
      and last_amended_by is null
    )
    or
    (
      status = 'finalized'::public.visit_status
      and finalized_at is not null
      and finalizing_doctor_name_snapshot is not null
    )
  ),
  constraint patient_visits_follow_up_date_check check (
    recommended_follow_up_date is null or recommended_follow_up_date >= visit_date
  )
);

create trigger set_patient_visits_updated_at
  before update on public.patient_visits
  for each row
  execute function public.set_updated_at();

create table public.visit_vitals (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  visit_id uuid not null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  recorded_by uuid references public.profiles(id) on delete set null,
  bp_systolic_mmhg smallint check (bp_systolic_mmhg is null or bp_systolic_mmhg between 30 and 350),
  bp_diastolic_mmhg smallint check (bp_diastolic_mmhg is null or bp_diastolic_mmhg between 15 and 220),
  pulse_bpm smallint check (pulse_bpm is null or pulse_bpm between 20 and 300),
  respiratory_rate smallint check (respiratory_rate is null or respiratory_rate between 4 and 80),
  temperature_c numeric(4,1) check (temperature_c is null or temperature_c between 25.0 and 45.0),
  spo2_pct smallint check (spo2_pct is null or spo2_pct between 30 and 100),
  weight_kg numeric(5,2) check (weight_kg is null or weight_kg between 0.30 and 500.00),
  height_cm numeric(5,1) check (height_cm is null or height_cm between 20.0 and 280.0),
  bmi_kg_m2 numeric(5,2) check (bmi_kg_m2 is null or bmi_kg_m2 between 5.00 and 150.00),
  notes text check (
    notes is null
    or (
      notes = pg_catalog.btrim(notes)
      and pg_catalog.char_length(notes) between 1 and 300
      and notes !~ E'[\\x01-\\x1F\\x7F]'
    )
  ),
  is_voided boolean not null default false,
  void_reason text check (
    void_reason is null
    or (
      void_reason = pg_catalog.btrim(void_reason)
      and pg_catalog.char_length(void_reason) between 3 and 250
      and void_reason !~ E'[\\x01-\\x1F\\x7F]'
    )
  ),
  voided_by uuid references public.profiles(id) on delete set null,
  voided_at timestamptz,
  created_at timestamptz not null default now(),

  constraint visit_vitals_visit_fkey foreign key (clinic_id, visit_id)
    references public.patient_visits(clinic_id, id) on delete restrict,
  constraint visit_vitals_bp_pair_check check (
    bp_systolic_mmhg is null or bp_diastolic_mmhg is null or bp_diastolic_mmhg < bp_systolic_mmhg
  ),
  constraint visit_vitals_void_fields_check check (
    (is_voided = false and void_reason is null and voided_at is null and voided_by is null)
    or (is_voided = true and void_reason is not null and voided_at is not null)
  ),
  constraint visit_vitals_non_empty_check check (
    bp_systolic_mmhg is not null
    or bp_diastolic_mmhg is not null
    or pulse_bpm is not null
    or respiratory_rate is not null
    or temperature_c is not null
    or spo2_pct is not null
    or weight_kg is not null
    or height_cm is not null
  )
);

create table public.visit_diagnoses (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  visit_id uuid not null,
  diagnosis_type public.diagnosis_type not null,
  certainty public.diagnosis_certainty not null default 'provisional',
  diagnosis_text text not null check (
    diagnosis_text = pg_catalog.btrim(diagnosis_text)
    and pg_catalog.char_length(diagnosis_text) between 2 and 300
    and diagnosis_text !~ E'[\\x01-\\x1F\\x7F]'
  ),
  clinical_notes text check (
    clinical_notes is null
    or (
      clinical_notes = pg_catalog.btrim(clinical_notes)
      and pg_catalog.char_length(clinical_notes) between 1 and 1000
      and clinical_notes !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  coding_system text check (coding_system is null), -- Reserved for deferred ICD-10/SNOMED integration
  diagnosis_code text check (diagnosis_code is null), -- Reserved for deferred ICD-10/SNOMED integration
  sort_order integer not null default 1 check (sort_order between 1 and 50),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint visit_diagnoses_visit_fkey foreign key (clinic_id, visit_id)
    references public.patient_visits(clinic_id, id) on delete restrict,
  constraint visit_diagnoses_visit_sort_key unique (visit_id, sort_order)
);

create unique index visit_diagnoses_one_primary_idx
  on public.visit_diagnoses (visit_id)
  where diagnosis_type = 'primary'::public.diagnosis_type;

create trigger set_visit_diagnoses_updated_at
  before update on public.visit_diagnoses
  for each row
  execute function public.set_updated_at();

create table public.visit_prescriptions (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  visit_id uuid not null,
  patient_id uuid not null,
  clinic_doctor_id uuid not null,
  doctor_profile_id uuid not null,
  doctor_user_id uuid not null,
  prescription_code text check (
    prescription_code is null or prescription_code ~ '^RX-[0-9]{6,10}$'
  ),
  status public.prescription_status not null default 'draft',
  supersedes_prescription_id uuid,
  prescriber_name_snapshot text,
  prescriber_qualifications_snapshot text,
  prescriber_specialization_snapshot text,
  prescriber_reg_number_snapshot text,
  prescriber_reg_council_snapshot text,
  prescriber_reg_verified boolean not null default false,
  clinic_name_snapshot text,
  clinic_address_snapshot text,
  clinic_phone_snapshot text,
  general_instructions text check (
    general_instructions is null
    or (
      general_instructions = pg_catalog.btrim(general_instructions)
      and pg_catalog.char_length(general_instructions) between 1 and 1000
      and general_instructions !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
    )
  ),
  issued_at timestamptz,
  issued_by uuid references public.profiles(id) on delete set null,
  superseded_at timestamptz,
  superseded_by uuid references public.profiles(id) on delete set null,
  superseded_reason text check (
    superseded_reason is null
    or (
      superseded_reason = pg_catalog.btrim(superseded_reason)
      and pg_catalog.char_length(superseded_reason) between 3 and 500
      and superseded_reason !~ E'[\\x01-\\x1F\\x7F]'
    )
  ),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint visit_prescriptions_clinic_id_id_key unique (clinic_id, id),
  constraint visit_prescriptions_clinic_visit_id_key unique (clinic_id, visit_id, id),
  constraint visit_prescriptions_clinic_visit_patient_id_key unique (clinic_id, visit_id, patient_id, id),
  constraint visit_prescriptions_clinic_doctor_fkey foreign key (clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    references public.clinic_doctors(clinic_id, id, doctor_profile_id, user_id) on delete restrict,
  constraint visit_prescriptions_patient_fkey foreign key (clinic_id, patient_id)
    references public.patients(clinic_id, id) on delete restrict,
  constraint visit_prescriptions_visit_composite_fkey foreign key (clinic_id, visit_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    references public.patient_visits(clinic_id, id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id) on delete restrict,
  constraint visit_prescriptions_supersedes_composite_fkey foreign key (clinic_id, visit_id, patient_id, supersedes_prescription_id)
    references public.visit_prescriptions(clinic_id, visit_id, patient_id, id) on delete restrict,
  constraint visit_prescriptions_no_self_supersede_check check (
    supersedes_prescription_id is null or supersedes_prescription_id <> id
  ),
  constraint visit_prescriptions_status_fields_check check (
    (
      status = 'draft'::public.prescription_status
      and prescription_code is null
      and issued_at is null
      and superseded_at is null
      and superseded_reason is null
    )
    or
    (
      status = 'issued'::public.prescription_status
      and prescription_code is not null
      and issued_at is not null
      and prescriber_name_snapshot is not null
      and clinic_name_snapshot is not null
      and superseded_at is null
      and superseded_reason is null
    )
    or
    (
      status = 'superseded'::public.prescription_status
      and prescription_code is not null
      and issued_at is not null
      and prescriber_name_snapshot is not null
      and clinic_name_snapshot is not null
      and superseded_at is not null
      and superseded_reason is not null
    )
  )
);

create unique index visit_prescriptions_code_key
  on public.visit_prescriptions (clinic_id, prescription_code)
  where prescription_code is not null;
create unique index visit_prescriptions_one_draft_idx
  on public.visit_prescriptions (clinic_id, visit_id)
  where status = 'draft'::public.prescription_status;
create unique index visit_prescriptions_one_issued_idx
  on public.visit_prescriptions (clinic_id, visit_id)
  where status = 'issued'::public.prescription_status;
create unique index visit_prescriptions_supersedes_unique_idx
  on public.visit_prescriptions (clinic_id, visit_id, supersedes_prescription_id)
  where supersedes_prescription_id is not null;

create trigger set_visit_prescriptions_updated_at
  before update on public.visit_prescriptions
  for each row
  execute function public.set_updated_at();

create table public.prescription_items (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  prescription_id uuid not null,
  sort_order integer not null check (sort_order between 1 and 50),
  medicine_name text not null check (
    medicine_name = pg_catalog.btrim(medicine_name)
    and pg_catalog.char_length(medicine_name) between 1 and 200
    and medicine_name !~ E'[\\x01-\\x1F\\x7F]'
  ),
  strength text check (
    strength is null
    or (
      strength = pg_catalog.btrim(strength)
      and pg_catalog.char_length(strength) between 1 and 80
      and strength !~ E'[\\x01-\\x1F\\x7F]'
    )
  ),
  dosage text not null check (
    dosage = pg_catalog.btrim(dosage)
    and pg_catalog.char_length(dosage) between 1 and 120
    and dosage !~ E'[\\x01-\\x1F\\x7F]'
  ),
  route text not null check (
    route in ('oral', 'topical', 'inhalation', 'ophthalmic', 'otic', 'nasal', 'injectable', 'sublingual', 'rectal', 'other')
  ),
  frequency text not null check (
    frequency = pg_catalog.btrim(frequency)
    and pg_catalog.char_length(frequency) between 1 and 120
    and frequency !~ E'[\\x01-\\x1F\\x7F]'
  ),
  duration_text text not null check (
    duration_text = pg_catalog.btrim(duration_text)
    and pg_catalog.char_length(duration_text) between 1 and 80
    and duration_text !~ E'[\\x01-\\x1F\\x7F]'
  ),
  duration_days integer check (duration_days is null or duration_days between 1 and 365),
  quantity_text text check (
    quantity_text is null
    or (
      quantity_text = pg_catalog.btrim(quantity_text)
      and pg_catalog.char_length(quantity_text) between 1 and 80
      and quantity_text !~ E'[\\x01-\\x1F\\x7F]'
    )
  ),
  special_instructions text check (
    special_instructions is null
    or (
      special_instructions = pg_catalog.btrim(special_instructions)
      and pg_catalog.char_length(special_instructions) between 1 and 300
      and special_instructions !~ E'[\\x01-\\x1F\\x7F]'
    )
  ),
  created_at timestamptz not null default now(),

  constraint prescription_items_rx_fkey foreign key (clinic_id, prescription_id)
    references public.visit_prescriptions(clinic_id, id) on delete restrict,
  constraint prescription_items_sort_key unique (prescription_id, sort_order)
);

create table public.visit_investigations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  visit_id uuid not null,
  sort_order integer not null check (sort_order between 1 and 50),
  category public.investigation_category not null,
  test_name text not null check (
    test_name = pg_catalog.btrim(test_name)
    and pg_catalog.char_length(test_name) between 2 and 200
    and test_name !~ E'[\\x01-\\x1F\\x7F]'
  ),
  clinical_indication text check (
    clinical_indication is null
    or (
      clinical_indication = pg_catalog.btrim(clinical_indication)
      and pg_catalog.char_length(clinical_indication) between 1 and 500
      and clinical_indication !~ E'[\\x01-\\x1F\\x7F]'
    )
  ),
  urgency public.investigation_urgency not null default 'routine',
  special_instructions text check (
    special_instructions is null
    or (
      special_instructions = pg_catalog.btrim(special_instructions)
      and pg_catalog.char_length(special_instructions) between 1 and 300
      and special_instructions !~ E'[\\x01-\\x1F\\x7F]'
    )
  ),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),

  constraint visit_investigations_visit_fkey foreign key (clinic_id, visit_id)
    references public.patient_visits(clinic_id, id) on delete restrict,
  constraint visit_investigations_sort_key unique (visit_id, sort_order)
);

create table public.visit_amendments (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  visit_id uuid not null,
  amendment_number integer not null check (amendment_number >= 1),
  target_section text not null check (
    target_section in (
      'vitals',
      'chief_complaints',
      'examination',
      'diagnosis',
      'prescription',
      'investigations',
      'follow_up',
      'general_note'
    )
  ),
  correction_type text not null check (
    correction_type in (
      'clarification',
      'omission_addition',
      'error_correction',
      'prescription_revision'
    )
  ),
  reason_text text not null check (
    reason_text = pg_catalog.btrim(reason_text)
    and pg_catalog.char_length(reason_text) between 3 and 500
    and reason_text !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
  ),
  amendment_text text not null check (
    amendment_text = pg_catalog.btrim(amendment_text)
    and pg_catalog.char_length(amendment_text) between 2 and 3000
    and amendment_text !~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]'
  ),
  new_prescription_id uuid,
  amended_by uuid references public.profiles(id) on delete set null,
  amended_by_clinic_doctor_id uuid not null,
  amended_by_doctor_profile_id uuid not null,
  amended_by_doctor_user_id uuid not null,
  amended_by_name_snapshot text not null,
  amended_at timestamptz not null default pg_catalog.clock_timestamp(),
  created_at timestamptz not null default now(),

  constraint visit_amendments_number_key unique (clinic_id, visit_id, amendment_number),
  constraint visit_amendments_visit_fkey foreign key (clinic_id, visit_id)
    references public.patient_visits(clinic_id, id) on delete restrict,
  constraint visit_amendments_clinic_doctor_fkey foreign key (
    clinic_id,
    amended_by_clinic_doctor_id,
    amended_by_doctor_profile_id,
    amended_by_doctor_user_id
  ) references public.clinic_doctors(clinic_id, id, doctor_profile_id, user_id) on delete restrict,
  constraint visit_amendments_original_treating_doctor_fkey foreign key (
    clinic_id,
    visit_id,
    amended_by_clinic_doctor_id,
    amended_by_doctor_profile_id,
    amended_by_doctor_user_id
  ) references public.patient_visits(clinic_id, id, clinic_doctor_id, doctor_profile_id, doctor_user_id) on delete restrict,
  constraint visit_amendments_new_rx_fkey foreign key (clinic_id, visit_id, new_prescription_id)
    references public.visit_prescriptions(clinic_id, visit_id, id) on delete restrict,
  constraint visit_amendments_rx_section_check check (
    new_prescription_id is null
    or (target_section = 'prescription' and correction_type = 'prescription_revision')
  )
);

create table private.visit_mutation_idempotency (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  visit_id uuid not null,
  idempotency_key uuid not null,
  operation_type text not null check (
    operation_type in ('start', 'draft_save', 'vitals_save', 'finalize', 'amend')
  ),
  actor_user_id uuid not null references public.profiles(id) on delete cascade,
  expected_version integer not null check (expected_version >= 0),
  resulting_version integer not null check (resulting_version >= 1),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  response_snapshot jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),

  constraint visit_mut_idem_clinic_key unique (clinic_id, idempotency_key),
  constraint visit_mut_idem_visit_fkey foreign key (clinic_id, visit_id)
    references public.patient_visits(clinic_id, id) on delete restrict
);

-- 4. Covering Indexes on All Foreign Keys & Common Clinical Query Paths
create index patient_visits_patient_history_idx
  on public.patient_visits (clinic_id, patient_id, started_at desc, id desc);
create index patient_visits_doctor_queue_idx
  on public.patient_visits (clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id, started_at desc);
create index patient_visits_appt_composite_idx
  on public.patient_visits (clinic_id, appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id);
create index patient_visits_draft_owner_idx
  on public.patient_visits (clinic_id, doctor_user_id)
  where status = 'draft'::public.visit_status;
create index patient_visits_created_by_idx on public.patient_visits (created_by);
create index patient_visits_updated_by_idx on public.patient_visits (updated_by) where updated_by is not null;
create index patient_visits_finalized_by_idx on public.patient_visits (finalized_by) where finalized_by is not null;
create index patient_visits_last_amended_by_idx on public.patient_visits (last_amended_by) where last_amended_by is not null;

create index visit_vitals_visit_idx on public.visit_vitals (clinic_id, visit_id, recorded_at asc);
create index visit_vitals_recorded_by_idx on public.visit_vitals (recorded_by) where recorded_by is not null;
create index visit_vitals_voided_by_idx on public.visit_vitals (voided_by) where voided_by is not null;

create index visit_diagnoses_visit_idx on public.visit_diagnoses (clinic_id, visit_id, sort_order asc);
create index visit_diagnoses_created_by_idx on public.visit_diagnoses (created_by) where created_by is not null;

create index visit_prescriptions_visit_idx on public.visit_prescriptions (clinic_id, visit_id, created_at desc);
create index visit_prescriptions_patient_idx on public.visit_prescriptions (clinic_id, patient_id);
create index visit_prescriptions_clinic_doctor_idx
  on public.visit_prescriptions (clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id);
create index visit_prescriptions_supersedes_idx
  on public.visit_prescriptions (clinic_id, visit_id, patient_id, supersedes_prescription_id)
  where supersedes_prescription_id is not null;
create index visit_prescriptions_issued_by_idx on public.visit_prescriptions (issued_by) where issued_by is not null;
create index visit_prescriptions_superseded_by_idx on public.visit_prescriptions (superseded_by) where superseded_by is not null;
create index visit_prescriptions_created_by_idx on public.visit_prescriptions (created_by) where created_by is not null;

create index prescription_items_rx_idx on public.prescription_items (clinic_id, prescription_id, sort_order asc);

create index visit_investigations_visit_idx on public.visit_investigations (clinic_id, visit_id, sort_order asc);
create index visit_investigations_created_by_idx on public.visit_investigations (created_by) where created_by is not null;

create index visit_amendments_visit_idx on public.visit_amendments (clinic_id, visit_id, amendment_number asc);
create index visit_amendments_doctor_idx
  on public.visit_amendments (clinic_id, amended_by_clinic_doctor_id, amended_by_doctor_profile_id, amended_by_doctor_user_id);
create index visit_amendments_new_rx_idx
  on public.visit_amendments (clinic_id, visit_id, new_prescription_id)
  where new_prescription_id is not null;
create index visit_amendments_amended_by_idx on public.visit_amendments (amended_by) where amended_by is not null;

create index visit_mut_idem_visit_idx on private.visit_mutation_idempotency (clinic_id, visit_id);
create index visit_mut_idem_actor_idx on private.visit_mutation_idempotency (actor_user_id);

-- 5. Enable RLS & Enforce Strict RPC-Only Access (Deny-All Direct Table Access)
alter table private.clinic_visit_counters enable row level security;
alter table private.clinic_prescription_counters enable row level security;
alter table private.visit_mutation_idempotency enable row level security;

alter table public.patient_visits enable row level security;
alter table public.visit_vitals enable row level security;
alter table public.visit_diagnoses enable row level security;
alter table public.visit_prescriptions enable row level security;
alter table public.prescription_items enable row level security;
alter table public.visit_investigations enable row level security;
alter table public.visit_amendments enable row level security;

revoke all on table
  private.clinic_visit_counters,
  private.clinic_prescription_counters,
  private.visit_mutation_idempotency,
  public.patient_visits,
  public.visit_vitals,
  public.visit_diagnoses,
  public.visit_prescriptions,
  public.prescription_items,
  public.visit_investigations,
  public.visit_amendments
from public, anon, authenticated;

grant all on table
  private.clinic_visit_counters,
  private.clinic_prescription_counters,
  private.visit_mutation_idempotency,
  public.patient_visits,
  public.visit_vitals,
  public.visit_diagnoses,
  public.visit_prescriptions,
  public.prescription_items,
  public.visit_investigations,
  public.visit_amendments
to service_role;

create policy clinic_visit_counters_deny_all on private.clinic_visit_counters for all to anon, authenticated using (false) with check (false);
create policy clinic_rx_counters_deny_all on private.clinic_prescription_counters for all to anon, authenticated using (false) with check (false);
create policy visit_mut_idem_deny_all on private.visit_mutation_idempotency for all to anon, authenticated using (false) with check (false);

create policy patient_visits_rpc_only on public.patient_visits for all to anon, authenticated using (false) with check (false);
create policy visit_vitals_rpc_only on public.visit_vitals for all to anon, authenticated using (false) with check (false);
create policy visit_diagnoses_rpc_only on public.visit_diagnoses for all to anon, authenticated using (false) with check (false);
create policy visit_prescriptions_rpc_only on public.visit_prescriptions for all to anon, authenticated using (false) with check (false);
create policy prescription_items_rpc_only on public.prescription_items for all to anon, authenticated using (false) with check (false);
create policy visit_investigations_rpc_only on public.visit_investigations for all to anon, authenticated using (false) with check (false);
create policy visit_amendments_rpc_only on public.visit_amendments for all to anon, authenticated using (false) with check (false);
