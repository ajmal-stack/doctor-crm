# Doctor CRM Database Architecture (Phase 2.1)

## Overview

Doctor CRM uses **Supabase PostgreSQL (PostgreSQL 17)** with **Row Level Security (RLS)** to isolate tenant data across clinics while keeping authentication identity cleanly separated from clinic-scoped roles and platform-level administration.

Although initial onboarding targets single-doctor clinics, every tenant resource is anchored to `public.clinics` and `public.clinic_members` so a single clinic can expand to multiple doctors, staff members, and specialties, and a single user profile can belong to multiple clinics with distinct roles.

---

## Architecture & Multi-Tenancy Strategy

1. **Identity vs. Authorization Separation**
   - `auth.users` (managed by Supabase Auth) is the sole source of truth for authentication credentials, email addresses, and sessions.
   - `public.profiles` stores non-credential user profile attributes (`full_name`, `phone`, `avatar_url`). **Clinic-specific roles and duplicate auth emails are intentionally excluded from `profiles`.**
   - `public.clinic_members` assigns per-clinic roles (`owner`, `manager`, `doctor`, `receptionist`) for each `(clinic_id, user_id)` pair.
   - `public.platform_admins` identifies SaaS platform administrators outside clinic memberships.

2. **Practicing Clinic Owner Extensibility**
   - A clinic `owner` only needs one row in `clinic_members` (`role = 'owner'`) per clinic, enforced by `UNIQUE (clinic_id, user_id)`.
   - In subsequent phases, a dedicated `doctors` profile table will reference `clinic_members(id)` (or `(clinic_id, user_id)`), allowing an `owner` (or `manager`) to also maintain a practicing doctor profile without duplicating `clinic_members` rows or overloading `clinic_members.role`.

3. **Atomic Clinic Provisioning**
   - Direct `INSERT` privileges on `public.clinics` are revoked from `authenticated` and `anon`. Clinics are provisioned exclusively through `public.create_clinic_with_owner(...)` (`SECURITY INVOKER`, `set search_path = ''`) delegating to `private.provision_clinic_with_owner(...)` (`SECURITY DEFINER` in the unexposed `private` schema, strict `auth.uid()` verification, restricted to `authenticated` and `service_role`).
   - All remaining database-level clinic inserts (e.g., internal `service_role` / migrations) share per-user transaction serialization via the `before_clinic_insert_guard` trigger (`private.handle_before_clinic_insert()`).
   - Within a single Postgres transaction, creating a clinic atomically executes:
     1. Acquiring a 64-bit per-user advisory lock (`pg_advisory_xact_lock`).
     2. Validating all clinic details, non-null MVP preferences, and computing the Postgres-side canonical SHA-256 `onboarding_request_hash`.
     3. Resolving idempotent retries (allowing valid identical retries even after quota is reached, rejecting conflicting payloads, and rejecting replay when historical `onboarding_request_hash IS NULL`).
     4. Enforcing separate ownership quota (`private.owned_clinic_count(user_id) < private.max_clinics_per_user(user_id)`) and initial onboarding eligibility.
     5. Inserting `public.clinics`, triggering `on_clinic_created` (`private.handle_new_clinic()`) to insert `clinic_members` (`owner`), safe-default `clinic_settings` (`Asia/Kolkata`, `INR`, `15`, `false`), and `clinic.created` in `audit_logs`, then applying validated preferences to `clinic_settings` and logging `clinic.settings_initialized`.

---

## Entity Relationship Diagram

