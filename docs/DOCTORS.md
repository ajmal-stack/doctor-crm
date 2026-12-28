# Doctor CRM — Phase 3.1 Doctor Profile Management

This document details the architecture, PostgreSQL schema, authorization boundaries, lifecycle synchronization triggers, rate limiting, UI routes, and verification results for **Phase 3.1 — Doctor Profile Management** on Supabase project `wlnguubhwjovjoolnrig`.

---

## 1. Architectural Decisions

1. **Doctor Account Linkage (Option A):** `public.doctor_profiles.user_id` is `NOT NULL` and `UNIQUE` referencing `public.profiles(id) ON DELETE RESTRICT`. Every doctor in Doctor CRM must hold a registered, verified account (`email_confirmed_at IS NOT NULL`) and an active eligible clinic membership (`owner` or `doctor`) in an active clinic. No unregistered placeholder doctors or manual account-claim flows exist.
2. **Strictly Self-Service Professional Identity (`doctor_profiles`):**
   - `create_doctor_profile` and `update_doctor_profile` derive identity strictly from `(select auth.uid())` and validate email confirmation + `private.has_eligible_doctor_membership(v_user_id)` directly in PostgreSQL (`42501` if ineligible or unverified).
   - Clinic owners cannot create, overwrite, or modify another doctor's shared `doctor_profiles` credentials or clinical biography. Practicing clinic owners may create and edit their own shared `doctor_profiles` row.
3. **Separated Multi-Clinic Operational Settings (`clinic_doctors`):**
   - Links a clinic (`clinics`), clinic membership (`clinic_members`), and professional profile (`doctor_profiles`) through composite foreign keys enforcing tenant and user consistency.
   - A single practitioner can be associated with multiple clinics independently with separate `consultation_fee`, `appointment_duration`, and `status` values per clinic, while clinic currency (`clinic_settings.currency`) comes from each clinic's configuration.
4. **MVP Preferences Parity:** `clinic_doctors.appointment_duration` enforces `IN (10, 15, 20, 30)` (initialized from `clinic_settings.appointment_duration` if omitted during association), `consultation_fee` is `numeric(10, 2)` checked for finite values `0.00..1000000.00` rounded to 2 decimal places, and `online_booking_enabled` is locked to `false` at both UI and database constraint levels.
5. **Practitioner Role Eligibility:** Only clinic memberships with `role IN ('owner', 'doctor')` and `status = 'active'` in an `'active'` clinic are eligible to practice or create a professional profile. `manager` and `receptionist` roles cannot hold clinical practitioner eligibility.
6. **Platform Administrator Boundary:** `platform_admins` do **not** receive unrestricted `SELECT` or clinical mutation access on `doctor_profiles` or `clinic_doctors`.

---

## 2. Database Objects & Migrations

- **Applied Phase 3.1 Migrations (`14/14` local and remote matched):**
  1. `20261224114007_phase_3_1_doctor_profile_management.sql` — tables, constraints, triggers, RLS, rate-limit buckets, and RPCs *(an initial pre-commit syntax validation failure rolled back cleanly prior to application and left zero migration state)*.
  2. `20261224121714_phase_3_1_doctor_fk_indexes.sql` — added covering composite FK indexes `clinic_doctors_doctor_user_idx (doctor_profile_id, user_id)` and `clinic_doctors_member_composite_idx (clinic_id, user_id, clinic_member_id)`, and dropped the redundant single-column prefix index `clinic_doctors_doctor_profile_idx`, clearing both Performance Advisor `0001_unindexed_foreign_keys` notices without redundant index write overhead.

