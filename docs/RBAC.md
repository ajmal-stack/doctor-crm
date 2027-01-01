# Doctor CRM Role-Based Access Control, Staff, Doctors & Patients Permissions

## Overview

Phase 2.4 introduced deny-by-default Role-Based Access Control (RBAC), server-side authorization helpers, a privacy-preserving clinic staff directory, SHA-256 invitation management, and atomic membership lifecycle administration anchored in PostgreSQL RLS and `SECURITY DEFINER` database RPCs. Phases 3.1, 3.2, 3.3, and 3.4 extended this permission matrix to cover practitioner profile management (`doctors.*`, `doctor_profile.*`), clinic-scoped patient demographics (`patients.*`), doctor availability & scheduling (`schedules.*`), and staff appointment booking & own-schedule reads (`appointments.*`).

---

## Role Architecture

Doctor CRM cleanly separates **platform identity**, **clinic-level roles**, and **future clinical practitioner profiles**:

- **`owner`**: Full clinic administration (clinic settings, staff invitations, invitation revocation/regeneration, staff role updates, suspend/reactivate/deactivate staff, audit visibility). Must never leave a clinic with zero active owners.
- **`manager`**: Read-only clinic operational directory visibility (`staff.view`) and future operational scheduling/queue/appointment capabilities. **Cannot** view or manage pending invitations, modify staff roles/statuses, promote themselves, update clinic settings, or view audit logs.
- **`doctor`**: Assigned clinical workspace (`clinic.view`, `staff.self.view`, future clinical records, schedules, queues, appointments). No staff directory or staff administration access.
- **`receptionist`**: Assigned front-desk workspace (`clinic.view`, `staff.self.view`, future patient registration, appointment booking, schedule, and queue workflows). No clinical records or staff administration access.
- **`platform_admins`**: Stored separately in `public.platform_admins` (never in `profiles` or JWT metadata). Grants platform-level clinic and audit read scopes (`platform.clinics.view`, `platform.audit.view`) and **never** grants implicit clinic ownership or ordinary clinic/settings mutation permissions.

### Multi-Clinic & Practicing-Owner Compatibility

- Roles live strictly per `(clinic_id, user_id)` row in `public.clinic_members`; a user can hold different roles across multiple active clinics in future phases without schema redesign.
- **Practicing-Owner Compatibility:** An `owner` does **not** automatically get a doctor profile record; Phase 3.1 (`20261224114007`) introduces `doctor_profiles` and `clinic_doctors` linked via `clinic_members` so practicing `owner` and `doctor` members can manage self-service clinical profiles independently of clinic roles. See [`docs/DOCTORS.md`](./DOCTORS.md).

---

## Centralized Permission Matrix

Defined in [`apps/web/lib/rbac/permissions.ts`](../apps/web/lib/rbac/permissions.ts) (`CLINIC_PERMISSIONS`, `PLATFORM_PERMISSIONS`) and enforced consistently across Next.js Server Components, Server Actions, PostgreSQL RLS, column/table privileges, and RPC functions using a **deny-by-default** model:

