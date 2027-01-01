-- Phase 4.1 Part 1b — Queue Tables, Counters, Idempotency Registry, Gate Table, Constraints, Indexes, and RLS

insert into private.platform_feature_flags (flag_key, enabled, description)
values (
  'queue_operations_launch_enabled',
  false,
  'Global MVP safety switch for Phase 4.1 patient check-in, token generation, token printing, and live queue operations.'
)
on conflict (flag_key) do nothing;

create table if not exists private.queue_qa_clinics (
  clinic_id uuid primary key references public.clinics(id) on delete cascade,
  note text not null default 'Isolated QA fixture clinic for Phase 4.1 verification',
  created_at timestamptz not null default now()
);

alter table private.queue_qa_clinics enable row level security;
revoke all on table private.queue_qa_clinics from public, anon, authenticated;

drop policy if exists queue_qa_clinics_deny_all on private.queue_qa_clinics;
create policy queue_qa_clinics_deny_all
  on private.queue_qa_clinics
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);

-- 1. Extend existing Phase 3 tables safely for 7-column visit FK and checked_in/no_show lifecycle states
alter table public.patient_visits
  drop constraint if exists patient_visits_clinic_visit_appt_patient_doctor_key;
alter table public.patient_visits
  add constraint patient_visits_clinic_visit_appt_patient_doctor_key
  unique (clinic_id, id, appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id);

alter table public.appointments
  drop constraint if exists appointments_phase37_status_check;
alter table public.appointments
  drop constraint if exists appointments_phase41_status_check;
alter table public.appointments
  add constraint appointments_phase41_status_check
  check (
    status = any (
      array[
        'scheduled'::public.appointment_status,
        'checked_in'::public.appointment_status,
        'in_progress'::public.appointment_status,
        'completed'::public.appointment_status,
        'cancelled'::public.appointment_status,
        'no_show'::public.appointment_status
      ]
    )
  );

alter table public.appointment_events
  drop constraint if exists appointment_events_shape_check;
