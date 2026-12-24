# Doctor CRM — Phase 2.7 Foundation Integration & Sign-Off Report

**Assessment Date:** December 23, 2026  
**Repository:** `ajmal-stack/doctor-crm` (`main` baseline `abaf7df` + Phase 2.7 QA/automation additions)  
**Supabase Project Reference:** `wlnguubhwjovjoolnrig` (`ap-south-1`, `tier_free`)  
**Phase 2 Development Readiness:** **READY** (safe for Phase 3 Core Clinic CRM feature development)  
**Production Launch Readiness:** **NOT READY (BLOCKED)** until external SMTP verification, paid Auth controls, backup/restore verification, CSP enforcement, and production infrastructure tasks in Section 9 are completed.

---

## 1. Phase 1 & Phase 2 Foundation Completion Summary

| Phase | Deliverable | Key Engineering Artifacts | Status |
| :--- | :--- | :--- | :--- |
| Phase 1 | Turborepo Monorepo Foundation | Next.js 16, TypeScript, Ant Design 6, Tailwind CSS 4, `@doctor-crm/database`, Supabase client/server setup | Complete |
| Phase 2.1 | Multi-Tenant Database Schema | 7 core tables (`profiles`, `clinics`, `clinic_members`, `clinic_invitations`, `clinic_settings`, `platform_admins`, `audit_logs`), RLS, enums, updated_at triggers, generated types | Complete |
| Phase 2.2 | Authentication & Session Flow | Email/password login & registration, SSR cookie refresh (`proxy.ts`), open-redirect sanitization, recovery session isolation, route guards | Complete (Custom SMTP inbox pending) |
| Phase 2.3 | Clinic Onboarding & Quota Hardening | 4-step Indian clinic onboarding wizard, atomic `create_clinic_with_owner` RPC, SHA-256 payload idempotency, 1-clinic ownership MVP quota | Complete |
| Phase 2.4 | RBAC & Staff Management | Centralized permission matrix, `owner`/`manager`/`doctor`/`receptionist` enforcement, SHA-256 invite tokens, `dc_pending_invite` cookie exchange, owner invariants | Complete |
| Phase 2.5 | Database & App Security Hardening | Append-only audit log immutability, profile column grants & URL checks, PostgreSQL HTTP 429 rate limiting (`private.rate_limits`), security headers & Report-Only CSP | Complete |
| Phase 2.6 | Dashboard Foundation & Design System | Teal/navy healthcare palette, responsive `DashboardShell`, `ClinicSwitcher`, `UserMenu`, Overview, read-only Clinic Details, constrained My Profile, Staff Management shell integration | Complete |
| Phase 2.7 | Final Integration & QA Sign-Off | Offline regression test suite (`15/15`), live multi-tenant E2E & DB security regression, Accessibility 100 Lighthouse verification, documentation consolidation | Complete |

---

## 2. Consolidated Verification Matrix (57 Scenarios)

> **Summary Counts:** **50 `PASS`** · **0 `FAIL`** · **2 `BLOCKED`** · **3 `LIMITED`** · **2 `NOT TESTED`**

