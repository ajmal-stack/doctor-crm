-- Phase 4.1 Part 1c — Queue Invariant/Immutability Triggers, Counter Allocator,
-- Cross-Ledger Idempotency Guard, and Integrated Appointment/Clinical Lifecycle RPCs

-- 1. Cross-ledger idempotency uniqueness guard (used under shared Rank 4a clinic_mut_idem advisory lock)
create or replace function private.assert_no_cross_ledger_idempotency_conflict(
  p_clinic_id uuid,
  p_idempotency_key uuid,
  p_target_ledger text,
  p_allow_sibling_appt boolean default false
)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if p_clinic_id is null or p_idempotency_key is null then
    return false;
  end if;

  if p_target_ledger is distinct from 'booking' then
    if exists (
      select 1 from public.appointments a
      where a.clinic_id = p_clinic_id and a.idempotency_key = p_idempotency_key
    ) then
      return false;
    end if;
  end if;

  if p_target_ledger is distinct from 'appointment_mutation' and not coalesce(p_allow_sibling_appt, false) then
    if exists (
      select 1 from private.appointment_mutation_idempotency ami
      where ami.clinic_id = p_clinic_id and ami.idempotency_key = p_idempotency_key
    ) then
      return false;
    end if;
  end if;

  if p_target_ledger is distinct from 'visit_mutation' then
    if exists (
      select 1 from private.visit_mutation_idempotency vmi
      where vmi.clinic_id = p_clinic_id and vmi.idempotency_key = p_idempotency_key
    ) then
      return false;
    end if;
  end if;

  if p_target_ledger is distinct from 'queue_mutation' then
    if exists (
      select 1 from private.queue_mutation_idempotency qmi
      where qmi.clinic_id = p_clinic_id and qmi.idempotency_key = p_idempotency_key
    ) then
      return false;
    end if;
  end if;

  return true;
end;
$function$;

revoke all on function private.assert_no_cross_ledger_idempotency_conflict(uuid, uuid, text, boolean)
  from public, anon, authenticated, service_role;

-- 2. Atomic clinic-wide daily token allocator (resets on Asia/Kolkata calendar date, exhausts safely at 999999)
create or replace function private.allocate_next_queue_token(
  p_clinic_id uuid,
  p_queue_date date
)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_curr integer;
  v_next integer;
begin
  insert into private.clinic_queue_counters (clinic_id, scope_key, counter_date, last_number, updated_at)
  values (p_clinic_id, 'clinic', p_queue_date, 0, pg_catalog.clock_timestamp())
  on conflict (clinic_id, scope_key, counter_date) do nothing;

  select cqc.last_number
  into v_curr
  from private.clinic_queue_counters cqc
  where cqc.clinic_id = p_clinic_id
    and cqc.scope_key = 'clinic'
    and cqc.counter_date = p_queue_date
  for update;

  if coalesce(v_curr, 0) >= 999999 then
    raise exception 'Daily clinic queue token capacity (999999) has been exhausted; token numbers cannot wrap or reuse.'
      using errcode = '54000';
  end if;

  v_next := v_curr + 1;

  update private.clinic_queue_counters cqc
  set last_number = v_next,
      updated_at = pg_catalog.clock_timestamp()
  where cqc.clinic_id = p_clinic_id
    and cqc.scope_key = 'clinic'
    and cqc.counter_date = p_queue_date;

  return v_next;
end;
$function$;

revoke all on function private.allocate_next_queue_token(uuid, date)
  from public, anon, authenticated, service_role;

-- 3. Immutable queue_events protection (row + statement truncate triggers; role-verified, no session GUC bypass)
create or replace function private.prevent_queue_event_mutation()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if current_user in ('anon', 'authenticated', 'authenticator', 'service_role') then
    raise exception 'Queue event history is append-only and cannot be modified or deleted'
      using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' then
    if current_user in ('supabase_auth_admin', 'postgres', 'supabase_admin')
       and old.id is not distinct from new.id
       and old.clinic_id is not distinct from new.clinic_id
       and old.queue_id is not distinct from new.queue_id
       and old.queue_token_id is not distinct from new.queue_token_id
       and old.queue_date is not distinct from new.queue_date
       and old.queue_seq is not distinct from new.queue_seq
       and old.queue_snapshot_version is not distinct from new.queue_snapshot_version
       and old.token_number is not distinct from new.token_number
       and old.token_display is not distinct from new.token_display
       and old.event_type is not distinct from new.event_type
       and old.token_version is not distinct from new.token_version
       and old.previous_status is not distinct from new.previous_status
       and old.new_status is not distinct from new.new_status
       and old.previous_priority_tier is not distinct from new.previous_priority_tier
       and old.new_priority_tier is not distinct from new.new_priority_tier
       and old.previous_effective_waiting_at is not distinct from new.previous_effective_waiting_at
       and old.new_effective_waiting_at is not distinct from new.new_effective_waiting_at
       and old.priority_reason is not distinct from new.priority_reason
       and old.actor_role is not distinct from new.actor_role
       and old.mutation_idempotency_key is not distinct from new.mutation_idempotency_key
       and old.authority_epoch is not distinct from new.authority_epoch
       and old.origin_device_id is not distinct from new.origin_device_id
       and old.created_at is not distinct from new.created_at
       and old.actor_id is not null
       and new.actor_id is null then
      return new;
    end if;

    raise exception 'Queue event records are strictly immutable'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' and current_user in ('postgres', 'supabase_admin') then
    return old;
  end if;

  raise exception 'Queue event history cannot be deleted'
    using errcode = '42501';
end;
$function$;

