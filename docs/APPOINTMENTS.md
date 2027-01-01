# Doctor CRM — Phase 3.4 Appointment Management

This document details the database architecture, double-booking exclusion guarantees, monotonic lock ordering, schedule-protection policy (`Interval Containment`), fee-change verification (`FEE_CHANGED`), idempotency hashing, RBAC permissions & PII masking, UI routes & race protection, and live verification results for **Phase 3.4 — Appointment Management** on Supabase project `wlnguubhwjovjoolnrig`.

---

## 1. Architectural Scope & Decisions

- **Evolution Beyond Phase 3.4:** Phases 3.5–3.7 and 4.1 expanded this module incrementally with online & walk-in booking ([`docs/ONLINE-BOOKING.md`](./ONLINE-BOOKING.md)), lifecycle cancellation/rescheduling ([`docs/APPOINTMENT-LIFECYCLE.md`](./APPOINTMENT-LIFECYCLE.md)), clinical consultations ([`docs/CONSULTATIONS.md`](./CONSULTATIONS.md)), and patient check-in, token generation, and manual no-show tracking ([`docs/QUEUE-OPERATIONS.md`](./QUEUE-OPERATIONS.md)).

- **Initial Phase 3.4 Baseline:** Originally launched with authenticated clinic staff booking (`booking_source = 'staff'`, initial `status = 'scheduled'`). Doctors receive strictly read-only own-appointment visibility (`appointments.view_own`) when holding active practitioner eligibility, with patient phone and email masked (`NULL`).
- **No Redundant `confirmed` Status:** Initial booked appointments start directly in `'scheduled'`; future operational status expansion is already modeled in `public.appointment_status` (`scheduled`, `checked_in`, `in_progress`, `completed`, `cancelled`, `no_show`).
- **Dual Conflict Prevention (Practitioner Global + Clinic Patient):**
  1. **Practitioner Cross-Clinic Exclusion (`appointments_practitioner_no_overlap`):** Uses PostgreSQL GiST `EXCLUDE USING gist (doctor_profile_id WITH =, pg_catalog.tstzrange(start_at, end_at, '[)') WITH &&)` across occupying statuses (`scheduled`, `checked_in`, `in_progress`, `completed`) so a doctor practicing across multiple clinics cannot be double-booked across clinics simultaneously.
  2. **Same-Clinic Patient Exclusion (`appointments_patient_no_overlap`):** Uses `EXCLUDE USING gist (clinic_id WITH =, patient_id WITH =, pg_catalog.tstzrange(start_at, end_at, '[)') WITH &&)` across occupying statuses so one clinic patient cannot hold overlapping visits in the same clinic.
- **Interval Containment Policy (`BOOKED_APPOINTMENTS_CONFLICT`):** Rather than freezing doctor schedules or deleting bookings, Phase 3.4 protects active future bookings (`status IN ('scheduled', 'checked_in', 'in_progress') AND end_at > clock_timestamp()`) during schedule edits (`replace_doctor_weekly_schedule`, `replace_doctor_date_schedule`) and slot-duration changes (`update_clinic_doctor_settings`):
  - Existing appointments retain their original booked timestamps and `schedule_version` / fee / duration snapshots even when a compatible schedule update changes the slot grid.
  - Weekly schedule replacements, `full_day_off` overrides, `use_weekly_schedule` restorations, and `custom_windows` overrides succeed only when every active future appointment remains fully contained within effective availability (`interval_start_minute <= apt_start_minute AND (apt_start_minute + appointment_duration_minutes) <= interval_end_minute`).
  - Newly booked appointments follow the updated slot grid; `get_doctor_available_slots` and `create_appointment` exclude any candidate slot that overlaps (`tstzrange &&`) an existing occupying appointment (for example, shifting `09:00` weekly slots to `09:10` custom windows around an existing `09:15–09:30` booking excludes both `09:10–09:25` and `09:25–09:40`).
  - Incompatible schedule changes roll back atomically (`409 BOOKED_APPOINTMENTS_CONFLICT`) without incrementing `clinic_doctors.schedule_version`.
  - Updating `clinic_doctors.appointment_duration` remains blocked (`409 BOOKED_APPOINTMENTS_CONFLICT`) while any active future appointment exists for that clinic doctor.
  - Security-critical clinic/member/doctor suspensions and patient archival remain permitted (`ON DELETE RESTRICT` + preserved appointment rows); `get_clinic_appointments` and `get_clinic_appointment_details` surface `patient_status`, `doctor_status`, and `doctor_member_status` so staff see follow-up banners cleanly.
