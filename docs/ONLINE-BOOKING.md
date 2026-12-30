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
4. **Passwordless Email OTP & Account Isolation (`Phase 3.5.6` Hardened):**
   - Patients authenticate via Supabase Auth passwordless 6-digit email OTP (`signInWithOtp({ shouldCreateUser: true })` + `verifyOtp({ type: 'email' })`) without setting a password.
   - `private.handle_new_user()` preserves verified `auth.users` → `public.profiles` 1:1 creation for OTP sign-ups (`raw_user_meta_data` fallback `split_part(email,'@',1)` / `'Patient User'`), ignores forged client role/type metadata, and **immediately inserts passwordless accounts (`coalesce(new.encrypted_password, '') = ''`) into `private.patient_only_accounts`** inside the `auth.users` creation transaction. Therefore, calling `signInWithOtp` directly, skipping `enroll_patient_portal_account()`, and calling `updateUser({ password })` cannot escape `patient_only` isolation.
   - Calling `enroll_patient_portal_account()` after OTP verification acquires `pg_advisory_xact_lock(hashtextextended('clinic_create:' || v_user_id::text, 0))` — the same advisory lock used at the start of `private.provision_clinic_with_owner()` — cleanly serializing concurrent portal enrollment vs clinic provisioning while preserving passworded clinic accounts and existing `clinic_members` / `clinics`.
   - `private.patient_only_accounts` isolates self-service patient accounts from clinic SaaS workflows: `private.can_create_clinic()` returns `false`, `get_account_portal_status()` reports `account_type = 'patient_only'`, `getClinicAccessState()` returns `status = 'patient_only'`, `create_clinic_with_owner()` / `create_doctor_profile()` reject (`403`), and `/post-auth` + `/onboarding` render `PatientPortalIsolationNotice` rather than clinic onboarding.
   - **Intentional Clinic Registration vs Direct `/auth/v1/signup` Limitation:** Password-based clinic self-registration remains supported by the current architecture (`/register` with verified email and `encrypted_password <> ''`, never classified into `patient_only_accounts`). Restricting clinic registration to approved invitations would require a separate business decision. Because hosted Supabase Auth's public `/auth/v1/signup` endpoint is accessible with the public publishable/anon key, a direct REST `signUp` call with an email+password creates the same `auth.users` structure as `/register` (still isolated from all existing clinics/staff/patients and capped at 1 clinic). Locking down clinic registration to approved invitations or disabling self-signup would require disabling public signup or gating clinic creation behind an auth hook / server-minted `auth.admin.createUser` onboarding flow.
5. **Recent Authentication Enforcement & Password Policy (`private.assert_recent_online_auth`):**
   - Online patient listing (`get_my_online_booking_patients`) and booking (`create_online_appointment`) require an email-confirmed user, a valid active `session_id` backed by `auth.sessions` (`not_after IS NULL OR not_after > clock_timestamp()`), AND non-null `amr` authentication evidence in `('otp', 'magiclink', 'password')` with timestamp within the last **30 minutes**.
   - **Documented Password Session Policy:** Verified sessions within 30 minutes authenticated via `otp`, `magiclink`, or `password` pass recent-auth checks (supporting existing registered/passworded users and non-SMTP QA simulation consistently); sessions `>= 30` minutes old — **even with a freshly refreshed JWT `iat` via `grant_type=refresh_token`** — recovery sessions (`method = 'recovery'`), missing/empty `amr` evidence, missing/invalid `session_id`, unverified emails, and revoked/expired sessions fail closed (`403 REAUTH_REQUIRED` / `FORBIDDEN`). `get_my_online_appointment_details` separately enforces verified email + active `auth.sessions` + matching creator + active link (`42501` if revoked/expired).
6. **Tenant-Scoped Explicit Patient Account Links (`public.patient_account_links`) & Replay Guarantees:**
   - No automatic matching or merging by email or phone with walk-in/staff `public.patients` rows.
   - Every online user has explicit links in `public.patient_account_links` (`clinic_id, patient_id` unique; at most one active `'self'` link per `(clinic_id, user_id)` enforced by `patient_account_links_one_active_self_idx`).
   - Dependent family bookings (`'child'`, `'parent'`, `'spouse'`, `'sibling'`, `'guardian'`, `'other'`) are supported per clinic up to `clinic_settings.online_booking_max_active_per_user` (`1..5`, default `3`) active upcoming online appointments.
   - Revoking a link sets `link_status = 'revoked'` and `revoked_at`; `guard_patient_account_link_invariants` blocks immutable column changes and revoked-link reactivation (`42501`), confirmation lookups return `0` rows, and Phase 3.5.6 (`20261228183005`) ensures **both** `existing_link` and first-visit `new_patient` idempotent replays check active link status (`403 FORBIDDEN` when revoked) while continuing to permit legitimate original-payload idempotent retries (`200 idempotent_replay: true`) even after clinic/doctor toggles turn off, live fees change, or upcoming caps are reached.

