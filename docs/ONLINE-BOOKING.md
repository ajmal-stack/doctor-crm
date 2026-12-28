# Doctor CRM — Phase 3.5 Online & Walk-in Booking

This document describes the architecture, database schema, security controls, public booking experience, walk-in channel enhancements, verification results, and pre-launch production gates for **Phase 3.5 — Online & Walk-in Booking** on Supabase project `wlnguubhwjovjoolnrig`.

---

## 1. Architectural Overview & Core Principles

1. **Unified Booking Core (`private.execute_appointment_booking`):** Staff booking (`'staff'`), receptionist walk-in booking (`'walk_in'`), and patient self-service booking (`'online'`) all converge into one transactional PostgreSQL booking engine backed by `public.appointments`. There is no separate `online_appointments` table.
2. **Authoritative Channel & Actor Semantics (`appointments_source_actor_check`):**
   - `booking_source IN ('staff', 'walk_in')` strictly requires `booking_actor_type = 'clinic_staff'` and `online_patient_link_id IS NULL`.
   - `booking_source = 'online'` strictly requires `booking_actor_type = 'patient_account'` and `online_patient_link_id IS NOT NULL`.
   - The staff `create_appointment()` RPC only accepts `'staff' | 'walk_in'` and rejects `'online'`; online self-service bookings can only be created via `create_online_appointment()`.
3. **Three-Layer Public Launch Gate:**
   - **Platform Global Flag (`private.platform_feature_flags`):** Row `online_booking_launch_enabled` defaults to **`false`** (`global_launch_enabled = false`), blocking public clinic profiles, public slot reads, and online appointment creation across production tenants (`Tiwari Health Care` remains `online_booking_enabled = false` at both clinic and doctor levels).
   - **Isolated QA Override (`private.online_booking_qa_clinics`):** Permits isolated verification against temporary QA clinics without toggling the global switch or touching live tenant records (`Tiwari Health Care`).
   - **Per-Clinic & Per-Doctor Opt-In:** Active clinics opt in via `public.clinic_settings.online_booking_enabled` (configured only by `owner` through `update_clinic_online_booking_settings`) and active practitioners opt in individually via `public.clinic_doctors.online_booking_enabled`. All Phase 3.1/2.3 database locks that forced `online_booking_enabled = false` were lifted cleanly.
4. **Passwordless Email OTP & Account Isolation:**
   - Patients authenticate via Supabase Auth passwordless 6-digit email OTP (`signInWithOtp({ shouldCreateUser: true })` + `verifyOtp({ type: 'email' })`) without setting a password.
   - `private.handle_new_user()` preserves verified `auth.users` → `public.profiles` 1:1 creation for OTP sign-ups (`raw_user_meta_data` fallback `''` / `'Patient'`).
   - Calling `enroll_patient_portal_account()` after OTP verification records the caller in `private.patient_only_accounts` unless the account already holds a staff membership (`clinic_members`), `doctor_profiles`, `platform_admins`, or created clinic.
   - `private.patient_only_accounts` isolates self-service patient accounts from clinic SaaS workflows: `can_create_clinic()` returns `false`, `get_account_portal_status()` reports `account_type = 'patient_only'`, `getClinicAccessState()` returns `status = 'patient_only'`, `create_clinic_with_owner()` / `create_doctor_profile()` reject (`403 FORBIDDEN`), and `/post-auth` + `/onboarding` render `PatientPortalIsolationNotice` rather than clinic onboarding.
5. **Recent Authentication Enforcement (`private.assert_recent_online_auth`):** Online patient listing (`get_my_online_booking_patients`), confirmation lookups, and `create_online_appointment` require an active, email-confirmed session whose `amr` / `session` authentication happened within **30 minutes**; stale sessions fail safely with HTTP `403 REAUTH_REQUIRED` forcing fresh email OTP verification.
6. **Tenant-Scoped Explicit Patient Account Links (`public.patient_account_links`):**
   - No automatic matching or merging by email or phone with walk-in/staff `public.patients` rows.
   - Every online user has explicit links in `public.patient_account_links` (`clinic_id, patient_id` unique; at most one active `'self'` link per `(clinic_id, user_id)` enforced by `patient_account_links_one_active_self_idx`).
   - Dependent family bookings (`'child'`, `'parent'`, `'spouse'`, `'sibling'`, `'guardian'`, `'other'`) are supported per clinic up to `clinic_settings.online_booking_max_active_per_user` (`1..5`, default `3`) active upcoming online appointments.
   - Revoking a link sets `link_status = 'revoked'` and `revoked_at`; `guard_patient_account_link_invariants` blocks immutable column changes and revoked-link reactivation (`42501`), and confirmation lookups return `0` rows when a link is revoked.

