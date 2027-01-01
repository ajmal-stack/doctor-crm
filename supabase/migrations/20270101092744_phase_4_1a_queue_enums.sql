-- Phase 4.1 Part 1a — Queue Enums & Appointment Event Type Extensions
-- Committed separately before tables, constraints, and triggers reference new enum values (55P04 safety).

alter type public.appointment_event_type add value if not exists 'checked_in';
alter type public.appointment_event_type add value if not exists 'check_in_cancelled';
alter type public.appointment_event_type add value if not exists 'marked_no_show';

do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'queue_token_status'
  ) then
    create type public.queue_token_status as enum (
      'waiting',
      'called',
      'skipped',
      'in_consultation',
      'completed',
      'cancelled',
      'no_show'
    );
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'queue_event_type'
  ) then
    create type public.queue_event_type as enum (
      'checked_in',
      'called',
      'skipped',
      'requeued',
      'priority_adjusted',
      'consultation_started',
      'completed',
      'cancelled',
      'marked_no_show'
    );
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_type t
    join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'queue_priority_reason'
  ) then
    create type public.queue_priority_reason as enum (
      'urgent_clinical',
      'senior_or_mobility',
      'pediatric_infant',
      'returning_after_skip',
      'operational_adjustment'
    );
  end if;
end
$$;
