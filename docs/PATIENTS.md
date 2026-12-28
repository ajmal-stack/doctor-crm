# Doctor CRM — Phase 3.2 Patient Management

This document describes the database schema, identifier generation, privacy & authorization controls, rate limiting, optimistic concurrency, Next.js App Router UI, and verification results for **Phase 3.2 — Patient Management** on Supabase project `wlnguubhwjovjoolnrig`.

---

## 1. Architectural Decisions

1. **Strictly Clinic-Scoped Patient Identity:** Every patient row belongs exclusively to one clinic (`clinic_id NOT NULL`). Independent clinics can register the same person separately without cross-clinic patient discovery, global patient IDs, automatic merging, or `auth.users` links.
2. **Walk-In & Optional Contact Support:** Only `full_name` (`1–120` trimmed Unicode characters) is required at registration. Patients without mobile numbers, email addresses, or known birth dates are fully supported. Shared family Indian mobile numbers (`+91[1-9][0-9]{9}`) and emails are intentionally non-unique within a clinic.
3. **Scope Exclusion for Medical Data & IDs:** `blood_group`, Aadhaar/government identity numbers, identity document uploads, photographs, diagnoses, prescriptions, and clinical history are excluded from `public.patients` and deferred to later clinical phases (`Phase 3.7+`). One optional guardian/emergency contact (`name`, `phone`, `relation`) lives inline on the patient record.
4. **Strict RPC-Only Table Access:** Direct `SELECT`, `INSERT`, `UPDATE`, and `DELETE` privileges on `public.patients` are revoked from `PUBLIC`, `anon`, and `authenticated` (with defense-in-depth `patients_select_authorized` RLS still enabled). All reads and mutations execute exclusively through `public.*` `SECURITY INVOKER` wrappers delegating to locked `private.*` `SECURITY DEFINER` cores (`SET search_path = ''`).
5. **Doctor Role Practitioner Eligibility & PII Masking:** Clinic members holding the `doctor` role receive **read-only demographic access** (`patients.view`) on `'active'` patients **only** when holding an `'active'` `public.clinic_doctors` association inside an `'active'` clinic (`private.is_active_clinic_practitioner`). Unassociated or suspended `doctor` members are denied (`403`), and eligible `doctor` calls mask `phone`, `email`, `address`, and `emergency_contact_*` fields to `NULL`. Practicing clinic `owner`s retain administrative owner permissions (`patients.contact.view`, `patients.edit`, `patients.archive`, `patients.restore`, `patients.history.view`). `platform_admins` have zero patient read or write access.

---

## 2. Database Schema & Migrations

- **Applied Phase 3.2 Migrations (`18/18` local and remote synchronized):**
  1. `20261224124148_phase_3_2_patient_schema.sql` — enums, internal `private.clinic_patient_counters`, `public.patients`, indexes, `guard_patient_invariants` trigger, `private.is_active_clinic_practitioner()`, `patients_select_authorized` RLS policy, rate-limit bucket extensions, and helper functions (`next_patient_code`, `compute_patient_create_hash`, `escape_like_pattern`, `mask_phone_for_role`, `actor_name_or_null`).
  2. `20261224124246_phase_3_2_patient_rpcs.sql` — 6 `private.*` `SECURITY DEFINER` implementations + thin `public.*` `SECURITY INVOKER` wrappers (`get_clinic_patients`, `get_clinic_patient_details`, `check_patient_duplicates`, `create_patient`, `update_patient`, `update_patient_status`).
  3. `20261224124746_phase_3_2_fix_next_patient_code.sql` — resolved unqualified `greatest(...)` AST resolution inside `private.next_patient_code()` and added explicit `clinic_patient_counters_deny_all` policy on `private.clinic_patient_counters` clearing Security Advisor `INFO` `0008_rls_enabled_no_policy`.
  4. `20261224133953_phase_3_2_rate_limits_rls_hardening.sql` — enabled RLS on `private.rate_limits` and added restrictive `rate_limits_deny_anon_authenticated` policy (`anon`, `authenticated`), clearing the database table RLS advisory while preserving `SECURITY DEFINER` counters and cleanup.

