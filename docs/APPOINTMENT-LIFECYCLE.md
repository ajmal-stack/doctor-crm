# Doctor CRM — Phase 3.6 Appointment Cancellation & Rescheduling Lifecycle

This document details the architecture, PostgreSQL schema, append-only event ledger, dynamic clinic policies, RBAC & patient self-service rules, monotonic lock ordering, rate-limit hardening, UI portals, and live verification evidence for **Phase 3.6 — Cancellation & Rescheduling** on Supabase project `wlnguubhwjovjoolnrig`.

---

## 1. Architectural Decisions & State Lifecycle

- **Approach A (In-Place Atomic Update + Append-Only Event Ledger):** Rescheduling updates the existing `public.appointments` row atomically (`version = version + 1`) while recording a permanent snapshot transition inside `public.appointment_events` (`event_type IN ('created', 'rescheduled', 'cancelled')`).
- **Preserved Appointment Identity:** Rescheduling and cancelling never orphan or replace the appointment UUID, clinic reference (`APT-XXXXXX`), patient ID, clinic doctor ID, original `booking_source` (`'staff'`, `'walk_in'`, or `'online'`), original creator (`created_by`), `online_patient_link_id`, or patient confirmation URL (`/book/[clinicSlug]/confirmation/[appointmentId]`).
- **Pre-Start Lifecycle Scope (`scheduled -> scheduled | cancelled`):**
  - Only appointments currently in `'scheduled'` status with `start_at > pg_catalog.clock_timestamp()` can be cancelled or rescheduled.
  - `'cancelled'` is strictly terminal (`INVALID_STATE` on re-cancel or reschedule; `appointments_practitioner_no_overlap` and `appointments_patient_no_overlap` GiST partial exclusion constraints automatically release cancelled/old intervals for immediate re-booking).
  - Rescheduling supports same-doctor date/time changes only (cross-doctor reassignment, check-in, in-progress, completion, and no-show workflows remain deferred to Phase 3.7+).
- **Current Consultation Terms Snapshot + Immutable History:** Rescheduling uses the doctor's active schedule (`schedule_version`), duration (`10|15|20|30` min), and `consultation_fee`. If live fee or duration differs from the confirmed UI terms, PostgreSQL rejects with `HTTP 409 FEE_CHANGED` (`STALE_WRITE` if schedule revision changed) until explicitly acknowledged. Previous time slots, durations, fees, and schedule revisions remain preserved forever inside `public.appointment_events`.
- **Separated Reschedule Counters & Cancellation Invariance:**
  - `reschedule_count` (`0..100` enforced by `appointments_reschedule_fields_check`) tracks total staff + patient reschedules across the appointment's lifetime.
  - `patient_reschedule_count` (`0 <= patient_reschedule_count <= reschedule_count <= 100` enforced by `appointments_reschedule_fields_check`; operationally bounded to `0..5` via `clinic_settings.max_patient_reschedules_per_appointment` and patient self-service RPC enforcement — correcting the earlier `0..10` draft note) tracks **patient self-service reschedules only**. Staff-assisted reschedules never consume the patient's clinic self-service allowance (`max_patient_reschedules_per_appointment`), and cancellations never increment either counter.
- **Online Cap Attribution on Cancellation:** Active online booking caps evaluate `created_by = v_user_id AND booking_source = 'online' AND status = 'scheduled' AND start_at > clock_timestamp()`, ensuring staff reschedules keep the original online creator attribution intact and patient/staff cancellations immediately release cap capacity.

---

## 2. Database Schema, Immutable Ledger & Migrations (`57`–`71`)

Phase 3.6 applied **15 forward-only migrations** (`20261229125557` through `20261229142257`), bringing project `wlnguubhwjovjoolnrig` to **71/71 synchronized migrations**, **15 public tables**, and **7 private tables** (22 RLS-enabled tables total):