| Permission | Owner | Manager | Doctor | Receptionist | Platform Admin |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `clinic.view` | ✅ | ✅ | ✅ | ✅ | `platform.clinics.view` |
| `clinic.settings.update` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `staff.view` (clinic directory) | ✅ | ✅ | ❌ | ❌ | ❌ |
| `staff.self.view` (own membership) | ✅ | ✅ | ✅ | ✅ | ❌ |
| `staff.invite` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `staff.invitation.view` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `staff.invitation.revoke` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `staff.invitation.regenerate` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `staff.role.update` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `staff.suspend` / `staff.reactivate` / `staff.deactivate` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `doctors.view` *(Phase 3.1 active roster + own)* | ✅ | ✅ | ✅ | ✅ | ❌ |
| `doctors.history.view` *(suspended/inactive roster)* | ✅ | ✅ | ❌ | ❌ | ❌ |
| `doctor_profile.create_self` / `doctor_profile.edit_own` | ✅ | ❌ | ✅ | ❌ | ❌ |
| `doctors.associate` / `doctors.configure` / `doctors.status.update` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `audit.view` | ✅ | ❌ | ❌ | ❌ | `platform.audit.view` |
| `subscription.manage` *(future)* | ✅ | ❌ | ❌ | ❌ | ❌ |
| `appointments.view` *(Phase 3.4 clinic directory)* | ✅ | ✅ | ❌ | ✅ | ❌ |
| `appointments.view_own` *(Phase 3.4 own active assoc.)* | ❌ | ❌ | ✅ *(active assoc.)* | ❌ | ❌ |
| `appointments.create` *(Phase 3.4 staff booking)* | ✅ | ✅ | ❌ | ✅ | ❌ |
| `appointments.cancel` *(Phase 3.6 staff cancellation)* | ✅ | ✅ | ❌ | ✅ | ❌ |
| `appointments.reschedule` *(Phase 3.6 staff rescheduling)* | ✅ | ✅ | ❌ | ✅ | ❌ |
| `appointments.history.view` *(Phase 3.6 lifecycle timeline)* | ✅ | ✅ | ✅ *(own active assoc.)* | ✅ | ❌ |
| `appointments.contact.view` *(Phase 3.4 phone/email)* | ✅ | ✅ | ❌ *(masked `NULL`)* | ✅ | ❌ |
| `patients.view` *(Phase 3.2 active)* | ✅ | ✅ | ✅ *(active assoc req.)* | ✅ | ❌ |
| `patients.contact.view` *(Phase 3.2)* | ✅ | ✅ | ❌ *(masked `NULL`)* | ✅ | ❌ |
| `patients.register` *(Phase 3.2)* | ✅ | ✅ | ❌ | ✅ | ❌ |
| `patients.edit` *(Phase 3.2 active only)* | ✅ | ✅ | ❌ | ✅ | ❌ |
| `patients.archive` / `patients.restore` *(Phase 3.2)* | ✅ | ✅ | ❌ | ❌ | ❌ |
| `patients.history.view` *(Phase 3.2 archived)* | ✅ | ✅ | ❌ | ❌ | ❌ |
| `visits.start` / `visits.draft.edit` / `visits.vitals.record` / `visits.finalize` *(Phase 3.7)* | ❌ *(requires active `clinic_doctors`)* | ❌ | ✅ *(assigned active doctor)* | ❌ *(vitals OFF in MVP)* | ❌ |
| `visits.view_care_history` / `visits.prescription.view` *(Phase 3.7)* | ❌ *(requires active `clinic_doctors`)* | ❌ | ✅ *(own + care-linked finalized only)* | ❌ | ❌ |
| `visits.amend` *(Phase 3.7)* | ❌ *(requires active `clinic_doctors`)* | ❌ | ✅ *(original active treating doctor only)* | ❌ | ❌ |
| `visits.stub.view` *(Phase 3.7 non-PHI operational status)* | ✅ | ✅ | ✅ *(own active assoc.)* | ✅ | ❌ |
| `clinical_records.access` *(coarse capability marker; see Phase 3.7)* | ❌ *(requires active `clinic_doctors`)* | ❌ | ✅ | ❌ | ❌ |
| `schedules.view` *(Phase 3.3)* | ✅ | ✅ | ✅ *(own active assoc.)* | ✅ *(active doctors)* | ❌ |
| `schedules.slots.view` *(Phase 3.3)* | ✅ | ✅ | ✅ *(own active assoc.)* | ✅ *(active doctors)* | ❌ |
| `schedules.manage` *(Phase 3.3 weekly edit)* | ✅ | ✅ | ❌ | ❌ | ❌ |
| `schedules.exceptions.manage` *(Phase 3.3 override)* | ✅ | ✅ | ❌ | ❌ | ❌ |
| `queues.view` *(Phase 4.1)* | ✅ | ✅ | ✅ | ❌ | ❌ |
| `queues.view_own` *(Phase 4.1 — requires active `clinic_doctors`)* | ❌ | ❌ | ❌ | ✅ | ❌ |
| `queues.checkin` / `queues.undo_checkin` / `queues.no_show` / `queues.slip.print` | ✅ | ✅ | ✅ | ❌ | ❌ |
| `queues.settings.manage` / `queues.stale.close` | ✅ | ✅ | ❌ | ❌ | ❌ |