| Test ID | Module | Test Scenario | Expected Result | Observed Result | Evidence | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| ARCH-01 | Architecture | Repo, branch, monorepo packages & secret hygiene | Clean git tree, valid workspaces, zero secrets tracked | Verified `main`, `@doctor-crm/web` + `database` + `typescript-config`, zero secrets | Git check & build | **PASS** |
| ARCH-02 | Architecture | Migration & DB type synchronization | Remote migrations match local `supabase/migrations` & `database.types.ts` | All 12 migrations (`20261221223436`–`20261222174322`) applied & type-checked | `supabase_migrations` query & `tsc` | **PASS** |
| ARCH-03 | Architecture | Server/client boundaries & SSR shell clinic context | Each dynamic page validates auth/membership/`?clinic=` on server | Verified across `/dashboard`, `/staff`, `/clinic`, `/profile` | Source inspection & Chrome | **PASS** |
| ARCH-04 | Architecture | Documentation consistency | Foundation & security docs agree on controls & blockers | `DATABASE.md`..`DASHBOARD.md` + `FOUNDATION-QA.md` aligned | Docs review & Phase 2.7 edits | **PASS** |
| UNIT-01 | Automation | Auth validation helpers (`lib/auth/validation.ts`) | Email normalization, name bounds, strong password & terms enforced | 3/3 test specs passed offline | `apps/web/tests/foundation-regression.test.mts` | **PASS** |
| UNIT-02 | Automation | Open-redirect sanitization (`lib/auth/redirects.ts`) | External, `//`, backslash, `%2f/%5c`, CRLF, callback loops rejected | 2/2 test specs passed offline | `apps/web/tests/foundation-regression.test.mts` | **PASS** |
| UNIT-03 | Automation | Onboarding validation (`lib/onboarding/validation.ts`) | Reserved slugs, Indian mobile & PIN checks, locked MVP defaults | 3/3 test specs passed offline | `apps/web/tests/foundation-regression.test.mts` | **PASS** |
| UNIT-04 | Automation | RBAC matrix & invite hashing (`lib/rbac/*`) | Deny-by-default permissions, `owner` non-invitable, SHA-256 digest only | 2/2 test specs passed offline | `apps/web/tests/foundation-regression.test.mts` | **PASS** |
| UNIT-05 | Automation | Profile & avatar URL rules (`lib/profile/validation.ts`) | `https://` public URLs only; rejects `http://`, `javascript:`, `data:`, localhost/IPs | 2/2 test specs passed offline | `apps/web/tests/foundation-regression.test.mts` | **PASS** |
| UNIT-06 | Automation | Structured RPC envelope parsing (`rpc-envelope.ts`) | Unwraps 2xx data, non-2xx PostgREST errors, HTTP 429 `retryAfterSeconds` | 1/1 test spec passed offline | `apps/web/tests/foundation-regression.test.mts` | **PASS** |
| UNIT-07 | Automation | Role-based dashboard nav (`lib/dashboard/navigation.ts`) | Role-scoped menus, disabled future modules, `?clinic=` query helpers | 2/2 test specs passed offline | `apps/web/tests/foundation-regression.test.mts` | **PASS** |
| AUTH-01 | Auth | `/register` client form validation | Inline validation prevents short names, weak passwords, unchecked terms | All 5 field validation messages displayed cleanly in Chrome | Chrome UI test | **PASS** |
| AUTH-02 | Auth | Profile trigger `handle_new_user()` atomicity | New `auth.users` row automatically creates matching `public.profiles` row | 8/8 synthetic users created corresponding `profiles` rows | Supabase SQL check | **PASS** |
| AUTH-03 | Auth | Verified account sign-in & session persistence | Verified credentials authenticate and persist across navigations/reload | Signed in across 5+ verified QA roles and reloaded protected pages | Chrome UI test | **PASS** |
| AUTH-04 | Auth | Unverified email sign-in enforcement | Unverified account denied login and blocked from `/onboarding` & `/dashboard` | Error `"Please verify your email address before signing in."` (`email_not_confirmed`) | Auth REST & Chrome | **PASS** |
| AUTH-05 | Auth | Invalid credentials handling | Wrong password shows generic error without account enumeration | HTTP 400 `invalid_credentials`, generic `"Invalid email or password."` | Auth REST & Chrome | **PASS** |
| AUTH-06 | Auth | Protected route redirect & no-store headers | Unauthenticated routes redirect via HTTP 307 with `Cache-Control: no-store` | `/dashboard`, `/clinic`, `/profile`, `/staff` returned HTTP `307` -> `/login` | HTTP `fetch` & Chrome | **PASS** |
| AUTH-07 | Auth | Open-redirect attack resistance on `/login` | `?next=https://evil.com/phish` & `?next=//evil.com` ignored after login | Login landed on `http://localhost:3005/onboarding`, never external origin | Chrome UI test | **PASS** |
| AUTH-08 | Auth | Sign-out & browser Back-button protection | Logout clears cookies; Back button revalidates rather than showing cached UI | Back fired `GET /dashboard/staff?_rsc=...` returning HTTP `307` -> `/login` | Chrome DevTools network | **PASS** |
| AUTH-09 | Auth | Password recovery route isolation | Ordinary authenticated sessions & expired/tampered links blocked from `/reset-password` | Rendered `"Recovery link required"` and `"Invalid or expired recovery link"` | Chrome UI test | **PASS** |
| AUTH-10 | Auth | Real inbox email confirmation & password recovery | Live Resend SMTP delivery verifies inbox links end-to-end | Not executed without live external mailbox verification | Pending SMTP config | **BLOCKED** |
| ONB-01 | Onboarding | Complete 4-step wizard (`QA P27 Alpha Clinic`) | Completes Steps 1–4 and redirects to `/dashboard?created=1` | Created clinic `f1d9741b-...` (`100%`, `Owner`) cleanly in Chrome | Chrome E2E test | **PASS** |
| ONB-02 | Onboarding | Reserved slug, duplicate slug & invalid phone validation | Blocks `admin`, `tiwari-health-care`, `"123"` with inline messages | All invalid values blocked Step progression cleanly | Chrome UI test | **PASS** |
| ONB-03 | Onboarding | Atomic provisioning side effects | Creates `clinics`, owner `clinic_members`, `clinic_settings`, and `audit_logs` | Verified DB row counts and audit actions (`clinic.created`, `clinic.settings_initialized`) | DB query check | **PASS** |
| ONB-04 | Onboarding | Identical idempotent onboarding retry | Replaying identical key returns original clinic without duplicate row | HTTP `200`, `betaIdemReplaySameId: true` | REST RPC test | **PASS** |
| ONB-05 | Onboarding | Conflicting payload with existing idempotency key | Reusing key with different name rejects cleanly | HTTP `409` `IDEMPOTENCY_CONFLICT` | REST RPC test | **PASS** |
| ONB-06 | Onboarding | Single-clinic ownership quota enforcement | 2nd clinic creation by existing owner denied | HTTP `409` `ALREADY_ONBOARDED` | REST RPC test | **PASS** |
| ONB-07 | Onboarding | Direct REST `POST /rest/v1/clinics` blocked | Direct insertion privilege revoked from authenticated users | HTTP `403` / PG `42501` | REST POST test | **PASS** |
| ONB-08 | Onboarding | Atomic rollback on failed provisioning preferences | Invalid duration `25` fails without leaving partial clinic or audit rows | HTTP `400` `VALIDATION_ERROR`; `rollback_clinics: 0`, `rollback_audits: 0` | REST + SQL check | **PASS** |
| RBAC-01 | RBAC/Staff | Clinic Owner permissions & staff invite/role promotion | Owner invites `Doctor`/`Receptionist` and promotes `Doctor` -> `Manager` | Verified inside `DashboardShell` `/dashboard/staff` (`Mgr: 1`, `Doc: 0`) | Chrome E2E test | **PASS** |
| RBAC-02 | RBAC/Staff | Clinic Manager read-only directory isolation | Sees read-only directory; no invite controls, no pending invites, `403` on invite RPC | Chrome read-only banner (`Read only`), RPC `create_clinic_invitation` HTTP `403` | Chrome & REST RPC | **PASS** |
| RBAC-03 | RBAC/Staff | Doctor & Receptionist restricted from Staff Management | Sidebar hides item; direct URL shows 403 UI (`HTTP 200`), directory RPC returns `HTTP 403` | Verified `HTTP 200` SSR `"Access restricted"` UI and `HTTP 403` (`42501`) RPC | Chrome & REST RPC | **PASS** |
| RBAC-04 | RBAC/Staff | Full invitation lifecycle & audit trail inside `DashboardShell` | Create, copy, regenerate, revoke, accept, suspend, reactivate, deactivate work & log audits | Verified all 10 audit action categories in Phase 2.6 final verification & Phase 2.7 | Chrome & SQL audits | **PASS** |
| RBAC-05 | RBAC/Staff | Expired, replayed & email-mismatched invitation rejection | All invalid acceptance attempts fail cleanly | Expired -> `409` `INVALID_STATE`; Replay -> `409` `INVALID_STATE`; Mismatch -> `403` | REST RPC test | **PASS** |
| RBAC-06 | RBAC/Staff | Owner self-protection & last-owner guard | Owner cannot self-suspend or self-demote | `update_clinic_member_status` -> `403` `FORBIDDEN`; `update_clinic_member_role` -> `403` | REST RPC test | **PASS** |
| RBAC-07 | RBAC/Staff | Platform Admin isolation from clinic memberships | Holds read-only oversight & integrity RPC, denied clinic staff RPC/invites/mutations & `/dashboard` | Integrity RPC `200`; `clinic_invitations: 0`; `get_clinic_staff_directory`: `403`; Patch `403`; `/dashboard` -> `/onboarding` | Chrome & REST | **PASS** |
| RBAC-08 | RBAC/Staff | Privileged multi-session race tests (`service_role`) | Simultaneous clinic/inviter suspension vs invite accept serialized cleanly | No workspace `service_role` key available locally for synthetic DB race harness | Prior Phase 2.4/2.5 note | **NOT TESTED** |
| MT-01 | Multi-Tenant | Dual-clinic context switcher (`Manager` <-> `Doctor`) | Switching clinics recalculates role, URL `?clinic=`, and nav permissions | `qa-p27-doctor` switched Alpha (`Manager`) <-> Beta (`Doctor`) updating nav cleanly | Chrome E2E test | **PASS** |
| MT-02 | Multi-Tenant | Tenant data isolation across switch | Clinic B displays only Clinic B details (`Chennai / 20 min`) with zero Alpha data | Overview & `/dashboard/clinic` switched strictly to Beta Clinic records | Chrome E2E test | **PASS** |
| MT-03 | Multi-Tenant | Manipulated unauthorized `?clinic=<uuid>` query parameter | Requesting unrelated `Suspended Clinic` ID rejects/falls back safely | Redirected safely to authorized Beta Clinic without showing Suspended Clinic | Chrome E2E test | **PASS** |
| MT-04 | Multi-Tenant | Suspended clinic restrictions | Suspended clinic users blocked from workspace & staff RPCs | Redirected to `/onboarding` `"Clinic Access Restricted"`; RPC directory/invite -> `403` | Chrome & REST RPC | **PASS** |
| MT-05 | Multi-Tenant | Suspended & inactive membership restrictions | Suspended or inactive staff redirected out of `/dashboard` & `/dashboard/staff` | Verified suspended & deactivated member landed on `/onboarding` restricted views | Phase 2.6 final verification | **PASS** |
| DBSEC-01 | DB Security | RLS on all 7 `public` tables & hidden `private` schema | All public tables have `relrowsecurity = true`; `private.rate_limits` -> `404` REST | Confirmed via `pg_class` & `/rest/v1/rate_limits` HTTP `404` | SQL & REST | **PASS** |
| DBSEC-02 | DB Security | Audit log immutability & forgery block | Direct `POST` and `DELETE` on `audit_logs` rejected | HTTP `403` (`42501`) on both REST `POST` and `DELETE` | REST test | **PASS** |
| DBSEC-03 | DB Security | Profile column grants & cross-user protection | Only `(full_name, phone, avatar_url)` updatable; invalid inputs rejected `23514`; cross-user `0` rows | Verified `42501`, `23514` (`name`, `phone`, `http/js/data/localhost` URLs), `0` cross-user rows | Supabase client tests | **PASS** |
| DBSEC-04 | DB Security | Integrity summary RPC authorization | Platform Admin `200`, authenticated Manager `403`, Anon `401` | Exact `200` / `403` / `401` responses verified live | REST RPC test | **PASS** |
| DBSEC-05 | DB Security | Clinic/Settings mutation lock & `token_hash` protection | `clinics`/`clinic_settings` PATCH & `token_hash` SELECT rejected | HTTP `403` (`42501`) on clinic/settings PATCH and `token_hash` SELECT | REST test | **PASS** |
| DBSEC-06 | DB Security | `private` schema & internal function privilege lockdown | `Accept-Profile: private` blocked; internal triggers/rate-limit deny `authenticated`/`anon` | HTTP `406` `PGRST106`; `consume_rate_limit` / `guard_*` `auth_exec: false` | REST & `pg_proc` | **PASS** |
| DBSEC-07 | DB Security | Rate-limit counter persistence + HTTP `429` + `Retry-After` | 30 failed attempts persist counters; #31 returns HTTP `429` with `Retry-After` | 30 failed `accept_clinic_invitation` attempts persisted; #31 -> HTTP `429`, `Retry-After: 383`, `RATE_LIMITED` | REST loop check | **PASS** |
| DBSEC-08 | DB Security | Public/read route & edge query token protections | Read endpoints & initial `?token=` URLs protected at ingress | PostgreSQL throttles mutations only; CDN/WAF ingress rules pending deployment | Architecture review | **LIMITED** |
| DASH-01 | Dashboard | All 4 routes (`/dashboard`, `/staff`, `/clinic`, `/profile`) + profile persistence | Real DB summaries, read-only clinic view, persisted profile edits, future modules disabled | Verified all 4 routes, reload/sign-out persistence, disabled `Coming Soon` modules | Chrome E2E test | **PASS** |
| DASH-02 | Dashboard | Responsive viewports (`375x812`, `768x1024`, `1440x900`) | Zero horizontal overflow, mobile drawer navigation cleanly formatted | Verified visually & via CSS box widths (`evaluate_script` blocked by MCP permission) | Chrome & screenshots | **LIMITED** |
| DASH-03 | Dashboard | Accessibility & clean header telemetry (post-fix verification) | `Permissions-Policy` clean (`camera=(), microphone=(), geolocation=()`), 0 modal/form issues, Lighthouse A11y 100 | Lighthouse `100/100/100/100` on `/dashboard` & `/dashboard/staff`, `0` console warnings/errors across 125 requests | Chrome Lighthouse & DevTools | **PASS** |
| DASH-04 | Dashboard | Production performance trace & bundle inspection | Clean SSR timings, zero duplicate client fetches, reasonable chunk sizes | Reload: `31` requests, LCP `1268ms`, TTFB `36ms`, CLS `0.00`, `40` chunks `1986.7 KB` (`203.3 KB` max) | Chrome Perf Trace & FS | **PASS** |
| DASH-05 | Dashboard | Content Security Policy telemetry | Zero CSP violations on compiled Next.js + AntD 6 | `0` `securitypolicyviolation` events across sessions (`Content-Security-Policy-Report-Only`) | Chrome CSP listener | **LIMITED** |
| DASH-06 | Operations | Isolated encrypted backup & restore drill | Daily dump/PITR restored into isolated instance and integrity verified | Supabase Free tier (`tier_free`) lacks automated PITR; manual encrypted backup & restore test pending (can be evaluated independently of paid Pro upgrade) | Plan & doc review | **NOT TESTED** |
| DASH-07 | Production | Leaked-password protection (`HIBP`) & HTTPS custom domain | Auth rejects breached passwords; production HTTPS host configured without localhost override | Disabled in Supabase Advisor; custom domain pending deployment | Security Advisor | **BLOCKED** |