### Enums & Tables
- **`public.patient_status`:** `'active' | 'archived'`
- **`public.patient_gender`:** `'male' | 'female' | 'other' | 'prefer_not_to_say'`
- **`public.patient_contact_relation`:** `'parent' | 'spouse' | 'child' | 'sibling' | 'guardian' | 'other'`
- **`private.clinic_patient_counters`:** Internal per-clinic counter (`clinic_id PK`, `last_value bigint` constrained `0..9999999999`, `updated_at`) protected with `REVOKE ALL` and `clinic_patient_counters_deny_all`.
- **`public.patients`:**
  - Identity & Tenant Anchors: `id` PK, `clinic_id` FK → `clinics(id) ON DELETE RESTRICT`, `patient_code` (`^PAT-[0-9]{6,10}$`), `UNIQUE (clinic_id, patient_code)`, `UNIQUE (clinic_id, id)` (prepared for tenant-scoped composite foreign keys in Appointments and Clinical Encounters).
  - Demographics & Contacts: `full_name` (`1–120` chars, single-line no unsafe control chars), `date_of_birth`, `approximate_birth_year` (`>= 1900` & `<= current clinic year`, XOR with `date_of_birth`), `gender`, `phone` (`^\+91[1-9][0-9]{9}$`), `email` (`<= 254` normalized lowercase), `address` (`<= 300`), inline `emergency_contact_name`/`phone`/`relation` (`patients_emergency_relation_check` ensures `emergency_contact_relation` cannot exist without contact name/phone).
  - Lifecycle, Concurrency & Idempotency: `status`, `version` (`>= 1`, incremented atomically on updates and status changes), `archived_at`, `created_by`/`updated_by` (FK → `profiles.id ON DELETE RESTRICT`), `archived_by` (FK → `profiles.id ON DELETE SET NULL`), `registration_idempotency_key` (`UNIQUE (clinic_id, registration_idempotency_key) WHERE NOT NULL`), `registration_request_hash` (`64-hex` SHA-256).

### Patient Code Allocation (`PAT-XXXXXX`)
`private.next_patient_code(p_clinic_id uuid)` atomically `INSERT ... ON CONFLICT (clinic_id) DO UPDATE`s `private.clinic_patient_counters` inside the clinic registration transaction using:
```sql
'PAT-' || pg_catalog.lpad(v_next::text, greatest(6, pg_catalog.length(v_next::text)), '0')
```
- Counter exhaustion beyond `9999999999` raises `SQLSTATE '54000'` (`COUNTER_EXHAUSTED` HTTP `409`), preventing truncation, wraparound, or `MAX(patient_code) + 1` race conditions.
- Failed or rolled-back registrations roll back counter allocation transactionally; archived patient codes remain permanently reserved and are never reused.

### Indexes & Query Performance
- `patients_clinic_status_created_idx (clinic_id, status, created_at DESC, id DESC)`: Keyset pagination directory scan (`EXPLAIN (COSTS OFF)` verified index-only/index scan plan without `Sort` or `Seq Scan`).
- `patients_clinic_lower_name_idx (clinic_id, lower(full_name) text_pattern_ops)` and `patients_clinic_phone_idx (clinic_id, phone) WHERE phone IS NOT NULL` and `patients_clinic_dob_idx (clinic_id, date_of_birth) WHERE date_of_birth IS NOT NULL`: Support case-insensitive prefix/substring directory search and duplicate candidate checks safely (`pg_trgm` is not enabled in the current database).