- **Snapshot Integrity & Mandatory `FEE_CHANGED` Protection (`20261225184735`):** `public.appointments` stores immutable transactional snapshots (`appointment_duration_minutes`, `consultation_fee`, `currency`, `timezone`, `schedule_version`) protected by `guard_appointment_invariants()`. Both PostgreSQL (`public.create_appointment` / `private.create_appointment`) and the web booking UI/validation require an explicit non-null `p_expected_consultation_fee` (`>= 0.00`, including valid `0.00` zero-fee visits); omitting the parameter fails PostgREST lookup (`404 PGRST202`) and passing `NULL` returns `400 VALIDATION_ERROR`. If the live fee differs at confirmation time, PostgreSQL rejects the booking with `409 FEE_CHANGED` carrying the updated fee/duration/revision without allocating an `APT-*` code or audit row, and the UI requires explicit click confirmation (`Accept Updated Fee & Confirm`) before retrying. Canonical request hashes (`private.compute_appointment_request_hash`) include the confirmed 2-decimal fee so identical network retries return the original snapshot even if the clinic fee changes later, while conflicting fee/key reuses fail with `409 IDEMPOTENCY_CONFLICT`.

---

## 2. Database Schema & Migrations

### Applied Phase 3.4 Migrations (`26/26` local & remote synchronized)
1. `20261225104854_phase_3_4_appointment_schema.sql` — added `clinic_doctors_clinic_id_doctor_user_key`, `appointment_status` & `appointment_booking_source` enums, `private.clinic_appointment_counters` (`clinic_appointment_counters_deny_all`), `public.appointments` (composite FKs, immutable check constraints, GiST exclusion constraints, 6 lookup/FK indexes), `guard_appointment_invariants()` & `set_appointments_updated_at` triggers, RLS (`appointments_select_authorized`), Phase 3.4 rate-limit buckets (`appointment_create`, `appointment_list_read`, `appointment_detail_read`, `appointment_summary_read`), `private.next_appointment_code()`, `private.compute_appointment_request_hash()`, and `private.list_doctor_candidate_slots()`.
2. `20261225105531_phase_3_4_schedule_protection_rpcs.sql` — updated `get_doctor_available_slots` (excludes booked occupying appointments via `tstzrange &&` across clinics via shared helper `list_doctor_candidate_slots`), and updated `replace_doctor_weekly_schedule`, `replace_doctor_date_schedule`, and `update_clinic_doctor_settings` with `BOOKED_APPOINTMENTS_CONFLICT` guards, monotonic sorted `clinic_members` locking, `clock_timestamp()` time checks, and `40P01`/`40001` conflict mapping.
3. `20261225105922_phase_3_4_appointment_rpcs.sql` — created `private.rpc_error_response_with_data()` and private/public RPCs (`create_appointment`, `get_clinic_appointments`, `get_clinic_appointment_details`, `get_clinic_appointment_summary`).
4. `20261225111905_phase_3_4_grant_appointment_rpc_exec.sql` — granted `EXECUTE` on the 4 wrapped `private.*` appointment RPC bodies to `authenticated` & `service_role` (supporting `SECURITY INVOKER` delegation alongside existing Phase 2.1 `authenticated` `USAGE` on `private`, while keeping PostgREST exposure strictly limited to `public`).
5. `20261225112033_phase_3_4_fix_fee_changed_btrim.sql` — qualified `pg_catalog.btrim(pg_catalog.to_char(...))` inside `create_appointment`'s `FEE_CHANGED` formatter under `SET search_path = ''`.
6. `20261225184735_phase_3_4_require_fee_confirmation_and_hash.sql` — removed the optional `DEFAULT NULL` on `p_expected_consultation_fee`, rejected explicit `NULL` fees with `400 VALIDATION_ERROR` (preserving valid `0.00` zero-fee visits), and included canonical 2-decimal `expected_consultation_fee` in `private.compute_appointment_request_hash(...)`.

