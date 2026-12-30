# Doctor CRM

Multi-tenant healthcare SaaS application designed initially for single-doctor clinics in India while maintaining a multi-doctor, multi-clinic PostgreSQL architecture with strict Row Level Security (RLS), role-based access control (RBAC), rate-limited database RPCs, and Ant Design 6 / Next.js 16 SSR.

---

## Architecture Overview

- **Multi-Tenant Isolation:** Tenant data is anchored to `public.clinics` and `public.clinic_members` (`15` public application tables + `7` private infrastructure tables in `private`), with RLS enabled across all `22` tables (`private` schema is not exposed via Supabase Data API, except strictly scoped `anon` execution of the two `public.*` online-booking read wrappers).
- **Database-First Security Boundaries:** Direct client table mutations are revoked across core application tables (except column-scoped personal profile updates on `public.profiles`), and patient access runs strictly through `public.*` `SECURITY INVOKER` wrappers backed by `private.*` `SECURITY DEFINER` cores with `SET search_path = ''`.
- **Fail-Closed SSR & Proxy Session Management:** Next.js 16 App Router Server Components + Server Actions validate verified Supabase Auth sessions, active clinic memberships, permissions, origin rules, `no-store` cache headers, `Referrer-Policy: no-referrer`, and per-request nonce `Content-Security-Policy-Report-Only`.

---

## Technology Stack

- **Frontend / App Router:** Next.js `16.5.3` (Turbopack), React `19.3.1`, TypeScript `^5`
- **UI & Styling:** Ant Design `6.7.4` (`@ant-design/nextjs-registry`, `@ant-design/icons`), Tailwind CSS `4.3.3` (`@tailwindcss/turbopack`)
- **Backend & Database:** Supabase PostgreSQL `17` (`wlnguubhwjovjoolnrig`, `ap-south-1`), Supabase Auth (`@supabase/ssr`, `@supabase/supabase-js`)
- **Monorepo Tooling:** Turborepo `2.11.x`, npm workspaces (`npm@12.2.3`)

### Runtime Requirements

| Workflow | Minimum Node.js Version | Notes |
| :--- | :--- | :--- |
| Application build, lint, type-check & runtime | `>= 20.9.0` | Enforced in root [`package.json`](./package.json) (`engines.node`) for Next.js `16.5.3`. |
| Native TypeScript test harness (`npm run test`) | `>= 22.18.0` (LTS) or `>= 23.6.0` | Uses `node:module` `registerHooks()` in [`apps/web/tests/register-alias.mjs`](./apps/web/tests/register-alias.mjs) and unflagged native `.mts`/`.ts` type-stripping (verified locally on Node.js `v24.21.0`). |

---

## Monorepo Structure

```text
.
├── apps/
│   └── web/                         # Next.js 16 App Router SaaS application (@doctor-crm/web)
├── packages/
│   ├── database/                    # Generated Supabase TypeScript types (@doctor-crm/database)
│   └── typescript-config/           # Shared tsconfig presets (@doctor-crm/typescript-config)
├── docs/                            # Architecture, RBAC, security, QA, and module documentation
├── supabase/
│   ├── config.jsonc                 # Local Supabase CLI project config (project_id: CRM_HeathTech)
│   └── migrations/                  # Incremental timestamped PostgreSQL migrations (71 applied)
├── package.json
└── turbo.json
```

---

## Local Development Setup

### 1. Environment Variables

Copy [`apps/web/.env.example`](./apps/web/.env.example) to `apps/web/.env.local` (never commit real `.env.local` values or secret keys):

| Variable | Scope | Purpose |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public | Hosted Supabase API URL (`https://wlnguubhwjovjoolnrig.supabase.co`). |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public | Supabase publishable (anon) API key. Never use or expose service-role keys in browser env vars. |
| `NEXT_PUBLIC_SITE_URL` | Public / Server | Canonical origin for Auth redirects & invite links (`https://...` required in production). |
| `ALLOWED_APP_HOSTS` | Server (Optional) | Comma-separated host allowlist for trusted reverse-proxy forwarding in production. |
| `ALLOW_LOCALHOST_ORIGIN` | Local Test Only | Set `"true"` only when running `next start` locally over HTTP; never enable in production. |

### 2. Install Dependencies & Run Checks

```bash
npm install
npx turbo run test lint check-types build --force
npm run dev
```

---

## Supabase Configuration Notes

- **Hosted Remote Project:** `doctor-crm` (`wlnguubhwjovjoolnrig`, region `ap-south-1`, PostgreSQL `17.12.0.010`).
- **Local CLI Identifier:** [`supabase/config.jsonc`](./supabase/config.jsonc) retains `"project_id": "CRM_HeathTech"` to namespace local Docker containers if `npx supabase start` is used; this does not conflict with the remote `wlnguubhwjovjoolnrig` target resolved via `NEXT_PUBLIC_SUPABASE_URL` and explicit `npx supabase link --project-ref wlnguubhwjovjoolnrig`.
- **Migrations:** Do not edit already-applied migrations or run `db reset` against remote environments. Author incremental DDL with `npx supabase migration new <name>` and regenerate types into [`packages/database/src/database.types.ts`](./packages/database/src/database.types.ts). See [`docs/DATABASE.md`](./docs/DATABASE.md).

