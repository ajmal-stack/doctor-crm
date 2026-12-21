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
   - Clinics are created via `public.create_clinic_with_owner(...)` (`SECURITY INVOKER`) backed by the `on_clinic_created` trigger (`private.handle_new_clinic()`).
   - Within a single Postgres transaction, inserting a clinic automatically creates:
     1. The `clinics` row (`created_by = auth.uid()`).
     2. The founder's active `owner` membership in `clinic_members`.
     3. The default 1:1 `clinic_settings` row (`timezone = 'Asia/Kolkata'`, `currency = 'INR'`, `appointment_duration = 15`, `online_booking_enabled = false`).
     4. An immutable `clinic.created` entry in `audit_logs`.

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
Pending and historical staff invitations using hashed tokens (never plaintext tokens).

| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NO` | `gen_random_uuid()` | PK |
| `clinic_id` | `uuid` | `NO` | — | FK → `public.clinics(id) ON DELETE CASCADE` |
| `invited_by` | `uuid` | `NO` | `auth.uid()` | FK → `public.profiles(id) ON DELETE RESTRICT` |
| `email` | `text` | `NO` | — | `CHECK (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')` |
| `role` | `public.clinic_role` | `NO` | — | Invited clinic role |
| `token_hash` | `text` | `NO` | — | `UNIQUE`, `CHECK (char_length(token_hash) >= 32)` |
| `status` | `public.invitation_status` | `NO` | `'pending'` | Lifecycle status |
| `expires_at` | `timestamptz` | `NO` | `now() + interval '7 days'` | `CHECK (expires_at > created_at)` |
| `created_at` | `timestamptz` | `NO` | `now()` | Creation timestamp |

### 6. `public.clinic_settings`
Per-clinic configuration (`1:1` with `clinics`).

| Column | Type | Nullable | Default | Constraints / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `clinic_id` | `uuid` | `NO` | — | PK, FK → `public.clinics(id) ON DELETE CASCADE` |
| `timezone` | `text` | `NO` | `'Asia/Kolkata'` | `CHECK (char_length(trim(timezone)) > 0)` |
| `currency` | `text` | `NO` | `'INR'` | `CHECK (currency ~ '^[A-Z]{3}$')` |
| `logo_url` | `text` | `YES` | `NULL` | Branding image URL |
| `appointment_duration` | `integer` | `NO` | `15` | `CHECK (appointment_duration BETWEEN 5 AND 240)` |
| `online_booking_enabled` | `boolean` | `NO` | `false` | Public booking toggle |
| `updated_at` | `timestamptz` | `NO` | `now()` | Maintained by `set_clinic_settings_updated_at` trigger |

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
- RLS is enabled on every table (`profiles`, `clinics`, `clinic_members`, `platform_admins`, `clinic_invitations`, `clinic_settings`, `audit_logs`).
- `platform_admins` grants only `SELECT` to `authenticated`; platform admin grants can only be mutated via SQL / `service_role`.
- `audit_logs` grants only `SELECT` and `INSERT` to `authenticated`; `UPDATE`, `DELETE`, and `TRUNCATE` are revoked to keep audit trails immutable.

### Security Functions (`private` Schema)
Stored in the non-exposed `private` schema (`search_path = ''`, `SECURITY DEFINER` where RLS recursion avoidance is required, `REVOKE ALL FROM PUBLIC, anon`, `GRANT EXECUTE TO authenticated`):
- `private.is_platform_admin()` — evaluates whether `(select auth.uid())` exists in `public.platform_admins`.
- `private.is_clinic_member(p_clinic_id uuid)` — verifies active membership in `p_clinic_id`.
- `private.has_clinic_role(p_clinic_id uuid, p_roles public.clinic_role[])` — verifies active membership in `p_clinic_id` with one of `p_roles`.
- `private.shares_active_clinic(p_profile_id uuid)` — allows teammates sharing an active clinic to read each other's basic `profiles` entry.
- `private.handle_new_user()` — trigger on `auth.users` creating `public.profiles` without roles or emails.
- `private.handle_new_clinic()` — trigger on `public.clinics` atomically creating `clinic_members` (`owner`), `clinic_settings`, and `audit_logs` (`clinic.created`).

### Anti-Escalation Rules
- `clinic_members` and `clinic_invitations`:
  - Only `owner` (or `platform_admins`) can add, modify, or invite `owner` / `manager` roles.
  - `manager` can only manage `doctor` and `receptionist` roles and cannot escalate anyone (including themselves) to `owner` or `manager`.
  - `owner` cannot delete their own membership directly via the API (`user_id <> (select auth.uid())`).
- `clinic_invitations.token_hash` stores only a cryptographic hash (e.g., SHA-256 hex, `>= 32` chars). Raw tokens must never be stored in the database or `audit_logs`.

### Requirements for Subsequent Phases (Auth, RBAC & Invitations)
1. **Invitation Acceptance RPC (Phase 2.2+):** Implement a `SECURITY DEFINER` function in an unexposed/restricted flow (or verified server-side Route Handler using `service_role` / scoped RPC) that hashes the presented invite token, checks `status = 'pending'`, `expires_at > now()`, and verified `auth.jwt() ->> 'email'` match, atomically marks the invitation `'accepted'`, inserts into `clinic_members`, and writes an `audit_logs` event. Do not expose `clinic_invitations` broadly via `SELECT` to non-managers.
2. **Sole-Owner Protection (Phase 2.2+):** Add a `BEFORE UPDATE OR DELETE` constraint/trigger or transactional guard when changing a member's `role` away from `'owner'` (or deactivating `status`) so a clinic cannot be left without at least one active `'owner'`.
3. **Clinic Context Enforcement:** Server Actions and Route Handlers should resolve the active clinic via `private.is_clinic_member` / RLS-backed queries rather than trusting client-supplied `clinic_id` headers without membership checks.

---

## Migration History & Instructions

### Applied Migrations (`supabase/migrations/`)
1. `20261221223436_initial_doctor_crm_schema.sql` — initial starter tables (retained unmodified for history).
2. `20261221231549_phase_2_1_database_foundation.sql` — dropped empty starter clinical tables (`interactions`, `appointments`, `patients`, `doctors`), removed `role` and `email` from `profiles`, and created the 7 Phase 2.1 foundation tables, enums, indexes, and RLS policies.
3. `20261221231711_harden_clinic_creation_security_invoker.sql` — switched `public.create_clinic_with_owner(...)` to `SECURITY INVOKER` backed by `private.handle_new_clinic()` trigger on `public.clinics`.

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