---

## 2. Database Schema & Migrations

Phase 3.5 applied **29 incremental migrations** (`20261225200919` through `20261228174639`), bringing database project `wlnguubhwjovjoolnrig` to **55/55 synchronized migrations**, **14 public application tables**, and **6 private infrastructure tables**.

### New Enums
- `public.online_verification_mode`: `'email_otp'`
- `public.patient_account_link_status`: `'active' | 'revoked'`
- `public.patient_account_link_relation`: `'self' | 'parent' | 'spouse' | 'child' | 'sibling' | 'guardian' | 'other'`

### Extended Tables (`clinic_settings`, `clinic_doctors`, `appointments`)
- **`public.clinic_settings`:**
  - `online_booking_min_lead_minutes integer NOT NULL DEFAULT 60` (`CHECK IN (0, 15, 30, 60, 120, 240, 1440)`)
  - `online_booking_max_days integer NOT NULL DEFAULT 14` (`CHECK BETWEEN 1 AND 30`)
  - `online_booking_max_active_per_user integer NOT NULL DEFAULT 3` (`CHECK BETWEEN 1 AND 5`)
  - `online_booking_verification_mode public.online_verification_mode NOT NULL DEFAULT 'email_otp'`
  - `public_booking_display_address text NULL` (`CHECK` 2..300 single-line trimmed)
  - `public_booking_contact_phone text NULL` (`CHECK ~ '^\+91[1-9][0-9]{9}$'`)
- **`public.clinic_doctors`:** MVP `CHECK (online_booking_enabled = false)` removed; controlled by `update_clinic_doctor_settings` and `associate_doctor_with_clinic`.
- **`public.appointments`:**
  - `booking_actor_type text NOT NULL DEFAULT 'clinic_staff'` (`CHECK IN ('clinic_staff', 'patient_account')`)
  - `request_hash_version smallint NOT NULL DEFAULT 1` (`CHECK IN (1, 2)`) — preserves historical v1 hashes on `APT-000001..000007` while computing canonical v2 hashes (`compute_appointment_request_hash_v2`) for new Phase 3.5 staff, walk-in, and online bookings (including new-patient draft JSON fields on first-time online booking).
  - `online_patient_link_id uuid NULL` (composite FK to `public.patient_account_links(clinic_id, id) ON DELETE RESTRICT`, indexed via `idx_appointments_online_patient_link`).

### New Public & Private Tables
- **`public.patient_account_links`:** Stores explicit clinic-scoped patient links (`id`, `clinic_id`, `patient_id`, `user_id`, `relationship_label`, `link_status`, `verified_email`, `verification_method`, `privacy_notice_version`, `privacy_acknowledged_at`, `linked_at`, `revoked_at`, `created_by`, `updated_at`). Direct table privileges revoked from `PUBLIC`, `anon`, and `authenticated`; RLS enabled with `patient_account_links_deny_all`.
- **`private.platform_feature_flags`:** Key-value launch control table (`flag_key PK`, `enabled`, `description`, `updated_at`). RLS enabled with `platform_feature_flags_deny_all`.
- **`private.online_booking_qa_clinics`:** Isolated QA clinic override registry (`clinic_id PK`, `note`, `created_at`). RLS enabled with `online_booking_qa_clinics_deny_all`.
- **`private.patient_only_accounts`:** Tracks isolated OTP patient accounts (`user_id PK`, `created_source = 'online_booking'`, `created_at`). RLS enabled with `patient_only_accounts_deny_all`.

---

## 3. Shared Booking Engine, Lock Hierarchy & Atomic First-Visit Rollback

