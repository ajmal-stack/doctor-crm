# Doctor CRM — Phase 4.1 Queue Operations, Check-In & Token Architecture

This document covers the architecture, database invariants, RBAC boundaries, lock ordering, launch gating, offline compatibility contract, printable token slip contract, and deferred Phase 4.2–5 scope for **Phase 4.1 — Patient Check-In & Token Generation**.

---

## 1. Product Decisions & MVP Boundaries (Phase 4.1)

| Code | Decision / Policy | Phase 4.1 Enforcement |
| :--- | :--- | :--- |
| **D1** | **Clinic-wide daily sequential token numbers (`001`–`999999`), independent per-doctor queues** | `private.clinic_queue_counters` keys by `(clinic_id, 'clinic', counter_date)` in `Asia/Kolkata`, allocating strictly increasing integers mapped via `LPAD(n::text, GREATEST(3, LENGTH(n::text)), '0')`. `clinic_queues` maintains one queue row per `clinic_doctor_id`. |
| **D2** | **Default-disabled queue launch gate + isolated QA allowlist** | `private.platform_feature_flags` stores `queue_operations_launch_enabled = false`. `private.queue_qa_clinics` permits isolated synthetic QA clinics only; production clinics (including `Tiwari Health Care`) remain disabled globally. |
| **D3** | **First-come check-in order (`check_in_order`)** | Enforced by `clinic_queues_mvp_ordering_check (ordering_policy = 'check_in_order')`; `priority_tier` defaults to `0` (`effective_waiting_at = checked_in_at`). |
| **D4** | **Requeued tokens retain original number at end of normal waiting queue** | Enum/schema slots (`effective_waiting_at`, `requeued_at`, `queue_events.event_type = 'requeued'`) are reserved; active dispatch controls remain deferred to Phase 4.3. |
| **D5** | **Same-day undo check-in before consultation** | `undo_check_in(...)` transitions pre-visit `waiting | skipped | called -> cancelled` on `queue_tokens` and reverts `appointments.status` (`checked_in -> scheduled`). The original `token_number` / `token_display` stays permanently occupied (`queue_tokens_daily_number_key` covers all statuses including `'cancelled'`) and cannot be reused. |
| **D6** | **Early and late arrivals on the appointment's clinic-local date** | `check_in_appointment(...)` permits check-in whenever `appointment.appointment_date = (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date`; past-date and future-date appointments are rejected (`409 INVALID_STATE`). |
| **D7** | **Manual audited closure of previous-day unstarted tokens** | `close_stale_queue_tokens(...)` (active `owner` or `manager` only) closes unstarted `queue_date < clinic_today` tokens (`waiting`, `called`, `skipped`, `visit_id IS NULL`) to `no_show` + synchronizes appointments, while **never closing `in_consultation` tokens**. |
| **D8** | **Archived patients cannot newly check in** | `check_in_appointment` locks `patients FOR SHARE` and rejects non-`active` patients (`409 INVALID_STATE`). Already-started consultations follow Phase 3.7 completion policies. |
| **P1** | **Defer queue dispatch controls to Phase 4.3** | No non-functional `Call`, `Call Next`, `Skip`, `Recall`, `Requeue`, or priority mutation RPCs or UI buttons exist in Phase 4.1. |
| **P2** | **Manual appointment no-show after scheduled end time** | `mark_appointment_no_show(...)` marks unchecked-in `scheduled` appointments as `no_show` strictly when `end_at <= clock_timestamp()`. Checked-in tokens use `mark_token_no_show(...)`. |
| **P3** | **Patient portal visibility & lock after check-in** | `checked_in` appointments remain under **Active / Upcoming** on `/my-appointments`, displaying an explanatory badge; online patient cancel and reschedule are blocked server-side and hidden/disabled in the portal once checked in. |

---

## 2. Database Tables, Enums & Sequencing Contract

### 2.1 Enums Added / Extended (`20270101092744_phase_4_1a_queue_enums.sql`)
- `public.appointment_event_type`: extended with `'checked_in'`, `'check_in_cancelled'`, `'marked_no_show'`.
- `public.queue_token_status`: `'waiting'`, `'called'`, `'skipped'`, `'in_consultation'`, `'completed'`, `'cancelled'`, `'no_show'`.
- `public.queue_event_type`: `'checked_in'`, `'called'`, `'skipped'`, `'requeued'`, `'priority_adjusted'`, `'consultation_started'`, `'completed'`, `'cancelled'`, `'marked_no_show'`.
- `public.queue_priority_reason`: `'urgent_clinical'`, `'senior_or_mobility'`, `'pediatric_infant'`, `'returning_after_skip'`, `'operational_adjustment'`.