> **Deny-by-Default Rule:** Any role absent from a permission's explicit allow-set evaluates to `false`. Missing/suspended/inactive memberships and non-active clinics resolve cleanly to denied/restricted access. For `patients.*` (Phase 3.2), `doctor` role reads also enforce active `clinic_doctors` eligibility and mask contact/address/guardian fields via PostgreSQL RPCs (see [`docs/PATIENTS.md`](./PATIENTS.md)). For `schedules.*` (Phase 3.3), weekly and date-override mutations are restricted strictly to active clinic `owner` and `manager` roles (see [`docs/SCHEDULES.md`](./SCHEDULES.md)). For `appointments.*` (Phases 3.4–3.6), the placeholder `appointments.manage` permission was replaced with `appointments.view`, `appointments.view_own`, `appointments.create`, `appointments.cancel`, `appointments.reschedule`, `appointments.history.view`, and `appointments.contact.view`: active `owner`/`manager`/`receptionist` members may book, cancel, reschedule, and inspect clinic appointments and timelines with contacts, while active `doctor` members hold read-only `appointments.view_own` and `appointments.history.view` with masked (`NULL`) patient phone/email (see [`docs/APPOINTMENTS.md`](./APPOINTMENTS.md) and [`docs/APPOINTMENT-LIFECYCLE.md`](./APPOINTMENT-LIFECYCLE.md)). For `visits.*` (Phase 3.7), clinical reads and writes additionally invoke `hasPractitionerClinicalCapability()` alongside `loadClinicClinicalConsultationEnabled()` (`evaluateClinicalFeatureVisibility()`) on the server, while PostgreSQL enforces `private.check_clinical_launch_gate()` (`clinical_consultations_launch_enabled = false` + `private.clinical_qa_clinics`, blocking non-clinical access and replays with `403 FEATURE_DISABLED` and returning generic `403 FORBIDDEN`/`42501` to non-members), `private.is_active_clinic_practitioner()`, and `private.has_patient_care_relationship()` — requiring an active `clinic_doctors` association even for `owner` or `doctor` roles, blocking non-clinical owners, managers, receptionists (including vitals entry), platform admins, and patient-only accounts from clinical records, isolating unfinished drafts exclusively to the assigned treating practitioner, and restricting finalized amendments strictly to the original active treating doctor (see [`docs/CONSULTATIONS.md`](./CONSULTATIONS.md)).

> **Future Module Boundary Contract (Placeholders Only):** `subscription.manage` remains a TypeScript placeholder in `apps/web/lib/rbac/permissions.ts` (`0` database tables, `0` RLS policies, `0` routes, and `0` Server Actions reference it today). Phase 4.1 replaced `queues.manage` with granular `queues.{view, view_own, checkin, undo_checkin, no_show, settings.manage, stale.close, slip.print}` permissions backed by PostgreSQL RPC authorization, tenant isolation, active practitioner eligibility for `queues.view_own`, and the `queue_operations_launch_enabled` launch gate (see [`docs/QUEUE-OPERATIONS.md`](./QUEUE-OPERATIONS.md)). Phase 4.3 queue dispatch controls (`call`, `skip`, `recall`, `requeue`, `priority`) remain deferred.

---

## Server-Side Authorization Helpers

Implemented across [`apps/web/lib/auth/clinic-context.ts`](../apps/web/lib/auth/clinic-context.ts) (client-safe types & workspace selection), [`apps/web/lib/auth/guards.ts`](../apps/web/lib/auth/guards.ts), and [`apps/web/lib/rbac/actions.ts`](../apps/web/lib/rbac/actions.ts):

- `getCurrentUser()`: Reads request cookies and validates the caller via `supabase.auth.getUser()`.
- `getClinicAccessState(supabase, userId)`: Queries `public.clinic_members` + joined `public.clinics` and `public.clinic_settings`. Crucially separates `activeMemberships` (requiring **both** `membership.status === "active"` and `clinics !== null && clinics.status === "active"`) from `restrictedMemberships` (`suspended`, `inactive`, or `active` membership whose parent clinic is hidden by RLS because `clinics.status !== 'active'`), preventing onboarding bypass when a clinic is suspended.
- `getClinicMembership(supabase, userId, clinicId?)` & `selectActiveMembership(memberships, clinicId?)`: Selects the requested active clinic membership when authorized.
- `getClinicAccessContext(clinicId?)`: Resolves user, `accessState`, `membership`, `clinic`, and `role` without redirecting.
- `requireAuthenticatedUser(nextPath)`: Redirects unauthenticated callers to `/login?next=...` and unconfirmed accounts to `/verify-email`.
- `requireActiveClinicMembership(nextPath, clinicId?)`: Redirects non-active callers cleanly to `/onboarding` (which renders the restricted-access state for suspended/inactive users).
- `authorizeClinicPermission(permission, nextPath, clinicId?)`: Returns `{ authorized: true, context }` or `{ authorized: false, context }` so protected pages like `/dashboard/staff` can render an explicit HTTP `403` / Access Denied UI (`AccessDeniedState`) instead of failing open or leaking data.
- `requireClinicPermission(permission, nextPath, clinicId?)`: Strict redirect guard for pages requiring immediate redirect when unauthorized.
- `requirePlatformAdmin()`: Verifies `public.platform_admins` membership server-side.