revoke all on function private.prevent_queue_event_mutation()
  from public, anon, authenticated, service_role;

create or replace function private.prevent_queue_event_truncate()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  raise exception 'TRUNCATE on public.queue_events is strictly prohibited'
    using errcode = '42501';
end;
$function$;

revoke all on function private.prevent_queue_event_truncate()
  from public, anon, authenticated, service_role;

drop trigger if exists prevent_queue_event_mutation on public.queue_events;
create trigger prevent_queue_event_mutation
  before update or delete on public.queue_events
  for each row execute function private.prevent_queue_event_mutation();

drop trigger if exists prevent_queue_event_truncate on public.queue_events;
create trigger prevent_queue_event_truncate
  before truncate on public.queue_events
  for each statement execute function private.prevent_queue_event_truncate();

-- 4. Guard triggers on public.queue_tokens
create or replace function private.guard_queue_token_invariants()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare
  v_only_actor_nullified boolean := false;
begin
  if current_user in ('anon', 'authenticated', 'authenticator', 'service_role') then
    raise exception 'Direct queue token mutations are prohibited'
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    if current_user in ('postgres', 'supabase_admin') then
      return old;
    end if;
    raise exception 'Queue tokens cannot be deleted'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if new.status is distinct from 'waiting'::public.queue_token_status
       or new.version <> 1
       or new.visit_id is not null
       or new.priority_tier <> 0
       or new.priority_reason is not null
       or new.called_at is not null
       or new.skipped_at is not null
       or new.requeued_at is not null
       or new.consultation_started_at is not null
       or new.completed_at is not null
       or new.cancelled_at is not null
       or new.no_show_at is not null then
      raise exception 'New queue tokens must start in waiting state at version 1'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id
       or old.clinic_id is distinct from new.clinic_id
       or old.queue_id is distinct from new.queue_id
       or old.queue_date is distinct from new.queue_date
       or old.timezone is distinct from new.timezone
       or old.token_scope_key is distinct from new.token_scope_key
       or old.token_namespace is distinct from new.token_namespace
       or old.token_number is distinct from new.token_number
       or old.token_display is distinct from new.token_display
       or old.appointment_id is distinct from new.appointment_id
       or old.patient_id is distinct from new.patient_id
       or old.clinic_doctor_id is distinct from new.clinic_doctor_id
       or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.doctor_user_id is distinct from new.doctor_user_id
       or old.authority_epoch is distinct from new.authority_epoch
       or old.origin_device_id is distinct from new.origin_device_id
       or old.client_reference_id is distinct from new.client_reference_id
       or old.checked_in_at is distinct from new.checked_in_at
       or old.checked_in_by is distinct from new.checked_in_by
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable queue token identity and number fields cannot be modified'
        using errcode = '42501';
    end if;

    v_only_actor_nullified :=
      current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
      and old.status is not distinct from new.status
      and old.version is not distinct from new.version
      and old.visit_id is not distinct from new.visit_id
      and old.priority_tier is not distinct from new.priority_tier
      and old.priority_reason is not distinct from new.priority_reason
      and old.priority_adjusted_at is not distinct from new.priority_adjusted_at
      and old.effective_waiting_at is not distinct from new.effective_waiting_at
      and old.called_at is not distinct from new.called_at
      and old.skipped_at is not distinct from new.skipped_at
      and old.requeued_at is not distinct from new.requeued_at
      and old.consultation_started_at is not distinct from new.consultation_started_at
      and old.completed_at is not distinct from new.completed_at
      and old.cancelled_at is not distinct from new.cancelled_at
      and old.no_show_at is not distinct from new.no_show_at
      and (new.priority_adjusted_by is null or old.priority_adjusted_by is not distinct from new.priority_adjusted_by)
      and (new.called_by is null or old.called_by is not distinct from new.called_by)
      and (new.skipped_by is null or old.skipped_by is not distinct from new.skipped_by)
      and (new.requeued_by is null or old.requeued_by is not distinct from new.requeued_by)
      and (new.cancelled_by is null or old.cancelled_by is not distinct from new.cancelled_by)
      and (new.no_show_by is null or old.no_show_by is not distinct from new.no_show_by)
      and (new.updated_by is null or old.updated_by is not distinct from new.updated_by)
      and (
        (old.priority_adjusted_by is not null and new.priority_adjusted_by is null)
        or (old.called_by is not null and new.called_by is null)
        or (old.skipped_by is not null and new.skipped_by is null)
        or (old.requeued_by is not null and new.requeued_by is null)
        or (old.cancelled_by is not null and new.cancelled_by is null)
        or (old.no_show_by is not null and new.no_show_by is null)
        or (old.updated_by is not null and new.updated_by is null)
      );

    if v_only_actor_nullified then
      return new;
    end if;

    if old.status in ('completed'::public.queue_token_status, 'cancelled'::public.queue_token_status, 'no_show'::public.queue_token_status) then
      raise exception 'Terminal queue tokens cannot transition further'
        using errcode = '42501';
    end if;

    if new.version <> old.version + 1 then
      raise exception 'Queue token version must increment sequentially'
        using errcode = '42501';
    end if;

    if (old.status = 'waiting' and new.status in ('called', 'skipped', 'in_consultation', 'cancelled', 'no_show'))
       or (old.status = 'called' and new.status in ('skipped', 'in_consultation', 'waiting', 'cancelled', 'no_show'))
       or (old.status = 'skipped' and new.status in ('waiting', 'called', 'in_consultation', 'cancelled', 'no_show'))
       or (old.status in ('waiting', 'skipped') and new.status = old.status and new.priority_tier is distinct from old.priority_tier)
       or (old.status = 'in_consultation' and new.status = 'completed') then
      return new;
    end if;

    raise exception 'Unsupported queue token state transition'
      using errcode = '42501';
  end if;

  return new;