### Tables & Enums
- **Enum `public.clinic_doctor_status`:** `'active' | 'inactive' | 'suspended'`
- **Constraint on `public.clinic_members`:** `clinic_members_clinic_user_id_key UNIQUE (clinic_id, user_id, id)` to anchor tenant-safe composite foreign keys.
- **`public.doctor_profiles`:**
  - Columns: `id`, `user_id` (`NOT NULL UNIQUE` → `profiles.id` `ON DELETE RESTRICT`), `professional_name` (2–120), `specialization` (2–120), `qualifications` (2–240), `registration_number` (uppercase/no-whitespace alphanumeric/`/`/`-` 3–64, nullable), `registration_council` (2–120, nullable), `years_of_experience` (`0..80`, nullable), `bio` (1–1500 excluding unsafe control chars, nullable), `created_at`, `updated_at`.
  - `doctor_profiles_reg_pair_check`: ensures `registration_number` and `registration_council` are either both provided or both `NULL`.
  - `doctor_profiles_reg_lookup_idx`: **non-unique** partial index on `(lower(registration_council), registration_number)` allowing self-reported unverified entries without registration collisions locking out genuine practitioners.
  - **`public.clinic_doctors`:**
    - Columns: `id`, `clinic_id`, `doctor_profile_id`, `clinic_member_id`, `user_id`, `consultation_fee numeric(10,2)`, `appointment_duration integer`, `schedule_version integer` *(added in Phase 3.3 `20261224143211`)*, `online_booking_enabled boolean`, `status public.clinic_doctor_status`, `created_at`, `updated_at`.
  - Composite Foreign Keys (`ON DELETE RESTRICT`):
    - `clinic_doctors_doctor_user_fkey`: `(doctor_profile_id, user_id) REFERENCES public.doctor_profiles(id, user_id)`
    - `clinic_doctors_member_composite_fkey`: `(clinic_id, user_id, clinic_member_id) REFERENCES public.clinic_members(clinic_id, user_id, id)`
  - Uniqueness & Future Tenant Key:
    - `clinic_doctors_clinic_doctor_key UNIQUE (clinic_id, doctor_profile_id)`
    - `clinic_doctors_clinic_member_key UNIQUE (clinic_id, clinic_member_id)`
    - `clinic_doctors_clinic_id_id_key UNIQUE (clinic_id, id)` (prepared for tenant-scoped composite FKs in future Phase 3+ appointment, schedule, and visit tables)

### Self-Reported Credential Handling
Registration numbers and medical councils are displayed permanently with `"Self-reported — not verified"` badges and disclosures in all directory, detail, and edit views. Doctor CRM does not represent self-entered registration numbers as verified NMC/HPR/state council credentials.

### Data Retention & `ON DELETE RESTRICT` Implications
- `doctor_profiles.user_id` and `clinic_doctors` foreign keys intentionally specify `ON DELETE RESTRICT` to prevent accidental loss of clinical practitioner history tied to future appointments, prescriptions, and encounters.
- **Future Account Deletion Impact:** Because `profiles` cascades from `auth.users(id) ON DELETE CASCADE`, deleting an authenticated practitioner account will fail at the database layer while `doctor_profiles` or `clinic_doctors` rows exist. Future self-service account deletion or clinic offboarding workflows must explicitly deactivate (`inactive`) clinic doctor associations and implement an approved clinical anonymization/retention archival policy rather than hard-deleting `auth.users` or clinical rows directly.

---

## 3. Lifecycle Synchronization & Concurrency Controls

- **BEFORE Trigger (`guard_clinic_doctor_invariants`):**
  - Blocks reassigning identity fields (`clinic_id`, `doctor_profile_id`, `clinic_member_id`, `user_id`) on `UPDATE` (`42501`).
  - Rejects inserting or keeping `status = 'active'` unless the parent clinic is `'active'` (`FOR SHARE`) and the linked `clinic_members` row is `'active'` with `role IN ('owner', 'doctor')` (`FOR SHARE`).
- **AFTER Trigger (`sync_clinic_doctor_on_member_change` on `clinic_members`):**
  - Membership `status -> 'inactive'` forces `clinic_doctors.status -> 'inactive'` (`reason: member_deactivated`).
  - Role demotion out of `('owner', 'doctor')` forces `clinic_doctors.status -> 'inactive'` (`reason: member_role_ineligible`).
  - Membership `status -> 'suspended'` suspends active `clinic_doctors` (`reason: member_suspended`).
  - **No Automatic Reactivation:** Reactivating a suspended member or promoting a member back to `doctor`/`owner` intentionally leaves `clinic_doctors.status` suspended/inactive until a clinic owner explicitly invokes `update_clinic_doctor_status(..., 'active')` while all eligibility preconditions hold (without creating duplicate `clinic_doctors` rows).
- **Online Booking Opt-In Toggle (`Phase 3.5`):** The temporary MVP constraint forcing `clinic_doctors.online_booking_enabled = false` was lifted in Phase 3.5 (`20261225200930`). Active `owner`s configure per-practitioner `online_booking_enabled` via `associate_doctor_with_clinic` and `update_clinic_doctor_settings`, subject to the clinic's online booking toggle and platform-wide `online_booking_launch_enabled` launch gate (`docs/ONLINE-BOOKING.md`).
- **`clinic_doctors` Configuration, Duration Protection & Revision Synchronization (Phase 3.3–3.4 Update):**
  - `get_clinic_doctors` and `get_clinic_doctor_details` expose `schedule_version` (`integer >= 1`) cleanly to directory, detail, edit, and scheduling workspaces.
  - `update_clinic_doctor_settings` (`20261224192111` & `20261225105531`) accepts `p_expected_schedule_version integer DEFAULT NULL`: modifying `appointment_duration` strictly requires a non-null matching `p_expected_schedule_version` (`HTTP 400 VALIDATION_ERROR` when omitted or `NULL`; `HTTP 409 STALE_WRITE` when mismatched), rejects duration changes with `HTTP 409 BOOKED_APPOINTMENTS_CONFLICT` while active future `public.appointments` exist for that clinic doctor, and increments `schedule_version` once on success. Non-duration updates (`consultation_fee`, `online_booking_enabled`) preserve existing appointment fee snapshots (`public.appointments.consultation_fee` captured at booking time), remain backward compatible when `p_expected_schedule_version` is omitted/`NULL`, and return `HTTP 409 STALE_WRITE` if a mismatched version is supplied. Note that updating a doctor's fee while staff hold an open booking draft triggers `HTTP 409 FEE_CHANGED` at booking confirmation so staff explicitly review and reconfirm the updated fee.