### 2.2 Schema Summary (Total 39 RLS-Enabled Database Tables)
1. **`public.clinic_queues`**: Persistent queue head per `(clinic_id, clinic_doctor_id)` referencing `clinic_doctors(clinic_id, id, doctor_profile_id, user_id)` (`ON DELETE RESTRICT`). Tracks `queue_code`, `display_name`, `room_label`, `is_accepting_checkins`, `is_active`, `ordering_policy = 'check_in_order'`, `config_version`, `token_event_seq`, and `snapshot_version`.
2. **`public.queue_tokens`**: Daily token instance linking `clinic_queues` (5-column composite FK), `appointments` (6-column composite FK), and optionally `patient_visits` via a strict **7-column composite FK** (`queue_tokens_visit_composite_fkey`: `(clinic_id, visit_id, appointment_id, patient_id, clinic_doctor_id, doctor_profile_id, doctor_user_id)`). Enforces clinic-wide daily uniqueness (`UNIQUE (clinic_id, token_scope_key, token_namespace, queue_date, token_number)` and canonical `token_display`), single non-cancelled token per appointment (`queue_tokens_one_non_cancelled_per_appt_idx`), immutable identity/number (`guard_queue_token_invariants`), and deferred OLD/NEW ledger pairing (`verify_queue_token_event_paired`).
3. **`public.queue_events`**: Append-only per-token/per-queue event stream recording `queue_seq` (strictly contiguous `1..N` across token events), `queue_snapshot_version`, `token_version` (`1..N` contiguous), `previous_*`/`new_*` snapshots, `actor_id`, `actor_role`, `mutation_idempotency_key`, `authority_epoch`, and `origin_device_id`. Protected by `prevent_queue_event_mutation` (`BEFORE UPDATE OR DELETE`, preserving FK `actor_id = NULL` cleanup while forbidding all other mutations) and `prevent_queue_event_truncate` (`BEFORE TRUNCATE`).
4. **`private.clinic_queue_counters`**: PK `(clinic_id, scope_key, counter_date)`, bounded `last_number BETWEEN 0 AND 999999`. Raises SQLSTATE `54000` on exhaustion without wrapping or reusing numbers.
5. **`private.queue_mutation_idempotency`**: Deduplicates `check_in`, `undo_check_in`, `no_show`, and related queue operations by `(clinic_id, idempotency_key)` with a 4-column FK to `public.queue_events` and bounded `response_snapshot <= 4096` bytes.
6. **`private.queue_qa_clinics`**: Isolated QA allowlist (`clinic_id PK`). All 6 tables have RLS enabled (`*_deny_all`) and zero direct `PUBLIC`, `anon`, or `authenticated` grants.

### 2.3 Bounded Queue Operations & Cloud-Only Provenance Hardening (`20270101105816_phase_4_1h_bounded_ops_and_provenance.sql`)
- **`get_clinic_queue_board`**: Enforces explicit pagination bounds (`p_token_limit` & `p_eligible_limit` in `1..200`, default `100`; offsets in `0..10000`, default `0`) with deterministic `id ASC` tie-breakers, returning a full `pagination` metadata object (`tokens_total_count`, `tokens_has_more`, `eligible_total_count`, `eligible_has_more`, `past_due_no_show_total_count`, `past_due_no_show_has_more`) so large queues are never silently truncated.
- **`close_stale_queue_tokens`**: Enforces bounded chronological batches (`p_batch_limit` in `1..100`, default `50`) acquiring locks per batch in canonical Rank `4b -> 7b -> 8b -> 8c` order, returning `closed_count`, `processed_count`, `skipped_count`, `remaining_count`, `has_more`, `batch_limit`, and `open_in_consultation_count`, with SHA-256 request-hash validation including `queue_id` and `batch_limit`.
- **Offline Provenance Guard**: Both `check_in_appointment` and `guard_queue_token_invariants()` enforce cloud-only Phase 4.1 rules (`origin_device_id IS NULL` — any non-null client `p_origin_device_id` is rejected with `403 FORBIDDEN`; `authority_epoch = 1`, `token_namespace = 'primary'`, `token_scope_key = 'clinic'`), while `p_client_reference_id` is hashed and stored strictly as untrusted client correlation metadata.