```mermaid
erDiagram
  AUTH_USERS ||--|| PROFILES : "1:1 (id -> auth.users.id)"
  PROFILES ||--o| PLATFORM_ADMINS : "1:0..1 (user_id)"
  PROFILES ||--o{ CLINICS : "creates (created_by)"
  PROFILES ||--o{ CLINIC_MEMBERS : "1:N (user_id)"
  CLINICS ||--o{ CLINIC_MEMBERS : "1:N (clinic_id)"
  CLINICS ||--|| CLINIC_SETTINGS : "1:1 (clinic_id)"
  CLINICS ||--o{ CLINIC_INVITATIONS : "1:N (clinic_id)"
  PROFILES ||--o{ CLINIC_INVITATIONS : "invites (invited_by)"
  CLINICS |o--o{ AUDIT_LOGS : "1:N optional (clinic_id)"
  PROFILES |o--o{ AUDIT_LOGS : "1:N optional (actor_id)"
  PROFILES ||--o| DOCTOR_PROFILES : "1:0..1 (user_id)"
  CLINICS ||--o{ CLINIC_DOCTORS : "1:N (clinic_id)"
  DOCTOR_PROFILES ||--o{ CLINIC_DOCTORS : "1:N (doctor_profile_id, user_id)"
  CLINIC_MEMBERS ||--o| CLINIC_DOCTORS : "1:0..1 (clinic_id, user_id, clinic_member_id)"

  PROFILES {
    uuid id PK
    text full_name
    text phone
    text avatar_url
    timestamptz created_at
    timestamptz updated_at
  }

  CLINICS {
    uuid id PK
    text name
    text slug UK
    text email
    text phone
    text address
    text city
    text state
    text pincode
    uuid onboarding_idempotency_key
    text onboarding_request_hash
    clinic_status status
    uuid created_by FK
    timestamptz created_at
    timestamptz updated_at
  }

  CLINIC_MEMBERS {
    uuid id PK
    uuid clinic_id FK
    uuid user_id FK
    clinic_role role
    clinic_member_status status
    timestamptz created_at
    timestamptz updated_at
  }

  PLATFORM_ADMINS {
    uuid user_id PK
    timestamptz created_at
  }

  CLINIC_INVITATIONS {
    uuid id PK
    uuid clinic_id FK
    uuid invited_by FK
    text email
    clinic_role role
    text token_hash UK
    invitation_status status
    timestamptz expires_at
    timestamptz accepted_at
    uuid accepted_by FK
    timestamptz revoked_at
    uuid revoked_by FK
    timestamptz created_at
  }

  CLINIC_SETTINGS {
    uuid clinic_id PK
    text timezone
    text currency
    text logo_url
    integer appointment_duration
    boolean online_booking_enabled
    timestamptz updated_at
  }

  AUDIT_LOGS {
    uuid id PK
    uuid clinic_id FK
    uuid actor_id FK
    text action
    text entity_type
    text entity_id
    jsonb metadata
    timestamptz created_at
  }
```

---

## PostgreSQL Enums

| Enum Type | Values | Used In |
| :--- | :--- | :--- |
| `public.clinic_status` | `active`, `inactive`, `suspended` | `clinics.status` |
| `public.clinic_role` | `owner`, `manager`, `doctor`, `receptionist` | `clinic_members.role`, `clinic_invitations.role` |
| `public.clinic_member_status` | `active`, `inactive`, `suspended` | `clinic_members.status` |
| `public.clinic_doctor_status` | `active`, `inactive`, `suspended` | `clinic_doctors.status` |
| `public.invitation_status` | `pending`, `accepted`, `revoked`, `expired` | `clinic_invitations.status` |

---

## Table & Column Definitions

### 1. `public.profiles`
User profile metadata synchronized 1:1 with `auth.users` via `on_auth_user_created` (`private.handle_new_user()`).

| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NO` | — | PK, FK → `auth.users(id) ON DELETE CASCADE` |
| `full_name` | `text` | `NO` | `''::text` | Display name |
| `phone` | `text` | `YES` | `NULL` | Contact phone number |
| `avatar_url` | `text` | `YES` | `NULL` | Profile photo URL |
| `created_at` | `timestamptz` | `NO` | `now()` | Record creation time |
| `updated_at` | `timestamptz` | `NO` | `now()` | Maintained by `set_profiles_updated_at` trigger |

### 2. `public.clinics`
Tenant clinic entities.

| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NO` | `gen_random_uuid()` | PK |
| `name` | `text` | `NO` | — | `CHECK (char_length(trim(name)) BETWEEN 2 AND 160)` |
| `slug` | `text` | `NO` | — | `UNIQUE`, `CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 2 AND 80)` |
| `email` | `text` | `YES` | `NULL` | `CHECK (email IS NULL OR email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')` |
| `phone` | `text` | `YES` | `NULL` | Clinic contact number |
| `address` | `text` | `YES` | `NULL` | Street address |
| `city` | `text` | `YES` | `NULL` | City |
| `state` | `text` | `YES` | `NULL` | State / region |
| `pincode` | `text` | `YES` | `NULL` | `CHECK (pincode IS NULL OR char_length(trim(pincode)) BETWEEN 4 AND 12)` |
| `onboarding_idempotency_key` | `uuid` | `YES` | `NULL` | Partial unique index `(created_by, onboarding_idempotency_key) WHERE onboarding_idempotency_key IS NOT NULL` for replay-safe onboarding; immutable to clients |
| `onboarding_request_hash` | `text` | `YES` | `NULL` | Canonical Postgres-computed SHA-256 hex digest (`^[0-9a-f]{64}$`); remains `NULL` for historical rows without fabricated hashes; immutable to clients |
| `status` | `public.clinic_status` | `NO` | `'active'` | Operational status |
| `created_by` | `uuid` | `NO` | `auth.uid()` | FK → `public.profiles(id) ON DELETE RESTRICT` |
| `created_at` | `timestamptz` | `NO` | `now()` | Record creation time |
| `updated_at` | `timestamptz` | `NO` | `now()` | Maintained by `set_clinics_updated_at` trigger |