---

## 2. Database Schema & Migrations

Phase 3.5 applied **30 incremental migrations** (`20261225200919` through `20261228183005`), bringing database project `wlnguubhwjovjoolnrig` to **56/56 synchronized migrations**, **14 public application tables**, and **6 private infrastructure tables**.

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

All channels execute through `private.execute_appointment_booking(...)` under one strict monotonic lock hierarchy avoiding deadlocks across account classification, scheduling, staff mutations, and concurrent bookings:

| Step | Scope / Lock Object | Mode / Key | Purpose |
| :---: | :--- | :--- | :--- |
| **0a** | Account classification / provisioning *(outer pre-booking)* | `pg_advisory_xact_lock(hashtextextended('clinic_create:' \|\| uid, 0))` | Serializes `mark_patient_only_account` vs `provision_clinic_with_owner` |
| **0b** | Launch flags, allowlist & rate-limit counters | Snapshot read (`platform_feature_flags`, `online_booking_qa_clinics`); `INSERT ... ON CONFLICT` (`private.rate_limits`) | Fast launch gate + persistent fixed-window rate limits in outer transaction |
| **1** | `public.clinics` | `FOR SHARE` | Confirms clinic remains `'active'` |
| **2** | `public.clinic_settings` | `FOR SHARE` | Reads clinic timezone, currency, lead notice, horizon, active cap |
| **3** | `public.clinic_members` | `FOR SHARE ORDER BY cm.id ASC` | Locks caller + doctor memberships in deterministic ID order |
| **4** | Booking idempotency | `pg_advisory_xact_lock(hashtext('appointment_idempotency:' \|\| clinic_id), hashtext(idempotency_key))` | Serializes concurrent identical retries + verifies active link before replay |
| **5** | Online launch gate & per-user active cap *(online only)* | `is_online_booking_enabled_for_clinic` + `pg_advisory_xact_lock(hashtext('online_cap:' \|\| clinic_id), hashtext(uid))` | Enforces clinic-level `online_booking_max_active_per_user` |
| **6** | `public.clinic_doctors` | `FOR SHARE` | Validates active doctor status, opt-in toggle, fee, and `schedule_version` |
| **7** | Patient / account link OR first-visit Self lock | `patients FOR SHARE` + `patient_account_links FOR SHARE` OR `pg_advisory_xact_lock(hashtext('online_self_link:' \|\| clinic_id), hashtext(uid))` | Blocks archived patients / revoked links or duplicate active `'self'` links |
| **8** | Global cross-clinic practitioner lock | `pg_advisory_xact_lock(hashtext('doctor_booking'), hashtext(doctor_profile_id))` | Serializes slot evaluation & cross-clinic conflict detection |
| **9** | Counters & atomic clinical writes | `clinic_patient_counters` → `patients` → `patient_account_links` → `clinic_appointment_counters` → `appointments` → `audit_logs` | Atomic sequence allocation + GiST exclusion (`appointments_practitioner_no_overlap`, `appointments_patient_no_overlap`) |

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
  - Calls `get_my_online_appointment_details_by_slug(p_clinic_slug, p_appointment_id)` strictly scoped to the verified creator (`created_by = auth.uid()`), verified email + active `auth.sessions`, and active link (`link_status = 'active'`).
  - Confirmation cards survive later clinic/doctor online-booking toggle-offs and fee updates (preserving immutable fee/duration snapshots) while returning `0` rows if unauthenticated, cross-account, wrong slug, expired/revoked session, or revoked link.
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
| `public_anon_profile_read` | `v_clinic.id::text` | 300 | 60s | Throttles repeated valid slug profile hits |
| `public_anon_slots_read` | `v_clinic.id::text` | 600 | 60s | Anon public slot fetches per clinic |
| `public_user_slots_read` | `v_clinic.id::text \|\| ':' \|\| auth.uid()` | 60 | 60s | Authenticated slot fetches per clinic:user |
| `public_invalid_slug` | `'invalid_slug_lookup'` | 120 | 60s | Constant subject bounds cardinality under random invalid-slug scans |
| `online_patient_list_read` | `clinic_id \|\| ':' \|\| auth.uid()` | 60 | 600s | Linked patient list reads |
| `online_appointment_create` | `clinic_id \|\| ':' \|\| auth.uid()` | 10 | 600s | Per-clinic online booking attempts (counter persists on business errors) |
| `online_appointment_create_global` | `auth.uid()` | 20 | 600s | Cross-clinic per-account online booking attempts |
| `online_detail_read` | `clinic_id \|\| ':' \|\| auth.uid()` | 90 | 600s | Confirmation lookups |
| `clinic_settings_write` | `clinic_id \|\| ':' \|\| auth.uid()` | 20 | 600s | Owner online settings updates |
| `account_portal_enroll` | `auth.uid()` | 20 | 600s | Post-OTP patient portal enrollment |