### Key Constraints on `public.appointments`
- **Privileges:** Direct `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` are revoked from `PUBLIC`, `anon`, and `authenticated`. All application access runs via audited/rate-limited RPCs.
- **Composite Foreign Keys:**
  - `(clinic_id, patient_id) REFERENCES public.patients(clinic_id, id) ON DELETE RESTRICT`
  - `(clinic_id, clinic_doctor_id, doctor_profile_id, doctor_user_id) REFERENCES public.clinic_doctors(clinic_id, id, doctor_profile_id, user_id) ON DELETE RESTRICT`
  - `clinic_id -> clinics(id) ON DELETE RESTRICT`, `created_by -> profiles(id) ON DELETE RESTRICT`, `updated_by -> profiles(id) ON DELETE SET NULL`.
- **Counter & Reference (`APT-XXXXXX`):** `private.next_appointment_code(p_clinic_id)` allocates monotonic clinic codes `APT-000001`..`APT-9999999999` (`54000 COUNTER_EXHAUSTED` beyond max); rolled-back/conflicting transactions roll back allocated counter increments cleanly.
- **Immutability Trigger (`guard_appointment_invariants`):** Blocks direct `UPDATE` on core, snapshot, `status`, `version`, `idempotency_key`, `request_hash`, and `created_*` columns (`42501`) until Phase 3.6+ status transition RPCs are introduced.

---

## 3. Lock-Order Matrix & Transaction Safety

All Phase 3.4 booking, schedule-protection, and staff/patient lifecycle RPCs acquire shared/exclusive row locks without lock-order cycles (all lock edges flow strictly downward along `rate_limits` *(leaf)* or `clinics -> clinic_settings -> clinic_members (sorted ASC) -> clinic_doctors -> patients -> doctor_booking advisory -> clinic_appointment_counters -> appointments`):

| RPC / Trigger | Pre-Check Locks / `rate_limits` | Core Business Lock Order |
| :--- | :--- | :--- |
| `create_appointment` | Read-only prechecks -> `private.rate_limits` *(leaf)* | `clinics` (`FOR SHARE`) -> `clinic_settings` (`FOR SHARE`) -> `clinic_members` (`ORDER BY id ASC FOR SHARE`) -> `appointment_idempotency` advisory -> `clinic_doctors` (`FOR SHARE`) -> `patients` (`FOR SHARE`) -> `doctor_booking` advisory -> `clinic_appointment_counters` (`FOR UPDATE` in `next_appointment_code`) -> `appointments` (`INSERT` + GiST + FK) |
| `replace_doctor_weekly_schedule` / `replace_doctor_date_schedule` / `update_clinic_doctor_settings` | Read-only prechecks -> `private.rate_limits` *(leaf)* | `clinics` (`FOR SHARE`) -> `clinic_members` (`ORDER BY id ASC FOR SHARE`) -> `clinic_doctors` (`FOR UPDATE`) -> `doctor_weekly_availability` / `doctor_schedule_exceptions` -> read `appointments` -> `clinic_doctors` `UPDATE` (`guard_clinic_doctor_invariants`) |
| `update_patient_status` | `clinics` (`FOR SHARE`) -> `clinic_members` caller (`FOR SHARE`) -> `rate_limits` *(leaf)* | `patients` (`FOR UPDATE`) -> `audit_logs` `INSERT` |
| `update_clinic_doctor_status` | `clinics` (`FOR SHARE`) -> `clinic_members` owner (`FOR SHARE`) -> `rate_limits` *(leaf)* | `clinic_members` target (`FOR SHARE`) -> `clinic_doctors` (`FOR UPDATE`) -> `audit_logs` `INSERT` |
| `update_clinic_member_role` / `update_clinic_member_status` | `clinics` (`FOR SHARE`) -> `clinic_members` owner (`FOR SHARE`) -> `rate_limits` *(leaf)* | `clinic_owners` advisory -> `clinic_members` target (`FOR UPDATE`) -> `guard_clinic_owner_*` triggers & `sync_clinic_doctor_on_member_change()` -> `clinic_doctors` (`FOR UPDATE`) |
| `guard_appointment_invariants` *(trigger)* | N/A (`BEFORE INSERT/UPDATE ON appointments`) | Validates finite `start_at`/`end_at`, matches `appointment_date` to clinic-local `start_at`, blocks direct updates (`42501`) |