### 3. `public.clinic_members`
Many-to-many membership and RBAC mapping between `profiles` and `clinics`.

| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NO` | `gen_random_uuid()` | PK |
| `clinic_id` | `uuid` | `NO` | — | FK → `public.clinics(id) ON DELETE CASCADE` |
| `user_id` | `uuid` | `NO` | — | FK → `public.profiles(id) ON DELETE CASCADE` |
| `role` | `public.clinic_role` | `NO` | — | `owner`, `manager`, `doctor`, or `receptionist` |
| `status` | `public.clinic_member_status` | `NO` | `'active'` | Membership state |
| `created_at` | `timestamptz` | `NO` | `now()` | Record creation time |
| `updated_at` | `timestamptz` | `NO` | `now()` | Maintained by `set_clinic_members_updated_at` trigger |

- **Unique Constraint:** `clinic_members_clinic_id_user_id_key` on `(clinic_id, user_id)`.

### 4. `public.platform_admins`
Internal SaaS platform administrators (`1:0..1` with `profiles`). Client writes are completely denied.

| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `user_id` | `uuid` | `NO` | — | PK, FK → `public.profiles(id) ON DELETE CASCADE` |
| `created_at` | `timestamptz` | `NO` | `now()` | Grant timestamp |

### 5. `public.clinic_invitations`
Pending and historical staff invitations using hashed tokens (never plaintext tokens). Direct `INSERT`, `UPDATE`, and `DELETE` are revoked from authenticated roles; column-level `SELECT` excludes `token_hash`.

| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NO` | `gen_random_uuid()` | PK |
| `clinic_id` | `uuid` | `NO` | — | FK → `public.clinics(id) ON DELETE CASCADE` |
| `invited_by` | `uuid` | `NO` | `auth.uid()` | FK → `public.profiles(id) ON DELETE RESTRICT` |
| `email` | `text` | `NO` | — | Normalized lowercase; `CHECK (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')` & `clinic_invitations_email_lowercase_check` |
| `role` | `public.clinic_role` | `NO` | — | `clinic_invitations_non_owner_role_check (role in ('manager', 'doctor', 'receptionist'))` |
| `token_hash` | `text` | `NO` | — | `UNIQUE`, SHA-256 hex digest (`clinic_invitations_token_hash_sha256_check`); excluded from client `SELECT` grants |
| `status` | `public.invitation_status` | `NO` | `'pending'` | `clinic_invitations_status_timestamps_check` ties `accepted`/`revoked` states to actor/timestamp columns |
| `expires_at` | `timestamptz` | `NO` | `now() + interval '48 hours'` | `CHECK (expires_at > created_at)` |
| `accepted_at` | `timestamptz` | `YES` | `NULL` | Recorded atomically upon acceptance |
| `accepted_by` | `uuid` | `YES` | `NULL` | FK → `public.profiles(id) ON DELETE SET NULL` |
| `revoked_at` | `timestamptz` | `YES` | `NULL` | Recorded atomically upon revocation/regeneration |
| `revoked_by` | `uuid` | `YES` | `NULL` | FK → `public.profiles(id) ON DELETE SET NULL` |
| `created_at` | `timestamptz` | `NO` | `now()` | Creation timestamp |

### 6. `public.clinic_settings`
Per-clinic configuration (`1:1` with `clinics`).

| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `clinic_id` | `uuid` | `NO` | — | PK, FK → `public.clinics(id) ON DELETE CASCADE` (not updatable by clients) |
| `timezone` | `text` | `NO` | `'Asia/Kolkata'` | Baseline `char_length(trim(timezone)) > 0` + temporary MVP `clinic_settings_mvp_timezone_check (timezone = 'Asia/Kolkata')` |
| `currency` | `text` | `NO` | `'INR'` | Baseline `currency ~ '^[A-Z]{3}$'` + temporary MVP `clinic_settings_mvp_currency_check (currency = 'INR')` |
| `logo_url` | `text` | `YES` | `NULL` | Branding image URL |
| `appointment_duration` | `integer` | `NO` | `15` | Baseline `between 5 and 240` + temporary MVP `clinic_settings_mvp_appointment_duration_check (appointment_duration in (10, 15, 20, 30))` |
| `online_booking_enabled` | `boolean` | `NO` | `false` | Temporary MVP `clinic_settings_mvp_online_booking_check (online_booking_enabled = false)` |
| `updated_at` | `timestamptz` | `NO` | `now()` | Maintained by `set_clinic_settings_updated_at` trigger (not directly updatable by clients) |

> **Temporary MVP Constraints Note:** `clinic_settings_mvp_timezone_check`, `clinic_settings_mvp_currency_check`, `clinic_settings_mvp_appointment_duration_check`, and `clinic_settings_mvp_online_booking_check` intentionally lock single-clinic Indian MVP defaults at the database level. Future multi-region or online-booking phases can drop and widen these named constraints independently via incremental migrations without altering historical rows.

### 7. `public.audit_logs`
Append-only audit log supporting both clinic-scoped (`clinic_id IS NOT NULL`) and platform-level (`clinic_id IS NULL`) events.

| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NO` | `gen_random_uuid()` | PK |
| `clinic_id` | `uuid` | `YES` | `NULL` | FK → `public.clinics(id) ON DELETE SET NULL` (preserves history) |
| `actor_id` | `uuid` | `YES` | `NULL` | FK → `public.profiles(id) ON DELETE SET NULL` (preserves history) |
| `action` | `text` | `NO` | — | `CHECK (char_length(trim(action)) > 0)` |
| `entity_type` | `text` | `NO` | — | `CHECK (char_length(trim(entity_type)) > 0)` |
| `entity_id` | `text` | `YES` | `NULL` | Target entity identifier |
| `metadata` | `jsonb` | `NO` | `'{}'::jsonb` | `CHECK (jsonb_typeof(metadata) = 'object')` |
| `created_at` | `timestamptz` | `NO` | `now()` | Event timestamp |

---

## Indexing Strategy

All foreign keys, unique constraints, RLS predicates, and primary access paths are indexed without creating redundant single-column indexes where a composite/unique index already shares the leftmost column:

| Table | Index | Definition | Purpose |
| :--- | :--- | :--- | :--- |
| `profiles` | `profiles_pkey` | `UNIQUE (id)` | PK / user lookup |
| `clinics` | `clinics_pkey` | `UNIQUE (id)` | PK |
| `clinics` | `clinics_slug_key` | `UNIQUE (slug)` | Tenant routing by slug |
| `clinics` | `clinics_created_by_idempotency_uidx` | `UNIQUE (created_by, onboarding_idempotency_key) WHERE onboarding_idempotency_key IS NOT NULL` | Replay-safe onboarding idempotency |
| `clinics` | `clinics_created_by_idx` | `(created_by)` | FK index |
| `clinics` | `clinics_status_created_at_idx` | `(status, created_at DESC)` | Admin clinic filtering & sorting |
| `clinic_members` | `clinic_members_pkey` | `UNIQUE (id)` | PK |
| `clinic_members` | `clinic_members_clinic_id_user_id_key` | `UNIQUE (clinic_id, user_id)` | Membership uniqueness & `clinic_id` FK/RLS scans |
| `clinic_members` | `clinic_members_user_id_status_idx` | `(user_id, status)` | `user_id` FK & active clinics per user |
| `platform_admins` | `platform_admins_pkey` | `UNIQUE (user_id)` | PK & FK lookup |
| `clinic_invitations` | `clinic_invitations_pkey` | `UNIQUE (id)` | PK |
| `clinic_invitations` | `clinic_invitations_token_hash_key` | `UNIQUE (token_hash)` | Token verification lookup |
| `clinic_invitations` | `clinic_invitations_clinic_id_status_idx` | `(clinic_id, status)` | `clinic_id` FK & clinic invitation lists |
| `clinic_invitations` | `clinic_invitations_invited_by_idx` | `(invited_by)` | FK index |
| `clinic_invitations` | `clinic_invitations_lower_email_status_idx` | `(lower(email), status)` | Case-insensitive invitee lookup |
| `clinic_invitations` | `clinic_invitations_pending_email_uidx` | `UNIQUE (clinic_id, lower(email)) WHERE status = 'pending'` | Prevents duplicate active invites per email/clinic |
| `clinic_invitations` | `clinic_invitations_accepted_by_idx` | `(accepted_by) WHERE accepted_by IS NOT NULL` | Covering partial FK index |
| `clinic_invitations` | `clinic_invitations_revoked_by_idx` | `(revoked_by) WHERE revoked_by IS NOT NULL` | Covering partial FK index |
| `clinic_settings` | `clinic_settings_pkey` | `UNIQUE (clinic_id)` | PK & 1:1 FK lookup |
| `audit_logs` | `audit_logs_pkey` | `UNIQUE (id)` | PK |
| `audit_logs` | `audit_logs_clinic_id_created_at_idx` | `(clinic_id, created_at DESC)` | `clinic_id` FK & clinic audit timeline |
| `audit_logs` | `audit_logs_actor_id_idx` | `(actor_id)` | FK index |
| `audit_logs` | `audit_logs_entity_idx` | `(entity_type, entity_id)` | Entity history filtering |
| `audit_logs` | `audit_logs_metadata_gin_idx` | `GIN (metadata jsonb_path_ops)` | JSONB containment filtering (`@>`) |

---

## Security, RLS & Future Auth/RBAC Contracts

### Deny-by-Default & Least-Privilege Grants
- `anon` and `PUBLIC` have **zero privileges** on all 7 `public` tables and zero `TO anon` RLS policies.
- Default `authenticated` privileges were explicitly revoked on all 7 tables and replaced with least-privilege table and column grants:
  - `public.clinics`: `authenticated` holds `SELECT` and column-scoped `UPDATE (name, slug, email, phone, address, city, state, pincode, status)` restricted by RLS to active clinic `owner`s only (`clinics_update_owner_only`). Direct `INSERT` and updates to `id`, `created_by`, `created_at`, `updated_at`, `onboarding_idempotency_key`, and `onboarding_request_hash` are revoked.
  - `public.clinic_members`: Direct `INSERT`, `UPDATE`, and `DELETE` are revoked from `authenticated`, `anon`, and `PUBLIC`. Mutations happen exclusively through atomic `update_clinic_member_role`, `update_clinic_member_status`, and `accept_clinic_invitation` RPCs; `SELECT` returns staff rows only for active `owner`/`manager` callers (`clinic_members_select_member`) and self-membership rows for all members (including suspended/inactive).
  - `public.clinic_invitations`: Direct `INSERT`, `UPDATE`, and `DELETE` are revoked; column-level `SELECT` excludes `token_hash` and RLS limits direct visibility to active clinic `owner`s (`clinic_invitations_select_owner_only`).
  - `public.clinic_settings`: `authenticated` holds `SELECT` and column-scoped `UPDATE (timezone, currency, logo_url, appointment_duration, online_booking_enabled)` restricted to active clinic `owner`s (`clinic_settings_update_owner_only`).
  - `public.platform_admins`: `SELECT` only for `authenticated`.
  - `public.audit_logs`: `SELECT` (restricted by `audit_logs_select_clinic_owner_or_admin` to clinic `owner`s and `platform_admins`) only for authenticated queries; `UPDATE`, `DELETE`, `TRUNCATE`, and direct client `INSERT` are revoked.
- `public.doctor_profiles` & `public.clinic_doctors`: `SELECT` only for authorized `authenticated` roles; `INSERT`/`UPDATE`/`DELETE` revoked from `PUBLIC`/`anon`/`authenticated` (mutations restricted to self-service and clinic-owner RPCs; platform admins excluded from clinical access).
- RLS is enabled on every table (`profiles`, `clinics`, `clinic_members`, `platform_admins`, `clinic_invitations`, `clinic_settings`, `audit_logs`, `doctor_profiles`, `clinic_doctors`).

### Security Functions (`private` Schema)
Stored in the non-exposed `private` schema (`search_path = ''`, `SECURITY DEFINER` where privileged lookups or trigger execution are required):
- `private.is_platform_admin()` — evaluates whether `(select auth.uid())` exists in `public.platform_admins`.
- `private.is_clinic_member(p_clinic_id uuid)` — verifies both an active caller membership (`status = 'active'`) and an active parent clinic (`clinics.status = 'active'`).
- `private.has_clinic_role(p_clinic_id uuid, p_roles public.clinic_role[])` — verifies an active caller membership in `p_clinic_id` with one of `p_roles` and an active parent clinic.
- `private.shares_active_clinic(p_profile_id uuid)` — restricts direct teammate profile reads (`public.profiles` `SELECT`) to active `owner` and `manager` callers sharing an active clinic.
- `private.can_create_clinic()` — verifies authenticated, email-confirmed user with a `profiles` row and no `inactive`/`suspended` memberships or clinics (enforced in `create_clinic_with_owner()`, `is_clinic_slug_available()`, and `handle_before_clinic_insert()`).
- `private.max_clinics_per_user(p_user_id uuid)` — returns the clinic ownership quota (`1` in MVP Phase 2.3). Designed so future subscription/billing migrations can resolve per-user or per-plan entitlements cleanly without adding `UNIQUE (user_id)` on `clinic_members`.
- `private.owned_clinic_count(p_user_id uuid)` — counts only `role = 'owner'` rows in `clinic_members` so ordinary `doctor`, `receptionist`, and `manager` staff memberships never permanently consume ownership quota.
- `private.compute_clinic_onboarding_hash(...)` — computes deterministic canonical JSONB -> SHA-256 hex digest solely inside Postgres across all 12 onboarding fields and preferences.
- `private.is_clinic_slug_available(p_slug text)` — `SECURITY DEFINER` boolean slug availability helper backing `public.check_clinic_slug_available(p_slug)` (`SECURITY INVOKER`).
- `private.provision_clinic_with_owner(...)` — `SECURITY DEFINER` provisioning implementation in the unexposed `private` schema (`set search_path = ''`) backing the `SECURITY INVOKER` `public.create_clinic_with_owner(...)` wrapper so no exposed `public` `SECURITY DEFINER` RPC exists.
- `private.get_clinic_staff_directory(p_clinic_id uuid)` — backs `public.get_clinic_staff_directory`; owner/manager authorized directory returning profile metadata, auth email, role, status, and timestamps.
- `private.create_clinic_invitation(...)`, `private.revoke_clinic_invitation(...)`, `private.regenerate_clinic_invitation(...)`, `private.inspect_clinic_invitation(...)`, `private.accept_clinic_invitation(...)`, `private.update_clinic_member_role(...)`, `private.update_clinic_member_status(...)` — `SECURITY DEFINER` RBAC and invitation lifecycle implementations backed by thin `public.*` `SECURITY INVOKER` wrappers using monotonic lock order (`clinics FOR SHARE` → `pg_advisory_xact_lock` → `clinic_members` → `clinic_invitations FOR UPDATE`).
- `private.guard_clinic_owner_locks()` & `private.guard_clinic_owner_invariants()` — `BEFORE`/`AFTER` triggers on `public.clinic_members` (`guard_clinic_owner_before` / `guard_clinic_owner_after`) acquiring `clinic_owners:<clinic_id>` advisory locks to guarantee a clinic never loses its last active `owner` while permitting legitimate parent `DELETE FROM public.clinics` cascading cleanup.
- `private.handle_new_user()` — trigger on `auth.users` creating `public.profiles` without roles or emails.
- `private.handle_before_clinic_insert()` — `BEFORE INSERT` trigger on `public.clinics` enforcing input normalization, per-user 64-bit `pg_advisory_xact_lock` serialization across all creation paths, and creator/quota validation under user sessions.
- `private.handle_new_clinic()` — `AFTER INSERT` trigger on `public.clinics` atomically creating `clinic_members` (`owner`), safe-default `clinic_settings` (`Asia/Kolkata`, `INR`, `15`, `false`), and `audit_logs` (`clinic.created`) with zero session GUCs.

### Anti-Escalation Rules
- Only active clinic `owner`s may invoke staff invitation (`create`, `revoke`, `regenerate`) and membership management (`role`, `status`) RPCs.
- Invitations and `update_clinic_member_role` cannot assign the `'owner'` role or platform admin status; callers cannot alter their own membership or existing owners.
- `clinic_invitations.token_hash` stores only a 64-character lowercase SHA-256 hex digest and is excluded from client `SELECT` grants and RPC return payloads; raw tokens are never logged in `audit_logs`.

### Implemented Phase 2.4 Security Contracts
1. **Atomic Invitation & RBAC RPCs:** Implemented via `public.*` `SECURITY INVOKER` wrappers + `private.*` `SECURITY DEFINER` cores with verified email enforcement, strict non-owner constraints, and atomic `audit_logs` recording.
2. **Sole-Owner Protection:** Enforced by `guard_clinic_owner_before` / `guard_clinic_owner_after` on `public.clinic_members` (`P0001: Clinic must retain at least one active owner`).
3. **Clinic Context Enforcement:** Protected UI routes, Server Actions, and PostgreSQL helpers validate both active clinic status and active caller membership. See [`docs/RBAC.md`](./RBAC.md) for the full Phase 2.4 permission matrix and invitation sequence architecture.

---

## Migration History & Instructions

### Applied Migrations (`supabase/migrations/`)
1. `20261221223436_initial_doctor_crm_schema.sql` — initial starter tables (retained unmodified for history).
2. `20261221231549_phase_2_1_database_foundation.sql` — dropped empty starter clinical tables (`interactions`, `appointments`, `patients`, `doctors`), removed `role` and `email` from `profiles`, and created the 7 Phase 2.1 foundation tables, enums, indexes, and RLS policies.
3. `20261221231711_harden_clinic_creation_security_invoker.sql` — switched `public.create_clinic_with_owner(...)` to `SECURITY INVOKER` backed by `private.handle_new_clinic()` trigger on `public.clinics`.
4. `20261222115027_phase_2_3_clinic_onboarding.sql` — added `clinics.onboarding_idempotency_key`, self-membership `SELECT` visibility on `clinic_members`, `private.can_create_clinic()` guard on `clinics_insert_creator`, atomic preferences + idempotency + advisory locking in `create_clinic_with_owner(...)` & `private.handle_new_clinic()`, and `check_clinic_slug_available`.
5. `20261222115109_harden_slug_check_security_invoker.sql` — moved privileged slug check into `private.is_clinic_slug_available(p_slug)` and kept `public.check_clinic_slug_available(p_slug)` as `SECURITY INVOKER`.
6. `20261222125845_phase_2_3_security_hardening.sql` — revoked direct `INSERT` and idempotency column `UPDATE` privileges on `public.clinics`, hardened privileges across all 7 tables, secured `create_clinic_with_owner(...)` ignoring `p_require_no_existing_clinic`, separated clinic ownership quota (`private.max_clinics_per_user()` / `private.owned_clinic_count()`) from staff roles and initial onboarding eligibility, added Postgres-side SHA-256 `onboarding_request_hash` idempotency verification, added shared `BEFORE INSERT` concurrency serialization (`private.handle_before_clinic_insert()`), removed `app.clinic_*` GUCs, and enforced strict temporary MVP `CHECK` constraints on `public.clinic_settings`.
7. `20261222130343_harden_create_clinic_wrapper_security_invoker.sql` — moved the `SECURITY DEFINER` provisioning core into `private.provision_clinic_with_owner(...)` and converted `public.create_clinic_with_owner(...)` into a thin `SECURITY INVOKER` wrapper, clearing Supabase Security Advisor lint `0029`.
8. `20261222150357_phase_2_4_rbac_and_staff_management.sql` — hardened `clinic_invitations` (48h expiry default, `accepted_at`/`accepted_by`/`revoked_at`/`revoked_by`, lowercase/non-owner/SHA-256/timestamp checks), updated `is_clinic_member`/`has_clinic_role`/`shares_active_clinic` to enforce both active clinic and active membership, revoked direct `clinic_members`/`clinic_invitations` mutations and `token_hash` column `SELECT`, restricted clinic/settings updates to owners, added owner invariant triggers (`guard_clinic_owner_before`/`guard_clinic_owner_after`), and implemented the Phase 2.4 private/public RBAC and invitation lifecycle RPCs.
9. `20261222150507_phase_2_4_index_invitation_actor_fks.sql` — added partial covering FK indexes `clinic_invitations_accepted_by_idx` and `clinic_invitations_revoked_by_idx`.
10. `20261222171527_phase_2_5_database_security_hardening.sql` — locked down `audit_logs` immutability (`16 KB` metadata cap + `prevent_audit_log_mutation()` trigger), restricted `profiles` to column-scoped `UPDATE (full_name, phone, avatar_url)` with `full_name`/`phone`/`avatar_url` constraints and `get_user_profile_integrity_summary()`, revoked unused direct `clinics` and `clinic_settings` mutations and enforced DB reserved slug/phone/logo URL checks, tightened `clinic_invitations_status_timestamps_check` cleanly for `ON DELETE SET NULL`, added `UNIQUE (clinic_id, id)` on `clinic_members`, revoked `PUBLIC`/`anon` on `set_updated_at()`, and locked future `postgres` default privileges in `public` and `private`.
11. `20261222172703_phase_2_5_fix_integrity_summary_authz.sql` — refined `private.get_user_profile_integrity_summary()` authorization to inspect caller `auth.uid()`/`auth.role()`/session context rather than `SECURITY DEFINER` owner `current_user`.
12. `20261222174322_phase_2_5_database_rate_limiting.sql` — added internal `private.rate_limits` and `private.consume_rate_limit()` / `private.cleanup_expired_rate_limits()`, switched `check_clinic_slug_available` and `inspect_clinic_invitation` to `VOLATILE` with HTTP `429` (`Retry-After`), and updated all 7 mutating RPCs (`create_clinic_with_owner`, `create_clinic_invitation`, `revoke_clinic_invitation`, `regenerate_clinic_invitation`, `accept_clinic_invitation`, `update_clinic_member_role`, `update_clinic_member_status`) to `RETURNS jsonb` structured envelopes with outer counter commits + inner business subtransactions (`response.status` / `Retry-After`) while dropping legacy unthrottled overloads. See [`docs/SECURITY.md`](./SECURITY.md) for the full threat model and privilege matrix.
13. `20261224114007_phase_3_1_doctor_profile_management.sql` — added `public.clinic_doctor_status`, composite unique constraint `clinic_members_clinic_user_id_key`, `public.doctor_profiles`, `public.clinic_doctors` (with composite FKs and `ON DELETE RESTRICT`), non-unique unverified registration lookup index `doctor_profiles_reg_lookup_idx`, lifecycle & invariant triggers (`guard_clinic_doctor_invariants`, `sync_clinic_doctor_on_member_change`), rate-limit buckets (`doctor_profile_write`, `clinic_doctor_manage`), and 9 private/public RPCs (`get_own_doctor_profile`, `get_associable_clinic_doctors`, `get_clinic_doctors`, `get_clinic_doctor_details`, `create_doctor_profile`, `update_doctor_profile`, `associate_doctor_with_clinic`, `update_clinic_doctor_settings`, `update_clinic_doctor_status`). See [`docs/DOCTORS.md`](./DOCTORS.md).
14. `20261224121714_phase_3_1_doctor_fk_indexes.sql` — added covering composite FK indexes `clinic_doctors_doctor_user_idx (doctor_profile_id, user_id)` and `clinic_doctors_member_composite_idx (clinic_id, user_id, clinic_member_id)` and dropped redundant prefix index `clinic_doctors_doctor_profile_idx`.

### Authoring & Applying New Migrations
Never edit already-applied migration files or reset the remote database. Always create incremental migrations:

```bash
# 1. Create a timestamped migration file
npx supabase migration new <descriptive_snake_case_name>

