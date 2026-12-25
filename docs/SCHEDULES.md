# Doctor CRM — Phase 3.3 Doctor Availability and Scheduling

This document specifies the database architecture, PostgreSQL GiST overlap enforcement, whole-date exception replacement semantics, schedule versioning, timezone/slot generation guarantees, RPC contracts, rate limiting, UI routes, verification evidence, and future Phase 3.4 booking compatibility for **Phase 3.3 — Doctor Availability and Scheduling** on Supabase project `wlnguubhwjovjoolnrig`.

---

## 1. Approved Architecture & Design Summary

- **Clinic-Doctor Anchoring:** All recurring weekly intervals (`public.doctor_weekly_availability`) and date overrides (`public.doctor_schedule_exceptions`) reference `public.clinic_doctors (clinic_id, id)` via composite tenant-scoped foreign keys (`ON DELETE RESTRICT`). A doctor practicing across multiple clinics maintains completely independent schedules, consultation durations, and revision versions per clinic.
- **No Redundant Schedule Tables:** Consultation breaks are represented cleanly as gaps between non-overlapping intervals on the same weekday or date (`<= 12` intervals/day). No materialized slot tables, break tables, or clinic-holiday tables exist; slots are calculated dynamically from `doctor_weekly_availability`, `doctor_schedule_exceptions`, and `clinic_doctors.appointment_duration`.
- **Whole-Date Replacement Exceptions:** Date overrides use complete whole-date replacement semantics (either full-day unavailability or a full replacement window set) rather than fragile additive/subtractive delta overlays.
- **Free-Text Privacy:** Date overrides record only `schedule_exception_reason` enum categories (`doctor_leave`, `clinic_holiday`, `partial_leave`, `extra_hours`, `schedule_override`). Optional free-text leave notes are excluded from both database tables and audit logs.
- **RPC-Only Security Architecture:** Direct table access (`SELECT`, `INSERT`, `UPDATE`, `DELETE`) on `doctor_weekly_availability` and `doctor_schedule_exceptions` is revoked from `PUBLIC`, `anon`, and `authenticated`, with RLS enabled and restrictive deny policies (`*_deny_direct`). All reads and mutations flow through `public.*` `SECURITY INVOKER` wrappers calling `private.*` `SECURITY DEFINER` cores (`SET search_path = ''`).

---

## 2. Database Schema & Constraints (`20261224143211`)

### Extension & Types
- **`extensions.btree_gist` (`1.7`):** Installed into schema `extensions` for composite equality + integer-range exclusion indexing (`extensions.gist_uuid_ops`, `extensions.gist_int2_ops`, `extensions.gist_date_ops`, `pg_catalog.range_ops`).
- **`public.schedule_exception_type`:** `'full_day_off' | 'custom_window'`
- **`public.schedule_exception_reason`:** `'doctor_leave' | 'clinic_holiday' | 'partial_leave' | 'extra_hours' | 'schedule_override'`

### Modified Table: `public.clinic_doctors`
- Added `schedule_version integer NOT NULL DEFAULT 1 CONSTRAINT clinic_doctors_schedule_version_check CHECK (schedule_version >= 1)`.
- Increments monotonically on every committed weekly schedule change, date override change, and consultation duration update (`update_clinic_doctor_settings`).

### `public.doctor_weekly_availability`
| Column | Type | Notes |
| :--- | :--- | :--- |
| `id` | `uuid PK` | Default `gen_random_uuid()` |
| `clinic_id`, `clinic_doctor_id` | `uuid NOT NULL` | Composite FK → `public.clinic_doctors (clinic_id, id) ON DELETE RESTRICT` |
| `day_of_week` | `smallint NOT NULL` | `CHECK (day_of_week BETWEEN 0 AND 6)` matching `date_part('dow', date)` & UTC `.getUTCDay()` (`0 = Sunday .. 6 = Saturday`) |
| `start_time`, `end_time` | `time NOT NULL` | Unbounded `time`; `date_part('second', ...) = 0`, `start_time >= '00:00:00'`, `end_time <= '24:00:00'`, `start_time < end_time` |
| `start_minute`, `end_minute` | `integer GENERATED STORED` | `(pg_catalog.date_part('epoch', ...))::integer / 60` (`0..1440`; `24:00` → `1440` end boundary only) |
| `created_by`, `updated_by` | `uuid` | FKs → `public.profiles(id) ON DELETE RESTRICT` (indexed cleanly) |
| `created_at`, `updated_at` | `timestamptz NOT NULL` | Trigger-maintained (`set_doctor_weekly_availability_updated_at`, `guard_doctor_weekly_availability_immutability`) |

