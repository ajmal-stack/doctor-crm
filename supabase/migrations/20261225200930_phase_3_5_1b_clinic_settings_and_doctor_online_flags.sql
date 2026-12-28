alter table public.clinic_settings
  drop constraint if exists clinic_settings_mvp_online_booking_check;

alter table public.clinic_settings
  add column if not exists online_booking_min_lead_minutes integer not null default 60,
  add column if not exists online_booking_max_days integer not null default 14,
  add column if not exists online_booking_max_active_per_user integer not null default 3,
  add column if not exists online_booking_verification_mode public.online_verification_mode not null default 'email_otp'::public.online_verification_mode,
  add column if not exists public_booking_display_address text null,
  add column if not exists public_booking_contact_phone text null;

alter table public.clinic_settings
  drop constraint if exists clinic_settings_online_lead_check,
  drop constraint if exists clinic_settings_online_max_days_check,
  drop constraint if exists clinic_settings_online_max_active_check,
  drop constraint if exists clinic_settings_public_address_check,
  drop constraint if exists clinic_settings_public_phone_check;

alter table public.clinic_settings
  add constraint clinic_settings_online_lead_check check (
    online_booking_min_lead_minutes in (0, 15, 30, 60, 120, 240, 1440)
  ),
  add constraint clinic_settings_online_max_days_check check (
    online_booking_max_days between 1 and 30
  ),
  add constraint clinic_settings_online_max_active_check check (
    online_booking_max_active_per_user between 1 and 5
  ),
  add constraint clinic_settings_public_address_check check (
    public_booking_display_address is null or (
      public_booking_display_address = pg_catalog.btrim(public_booking_display_address)
      and pg_catalog.char_length(public_booking_display_address) between 2 and 300
      and public_booking_display_address !~ E'[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'
    )
  ),
  add constraint clinic_settings_public_phone_check check (
    public_booking_contact_phone is null or public_booking_contact_phone ~ '^\+91[1-9][0-9]{9}$'
  );

alter table public.clinic_doctors
  drop constraint if exists clinic_doctors_online_booking_enabled_check;