### 2.3 Contiguous Event Sequence vs. Snapshot Version Contract
- `clinic_queues.token_event_seq` increments **strictly and contiguously (`+1`) only when inserting a `public.queue_events` row** (`1, 2, 3, ...`, unique per `(clinic_id, queue_id, queue_seq)`).
- `clinic_queues.snapshot_version` (`CHECK (snapshot_version >= token_event_seq)`) increments (`+1`) on **both** token transitions and `update_clinic_queue_settings(...)` configuration edits (`config_version + 1`), ensuring future Phase 4.2 Realtime subscribers detect room-label, pause, or active-status changes immediately without creating sequence gaps in `queue_events`.

---

## 3. Integrated State-Transition Matrix

| Transition / RPC | `appointments.status` | `queue_tokens.status` | `patient_visits.status` | Authorized Roles | Key Validation & Ledger Effects |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`check_in_appointment`** | `scheduled -> checked_in` | `NULL -> waiting` | *none* | `owner`, `manager`, `receptionist` | Active patient & practitioner, `appointment_date = clinic_today`, active non-paused queue; allocates counter, inserts token + `queue_events('checked_in')` + `appointment_events('checked_in')` + `audit_logs`. |
| **`undo_check_in`** | `checked_in -> scheduled` | `waiting \| called \| skipped -> cancelled` | *none* (`visit_id IS NULL`) | `owner`, `manager`, `receptionist` | Same clinic-local day only; permanently retires `token_number`; writes `queue_events('cancelled')` + `appointment_events('check_in_cancelled')`. |
| **`mark_token_no_show`** | `checked_in -> no_show` | `waiting \| called \| skipped -> no_show` | *none* (`visit_id IS NULL`) | `owner`, `manager`, `receptionist` (plus active treating `doctor` on `called` in 4.3) | Releases GiST overlap exclusion slot; writes `queue_events('marked_no_show')` + `appointment_events('marked_no_show')`. |
| **`mark_appointment_no_show`** | `scheduled -> no_show` | *none* | *none* | `owner`, `manager`, `receptionist` | Rejects if `end_at > clock_timestamp()` (`P2`); releases GiST slot; writes `appointment_events('marked_no_show')`. |
| **`close_stale_queue_tokens`** | `checked_in -> no_show` | `waiting \| called \| skipped -> no_show` | *none* (`visit_id IS NULL`) | `owner`, `manager` | Targets only `queue_date < clinic_today` with `visit_id IS NULL`; preserves `in_consultation` tokens untouched and reports `open_in_consultation_count`. |
| **`cancel_appointment`** | `scheduled \| checked_in -> cancelled` | Active pre-consult token -> `cancelled` | *none* | Staff (`scheduled \| checked_in`, even post-`start_at`); Patient online **blocked once `checked_in`** | Atomically cancels active pre-consult token (`queue_events('cancelled')`) and logs `appointment_events('cancelled')`. |
| **`reschedule_appointment`** | `scheduled -> scheduled` | *must have none* | *none* | Staff / Patient | **Blocked whenever `status = 'checked_in'`** (`409 INVALID_STATE`: undo check-in first). |
| **`start_patient_visit`** | `scheduled \| checked_in -> in_progress` | `waiting \| called \| skipped -> in_consultation` *(when checked in)* | `NULL -> draft` | Active treating `doctor` / practicing `owner` | Sets 7-column `visit_id` & `consultation_started_at`, logs `queue_events('consultation_started')`; direct `scheduled -> in_progress` without token remains valid. |
| **`finalize_patient_visit`** | `in_progress -> completed` | `in_consultation -> completed` *(when token linked)* | `draft -> finalized` | Original active treating `doctor` / practicing `owner` | Completes linked token independently of `queue_operations_launch_enabled` so open consultations never strand if the queue gate is disabled. |

---

## 4. Permissions Matrix (`apps/web/lib/rbac/permissions.ts` & DB RPCs)