- **Overlap Enforcement:** `doctor_weekly_availability_no_overlap EXCLUDE USING gist (clinic_doctor_id WITH =, day_of_week WITH =, int4range(start_minute, end_minute, '[)') WITH &&)`. Half-open ranges `[start_minute, end_minute)` allow adjacent intervals (e.g., `09:00–13:00` and `13:00–17:00`) while blocking overlaps (`23P01`).

### `public.doctor_schedule_exceptions`
| Column | Type | Notes |
| :--- | :--- | :--- |
| `id` | `uuid PK` | Default `gen_random_uuid()` |
| `clinic_id`, `clinic_doctor_id` | `uuid NOT NULL` | Composite FK → `public.clinic_doctors (clinic_id, id) ON DELETE RESTRICT` |
| `exception_date` | `date NOT NULL` | Clinic-local calendar date |
| `exception_type` | `public.schedule_exception_type NOT NULL` | `'full_day_off' | 'custom_window'` |
| `reason_category` | `public.schedule_exception_reason NOT NULL` | Restricted to leave/holiday/override for `full_day_off` |
| `start_time`, `end_time` | `time` | Both `NULL` for `full_day_off`; both valid whole-minute times `00:00..24:00` for `custom_window` |
| `effective_start_minute`, `effective_end_minute` | `integer GENERATED STORED` | `[0, 1440)` for `'full_day_off'`; minute range `[s, e)` for `'custom_window'` |
| `created_by`, `updated_by`, `created_at`, `updated_at` | `uuid` / `timestamptz` | Actor `RESTRICT` FKs + update & immutability triggers |

- **Single Contradiction & Overlap Constraint:** `doctor_schedule_exceptions_no_overlap EXCLUDE USING gist (clinic_doctor_id WITH =, exception_date WITH =, int4range(effective_start_minute, effective_end_minute, '[)') WITH &&)` guarantees that a `'full_day_off'` (`[0, 1440)`) cannot coexist with another `'full_day_off'` or any `'custom_window'` on the same date (`23P01`), while adjacent custom windows remain permitted.

---

## 3. Precedence, Lifecycle & Schedule Versioning Rules

### Deterministic Resolution Precedence (Per Date `d`)
1. If `doctor_schedule_exceptions` contains `'full_day_off'` for `(clinic_doctor_id, d)` → **`0` consultation slots**.
2. Else if `doctor_schedule_exceptions` contains `'custom_window'` rows for `(clinic_doctor_id, d)` → generate slots exclusively from those ordered custom windows (`schedule_source = 'custom_window'`).
3. Otherwise → generate slots from `doctor_weekly_availability` matching `date_part('dow', d)` (`schedule_source = 'weekly'`).

### Atomic Date Replacement (`replace_doctor_date_schedule`)
- Supports three explicit modes:
  1. `full_day_off` (empty windows array, reason in `doctor_leave | clinic_holiday | schedule_override`)
  2. `custom_windows` (non-empty array `1..12` intervals; **empty array is strictly rejected** `400 VALIDATION_ERROR`)
  3. `use_weekly_schedule` (explicit deletion of saved overrides on `exception_date`, returning `404` if none exist)
- Past clinic dates (`exception_date < clinic_today`) and dates `> clinic_today + 365` are rejected at both DB and TypeScript layers.

### Optimistic Concurrency (`schedule_version`) & Lock Order
- Every mutating scheduling RPC (`replace_doctor_weekly_schedule`, `replace_doctor_date_schedule`) validates a required `p_expected_schedule_version` against `clinic_doctors.schedule_version` and returns **HTTP `409` (`STALE_WRITE`)** if mismatched.
- **Duration Revision Enforcement (`update_clinic_doctor_settings`, hardened in `20261224192111`):**
  - Modifying `appointment_duration` strictly requires a non-null `p_expected_schedule_version`: omitting it or passing `NULL` returns **HTTP `400` (`VALIDATION_ERROR`)** and preserves `appointment_duration`, `consultation_fee`, `schedule_version`, and `audit_logs`, while mismatched supplied versions return **HTTP `409` (`STALE_WRITE`)**.
  - Valid duration updates increment `schedule_version` once and emit one `clinic_doctor.settings_updated` audit row.
  - Non-duration (`consultation_fee`-only) updates remain backward compatible when `p_expected_schedule_version` is omitted/`NULL` and preserve the existing `schedule_version`, while still returning **HTTP `409` (`STALE_WRITE`)** if a stale `p_expected_schedule_version` is supplied.