---

## 7. Verification Summary & Preserved Blockers

### Executed Verification
1. **Automated Unit Tests, Lint, Type-Check & Production Build:** Verified across Turborepo (`npx turbo run test lint check-types build --force`) — `5/5` tasks passing, **34/34 unit tests across 14 suites**, `0` ESLint issues, `0` TypeScript errors, clean Next.js `16.5.3` build.
2. **Post-3.5.6 Targeted Verification Suites (`wlnguubhwjovjoolnrig`):**
   - **Privileges & Exposure (`phase35_final_verify.mjs`):** Confirmed `anon` and `PUBLIC` hold zero direct table privileges, `Accept-Profile: private` returns `406 PGRST106`, all protected/internal RPCs reject `anon`, `private.can_create_clinic` stays unexposed on `public` (`404`), and existing authenticated RPCs remain functional.
   - **Account Classification & Recent Auth (`SQL` + `phase35_part2a/2b`):** Confirmed `handle_new_user()` classifies passwordless signups into `private.patient_only_accounts` at insert time and ignores forged role metadata, adding a password afterward still yields `403 MEMBERSHIP_RESTRICTED` on clinic creation & `403` on doctor profile creation, concurrent `enroll_patient_portal_account` + `create_clinic_with_owner` serializes cleanly, live aged GoTrue `grant_type=refresh_token` (`-40m` `amr`) returns `403 REAUTH_REQUIRED` despite fresh `iat`, `recovery`-only/missing `amr`/missing `session_id`/expired/revoked/unverified tokens all reject, and re-authentication restores booking (`200 OK`).
   - **Idempotency Matrix (12/12 PASS):** Verified synthetic Phase 3.4 `v1` staff replay, `v2` staff/walk-in replays, identical online replays, conflicts on demographics/`relationship_label`/source/fee/cross-actor keys, replay after cap, replay after live fee change, replay for both `new_patient` & `existing_link` after clinic & doctor toggles turn off (`200`), and `403 FORBIDDEN` on both `new_patient` & `existing_link` replays after link revocation.
   - **Concurrency & Rollback Parity (`10/10` Races + Atomic Rollback):** Verified all 10 concurrent races (`staff` vs `online`, `online` vs clinic toggle, `online` vs doctor toggle, `online` vs patient archival, `online` vs doctor suspension, `online` vs fee change, `online` vs schedule replacement `[409, 200]`, 3-way identical `online` retries -> 1 booking, 2-way first-time `'self'` `[200, 409]`, cap race `[200, 409 BOOKING_LIMIT_REACHED]`) plus exact pre/post atomic rollback across `patients` (`5 -> 5`), `clinic_patient_counters` (`5 -> 5`), `patient_account_links` (`3 -> 3`), `appointments` (`8 -> 8`), `clinic_appointment_counters` (`8 -> 8`), and `audit_logs` (`31 -> 31`) while persisting failed `rate_limits` (`0 -> 2`).
   - **Launch Controls & Live 429 (`Section 8`):** Verified unknown/disabled/suspended clinics return equivalent empty `[]` results, clinics without explicit `public_booking_*` values omit internal address/phone, `10` distinct random invalid slugs stored `1` fixed-window row (`attempts: 16`) and a `140`-call multi-slug burst across two `60s` windows stored only `2` fixed-window rows (all keyed to constant `'invalid_slug_lookup'`), and both `public_invalid_slug` (`Retry-After: 49`) & `online_appointment_create` (`Retry-After: 50`) returned live HTTP `429 RATE_LIMITED`.
   - **Fresh Database Migration Chain Limitation:** Isolated blank PostgreSQL replay (`supabase db reset` / blank container) was not executed locally to avoid altering the remote database and because local Docker stack replay was not provisioned; verified chronological local-vs-remote `56/56` migration synchronization instead.