- **Wall-Clock Cutoff After Locks:** `create_appointment` evaluates `pg_catalog.clock_timestamp()` *after* lock acquisition so delayed transactions cannot confirm slots whose start time already passed while waiting.
- **Outer Rate-Limit Persistence:** `private.consume_rate_limit` locks only leaf table `private.rate_limits (bucket, subject)` in the outer transaction block; caught business failures (`400`/`404`/`409`) return structured JSONB errors so PostgreSQL commits the attempt counter while rolling back the inner business subtransaction, whereas unhandled DB/deadlock/infra failures roll back the entire transaction cleanly.

---

## 4. Permission Matrix, Privacy & Rate Limiting

Placeholder `appointments.manage` was replaced in [`apps/web/lib/rbac/permissions.ts`](../apps/web/lib/rbac/permissions.ts) with fine-grained permissions:

| Permission | Owner | Manager | Eligible Doctor | Receptionist | Platform Admin |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `appointments.view` (clinic directory + filters) | ✅ | ✅ | ❌ | ✅ | ❌ |
| `appointments.view_own` (own active assoc. only) | ❌ | ❌ | ✅ *(active assoc.)* | ❌ | ❌ |
| `appointments.create` (`create_appointment`) | ✅ | ✅ | ❌ | ✅ | ❌ |
| `appointments.contact.view` (`phone`/`email`) | ✅ | ✅ | ❌ *(masked `NULL`)* | ✅ | ❌ |

### RPCs & Rate-Limit Buckets
| RPC | Access | Bucket | Limit / Window |
| :--- | :--- | :--- | :--- |
| `create_appointment` | Owner, Manager, Receptionist | `appointment_create` | `60` / `600s` per `clinic:user` |
| `get_clinic_appointments` | Owner, Manager, Receptionist, Own Active Doctor | `appointment_list_read` | `120` / `600s` per `clinic:user` |
| `get_clinic_appointment_details` | Same (`31d` / keyset not needed; audited) | `appointment_detail_read` | `90` / `600s` per `clinic:user` |
| `get_clinic_appointment_summary` | Same | `appointment_summary_read` | `120` / `600s` per `clinic:user` |

### Audit Minimization Rationale
`appointment.created` and `appointment.viewed` entries in `public.audit_logs` store only clinic/actor/patient/doctor UUIDs, `appointment_code`, dates/timestamps, fee/duration/schedule_version snapshots, and role/contact booleans — **zero** patient names, phone numbers, or emails appear in audit metadata. Denied/cross-doctor detail probes return empty `200 []` **without** inserting `appointment.viewed`.

---

## 5. UI Routes, Idempotency & Race Protection

- `/dashboard/appointments`: Directory (`AppointmentsDirectoryView` keyed by `clinic.id` in [`appointments/page.tsx`](../apps/web/app/(protected)/dashboard/appointments/page.tsx)) with 31-day bounded clinic-local date filters, status/doctor/patient client-state filters (**zero patient search terms or PII in URL params or `localStorage`/`sessionStorage`/`indexedDB`**), keyset pagination (`asc (start_at, id)`), archived/inactive operational warning badges, desktop table + stacked `<768px` mobile cards, and doctor contact masking.
- `/dashboard/appointments/new`: Transactional staff booking flow (`AppointmentBookingView`) with preloaded initial slots in SSR (`appointments/new/page.tsx`), debounced `createScopedAsyncCoordinator` patient search & doctor slot loaders, `useUnsavedChangesGuard` dirty-navigation + `beforeunload` modal protection, stable idempotency keys (`resolveBookingIdempotencyKey`) preserved across network retries and rotated on selection change / explicit `FEE_CHANGED` confirmation, duplicate-submit disabled lock, and automatic slot reload on `SLOT_UNAVAILABLE`/`STALE_WRITE`.
- `/dashboard/appointments/[appointmentId]`: Detail view (`AppointmentDetailView`) presenting booked snapshot metadata, patient & doctor summaries, `Masked for doctor role` contact indicator, and archived-patient / restricted-doctor alert banners. Cross-tenant or cross-doctor UUIDs render `AppointmentNotFoundState`.
- **Browser Back/Forward Note:** As in Phase 3.3, Next.js App Router exposes no synchronous cancellation hook for native browser `popstate` transitions without mutating router/history globals, so in-app links/switches/reloads are guarded while browser Back/Forward soft SPA transitions are not intercepted by design.