| Permission | Owner | Manager | Receptionist | Doctor *(Active Practitioner)* | Patient Portal | Platform Admin |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `queues.view` (clinic board + all doctors + eligible check-ins) | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| `queues.view_own` (own doctor queue read-only, phone/email masked) | ❌*(uses `queues.view`)* | ❌*(uses `queues.view`)* | ❌ | ✅ | ❌ | ❌ |
| `queues.checkin` (`check_in_appointment`) | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| `queues.undo_checkin` (`undo_check_in`) | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |
| `queues.no_show` (`mark_token_no_show`, `mark_appointment_no_show`) | ✅ | ✅ | ✅ | ❌*(future 4.3 `called`)* | ❌ | ❌ |
| `queues.settings.manage` (`update_clinic_queue_settings`) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `queues.stale.close` (`close_stale_queue_tokens`) | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `queues.slip.print` (`get_queue_token_slip`) | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ |

> **Clinical Scope Guard:** Both `doctors` and `platform_admins` are denied clinic-wide reception desk actions; `doctor` role requires `private.is_active_clinic_practitioner(clinic_id, user_id)` (`clinic_doctors.status = 'active'`) and can only view tokens/queues assigned to their own `clinic_doctor_id` with patient phone/contact masked (`null`).

---

## 5. Canonical Lock-Order Matrix (Deadlock Prevention)

Every multi-table Phase 3 & Phase 4.1 transaction acquires locks strictly in ascending canonical order:

| Rank | Resource / Lock | Acquisition Mode |
| :---: | :--- | :--- |
| **1** | `public.clinics` (`id = p_clinic_id`) | `FOR SHARE` |
| **2** | `public.clinic_settings` (`clinic_id = p_clinic_id`) | `FOR SHARE` |
| **3** | `public.clinic_members` (ordered ascending by `cm.id`) | `FOR SHARE` |
| **4a** | Cross-ledger idempotency: `pg_advisory_xact_lock(hashtext('clinic_mut_idem:' \|\| clinic_id), hashtext(idempotency_key))` | Advisory xact lock |
| **4b** | Per-queue dispatch serialization: `pg_advisory_xact_lock(hashtext('queue_dispatch:' \|\| clinic_id), hashtext(queue_id))` *(ascending `queue_id` if multi-queue)* | Advisory xact lock |
| **5** | `public.clinic_doctors` & `public.doctor_profiles` | `FOR SHARE` |
| **6** | `public.patients` | `FOR SHARE` |
| **7a** | Practitioner schedule/booking overlap lock: `pg_advisory_xact_lock(hashtext('doctor_booking'), hashtext(doctor_profile_id))` | Advisory xact lock |
| **7b** | `public.appointments` (ordered ascending by `id` if batch) | `FOR UPDATE` |
| **7c** | `public.patient_visits`, `visit_prescriptions`, `clinic_visit_counters` (clinical RPCs) | `FOR UPDATE` |
| **8a** | Appointment row mutation (`UPDATE public.appointments ...`) | Row X-lock |
| **8b** | `public.clinic_queues` (ordered ascending by `id` if batch) | `FOR UPDATE` |
| **8c** | `public.queue_tokens` (ordered ascending by `id` if batch) | `FOR UPDATE` |
| **9** | `private.clinic_queue_counters` (`allocate_next_queue_token`) | `INSERT ... ON CONFLICT DO UPDATE ... FOR UPDATE` |
| **10** | Event ledger inserts (`appointment_events`, `queue_events`) & idempotency (`queue_mutation_idempotency`) | Append-only inserts |
| **11** | `public.audit_logs` | Append-only insert |

---

## 6. Idempotency & Rate-Limit Behavior