end;
$function$;

revoke all on function private.guard_queue_token_invariants()
  from public, anon, authenticated, service_role;

drop trigger if exists guard_queue_token_invariants on public.queue_tokens;
create trigger guard_queue_token_invariants
  before insert or update or delete on public.queue_tokens
  for each row execute function private.guard_queue_token_invariants();

-- 5. Deferred pairing verification on public.queue_tokens
create or replace function private.verify_queue_token_event_paired()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_expected_event public.queue_event_type;
  v_appt public.appointments;
  v_visit public.patient_visits;
begin
  if tg_op = 'INSERT' then
    if not exists (
      select 1
      from public.queue_events qe
      where qe.clinic_id = new.clinic_id
        and qe.queue_id = new.queue_id
        and qe.queue_token_id = new.id
        and qe.token_version = 1
        and qe.event_type = 'checked_in'::public.queue_event_type
        and qe.previous_status is null
        and qe.new_status = 'waiting'::public.queue_token_status
        and qe.token_number = new.token_number
        and qe.token_display = new.token_display
        and qe.new_priority_tier = new.priority_tier
        and qe.new_effective_waiting_at = new.effective_waiting_at
        and qe.actor_id is not distinct from new.checked_in_by
    ) then
      raise exception 'Queue token insert must pair with a matching checked_in queue event'
        using errcode = '42501';
    end if;

    select * into v_appt from public.appointments a
    where a.clinic_id = new.clinic_id and a.id = new.appointment_id;
    if not found or v_appt.status is distinct from 'checked_in'::public.appointment_status then
      raise exception 'Waiting queue token must pair with a checked_in appointment'
        using errcode = '42501';
    end if;
    return null;
  end if;

  if tg_op = 'UPDATE' then
    if old.status is not distinct from new.status
       and old.version is not distinct from new.version
       and old.visit_id is not distinct from new.visit_id
       and old.priority_tier is not distinct from new.priority_tier
       and old.effective_waiting_at is not distinct from new.effective_waiting_at
       and (
         (old.priority_adjusted_by is not null and new.priority_adjusted_by is null)
         or (old.called_by is not null and new.called_by is null)
         or (old.skipped_by is not null and new.skipped_by is null)
         or (old.requeued_by is not null and new.requeued_by is null)
         or (old.cancelled_by is not null and new.cancelled_by is null)
         or (old.no_show_by is not null and new.no_show_by is null)
         or (old.updated_by is not null and new.updated_by is null)
       ) then
      return null;
    end if;

    if new.status = 'cancelled'::public.queue_token_status then
      v_expected_event := 'cancelled'::public.queue_event_type;
    elsif new.status = 'no_show'::public.queue_token_status then
      v_expected_event := 'marked_no_show'::public.queue_event_type;
    elsif new.status = 'in_consultation'::public.queue_token_status then
      v_expected_event := 'consultation_started'::public.queue_event_type;
    elsif new.status = 'completed'::public.queue_token_status then
      v_expected_event := 'completed'::public.queue_event_type;
    elsif new.status = 'called'::public.queue_token_status then
      v_expected_event := 'called'::public.queue_event_type;
    elsif new.status = 'skipped'::public.queue_token_status and old.status <> 'skipped'::public.queue_token_status then
      v_expected_event := 'skipped'::public.queue_event_type;
    elsif new.status = 'waiting'::public.queue_token_status and old.status in ('skipped'::public.queue_token_status, 'called'::public.queue_token_status) then
      v_expected_event := 'requeued'::public.queue_event_type;
    elsif new.status = old.status and new.priority_tier is distinct from old.priority_tier then
      v_expected_event := 'priority_adjusted'::public.queue_event_type;
    else
      raise exception 'Unsupported queue token update transition'
        using errcode = '42501';
    end if;

    if not exists (
      select 1
      from public.queue_events qe
      where qe.clinic_id = new.clinic_id
        and qe.queue_id = new.queue_id
        and qe.queue_token_id = new.id
        and qe.token_version = new.version
        and qe.event_type = v_expected_event
        and qe.previous_status = old.status
        and qe.new_status = new.status
        and qe.previous_priority_tier = old.priority_tier
        and qe.new_priority_tier = new.priority_tier
        and qe.previous_effective_waiting_at = old.effective_waiting_at
        and qe.new_effective_waiting_at = new.effective_waiting_at
        and qe.priority_reason is not distinct from new.priority_reason
    ) then
      raise exception 'Queue token update must pair with a matching immutable queue event'
        using errcode = '42501';
    end if;

    select * into v_appt from public.appointments a
    where a.clinic_id = new.clinic_id and a.id = new.appointment_id;
    if not found then
      raise exception 'Paired appointment missing for queue token' using errcode = '42501';
    end if;

    if new.status in ('waiting'::public.queue_token_status, 'called'::public.queue_token_status, 'skipped'::public.queue_token_status) then
      if v_appt.status is distinct from 'checked_in'::public.appointment_status or new.visit_id is not null then
        raise exception 'Active pre-consultation queue token requires checked_in appointment without visit_id' using errcode = '42501';
      end if;
    elsif new.status = 'in_consultation'::public.queue_token_status then
      select * into v_visit from public.patient_visits pv
      where pv.clinic_id = new.clinic_id and pv.id = new.visit_id and pv.appointment_id = new.appointment_id;
      if not found or v_appt.status is distinct from 'in_progress'::public.appointment_status
         or v_visit.status is distinct from 'draft'::public.visit_status then
        raise exception 'In-consultation token must pair with in_progress appointment and draft visit' using errcode = '42501';
      end if;
    elsif new.status = 'completed'::public.queue_token_status then
      select * into v_visit from public.patient_visits pv
      where pv.clinic_id = new.clinic_id and pv.id = new.visit_id and pv.appointment_id = new.appointment_id;
      if not found or v_appt.status is distinct from 'completed'::public.appointment_status
         or v_visit.status is distinct from 'finalized'::public.visit_status then
        raise exception 'Completed token must pair with completed appointment and finalized visit' using errcode = '42501';
      end if;
    elsif new.status = 'cancelled'::public.queue_token_status then
      if v_appt.status is distinct from 'cancelled'::public.appointment_status and not (
        v_appt.status = 'scheduled'::public.appointment_status
        and exists (
          select 1 from public.appointment_events ae
          where ae.clinic_id = new.clinic_id
            and ae.appointment_id = new.appointment_id
            and ae.appointment_version = v_appt.version
            and ae.event_type = 'check_in_cancelled'::public.appointment_event_type
        )
      ) then
        raise exception 'Cancelled queue token requires cancelled appointment or check_in_cancelled appointment transition'
          using errcode = '42501';
      end if;
    elsif new.status = 'no_show'::public.queue_token_status then
      if v_appt.status is distinct from 'no_show'::public.appointment_status then
        raise exception 'No-show queue token requires no_show appointment' using errcode = '42501';
      end if;
    end if;

    return null;
  end if;

  return null;