---

## 3. Architecture Review

- **Independent `DashboardShell` Mounting:** Mounted directly by each dynamic server page (`/dashboard`, `/dashboard/staff`, `/dashboard/clinic`, `/dashboard/profile`) instead of `dashboard/layout.tsx` because Next.js layouts do not receive `searchParams` (`?clinic=<uuid>`). Every navigation validates session status, active membership, and tenant access server-side (`force-dynamic` + `Cache-Control: no-store`), ensuring immediate permission revocation while trading cross-route client sidebar collapse persistence (`collapsed` resets to expanded on route switches).
- **HTTP 200 Access-Denied UI vs. HTTP 403 API Boundary:** Next.js App Router unauthorized route views (`/dashboard/staff` as Doctor/Receptionist) return **HTTP 200 OK** SSR documents rendering `<AccessDeniedState embedded />` without sensitive data, while Supabase REST/RPC boundaries enforce actual **HTTP 403** (`42501` / `FORBIDDEN`).
- **Platform Admin Separation:** `platform_admins` holds read-only platform oversight `SELECT` access on `clinics`, `clinic_members`, `clinic_settings`, `audit_logs`, and `profiles` plus aggregate `get_user_profile_integrity_summary()`, while remaining excluded from `clinic_invitations` (`SELECT` denied), clinical staff RPCs (`403`), clinic mutations (`403`), and ordinary clinic workspace membership.
- **Test Harness Runtime Requirement (`apps/web/tests/`):** Root `package.json` specifies `"engines": { "node": ">=20.9.0" }` for the Next.js 16 application runtime and build pipeline (`lint`, `check-types`, `build`, `start`). However, the zero-dependency offline regression suite (`npm run test`, using `node:module` `registerHooks()` and unflagged native `.mts`/`.ts` type-stripping) requires **Node.js `>= 22.18.0`** (or `>= 23.6.0`; verified locally on **Node.js `v24.21.0`**). CI runners executing `npm run test` should pin Node 22.18+ or Node 24 LTS cleanly.
- **No Unnecessary Architectural Rewrites:** Core Phase 2.1–2.6 contracts remain stable; Phase 2.7 only added offline unit tests (`apps/web/tests/`), removed the deprecated `browsing-topics=()` token from `Permissions-Policy`, added DOM `id`/`name`/`autoComplete` attributes in Staff Management, and addressed semantic heading order, progressbar `aria-label`, and accessible button naming in the Dashboard Shell/Overview.