---

## 6. Final Verification Evidence (`wlnguubhwjovjoolnrig` + Compiled Production UI)

- **Parallel Turbo Quality Gates (`turbo.json` `build.dependsOn = ["^build", "check-types"]`):** Back-to-back uncached `npx turbo run test lint check-types build --force` runs (no `--concurrency=1`) passed `5/5` tasks cleanly with `31/31` unit tests across `13` suites (`0` ESLint errors, `0` TS errors, `0` production build errors), `0` vulnerabilities across `npm audit` and `npm audit --omit=dev`.
- **Database Privilege Verification:** Confirmed `PUBLIC` and `anon` have zero `USAGE` on `private` and zero `EXECUTE` on protected `public.*` / `private.*` RPCs, direct `SELECT`/`INSERT`/`UPDATE`/`DELETE` on `public.appointments` are denied (`401`/`403`), PostgREST refuses `Accept-Profile`/`Content-Profile: private` (`406 PGRST106`), `authenticated` holds `USAGE` on `private` (since Phase 2.1 `20261221231549`) solely for `SECURITY INVOKER` SQL resolution of `private.*` RLS predicates and wrapped RPC bodies (no internal helpers/counters/rate-limit functions granted), and existing onboarding/staff/doctor/patient/schedule wrappers remain functional.
- **Live HTTPS API, Fee, Containment, Concurrency & Edge-Case Verification (`23/23` HTTPS checks + transactional SQL invariants):**
  - Confirmed omitted (`404 PGRST202`) and explicit `NULL` (`400 VALIDATION_ERROR`) fees cannot bypass confirmation; valid `0.00` fee booking succeeds; `409 FEE_CHANGED` rejects stale fees without consuming appointment codes/audit events while keeping rate-limit counts; retries of previously booked fees succeed (`idempotent_replay: true`, preserving original snapshot) even after later live fee updates; conflicting reused fee keys fail (`409 IDEMPOTENCY_CONFLICT`).
  - Confirmed interval containment (`custom_windows` `[09:10, 11:00)` containing `[09:15, 09:30)`) shifts future slots to `09:10, 09:25, 09:40...`, excludes overlapping `[09:10, 09:25)` & `[09:25, 09:40)` from `get_doctor_available_slots`, blocks non-containing weekly/date edits and duration updates (`409 BOOKED_APPOINTMENTS_CONFLICT`) without bumping `schedule_version`.
  - Executed simultaneous HTTPS `Promise.all` races for booking vs patient archival, booking vs doctor suspension, booking vs staff role demotion, booking vs weekly schedule replacement, booking vs date-exception replacement, booking vs duration change, 3-way identical retries & 3-way same-slot distinct keys, and booking vs live fee update — verifying valid serialized outcomes and `1:1` counter/audit parity (`44/44` Alpha, `1/1` Beta, zero skipped codes). Sequential SQL + RPC check verified `403 FORBIDDEN` when a clinic is suspended; privileged dual-connection clinic suspension concurrency and exact-second lock-wait crossing `clock_timestamp()` cutoff remain documented staging limitations (no privileged DB credentials in local env).
  - Verified transactional SQL edge cases on QA fixtures: `APT-999999`, `APT-1000000`, `APT-9999999999`, `54000` / `409 COUNTER_EXHAUSTED`, failed FK insert counter rollback, cross-clinic composite FK rejection (`23503`), `guard_appointment_invariants()` snapshot immutability (`42501`), adjacent `[10:00,10:15)` + `[10:15,10:30)` same-doctor/patient bookings, `infinity`/`-infinity` (`400`), IST `24:00` / `00:00` cross-midnight boundary bookings, per-doctor summary scoping (`clinic` vs `own`), unknown vs cross-tenant ID equivalence (`404 NOT_FOUND` & empty `[]`), and live `appointment_detail_read` HTTP `429` with `Retry-After` response header.