### Cross-Ledger Idempotency
- Every mutating queue, appointment, and clinical RPC acquires the shared advisory lock `clinic_mut_idem:<clinic_id>` + `<idempotency_key>` at **Rank 4a**.
- `private.assert_no_cross_ledger_idempotency_conflict(...)` inspects `private.appointment_mutation_idempotency`, `private.visit_mutation_idempotency`, `private.queue_mutation_idempotency`, and `audit_logs (action = 'queue.stale_tokens_closed')` so reusing any `idempotency_key` across operations (e.g., check-in vs. appointment cancel, reschedule, start visit, undo, or no-show) fails atomically with HTTP `409 IDEMPOTENCY_CONFLICT`.
- Canonical SHA-256 request digests (`private.compute_queue_mutation_hash`) reject payload tampering (`409 IDEMPOTENCY_CONFLICT`).
- **Authorized Replay:** Caller authentication, session validity (`auth.sessions`), clinic status, caller role/permission, and queue launch gate are **always re-verified before returning cached replay payloads**.
- **Safe Replay After Later Changes:** Replay returns cached confirmation plus live current token/appointment status and `superseded_by_later_changes: boolean` (`version !== idem.resulting_version`), so replaying a dropped-socket `check_in` after a later `undo_check_in` returns an informative historical replay without resurrecting the cancelled token or issuing a duplicate.
- **UI Handling:** `QueueWorkspaceView` and `queue-action-modals.tsx` cache the generated UUID + request signature per failed attempt until an authoritative terminal server result or explicit board refresh supersedes it, preventing duplicate allocation on network timeouts.

### Persistent Rate Limits (PostgreSQL Outer Tx + Inner Savepoint)
- Every rate-limit counter runs in the outer database transaction; expected business errors (stale versions, pause state, invalid state) are caught inside an inner `BEGIN ... EXCEPTION` **savepoint** subtransaction returning structured JSON envelopes (`{ ok, status, code, message, retry_after_seconds, data }`) so rate-limit increments persist even when the business subtransaction rolls back cleanly. Unexpected SQL failures (`54000` exhaustion, deadlocks, infrastructure errors) roll back the entire transaction including the counter.
- Added buckets: `queue_checkin` (`120 / 600s`), `queue_lifecycle_write` (`60 / 600s`), `appointment_no_show` (`60 / 600s`), `queue_bulk_close` (`20 / 600s`), `queue_settings_write` (`30 / 600s`), `queue_board_read` (`180 / 600s`), `queue_slip_read` (`120 / 600s`) keyed by `<clinic_id>:<auth.uid()>`.

---

## 7. Queue Launch Gate Restrictions & Gate-Revocation Semantics

- `private.platform_feature_flags` initializes `queue_operations_launch_enabled = false`.
- Clinics gain access only when the global flag is `true` **or** the clinic UUID is explicitly registered in `private.queue_qa_clinics` (privileged maintenance only; zero UI or owner self-service toggle).
- **Anti-Enumeration:** Unauthenticated callers, invalid sessions, revoked staff sessions, or non-members receive SQLSTATE `42501` / `403 FORBIDDEN` (`You are not authorized...`) **before** revealing whether a clinic is enabled or disabled (`private.check_queue_launch_gate`).
- **Explicit Gate-Revocation Behavior:**
  1. New check-ins, undo check-ins, token no-show, stale closure, queue settings, queue board reads, and slip prints return `403 FEATURE_DISABLED`.
  2. Existing `queue_tokens` and `queue_events` rows remain completely intact and unmodified.
  3. Authorized appointment cancellation (`cancel_appointment`) and consultation start/finalization (`start_patient_visit`, `finalize_patient_visit`) continue working cleanly, ensuring already-started consultations **never strand** if the queue feature gate is disabled.
  4. Clinical consultations remain independently governed by `clinical_consultations_launch_enabled`.

---

## 8. Printable Token Slip Contract (`/dashboard/queue/tokens/[tokenId]/slip`)

- **Allowed Fields Only (Waiting-Area Privacy Minimization):** Clinic name, prominent sequential Token number (`#001`), Doctor name (`doctor_professional_name`), Room label (when configured), clinic-local Date (`Asia/Kolkata`), and Check-in time (`hh:mm A`).
- **Excluded Identifiers & PII:** Patient name, patient code (`PAT-*`), appointment reference (`APT-*`), appointment timestamp, clinic address/city/state/phone, doctor specialization, phone numbers, email, DOB, diagnoses, vitals, and clinical notes are excluded at both the SQL (`get_queue_token_slip`) and UI (`PrintableTokenSlipView`) layers.
- **Thermal & A4 Print Support:** Layout selector supports **58mm thermal**, **80mm thermal**, and **A4 / standard browser print** with dedicated `@media print` sizing rules (`PrintableTokenSlipView` avoids bare `<header>` inside the printable card so global `@media print { aside, header, nav { display: none } }` preserves clinic branding). Print layout formatting was verified via Chromium `@media print` emulation (`58mm`, `80mm`, `A4`), while physical thermal POS printer hardware driver output remains unverified locally.
- **No Counter Side Effects & Security:** Viewing or reprinting calls read-only `get_queue_token_slip` (zero token allocation, logs `queue.slip_viewed`); response carries `Cache-Control: private, no-store...`, `X-Robots-Tag: noindex, nofollow, noarchive`, and `Referrer-Policy: no-referrer`, restricted strictly to `owner`, `manager`, and `receptionist`.