3. **Interactive Chrome DevTools & Playwright Browser QA (`375px` / `768px` / `1440px`):**
   - Verified rendered production Next.js server (`next start`, zero console/page errors) across Chrome DevTools MCP + isolated Chromium Playwright contexts for disabled/suspended clinic parity, unauthenticated & cross-user confirmation denial, async doctor-switch protection, passwordless portal isolation, self/family/linked-patient booking, active cap-3 blocking, walk-in creation (`walk_in`), duplicate phone warnings, `Next Open Slot Today`, slot-conflict patient preservation, owner-only online config vs manager/receptionist boundaries, dashboard source stats/filters, doctor contact masking, security headers (`Cache-Control: no-store`, `X-Robots-Tag`, `Referrer-Policy`, `X-Frame-Options`, Report-Only CSP), and recovery flows (`FEE_CHANGED`, `STALE_WRITE`, `SLOT_UNAVAILABLE`, `REAUTH_REQUIRED`, and aborted-response idempotent retry).
   - Verified accessibility (label associations, `Tab` focus indicators, `Escape` drawer/modal dismissal) and regression across Patients, Doctors, Staff, Schedules, and Clinic views after fixing affix-wrapper focus ring/prefix spacing (`globals.css`), fee-change button wrapping (`public-online-booking-view.tsx`), and walk-in doctor select placeholder (`appointment-booking-view.tsx`).
   - Verified `#patient-otp-code` input rendering and `Verify Email Code` validation using an isolated `Send 6-Digit Code` response stub because live inbox OTP delivery remains blocked by external SMTP setup.

---

## 8. Phase 3.6 Patient Self-Service Portal (`/my-appointments`) Extensions

In **Phase 3.6** ([`docs/APPOINTMENT-LIFECYCLE.md`](./APPOINTMENT-LIFECYCLE.md)), verified online patients gained direct lifecycle management alongside their booking confirmation links:
- **Patient Self-Service Portal (`/my-appointments`):** Unauthenticated visitors see a non-enumerating inline Email OTP login prompt (`shouldCreateUser: false` for `"portal"` mode); verified sessions access **Upcoming Scheduled** and **Past & Cancelled** appointments (`get_my_online_appointments`), view sanitized timelines (`"Clinic Staff"` actor masking via `get_my_online_appointment_events`), reschedule within clinic notice windows and per-appointment limits (`reschedule_my_online_appointment` after `REAUTH_REQUIRED` check), cancel eligible bookings (`cancel_my_online_appointment`), and sign out cleanly (`Cache-Control: private, no-store`).
- **Dynamic Clinic Policies & Confirmation Controls:** Clinic owners configure self-cancellation/rescheduling toggles, notice cutoffs, and patient reschedule limits via `/dashboard/clinic` (`update_clinic_appointment_policies`), while `/book/[clinicSlug]/confirmation/[appointmentId]` embeds `OnlineConfirmationActions` (`get_my_online_appointment_lifecycle_details_by_slug`) allowing view/cancel even if a patient record was subsequently archived.

### Explicitly Blocked / Pending Launch Gates (Do NOT Enable `online_booking_launch_enabled = true` Until Cleared)
1. **External Custom SMTP OTP Inbox Verification (`PENDING`):** Live email delivery of 6-digit passwordless OTP codes to real patient inboxes remains blocked pending Resend custom domain DNS verification (`docs/AUTHENTICATION.md`, `docs/SECURITY.md`).
2. **Human Verification & Edge WAF Protection (`PENDING`):** Configure Cloudflare Turnstile (`NEXT_PUBLIC_TURNSTILE_SITE_KEY` + Supabase Auth Captcha) and CDN/WAF burst throttling on `/book/*` SSR HTML requests and email OTP triggers before setting `private.platform_feature_flags.online_booking_launch_enabled = true`.
3. **Leaked-Password Protection & Other Global Production Gates:** `auth_leaked_password_protection` warning, Supabase PITR/backups, Report-Only CSP promotion to enforced CSP, ingress `?token=` log redaction, blank-DB migration replay, privileged multi-session staging tests, and DPDP Act (2023) / ABDM legal retention governance remain preserved from [`docs/SECURITY.md`](./SECURITY.md).