- **Monotonic Lock Order:** `public.clinics (FOR SHARE)` → target/caller `public.clinic_members (ORDER BY id FOR SHARE)` → `public.clinic_doctors (FOR UPDATE)` → schedule/exception mutations + `audit_logs`.

### Lifecycle Enforcement
- Schedules and overrides are preserved during doctor `suspended` and `inactive` states; no schedule rows are deleted on status change, and Reactivating a member does **not** auto-reactivate `clinic_doctors`.
- Active clinic `owner` and `manager` users can read stored weekly/exception schedules for `suspended` or `inactive` practitioners (`canManage` disabled).
- All weekly and date mutations are rejected (`409 INVALID_STATE`) while `clinic_doctors.status <> 'active'`.
- `get_doctor_available_slots` returns **`0` rows** for `suspended`/`inactive` doctors, inactive member associations, colleague lookups by `doctor` role, or non-existent/cross-tenant IDs (no enumeration).

---

## 4. Timezone, Validation & Slot Generation Guarantees

- **Strict Whole-Minute Parsing (`private.parse_schedule_time_text`):** Validates JSONB time strings via regex *before* PostgreSQL `time` casting, preventing silent `time(0)` rounding (`09:00:30` and `09:00:00.5` rejected cleanly). Supports `24:00` exclusively as an end-of-day boundary (`1440`).
- **Calendar Date Boundaries (`Asia/Kolkata`):** `clinic_today` and weekday resolution execute inside `clinic_settings.timezone` (`Asia/Kolkata` locked in MVP). End-of-day `24:00` boundaries project cleanly via explicit date arithmetic `(d + 1)::timestamp AT TIME ZONE v_clinic_tz`: `24:00` in `Asia/Kolkata` represents midnight at the beginning of the following local calendar date, equivalent to `18:30` UTC on the preceding UTC calendar date (never describe `18:30` UTC as UTC midnight).
- **Dynamic Slot Algorithm (`get_doctor_available_slots`):**
  - Reuses `clinic_doctors.appointment_duration` (`10`, `15`, `20`, or `30` minutes) and shared helper `private.list_doctor_candidate_slots(...)`.
  - Steps strictly from each interval's `start_minute`; incomplete trailing remainder intervals are dropped.
  - Excludes any slot with `slot_start_at <= pg_catalog.clock_timestamp()` and excludes slots overlapping occupying `public.appointments` (`status IN ('scheduled', 'checked_in', 'in_progress', 'completed')`) for that doctor across all clinics (`appointments.doctor_profile_id`).
  - **Bounded Query Limits:** max `31` calendar days inclusive per query (`get_doctor_schedule_exceptions` and `get_doctor_available_slots`), max `90`-day preview horizon (`get_doctor_available_slots`), max `365`-day future exception horizon, and `5,000`-slot response ceiling per query.
- **Future DST Notice:** International DST zones are **not production-ready**. Future international support will require explicit policy rules when converting wall-clock schedule hours across spring-forward nonexistent local times and fall-back ambiguous local hours before widening `clinic_settings_mvp_timezone_check`.

---

## 5. RPC Contracts & Persistent Rate Limits

All 5 scheduling RPCs expose `public.*` `SECURITY INVOKER` wrappers calling locked `private.*` `SECURITY DEFINER` cores (`PUBLIC`/`anon` revoked; `authenticated`/`service_role` granted):

| RPC | Access | Rate-Limit Bucket | Threshold / Window | Behavior on Failure / Limit |
| :--- | :--- | :--- | :--- | :--- |
| `get_clinic_doctor_schedule` | Owner, Manager, Active Receptionist, Own Active Doctor | `schedule_read` | `120` / `600s` per `clinic:user` | `jsonb` HTTP `429` + `Retry-After` / `403` / `404` |
| `get_doctor_schedule_exceptions` | Same (`<= 31d` inclusive within `±365d`) | `schedule_read` | `120` / `600s` per `clinic:user` | `jsonb` HTTP `429` + `Retry-After` / `400` / `403` / `404` |
| `get_doctor_available_slots` | Owner, Manager, Receptionist, Own Doctor (`<= 31d`, `<= +90d`) | `schedule_slots_read` | `180` / `600s` per `clinic:user` | `VOLATILE TABLE`; `PGRST` HTTP `429` + `Retry-After` |
| `replace_doctor_weekly_schedule` | Active Owner, Active Manager | `schedule_write` | `30` / `600s` per `clinic:user` | `jsonb` outer counter commit + subtxn rollback (`409`/`429`) |
| `replace_doctor_date_schedule` | Active Owner, Active Manager | `schedule_exception_write` | `60` / `600s` per `clinic:user` | `jsonb` outer counter commit + subtxn rollback (`409`/`429`) |