- **Chrome Production Browser QA (`375×812`, `768×1024`, `1440×900` on `next start`):** Verified Manager summary stats (`2` today / `34` 7-day), directory Page 1 (`25` rows) -> Page 2 (`9` rows) without URL PII, immediate `ClinicSwitcher` reset across Alpha/Beta (`34 -> 1`), `Discard and Continue` modal discarding draft, rapid patient/doctor/date switching (`createScopedAsyncCoordinator` preventing stale Zero Fee leak), `FEE_CHANGED` disabled submit + `Accept Updated Fee (₹650) & Confirm` (`APT-000045`), `SLOT_UNAVAILABLE` auto-refresh (`APT-000046`), `STALE_WRITE` `Rev 1 -> Rev 2` recovery, offline `Network Error During Confirmation` safe retry producing single `APT-000047`, and Receptionist booking (`APT-000048`), with `0` page horizontal overflow at `375px`/`768px`/`1440px` (`768px` directory table action column sits in inner horizontal table scroll wrapper cleanly), `0` app JS errors, and `0` HTTP `5xx` (`chrome_devtools/evaluate_script` remains blocked by workspace policy).
- **Database Cleanup & Restoration:** All synthetic `qa34v*` fixtures (`8` users, `2` clinics, `49` QA appointments, `46` QA audit rows, `43` QA rate-limit entries) were removed cleanly; verified non-QA baseline preserved (`auth.users: 2`, `profiles: 2`, `0` missing/orphan profiles, `Tiwari Health Care` clinic/settings/member/doctor/invitations/patients/appointments/audit logs intact, `0` QA users/clinics remaining).

---

## 7. Remaining Pre-Production Blockers (Preserved)

All 7 pre-production blockers tracked in [`docs/SECURITY.md`](./SECURITY.md) plus Phase 3.5 pre-launch public booking controls (`online_booking_launch_enabled = false`, Turnstile captcha, Chrome interactive UI QA) remain open for production readiness (custom SMTP live inbox test, `auth_leaked_password_protection`, enforced CSP promotion after staging soak, Supabase Pro/PITR + isolated encrypted restore test, privileged multi-session staging concurrency test, `/invite/accept?token=` edge log redaction & WAF limits, and DPDP Act 2023 / ABDM legal retention review).

---

## 8. Phase 3.5 Unified Walk-In & Online Channel Extensions

In **Phase 3.5** ([`docs/ONLINE-BOOKING.md`](./ONLINE-BOOKING.md)), the shared booking engine (`private.execute_appointment_booking`) extended `public.appointments` without creating a separate online appointments table:
- **Booking Source & Actor Tracking:** `booking_source` supports `'staff'`, `'walk_in'` (receptionist/manager/owner inline 2-step quick intake + Next Open Slot on `/dashboard/appointments/new`), and `'online'` (self-service OTP confirmation via `create_online_appointment`). `appointments_source_actor_check` enforces `booking_actor_type = 'clinic_staff'` (`online_patient_link_id IS NULL`) for staff/walk-in and `'patient_account'` (`online_patient_link_id IS NOT NULL`) for online bookings.

---

## 9. Phase 3.6 Cancellation, Rescheduling & Event Ledger Extensions