# 2. Apply migrations to the linked remote project (requires supabase login + link)
npx supabase link --project-ref wlnguubhwjovjoolnrig
npx supabase db push
```

When using an authenticated Supabase MCP session in IDE workflows, apply incremental DDL via `apply_migration`, keep the local filename timestamp in `supabase/migrations/` aligned with `list_migrations`, and verify with `get_advisors` (`security` and `performance`).

---

## TypeScript Type Generation

Shared generated database types live in [`packages/database/src/database.types.ts`](../packages/database/src/database.types.ts) and are re-exported by [`packages/database/src/index.ts`](../packages/database/src/index.ts) (`@doctor-crm/database`) for `apps/web`.

### Option A: Supabase CLI (Developer Terminal / CI)
```bash
# Authenticate once with Supabase CLI
npx supabase login

# Link to the Doctor CRM project (or pass --project-id directly)
npx supabase link --project-ref wlnguubhwjovjoolnrig

# Generate TypeScript types directly into the shared database package
npx supabase gen types typescript --linked --schema public > packages/database/src/database.types.ts
```

### Option B: Authenticated Supabase MCP
When working via an authenticated Supabase MCP session without local CLI login, invoke `generate_typescript_types` for `project_id: "wlnguubhwjovjoolnrig"` and `schemas: ["public"]`, write the output to `packages/database/src/database.types.ts`, and verify with:

```bash
npx turbo run check-types
```