end;
$function$;

revoke all on function private.verify_queue_token_event_paired()
  from public, anon, authenticated, service_role;

drop trigger if exists verify_queue_token_event_paired on public.queue_tokens;
create constraint trigger verify_queue_token_event_paired
  after insert or update on public.queue_tokens
  deferrable initially deferred
  for each row execute function private.verify_queue_token_event_paired();

-- 6. Update appointment triggers for checked_in, check_in_cancelled, no_show, and queue pairing
create or replace function private.guard_appointment_invariants()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare
  v_only_actor_nullified boolean := false;
begin
  if current_user in ('anon', 'authenticated', 'authenticator') then
    raise exception 'Direct appointment mutations are prohibited'
      using errcode = '42501';
  end if;

  if not pg_catalog.isfinite(new.start_at) or not pg_catalog.isfinite(new.end_at) then
    raise exception 'Appointment timestamps must be finite'
      using errcode = '22023';
  end if;

  if new.appointment_date is distinct from (new.start_at at time zone new.timezone)::date then
    raise exception 'Appointment date must match clinic-local start date'
      using errcode = '22023';
  end if;

  if tg_op = 'UPDATE' then
    if old.id is distinct from new.id
       or old.clinic_id is distinct from new.clinic_id
       or old.appointment_code is distinct from new.appointment_code
       or old.patient_id is distinct from new.patient_id
       or old.clinic_doctor_id is distinct from new.clinic_doctor_id
       or old.doctor_profile_id is distinct from new.doctor_profile_id
       or old.doctor_user_id is distinct from new.doctor_user_id
       or old.currency is distinct from new.currency
       or old.timezone is distinct from new.timezone
       or old.booking_source is distinct from new.booking_source
       or old.booking_actor_type is distinct from new.booking_actor_type
       or old.online_patient_link_id is distinct from new.online_patient_link_id
       or old.idempotency_key is distinct from new.idempotency_key
       or old.request_hash is distinct from new.request_hash
       or old.request_hash_version is distinct from new.request_hash_version
       or old.created_by is distinct from new.created_by
       or old.created_at is distinct from new.created_at then
      raise exception 'Immutable appointment identity fields cannot be modified'
        using errcode = '42501';
    end if;

    v_only_actor_nullified :=
      current_user in ('postgres', 'supabase_auth_admin', 'supabase_admin')
      and old.status is not distinct from new.status
      and old.version is not distinct from new.version
      and old.appointment_date is not distinct from new.appointment_date
      and old.start_at is not distinct from new.start_at
      and old.end_at is not distinct from new.end_at
      and old.appointment_duration_minutes is not distinct from new.appointment_duration_minutes
      and old.consultation_fee is not distinct from new.consultation_fee
      and old.schedule_version is not distinct from new.schedule_version
      and old.reschedule_count is not distinct from new.reschedule_count
      and old.patient_reschedule_count is not distinct from new.patient_reschedule_count
      and old.last_rescheduled_at is not distinct from new.last_rescheduled_at
      and old.last_rescheduled_by_actor_type is not distinct from new.last_rescheduled_by_actor_type
      and old.last_reschedule_reason_code is not distinct from new.last_reschedule_reason_code
      and old.cancelled_at is not distinct from new.cancelled_at
      and old.cancelled_by_actor_type is not distinct from new.cancelled_by_actor_type
      and old.cancellation_reason_code is not distinct from new.cancellation_reason_code
      and (new.updated_by is null or old.updated_by is not distinct from new.updated_by)
      and (new.last_rescheduled_by is null or old.last_rescheduled_by is not distinct from new.last_rescheduled_by)
      and (new.cancelled_by is null or old.cancelled_by is not distinct from new.cancelled_by)
      and (
        (old.updated_by is not null and new.updated_by is null)
        or (old.last_rescheduled_by is not null and new.last_rescheduled_by is null)
        or (old.cancelled_by is not null and new.cancelled_by is null)
      );

    if v_only_actor_nullified then
      return new;
    end if;

    if old.status not in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status, 'in_progress'::public.appointment_status) then
      raise exception 'Terminal appointments cannot transition further'
        using errcode = '42501';
    end if;

    if new.version <> old.version + 1 then
      raise exception 'Appointment version must increment sequentially on lifecycle update'
        using errcode = '42501';
    end if;

    if old.status in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status)
       and new.status = 'cancelled'::public.appointment_status then
      if old.appointment_date is distinct from new.appointment_date
         or old.start_at is distinct from new.start_at
         or old.end_at is distinct from new.end_at
         or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
         or old.consultation_fee is distinct from new.consultation_fee
         or old.schedule_version is distinct from new.schedule_version
         or old.reschedule_count is distinct from new.reschedule_count
         or old.patient_reschedule_count is distinct from new.patient_reschedule_count
         or old.last_rescheduled_at is distinct from new.last_rescheduled_at
         or old.last_rescheduled_by is distinct from new.last_rescheduled_by
         or old.last_rescheduled_by_actor_type is distinct from new.last_rescheduled_by_actor_type
         or old.last_reschedule_reason_code is distinct from new.last_reschedule_reason_code
         or new.cancelled_at is null
         or new.cancelled_by_actor_type is null
         or new.cancelled_by_actor_type not in ('clinic_staff', 'patient_account')
         or new.cancellation_reason_code is null then
        raise exception 'Appointment booking and reschedule snapshots cannot be altered during cancellation'
          using errcode = '42501';
      end if;
    elsif old.status = 'scheduled'::public.appointment_status and new.status = 'scheduled'::public.appointment_status then
      if new.reschedule_count <> old.reschedule_count + 1
         or new.patient_reschedule_count not in (old.patient_reschedule_count, old.patient_reschedule_count + 1)
         or new.start_at is not distinct from old.start_at
         or new.last_rescheduled_at is null
         or new.last_rescheduled_by_actor_type is null
         or new.last_rescheduled_by_actor_type not in ('clinic_staff', 'patient_account')
         or (new.last_rescheduled_by_actor_type = 'clinic_staff' and new.patient_reschedule_count <> old.patient_reschedule_count)
         or (new.last_rescheduled_by_actor_type = 'patient_account' and new.patient_reschedule_count <> old.patient_reschedule_count + 1)
         or new.last_reschedule_reason_code is null
         or new.cancelled_at is not null
         or new.cancelled_by is not null
         or new.cancelled_by_actor_type is not null
         or new.cancellation_reason_code is not null then
        raise exception 'Invalid appointment reschedule transition invariants'
          using errcode = '42501';
      end if;
    elsif (old.status = 'scheduled'::public.appointment_status and new.status = 'checked_in'::public.appointment_status)
       or (old.status = 'checked_in'::public.appointment_status and new.status = 'scheduled'::public.appointment_status)
       or (old.status in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status) and new.status = 'no_show'::public.appointment_status) then
      if old.appointment_date is distinct from new.appointment_date
         or old.start_at is distinct from new.start_at
         or old.end_at is distinct from new.end_at
         or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
         or old.consultation_fee is distinct from new.consultation_fee
         or old.schedule_version is distinct from new.schedule_version
         or old.reschedule_count is distinct from new.reschedule_count
         or old.patient_reschedule_count is distinct from new.patient_reschedule_count
         or old.last_rescheduled_at is distinct from new.last_rescheduled_at
         or old.last_rescheduled_by is distinct from new.last_rescheduled_by
         or old.last_rescheduled_by_actor_type is distinct from new.last_rescheduled_by_actor_type
         or old.last_reschedule_reason_code is distinct from new.last_reschedule_reason_code
         or new.cancelled_at is not null
         or new.cancelled_by is not null
         or new.cancelled_by_actor_type is not null
         or new.cancellation_reason_code is not null
         or new.updated_by is null then
        raise exception 'Invalid check-in or no-show appointment transition invariants'
          using errcode = '42501';
      end if;
    elsif old.status in ('scheduled'::public.appointment_status, 'checked_in'::public.appointment_status)
       and new.status = 'in_progress'::public.appointment_status then
      if old.appointment_date is distinct from new.appointment_date
         or old.start_at is distinct from new.start_at
         or old.end_at is distinct from new.end_at
         or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
         or old.consultation_fee is distinct from new.consultation_fee
         or old.schedule_version is distinct from new.schedule_version
         or old.reschedule_count is distinct from new.reschedule_count
         or old.patient_reschedule_count is distinct from new.patient_reschedule_count
         or old.last_rescheduled_at is distinct from new.last_rescheduled_at
         or old.last_rescheduled_by is distinct from new.last_rescheduled_by
         or old.last_rescheduled_by_actor_type is distinct from new.last_rescheduled_by_actor_type
         or old.last_reschedule_reason_code is distinct from new.last_reschedule_reason_code
         or new.cancelled_at is not null
         or new.cancelled_by is not null
         or new.cancelled_by_actor_type is not null
         or new.cancellation_reason_code is not null
         or new.updated_by is distinct from old.doctor_user_id then
        raise exception 'Invalid consultation start transition invariants'
          using errcode = '42501';
      end if;
    elsif old.status = 'in_progress'::public.appointment_status and new.status = 'completed'::public.appointment_status then
      if old.appointment_date is distinct from new.appointment_date
         or old.start_at is distinct from new.start_at
         or old.end_at is distinct from new.end_at
         or old.appointment_duration_minutes is distinct from new.appointment_duration_minutes
         or old.consultation_fee is distinct from new.consultation_fee
         or old.schedule_version is distinct from new.schedule_version
         or old.reschedule_count is distinct from new.reschedule_count
         or old.patient_reschedule_count is distinct from new.patient_reschedule_count
         or old.last_rescheduled_at is distinct from new.last_rescheduled_at
         or old.last_rescheduled_by is distinct from new.last_rescheduled_by
         or old.last_rescheduled_by_actor_type is distinct from new.last_rescheduled_by_actor_type
         or old.last_reschedule_reason_code is distinct from new.last_reschedule_reason_code
         or new.cancelled_at is not null
         or new.cancelled_by is not null
         or new.cancelled_by_actor_type is not null
         or new.cancellation_reason_code is not null
         or new.updated_by is distinct from old.doctor_user_id then
        raise exception 'Invalid consultation completion transition invariants'
          using errcode = '42501';
      end if;
    else
      raise exception 'Unsupported appointment status transition'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$function$;

