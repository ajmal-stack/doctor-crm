# Doctor CRM Clinic Onboarding Architecture (Phase 2.3)

## Overview

Phase 2.3 replaces the `/onboarding` placeholder with a four-step **Clinic Onboarding Wizard** for verified, authenticated users who do not yet belong to a clinic. While the initial product flow targets single-doctor clinics, provisioning uses the multi-tenant foundation (`clinics`, `clinic_members`, `clinic_settings`, `audit_logs`) so additional doctors, staff roles, and clinics can be added in subsequent phases without schema redesign.

---

## Sequence Diagram

```mermaid
sequenceDiagram
  actor User
  participant Form as "Onboarding Form (4-Step Wizard)"
  participant Action as "Server Action (createClinicAction)"
  participant Auth as "Supabase Auth"
  participant RPC as "RPC (create_clinic_with_owner)"
  participant DB as "Postgres (clinics + trigger)"
  participant Dash as "Dashboard (/dashboard)"

  User->>Form: Complete Steps 1-4 and click Create Clinic
  Form->>Action: Submit payload + idempotencyKey
  Action->>Auth: Verify session user and email_confirmed_at
  Auth-->>Action: Verified user identity (auth.uid)
  Action->>DB: Check clinic_members access state (none / restricted / active)
  Action->>Action: Validate & normalize all fields + phone + PIN + duration
  Action->>RPC: Call create_clinic_with_owner(details, preferences, idempotencyKey)
  RPC->>DB: Verify auth.uid() & private.can_create_clinic() + pg_advisory_xact_lock
  RPC->>DB: Validate payload & verify SHA-256 onboarding_request_hash if retrying
  RPC->>DB: Check ownership quota & initial onboarding eligibility; insert clinic
  DB->>DB: Trigger private.handle_new_clinic() creates clinic_members(owner), safe default settings, audit log
  RPC->>DB: Update clinic_settings with validated preferences & log clinic.settings_initialized (or rollback all)
  DB-->>RPC: Return committed public.clinics row
  RPC-->>Action: Provisioned clinic record
  Action->>Dash: Revalidate paths and redirect(/dashboard?created=1)
  Dash->>DB: Load real clinic, membership, and clinic_settings via RLS
  Dash-->>User: Display provisioned clinic workspace
```

---

## User Onboarding Workflow

Authenticated, email-verified users with zero clinic memberships enter `/onboarding`:

1. **Step 1 — Clinic Information** (`apps/web/components/onboarding/step-clinic-info.tsx`)
   - **Clinic name** (required, `2–160` chars)
   - **Clinic type** (fixed `Single-doctor clinic`; not persisted as a restrictive schema enum)
   - **Clinic owner** (prefilled from verified `public.profiles.full_name` / user metadata; derived server-side)
   - **Workspace slug** (auto-generated URL-safe slug, customizable, checked via `checkSlugAvailabilityAction` on Continue)
2. **Step 2 — Contact & Location** (`apps/web/components/onboarding/step-contact-location.tsx`)
   - **Clinic phone number** (required, validated & normalized Indian mobile/STD format `+91XXXXXXXXXX`)
   - **Clinic email address** (optional, validated lowercase when provided)
   - **Street address** (optional, up to `250` chars)
   - **City** (optional, up to `100` chars)
   - **State / UT** (optional, searchable Indian states & union territories dropdown)
   - **PIN code** (optional, 6-digit Indian PIN code `^[1-9][0-9]{5}$`)
3. **Step 3 — Clinic Preferences** (`apps/web/components/onboarding/step-clinic-preferences.tsx`)
   - **Default appointment duration:** `10`, `15` (default), `20`, or `30` minutes
   - **Timezone:** `Asia/Kolkata` (fixed default)
   - **Currency:** `INR` (fixed default)
   - **Online booking:** `false` (disabled by default; appointment scheduling launches in a later phase)