Server Actions in [`apps/web/lib/rbac/actions.ts`](../apps/web/lib/rbac/actions.ts) never trust browser-supplied `user_id` or `role`; they always re-verify `requireActiveClinicMembership()`, check `hasClinicPermission()`, validate inputs server-side, and execute the corresponding PostgreSQL RPC under the caller's Supabase session.

---

## Database Security Policies & Privilege Boundaries

Enforced in migrations `20261222150357_phase_2_4_rbac_and_staff_management.sql` and `20261222150507_phase_2_4_index_invitation_actor_fks.sql`:

1. **Active Clinic & Membership RLS Helpers (`private` schema, `SECURITY DEFINER`, `set search_path = ''`)**
   - `private.is_clinic_member(p_clinic_id)`: Requires both `cm.status = 'active'` and `clinics.status = 'active'`.
   - `private.has_clinic_role(p_clinic_id, p_roles)`: Requires both `cm.status = 'active'`, `cm.role = any(p_roles)`, and `clinics.status = 'active'`.
   - `private.shares_active_clinic(p_profile_id)`: Restricts teammate profile cross-reads (`public.profiles` `SELECT`) strictly to active `owner` and `manager` callers sharing an active clinic; doctors and receptionists cannot query arbitrary teammate profiles directly.
   - `clinic_members_select_member`: Allows owners and managers to read active/suspended/inactive staff in their active clinics, while doctors, receptionists, and suspended/inactive members can only read their own membership rows (`user_id = (select auth.uid())`).

2. **Direct Mutation Revocations & Column-Level Security**
   - `INSERT`, `UPDATE`, and `DELETE` on `public.clinic_members` and `public.clinic_invitations` are **revoked** from `authenticated`, `anon`, and `PUBLIC`. All membership/invitation lifecycle mutations go exclusively through controlled RPCs.
   - Column-level `SELECT` on `public.clinic_invitations` exposes only safe columns (`id`, `clinic_id`, `invited_by`, `email`, `role`, `status`, `expires_at`, `created_at`, `accepted_at`, `accepted_by`, `revoked_at`, `revoked_by`) and **never grants `SELECT` on `token_hash`** (direct `select=*` or `select=token_hash` fails with SQLSTATE `42501`).
   - `clinics_update_owner_only` and `clinic_settings_update_owner_only` restrict clinic and settings modifications to active clinic `owner`s (removing manager and platform-admin update allowances).
   - `audit_logs_select_clinic_owner_or_admin` restricts audit log reads strictly to clinic `owner`s and `platform_admins` (`clinics` scope).