alter table public.appointment_events
  add constraint appointment_events_shape_check
  check (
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
    or (
      event_type = 'rescheduled'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status = 'scheduled'::public.appointment_status
      and new_status = 'scheduled'::public.appointment_status
      and new_start_at is distinct from previous_start_at
      and new_reschedule_count = (previous_reschedule_count + 1)
      and (
        (actor_type = 'clinic_staff'::text and new_patient_reschedule_count = previous_patient_reschedule_count)
        or (actor_type = 'patient_account'::text and new_patient_reschedule_count = (previous_patient_reschedule_count + 1))
      )
      and reason_code is not null
      and mutation_idempotency_key is not null
    )
    or (
      event_type = 'cancelled'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status)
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
    or (
      event_type = 'checked_in'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status = 'scheduled'::public.appointment_status
      and new_status = 'checked_in'::public.appointment_status
      and actor_type = 'clinic_staff'::text
      and actor_role = any (array['owner'::text, 'manager'::text, 'receptionist'::text])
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
    or (
      event_type = 'check_in_cancelled'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status = 'checked_in'::public.appointment_status
      and new_status = 'scheduled'::public.appointment_status
      and actor_type = 'clinic_staff'::text
      and actor_role = any (array['owner'::text, 'manager'::text, 'receptionist'::text])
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
    or (
      event_type = 'marked_no_show'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status)
      and new_status = 'no_show'::public.appointment_status
      and actor_type = 'clinic_staff'::text
      and actor_role = any (array['owner'::text, 'manager'::text, 'receptionist'::text, 'doctor'::text])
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
    or (
      event_type = 'consultation_started'::public.appointment_event_type
      and appointment_version >= 2
      and previous_status in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status)
      and new_status = 'in_progress'::public.appointment_status
      and actor_type = 'clinic_staff'::text
      and actor_role = any (array['owner'::text, 'doctor'::text])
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
    or (
      event_type = 'consultation_completed'::public.appointment_event_type
      and appointment_version >= 3
      and previous_status = 'in_progress'::public.appointment_status
      and new_status = 'completed'::public.appointment_status
      and actor_type = 'clinic_staff'::text
      and actor_role = any (array['owner'::text, 'doctor'::text])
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

-- 2. public.clinic_queues
create table if not exists public.clinic_queues (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  clinic_doctor_id uuid not null,
  doctor_profile_id uuid not null,
  doctor_user_id uuid not null,
  queue_code text not null,
  display_name text not null,
  room_label text null,
  is_accepting_checkins boolean not null default true,
  is_active boolean not null default true,
  ordering_policy text not null default 'check_in_order',
  config_version integer not null default 1,
  token_event_seq bigint not null default 0,
  snapshot_version bigint not null default 0,
  created_by uuid null references public.profiles(id) on delete set null,
  updated_by uuid null references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint clinic_queues_clinic_doctor_fkey
    foreign key (clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    references public.clinic_doctors(clinic_id, id, doctor_profile_id, user_id)
    on delete restrict,
  constraint clinic_queues_clinic_id_id_key unique (clinic_id, id),
  constraint clinic_queues_clinic_doctor_key unique (clinic_id, clinic_doctor_id),
  constraint clinic_queues_clinic_code_key unique (clinic_id, queue_code),
  constraint clinic_queues_composite_key
    unique (clinic_id, id, clinic_doctor_id, doctor_profile_id, doctor_user_id),
  constraint clinic_queues_code_check check (queue_code ~ '^[A-Z0-9_-]{2,36}$'),
  constraint clinic_queues_display_name_check
    check (
      display_name = pg_catalog.btrim(display_name)
      and pg_catalog.char_length(display_name) between 2 and 120
      and display_name !~ '[\x01-\x1F\x7F]'
    ),
  constraint clinic_queues_room_label_check
    check (
      room_label is null
      or (
        room_label = pg_catalog.btrim(room_label)
        and pg_catalog.char_length(room_label) between 1 and 40
        and room_label !~ '[\x01-\x1F\x7F]'
      )
    ),
  constraint clinic_queues_mvp_ordering_check check (ordering_policy = 'check_in_order'),
  constraint clinic_queues_config_version_check check (config_version >= 1),
  constraint clinic_queues_token_event_seq_check check (token_event_seq >= 0),
  constraint clinic_queues_snapshot_version_check
    check (snapshot_version >= 0 and snapshot_version >= token_event_seq)
);

create index if not exists idx_clinic_queues_clinic_active
  on public.clinic_queues (clinic_id, is_active, created_at);
create index if not exists idx_clinic_queues_clinic_doctor_fk
  on public.clinic_queues (clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id);
create index if not exists idx_clinic_queues_created_by
  on public.clinic_queues (created_by) where created_by is not null;
create index if not exists idx_clinic_queues_updated_by
  on public.clinic_queues (updated_by) where updated_by is not null;

alter table public.clinic_queues enable row level security;
revoke all on table public.clinic_queues from public, anon, authenticated;

drop policy if exists clinic_queues_rpc_only on public.clinic_queues;
create policy clinic_queues_rpc_only
  on public.clinic_queues
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);

create trigger set_clinic_queues_updated_at
  before update on public.clinic_queues
  for each row execute function public.set_updated_at();

-- 3. public.queue_tokens
create table if not exists public.queue_tokens (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  queue_id uuid not null,
  queue_date date not null,
  timezone text not null default 'Asia/Kolkata',
  token_scope_key text not null default 'clinic',
  token_namespace text not null default 'primary',
  token_number integer not null,
  token_display text not null,
  appointment_id uuid not null,
  patient_id uuid not null,
  clinic_doctor_id uuid not null,
  doctor_profile_id uuid not null,
  doctor_user_id uuid not null,
  visit_id uuid null,
  status public.queue_token_status not null default 'waiting',
  priority_tier smallint not null default 0,
  priority_reason public.queue_priority_reason null,
  priority_adjusted_at timestamptz null,
  priority_adjusted_by uuid null references public.profiles(id) on delete set null,
  effective_waiting_at timestamptz not null default pg_catalog.clock_timestamp(),
  authority_epoch bigint not null default 1,
  origin_device_id uuid null,
  client_reference_id uuid null,
  version integer not null default 1,
  checked_in_at timestamptz not null default pg_catalog.clock_timestamp(),
  checked_in_by uuid not null references public.profiles(id) on delete restrict,
  called_at timestamptz null,
  called_by uuid null references public.profiles(id) on delete set null,
  skipped_at timestamptz null,
  skipped_by uuid null references public.profiles(id) on delete set null,
  requeued_at timestamptz null,
  requeued_by uuid null references public.profiles(id) on delete set null,
  consultation_started_at timestamptz null,
  completed_at timestamptz null,
  cancelled_at timestamptz null,
  cancelled_by uuid null references public.profiles(id) on delete set null,
  no_show_at timestamptz null,
  no_show_by uuid null references public.profiles(id) on delete set null,
  updated_by uuid null references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint queue_tokens_queue_fkey
    foreign key (clinic_id, queue_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    references public.clinic_queues(clinic_id, id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    on delete restrict,
  constraint queue_tokens_appointment_fkey
    foreign key (clinic_id, appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    references public.appointments(clinic_id, id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    on delete restrict,
  constraint queue_tokens_visit_composite_fkey
    foreign key (clinic_id, visit_id, appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    references public.patient_visits(clinic_id, id, appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
    on delete restrict,
  constraint queue_tokens_clinic_id_id_key unique (clinic_id, id),
  constraint queue_tokens_clinic_queue_id_id_key unique (clinic_id, queue_id, id),
  constraint queue_tokens_daily_number_key unique (clinic_id, token_scope_key, token_namespace, queue_date, token_number),
  constraint queue_tokens_daily_display_key unique (clinic_id, token_scope_key, token_namespace, queue_date, token_display),
  constraint queue_tokens_timezone_check check (timezone = 'Asia/Kolkata'),
  constraint queue_tokens_mvp_scope_check check (token_scope_key = 'clinic'),
  constraint queue_tokens_mvp_namespace_check check (token_namespace = 'primary'),
  constraint queue_tokens_number_bounds_check check (token_number between 1 and 999999),
  constraint queue_tokens_canonical_display_check
    check (
      token_display ~ '^[0-9]{3,6}$'
      and token_display = pg_catalog.lpad(
        token_number::text,
        GREATEST(3, pg_catalog.length(token_number::text)),
        '0'
      )
    ),
  constraint queue_tokens_priority_check
    check (
      priority_tier in (0, 1, 2)
      and (
        priority_tier = 0
        or (priority_reason is not null and priority_adjusted_at is not null)
      )
    ),
  constraint queue_tokens_authority_epoch_check check (authority_epoch >= 1),
  constraint queue_tokens_version_check check (version >= 1),
  constraint queue_tokens_visit_coupling_check
    check (
      (
        status in ('in_consultation'::public.queue_token_status, 'completed'::public.queue_token_status)
        and visit_id is not null
        and consultation_started_at is not null
      )
      or (
        status not in ('in_consultation'::public.queue_token_status, 'completed'::public.queue_token_status)
        and visit_id is null
      )
    ),
  constraint queue_tokens_completed_at_check
    check (status <> 'completed'::public.queue_token_status or completed_at is not null),
  constraint queue_tokens_cancelled_at_check
    check (status <> 'cancelled'::public.queue_token_status or cancelled_at is not null),
  constraint queue_tokens_no_show_at_check
    check (status <> 'no_show'::public.queue_token_status or no_show_at is not null)
);

create unique index if not exists queue_tokens_one_non_cancelled_per_appt_idx
  on public.queue_tokens (clinic_id, appointment_id)
  where status <> 'cancelled'::public.queue_token_status;

create unique index if not exists queue_tokens_client_ref_idx
  on public.queue_tokens (clinic_id, client_reference_id)
  where client_reference_id is not null;

create index if not exists idx_queue_tokens_board_order
  on public.queue_tokens (clinic_id, queue_id, queue_date, priority_tier desc, effective_waiting_at asc, token_number asc);

create index if not exists idx_queue_tokens_clinic_date_status
  on public.queue_tokens (clinic_id, queue_date, status, token_number asc);

create index if not exists idx_queue_tokens_queue_fk
  on public.queue_tokens (clinic_id, queue_id, clinic_doctor_id, doctor_profile_id, doctor_user_id);

create index if not exists idx_queue_tokens_appt_fk
  on public.queue_tokens (clinic_id, appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id);

create index if not exists idx_queue_tokens_visit_fk
  on public.queue_tokens (clinic_id, visit_id, appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)
  where visit_id is not null;

create index if not exists idx_queue_tokens_checked_in_by on public.queue_tokens (checked_in_by);
create index if not exists idx_queue_tokens_priority_adjusted_by on public.queue_tokens (priority_adjusted_by) where priority_adjusted_by is not null;
create index if not exists idx_queue_tokens_called_by on public.queue_tokens (called_by) where called_by is not null;
create index if not exists idx_queue_tokens_skipped_by on public.queue_tokens (skipped_by) where skipped_by is not null;
create index if not exists idx_queue_tokens_requeued_by on public.queue_tokens (requeued_by) where requeued_by is not null;
create index if not exists idx_queue_tokens_cancelled_by on public.queue_tokens (cancelled_by) where cancelled_by is not null;
create index if not exists idx_queue_tokens_no_show_by on public.queue_tokens (no_show_by) where no_show_by is not null;
create index if not exists idx_queue_tokens_updated_by on public.queue_tokens (updated_by) where updated_by is not null;

alter table public.queue_tokens enable row level security;
revoke all on table public.queue_tokens from public, anon, authenticated;

drop policy if exists queue_tokens_rpc_only on public.queue_tokens;
create policy queue_tokens_rpc_only
  on public.queue_tokens
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);

create trigger set_queue_tokens_updated_at
  before update on public.queue_tokens
  for each row execute function public.set_updated_at();

-- 4. public.queue_events (immutable operational ledger)
create table if not exists public.queue_events (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  queue_id uuid not null,
  queue_token_id uuid not null,
  queue_date date not null,
  queue_seq bigint not null,
  queue_snapshot_version bigint not null,
  token_number integer not null,
  token_display text not null,
  event_type public.queue_event_type not null,
  token_version integer not null,
  previous_status public.queue_token_status null,
  new_status public.queue_token_status not null,
  previous_priority_tier smallint null,
  new_priority_tier smallint not null,
  previous_effective_waiting_at timestamptz null,
  new_effective_waiting_at timestamptz not null,
  priority_reason public.queue_priority_reason null,
  actor_id uuid null references public.profiles(id) on delete set null,
  actor_role text null,
  mutation_idempotency_key uuid not null,
  authority_epoch bigint not null default 1,
  origin_device_id uuid null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint queue_events_queue_fkey
    foreign key (clinic_id, queue_id)
    references public.clinic_queues(clinic_id, id)
    on delete restrict,
  constraint queue_events_token_fkey
    foreign key (clinic_id, queue_id, queue_token_id)
    references public.queue_tokens(clinic_id, queue_id, id)
    on delete restrict,
  constraint queue_events_clinic_queue_seq_key unique (clinic_id, queue_id, queue_seq),
  constraint queue_events_clinic_token_ver_key unique (clinic_id, queue_token_id, token_version),
  constraint queue_events_clinic_token_ver_id_key unique (clinic_id, queue_token_id, token_version, id),
  constraint queue_events_seq_bounds_check check (queue_seq >= 1 and queue_snapshot_version >= queue_seq),
  constraint queue_events_token_num_check
    check (
      token_number between 1 and 999999
      and token_display = pg_catalog.lpad(
        token_number::text,
        GREATEST(3, pg_catalog.length(token_number::text)),
        '0'
      )
    ),
  constraint queue_events_version_check check (token_version >= 1),
  constraint queue_events_priority_bounds_check
    check (
      (previous_priority_tier is null or previous_priority_tier in (0, 1, 2))
      and new_priority_tier in (0, 1, 2)
    ),
  constraint queue_events_actor_role_check
    check (
      actor_role is null
      or actor_role = any (array['owner'::text, 'manager'::text, 'doctor'::text, 'receptionist'::text])
    ),
  constraint queue_events_authority_epoch_check check (authority_epoch >= 1),
  constraint queue_events_shape_check
    check (
      (
        event_type = 'checked_in'::public.queue_event_type
        and token_version = 1
        and previous_status is null
        and new_status = 'waiting'::public.queue_token_status
        and previous_priority_tier is null
        and new_priority_tier = 0
        and priority_reason is null
        and previous_effective_waiting_at is null
        and actor_role = any (array['owner'::text, 'manager'::text, 'receptionist'::text])
      )
      or (
        event_type = 'cancelled'::public.queue_event_type
        and token_version >= 2
        and previous_status in ('waiting'::public.queue_token_status, 'called'::public.queue_token_status, 'skipped'::public.queue_token_status)
        and new_status = 'cancelled'::public.queue_token_status
        and previous_priority_tier is not null
        and new_priority_tier = previous_priority_tier
        and previous_effective_waiting_at is not null
        and new_effective_waiting_at = previous_effective_waiting_at
        and actor_role = any (array['owner'::text, 'manager'::text, 'receptionist'::text])
      )
      or (
        event_type = 'marked_no_show'::public.queue_event_type
        and token_version >= 2
        and previous_status in ('waiting'::public.queue_token_status, 'called'::public.queue_token_status, 'skipped'::public.queue_token_status)
        and new_status = 'no_show'::public.queue_token_status
        and previous_priority_tier is not null
        and new_priority_tier = previous_priority_tier
        and previous_effective_waiting_at is not null
        and new_effective_waiting_at = previous_effective_waiting_at
        and actor_role = any (array['owner'::text, 'manager'::text, 'receptionist'::text, 'doctor'::text])
      )
      or (
        event_type = 'consultation_started'::public.queue_event_type
        and token_version >= 2
        and previous_status in ('waiting'::public.queue_token_status, 'called'::public.queue_token_status, 'skipped'::public.queue_token_status)
        and new_status = 'in_consultation'::public.queue_token_status
        and previous_priority_tier is not null
        and new_priority_tier = previous_priority_tier
        and previous_effective_waiting_at is not null
        and new_effective_waiting_at = previous_effective_waiting_at
        and actor_role = any (array['owner'::text, 'doctor'::text])
      )
      or (
        event_type = 'completed'::public.queue_event_type
        and token_version >= 3
        and previous_status = 'in_consultation'::public.queue_token_status
        and new_status = 'completed'::public.queue_token_status
        and previous_priority_tier is not null
        and new_priority_tier = previous_priority_tier
        and previous_effective_waiting_at is not null
        and new_effective_waiting_at = previous_effective_waiting_at
        and actor_role = any (array['owner'::text, 'doctor'::text])
      )
      or (
        event_type = 'called'::public.queue_event_type
        and token_version >= 2
        and previous_status in ('waiting'::public.queue_token_status, 'skipped'::public.queue_token_status)
        and new_status = 'called'::public.queue_token_status
        and previous_priority_tier is not null
        and new_priority_tier = previous_priority_tier
        and previous_effective_waiting_at is not null
        and new_effective_waiting_at = previous_effective_waiting_at
        and actor_role = any (array['owner'::text, 'manager'::text, 'receptionist'::text, 'doctor'::text])
      )
      or (
        event_type = 'skipped'::public.queue_event_type
        and token_version >= 2
        and previous_status in ('waiting'::public.queue_token_status, 'called'::public.queue_token_status)
        and new_status = 'skipped'::public.queue_token_status
        and previous_priority_tier is not null
        and new_priority_tier = previous_priority_tier
        and previous_effective_waiting_at is not null
        and new_effective_waiting_at = previous_effective_waiting_at
        and actor_role = any (array['owner'::text, 'manager'::text, 'receptionist'::text, 'doctor'::text])
      )
      or (
        event_type = 'requeued'::public.queue_event_type
        and token_version >= 2
        and previous_status in ('skipped'::public.queue_token_status, 'called'::public.queue_token_status)
        and new_status = 'waiting'::public.queue_token_status
        and previous_priority_tier is not null
        and (new_priority_tier = 0 or priority_reason is not null)
        and previous_effective_waiting_at is not null
        and actor_role = any (array['owner'::text, 'manager'::text, 'receptionist'::text, 'doctor'::text])
      )
      or (
        event_type = 'priority_adjusted'::public.queue_event_type
        and token_version >= 2
        and previous_status in ('waiting'::public.queue_token_status, 'skipped'::public.queue_token_status)
        and new_status = previous_status
        and previous_priority_tier is not null
        and new_priority_tier is distinct from previous_priority_tier
        and (new_priority_tier = 0 or priority_reason is not null)
        and previous_effective_waiting_at is not null
        and new_effective_waiting_at = previous_effective_waiting_at
        and (
          (priority_reason = 'urgent_clinical'::public.queue_priority_reason and actor_role = any (array['owner'::text, 'doctor'::text]))
          or (priority_reason is distinct from 'urgent_clinical'::public.queue_priority_reason and actor_role = any (array['owner'::text, 'manager'::text, 'receptionist'::text, 'doctor'::text]))
        )
      )
    )
);

create index if not exists idx_queue_events_token_ver on public.queue_events (clinic_id, queue_token_id, token_version);
create index if not exists idx_queue_events_actor_id on public.queue_events (actor_id) where actor_id is not null;

alter table public.queue_events enable row level security;
revoke all on table public.queue_events from public, anon, authenticated;

drop policy if exists queue_events_deny_all on public.queue_events;
create policy queue_events_deny_all
  on public.queue_events
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);

-- 5. private.clinic_queue_counters
create table if not exists private.clinic_queue_counters (
  clinic_id uuid not null references public.clinics(id) on delete restrict,
  scope_key text not null default 'clinic',
  counter_date date not null,
  last_number integer not null default 0,
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint clinic_queue_counters_pkey primary key (clinic_id, scope_key, counter_date),
  constraint clinic_queue_counters_mvp_scope_check check (scope_key = 'clinic'),
  constraint clinic_queue_counters_last_number_check check (last_number between 0 and 999999)
);

alter table private.clinic_queue_counters enable row level security;
revoke all on table private.clinic_queue_counters from public, anon, authenticated;

drop policy if exists clinic_queue_counters_deny_all on private.clinic_queue_counters;
create policy clinic_queue_counters_deny_all
  on private.clinic_queue_counters
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);

-- 6. private.queue_mutation_idempotency
create table if not exists private.queue_mutation_idempotency (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  queue_token_id uuid not null,
  queue_event_id uuid not null,
  actor_user_id uuid not null references public.profiles(id) on delete cascade,
  operation_type text not null,
  idempotency_key uuid not null,
  request_hash text not null,
  expected_version integer not null,
  resulting_version integer not null,
  authority_epoch bigint not null default 1,
  origin_device_id uuid null,
  response_snapshot jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint queue_mut_idem_clinic_key unique (clinic_id, idempotency_key),
  constraint queue_mut_idem_token_fkey
    foreign key (clinic_id, queue_token_id)
    references public.queue_tokens(clinic_id, id)
    on delete restrict,
  constraint queue_mut_idem_event_fkey
    foreign key (clinic_id, queue_token_id, resulting_version, queue_event_id)
    references public.queue_events(clinic_id, queue_token_id, token_version, id)
    on delete restrict,
  constraint queue_mut_idem_operation_check
    check (
      operation_type = any (
        array[
          'check_in'::text,
          'undo_check_in'::text,
          'no_show'::text,
          'start_consultation'::text,
          'complete_consultation'::text,
          'cancel_from_appointment'::text,
          'call'::text,
          'skip'::text,
          'requeue'::text,
          'priority_adjust'::text
        ]
      )
    ),
  constraint queue_mut_idem_hash_check check (request_hash ~ '^[0-9a-f]{64}$'),
  constraint queue_mut_idem_expected_ver_check check (expected_version >= 0),
  constraint queue_mut_idem_resulting_ver_check check (resulting_version >= 1),
  constraint queue_mut_idem_epoch_check check (authority_epoch >= 1),
  constraint queue_mut_idem_snapshot_size_check
    check (
      pg_catalog.jsonb_typeof(response_snapshot) = 'object'
      and pg_catalog.octet_length(response_snapshot::text) <= 4096
    )
);

create index if not exists idx_queue_mut_idem_actor_user_id
  on private.queue_mutation_idempotency (actor_user_id);
create index if not exists idx_queue_mut_idem_event_fk
  on private.queue_mutation_idempotency (clinic_id, queue_token_id, resulting_version, queue_event_id);

alter table private.queue_mutation_idempotency enable row level security;
revoke all on table private.queue_mutation_idempotency from public, anon, authenticated;

drop policy if exists queue_mut_idem_deny_all on private.queue_mutation_idempotency;
create policy queue_mut_idem_deny_all
  on private.queue_mutation_idempotency
  as restrictive
  for all
  to anon, authenticated
  using (false)
  with check (false);

-- 7. Provision persistent clinic_queues for existing clinic_doctors without modifying legitimate clinic records
insert into public.clinic_queues (
  clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id,
  queue_code, display_name, room_label,
  is_accepting_checkins, is_active, created_by
)
select
  cd.clinic_id,
  cd.id,
  cd.doctor_profile_id,
  cd.user_id,
  'Q-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(cd.id::text, '-', ''), 1, 12)),
  pg_catalog.left(pg_catalog.btrim(dp.professional_name) || ' Queue', 120),
  null,
  true,
  true,
  c.created_by
from public.clinic_doctors cd
join public.doctor_profiles dp on dp.id = cd.doctor_profile_id
join public.clinics c on c.id = cd.clinic_id
on conflict (clinic_id, clinic_doctor_id) do nothing;