4. **Step 4 — Review & Confirmation** (`apps/web/components/onboarding/step-review-confirm.tsx`)
   - Displays a complete summary covering clinic details, owner identity, assigned role (`Clinic Owner`), contact & address, and clinic preferences.
   - Each section provides an **Edit** jump back to Steps 1–3 while preserving all entered values (`Form preserve` + synchronized wizard state).
   - **Create Clinic** submits once with loading state, client lock, and server-side idempotency.

---

## Validation Rules (`apps/web/lib/onboarding/validation.ts`)

| Field | Required | Normalization | Validation Rule |
| :--- | :--- | :--- | :--- |
| `clinicName` | Yes | Trim + collapse spaces | `2–160` characters, no control chars |
| `slug` | Yes | NFKD ASCII lowercase, `-` separators | `^[a-z0-9]+(?:-[a-z0-9]+)*$`, `2–80` chars, not reserved |
| `phone` | Yes | Strip separators, normalize to `+91XXXXXXXXXX` | 10-digit Indian mobile (`[6-9]\d{9}`) or Indian STD landline with `0`/`+91`, blocks repeated single digits |
| `email` | No | Trim + lowercase | `<= 254` chars, valid email syntax when provided |
| `address` | No | Trim + collapse spaces | `<= 250` chars, no control chars |
| `city` | No | Trim + collapse spaces | `<= 100` chars, no control chars |
| `state` | No | Trim + collapse spaces | `<= 100` chars, no control chars |
| `pincode` | No | Trim | `^[1-9][0-9]{5}$` (6 digits, cannot start with `0`) when provided |
| `appointmentDuration` | Yes | Number | Must be `10`, `15`, `20`, or `30` |
| `timezone` | Yes | Constant | Locked to `Asia/Kolkata` in Phase 2.3 |
| `currency` | Yes | Constant | Locked to `INR` in Phase 2.3 |

---

## Server Action & Database Provisioning

### Server Actions (`apps/web/lib/onboarding/actions.ts`)
- **`checkSlugAvailabilityAction(slug)`**
  - Verifies authenticated & email-confirmed user, validates slug syntax, and calls `supabase.rpc("check_clinic_slug_available", { p_slug })` (`SECURITY INVOKER` delegating to `private.is_clinic_slug_available`).
  - If unavailable, probes `-2`..`-5` suffix variants and returns an available suggestion without leaking existing clinic names or data.
- **`createClinicAction(input)`**
  - Re-validates authentication (`getUser()`), `email_confirmed_at`, and clinic access state (`getClinicAccessState()`).
  - Never trusts client-supplied `userId`, `role`, `timezone`, `currency`, or `onlineBookingEnabled`.
  - Delegates matching `onboarding_idempotency_key` retries directly to `supabase.rpc("create_clinic_with_owner", ...)` so Postgres SHA-256 `onboarding_request_hash` verification either returns the identical clinic (`200 OK` -> `/dashboard?created=1`) or rejects payload mismatches (`IDEMPOTENCY_CONFLICT`).
  - Does not pass or rely on `p_require_no_existing_clinic`; the server-side RPC ignores client control of that flag and enforces quota and eligibility unconditionally.
  - Maps database errors (`23505` idempotency conflict vs duplicate slug, `42501` unauthorized/restricted, `23514`/`22023` constraints, `P0001` quota/existing membership) into structured UI errors without exposing raw PostgreSQL diagnostics.
  - On completion, revalidates `/` layout, `/onboarding`, and `/dashboard` and redirects to `/dashboard?created=1`.