3. **Private `SECURITY DEFINER` Implementations + Thin Public `SECURITY INVOKER` Wrappers (`35` RPCs Total)**
   - All exposed `public.*` RPCs (`check_clinic_slug_available`, `create_clinic_with_owner`, `get_clinic_staff_directory`, `create_clinic_invitation`, `revoke_clinic_invitation`, `regenerate_clinic_invitation`, `inspect_clinic_invitation`, `accept_clinic_invitation`, `update_clinic_member_role`, `update_clinic_member_status`, `get_user_profile_integrity_summary`, `get_own_doctor_profile`, `get_associable_clinic_doctors`, `get_clinic_doctors`, `get_clinic_doctor_details`, `create_doctor_profile`, `update_doctor_profile`, `associate_doctor_with_clinic`, `update_clinic_doctor_settings`, `update_clinic_doctor_status`, `get_clinic_patients`, `get_clinic_patient_details`, `check_patient_duplicates`, `create_patient`, `update_patient`, `update_patient_status`, `get_clinic_doctor_schedule`, `replace_doctor_weekly_schedule`, `get_doctor_schedule_exceptions`, `replace_doctor_date_schedule`, `get_doctor_available_slots`, `create_appointment`, `get_clinic_appointments`, `get_clinic_appointment_details`, `get_clinic_appointment_summary`) are thin `SECURITY INVOKER` SQL wrappers with `SET search_path = ''` delegating directly to locked `private.<name>(...)` `SECURITY DEFINER` implementations.
   - Because `public.*` wrappers execute as `SECURITY INVOKER` under the caller's PostgreSQL role, `authenticated` holds `USAGE ON SCHEMA private` (established in Phase 2.1 `20261221231549`) and `EXECUTE` on those `private.*` RPC cores and RLS predicates, while `USAGE ON SCHEMA private` and all `EXECUTE` grants remain revoked from `anon` and `PUBLIC`. PostgREST Data API exposes only `public` (`graphql_public`), refusing `Accept-Profile` / `Content-Profile: private` requests with HTTP `406 PGRST106`, and each `private.*` core independently enforces `SET search_path = ''`, `(select auth.uid())`, email confirmation, active clinic/member checks, and PostgreSQL rate limits (`private.consume_rate_limit`).
   - Internal helpers and trigger functions (`consume_rate_limit`, `cleanup_expired_rate_limits`, `next_patient_code`, `next_appointment_code`, `list_doctor_candidate_slots`, `compute_*_hash`, `guard_*`, `handle_*`, `max_clinics_per_user`, `owned_clinic_count`, `sync_clinic_doctor_on_member_change`, `prevent_audit_log_mutation`, `parse_schedule_time_text`, `guard_schedule_row_immutability`, `rpc_error_response_with_data`, `is_global_clinical_consultations_launch_enabled`, `is_clinical_consultations_enabled_for_clinic`, `check_clinical_launch_gate`) revoke `EXECUTE` from `PUBLIC`, `anon`, and `authenticated`. Only `authenticated` (not `anon` or `PUBLIC`) may call `get_clinical_consultation_launch_status` and `get_clinic_clinical_consultation_status`, and the latter returns `true` strictly for active clinic members of an enabled clinic. Since Phase 2.5 (`20261222171527`), `public.set_updated_at()` also revokes `EXECUTE` from `PUBLIC` and `anon`, retaining `EXECUTE` only for `authenticated` and `service_role`.

   | Function Category | `PUBLIC` | `anon` | `authenticated` | `service_role` | Security Mode |
   | :--- | :---: | :---: | :---: | :---: | :--- |
   | `schema private` (`USAGE`) | ❌ | ❌ | ✅ *(PostgreSQL SQL resolution since Phase 2.1)* | ✅ | Unexposed to PostgREST (`406 PGRST106`) |
   | `public.*` RPC wrappers (`35` total: Onboarding `2`, RBAC/Staff `8`, Integrity `1`, Doctors `9`, Patients `6`, Schedules `5`, Appointments `4`) | ❌ | ❌ | ✅ | ✅ | `SECURITY INVOKER` (`search_path=""`) |
   | `private.*` RPC cores (`35` matching implementations) | ❌ | ❌ | ✅ *(via wrapper)* | ✅ | `SECURITY DEFINER` (`search_path=""`) |
   | `private.*` RLS / eligibility predicates (`is_clinic_member`, `has_clinic_role`, `shares_active_clinic`, `is_platform_admin`, `can_create_clinic`, `can_view_doctor_profile`, `has_eligible_doctor_membership`, `is_active_clinic_practitioner`) | ❌ | ❌ | ✅ | ❌ / ✅ | `SECURITY DEFINER` (`search_path=""`) |
   | `private.*` rate-limit / counter / parse / hash / diagnostic internals (`consume_rate_limit`, `cleanup_expired_rate_limits`, `next_patient_code`, `next_appointment_code`, `list_doctor_candidate_slots`, `parse_schedule_time_text`, `compute_*_hash`, `max_clinics_per_user`, `owned_clinic_count`, `rpc_error_response`, `rpc_error_response_with_data`, `rpc_success_response`) | ❌ | ❌ | ❌ | ✅ / internal | Restricted (`postgres` / `service_role`) |
   | `private.*` triggers (`guard_*`, `handle_*`, `sync_clinic_doctor_on_member_change`, `prevent_audit_log_mutation`) | ❌ | ❌ | ❌ | ❌ | Trigger execution only |
   | `public.set_updated_at()` | ❌ | ❌ | ✅ | ✅ | Trigger (`SECURITY INVOKER`, `search_path=""`) |

---

## Staff Invitation Lifecycle & Token Security