---

## 4. Performance & Bundle Observations (Production Build)

- **JS Bundle Inventory (`apps/web/.next/static/chunks`):** `40` client chunks totaling `1986.7 KB` across all routes combined; largest single chunk is `203.3 KB` (shared React/Next/AntD runtime).
- **Chrome DevTools Trace (`/dashboard`, `1440x900` cold reload):**
  - **Requests:** `31` total HTTP `200` requests (`1` SSR HTML doc, `2` font files, `1` CSS chunk at `0.1 ms` blocking overhead, `17` JS chunks, `1` favicon, `9` Next `<Link>` RSC prefetches).
  - **Web Vitals:** **LCP `1268 ms`** (`TTFB: 36 ms`, `Render delay: 1232 ms`), **CLS `0.00`**.
  - **Data Fetching:** Zero client-side Supabase REST calls or duplicate profile queries on page load; overview counts run server-side in parallel via `Promise.all` (`head: true`) strictly when role permissions permit.

---

## 5. Database Integrity & QA Cleanup

Baseline snapshot before testing (`2026-12-23T09:50:25Z`) and final verification after QA cleanup (`2026-12-23T10:18:43Z`) matched cleanly:
- **Removed Synthetic QA Records Only:** Deleted `14` QA audit logs, `19` QA rate-limit buckets, `3` synthetic QA clinics (`QA P27 Alpha Clinic`, `QA P27 Beta Clinic`, `QA P27 Suspended Clinic`), `1` synthetic `platform_admins` row, and `8` `@doctorcrm.invalid` accounts (`a0000027-0001-4000-8000-000000000001`–`008`).
- **Preserved Non-QA Records Intact (Historical Phase 2.7 Snapshot — December 23, 2026):** `auth_users: 2`, `profiles: 2` (`missing_profiles_count: 0`, `orphan_profiles_count: 0`), `clinics: 1` (`Tiwari Health Care`, active), `clinic_members: 1`, `clinic_settings: 1`, `platform_admins: 0`, `rate_limits: 0`, `clinic_invitations: 2` (`af8ca7de-...` revoked, `d83af315-...` pending receptionist), `audit_logs: 3`. *(Note: Later owner invitation regeneration during Phase 2.7/3.1 increased the subsequent baseline to `clinic_invitations: 3` and `audit_logs: 4`; see [`docs/DOCTORS.md`](./DOCTORS.md) and [`docs/PATIENTS.md`](./PATIENTS.md).)*
- **Remaining Synthetic QA Users / Clinics:** `0`.