### Retention, Archival Continuity with Appointments & `ON DELETE RESTRICT`
- `clinics`, `created_by`, and `updated_by` foreign keys specify `ON DELETE RESTRICT`, while `archived_by` specifies `ON DELETE SET NULL`.
- Phase 3.4 (`public.appointments`) references `public.patients(clinic_id, id)` with `ON DELETE RESTRICT`. Archiving a patient preserves existing historical and scheduled appointments cleanly (displaying an `"Archived patient"` warning in appointment directory/detail views without auto-deleting bookings), while `create_appointment` rejects booking new appointments for archived patients (`409 INVALID_STATE`). See [`docs/APPOINTMENTS.md`](./APPOINTMENTS.md).
- Deleting a staff user profile or clinic that has created/updated patients requires an explicit future retention/anonymization migration or clinic archival rather than direct `DELETE` against `auth.users` or `clinics`.

---

## 3. RBAC Matrix, Duplicate Hints & Concurrency

### Clinic Permission Matrix (`apps/web/lib/rbac/permissions.ts`)
| Permission | Owner | Manager | Eligible Doctor | Receptionist | Platform Admin |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `patients.view` (active patients) | ✅ | ✅ | ✅ *(active assoc req.)* | ✅ | ❌ |
| `patients.contact.view` (phone/email/address/guardian) | ✅ | ✅ | ❌ *(masked `NULL`)* | ✅ | ❌ |
| `patients.register` + `check_patient_duplicates` | ✅ | ✅ | ❌ | ✅ | ❌ |
| `patients.edit` (active patients only) | ✅ | ✅ | ❌ | ✅ | ❌ |
| `patients.archive` / `patients.restore` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `patients.history.view` (archived records/filters) | ✅ | ✅ | ❌ | ❌ | ❌ |