create or replace function private.verify_appointment_event_paired()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_expected_event public.appointment_event_type;
  v_expected_actor_type text;
  v_expected_actor_id uuid;
  v_expected_reason public.appointment_change_reason;
begin
  if tg_op = 'INSERT' then
    if not exists (
      select 1
      from public.appointment_events ae
      where ae.clinic_id = new.clinic_id
        and ae.appointment_id = new.id
        and ae.event_type = 'created'::public.appointment_event_type
        and ae.appointment_version = 1
        and ae.new_status = new.status
        and ae.new_appointment_date = new.appointment_date
        and ae.new_start_at = new.start_at
        and ae.new_end_at = new.end_at
        and ae.new_duration_minutes = new.appointment_duration_minutes
        and ae.new_consultation_fee = new.consultation_fee
        and ae.new_schedule_version = new.schedule_version
        and ae.new_reschedule_count = 0
        and ae.new_patient_reschedule_count = 0
    ) then
      raise exception 'Appointment insert must pair with a matching created lifecycle event'
        using errcode = '42501';
    end if;
    return null;
  end if;

  if tg_op = 'UPDATE' then
    if old.status is not distinct from new.status
       and old.version is not distinct from new.version
       and old.appointment_date is not distinct from new.appointment_date
       and old.start_at is not distinct from new.start_at
       and old.end_at is not distinct from new.end_at
       and old.appointment_duration_minutes is not distinct from new.appointment_duration_minutes
       and old.consultation_fee is not distinct from new.consultation_fee
       and old.schedule_version is not distinct from new.schedule_version
       and old.reschedule_count is not distinct from new.reschedule_count
       and old.patient_reschedule_count is not distinct from new.patient_reschedule_count
       and (
         (old.updated_by is not null and new.updated_by is null)
         or (old.last_rescheduled_by is not null and new.last_rescheduled_by is null)
         or (old.cancelled_by is not null and new.cancelled_by is null)
       ) then
      return null;
    end if;

    if new.status = 'cancelled'::public.appointment_status then
      v_expected_event := 'cancelled'::public.appointment_event_type;
      v_expected_actor_type := new.cancelled_by_actor_type;
      v_expected_actor_id := new.cancelled_by;
      v_expected_reason := new.cancellation_reason_code;
    elsif new.status = 'checked_in'::public.appointment_status then
      v_expected_event := 'checked_in'::public.appointment_event_type;
      v_expected_actor_type := 'clinic_staff';
      v_expected_actor_id := new.updated_by;
      v_expected_reason := null;
    elsif old.status = 'checked_in'::public.appointment_status and new.status = 'scheduled'::public.appointment_status then
      v_expected_event := 'check_in_cancelled'::public.appointment_event_type;
      v_expected_actor_type := 'clinic_staff';
      v_expected_actor_id := new.updated_by;
      v_expected_reason := null;
    elsif new.status = 'no_show'::public.appointment_status then
      v_expected_event := 'marked_no_show'::public.appointment_event_type;
      v_expected_actor_type := 'clinic_staff';
      v_expected_actor_id := new.updated_by;
      v_expected_reason := null;
    elsif new.status = 'in_progress'::public.appointment_status then
      v_expected_event := 'consultation_started'::public.appointment_event_type;
      v_expected_actor_type := 'clinic_staff';
      v_expected_actor_id := new.updated_by;
      v_expected_reason := null;
    elsif new.status = 'completed'::public.appointment_status then
      v_expected_event := 'consultation_completed'::public.appointment_event_type;
      v_expected_actor_type := 'clinic_staff';
      v_expected_actor_id := new.updated_by;
      v_expected_reason := null;
    elsif old.status = 'scheduled'::public.appointment_status and new.status = 'scheduled'::public.appointment_status then
      v_expected_event := 'rescheduled'::public.appointment_event_type;
      v_expected_actor_type := new.last_rescheduled_by_actor_type;
      v_expected_actor_id := new.last_rescheduled_by;
      v_expected_reason := new.last_reschedule_reason_code;
    else
      raise exception 'Unsupported appointment update transition'
        using errcode = '42501';
    end if;

    if not exists (
      select 1
      from public.appointment_events ae
      where ae.clinic_id = new.clinic_id
        and ae.appointment_id = new.id
        and ae.appointment_version = new.version
        and ae.event_type = v_expected_event
        and ae.previous_status = old.status
        and ae.previous_appointment_date = old.appointment_date
        and ae.previous_start_at = old.start_at
        and ae.previous_end_at = old.end_at
        and ae.previous_duration_minutes = old.appointment_duration_minutes
        and ae.previous_consultation_fee = old.consultation_fee
        and ae.previous_schedule_version = old.schedule_version
        and ae.previous_reschedule_count = old.reschedule_count
        and ae.previous_patient_reschedule_count = old.patient_reschedule_count
        and ae.new_status = new.status
        and ae.new_appointment_date = new.appointment_date
        and ae.new_start_at = new.start_at
        and ae.new_end_at = new.end_at
        and ae.new_duration_minutes = new.appointment_duration_minutes
        and ae.new_consultation_fee = new.consultation_fee
        and ae.new_schedule_version = new.schedule_version
        and ae.new_reschedule_count = new.reschedule_count
        and ae.new_patient_reschedule_count = new.patient_reschedule_count
        and ae.reason_code is not distinct from v_expected_reason
        and ae.actor_type = v_expected_actor_type
        and ae.actor_id is not distinct from v_expected_actor_id
    ) then
      raise exception 'Appointment lifecycle update must pair with a matching immutable lifecycle event'
        using errcode = '42501';
    end if;

    if new.status = 'checked_in'::public.appointment_status then
      if not exists (
        select 1 from public.queue_tokens qt
        where qt.clinic_id = new.clinic_id
          and qt.appointment_id = new.id
          and qt.status in ('waiting'::public.queue_token_status, 'called'::public.queue_token_status, 'skipped'::public.queue_token_status)
      ) then
        raise exception 'Checked-in appointment must pair with an active waiting queue token'
          using errcode = '42501';
      end if;
    elsif old.status = 'checked_in'::public.appointment_status and new.status = 'scheduled'::public.appointment_status then
      if exists (
        select 1 from public.queue_tokens qt
        where qt.clinic_id = new.clinic_id
          and qt.appointment_id = new.id
          and qt.status <> 'cancelled'::public.queue_token_status
      ) then
        raise exception 'Undoing check-in must cancel the paired queue token'
          using errcode = '42501';
      end if;
    elsif new.status = 'no_show'::public.appointment_status then
      if exists (
        select 1 from public.queue_tokens qt
        where qt.clinic_id = new.clinic_id
          and qt.appointment_id = new.id
          and qt.status <> 'no_show'::public.queue_token_status
          and qt.status <> 'cancelled'::public.queue_token_status
      ) then
        raise exception 'No-show appointment cannot retain an active queue token'
          using errcode = '42501';
      end if;
    elsif new.status = 'in_progress'::public.appointment_status then
      if not exists (
        select 1 from public.patient_visits pv
        where pv.clinic_id = new.clinic_id
          and pv.appointment_id = new.id
          and pv.status = 'draft'::public.visit_status
      ) then
        raise exception 'In-progress consultation appointment must pair with a draft patient visit'
          using errcode = '42501';
      end if;
      if old.status = 'checked_in'::public.appointment_status and not exists (
        select 1 from public.queue_tokens qt
        where qt.clinic_id = new.clinic_id
          and qt.appointment_id = new.id
          and qt.status = 'in_consultation'::public.queue_token_status
      ) then
        raise exception 'Starting consultation on a checked-in appointment must transition its queue token to in_consultation'
          using errcode = '42501';
      end if;
    elsif new.status = 'completed'::public.appointment_status then
      if not exists (
        select 1 from public.patient_visits pv
        where pv.clinic_id = new.clinic_id
          and pv.appointment_id = new.id
          and pv.status = 'finalized'::public.visit_status
      ) then
        raise exception 'Completed appointment must pair with a finalized patient visit'
          using errcode = '42501';
      end if;
      if exists (
        select 1 from public.queue_tokens qt
        where qt.clinic_id = new.clinic_id
          and qt.appointment_id = new.id
          and qt.status not in ('completed'::public.queue_token_status, 'cancelled'::public.queue_token_status)
      ) then
        raise exception 'Completed appointment cannot retain an unfinished queue token'
          using errcode = '42501';
      end if;
    elsif new.status = 'cancelled'::public.appointment_status then
      if exists (
        select 1 from public.queue_tokens qt
        where qt.clinic_id = new.clinic_id
          and qt.appointment_id = new.id
          and qt.status <> 'cancelled'::public.queue_token_status
      ) then
        raise exception 'Cancelled appointment cannot retain an active queue token'
          using errcode = '42501';
      end if;
    end if;

    return null;
  end if;

  return null;
