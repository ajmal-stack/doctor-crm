create table if not exists private.platform_feature_flags (
  flag_key text primary key,
  enabled boolean not null default false,
  description text not null,
  updated_at timestamptz not null default now()
);

alter table private.platform_feature_flags enable row level security;
revoke all on table private.platform_feature_flags from public, anon, authenticated;

drop policy if exists platform_feature_flags_deny_all on private.platform_feature_flags;
create policy platform_feature_flags_deny_all on private.platform_feature_flags
  as restrictive for all to anon, authenticated using (false) with check (false);

insert into private.platform_feature_flags (flag_key, enabled, description)
values (
  'online_booking_launch_enabled',
  false,
  'Global MVP safety switch for public patient self-service online booking.'
)
on conflict (flag_key) do nothing;

create table if not exists private.online_booking_qa_clinics (
  clinic_id uuid primary key references public.clinics(id) on delete cascade,
  note text not null default 'Isolated QA fixture clinic for Phase 3.5 verification',
  created_at timestamptz not null default now()
);

alter table private.online_booking_qa_clinics enable row level security;
revoke all on table private.online_booking_qa_clinics from public, anon, authenticated;

drop policy if exists online_booking_qa_clinics_deny_all on private.online_booking_qa_clinics;
create policy online_booking_qa_clinics_deny_all on private.online_booking_qa_clinics
  as restrictive for all to anon, authenticated using (false) with check (false);

create or replace function private.is_global_online_booking_launch_enabled()
returns boolean language sql stable security definer set search_path to ''
as $function$
  select coalesce((select ff.enabled from private.platform_feature_flags ff where ff.flag_key = 'online_booking_launch_enabled'), false);
$function$;
revoke all on function private.is_global_online_booking_launch_enabled() from public, anon, authenticated;

create or replace function private.is_online_booking_enabled_for_clinic(p_clinic_id uuid)
returns boolean language sql stable security definer set search_path to ''
as $function$
  select exists (
    select 1 from public.clinics c join public.clinic_settings cs on cs.clinic_id = c.id
    where c.id = p_clinic_id and c.status = 'active'::public.clinic_status and cs.online_booking_enabled = true
      and (private.is_global_online_booking_launch_enabled() = true or exists (select 1 from private.online_booking_qa_clinics qa where qa.clinic_id = c.id))
  );
$function$;
revoke all on function private.is_online_booking_enabled_for_clinic(uuid) from public, anon, authenticated;