---

## 9. Offline Readiness Contract (Phase 5 Deferred Architecture)

Phase 4.1 implements **zero** offline device software, local SQLite servers, Socket.IO gateways, or cloud sync pipelines, but reserves compatible column primitives and binds all future Phase 5 design to these strict rules:

1. **Authority Model & Fenced Sync Ledger:** When offline mode is enabled for a clinic in Phase 5, the clinic's local LAN server acts as exclusive local token allocator on SQLite WAL over Socket.IO. `authority_epoch` fences cloud ingestion from superseded servers, **without assuming an offline server stops issuing locally** — stale-authority tokens or events uploaded later MUST be preserved in a dedicated future reconciliation ledger and flagged for staff resolution rather than silently discarded or blindly overriding newer cloud state.
2. **Namespace-Isolated Counter Takeover:** `'primary'` (`token_namespace = 'primary'`) is mandatory in Phase 4.1 (`queue_tokens_mvp_namespace_check`). Emergency cloud failover uses distinct, strictly **non-reusable** namespaces (e.g., `cloud_r2` -> `C2-001`) with namespace-scoped uniqueness `(clinic_id, token_scope_key, token_namespace, queue_date, token_number)` and immutable prefixed displays so numbers never collide across failover split-brains.
3. **Counter Exhaustion Guard:** Per-day sequence stops at `999999` (`54000` error) — counters never wrap to `001` or reuse cancelled/retired numbers.
4. **Device Revocation & Bounded Offline Lease:** Connected cloud revocations take immediate effect (`401/403`); disconnected LAN devices fail closed once their bounded offline authorization lease expires.
5. **Reschedule Detection & Safe Walk-In Sync:** `'rescheduled'` is NOT an `appointment_status` — local servers must detect reschedules via `appointments.version` + `appointment_events`. Unknown walk-in patients captured offline must never silently match or auto-create `public.patients` rows without explicit clerk reconciliation.
6. **LAN Transport & Clock Guardrails:** Requires clinic-local TLS/HTTPS, per-device mTLS/JWT authentication, monotonic clock rollback detection, and deterministic local gateway failover/recovery.

### Remaining Phase 5 Decisions
- Offline lease TTL & maximum un-synced operational window before read-only fallback.
- Conflict reconciliation UI & supervisor approval policy for concurrent offline check-in vs. cloud cancellation/rescheduling.
- Automated hardware provisioning/rotation UX for clinic local gateway certificates and receipt printer bridges (`ESC/POS` / WebPrint vs. browser `@media print`).

---

## 10. Deferred Scope & Known Production Blockers

- **Deferred Clinical Queue Scope:** Phase 4.2 Realtime updates (`snapshot_version` subscriptions), Phase 4.3 doctor/desk dispatch actions (`call_token`, `call_next_token` requiring `expected_snapshot_version` and single-active-dispatch guarantees, `skip_token`, `requeue_skipped_token`, `adjust_token_priority`), and Phase 4.4 waiting-area TV display (`/display/*`, strictly scrubbed of patient PII/PHI) remain disabled/unimplemented.
- **Known Production Blockers:**
  1. End-to-end external SMTP inbox delivery testing remains pending domain DNS/mailbox verification.
  2. Supabase Auth **Leaked Password Protection** advisor warning remains open (requires Pro plan).
  3. All global rollout switches (`online_booking_launch_enabled`, `clinical_consultations_launch_enabled`, `queue_operations_launch_enabled`) remain `false` for controlled pre-production gating.
  4. Physical thermal POS receipt printer hardware testing was not executed; only browser `@media print` preview (`58mm`, `80mm`, `A4`) was verified.

---

## 11. Final Verification Evidence Matrix (Phase 4.1)