end;
$function$;

-- 7. Update associate_doctor_with_clinic to auto-create persistent clinic_queues entry
create or replace function private.associate_doctor_with_clinic(
  p_clinic_id uuid,
  p_clinic_member_id uuid,
  p_consultation_fee numeric default 0.00,
  p_appointment_duration integer default null,
  p_online_booking_enabled boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user_id uuid := (select auth.uid());
  v_clinic public.clinics;
  v_clinic_settings public.clinic_settings;
  v_owner_member public.clinic_members;
  v_target_member public.clinic_members;
  v_doctor_profile public.doctor_profiles;
  v_rl record;
  v_fee numeric(10, 2);
  v_duration integer;
  v_online_enabled boolean := coalesce(p_online_booking_enabled, false);
  v_created public.clinic_doctors;
  v_err_msg text;
begin
  if v_user_id is null then return private.rpc_error_response(403, 'FORBIDDEN', 'Authentication required.'); end if;
  if p_clinic_id is null or p_clinic_member_id is null then
    return private.rpc_error_response(400, 'VALIDATION_ERROR', 'Clinic and staff member identifiers are required.');
  end if;

  select * into v_clinic from public.clinics c where c.id = p_clinic_id for share;
  if not found or v_clinic.status is distinct from 'active'::public.clinic_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Clinic is unavailable for doctor management.');
  end if;

  select * into v_owner_member from public.clinic_members cm where cm.clinic_id = p_clinic_id and cm.user_id = v_user_id for share;
  if not found or v_owner_member.role is distinct from 'owner'::public.clinic_role or v_owner_member.status is distinct from 'active'::public.clinic_member_status then
    return private.rpc_error_response(403, 'FORBIDDEN', 'Only active clinic owners can associate doctors.');
  end if;

  select * into v_rl from private.consume_rate_limit('clinic_doctor_manage', p_clinic_id::text || ':' || v_user_id::text);
  if not v_rl.allowed then
    return private.rpc_error_response(429, 'RATE_LIMITED', 'Too many doctor management updates. Please wait before trying again.', v_rl.retry_after_seconds);
  end if;

  begin
    if p_consultation_fee is null or p_consultation_fee = 'NaN'::numeric or p_consultation_fee = 'Infinity'::numeric
       or p_consultation_fee = '-Infinity'::numeric or p_consultation_fee < 0.00 or p_consultation_fee > 1000000.00
       or p_consultation_fee <> round(p_consultation_fee, 2) then
      raise exception 'Consultation fee must be a finite amount between 0.00 and 1000000.00 with at most 2 decimal places' using errcode = '22023';
    end if;
    v_fee := round(p_consultation_fee, 2);

    select * into v_clinic_settings from public.clinic_settings cs where cs.clinic_id = p_clinic_id for share;
    v_duration := coalesce(p_appointment_duration, v_clinic_settings.appointment_duration, 15);
    if v_duration not in (10, 15, 20, 30) then
      raise exception 'Appointment duration must be 10, 15, 20, or 30 minutes' using errcode = '22023';
    end if;

    select * into v_target_member from public.clinic_members cm where cm.id = p_clinic_member_id and cm.clinic_id = p_clinic_id for share;
    if not found then raise exception 'Selected staff member does not belong to this clinic' using errcode = '42501'; end if;
    if v_target_member.status is distinct from 'active'::public.clinic_member_status or v_target_member.role not in ('owner'::public.clinic_role, 'doctor'::public.clinic_role) then
      raise exception 'Doctor association requires an active owner or doctor membership' using errcode = '40901';
    end if;

    select * into v_doctor_profile from public.doctor_profiles dp where dp.user_id = v_target_member.user_id for share;
    if not found then raise exception 'This staff member must complete their professional doctor profile before being associated' using errcode = 'P0002'; end if;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('clinic_doctor:' || p_clinic_id::text || ':' || v_target_member.user_id::text, 0));
    if exists (select 1 from public.clinic_doctors cd where cd.clinic_id = p_clinic_id and (cd.doctor_profile_id = v_doctor_profile.id or cd.clinic_member_id = v_target_member.id)) then
      raise exception 'This doctor is already associated with the clinic' using errcode = '23505';
    end if;

    insert into public.clinic_doctors (
      clinic_id, doctor_profile_id, clinic_member_id, user_id,
      consultation_fee, appointment_duration, online_booking_enabled, status
    ) values (
      p_clinic_id, v_doctor_profile.id, v_target_member.id, v_target_member.user_id,
      v_fee, v_duration, v_online_enabled, 'active'::public.clinic_doctor_status
    ) returning * into v_created;

    insert into public.clinic_queues (
      clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id,
      queue_code, display_name, room_label,
      is_accepting_checkins, is_active, created_by
    ) values (
      p_clinic_id,
      v_created.id,
      v_created.doctor_profile_id,
      v_created.user_id,
      'Q-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(v_created.id::text, '-', ''), 1, 12)),
      pg_catalog.left(pg_catalog.btrim(v_doctor_profile.professional_name) || ' Queue', 120),
      null,
      true,
      true,
      v_user_id
    )
    on conflict (clinic_id, clinic_doctor_id) do nothing;

    insert into public.audit_logs (clinic_id, actor_id, action, entity_type, entity_id, metadata) values (
      p_clinic_id, v_user_id, 'clinic_doctor.associated', 'clinic_doctor', v_created.id::text,
      pg_catalog.jsonb_build_object(
        'doctor_profile_id', v_created.doctor_profile_id, 'clinic_member_id', v_created.clinic_member_id,
        'target_user_id', v_created.user_id, 'consultation_fee', v_created.consultation_fee,
        'appointment_duration', v_created.appointment_duration,
        'online_booking_enabled', v_created.online_booking_enabled, 'status', v_created.status
      )
    );

    return private.rpc_success_response('Doctor associated with clinic successfully.', pg_catalog.jsonb_build_object(
      'id', v_created.id, 'clinic_id', v_created.clinic_id, 'consultation_fee', v_created.consultation_fee,
      'appointment_duration', v_created.appointment_duration, 'online_booking_enabled', v_created.online_booking_enabled,
      'status', v_created.status, 'created_at', v_created.created_at
    ));
  exception
    when sqlstate '42501' then return private.rpc_error_response(403, 'FORBIDDEN', 'Selected staff member does not belong to this active clinic.');
    when sqlstate '40901' then return private.rpc_error_response(409, 'INVALID_STATE', 'Only active clinic owners or doctors can be associated as practicing doctors.');
    when sqlstate 'P0002' then return private.rpc_error_response(409, 'PROFILE_REQUIRED', 'This staff member must create their own professional doctor profile before clinic association.');
    when sqlstate '23505' then return private.rpc_error_response(409, 'CONFLICT', 'This doctor already has an association in this clinic. Manage status or configuration from their profile.');
    when sqlstate '22023' or sqlstate '23514' or sqlstate 'P0001' then
      get stacked diagnostics v_err_msg = message_text;
      return private.rpc_error_response(400, 'VALIDATION_ERROR', coalesce(nullif(v_err_msg, ''), 'Invalid clinic doctor settings.'));
  end;
end;
$function$;