### Atomic Provisioning, Rate Limiting & Hardening (`20261222115027` + `20261222125845` + `20261222130343` + `20261222171527` + `20261222174322`)
Inside PostgreSQL (`public.create_clinic_with_owner` `SECURITY INVOKER` delegating to `private.provision_clinic_with_owner` `SECURITY DEFINER`, `set search_path = ''`, returning structured JSONB `{ ok, status, code, message, retry_after_seconds, data }` with PostgREST `response.status`/`Retry-After`; direct `INSERT`/`UPDATE`/`DELETE` on `public.clinics` and `public.clinic_settings` revoked from `authenticated`/`anon`):
1. Requires non-null `auth.uid()`, checks `private.can_create_clinic()` (email confirmed, `profiles` exists, and no `inactive`/`suspended` memberships or clinics) *before* idempotency replay, and enforces server-side `clinic_create` (`10` attempts / `600s` per user) and `slug_check` (`30` checks / `60s` per user) rate limits. Identical valid idempotent retries bypass rate-limit consumption after eligibility verification; all business validation/writes execute in an inner subtransaction so failed attempts preserve outer rate-limit counters while rolling back clinic/settings/audit writes atomically. See [`docs/SECURITY.md`](./SECURITY.md).
1. Requires non-null `auth.uid()` and enforces `private.can_create_clinic()` (email confirmed, `profiles` exists, and no `inactive`/`suspended` memberships or clinics).
2. Acquires 64-bit per-user transaction lock `pg_advisory_xact_lock(pg_catalog.hashtextextended('clinic_create:' || v_user_id::text, 0))` (shared with `private.handle_before_clinic_insert()` across all insert paths).
3. Validates all required fields and rejects `NULL` or out-of-policy MVP preferences (`timezone = 'Asia/Kolkata'`, `currency = 'INR'`, `appointment_duration` in `{10, 15, 20, 30}`, `online_booking_enabled = false`).
4. Computes deterministic canonical JSONB -> SHA-256 digest (`private.compute_clinic_onboarding_hash(...)`) exclusively in PostgreSQL.
5. Checks `(created_by = v_user_id, onboarding_idempotency_key = p_idempotency_key)` **before** ownership quota limits so valid network retries still succeed after reaching the clinic quota; rejects conflicting payloads (`23505`) and rejects replay on historical records whose `onboarding_request_hash IS NULL` (`22023`) without fabricating hashes.
6. Enforces `private.owned_clinic_count(v_user_id) < private.max_clinics_per_user(v_user_id)` separately from initial onboarding's existing-membership check (ignoring `p_require_no_existing_clinic`).
7. Inserts into `public.clinics` -> `AFTER INSERT` trigger `private.handle_new_clinic()` atomically creates `clinic_members` (`owner`), safe-default `clinic_settings`, and `clinic.created` in `audit_logs` (with zero session GUCs).
8. Updates `public.clinic_settings` with validated preferences inside the same transaction (enforced by temporary MVP `CHECK` constraints; any failure rolls back the entire transaction) and appends `clinic.settings_initialized` in `audit_logs`.

---

## Authentication, Authorization & Error Handling

- **Unauthenticated users** hitting `/onboarding` or `/dashboard` are redirected to `/login?next=...` via `apps/web/lib/supabase/proxy.ts` and `requireAuthenticatedUser()`.
- **Unverified accounts** are redirected to `/verify-email` and blocked at the DB layer by `private.can_create_clinic()`.
- **Users with an active clinic** are redirected from `/onboarding` and `/post-auth` to `/dashboard`.
- **Suspended or inactive memberships/clinics:** `clinic_members_select_same_clinic_or_admin` permits users to read their own membership row regardless of status, and `getClinicAccessState()` routes restricted users to `MembershipRestrictedState` while blocking both `create_clinic_with_owner()` and direct table writes (`INSERT` on `public.clinics` revoked from `authenticated`).
- **Protected idempotency metadata:** `authenticated` cannot `INSERT` into `clinics` or `UPDATE` `onboarding_idempotency_key` / `onboarding_request_hash` (restricted via column-level grants).
- **No orphaned records:** Because `clinics`, trigger inserts (`clinic_members`, default `clinic_settings`, `audit_logs`), validated preference updates, and `clinic.settings_initialized` logs run in a single PostgreSQL transaction, any constraint or update failure rolls back completely.