### Cryptographic & Cookie Architecture
- **Raw Token Generation:** Server Actions generate 256 bits (`32` bytes) of entropy via `crypto.randomBytes(32).toString("base64url")` (43 URL-safe characters).
- **Database Hashing:** Only lowercase SHA-256 hex digests (`token_hash ~ '^[0-9a-f]{64}$'`) are stored in `public.clinic_invitations`. Raw tokens are **never** stored in PostgreSQL, application logs, audit metadata, or `localStorage`/`sessionStorage`.
- **Default Expiration:** `48` hours (`INVITATION_EXPIRY_HOURS` configurable in `[1..168]`, PostgreSQL default `now() + interval '48 hours'`).
- **One-Time UI Copy Workflow (No SMTP Assumed):** Because external SMTP inbox delivery verification remains pending from Phase 2.2, `inviteStaffAction` and `regenerateInvitationAction` display the `/invite/accept?token=...` link once in an authorized Copy Invitation Link banner for out-of-band sharing. Lost links are safely handled by regenerating (which atomically revokes the previous token hash).
- **Zero-Token URL Propagation (`proxy.ts` + `dc_pending_invite` Cookie):**
  - When a browser hits `GET /invite/accept?token=<rawToken>`, `apps/web/lib/supabase/proxy.ts` computes SHA-256 in memory, stores the hash in an `HttpOnly`, `SameSite=Lax`, 30-minute cookie (`dc_pending_invite`, `Secure` in production), and responds with an immediate `307` redirect to clean `/invite/accept` with `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store, no-cache, max-age=0, must-revalidate`, and `X-Robots-Tag: noindex, nofollow, noarchive`.
  - **Cookie Attributes & Lifecycle Verification:** Verified under live `NODE_ENV=production` (`next start`): `GET /invite/accept?token=...` returns `307 /invite/accept` with `Set-Cookie: dc_pending_invite=<64-hex-sha256>; Path=/; Max-Age=1800; Secure; HttpOnly; SameSite=lax`, `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store, no-cache, max-age=0, must-revalidate`, and `X-Robots-Tag: noindex, nofollow, noarchive`. The cookie is explicitly deleted on acceptance (`acceptPendingInvitationAction`), logout (`logoutAction`), cancellation (`clearPendingInvitationAction`), malformed tokens (`GET /invite/accept?token=bad!`), or invalid/revoked/expired/reused error submissions, and expires automatically after 30 minutes (`Max-Age=1800`).
  - **Account Switching & Recovery Isolation:** Signed-in wrong accounts see `email_mismatch` with `clinic_name: null` and `role: null`, and clicking *Sign out & switch account* terminates the session and deletes `dc_pending_invite`. Password recovery (`/auth/callback` recovery branch & `/auth/confirm?type=recovery`) redirects directly to `/reset-password` with `dc_recovery_flow`, bypassing `resolvePostAuthPath()`, so pending invite cookies never weaken or bypass password recovery enforcement.
  - **Logging & Infrastructure Caveat:** Application code (`apps/web`) contains zero `console.*` calls logging tokens or hashes, and RPCs never log tokens in `audit_logs`. However, because the initial link click uses `GET /invite/accept?token=<rawToken>` before `proxy.ts` issues the `307` strip redirect, reverse proxies, CDNs, edge HTTP access logs, browser URL history, or link-scanning mail gateways can still observe that first request URL at the transport layer (though GET prefetchers cannot inspect clinic details or trigger acceptance).

### Invitation Acceptance Sequence Diagram

```mermaid
sequenceDiagram
  actor User as Invited Staff User
  participant Browser as Browser / Next.js Proxy
  participant AuthUI as Login / Register / Verify UI
  participant Action as acceptPendingInvitationAction
  participant SupaAuth as Supabase Auth
  participant RPC as public.accept_clinic_invitation()
  participant DB as PostgreSQL (clinics, invitations, members, audit)

  User->>Browser: GET /invite/accept?token=<256-bit-token>
  Browser->>Browser: Validate format & SHA-256(token) -> tokenHash
  Browser-->>User: 307 /invite/accept + Set-Cookie dc_pending_invite=tokenHash (HttpOnly) + Referrer-Policy: no-referrer
  User->>Browser: GET /invite/accept (cookie auth check)
  alt Unauthenticated
    Browser-->>User: Hide clinic & role; prompt Sign In / Register (?next=/invite/accept)
    User->>AuthUI: Complete Sign In / Registration / Email Verification
    AuthUI->>SupaAuth: Authenticate verified email session
    AuthUI-->>User: Redirect back to /invite/accept (via resolvePostAuthPath)
  end
  Browser->>RPC: inspect_clinic_invitation(tokenHash)
  RPC-->>Browser: state (valid / email_mismatch / expired / revoked / accepted) + clinic/role only when email matches
  User->>Action: Click "Accept Invitation" (POST Server Action)
  Action->>SupaAuth: Verify confirmed user (getUser + email_confirmed_at)
  Action->>RPC: accept_clinic_invitation(tokenHash)
  RPC->>DB: Lock clinic (FOR SHARE) -> advisory lock -> inviter (FOR SHARE) -> invite (FOR UPDATE)
  RPC->>DB: Verify status=pending, not expired, auth email match, active inviter, no suspended/inactive conflict
  RPC->>DB: INSERT clinic_members (active) + UPDATE clinic_invitations (accepted) + INSERT audit_logs
  DB-->>Action: Membership summary (clinic_slug, clinic_id, role)
  Action->>Action: Clear dc_pending_invite cookie & revalidate paths
  Action-->>User: Redirect to /dashboard?joined=<slug>&clinic=<id>
```