---

## 6. Unresolved Production Launch Blockers (Section 12 Risk Register)

| # | Blocker | Current Status | Risk | Required Remediation | Dependency | Blocks Launch? |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | Custom SMTP Configuration | Resend API key configured out-of-band; needs verified sender domain | **High** — Built-in SMTP blocks real end-user onboarding/recovery | Verify domain DNS (DKIM/SPF) & active custom SMTP in Supabase Auth | Domain DNS & Resend account | **YES** |
| 2 | Real Inbox Signup & Reset E2E | Marked `BLOCKED` | **High** — Live email templates & confirm/reset redirects untested end-to-end | Execute signup verification, resend, and recovery flows against a real inbox | Blocker #1 | **YES** |
| 3 | Leaked-Password Protection | Disabled (`WARN` in Security Advisor) | **Medium** — Users could choose HIBP-compromised passwords | Enable Supabase HIBP password protection | Paid Supabase Auth plan | **YES** |
| 4 | CSP Enforcement | Running in `Report-Only` mode (`0` local violations) | **Medium** — Report-Only logs violations without blocking script injection | Run HTTPS staging soak + switch header in `proxy.ts` to `Content-Security-Policy` | Blocker #9 | **YES** |
| 5 | Encrypted Backup & Restore Test | Free tier lacks automated backups/PITR (`NOT TESTED`) | **Critical** — No point-in-time recovery before storing clinical/patient data | Evaluate manual encrypted backup & restore drill (independent of paid subscription) and upgrade to Supabase Pro + PITR for automated daily backups | Paid Pro plan required for PITR only (manual test is independent) | **YES** |
| 6 | Privileged Multi-Session Concurrency | `NOT TESTED` for simultaneous `service_role` races | **Low/Medium** — Edge race behavior across clinic/inviter locks untested with live concurrency | Run multi-session race harness in authorized staging environment | Dedicated staging env | **YES (recommended pre-GA)** |
| 7 | Edge Token Query Log Redaction | App clears `?token=` cleanly (`dc_pending_invite` + `no-referrer`) | **Medium** — Initial CDN/ingress access logs may record `?token=` query strings | Configure ingress/proxy query redaction for `/invite/accept` | Production hosting/CDN | **YES** |
| 8 | Public/Read Endpoint Abuse Limits | PostgreSQL throttles mutating RPCs (`429`), not SSR GETs/auth reads | **Medium** — Unthrottled SSR reads or brute-force read requests | Configure Edge/WAF IP & burst throttling on auth/invite/dashboard routes | Production WAF / CDN | **YES** |
| 9 | Production HTTPS & Domain Config | Verified on localhost (`ALLOW_LOCALHOST_ORIGIN=true`) | **Critical** — Fail-closed origin guard requires real HTTPS `SITE_URL` & cookies | Deploy HTTPS custom domain, set `SITE_URL`/`NEXT_PUBLIC_SITE_URL`, remove localhost flag | Production hosting & DNS | **YES** |

---

## 7. Sign-Off Assessment

- **Phase 2 Development Readiness (`Phase 3` Prerequisite): APPROVED.** Authentication isolation, multi-tenant schema/RLS, onboarding quotas, RBAC permission boundaries, rate-limited mutating RPCs, clean Dashboard Shell/Design System, offline regression test coverage (`15/15`), clean database baseline, and `100` Lighthouse Accessibility across core routes provide a solid architectural foundation for **Phase 3 — Core Clinic CRM** (Doctor profiles, Patient registry, Appointments, Schedules, Live Queue) in isolated development/staging.
- **Production Launch Readiness: BLOCKED** until every item in Section 6 (Custom SMTP inbox E2E, Leaked-Password Protection, Pro PITR backups + restore drill, Enforced CSP, Edge WAF/token log redaction, and HTTPS domain deployment) is completed.