### Duplicate Warning Rules (`check_patient_duplicates`)
- Matches active and archived patients inside the same clinic by normalized Indian `phone`, exact `(lower(full_name), date_of_birth)`, or case-insensitive prefix of `full_name` (up to `5` candidates, `LIKE` wildcards `%`, `_`, `\` safely escaped).
- When a `receptionist` encounters an **archived** match, `check_patient_duplicates` returns a masked record (`patient_id = NULL`, `patient_code = NULL`, `full_name = 'Archived clinic record match'`, `phone = NULL`, `date_of_birth = NULL`, `approximate_birth_year = NULL`, `can_open_record = false`) so the front desk knows to contact an `owner` or `manager` without exposing archived demographics.

### Registration Idempotency & Optimistic Concurrency
- **Registration (`create_patient`):** Accepts mandatory `p_idempotency_key uuid` generated per registration form session. Postgres hashes all normalized inputs into `registration_request_hash`:
  - Identical retries on an active patient return the existing record (`200 OK`, `replayed: true`) carrying only safe status metadata (`id`, `clinic_id`, `patient_code`, `full_name`, `status`, `version`, `updated_at`) without projecting contact PII even if demographics were subsequently updated.
  - Conflicting payloads using the same key return HTTP `409 IDEMPOTENCY_CONFLICT`.
  - Replay attempts after a record is archived return HTTP `409 INVALID_STATE` (`data: null`) for roles without `patients.history.view` (`receptionist`), while `owner`/`manager` continue resolving the archived summary without leakage to front desk.
- **Optimistic Locking (`update_patient` / `update_patient_status`):** Both mutating RPCs require `p_expected_version integer`, acquiring `clinics FOR SHARE` → advisory lock (`'clinic_patients:' || clinic_id || ':' || patient_id`) → `patients FOR UPDATE`. Concurrent writes or status changes with stale versions return HTTP `409 STALE_WRITE` without overwriting peer edits.

---

## 4. Rate Limiting & Audit Hygiene

All 6 patient RPCs implement server-controlled PostgreSQL buckets in `private.rate_limits` with HTTP `429` + `Retry-After` guidance (`parseRpcEnvelope` + `extractRetryAfterFromHint`):
- **Mutating RPCs (`RETURNS jsonb`, outer counter commit + inner subtransaction rollback):**
  - `patient_create`: `60` attempts / `600s` per `<clinic_id>:<auth.uid()>`
  - `patient_update`: `90` attempts / `600s` per `<clinic_id>:<auth.uid()>`
  - `patient_status_update`: `30` attempts / `600s` per `<clinic_id>:<auth.uid()>`
- **Rate-Limited Read / Lookup RPCs (`VOLATILE` table-returning + `SQLSTATE 'PGRST'` HTTP 429):**
  - `patient_directory_read` (`get_clinic_patients`): `120` requests / `600s` per `<clinic_id>:<auth.uid()>`
  - `patient_detail_read` (`get_clinic_patient_details`): `90` requests / `600s` per `<clinic_id>:<auth.uid()>`
  - `patient_duplicate_check` (`check_patient_duplicates`): `60` requests / `600s` per `<clinic_id>:<auth.uid()>`
- **`audit_logs` Events:** `patient.created`, `patient.updated`, `patient.archived`, `patient.restored`, and `patient.viewed` store only clinic/actor/patient UUIDs, `patient_code`, version numbers, booleans, and changed field **names** (`full_name`, `phone`, `address`, etc.) — **zero** patient names, phone numbers, emails, birth dates, or addresses are written to `audit_logs.metadata`. Unauthorized, cross-tenant, non-existent, or receptionist-archived detail reads return cleanly or raise `42501` **before** inserting `patient.viewed`, preventing misleading access-audit entries.

---

## 5. Dashboard Routes & Search Privacy

Routes integrated inside `DashboardShell` (`Workspace -> Patients` + Dashboard Overview quick action):
- `/dashboard/patients` (`PatientsDirectoryView` keyed by `clinic.id`): Keyset-paginated (`20` rows/page default, `1..50` capped), client-state POST Server Action search (`searchClinicPatientsAction` — **search strings are never added to browser URLs** and reset cleanly when switching clinics, while `searchRequestSeqRef` and `activeClinicIdRef` discard delayed out-of-order responses from previous searches or clinics), Owner/Manager-only status filter (`Active`, `Archived`, `All`), and Doctor read-only masked directory view.
- `/dashboard/patients/new` (`PatientNewView` + `PatientForm` keyed by `clinicId`): Walk-in intake requiring only Full Name, Age Mode toggle (`Unknown`, `Exact DOB`, `Approx. Age` evaluated in `clinic.clinic_settings.timezone`), real-time duplicate warning (`duplicateSeqRef` / `activeClinicIdRef` race-guarded) with explicit `"Confirm separate person"` acknowledgement checkbox, and idempotency key preservation across retries.
- `/dashboard/patients/[patientId]` (`PatientDetailView`): Displays immutable `PAT-XXXXXX`, dynamic age (`~32 yrs (approx.)` with `Approximate` badge when applicable), record version (`v1+`), masked contact omission for `doctor` role, and Owner/Manager Archive/Restore modals (`STALE_WRITE` reload handling + Escape dismissal). Cross-tenant and non-existent patient UUIDs return equivalent empty RPC results and HTTP `200` SSR `"Patient record not found"` cards inside `DashboardShell` without leaking existence.
- `/dashboard/patients/[patientId]/edit` (`PatientEditView` keyed by `${clinicId}:${patient.id}:${patient.version}`): Optimistic-locked editing for active records (`receptionist`, `manager`, `owner`); archived patients show a read-only warning banner and doctors receive `AccessDeniedState`.
- **Zero Unauthorized Browser Storage & `no-store` Enforcement:** Search terms and patient data are never written to `localStorage`, `sessionStorage`, or `indexedDB`. All `/dashboard/patients/*` responses enforce `Cache-Control: private, no-store, no-cache, max-age=0, must-revalidate`, `Pragma: no-cache`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and production Report-Only CSP without `'unsafe-eval'`.

---

## 6. Verification Summary

- **Database & PostgREST Security Verification (`17/17` API tests + PostgreSQL boundary & plan checks):**
  - Verified front-desk registration (`PAT-000001` `'ई'` single-char Unicode without phone, `PAT-000002` + `PAT-000003` shared family phone `+919876543210` with guardian relationship), role denials for `doctor` / unassociated doctor / cross-clinic owner / `platform_admins` / `anon` (`403`/`401`), practitioner masked directory & detail (`phone`, `email`, `address`, `emergency_contact_*` returned `NULL`), practitioner suspension denial (`403`), `5`-way concurrent registration serialization (`PAT-000004..000008`), independent Clinic B counter (`PAT-000001`), concurrent idempotency replay & `409 IDEMPOTENCY_CONFLICT` rejection, SQL validation boundary rejections (`400`), `409 STALE_WRITE` & concurrent edit-vs-archive race (`200/409`), masked archived duplicate hint for receptionist, archive/restore preserving `PAT-000002`, direct REST `SELECT/INSERT/UPDATE` denial (`42501`), cross-clinic access denial (`403`), `LIKE` `%`/`_` wildcard escaping + keyset pagination, HTTP `429` + `Retry-After` throttling on write (`attempt 29`) & read (`attempt 90`), counter boundary values (`PAT-999999`, `PAT-1000000`, `PAT-9999999999`, exhaustion `54000` -> `COUNTER_EXHAUSTED`), immutable `clinic_id`/`patient_code`, suspended clinic denial, PII-free `audit_logs`, and `EXPLAIN (COSTS OFF)` index scan on `patients_clinic_status_created_idx`.
- **Chrome Production E2E Verification (`1440×900`, `768×1024`, `375×812`):**
  - Verified Manager keyset pagination, archive modal `Escape` dismissal + archive + restore lifecycle, multi-clinic switcher clearing search/filter state between Alpha & Beta, sign-out Back-button `307` redirect guard, Receptionist `<label>` focus, masked archived duplicate hint (no open link), active shared-phone duplicate links + `"Meera Nair"` (`PAT-000023`, approx age `32`), single-char `"ऑ"` (`PAT-000024`), `50%_Special` search with zero search params in browser URL, cross-tenant `404` non-disclosure, two-tab optimistic `STALE_WRITE` conflict alert, Doctor PII masking + `/new` & `/edit` `403` Access Restricted UI, unassociated doctor denial, mobile drawer `Escape` dismissal, zero JS console errors/warnings, only expected `Report-Only` `unsafe-eval` notice, and zero unintended horizontal overflow across all 3 viewports.
- **Post-Hardening Targeted Suite (`20261224133953_phase_3_2_rate_limits_rls_hardening.sql` applied):**
  - Confirmed `anon` and `authenticated` SQL access to `private.rate_limits` fails (`42501`) and REST access to `private.rate_limits` fails (`404`/`406`), while `private.cleanup_expired_rate_limits()` cleans expired counters cleanly.
  - Verified concurrent identical `create_patient` (`PAT-000001`, 1 `patient.created` audit event), HTTP `409 IDEMPOTENCY_CONFLICT`, replay after active edit (without contact PII) and post-archival `409 INVALID_STATE` (`data: null`) for receptionist vs allowed for manager, atomic counter rollback across 8 invalid `400 VALIDATION_ERROR` submissions, counter persistence on failed reserved `slug_check` requests triggering HTTP `429` + `Retry-After`, PII-free `patient.viewed` audits on successful detail reads vs zero `patient.viewed` logs for unauthorized/archived/cross-tenant probes, inactive/suspended membership and unassociated/inactive doctor denials, doctor contact masking, HTTP `409 STALE_WRITE` on demographic and status updates, regression compatibility of staff/doctor RPCs (`get_clinic_staff_directory`, `create/revoke_clinic_invitation`, `get_clinic_doctors`, `update_clinic_doctor_settings`), live `no-store` / `no-referrer` / CSP SSR headers across `/dashboard/patients/*`, and non-disclosing equivalence between cross-tenant Clinic B UUIDs and non-existent UUIDs.
  - Reviewed `patients-directory-view.tsx` / `patient-form.tsx` stale-response cancellation (`searchRequestSeqRef`, `duplicateSeqRef`, `activeClinicIdRef`, React clinic keys) and verified `0` browser storage API references across the app. Privileged multi-session `service_role` DB concurrency tests remain untested locally per workspace key boundaries (`SUPABASE_SERVICE_ROLE_KEY` absent from `.env.local`).
- **Database Cleanup & Final Integrity:**
  - Removed all synthetic `qa32.*` (`7` users, `2` clinics, `25` QA patients, `146` audit logs, `23` rate limits) and `qa32f.*` (`10` users, `2` clinics, `4` QA patients, `14` audit logs, `14` rate limits) QA records, counters, doctor records, invitations, and memberships atomically (`0` remaining QA users/clinics, `0` missing profiles, `0` orphan rows). Original pre-Phase-3.2 non-QA baseline (`auth.users: 2`, `profiles: 2`, `clinics: 1` `Tiwari Health Care`, `clinic_members: 1`, `clinic_settings: 1`, `clinic_invitations: 3`, `platform_admins: 0`, `doctor_profiles: 0`, `clinic_doctors: 0`) remains intact, plus observed live owner activity under `Tiwari Health Care` (`2026-12-24T14:00–14:11 UTC`: `patients: 1` [`PAT-000001`], `clinic_patient_counters: 1`, `audit_logs: 9`, `rate_limits: 5`, preserved untouched).
- **Automated Checks & Advisors:** `npx turbo run test lint check-types build --force` passed (`21/21` unit tests across `9` suites on Node `v24.21.0`, `0` lint issues, clean Next.js `16.5.3` production build), `npm audit` and `npm audit --omit=dev` both clean (`0` vulnerabilities), Security Advisor shows only pre-existing `auth_leaked_password_protection` `WARN`, and Performance Advisor shows `0` unindexed FK warnings.

---

## 7. Remaining Pre-Production Blockers (Preserved)

1. Custom SMTP live inbox verification (`wlnguubhwjovjoolnrig`).
2. Supabase Auth leaked-password protection (`auth_leaked_password_protection`).
3. Promoting `Content-Security-Policy-Report-Only` to enforced `Content-Security-Policy` after staging custom HTTPS domain soak testing.
4. Automated daily backups / PITR require upgrading off Supabase Free tier (`tier_free`), whereas manual encrypted backup & restore verification testing can be evaluated independently of purchasing a paid Supabase subscription before onboarding live patients.
5. Privileged multi-session concurrency verification in an authorized staging runner.
6. Edge/proxy `?token=` log redaction (`/invite/accept`) and edge WAF throttling for public/SSR endpoints (`/book/*`).
7. Formal DPDP Act (2023) / ABDM legal & clinical retention governance review prior to live patient rollout.

---

## 8. Phase 3.5 Online & Walk-In Integration

Phase 3.5 (`docs/ONLINE-BOOKING.md`) builds directly on Phase 3.2's strict clinic-scoped `public.patients` architecture:
- **Clinic-Scoped Patient Account Links (`public.patient_account_links`):** Verified OTP patient accounts link explicitly per `(clinic_id, patient_id)` without automatic cross-clinic discovery or automatic email/phone merging against walk-in patient records.
- **2-Step Walk-In Intake Reuse:** Receptionists and managers register walk-in patients inline during walk-in appointment booking (`QuickWalkInPatientPanel`) reusing `check_patient_duplicates`, `PAT-XXXXXX` counters, and `create_patient`.
- **Atomic First-Visit Online Patient Creation:** Online bookings on `/book/[clinicSlug]` create new patient records and explicit links inside the appointment booking transaction and roll back completely (`patient_code` counter, patient row, and link) on any slot or fee rejection. See [`docs/ONLINE-BOOKING.md`](./docs/ONLINE-BOOKING.md).