All channels execute through `private.execute_appointment_booking(...)` in one strict monotonic lock hierarchy:
1. `public.clinics` (`FOR SHARE`) & `public.clinic_settings` (`FOR SHARE`)
2. Transaction advisory lock `'online_cap:' || clinic_id, actor_user_id` *(online bookings)*
3. `public.clinic_members` (`FOR SHARE`, `ORDER BY id ASC` — caller membership then doctor membership)
4. `public.clinic_doctors` (`FOR SHARE`)
5. `public.patients` / `public.patient_account_links` (`FOR SHARE`) or advisory lock `'online_self_link:' || clinic_id, actor_user_id` for first-time online patient & link creation (`private.create_online_patient_and_link`)
6. Global practitioner advisory lock `pg_advisory_xact_lock(hashtext('doctor_booking'), hashtext(doctor_profile_id::text))` preventing cross-clinic double-booking races alongside GiST `appointments_practitioner_no_overlap` and `appointments_patient_no_overlap` (`23P01`).

- **Fee & Schedule Guards:** Stale `p_expected_schedule_version` fails with HTTP `409 STALE_WRITE`; fee changes fail with HTTP `409 FEE_CHANGED` carrying updated `{ current_fee, currency, appointment_duration_minutes, schedule_version }`.
- **First-Time Online Atomic Rollback:** If slot validation, fee verification, cap check, or `INSERT INTO public.appointments` fails after `private.create_online_patient_and_link` inserts a patient and link inside the subtransaction, **both** the patient row, link row, and patient sequence allocation roll back completely (`pt_counter === pt_rows`).

---

## 4. Public Booking Routes, Portal Isolation & Caching Headers

- **Public Booking Page:** `/book/[clinicSlug]` (`apps/web/app/book/[clinicSlug]/page.tsx` + `PublicOnlineBookingView`):
  - Displays non-sensitive clinic profile (`name`, `city`, `state`, `logo_url`, `public_booking_display_address`, `public_booking_contact_phone`) and opt-in practitioner cards without exposing unpublished clinic details or private clinical data.
  - Reserved workspace slugs (`RESERVED_CLINIC_SLUGS` in `apps/web/lib/onboarding/validation.ts`) block `"book"`, `"booking"`, and `"my-appointments"`.
  - Windowed slot fetching enforces `[clinicToday, clinicToday + online_booking_max_days]` and at most `7` days per query (`MAX_PUBLIC_SLOTS_WINDOW_DAYS = 7`), enforcing `online_booking_min_lead_minutes` at PostgreSQL slot calculation time.
  - Supports inline 6-digit email OTP sign-in, recent-auth expiry handling (`REAUTH_REQUIRED`), linked patient picker vs first-visit intake (`self` or family dependent), mandatory `ONLINE_BOOKING_PRIVACY_NOTICE_VERSION` (`"2026-12-online-booking-v1"`) acknowledgement, client idempotency key rotation via `resolveOnlineBookingIdempotencyKey`, `FEE_CHANGED` re-confirmation modal, and HTTP `429` retry guidance.
- **Confirmation Route:** `/book/[clinicSlug]/confirmation/[appointmentId]` (`apps/web/app/book/[clinicSlug]/confirmation/[appointmentId]/page.tsx`):
  - Calls `get_my_online_appointment_details_by_slug(p_clinic_slug, p_appointment_id)` strictly scoped to the verified creator (`created_by = auth.uid()`), active link (`link_status = 'active'`), and recent auth check.
  - Confirmation cards survive later clinic/doctor online-booking toggle-offs and fee updates (preserving immutable fee/duration snapshots) while returning `0` rows if unauthenticated, cross-account, wrong slug, stale auth, or revoked link.
- **Security Response Headers (`apps/web/lib/supabase/proxy.ts`):**
  - `NO_STORE_PREFIXES` includes `"/book"`, guaranteeing `Cache-Control: private, no-store, no-cache, max-age=0, must-revalidate`, `Pragma: no-cache`, `X-Robots-Tag: noindex, nofollow, noarchive`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and nonced Report-Only CSP across all booking and confirmation URLs.