- `/dashboard/doctors/[doctorId]` provides direct role-scoped **Manage Schedule** (Owner/Manager) and **View Schedule** (active Receptionist or own active Doctor) navigation to `/dashboard/schedules/[doctorId]`, and appointment bookings link back here from `/dashboard/appointments/[appointmentId]`. See [`docs/SCHEDULES.md`](./SCHEDULES.md) and [`docs/APPOINTMENTS.md`](./APPOINTMENTS.md).

---

## 4. Authorization, Privacy & Audit Logging

### Clinic Permission Boundaries (`apps/web/lib/rbac/permissions.ts`)
| Permission | Owner | Manager | Doctor | Receptionist |
| :--- | :---: | :---: | :---: | :---: |
| `doctors.view` (active roster + own row) | Allow | Allow | Allow | Allow |
| `doctors.history.view` (suspended/inactive clinic roster) | Allow | Allow | Deny (own only) | Deny |
| `doctor_profile.create_self` (own profile when active owner/doctor) | Allow | Deny | Allow | Deny |
| `doctor_profile.edit_own` (own shared `doctor_profiles`) | Allow | Deny | Allow | Deny |
| `doctors.associate` | Allow | Deny | Deny | Deny |
| `doctors.configure` (clinic fee & slot duration) | Allow | Deny | Deny | Deny |
| `doctors.status.update` (suspend / deactivate / reactivate) | Allow | Deny | Deny | Deny |

### Directory Privacy & Scoped Lookup
- `get_clinic_doctors`, `get_clinic_doctor_details`, and `get_associable_clinic_doctors` expose zero authentication `email` addresses, personal `phone` numbers, or unrelated clinic associations.
- Direct REST `INSERT`, `UPDATE`, and `DELETE` privileges on `doctor_profiles` and `clinic_doctors` are completely revoked from `PUBLIC`, `anon`, and `authenticated`. All mutations execute through `public.*` `SECURITY INVOKER` wrappers calling locked `private.*` `SECURITY DEFINER` implementations (`set search_path = ''`).

### Rate Limiting & Audit Hygiene
- **`doctor_profile_write`:** `10` attempts / `600s` per `auth.uid()` (outer transaction counter persistence + HTTP `429` + `Retry-After`).
- **`clinic_doctor_manage`:** `30` operations / `600s` per `<clinic_id>:<auth.uid()>` (covering associate, settings update, and status updates).
- **`audit_logs` events:** `doctor_profile.created`, `doctor_profile.updated`, `clinic_doctor.associated`, `clinic_doctor.settings_updated`, and `clinic_doctor.status_updated` record only entity IDs, booleans, changed field names, fee/duration deltas, and status transitions — never raw registration numbers, medical councils, bios, emails, or phones.

---

## 5. Dashboard Routes & UI Architecture

All routes live inside `DashboardShell` under `/dashboard/doctors` (`Workspace` navigation group) and validate clinic context and RBAC on the server:
- `/dashboard/doctors` — Clinic doctor directory with search, owner/manager-only status filter, desktop Ant Design table, zero-overflow mobile cards, and role-scoped action controls.
- `/dashboard/doctors/new` — Role-gated onboarding workspace rendering **Associate Clinic Practitioner** (owner-only) and **Create My Doctor Profile** (practicing `owner` or `doctor` self-service). Managers and receptionists render `AccessDeniedState`.
- `/dashboard/doctors/[doctorId]` — Practitioner detail card separating **Shared Professional Identity** (`Self-reported — not verified`), **Clinic Practice Settings**, and owner-only **Practitioner Status Controls** with controlled modal confirmation. Cross-tenant/unknown doctor IDs render a non-leaking `"Doctor profile not found"` card inside `DashboardShell` (HTTP 200 SSR shell; direct API/RPC calls return HTTP `403`/empty).
- `/dashboard/doctors/[doctorId]/edit` — Strictly separates clinic-scoped configuration (`ClinicDoctorConfigForm`, owner-only) from shared professional identity (`DoctorProfileForm`, self-only); cross-doctor edit attempts by owners expose only clinic settings, and unauthorized roles render `AccessDeniedState`.