---

## Future Multi-Doctor & Multi-Clinic Expansion

- No `UNIQUE (user_id)` constraint is placed on `clinic_members`.
- Clinic ownership quota (`private.max_clinics_per_user(user_id)`, defaulting to `1` in MVP) is enforced separately via `private.owned_clinic_count(user_id)` counting only `role = 'owner'`, so `doctor`, `receptionist`, and `manager` memberships never permanently consume a user's clinic ownership quota.
- Initial onboarding eligibility (`private.can_create_clinic()` + Phase 2.3 no-existing-membership gate) is enforced separately from ownership quota, allowing future multi-clinic UIs to enable clinic creation for eligible existing staff or paid subscription tiers by updating `private.max_clinics_per_user(user_id)` via plan entitlements without schema redesign.
- Temporary MVP preference constraints on `public.clinic_settings` (`clinic_settings_mvp_timezone_check`, `clinic_settings_mvp_currency_check`, `clinic_settings_mvp_appointment_duration_check`, `clinic_settings_mvp_online_booking_check`) are cleanly named and can be dropped/relaxed independently in future migrations when multi-timezone, multi-currency, custom slot duration, or online booking launches.
- Clinic ownership (`clinic_members.role = 'owner'`) remains decoupled from future `doctors` clinical profiles, so an owner can operate both administratively and clinically (or invite separate doctors) without changing Phase 2.3 tables.

---

## Testing Instructions & Pending QA Items

1. **Automated Build Checks:**
   ```bash
   npx turbo run lint check-types build --force
   ```
2. **Interactive Onboarding Flow (`http://localhost:3000/onboarding`):**
   - Sign in as an email-verified account with 0 memberships.
   - Verify validation errors on blank/short name, invalid slug, invalid Indian phone (`12345`), invalid optional email, invalid 6-digit PIN (`012345`), and duplicate slug suggestion.
   - Step back and forth between Steps 1–4 and edit fields via Review **Edit** buttons to verify state preservation.
   - Submit **Create Clinic**, confirm redirect to `/dashboard?created=1`, verify persisted clinic details and chosen `appointment_duration` in `/dashboard`, and verify reloading `/onboarding` redirects back to `/dashboard`.
3. **Verified Security & QA Cleanup Status (`wlnguubhwjovjoolnrig`):**
   - Verified all 18 targeted onboarding security controls against the final `20261222130343` schema, including revoked direct `clinics` `INSERT` privileges, immutable client idempotency metadata columns, canonical Postgres SHA-256 payload verification, non-consumption of ownership quota by staff roles, advisory-lock concurrency serialization, strict temporary MVP `clinic_settings` `CHECK` constraints, cross-clinic RLS isolation, suspended/inactive membership and clinic blocks, and unexposed `private.provision_clinic_with_owner` API protection (`404 PGRST202` / `406 PGRST106`).
   - Cleaned up all synthetic QA records across `auth.users`, `auth.identities`, `profiles`, `clinics`, `clinic_members`, `clinic_settings`, and `audit_logs` (`0` orphaned or QA rows remaining), while preserving existing user accounts and `Tiwari Health Care`.
4. **Pending Production Security & QA Tasks:**
   - **External SMTP Email Delivery Verification (Phase 2.2 Carryover):** Real inbox delivery testing for signup confirmation, resend verification, and forgot-password reset links via custom SMTP remains pending until Resend SMTP & URL Configuration are saved in Supabase Dashboard (`wlnguubhwjovjoolnrig`).
   - **Leaked Password Protection (`auth_leaked_password_protection`):** Supabase Auth Security Advisor reports `Leaked Password Protection Disabled` on project `wlnguubhwjovjoolnrig`; enabling HaveIBeenPwned compromised-password checking in Supabase Auth settings remains a pending production security task.