`replace_doctor_weekly_schedule` and `replace_doctor_date_schedule` atomically record `doctor_schedule.weekly_replaced` and `doctor_schedule.date_replaced` events into `public.audit_logs` containing only operational identifiers, counts, dates, reason category, and old/new `schedule_version`.

---

## 6. Dashboard UI & Accessibility

- Routes: `/dashboard/schedules` and `/dashboard/schedules/[doctorId]` inside `DashboardShell`, plus contextual `Manage Schedule` / `View Schedule` links on `/dashboard/doctors/[doctorId]`.
- Uses timezone-safe `Intl.DateTimeFormat` + `Date.UTC` helpers in [`apps/web/lib/schedules/validation.ts`](../apps/web/lib/schedules/validation.ts) (zero browser-local `.getDay()` drift) and explicit `year 1900..2100` guards preventing uncaught runtime exceptions during partial `<input type="date">` keyboard entry.
- Includes explicit `End of day (24:00)` checkbox avoiding passing `"24:00"` into unsupported HTML `<input type="time">` controls, `Copy to Days` weekday copy modal, Partial-Day Leave converter helper (`computeRemainingWindowsAfterBlock`), client overlap alerts, `Discard` controls on both Weekly Hours and Date Overrides panels, two-tab `STALE_WRITE` reload UX, and scoped async race protection (`createScopedAsyncCoordinator` in [`apps/web/lib/schedules/async-guard.ts`](../apps/web/lib/schedules/async-guard.ts)) + component `key` resets.
- **Reusable Unsaved-Navigation Guard (`UnsavedNavigationProvider`, `GuardedLink`, `useUnsavedChangesGuard`):** Implemented in [`apps/web/components/navigation/unsaved-navigation-guard.tsx`](../apps/web/components/navigation/unsaved-navigation-guard.tsx) and [`apps/web/lib/navigation/unsaved-guard.ts`](../apps/web/lib/navigation/unsaved-guard.ts) inside `DashboardShell`. Protects dirty weekly and date-exception editors (preserving dirty state on failed or stale saves and clearing only after successful save, explicit discard, date reset, or unmount) across desktop/mobile sidebar navigation, header breadcrumbs, `ClinicSwitcher`, `Selected Doctor`, doctor directory cards, action buttons, `UserMenu` profile/clinic links, and `beforeunload` reload/close events without duplicate confirmation dialogs or interfering with Sign Out / auth redirects.
- **Browser History Limitation:** Next.js App Router exposes no official synchronous cancellation hook for native `popstate` transitions without globally monkey-patching `window.history` or router internals, so browser Back/Forward soft SPA navigation without document reload is not intercepted by design.

---

## 7. Phase 3.4 Appointment Booking Integration (Live)

In Phase 3.4 (`20261225105531_phase_3_4_schedule_protection_rpcs.sql`), calculated slots in `get_doctor_available_slots` remain non-held live previews, while schedule updates and bookings now interlock safely:
1. `get_doctor_available_slots` filters out slots overlapping existing occupying appointments (`scheduled`, `checked_in`, `in_progress`, `completed`) globally per practitioner (`doctor_profile_id`).
2. `replace_doctor_weekly_schedule` and `replace_doctor_date_schedule` enforce half-open clinic-local minute **Interval Containment** against active future bookings (`409 BOOKED_APPOINTMENTS_CONFLICT` if any future appointment falls outside the updated weekly hours, restored weekly hours, `full_day_off` date, or custom windows).
3. `update_clinic_doctor_settings` blocks `appointment_duration` changes with `409 BOOKED_APPOINTMENTS_CONFLICT` while future active appointments exist for that `clinic_doctor_id`.
4. `create_appointment` revalidates live schedule availability (`clock_timestamp()` + `schedule_version`) under deterministic row and practitioner advisory locks (`doctor_booking`). See [`docs/APPOINTMENTS.md`](./APPOINTMENTS.md).

---

## 8. Verification Results

