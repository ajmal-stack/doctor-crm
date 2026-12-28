do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'online_verification_mode'
  ) then
    create type public.online_verification_mode as enum ('email_otp');
  end if;
  if not exists (
    select 1 from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'patient_account_link_status'
  ) then
    create type public.patient_account_link_status as enum ('active', 'revoked');
  end if;
  if not exists (
    select 1 from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typname = 'patient_account_link_relation'
  ) then
    create type public.patient_account_link_relation as enum (
      'self', 'parent', 'spouse', 'child', 'sibling', 'guardian', 'other'
    );
  end if;
end $$;

alter table public.clinics drop constraint if exists clinics_slug_reserved_check;
alter table public.clinics add constraint clinics_slug_reserved_check check (
  not (lower(slug) = any (array[
    'admin','api','app','auth','billing','book','booking','callback','clinic','clinics',
    'confirm','dashboard','doctor','doctors','forgot-password','health','help','invite',
    'login','logout','my-appointments','onboarding','patient','patients','platform',
    'post-auth','privacy','register','reset-password','settings','signup','support','terms','verify-email'
  ]))
);