| Verification Area | Scenarios Verified | Result Summary | Status |
| :--- | :--- | :--- | :--- |
| **TypeScript Unit & Validation Suite** | 18 suites, 52 automated tests including Phase 4.1 RBAC, offline `originDeviceId` rejection, bounded board pagination (`1..200`, `0..10000`), bounded stale closure (`1..100`), P3 eligibility, slip layout limits | `52 / 52` passing via `npx turbo run test` | `PASS` |
| **Database Schema, Constraints & Triggers** | Auto-queues for existing (`Tiwari Health Care`) and newly associated doctors; 7-col `queue_tokens_visit_composite_fkey` across 2 appointments of same patient & doctor (`23503`); counter rollback; counter `999999` exhaustion (`54000`); non-reuse of retired numbers (`23505`); `snapshot_version` vs contiguous `token_event_seq`; offline guard (`authority_epoch=1`, `origin_device_id IS NULL`, `primary` namespace); immutable `queue_tokens` number & `queue_events` (`42501` under `authenticated`) | All invariant & trigger assertions enforced by PostgreSQL | `PASS` |
| **Bounded Queue Board & Stale Batch Closure** | `get_clinic_queue_board` paginated reads (`p_token_limit=2/3`, disjoint `id ASC` pages, explicit `pagination` metadata, invalid bound `400 VALIDATION_ERROR`); `close_stale_queue_tokens(p_batch_limit=2)` batching (`remaining_count`, `has_more`), idempotent replay, tampered batch `409 IDEMPOTENCY_CONFLICT`, second batch completion, `in_consultation` preservation | Zero silent truncation; exact batch counts & replay semantics verified via PostgREST | `PASS` |
| **Offline-Reserved Provenance Rejection** | Direct authenticated HTTP `check_in_appointment` with non-null `p_origin_device_id` rejected `403 FORBIDDEN`; SQL direct inserts with `authority_epoch=2`, non-null `origin_device_id`, or `token_namespace='cloud_takeover'` blocked `42501` | Offline fields cannot be forged by cloud clients | `PASS` |
| **Parallel HTTP Concurrency Races (`C1`–`C10`)** | Live `Promise.all` PostgREST tests: check-in vs cancel, reschedule, `start_patient_visit`, patient archive, doctor suspend, staff role change, queue pause; finalization after gate revocation (`C8`); cross-ledger same-UUID rejection (`C9`, `409 IDEMPOTENCY_CONFLICT`); stale closure vs visit finalization (`C10`). *(Empirical concurrency evidence only; does not claim formal deadlock freedom across arbitrary schedules.)* | Atomic exclusion, consistent post-race DB/event state, `0` deadlocks observed | `PASS` |
| **TCP Proxy Response-Loss & Replay (`P1`, `R1`–`R5`)** | Local Node HTTP proxy waited for Supabase upstream `200 OK` and destroyed client TCP socket; client retried same payload & `idempotency_key` -> `idempotent_replay=true`, `1` token, `+1` counter, `1` `queue_events`, `1` `appointment_events`; tested tampered `client_reference_id` / payload (`409`), replay after undo/finalize (`superseded_by_later_changes=true`), suspended staff (`403`), revoked queue gate (`403 FEATURE_DISABLED`) | At-most-once side effects & safe post-failure replay verified end-to-end | `PASS` |
| **Browser UI, Print Slip Privacy & Portal P3** | Chromium Playwright across `1440px`, `768px`, `375px` (`0` console/page/5xx errors, `0px` horizontal overflow); `1–100 of 106` -> `101–106 of 106` board pagination; `55 -> 50 -> 5` bounded stale batch continuation modal; minimal slip free of `PAT-*`/`APT-*`/phone/city/specialty with `no-store`/`noindex`/`no-referrer` headers; Doctor read-only isolation; Clinic switcher Alpha -> Beta `FEATURE_DISABLED`; Patient portal Checked In lock | All browser flows passed; print formatting checked via `@media print` emulation (`58mm`/`80mm`/`A4`) rather than physical thermal hardware | `LIMITED` *(Browser print emulation only; physical POS printer hardware `NOT TESTED`)* |
| **Production Auth SMTP & Leaked Passwords** | Live email inbox verification & Supabase Pro leaked-password advisor toggle | Unchanged pre-production blockers | `BLOCKED` |