---

## Available Root Commands

| Command | Action |
| :--- | :--- |
| `npm run dev` | Start Next.js 16 development server via Turborepo |
| `npm run build` | Build workspace packages for production (`next build`) |
| `npm run start` | Serve compiled production build (`next start`) |
| `npm run lint` | Run ESLint across workspaces |
| `npm run check-types` | Run `tsc --noEmit` & Next.js `next typegen` across workspaces |
| `npm run test` | Execute offline regression unit tests (`node --test`, Node `22.18+`) |
| `npx turbo run test lint check-types build --force` | Run all checks uncached before sign-off |

---

## Current Roadmap Status

- **Phase 1 — Project Foundation:** Complete
- **Phase 2 — SaaS Foundation (2.1 Database – 2.7 Integration QA):** Complete for development
- **Phase 3 — Core Clinic CRM:**
  - `3.1 Doctor Profile Management`: Complete
  - `3.2 Patient Management`: Complete
  - `3.3 Doctor Availability & Scheduling`: Complete
  - `3.4 Appointment Management`: Complete
  - `3.5 Online & Walk-in Booking`: Implemented & verified (`/book/[clinicSlug]`, email OTP portal isolation, walk-in channel & inline registration, online booking settings; `online_booking_launch_enabled = false` pre-launch gate; live inbox OTP delivery gated on SMTP)
  - `3.6 Cancellation & Rescheduling`: Implemented & verified (append-only `appointment_events` ledger, atomic staff & patient cancellation/rescheduling, owner self-service policies, `/my-appointments` portal & confirmation lifecycle controls; `online_booking_launch_enabled = false` pre-launch gate)
  - `3.7 Patient Visit History` through `3.8`: Pending
- **Phases 4–8 (Queue/TV, Offline Sync, Billing, Expansion, HealthTech Integrations):** Planned

---

## Documentation Index

- [`docs/DATABASE.md`](./docs/DATABASE.md) — Complete 15-public / 7-private schema reference, ERD, grants, indexes & migration log
- [`docs/AUTHENTICATION.md`](./docs/AUTHENTICATION.md) — Supabase SSR Auth flows, passwordless OTP isolation & protected guards
- [`docs/ONBOARDING.md`](./docs/ONBOARDING.md) — 4-step Clinic Onboarding wizard, SHA-256 idempotency & quota rules
- [`docs/RBAC.md`](./docs/RBAC.md) — Role architecture, deny-by-default permission matrix, invitations & RPC inventory
- [`docs/SECURITY.md`](./docs/SECURITY.md) — Threat model, rate limiting, `rate_limits` RLS, CSP, backup strategy & blockers
- [`docs/DASHBOARD.md`](./docs/DASHBOARD.md) — Ant Design 6 / Navy-Teal design system, `DashboardShell` & workspace navigation
- [`docs/DOCTORS.md`](./docs/DOCTORS.md) — Self-service `doctor_profiles`, clinic associations & role synchronization
- [`docs/PATIENTS.md`](./docs/PATIENTS.md) — Clinic-scoped `patients`, `PAT-XXXXXX` counter, PII masking & concurrency
- [`docs/SCHEDULES.md`](./docs/SCHEDULES.md) — GiST availability constraints, whole-date overrides, slot engine & versioning
- [`docs/APPOINTMENTS.md`](./docs/APPOINTMENTS.md) — Staff & walk-in appointment booking, cross-clinic GiST locks, fee/schedule guards & PII masking
- [`docs/ONLINE-BOOKING.md`](./docs/ONLINE-BOOKING.md) — Public online booking, passwordless email OTP isolation, explicit links, lock matrix & pre-launch gates
- [`docs/APPOINTMENT-LIFECYCLE.md`](./docs/APPOINTMENT-LIFECYCLE.md) — Append-only `appointment_events`, atomic cancellation/rescheduling, dynamic self-service policies & `/my-appointments` portal
- [`docs/FOUNDATION-QA.md`](./docs/FOUNDATION-QA.md) — Phase 1–2 historical QA sign-off report (December 23, 2026 baseline)

---

## Security & Pre-Production Blockers

Development and staging milestones are active; production rollout with real clinical or patient data remains blocked until all controls tracked in [`docs/SECURITY.md`](./docs/SECURITY.md) are resolved:

1. Custom SMTP (`Resend`) sender domain DNS verification and live inbox E2E testing (`verify-email` / `reset-password`).
2. Enabling Supabase Auth Leaked-Password Protection (`auth_leaked_password_protection`).
3. Upgrading off Supabase Free (`tier_free`) for automated daily backups/PITR; manual encrypted backup and restore verification testing can be evaluated independently of purchasing a paid Supabase subscription before production launch.
4. Promoting `Content-Security-Policy-Report-Only` to enforced `Content-Security-Policy` after staging HTTPS domain soak validation.
5. Configuring edge/WAF burst throttling and ingress `?token=` log redaction on `/invite/accept`.
6. Running privileged multi-session DB concurrency verification in an authorized staging environment.
7. Completing formal DPDP Act (2023) / ABDM legal and clinical data retention governance review.
