# Doctor CRM Security Architecture & Hardening (Phase 2.5)

## 1. Security Architecture Overview

Doctor CRM implements defense-in-depth across Next.js 16 (App Router), TypeScript, Ant Design 6, and Supabase PostgreSQL 17 (`wlnguubhwjovjoolnrig`):

- **Database as Final Security Boundary:** Row Level Security (RLS) is enabled on **all 39 application and infrastructure tables** (`25` public tables including Phase 3.1–3.7 clinical, scheduling, patient, and appointment ledger tables plus Phase 4.1 `clinic_queues`, `queue_tokens`, `queue_events`, and `14` private infrastructure/control tables including `private.rate_limits`, `private.platform_feature_flags`, `private.online_booking_qa_clinics`, `private.clinical_qa_clinics`, `private.queue_qa_clinics`, `private.patient_only_accounts`, `private.clinic_*_counters`, `private.appointment_mutation_idempotency`, `private.visit_mutation_idempotency`, and `private.queue_mutation_idempotency`). Direct table mutations are revoked across application tables except column-restricted self-profile updates (`profiles(full_name, phone, avatar_url)`), routing business state transitions through thin `public.*` `SECURITY INVOKER` RPC wrappers backed by `private.*` `SECURITY DEFINER` implementations with `SET search_path = ''`.
- **Edge Proxy & SSR Defense:** `apps/web/lib/supabase/proxy.ts` refreshes JWT sessions (`getClaims()`), redirects unauthenticated users away from protected routes, exchanges raw invitation tokens (`?token=`) cleanly into an `HttpOnly` SHA-256 context cookie (`dc_pending_invite`), enforces no-store cache headers on sensitive routes (including `/book/*`), and issues per-request CSP nonces.
- **Strict Identity & Tenant Separation:** Authentication identity resides solely in `auth.users`. Clinic-scoped roles live in `clinic_members`; platform roles live separately in `platform_admins`. Future clinical tables will anchor to `clinic_members(clinic_id, id)` (`UNIQUE (clinic_id, id)`) alongside resource-level assigned-doctor RLS policies.

---

## 2. Threat Model

| Actor / Vector | Protected Asset | Primary Mitigations |
| :--- | :--- | :--- |
| Anonymous / unauthenticated internet client | Application tables, RPCs, staff metadata | Zero `anon` table/RPC privileges; fail-closed proxy redirects; RLS deny-by-default |
| Malicious authenticated non-member or cross-tenant member | Other clinics' staff, settings, audit history, invitations | Tenant-scoped RLS (`is_clinic_member`, `has_clinic_role`, `shares_active_clinic`); clinic authorization validated *before* clinic-scoped rate-limit consumption |
| Low-privilege clinic staff (`doctor`, `receptionist`, `manager`) | Owner actions, pending invites, role escalation, teammate contact PII | Owner-only RBAC permissions & RPC checks; managers limited to read-only `get_clinic_staff_directory`; self-targeted updates & owner assignment blocked at DB layer |
| Compromised/malicious client calling direct PostgREST REST API | `clinics.status`, `clinic_settings`, `audit_logs`, `clinic_members`, `clinic_invitations` | Table-level `INSERT/UPDATE/DELETE` revoked (`403`); `audit_logs` `BEFORE UPDATE/DELETE` immutability trigger; column-level `token_hash` & `profiles` ACLs; reserved slug & phone/URL `CHECK` constraints |
| Automated brute-force / RPC flooding / rollback abuse | `slug_check`, onboarding, invitations, membership ops | Server-controlled PostgreSQL fixed-window rate limits in `private.rate_limits` retained in the outer transaction alongside inner `SAVEPOINT` business rollback |
| Open redirects, spoofed proxy headers, referrer token leakage | Session redirects, callback URLs, invitation tokens | Fail-closed origin resolution ignoring untrusted `Host`/`X-Forwarded-Host`; `sanitizeRedirectPath`; `Referrer-Policy: no-referrer`; `HttpOnly` SHA-256 invite cookie |

---

## 3. Security Audit Findings & Remediation Status (Phase 2.5)

All 15 findings from the Phase 2.5 security audit are tracked below:

| ID | Severity | Finding | Status | Remediation Summary |
| :--- | :--- | :--- | :--- | :--- |
| **H-01** | High | Authenticated clients could directly insert or potentially mutate `audit_logs` | **RESOLVED** | Revoked `INSERT/UPDATE/DELETE/TRUNCATE` from `PUBLIC, anon, authenticated`; dropped `audit_logs_insert_scoped`; added `audit_logs_metadata_size_check` (`<= 16384` bytes); added `SECURITY INVOKER` `BEFORE UPDATE OR DELETE` trigger `private.prevent_audit_log_mutation()` blocking `anon`/`authenticated` without session GUC bypasses while preserving FK `ON DELETE SET NULL` & privileged cleanup |
| **H-02** | High | Lack of database/application rate limiting across RPCs without losing counters on failures | **RESOLVED** | Created `private.rate_limits` + `private.consume_rate_limit()` with server-controlled buckets, switched read-shaped RPCs to `VOLATILE` + `SQLSTATE 'PGRST'` HTTP 429, converted mutating RPCs to `RETURNS jsonb` using outer rate-limit updates retained until outer transaction completion alongside inner `SAVEPOINT` business subtransactions (`response.status`/`Retry-After`), updated `apps/web` callers |
| **M-01** | Medium | Unrestricted `profiles` `INSERT` and table-wide `UPDATE` + missing constraints & integrity checks | **RESOLVED** | Revoked `INSERT` and table-wide `UPDATE`; dropped `profiles_insert_own`; granted `UPDATE (full_name, phone, avatar_url)`; added `full_name`, `phone`, and `https://` `avatar_url` `CHECK` constraints aligned with `private.handle_new_user()`; added `public.get_user_profile_integrity_summary()` restricted to platform admins / `service_role` / privileged SQL |
| **M-02** | Medium | Pending custom SMTP inbox verification & Supabase Auth Leaked-Password Protection | **OPEN (External / Production Task)** | Live Resend SMTP inbox verification and enabling HaveIBeenPwned leaked-password protection (`auth_leaked_password_protection`, currently `WARN` in Advisor, requires Supabase Auth configuration / Pro plan verification) remain documented production tasks |
| **M-03** | Medium | Missing clickjacking, Permissions-Policy, HTTPS HSTS, `/auth`/`no-store`, and CSP protection | **RESOLVED (CSP in Report-Only)** | Configured `X-Frame-Options: DENY`, `Permissions-Policy`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store...` + `X-Robots-Tag`, runtime HTTPS-only `Strict-Transport-Security: max-age=31536000`, and dynamic per-request nonce `Content-Security-Policy-Report-Only`. CSP remains `Report-Only` pending live production domain/email-link staging soak verification |
| **M-04** | Medium | Direct `authenticated` `UPDATE` on `clinics.status` / `clinic_settings` + missing DB reserved slugs/phone/logo checks | **RESOLVED** | Revoked unused direct `INSERT/UPDATE/DELETE/TRUNCATE` on `public.clinics` and `public.clinic_settings` from `PUBLIC, anon, authenticated`; dropped direct `UPDATE` policies; added `private.is_reserved_clinic_slug()` + `clinics_slug_reserved_check` (31 reserved slugs matching TS), `clinics_phone_check`, `clinic_settings_logo_url_check` |
| **M-05** | Medium | `origin.ts` trusted arbitrary `Host`/`X-Forwarded-Host` fallback headers | **RESOLVED** | Hardened `apps/web/lib/auth/origin.ts` to require explicit valid HTTPS `SITE_URL`/`NEXT_PUBLIC_SITE_URL` in production (failing closed if missing/invalid), ignore untrusted `Host`/`X-Forwarded-Host` headers unless listed in `ALLOWED_APP_HOSTS`, and allow localhost only in dev or explicit local-test opt-in; updated `apps/web/.env.example` |
| **M-06** | Medium | Supabase Free tier (`tier_free`) lacks automated daily backups & PITR; no verified restore test | **MITIGATED (Procedure Documented; Restore Test Pending)** | Documented Free-tier limitations, encrypted logical `pg_dump` schedule, RPO/RTO targets, isolated restore verification procedure (which can be evaluated independently of purchasing a paid Supabase subscription), and Pro+PITR upgrade recommendation; live isolated restore execution remains pending |
| **L-01** | Low | `mapPgError` reflected raw PostgreSQL `error.message` for unexpected constraints/states | **RESOLVED** | Created `apps/web/lib/supabase/rpc-envelope.ts`, replaced raw error reflection in `apps/web/lib/rbac/actions.ts` and `apps/web/lib/onboarding/actions.ts` with a strict user-safe message whitelist + `RATE_LIMITED` handling |
| **L-02** | Low | Evaluate `ON DELETE RESTRICT` on `clinics.created_by` and `clinic_invitations.invited_by` | **ACCEPTED / PRESERVED** | Per architectural review decision, `ON DELETE RESTRICT` is intentionally preserved on `clinics.created_by` and `clinic_invitations.invited_by`; controlled account deletion / clinic ownership transfer will be built in a dedicated future lifecycle workflow |
| **L-03** | Low | Weak `clinic_invitations_status_timestamps_check` & actor `ON DELETE SET NULL` incompatibility | **RESOLVED** | Replaced `clinic_invitations_status_timestamps_check` with mutually exclusive state/timestamp constraints (`pending`, `expired`, `accepted`, `revoked`), `accepted_at >= created_at`, `revoked_at >= created_at`, while allowing `accepted_by`/`revoked_by` `NULL` for FK `ON DELETE SET NULL` compatibility |
| **L-04** | Low | Missing composite tenant key `(clinic_id, id)` on `clinic_members` & excess `set_updated_at()` grants | **RESOLVED** | Added `clinic_members_clinic_id_id_key` (`UNIQUE (clinic_id, id)`) for future tenant-aware clinical FKs; revoked `PUBLIC` and `anon` execute privileges on `public.set_updated_at()` |
| **I-01** | Info | Permissive `postgres` default ACLs in `public` / `private` schemas | **RESOLVED** | Applied `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public, private REVOKE ALL ON TABLES/SEQUENCES/FUNCTIONS FROM PUBLIC, anon, authenticated` without disturbing Supabase-managed schemas |
| **I-02** | Info | Initial `/invite/accept?token=...` URL could appear in HTTP/CDN/edge access logs | **DOCUMENTED** | Proxy strips `?token=` on first request into `dc_pending_invite`; deployment infrastructure log redaction for `?token` query parameters remains a production hardening task |
| **I-03** | Info | Low-traffic `unused_index` advisor notices & `FORCE ROW LEVEL SECURITY` impact | **DOCUMENTED / PRESERVED** | Retained Phase 2.4 covering indexes (`unused_index` expected on low-traffic DB) and intentionally kept table owner bypass without `FORCE ROW LEVEL SECURITY` to preserve `SECURITY DEFINER` triggers/RPCs safely |

---

## 4. Database Privileges & RLS Matrix

### Schema & Default Privileges
- Exposed Data API schema: `public` only (`private` schema is not exposed through PostgREST — verified HTTP `406 PGRST106` on `Accept-Profile` / `Content-Profile: private`; `PUBLIC` has zero `USAGE` on `private` and zero `EXECUTE` on `private` functions, `authenticated` retains `USAGE` on `private` for `SECURITY INVOKER` RLS predicates/RPC wrappers, and `anon` holds `USAGE` on `private` strictly for `get_public_clinic_booking_profile` and `get_public_doctor_available_slots` with `0` other `private.*` function grants or direct table privileges).
- Future objects created by migration role `postgres` in `public` and `private` default to **no grants** to `PUBLIC`, `anon`, or `authenticated` (`service_role` and `postgres` retained where applicable).

### Table & Column Access Matrix

| Table | `PUBLIC` / `anon` | `authenticated` SQL Grants | `authenticated` RLS Enforcement | `service_role` / `postgres` |
| :--- | :--- | :--- | :--- | :--- |
| `public.profiles` | None | `SELECT`, `UPDATE (full_name, phone, avatar_url)` (`INSERT`/`DELETE` & `id`/`created_at`/`updated_at` revoked) | Own profile, teammates (active `owner`/`manager` only), or `is_platform_admin()`; `UPDATE` own row only | Full (subject to `CHECK` constraints) |
| `public.clinics` | None | `SELECT` only (`INSERT`/`UPDATE`/`DELETE` revoked; `status`, `slug`, idempotency protected) | Active clinic member via `is_clinic_member(id)` or `is_platform_admin()` | Full (`handle_before_clinic_insert`, `handle_new_clinic` triggers) |
| `public.clinic_settings` | None | `SELECT` only (`INSERT`/`UPDATE`/`DELETE` revoked until Clinic Settings UI/RPC phase) | Active clinic member or `is_platform_admin()` | Full (`clinic_settings_mvp_*` & `logo_url` `CHECK` constraints) |
| `public.clinic_members` | None | `SELECT` only (`INSERT`/`UPDATE`/`DELETE` revoked; mutated solely via audited RPCs) | Self (`user_id = auth.uid()` including suspended/inactive), active `owner`/`manager`, or `is_platform_admin()` | Full (`guard_clinic_owner_*` sole-owner triggers) |
| `public.clinic_invitations` | None | `SELECT` on non-secret columns excluding `token_hash` (`INSERT`/`UPDATE`/`DELETE` revoked) | Active `owner` only (`has_clinic_role(clinic_id, ARRAY['owner'])`) | Full |
| `public.platform_admins` | None | `SELECT` only | Self (`user_id = auth.uid()`) or `is_platform_admin()` | Full |
| `public.audit_logs` | None | `SELECT` only (`INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` revoked) | Active `owner` (`clinic_id IS NOT NULL`) or `is_platform_admin()` | `INSERT`/maintenance; `UPDATE`/`DELETE` blocked for `anon`/`authenticated`/`authenticator` by `prevent_audit_log_mutation()` trigger |
| `public.doctor_profiles` | None | `SELECT` only | Self (`user_id = auth.uid()`) or clinic `owner`/`manager` (any association) or active clinic member (active association); excludes `platform_admins` | Full (`create_doctor_profile`, `update_doctor_profile` RPCs) |
| `public.clinic_doctors` | None | `SELECT` only | Self (`user_id = auth.uid()`), clinic `owner`/`manager`, or active clinic member for active doctors; excludes `platform_admins` | Full (`associate_doctor_with_clinic`, `update_clinic_doctor_*` RPCs) |
| `public.patients` | None | None *(direct `SELECT`/`INSERT`/`UPDATE`/`DELETE` revoked; RPC-only)* | Defense-in-depth `patients_select_authorized` active (`patients` / `clinic` / eligible member); `platform_admins` excluded | Full (`get_clinic_patients`, `get_clinic_patient_details`, `check_patient_duplicates`, `create_patient`, `update_patient`, `update_patient_status`) |
| `public.doctor_weekly_availability` & `public.doctor_schedule_exceptions` | None | None *(direct `SELECT`/`INSERT`/`UPDATE`/`DELETE` revoked; RPC-only)* | RLS enabled + restrictive `*_deny_direct` (`anon`, `authenticated`); `platform_admins` excluded | Full (`get_clinic_doctor_schedule`, `replace_doctor_weekly_schedule`, `get_doctor_schedule_exceptions`, `replace_doctor_date_schedule`, `get_doctor_available_slots`) |
| `public.appointments` | None | None *(direct `SELECT`/`INSERT`/`UPDATE`/`DELETE` revoked; RPC-only)* | `appointments_select_authorized` active (`appointments` + `clinic` + eligible member + own-doctor scoping); `platform_admins` excluded | Full (`create_appointment`, `create_online_appointment`, `get_clinic_appointments`, `get_clinic_appointment_details`, `get_clinic_appointment_summary`, `get_my_online_appointment_details*`; `guard_appointment_invariants()` trigger) |
| `public.patient_account_links` | None | None *(direct `SELECT`/`INSERT`/`UPDATE`/`DELETE` revoked; RPC-only)* | `patient_account_links_deny_all` (`anon`, `authenticated`); `guard_patient_account_link_invariants()` blocks link reactivation | Full (`get_my_online_booking_patients`, `create_online_appointment`) |
| `public.patient_visits`, `visit_vitals`, `visit_diagnoses`, `visit_prescriptions`, `prescription_items`, `visit_investigations`, `visit_amendments` | None | None *(direct `SELECT`/`INSERT`/`UPDATE`/`DELETE` revoked; RPC-only)* | Restrictive `*_deny_direct` / deny-all policies (`anon`, `authenticated`); before-triggers enforce post-finalization & addendum immutability | Full (`start_patient_visit`, `update_patient_visit_draft`, `save_visit_vitals`, `finalize_patient_visit`, `amend_finalized_visit`, `get_patient_visit`, `get_patient_visit_history`, `get_visit_prescription`; all gated by `check_clinical_launch_gate`) |
| `private.clinic_patient_counters`, `_appointment_counters`, `_visit_counters`, `_prescription_counters`, `appointment_mutation_idempotency`, `visit_mutation_idempotency`, `platform_feature_flags`, `online_booking_qa_clinics`, `clinical_qa_clinics`, `patient_only_accounts` | None | None (`private` schema, `REVOKE ALL` + `*_deny_all`) | N/A (`RLS` enabled on all 11 private tables with restrictive deny policies) | Full (`next_*_code`, idempotency ledgers, global launch gates, QA allowlists, OTP portal isolation) |
| `private.rate_limits` | None | None (`private` schema, `REVOKE ALL` + RLS enabled + restrictive `rate_limits_deny_anon_authenticated` on `anon`, `authenticated`) | N/A (not API-exposed) | Full (`consume_rate_limit`, `cleanup_expired_rate_limits`; no `FORCE ROW LEVEL SECURITY` so `postgres` `SECURITY DEFINER` counters & cleanup continue operating cleanly) |

---

## 5. Revised RPC Contracts & Transaction Safety

### Mutating RPC Contract (`RETURNS jsonb`)
To handle failed business attempts while retaining attempt counts (`private.rate_limits`) and rolling back failed clinic, membership, invitation, appointment, clinical, settings, and audit mutations atomically inside one database request, mutating RPCs return a canonical JSONB envelope:

```json
{
  "ok": true,
  "status": 200,
  "code": "OK",
  "message": "Operation summary",
  "retry_after_seconds": null,
  "data": {}
}
```

And set PostgREST transaction-local HTTP metadata:
- `200` on success (`data` carries exact previous row fields)
- `400` (`VALIDATION_ERROR`, `RESERVED_SLUG`) on invalid input
- `403` (`FORBIDDEN`, `MEMBERSHIP_RESTRICTED`, `RESTRICTED_MEMBERSHIP`) on authorization / restriction failure
- `409` (`CONFLICT`, `DUPLICATE_SLUG`, `IDEMPOTENCY_CONFLICT`, `ALREADY_ONBOARDED`, `INVALID_STATE`) on uniqueness/state conflicts
- `429` (`RATE_LIMITED`) with `Retry-After: <seconds>` response header when rate-limited

> **Client Parsing Note:** Because `@supabase/postgrest-js` places non-2xx HTTP response bodies in `error` (setting `data: null`), all Next.js Server Actions unwrap both `data` (`2xx`) and `error` (`4xx`/`429`) consistently via `parseRpcEnvelope()` in [`apps/web/lib/supabase/rpc-envelope.ts`](../apps/web/lib/supabase/rpc-envelope.ts).

### Transaction Rollback & Exception Boundaries
1. **Authorization Before Clinic-Scoped Metering:** All 5 clinic-scoped RPCs validate `auth.uid()`, clinic existence/`active` status, and active `owner` membership *before* calling `private.consume_rate_limit()`, preventing non-owners from consuming a clinic's quota (`403`).
2. **Single Outer Transaction + Inner `SAVEPOINT` Subtransaction:** PostgreSQL **does not** independently commit `private.consume_rate_limit()` counters inside a PL/pgSQL function. Instead, the outer wrapper increments `private.rate_limits` and acquires/retains its row lock inside the single outer transaction until completion, while the inner `execute_*` body executes validation and business writes inside a PL/pgSQL `BEGIN ... EXCEPTION` subtransaction (`SAVEPOINT`). Expected business SQLSTATEs (`22023`, `23514`, `23505`, `42501`, `P0001`, `P0002`, `23503`) roll back only the inner subtransaction's business mutations and audit rows so the outer rate-limit attempt count persists when the outer HTTP request transaction commits.
3. **Unexpected Errors (Unmasked) & Concurrency Scope:** Deadlocks (`40P01`), serialization failures (`40001`), and infrastructure/connection failures (`53*`/`XX*`) are intentionally **not** caught by `WHEN OTHERS`; PostgreSQL aborts and rolls back the entire outer transaction (including the rate-limit increment and all held locks) and raises normally without silent swallowing. Observed lock hierarchies reduce lock-inversion risk without claiming formal deadlock freedom across arbitrary production workloads.
4. **No Unthrottled Overloads:** Previous `RETURNS clinics` / `RETURNS TABLE` signatures were explicitly `DROP`ped before recreating `RETURNS jsonb` functions; verified `0` duplicate function signatures in `public`.

---

## 6. Rate Limiting Implementation & Known Limitations

| Operation | Bucket Key | Subject | Threshold | Window | RPC Return Mechanism |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Slug availability check | `slug_check` | `auth.uid()` | 30 requests | 60s | `VOLATILE boolean`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` on `#31+` |
| Clinic creation | `clinic_create` | `auth.uid()` | 10 attempts | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Invite create / regenerate | `invite_write` | `<clinic_id>:<auth.uid()>` | 20 operations | 3600s (1h) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Invite inspect | `invite_inspect` | `auth.uid()` | 30 attempts | 600s (10m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` on `#31+` |
| Invite accept | `invite_accept` | `auth.uid()` | 30 attempts | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Invite revoke | `staff_revoke` | `<clinic_id>:<auth.uid()>` | 60 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Member role update | `staff_role_update` | `<clinic_id>:<auth.uid()>` | 60 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Member status update | `staff_status_update` | `<clinic_id>:<auth.uid()>` | 60 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Doctor self-service profile write | `doctor_profile_write` | `auth.uid()` | 10 attempts | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Clinic doctor associate / config / status | `clinic_doctor_manage` | `<clinic_id>:<auth.uid()>` | 30 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Patient directory read (`get_clinic_patients`) | `patient_directory_read` | `<clinic_id>:<auth.uid()>` | 120 requests | 600s (10m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Patient detail read (`get_clinic_patient_details`) | `patient_detail_read` | `<clinic_id>:<auth.uid()>` | 90 requests | 600s (10m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Patient duplicate check (`check_patient_duplicates`) | `patient_duplicate_check` | `<clinic_id>:<auth.uid()>` | 60 requests | 600s (10m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Patient registration (`create_patient`) | `patient_create` | `<clinic_id>:<auth.uid()>` | 60 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Patient update (`update_patient`) | `patient_update` | `<clinic_id>:<auth.uid()>` | 90 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Patient archive/restore (`update_patient_status`) | `patient_status_update` | `<clinic_id>:<auth.uid()>` | 30 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Schedule / exception read (`get_clinic_doctor_schedule`, `get_doctor_schedule_exceptions`) | `schedule_read` | `<clinic_id>:<auth.uid()>` | 120 requests | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Available slot calculation (`get_doctor_available_slots`) | `schedule_slots_read` | `<clinic_id>:<auth.uid()>` | 180 requests | 600s (10m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Weekly schedule replacement (`replace_doctor_weekly_schedule`) | `schedule_write` | `<clinic_id>:<auth.uid()>` | 30 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Whole-date exception replacement (`replace_doctor_date_schedule`) | `schedule_exception_write` | `<clinic_id>:<auth.uid()>` | 60 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Staff appointment booking (`create_appointment`) | `appointment_create` | `<clinic_id>:<auth.uid()>` | 60 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Appointment directory read (`get_clinic_appointments`) | `appointment_list_read` | `<clinic_id>:<auth.uid()>` | 120 requests | 600s (10m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Appointment detail read (`get_clinic_appointment_details`) | `appointment_detail_read` | `<clinic_id>:<auth.uid()>` | 90 requests | 600s (10m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Appointment summary read (`get_clinic_appointment_summary`) | `appointment_summary_read` | `<clinic_id>:<auth.uid()>` | 120 requests | 600s (10m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Public clinic profile (`get_public_clinic_booking_profile`) | `public_anon_profile_read` | `v_clinic.id::text` | 300 requests | 60s (1m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Public invalid slug guard (`get_public_clinic_booking_profile` / `_slots`) | `public_invalid_slug` | `'invalid_slug_lookup'` *(constant cardinality guard)* | 120 requests | 60s (1m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Public anon slot lookup (`get_public_doctor_available_slots`) | `public_anon_slots_read` | `v_clinic.id::text` | 600 requests | 60s (1m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Authenticated public slot lookup (`get_public_doctor_available_slots`) | `public_user_slots_read` | `<clinic_id>:<auth.uid()>` | 60 requests | 60s (1m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Online linked patients list (`get_my_online_booking_patients`) | `online_patient_list_read` | `<clinic_id>:<auth.uid()>` | 60 requests | 600s (10m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Online appointment create (`create_online_appointment`, per clinic) | `online_appointment_create` | `<clinic_id>:<auth.uid()>` | 10 attempts | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Online appointment create (`create_online_appointment`, global account) | `online_appointment_create_global` | `auth.uid()` | 20 attempts | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Online confirmation read (`get_my_online_appointment_details*`) | `online_detail_read` | `<clinic_id>:<auth.uid()>` | 90 requests | 600s (10m) | `VOLATILE TABLE`; `SQLSTATE 'PGRST'` HTTP 429 + `Retry-After` |
| Clinic online settings write (`update_clinic_online_booking_settings`) | `clinic_settings_write` | `<clinic_id>:<auth.uid()>` | 20 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |
| Patient portal enrollment (`enroll_patient_portal_account`) | `account_portal_enroll` | `auth.uid()` | 20 operations | 600s (10m) | `RETURNS jsonb` + `response.status=429` + `Retry-After` |

- **Ordinary Staff Reads Kept Unmetered vs. Sensitive Patient Reads:** `get_clinic_staff_directory` and `get_user_profile_integrity_summary` remain `STABLE` without DB counter writes to avoid write amplification on staff views. In Phase 3.2, patient demographic reads (`get_clinic_patients`, `get_clinic_patient_details`, `check_patient_duplicates`) are intentionally `VOLATILE` and metered in `private.rate_limits` (`120`/`90`/`60` per `600s`) to curb tenant-wide PII enumeration while avoiding blocking normal front-desk workflows; production CDN/WAF edge IP/ASN throttling remains required for anonymous/public endpoints.
- **Fixed-Window Boundary Burst Limitation:** Fixed tumbling epoch windows allow up to `2x` limit across a window boundary edge (e.g., at `t = 59s` and `t = 61s`). Accepted as a low-complexity MVP trade-off.
- **Idempotency Replay Trade-Off:** Matching authorized `create_clinic_with_owner` retries (validated for active eligibility first and matching SHA-256 `onboarding_request_hash`) succeed unmetered so network retries after clinic creation still return the original clinic. While cheap (`SELECT` on indexed PK/key), repeated identical replays by an active user are not DB-throttled (`WAF`/edge rate limits recommended in production).
- **Bounded Storage & Cleanup:** `private.rate_limits` enables RLS (`20261224133953_phase_3_2_rate_limits_rls_hardening.sql`) with restrictive policy `rate_limits_deny_anon_authenticated` (`anon`, `authenticated`), revokes all grants from `PUBLIC`/`anon`/`authenticated`, and omits `FORCE ROW LEVEL SECURITY` so `postgres`-owned `SECURITY DEFINER` rate-limit functions (`consume_rate_limit`, `cleanup_expired_rate_limits`) continue operating smoothly. It indexes `expires_at` (`rate_limits_expires_at_idx`); new window insertions perform small opportunistic indexed purges (`LIMIT 25` on ~10% of new windows after 1h grace), supplemented by administrative `private.cleanup_expired_rate_limits(p_grace_interval, p_batch_limit)` restricted to `postgres`/`service_role`/platform admins.

---

## 7. Profile Integrity Monitoring

- Trigger `on_auth_user_created` (`private.handle_new_user()`) atomically inserts normalized `(id, full_name, phone, avatar_url)` rows into `public.profiles`. Malformed signup metadata (`full_name` < 2 or > 100 trimmed chars, control characters, unsafe/non-HTTPS `avatar_url`, invalid `phone`) fails `public.profiles` `CHECK` constraints (`23514`), rolling back `auth.users` insertion cleanly without orphaned accounts.
- `public.get_user_profile_integrity_summary()` returns **aggregate-only** metrics (`auth_users_count`, `profiles_count`, `missing_profiles_count`, `orphan_profiles_count`, `checked_at`) with zero PII or auth metadata, restricted strictly to platform admins, `service_role`, and direct privileged SQL sessions (`42501` for ordinary authenticated users and `401` for `anon`).

---

## 8. Trusted Origin & Security Headers (CSP)

- **Origin Resolution (`apps/web/lib/auth/origin.ts`):** Requires valid HTTPS `SITE_URL` or `NEXT_PUBLIC_SITE_URL` in production, throws (fails closed) if missing, malformed, non-HTTPS, or targeting localhost (unless explicitly enabled for isolated local testing via `ALLOW_LOCALHOST_ORIGIN=true`), and ignores forged `Host`/`X-Forwarded-Host` values unless allowlisted in `ALLOWED_APP_HOSTS`.
- **HTTP Headers (`apps/web/next.config.ts` & `apps/web/lib/supabase/proxy.ts`):**
  - `X-Frame-Options: DENY`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
  - `Cache-Control: private, no-store, no-cache, max-age=0, must-revalidate`, `Pragma: no-cache`, and `X-Robots-Tag: noindex, nofollow, noarchive` on `/auth/*`, `/book/*`, `/my-appointments`, `/invite/*`, `/dashboard/*`, `/onboarding/*`, `/post-auth/*`, `/reset-password/*`, and `/verify-email/*`
  - `Strict-Transport-Security: max-age=31536000` (emitted dynamically in production HTTPS deployments only; excludes `includeSubDomains` and `preload` until domain scope is verified)
  - `Content-Security-Policy-Report-Only`:
    - `default-src 'self'`
    - `script-src 'self' 'nonce-<per-request-base64>' 'strict-dynamic'` (`'unsafe-eval'` included in local development HMR only; **omitted in production**)
    - `style-src 'self' 'unsafe-inline'` *(documented exception required for Ant Design 6 / `@ant-design/cssinjs` SSR and runtime CSS-in-JS styles)*
    - `img-src 'self' data: blob: https:`
    - `font-src 'self' data:`
    - `connect-src 'self' https://wlnguubhwjovjoolnrig.supabase.co wss://wlnguubhwjovjoolnrig.supabase.co` *(derived from `NEXT_PUBLIC_SUPABASE_URL`)*
    - `object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; frame-src 'none'` (`upgrade-insecure-requests` on HTTPS production only)
- **Why Report-Only for Now:** Verified `0` blocking violations locally against compiled `next start` across auth, onboarding, dashboard, staff, doctors, patients, and invite pages (`100%` SSR `<script nonce>` coverage). DevTools/Console emits an expected non-blocking `Report-Only` notice for `'unsafe-eval'`, traced in compiled client chunk analysis to bundled module `8979` (`is-generator-function` performing a `try { Function("return function*() {}")() } catch` check pulled transitively via the Node `util` browser polyfill). Moving to enforced `Content-Security-Policy` is deferred until a staging/production soak test runs with real custom domain HTTPS, live SMTP email callback/recovery flows, and telemetry collection (`report-to`/`report-uri`).

---

## 9. Backup & Disaster Recovery Strategy (Supabase Free Plan)

### Current Plan Capabilities (Observed on `wlnguubhwjovjoolnrig` / Org `uxlzyapipinmaxmfrkvl`)
- **Plan:** Supabase Free (`tier_free`) in `ap-south-1`.
- **Encryption & WAL:** PostgreSQL enforces TLS (`ssl: on`), `scram-sha-256`, `wal_level: logical`, `archive_mode: on` (infra-managed).
- **Critical Limitation:** **Automated daily backups and Point-in-Time Recovery (PITR) are NOT included on the Free plan.**

### Logical Backup & Restore Policy (Free-Tier Pre-Upgrade Control)
- **Backup Scope:** Logical SQL/custom-format dump covering application schemas (`public`, `private`) + authentication schema (`auth`) + migration metadata (`supabase_migrations`) via Supabase direct DB connection string (read-only/admin backup runner in CI or encrypted workstation; **never** commit credentials or unencrypted dumps), plus exported Auth/project configuration documentation (`supabase/config.jsonc`, URL templates, SMTP config checklist).
- **Frequency & Retention:** Daily automated encrypted logical backup + pre-migration snapshot before every DDL change (`age`/`gpg`/KMS AES-256 encryption at rest in private object storage, minimum 30-day retention).
- **Initial MVP Targets:** Proposed **RPO <= 24 hours** (daily encrypted dump) and **RTO <= 2 hours** (provision fresh project/branch + replay migrations/logical restore + verify DNS/env), upgrading to **RPO <= 5 minutes / PITR** upon switching to Supabase Pro + PITR before onboarding live clinical patients.
- **Isolated Restore Verification Procedure (Pending Execution — Independent of Paid Upgrade):**
  Manual encrypted logical backup and restore verification testing can be evaluated **independently of purchasing a paid Supabase subscription** (for example against a disposable isolated PostgreSQL 17 instance or temporary test database):
  1. Provision an isolated disposable Supabase project or local PostgreSQL 17 instance matching extensions (`pgcrypto`, `uuid-ossp`, `pg_stat_statements`).
  2. Decrypt dump locally/in ephemeral runner; restore schemas (`pg_restore` / `psql`) strictly into the **isolated** test instance (never overwrite production `wlnguubhwjovjoolnrig`).
  3. Run `public.get_user_profile_integrity_summary()`, verify row counts across `auth.users` & all 7 `public` tables, validate sample RLS queries & RPC calls, then destroy temporary decrypted artifacts.
  *Note: No backup recovery claim is made until an actual isolated restore test has passed.*
- **Migration Recovery & Accidental Deletion:** Never run `db reset` in production; remediate broken migrations via forward-only corrective migrations, and restrict destructive maintenance (`audit_logs`, `clinics`, `auth.users` cleanup) to double-verified exact UUID transactions with `lock_timeout` / `statement_timeout`.

---

## 10. Healthcare Data Privacy Readiness (Technical Security vs. Compliance)

> **Important Distinction:** The controls below represent **technical engineering security readiness** only. They do **not** constitute legal advice or verified regulatory compliance with **India's Digital Personal Data Protection Act (DPDP Act, 2023)**, **ABDM (Ayushman Bharat Digital Mission) / DISHA**, or clinical records retention laws—which require legal review, clinic privacy policies, and organizational governance prior to live patient rollout.

Planned architectural controls before launching Phase 3+ patient/clinical modules:
- **Minimum Necessary Access & Role Isolation:** Keep `receptionist` limited to scheduling/demographic intake (`patients.view`, `patients.register`) without clinical notes (`clinical_records.access`), and exclude `platform_admins` and administrative `manager` roles from unrestricted patient chart reads.
- **Assigned-Doctor Authorization:** Anchor future `doctors`, `patients`, `appointments`, and `encounters` to `clinic_members(clinic_id, id)` with explicit database RLS checking tenant (`clinic_id`), active clinic/member status, AND care-team/appointment assignment before granting PHI/health data reads.
- **Consent & Retention Controls:** Model explicit patient digital consent / data notice timestamps cleanly prior to storing clinical encounters, align erasure/anonymization with mandatory statutory medical-record retention periods (separate from operational staff logs), and never log PHI/diagnoses inside `audit_logs.metadata` (keep audit metadata limited to entity IDs and action codes) or application server logs.
- **Medical Document & Export Controls:** Store future uploaded scans/prescriptions strictly in private Supabase Storage buckets using clinic-prefixed paths, short-lived signed URLs, malware/MIME validation, strict clinic-owner authorization for bulk data exports, TLS in transit (`HTTPS` + Postgres `ssl`), and cloud encryption at rest.

---

## 11. Incident Response Runbook

1. **Detection & Triage:** Monitor Supabase Auth/Postgres logs, `public.get_user_profile_integrity_summary()` (missing/orphan accounts), `public.audit_logs` anomalies, and CSP Violation reports.
2. **Containment:** Suspend compromised clinic memberships (`update_clinic_member_status(..., 'suspended')`), revoke active sessions via Supabase Auth admin (`Sign out`), rotate any exposed project keys/SMTP API keys immediately, and place affected clinic status to `suspended` via authorized admin workflow if tenant compromise is suspected.
3. **Preservation & Investigation:** Preserve `public.audit_logs` (append-only under trigger protection), PostgreSQL logs, and Next.js access logs before modifying data; never alter `audit_logs` during forensic review.
4. **Recovery & Notification:** Patch root cause via incremental migration/deployment, verify baseline data integrity, rotate impacted credentials, and trigger legal/clinic stakeholder notification workflows per applicable law.

---

## 12. Production Deployment Checklist (Remaining Pre-Launch Blockers)

- [x] Phase 2.5–3.7 database migrations applied (`86/86` synchronized across `22` public and `11` private RLS-enabled tables, including append-only `appointment_events`, `appointment_mutation_idempotency`, RPC-only `patient_visits`/`visit_*` clinical records with hardened `prevent_visit_amendment_mutation()`, immediate `auth.sessions` revocation enforcement in `assert_active_staff_session()`, and zero client clinical storage), keeping `private.platform_feature_flags.online_booking_launch_enabled = false` and `clinical_consultations_launch_enabled = false` until public launch gates below are cleared ([`docs/ONLINE-BOOKING.md`](./ONLINE-BOOKING.md), [`docs/APPOINTMENT-LIFECYCLE.md`](./APPOINTMENT-LIFECYCLE.md), [`docs/CONSULTATIONS.md`](./CONSULTATIONS.md))
- [x] Default-disabled Clinical Production Launch Gate implemented (`clinical_consultations_launch_enabled = false` + `private.clinical_qa_clinics` allowlist empty + Next.js/RPC gate checks verified across all 14 live checks and 3 viewports; `online_booking_launch_enabled` and `clinical_consultations_launch_enabled` remain `false` for production launch safety; [`docs/CONSULTATIONS.md`](./CONSULTATIONS.md) §6)
- [x] Fail-closed `SITE_URL` / `NEXT_PUBLIC_SITE_URL` production origin enforcement & security headers deployed (`CSP` in `Report-Only`)
- [x] `npm audit` & `npm audit --omit=dev` clean (`0` vulnerabilities) and `npx turbo run test lint check-types build --force` passing
- [ ] **Configure Custom SMTP (Resend) & verify real inbox delivery** for signup, verification resend, password recovery, and Phase 3.5 passwordless email OTP links
- [ ] **Configure Cloudflare Turnstile (`NEXT_PUBLIC_TURNSTILE_SITE_KEY` / Supabase Auth Captcha) and WAF rate limits on `/book/*` & OTP endpoints** before flipping `online_booking_launch_enabled = true` *(interactive browser UI QA completed via Chrome DevTools & Playwright; live inbox OTP delivery remains gated on SMTP)*
- [ ] **Enable Leaked-Password Protection** (`auth_leaked_password_protection`) in Supabase Auth (and confirm plan eligibility / Pro upgrade)
- [ ] **Execute isolated encrypted backup & restore verification test** (can be evaluated independently of purchasing a paid Supabase subscription) and upgrade to **Supabase Pro + PITR** for automated managed backups/PITR before live clinic/patient onboarding
- [ ] **Run staging CSP soak verification** on HTTPS custom domain and promote `Content-Security-Policy-Report-Only` to enforced `Content-Security-Policy`
- [ ] **Configure production WAF/Edge rate limits & query-parameter log scrubbing** for `?token` on `/invite/accept` and ordinary read endpoints
- [ ] **Complete privileged multi-session concurrency test** in staging where `service_role` / isolated DB runner is authorized
- [ ] **Legal & DPDP/ABDM compliance review** prior to collecting live patient personal/clinical data


---

## Phase 4.1 Queue Operations Security & Isolation

- **6 New RPC-Only Tables with Zero Client Grants:** `public.clinic_queues`, `public.queue_tokens`, `public.queue_events`, `private.clinic_queue_counters`, `private.queue_mutation_idempotency`, and `private.queue_qa_clinics` all enable RLS with `*_deny_all` policies and zero `PUBLIC`/`anon`/`authenticated` grants.
- **Launch Gate & Gate-Revocation Invariant:** `queue_operations_launch_enabled = false` globally; anti-enumeration gate checks reject non-members cleanly before feature checks, while `finalize_patient_visit` completes open `in_consultation` tokens safely if the queue gate is disabled.
- **Cross-Ledger Idempotency & Shared Advisory Serialization:** `clinic_mut_idem:` serializes across appointment, clinical, and queue mutation idempotency ledgers; `queue_dispatch:` and `doctor_booking` advisory locks obey the canonical rank hierarchy in [`docs/QUEUE-OPERATIONS.md`](./QUEUE-OPERATIONS.md).
- **Slip Security (`no-store`, `noindex`, Privacy Minimization):** `/dashboard/queue/tokens/[tokenId]/slip` renders strictly non-PII operational slip fields (`clinic_name`, `token_number`, `doctor_professional_name`, `room_label`, date, check-in time — excluding `APT-*`, `PAT-*`, patient names, clinic phone/address, and doctor specialization) without re-allocating counters on reprint.