- **Anon Schema Access Tightening (`20261228174639`):** Because public `SECURITY INVOKER` wrappers call `private.*` helpers, `anon` holds `USAGE ON SCHEMA private` with `EXECUTE` strictly limited to `private.get_public_clinic_booking_profile(text)` and `private.get_public_doctor_available_slots(text, uuid, date, date)` (`PUBLIC` holds `0` grants on `private` functions).

---

## 5. Staff Walk-In & Clinic Settings Enhancements

- **Staff & Walk-In Booking (`/dashboard/appointments/new`):**
  - Receptionists, managers, and owners choose **Staff Booking** (`'staff'`) or **Walk-In Booking** (`'walk_in'`).
  - Walk-in mode integrates an inline 2-step **Quick Patient Registration** drawer/panel (`QuickWalkInPatientPanel`) reusing `check_patient_duplicates` (with duplicate acknowledgement protection) and `create_patient`, plus a `"Next Open Slot Today"` quick-pick helper.
- **Appointment Directory & Detail Masking:**
  - `/dashboard/appointments` adds the `Booking Source` filter (`Staff`, `Walk-In`, `Online`) and semantic source tags (`appointments-directory-view.tsx`).
  - `/dashboard/appointments/[appointmentId]` masks OTP patient creator metadata to `"Online Self-Service"` in staff/doctor detail views (`appointment-detail-view.tsx`) without leaking private auth emails beyond permitted patient fields.
- **Owner-Only Online Booking Configuration (`/dashboard/clinic` & `/dashboard/doctors`):**
  - `ClinicOnlineBookingSettingsCard` lets active `owner`s configure clinic online toggle, lead notice (`0 | 15 | 30 | 60 | 120 | 240 | 1440` min), horizon (`1..30` days), max active bookings per user (`1..5`), public booking address, and public contact phone (`+91`), clearly displaying that platform-wide public booking remains pre-launch gated while `online_booking_launch_enabled = false`.
  - Practicing doctor associate/edit views allow `owner`s to enable or disable `online_booking_enabled` per practitioner (`doctors.configure` / `doctors.associate`).

---

## 6. Rate Limiting Summary (`private.consume_rate_limit`)

| Bucket | Subject Key | Limit | Window | Notes |
| :--- | :--- | :---: | :---: | :--- |
| `public_anon_profile_read` | `'anon_profile:' \|\| clinic_slug` | 300 | 60s | Throttles repeated valid slug profile hits |
| `public_anon_slots_read` | `'anon_slots:' \|\| slug ':' clinic_doctor_id` | 600 | 60s | Anon public slot fetches |
| `public_user_slots_read` | `auth.uid() \|\| ':' \|\| slug` | 60 | 60s | Authenticated slot fetches |
| `public_invalid_slug` | `'invalid_slug_lookup'` | 120 | 60s | Constant subject bounds cardinality under random invalid-slug scans |
| `online_patient_list_read` | `clinic_id \|\| ':' \|\| auth.uid()` | 60 | 600s | Linked patient list reads |
| `online_appointment_create` | `clinic_id \|\| ':' \|\| auth.uid()` | 10 | 600s | Per-clinic online booking attempts (counter persists on business errors) |
| `online_appointment_create_global` | `auth.uid()` | 20 | 600s | Cross-clinic per-account online booking attempts |
| `online_detail_read` | `auth.uid()` | 90 | 600s | Confirmation lookups |
| `clinic_settings_write` | `clinic_id \|\| ':' \|\| auth.uid()` | 20 | 600s | Owner online settings updates |
| `account_portal_enroll` | `auth.uid()` | 20 | 600s | Post-OTP patient portal enrollment |

---

## 7. Verification Summary & Preserved Blockers