- **Live PostgreSQL & HTTPS PostgREST Suite:** Verified `anon` `401` denial, direct REST `403` denial on both tables, unverified login denial, `00:00`/`24:00` boundaries (`24:00` in `Asia/Kolkata` = midnight at the beginning of the following local calendar date, equivalent to `18:30` UTC on the preceding UTC calendar date), `:30`/fractional/overnight/equal/`24:00`-start rejections, adjacent intervals allowed vs `23P01` overlaps rolled back atomically, `Promise.all` concurrent weekly, exception, duration+weekly, and duration+exception races (`200` + `409 STALE_WRITE`), failed date replacement preserving full previous custom windows with zero failed audit rows, direct `doctor_schedule_exceptions_no_overlap` `23P01` (`full_day_off` vs `custom_window`), `guard_schedule_row_immutability` (`42501`), all 4 consultation durations (`10/15/20/30` min) + trailing incomplete drop + current-day cutoff, corrected `update_clinic_doctor_settings` (`20261224192111` — confirmed resolved: omitted/`NULL` `p_expected_schedule_version` returns `400 VALIDATION_ERROR` on duration changes, stale supplied version returns `409 STALE_WRITE` on both duration and fee-only updates, omitted version stays backward compatible on fee-only updates, zero legacy overloads remain, and failed `400`/`409`/`404` attempts persist in `private.rate_limits`), past-date & `>365d`/`>31d`/`>90d` rejections, empty `custom_windows` rejection + explicit `use_weekly_schedule` restore, RBAC (owner/manager/doctor/receptionist/unassociated/other-tenant), suspended & inactive practitioner and caller membership lifecycle (`409`/`403`, `0` slots, preserved schedule restore on explicit reactivation, zero rate-limit consumption on denied calls), suspended clinic denial (`403`), non-disclosing cross-tenant/unknown `doctor_id` equivalence (`404`/`[]`), atomic PII-free `audit_logs` parity (`1:1` committed mutation count), persistent failed-request rate-limit counters (`29` failed stale writes persisted -> repeated HTTP `429` + valid `Retry-After` across all `4` scheduling buckets), and Phase 2.4/3.1/3.2 staff/doctor/patient regressions.
- **Automated Unit Tests & Production Build:** `npx turbo run test lint check-types build --force` passed `5/5` tasks cleanly (`27/27` tests across `12` suites including deterministic deferred-promise out-of-order race tests across slot date ranges, doctor switches, clinic switches, and component unmount plus unsaved-guard registry tests, `0` ESLint errors/warnings, `0` TypeScript errors, compiled Next.js production routes verified).
- **Chrome E2E, Responsive, Guard & Accessibility QA (`375×812`, `768×1024`, `1440×900`):** Verified Owner, Manager, Receptionist, and Doctor workflows end-to-end against compiled `next start`, unified `UnsavedNavigationProvider` `"Stay Here"` / `Escape` / `"Discard and Continue"` prompts across `ClinicSwitcher`, desktop sidebar, mobile drawer (`375px`), breadcrumbs, and `Selected Doctor`, `beforeunload` reload protection, clean-save guard clearing, two-tab `STALE_WRITE` failed-save guard preservation & reload recovery, doctor fee/duration settings flow, `200`/`0`-error navigation across `279` requests in isolated Chromium (`qa33fx-verify`), and clean Sign Out (`/login?logged_out=1` produced zero console errors/warnings in isolated Chromium; only expected `Content-Security-Policy-Report-Only` `unsafe-eval` notice on `2-k53jgnu5hg2.js`).
- **Remaining Testing Limitations:**
  1. Live Chrome DevTools MCP clicks wait internally per interaction (`> ~2.1s` Slow-3G Server Action RTT) and forbid `evaluate_script` injection, so sub-RTT out-of-order browser HTTP response reordering is tested deterministically in Node using deferred promises against `createScopedAsyncCoordinator` rather than live fault-injected network inversion in Chrome.
  2. Browser Back/Forward (`popstate`) soft navigation without reload is not intercepted in Next.js App Router by design.
  3. Privileged multi-session transaction rollback/locking tests (`psql` / `service_role` concurrent transactions) remain untested locally because `SUPABASE_SERVICE_ROLE_KEY` is excluded from workspace secrets; HTTP `Promise.all` PostgREST concurrency tests executed cleanly instead.

---

## 9. Remaining Pre-Production Blockers

1. Custom SMTP live inbox verification (`wlnguubhwjovjoolnrig`).
2. Supabase Auth leaked-password protection (`auth_leaked_password_protection`).
3. Promoting `Content-Security-Policy-Report-Only` to enforced `Content-Security-Policy` after custom HTTPS staging soak testing.
4. Automated backups/PITR require upgrading off Supabase Free (`tier_free`), whereas **manual encrypted backup and restore verification testing can be evaluated independently of purchasing a paid Supabase subscription** before live patient/clinic onboarding.
5. Privileged multi-session concurrency testing in an authorized staging runner.
6. Edge/proxy `?token=` log redaction (`/invite/accept`) and edge/WAF rate limiting for SSR/read routes.
7. Formal DPDP Act (2023) / ABDM legal & clinical retention governance review prior to live patient rollout.