---

## Membership Status Transitions & Owner Protection

- **Supported Transitions (`update_clinic_member_status`):**
  - `active` → `suspended`
  - `suspended` → `active`
  - `active` or `suspended` → `inactive` *(permanent deactivation in MVP; preserving membership history)*
  - Restoring `inactive` memberships via invitation or status update is explicitly blocked (`SQLSTATE 42501` / `P0001`).
- **Mandatory Invariants:**
  - Callers cannot target themselves (`actor = target` rejected) or modify any `owner` membership through ordinary staff management (`42501`).
  - Owner role cannot be assigned via invitations or `update_clinic_member_role` (`22023`).
  - Database trigger pair `guard_clinic_owner_before` (`private.guard_clinic_owner_locks`) and `guard_clinic_owner_after` (`private.guard_clinic_owner_invariants`) acquires an advisory lock on `'clinic_owners:' || clinic_id` and blocks any `UPDATE` or `DELETE` leaving an existing clinic without an active `owner`, while still permitting legitimate parent `DELETE FROM public.clinics` cascading deletes.

---

## Concurrency Control & Lock Acquisition Order

All staff RPCs (`create_clinic_invitation`, `revoke_clinic_invitation`, `regenerate_clinic_invitation`, `accept_clinic_invitation`, `update_clinic_member_role`, `update_clinic_member_status`) acquire row and advisory locks in one observed monotonic hierarchy to reduce lock-inversion risk across concurrent operations (e.g., simultaneous accept vs. revoke, accept vs. regenerate, dual accept, or concurrent owner updates), without claiming formal deadlock freedom across arbitrary multi-session workloads:

1. `public.clinics` (`FOR SHARE`)
2. Transaction advisory lock: `pg_advisory_xact_lock(hashtextextended('invite:' || clinic_id || ':' || email, 0))` or `hashtextextended('clinic_owners:' || clinic_id, 0)`
3. `public.clinic_members` (caller / inviter `FOR SHARE`, then target row `FOR UPDATE`)
4. `public.clinic_invitations` (`FOR UPDATE`)

Failed operations roll back cleanly in a single database transaction with zero orphaned invitations, memberships, or audit entries.

---

## Audit Logging

Every sensitive staff and clinic mutation atomically inserts an entry into `public.audit_logs` within the same database transaction as the mutation (`UPDATE`, `DELETE`, and `TRUNCATE` are revoked from authenticated roles):

- `staff.invited`
- `staff.invitation_revoked`
- `staff.invitation_regenerated`
- `staff.invitation_accepted`
- `staff.role_updated` (records `previous_role` and `new_role`)
- `staff.suspended` (records `previous_status` and `new_status`)
- `staff.reactivated` (records `previous_status` and `new_status`)
- `staff.deactivated` (records `previous_status` and `new_status`)

Audit `metadata` never includes raw tokens, `token_hash`, passwords, or sensitive credentials.

---

## Phase 2.5 Security Hardening Cross-Reference

In Phase 2.5 (`20261222171527`, `20261222174322`), all mutating staff/invitation RPCs (`create_clinic_invitation`, `revoke_clinic_invitation`, `regenerate_clinic_invitation`, `accept_clinic_invitation`, `update_clinic_member_role`, `update_clinic_member_status`) were upgraded to structured `jsonb` response envelopes (`parseRpcEnvelope` in TypeScript) using single-outer-transaction rate-limit retention (holding `private.rate_limits` row locks until outer transaction completion) paired with inner `SAVEPOINT` subtransaction business rollback, PostgREST HTTP status/header integration, `audit_logs` immutability triggers, and fail-closed invite/timestamp constraints (`SET NULL` compatible). See [`docs/SECURITY.md`](./SECURITY.md).