1. `20261229125557_phase_3_6_1_lifecycle_schema_and_backfill.sql` — added `appointment_event_type` (`'created' | 'rescheduled' | 'cancelled'`) and `appointment_change_reason` enums; added 5 self-service policy columns + `policy_version` on `clinic_settings`; extended `appointments` with `reschedule_count`, `patient_reschedule_count`, `last_rescheduled_*`, `cancelled_*`; created `public.appointment_events` (RLS enabled, `service_role SELECT` only, `prevent_appointment_event_mutation` trigger blocking all direct writes/deletes except `supabase_auth_admin` FK `SET NULL` cleanup and `postgres` QA maintenance); created `private.appointment_mutation_idempotency` (4-column composite FK `(clinic_id, appointment_id, appointment_event_id, resulting_version)`); backfilled `'created'` event rows for all existing `appointments`.
2. `20261229130655_phase_3_6_2a_guards_rate_limits_and_hash.sql` — updated `guard_appointment_invariants()`, expanded `private.consume_rate_limit()` with 12 Phase 3.6 buckets, and added `private.compute_appointment_mutation_hash(...)`.
3. `20261229131435_phase_3_6_2b_verify_event_fn.sql` — added `private.verify_appointment_event_paired()`.
4. `20261229131626_phase_3_6_2c_booking_created_events.sql` — updated `private.execute_appointment_booking()` to atomically insert `'created'` events in `public.appointment_events`, validate booking replays against the immutable `'created'` fee snapshot, and return lifecycle counters cleanly.
5. `20261229131744_phase_3_6_2d_attach_verify_event_trigger.sql` — attached `DEFERRABLE INITIALLY DEFERRED` constraint trigger `verify_appointment_event_paired` on `public.appointments`.
6. `20261229132104_phase_3_6_3a_cancellation_rpcs.sql` — created `private.execute_appointment_cancellation()`, `cancel_appointment()`, and `cancel_my_online_appointment()`.
7. `20261229132225_phase_3_6_3b_reschedule_rpcs.sql` — created `private.execute_appointment_reschedule()`, `reschedule_appointment()`, and `reschedule_my_online_appointment()`.
8. `20261229132444_phase_3_6_3c_policy_update_rpc.sql` — created owner-only `update_clinic_appointment_policies()`.
9. `20261229133503_phase_3_6_4a_get_appointment_history.sql` — created `get_appointment_history()`.
10. `20261229133528_phase_3_6_4b_get_reschedule_slots.sql` — created `get_reschedule_available_slots()` (excluding the current appointment's own interval cleanly during overlap checks).
11. `20261229133620_phase_3_6_4c_patient_online_appointments_list.sql` — created `get_my_online_appointments()` with keyset pagination (`Upcoming` vs `Past & Cancelled`).
12. `20261229133654_phase_3_6_4d_online_events_and_reschedule_slots.sql` — created `get_my_online_appointment_events()` (masking staff names to `"Clinic Staff"`) and `get_my_online_reschedule_slots()`.
13. `20261229134544_phase_3_6_4e_staff_lifecycle_reads.sql` — added additive `get_clinic_appointment_lifecycle_summary()`, `get_clinic_appointments_v2()` (supporting `cancelled` filter & reschedule counts), and `get_clinic_appointment_details_v2()`.
14. `20261229134703_phase_3_6_4f_online_confirmation_lifecycle_reads.sql` — updated `get_my_online_appointment_details` in-place so archived patients/inactive doctors retain view/cancel capability (while rescheduling remains blocked), and exposed `get_my_online_appointment_lifecycle_details()` + `_by_slug()`.
15. `20261229142257_phase_3_6_5_fix_deferred_event_trigger_security.sql` — switched `private.verify_appointment_event_paired()` from `SECURITY INVOKER` to `SECURITY DEFINER` (`SET search_path = ''`, revoked from `PUBLIC/anon/authenticated/service_role`), resolving commit-time `42501 permission denied for table appointment_events` during PostgREST transactions while keeping client `SELECT` privileges on `public.appointment_events` revoked.

---

## 3. Dynamic Clinic Self-Service Policies & Authorization Matrix

Clinic owners configure self-service rules in `/dashboard/clinic` (`ClinicAppointmentPoliciesCard`, optimistic concurrency via `policy_version`):

- `allow_patient_self_cancellation` (`boolean`, default `true`)
- `allow_patient_self_rescheduling` (`boolean`, default `true`)
- `patient_cancellation_cutoff_minutes` & `patient_reschedule_cutoff_minutes` (`0 | 30 | 60 | 120 | 240 | 360 | 720 | 1440 | 2880` min; default `120` = 2 hours; enforced strictly with `start_at > clock_timestamp()`)
- `max_patient_reschedules_per_appointment` (`0..5`, default `2`)

Policies apply **dynamically** at mutation time (never snapshotted permanently onto existing bookings) and apply only to patient self-service (`patient_account`).

| Capability | Owner | Manager | Eligible Doctor | Receptionist | Verified Patient Owner | Platform Admin |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `update_clinic_appointment_policies` | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `appointments.cancel` (`cancel_appointment`) | ✅ | ✅ | ❌ | ✅ | ❌ *(uses `cancel_my_online_*`)* | ❌ |
| `appointments.reschedule` (`reschedule_appointment`) | ✅ | ✅ | ❌ | ✅ | ❌ *(uses `reschedule_my_online_*`)* | ❌ |
| `appointments.history.view` (`get_appointment_history`) | ✅ *(staff names shown)* | ✅ *(staff names shown)* | ✅ *(own active assoc. only; contact masked)* | ✅ *(staff names shown)* | ❌ *(uses `get_my_online_appointment_events` with `'Clinic Staff'` mask)* | ❌ |
| Online patient cancel / reschedule (`REAUTH_REQUIRED <= 30m`) | ❌ | ❌ | ❌ | ❌ | ✅ *(policy, active link, cutoff & cap)* | ❌ |

---

## 4. Reconciled Concurrency Lock Order, Idempotency & Rate Limits

- **Deployed Lock-Order Matrix (`pg_get_functiondef` Verified):**
  - **Booking / Cancellation / Rescheduling (`execute_appointment_booking`, `execute_appointment_cancellation`, `execute_appointment_reschedule`):**
    `clinics (FOR SHARE)` -> `clinic_settings (FOR SHARE)` -> `clinic_members (sorted ASC FOR SHARE)` -> `appointment_idempotency` / `appointment_mut_idempotency` advisory lock -> `online_cap` advisory lock (keyed on original online `v_peek.created_by` during cancellation!) -> `clinic_doctors (FOR SHARE)` -> `patients (FOR SHARE)` -> `doctor_booking` advisory lock -> `appointments (FOR UPDATE)` -> `doctor_weekly_availability` / `doctor_schedule_exceptions` -> `appointment_events (INSERT)` -> `appointment_idempotency` / `appointment_mutation_idempotency (INSERT)` -> `audit_logs (INSERT)`.
  - **Clinic Policy, Online Settings & Doctor Association (`update_clinic_appointment_policies`, `update_clinic_online_booking_settings`, `associate_doctor_with_clinic`):**
    `clinics (FOR SHARE)` -> `clinic_members (FOR SHARE)` -> `clinic_settings (FOR UPDATE | FOR SHARE)` *(NOTE: these three functions lock `clinic_members FOR SHARE` before `clinic_settings`, whereas the appointment lifecycle engines lock `clinic_settings FOR SHARE` before `clinic_members FOR SHARE`; pairwise `FOR SHARE` commutes and `update_clinic_member_status`/`role` reject owner rows, so no lock inversion occurred in tested races, though formal total-order equivalence across every edge case is NOT claimed without unifying that rank order or multi-session pgbench soak tests)*.
  - **Schedule Replacement (`replace_doctor_weekly_schedule`, `replace_doctor_date_schedule`) & Doctor/Patient/Staff Mutations (`update_clinic_doctor_settings`/`status`, `update_patient`/`status`, `update_clinic_member_role`/`status`):**
    Acquire `clinics (FOR SHARE)` -> `clinic_members (FOR SHARE | FOR UPDATE)` -> `clinic_doctors` / `patients` (`FOR UPDATE`) -> `doctor_booking` advisory lock (before availability deletes/appointment conflict checks) -> target rows.
- **Superseded Idempotent Replays:** Replaying an older `idempotency_key` after subsequent lifecycle updates (`v1` booking or `v2` online booking keys, even after fee/duration changes or reschedule/cancel) returns `200` with `idempotent_replay: true`, `superseded_by_later_changes: true`, distinct `replayed_mutation` snapshot, and current `current_appointment` state; reusing a key with any changed field returns `409 IDEMPOTENCY_CONFLICT`. Revoked account links reject online replay with `403 FORBIDDEN`.
- **Rate-Limit Buckets (Outer Transaction Commits Preserved Across Expected `400/403/409` Errors):**
  - `clinic_policy_write` (`20` / `600s` per `clinic:user`)
  - `appointment_cancel`, `appointment_reschedule` (`60` / `600s` per `clinic:user`)
  - `appointment_history_read`, `appointment_reschedule_slots_read` (`120`–`180` / `600s` per `clinic:user`)
  - `online_appointment_cancel_global`, `online_appointment_reschedule_global` (`30` / `600s` per user — evaluated **before** session/clinic/appointment joins!)
  - `online_appointment_cancel`, `online_appointment_reschedule` (`15` / `600s` per `clinic:user`)
  - `online_appointments_list_read` (`90` / `600s`), `online_events_read` (`120` / `600s`), `online_reschedule_slots_read` (`120` / `600s`)

---

## 5. UI Portals & Components

- **`/my-appointments` (`apps/web/app/my-appointments/page.tsx`, `MyOnlineAppointmentsView`, `PatientInlineOtpCard`):**
  - Serves `Cache-Control: private, no-store, no-cache, max-age=0, must-revalidate` + `noindex, nofollow`.
  - Signed-out state uses `shouldCreateUser: false` non-enumerating Email OTP sign-in (`portalMode: "portal"`).
  - Authenticated state provides **Upcoming Scheduled** vs **Past & Cancelled** keyset-paginated tabs, live self-service policy/remaining-counter cards, inline sanitized lifecycle timelines (`"Clinic Staff"` vs `"You (Online Portal)"`) with automatic refresh when an open timeline is rescheduled/cancelled, confirmation deep links, `Reschedule` / `Cancel` modals with `NETWORK_ERROR` recoverable retry warning (preserving unchanged `idempotencyKey`), inline `REAUTH_REQUIRED` verification dialog, keyed state isolation (`key={verifiedEmail ?? "signed-out"}`) on account switches, and hard `window.location.replace("/my-appointments")` Sign Out purging residual Next.js `__next_f` SSR payloads from `document.body`.
- **Confirmation Page (`/book/[clinicSlug]/confirmation/[appointmentId]`):** Enhanced with keyed `OnlineConfirmationActions`, `Rescheduled Nx` status badges, cancellation summaries, and `"Manage All My Appointments"` navigation.
- **Clinic Dashboard (`/dashboard/appointments`, `/dashboard/appointments/[appointmentId]`, `/dashboard/clinic`):** Added `Cancelled Today` KPI card, `'cancelled'` status filter + reschedule/reason tags, `AppointmentDetailView` staff cancel/reschedule modals (material fee/duration confirmation checkbox plus `NETWORK_ERROR` recovery preserving unchanged `idempotencyKey` and rotating on changed selection) & `AppointmentLifecycleTimeline`, and owner-only `ClinicAppointmentPoliciesCard` protected by `useUnsavedChangesGuard`.

---

## 6. Verification Evidence & Preserved Blockers

### PASS
- **Quality & Supply Chain Gates:** `npx turbo run test lint check-types build --force` passed (`5/5` tasks, **39/39 unit tests across 15 suites**, `0` ESLint errors, `0` TS errors, clean Next.js `16.5.3` production build); `npm audit` and `npm audit --omit=dev` verified `0` vulnerabilities.
- **PostgreSQL Lifecycle Integrity (`wlnguubhwjovjoolnrig`):**
  - Unpaired inserts/updates, forged previous/new timestamps/fees/durations/schedule revisions/versions, invalid `previous_status` or `event_type`, cross-appointment (`23503`) / cross-clinic (`23503`) idempotency FK references, and invalid counters (`patient_reschedule_count > reschedule_count`, `reschedule_count > 100`) all failed cleanly while preserving rows and counters.
  - `authenticated` (`SELECT/INSERT/UPDATE/DELETE/TRUNCATE`) and `service_role` (`UPDATE/TRUNCATE`) on `public.appointment_events` rejected `42501 permission denied`.
  - Inspected `private.verify_appointment_event_paired()` (`SECURITY DEFINER`, `search_path=''`, owner `postgres`, ACL `postgres=X/postgres`) and `7` backfilled `APT-000001..000007` created events (`actor_role = null`, zero fabricated roles).
- **Original Booking Replay & Idempotency:** Verified `v1` (`create_appointment`) & `v2` (`create_online_appointment`) replays after reschedule, cancellation, and doctor fee/duration updates (`200`, `idempotent_replay: true`, `superseded_by_later_changes: true`, returning current appointment state with `1` `created` event and `<= 1` created audit), `409 IDEMPOTENCY_CONFLICT` on modified payload, and `403 FORBIDDEN` on revoked online account links.
- **Post-Commit Response Drop Simulation (`verify_final_qa.mjs` via Playwright):** Using `route.fetch()` (asserting `HTTP 200` server commit) + `route.abort("failed")` on `Confirm Reschedule` and `Confirm Cancellation`, verified the UI retained the unchanged `idempotencyKey`, displayed recoverable `NETWORK_ERROR` warnings, succeeded cleanly on identical retry with exactly `1` DB increment (`version = 2`, `events = 2`, `1` audit row, `1` idempotency row), and rotated keys safely (`409 STALE_WRITE`) when selecting a different slot after ambiguous failure.
- **API & `Promise.all` Concurrency Verification (`60` assertions):** Executed `10/10` parallel HTTPS races (`cancel` vs `resched`, `resched` vs new book, `resched` vs archival, `resched` vs doctor suspension, `resched` vs date/weekly schedule replacements, `resched` vs fee update, patient `cancel` vs policy update, `T1 <-> T2` slot swap with `0` deadlocks, `1/1` online cap vs staff cancel), plus separated `2` staff + `2` patient reschedules -> `409 RESCHEDULE_LIMIT_REACHED` while staff #5 succeeded (`rc=5, prc=2`), archived/inactive cancel allowance, `today_cancelled` clinic-local accuracy (`0` on future cancel -> `1` on today cancel), masked doctor history (`Clinic Staff`), `404 PGRST202` on arbitrary `p_exclude_appointment_id`, and aged `-45m` `amr` session -> `403 REAUTH_REQUIRED`.
- **Interactive Chrome E2E Across All 5 Roles (`16/16` assertions at `375×812`, `768×1024`, `1440×900`):** Verified `private, no-store` + CSP headers, logged-out portal mobile OTP card, owner policies + unsaved guard, manager read-only policy + reschedule timeline `(Manager)`, receptionist `Cancelled Today` `0 -> 1` + `FEE_CHANGED` checkbox + `SLOT_UNAVAILABLE` + `STALE_WRITE` + mobile skip-link/drawer `Escape`, doctor read-only contact masking & cross-doctor isolation, patient `/my-appointments` `2/2` reschedule disablement + confirmation page mobile check + hard-reload Sign Out purging `APT-000042` from `body.textContent` + back navigation + account-switch isolation + revoked-session teardown back to OTP card (`0` console, page, or `5xx` errors; `0` horizontal overflow).
- **Database Cleanup & Advisors:** Deleted all synthetic `qa36final*` users (`9`), clinics (`2`), QA appointments/events/idempotency/rate limits, restoring exact baseline (`auth.users: 2`, `profiles: 2`, `missing_profiles: 0`, `orphan_profiles: 0`, `clinics: 1` `tiwari-health-care`, `patients: 6`, `appointments: 7`, `appointment_events: 7`, `audit_logs: 33`, `online_booking_qa_clinics: 0`, `appointment_mutation_idempotency: 0`, `rate_limits: 0`, `online_booking_launch_enabled: false`, `unindexed_fks: []`, `rls_disabled_tables: []`, `71/71` migrations synced). Performance Advisor reported `0` warnings (`6` `INFO` unused lookup indexes).

### LIMITED
- **Multi-Session PostgreSQL Concurrency:** Verified via parallel HTTPS `Promise.all` (`2`–`3` workers) and interleaved HTTP+SQL rather than native `pgbench` / explicit two-session transaction lock-hold harnesses (`Race #11` `200` reschedule committed `0.95s` before SQL account-link revocation and subsequent online reschedule rejected `403 FORBIDDEN`). Formal multi-session contention and lock-order equivalence across `clinic_settings`/`clinic_members` require staging load/soak tests.
- **`supabase_auth_admin` Actor Deletion Simulation:** Verified `DELETE FROM auth.users` preserves immutable `appointment_events` fields and roles while nullifying `actor_id`, `updated_by`, and `cancelled_by` via `ON DELETE SET NULL`; executed as `postgres` under MCP because `SET LOCAL ROLE supabase_auth_admin` returned `42501 permission denied`.
- **Fresh Blank-DB Migration Chain Replay:** All `71` migrations match locally and remotely; full clean-slate replay from migration `0` was not run against an isolated throwaway Postgres instance (remote reset disallowed).
- **>30-Minute `amr` Expiry in Live Chrome UI:** Verified via live SQL `-45m` `amr` session RPC test (`403 REAUTH_REQUIRED`), whereas live Chrome UI tested GoTrue session revocation tearing down cleanly to `<PatientInlineOtpCard>`.

### BLOCKED
- **Custom SMTP Live OTP Inbox Delivery & `auth_leaked_password_protection`:** External inbox OTP email delivery remains unverified until SMTP production verification completes, and Supabase Security Advisor reports `auth_leaked_password_protection` (`WARN`, Auth configuration) requiring Supabase Dashboard enablement.

### Preserved Pre-Production Blockers
All launch & security blockers documented in [`docs/SECURITY.md`](./SECURITY.md) and [`docs/ONLINE-BOOKING.md`](./ONLINE-BOOKING.md) (`online_booking_launch_enabled = false`, custom SMTP live inbox delivery, Turnstile + WAF throttling, `auth_leaked_password_protection`, CSP enforcement soak, Pro/PITR + isolated encrypted restore test, privileged multi-session staging tests, `?token=` log scrubbing, and DPDP/ABDM review) remain intact.