---

## 6. Verification Summary

- **Database & PostgREST API Security Verification (`22/22` initial + targeted closure checks):**
  - **Initial Suite:** Verified `anon` denial (`401`/`42501`), unassociated/manager/receptionist/unverified profile creation denials (`403`), practicing owner self-creation + `15` min default duration inheritance, duplicate `409` conflicts, scoped associable lookup with zero email/PII, multi-clinic independent fee/duration configuration (`₹500 / 15m` vs `₹950.50 / 20m`), cross-tenant isolation & platform admin exclusion (`403`/empty), direct REST mutation denial (`42501`), composite FK mismatch enforcement + `NaN`/excess-decimal/out-of-range fee rejections + `ON DELETE RESTRICT` check, explicit `'inactive' -> 'active'` owner reactivation, `clinic_members` suspension/deactivation/demotion sync without automatic reactivation upon member restore or promotion, `Promise.all` concurrent member-suspension vs. doctor-reactivation invariant (`suspended/suspended`), audit log metadata hygiene, and HTTP `429` + `Retry-After` rate-limit counter persistence.
  - **Targeted Closure Checks:** Verified suspended clinic denial across clinic-scoped doctor RPCs & profile updates (`403` when sole active clinic is suspended), self-service `update_doctor_profile` before clinic association (`200`), non-unique duplicate registration number + council acceptance across multiple practitioners (`MH/DUPL-100`), direct PostgreSQL `CHECK` rejection (`23514`) on `online_booking_enabled = true` (`INSERT` and `UPDATE`), atomic subtransaction rollback preserving fee/audit counts (`21` -> `21` across failed RPCs), and Phase 2.4 staff invite/regenerate/revoke/accept/role/status regression checks.
  - **Remaining Concurrency Caveat:** As documented in [`docs/RBAC.md`](./RBAC.md), multi-connection interleavings across privileged `service_role`/superuser-only operations remain untested because `SUPABASE_SERVICE_ROLE_KEY` is excluded from the workspace `.env`.
- **Chrome Production Verification (`1440×900`, `768×1024`, `375×812`):**
  - Executed full 5-flow end-to-end verification across invited doctor self-service creation, owner association & clinic-only edit isolation, status modal `Escape` & transitions (`Active` → `Suspended` → `Inactive` → `Active`), multi-clinic workspace switcher context swap, manager read-only boundaries, receptionist cross-tenant URL non-disclosure, keyboard label-to-input focus, mobile drawer `Escape` dismissal, and zero unintended horizontal overflow.
  - Following extraction of `<EditOutlined />` on the Doctor role's `"Edit My Profile"` primary CTA in `doctors-directory-view.tsx`, completed a dedicated production browser smoke test (`1440×900` and `375×812` mobile) confirming pencil icon rendering, directory content, mobile card responsiveness, accessible button controls, `0` runtime console errors/warnings, `0` failed requests (`159/159` HTTP `200`), and only expected Report-Only `eval` CSP info logs.
- **Database Integrity & Baseline Preservation:**
  - Removed all synthetic QA users (`@doctorcrm.invalid`), clinics, memberships, doctor profiles, clinic doctor associations, invitations, QA audit logs, and QA rate limits. Verified exact non-QA baseline intact: `auth.users: 2`, `public.profiles: 2` (`0` missing, `0` orphan), `clinics: 1` (`Tiwari Health Care`, `active`), `clinic_members: 1` (`owner`, `active`), `clinic_settings: 1` (`Asia/Kolkata`, `INR`, `10`, `false`), `clinic_invitations: 3` (`2` revoked, `1` pending receptionist), `audit_logs: 4`, `doctor_profiles: 0`, `clinic_doctors: 0`, and `0` remaining QA records.

---

## 7. Remaining Pre-Production Blockers (Preserved)

1. Custom SMTP real inbox delivery verification (`wlnguubhwjovjoolnrig`).
2. Supabase Auth leaked-password protection (`auth_leaked_password_protection`).
3. Promoting `Content-Security-Policy-Report-Only` to enforced `Content-Security-Policy` after custom HTTPS staging soak testing.
4. Automated backups/PITR require a paid Supabase Pro upgrade, whereas manual encrypted backup and restore verification testing can be evaluated independently of purchasing a paid Supabase subscription..
5. Privileged multi-session concurrency tests in an authorized staging runner.
6. Edge/proxy query-parameter token redaction (`/invite/accept`) and edge rate limiting for read routes.