---

## Security & Browser Verification Summary

- Executed all **30 mandatory Phase 2.4 security tests**, **all 3 invitable roles** (`manager`, `doctor`, `receptionist`), **18 individual Phase 2.3 security regression checks**, **Phase 2.2 recovery regression checks**, true HTTP multi-connection concurrency races (**revoke winning vs accept**, **regenerate winning vs accept**, **clinic suspension racing accept**, **concurrent role vs status mutation**, **concurrent clinic creations**), and verified production `Set-Cookie` security headers against project `wlnguubhwjovjoolnrig` and live Next.js App Router endpoints.
- **Test Environment Limitation (Multi-Connection Privileged/Superuser Interleavings):** Because `SUPABASE_SERVICE_ROLE_KEY` is intentionally absent from workspace `.env`, `supabase_mcp` serializes SQL queries, and `dblink`/`pg_background` are unavailable, multi-connection interleavings of privileged/superuser-only owner mutations (concurrent dual-owner removal or privileged inviter demotion racing invitation acceptance) were not executed on simultaneous superuser connections and are not claimed as tested concurrency runs. Instead, authenticated direct owner mutations are blocked cleanly at the API/RPC boundary (`403`), and trigger/lock-order logic (`guard_clinic_owner_before`/`after`, `'clinic_owners:' || clinic_id`, and `v_inviter_member FOR SHARE`) was verified through schema review and single-session SQL checks.
- Verified responsive rendering, keyboard Tab focus traversal, role-based navigation, access denial (`403`), modal form lifecycle (`0` console errors and `0` console warnings after extracting `InviteStaffModal` and `UpdateRoleModal`), and zero horizontal overflow across `1440×900`, `768×1024`, and `375×812`.
- All synthetic QA clinics (`3` initial + `3` closure) and synthetic QA accounts (`9` initial + `8` closure) were cleaned up in controlled batches with **0** remaining QA records.
- **Profile Recovery & Final Database Integrity:** Closure audit detected pre-existing non-QA user `8246fd13-e1e2-41a9-bed7-4104c78adada` (`ajmal0ktr@gmail.com`) missing its `public.profiles` row (`extensions.pg_stat_statements` showed an unmatched single-row delete `delete from public.profiles where id in ($1)`, though neither the identity of the external actor nor the exact timestamp of that deletion is conclusively established). With explicit approval, the profile was restored idempotently from `auth.users` metadata (`full_name: "Ajmal Hussain"`) matching `private.handle_new_user()` without altering auth records. Final integrity verified: `auth.users: 2`, `public.profiles: 2`, auth users without profiles: `0`, profiles without auth users: `0`, orphaned records across all tables: `0`, synthetic QA records: `0`, and `Tiwari Health Care` (owner membership, settings, audit logs, and pending receptionist invitation `af8ca7de-75a8-4e88-b970-483fd875a5c6` for `ajmal0ktr@gmail.com`) fully preserved with the missing-profile prerequisite resolved.

---

### Multi-Clinic Compatibility & Patient-Only Isolation

- **Future Multi-Clinic Switcher:** `selectActiveMembership` and `/dashboard?clinic=<id>` / `/dashboard/staff?clinic=<id>` already resolve workspace context per `clinic_id` while MVP clinic creation quota (`private.max_clinics_per_user`) keeps owner provisioning capped at `1` owned clinic.
- **Patient-Only OTP Account Separation (`Phase 3.5`):** Self-service OTP users enrolled in `private.patient_only_accounts` are excluded from `clinic_members` onboarding (`can_create_clinic()` returns `false`, `getClinicAccessState()` returns `'patient_only'`, and `create_clinic_with_owner` / `create_doctor_profile` reject with `403 FORBIDDEN`) while still allowing linked clinic patient operations on `/book/[clinicSlug]`. See [`docs/ONLINE-BOOKING.md`](./ONLINE-BOOKING.md).
- **Pending Production Tasks (Carried Over):**
  1. **External Custom SMTP Inbox Verification:** Pending final verification for production signup/recovery/invitation email delivery (invitations currently rely on authorized one-time Copy Invitation Link UI).
  2. **Leaked Password Protection (`auth_leaked_password_protection`):** Flagged `WARN` by Supabase Security Advisor; enable HaveIBeenPwned protection in Supabase Auth settings for production launch.
  3. **Clinic Ownership Transfer & Inactive Membership Restoration:** Intentionally deferred beyond Phase 2.4 MVP.