In **Phase 3.6** ([`docs/APPOINTMENT-LIFECYCLE.md`](./APPOINTMENT-LIFECYCLE.md)), `public.appointments` transitioned from the locked booking-only Phase 3.4 constraints to atomic in-place rescheduling and cancellation paired with append-only lifecycle snapshots in `public.appointment_events` and mutation replay tracking in `private.appointment_mutation_idempotency`:
- **Lifecycle Controls:** Active `owner`, `manager`, and `receptionist` roles gain `appointments.cancel`, `appointments.reschedule`, and `appointments.history.view` (`get_clinic_appointments_v2`, `get_clinic_appointment_details_v2`, `get_clinic_appointment_lifecycle_summary`, `get_appointment_history`, `get_reschedule_available_slots`, `cancel_appointment`, `reschedule_appointment`). Active `doctor` practitioners retain strictly read-only own-appointment visibility including lifecycle history (`appointments.history.view`).
- **Pre-Start, Counters & Slot Release:** Scheduled appointments strictly in the future (`start_at > clock_timestamp()`) can be cancelled or rescheduled; cancelled bookings and prior rescheduled slots become immediately available under the GiST exclusion indexes; staff reschedules increment `reschedule_count` without consuming the patient's `patient_reschedule_count` self-service quota.
- **Directory Filtering & Creator Masking:** `/dashboard/appointments` adds the `Booking Source` filter (`p_booking_source`), while `/dashboard/appointments/[appointmentId]` masks online self-service creator metadata as `"Online Self-Service"`.
- **Canonical Hash v2:** Preserves `request_hash_version = 1` on pre-Phase-3.5 records (`APT-000001..000007`) while using `compute_appointment_request_hash_v2` (`request_hash_version = 2`) for Phase 3.5 staff, walk-in, and first-time online payloads.

---

## 10. Phase 3.7 Clinical Consultation Integration

In **Phase 3.7** ([`docs/CONSULTATIONS.md`](./CONSULTATIONS.md)), `appointments` connects cleanly to clinical encounters without weakening staff cancellation/rescheduling guards or leaking clinical PHI:
- **Appointment Status Transitions (`in_progress`, `completed`):** `start_patient_visit` transitions eligible clinic-local today (`appointment_date = clinic_today`) `scheduled`/`checked_in` bookings to `'in_progress'` paired with `'consultation_started'` events; `finalize_patient_visit` transitions `'in_progress'` appointments to `'completed'` paired with `'consultation_completed'` events. Cancellation and rescheduling remain limited exclusively to future `'scheduled'` appointments (`start_at > clock_timestamp()`).
- **Privacy Split on Appointment Details & Dashboard KPIs:** Active assigned doctors open **Start Consultation** / **Resume Consultation** / **View Clinical Record** directly from `/dashboard/appointments/[appointmentId]`, whereas `owner` (non-practicing), `manager`, and `receptionist` roles see only non-PHI operational stubs (`get_appointment_visit_stub` for `scheduled`/`checked_in`/`in_progress`/`completed`, and `get_appointment_queue_stub` / `get_clinic_appointment_queue_stubs` when queue operations are enabled) and operational KPI tiles (`get_clinic_appointment_operational_summary_v2`: `today_scheduled`, `today_checked_in`, `today_in_progress`, `today_completed`, `today_cancelled`, `today_no_show`).

---

## Phase 4.1 Check-In, Queue Token & No-Show Integration

- **Check-In & Token Coupling:** Desk staff (`owner`, `manager`, `receptionist`) check in same-day `scheduled` appointments via `check_in_appointment(...)` from `/dashboard/queue` or `/dashboard/appointments/[appointmentId]`, transitioning `appointments.status -> 'checked_in'`, creating `public.queue_tokens`, and logging `'checked_in'` in both `appointment_events` and `queue_events`.
- **Undo & Cancellation Coupling:** `undo_check_in` reverts same-day pre-visit `checked_in -> scheduled` while permanently retiring the issued token number (`cancelled`). Staff cancellation (`cancel_appointment`) handles both `scheduled` and `checked_in` appointments (including post-`start_at`) cleanly and retires any active pre-consult token.
- **Rescheduling & Patient Portal Guard (P3):** Rescheduling is blocked whenever `status = 'checked_in'` until check-in is undone. In `/my-appointments`, `checked_in` appointments appear under **Active / Upcoming Today**, and patient online cancellation/rescheduling is blocked.
- **Manual Appointment No-Show (P2):** Unchecked-in `scheduled` appointments may be marked `'no_show'` (`mark_appointment_no_show`) only after `end_at <= clock_timestamp()`, writing `appointment_events('marked_no_show')` and releasing the GiST overlap slot. See [`docs/QUEUE-OPERATIONS.md`](./QUEUE-OPERATIONS.md).