### Executed Verification
1. **Automated Unit Tests, Lint, Type-Check & Production Build:** Verified across Turborepo (`npx turbo run test lint check-types build --force`) — `5/5` tasks passing, **34/34 unit tests across 14 suites** (including 3 new Phase 3.5 suites covering channel bounds, reserved `/book` slugs, slot window checks, online settings/privacy validation, and idempotency key rotation), 0 ESLint issues, 0 TypeScript errors, clean production Next.js build. *(A final post-docs run is executed prior to sign-off.)*
2. **Live PostgREST API & Concurrency Suite (`scratch/phase35_live_qa.mjs` — `16/16` PASS):**
   - Verified anon public clinic profile & slot reads under isolated QA clinic override, denial of non-opted-in clinics (`404`/`UNAVAILABLE`), global launch switch enforcement (`ONLINE_BOOKING_DISABLED`), direct REST denial on `public.patient_account_links` / `private.*` / `public.appointments`, constant-bucket `invalid_slug_lookup` bounding, slot window (`>7` days & past date) rejections, staff `'online'` channel rejection (`22023`), walk-in channel creation & `Online` directory filter.
   - Verified atomic rollback when first-time online booking hits `FEE_CHANGED` or `SLOT_UNAVAILABLE`, `'self'` + dependent (`'child'`) linking, concurrent `Promise.all` active booking cap race (`[200, 409 BOOKING_LIMIT_REACHED]`) + replay after cap (`200 replayed: true`), concurrent `'self'` link race (`[200, 409]`), concurrent walk-in vs online slot race (`[200, 409]`), concurrent cross-clinic doctor conflict (`[200, 409]`), `"Online Self-Service"` masking + cross-patient isolation (`0` rows), and confirmation survival after disabling online booking or editing consultation fee.
3. **HTTP Security Headers & Live HTTP 429 Verification (`scratch/phase35_ssr_and_429.mjs`):**
   - Confirmed `Cache-Control: no-store...`, `X-Robots-Tag: noindex, nofollow, noarchive`, and `Referrer-Policy: no-referrer` on `/book/*` & `/book/*/confirmation/*`, safe non-disclosing fallback UI on unavailable slugs/unauthenticated confirmations, and live PostgREST `online_appointment_create` **HTTP 429** carrying `Retry-After` & `RATE_LIMITED`.
4. **PostgreSQL SQL Verification:** Confirmed `public_invalid_slug` stored exactly `1` row (`subject: "invalid_slug_lookup"`), exact `pt_counter === pt_rows` (`4 === 4`), 6/6 passwordless isolation checks (`403 FORBIDDEN` on clinic/doctor creation, `403 REAUTH_REQUIRED` on stale `amr`), 2/2 revoked-link checks (`42501` reactivation block, `0` confirmation rows), `Tiwari Health Care` untouched (`APT-000001..000007` preserving `request_hash_version = 1`), zero leftover `qa35v*` fixtures after cleanup, `0` `npm audit` / `npm audit --omit=dev` vulnerabilities, and Supabase Security Advisor showing only pre-existing `auth_leaked_password_protection`.

### Explicitly Blocked / Pending Launch Gates (Do NOT Enable `online_booking_launch_enabled = true` Until Cleared)
1. **Interactive Chrome Browser UI QA (`BLOCKED`):** The `chrome_devtools` MCP browser server was unavailable in this execution environment (`STATUS: BLOCKED` reported by the Phase 3.5 Browser QA subagent). Visual responsive verification (`375px` / `768px` / `1440px`), interactive OTP UI submission, modal/drawer keyboard flows, and mobile overflow audits for `/book/[clinicSlug]`, `/dashboard/appointments/new` walk-in flow, and `/dashboard/clinic` settings remain pending in a working Chrome DevTools session.
2. **External Custom SMTP OTP Inbox Verification (`PENDING`):** Live email delivery of 6-digit passwordless OTP codes to real patient inboxes remains blocked pending Resend custom domain DNS verification (`docs/AUTHENTICATION.md`, `docs/SECURITY.md`).
3. **Human Verification & Edge WAF Protection (`PENDING`):** Configure Cloudflare Turnstile (`NEXT_PUBLIC_TURNSTILE_SITE_KEY` + Supabase Auth Captcha) and CDN/WAF burst throttling on `/book/*` SSR HTML requests and email OTP triggers before setting `private.platform_feature_flags.online_booking_launch_enabled = true`.
4. **Leaked-Password Protection & Other Global Production Gates:** `auth_leaked_password_protection` warning, Supabase PITR/backups, Report-Only CSP promotion to enforced CSP, ingress `?token=` log redaction, privileged multi-session staging tests, and DPDP Act (2023) / ABDM legal retention governance remain preserved from [`docs/SECURITY.md`](./SECURITY.md).
