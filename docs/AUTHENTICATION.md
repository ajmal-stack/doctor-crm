# Doctor CRM Authentication Architecture (Phase 2.2)

## Overview

Doctor CRM uses **Supabase Auth** with **`@supabase/ssr`** (cookie-based PKCE flow) in Next.js 16 App Router. Authentication identity lives in `auth.users`, non-credential user profile metadata is synced automatically to `public.profiles` via `private.handle_new_user()`, and tenant access is strictly governed by `public.clinic_members` and PostgreSQL Row Level Security (RLS).

---

## Authentication Routes

| Route | Type | Access | Purpose |
| :--- | :--- | :--- | :--- |
| `/login` | Page (`(auth)`) | Guest (redirects if signed in) | Email/password login form with show/hide toggle and safe `next` support |
| `/register` | Page (`(auth)`) | Guest (redirects if signed in) | Registration form (full name, email, password, confirm password, terms) |
| `/forgot-password` | Page (`(auth)`) | Guest (redirects if signed in) | Password recovery request form |
| `/reset-password` | Page (`(auth)`) | Recovery / Authenticated session | Password update form; renders expired/invalid state if no session exists |
| `/verify-email` | Page (`(auth)`) | Guest / Unverified | Verification prompt and rate-limited confirmation resend form |
| `/auth/callback` | Route Handler | Public callback | Exchanges PKCE `code` via `exchangeCodeForSession` and routes securely |
| `/auth/confirm` | Route Handler | Public callback | Verifies email OTP `token_hash` + `type` (`signup`, `email`, `recovery`, `email_change`) |
| `/invite/accept` | Page / Proxy Exchange | Token Link / Authenticated | Exchanges initial `?token=` for `HttpOnly` SHA-256 cookie context, strips URL token, and renders explicit invitation acceptance |
| `/post-auth` | Protected Page | Authenticated | Server resolver routing to `/invite/accept`, `/dashboard`, or `/onboarding` |
| `/onboarding` | Protected Page | Authenticated, 0 active clinics | Four-step clinic onboarding wizard (or restricted state for suspended/inactive memberships or suspended clinics) |
| `/dashboard` | Protected Page | Authenticated, ≥1 active clinic | Minimal clinic workspace entry with role badge and authorized navigation |
| `/dashboard/staff` | Protected Page | Authenticated, `staff.view` | Clinic Staff Directory (Owner/Manager) and owner-only Invitation & Membership administration (`403` otherwise) |

---

## Workflows

### 1. Registration & Automatic Profile Provisioning
1. Client-side Ant Design form validation and server-side validation in `apps/web/lib/auth/validation.ts` enforce:
   - Full name (`2–100` trimmed chars)
   - Valid email address (`<= 254` chars, lowercased)
   - Password (`>= 8` chars, uppercase, lowercase, and digit) and matching confirmation
   - Explicit Terms & Privacy Policy acceptance
2. `registerAction` (`apps/web/lib/auth/actions.ts`) calls `supabase.auth.signUp({ email, password, options: { data: { full_name }, emailRedirectTo } })`.
3. `auth.users` insert triggers `on_auth_user_created` → `private.handle_new_user()`, which inserts `(id, full_name, phone, avatar_url)` into `public.profiles`. Application code **never** inserts duplicate `profiles` rows or passes role attributes during registration.
4. Because email confirmation is enabled (`mailer_autoconfirm: false`), Supabase does not issue a login session until the email is verified. Duplicate email signups redirect to `/verify-email` with the same non-enumerating guidance as new signups.

### 2. Email Verification
- **PKCE Link (`/auth/callback`):** Default Supabase confirmation links redirect with `?code=...`. The Route Handler calls `supabase.auth.exchangeCodeForSession(code)` and routes to `/onboarding` or `/dashboard` via `resolvePostAuthPath`.
- **Token-Hash Template (`/auth/confirm`):** Custom SSR templates linking to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` are verified server-side via `supabase.auth.verifyOtp({ type, token_hash })`.
- **Resend Flow (`/verify-email`):** Calls `supabase.auth.resend({ type: 'signup', email, options: { emailRedirectTo } })` and returns a non-enumerating confirmation notice.

### 3. Login & Session Establishment
1. `loginAction` validates credentials server-side and invokes `supabase.auth.signInWithPassword({ email, password })`.
2. Invalid credentials return a generic `"Invalid email or password."` error without disclosing whether the email exists.
3. Unverified accounts (`email_not_confirmed`) are blocked from entering protected pages and offered a link to `/verify-email`.
4. Confirmed users are redirected via `resolvePostAuthPath` (honoring sanitized relative `next` targets).

### 4. Password Recovery & Reset
1. `/forgot-password` invokes `forgotPasswordAction` → `supabase.auth.resetPasswordForEmail(email, { redirectTo: '<origin>/auth/callback?next=/reset-password' })` and always displays a non-enumerating confirmation banner (unless rate-limited or restricted by built-in SMTP).
2. Clicking the recovery email link routes through `/auth/callback` (verifying PKCE `redirectType === 'recovery'`) or `/auth/confirm` (`type=recovery` + `token_hash`) to establish a session in HTTP cookies, bind a short-lived `HttpOnly` `dc_recovery_flow` marker (`<user_id>:<session_id>`), and redirect to `/reset-password`.
3. Invalid, expired, or non-recovery requests redirect safely without setting `dc_recovery_flow`. On `/reset-password`, `getRecoverySessionState()` checks both the `dc_recovery_flow` marker and the JWT `amr` claims (explicitly rejecting ordinary password-login sessions and unauthenticated visits) before rendering the form.
4. `resetPasswordAction` re-validates `getRecoverySessionState()` on the server, validates password complexity, calls `supabase.auth.updateUser({ password })`, clears `dc_recovery_flow`, revokes other active sessions (`signOut({ scope: 'others' })`), and redirects to `/dashboard` or `/onboarding`.

### 5. Session Management & Logout
- `apps/web/proxy.ts` delegates every matching request to `updateSession` in `apps/web/lib/supabase/proxy.ts`.
- `updateSession` instantiates a request-scoped `@supabase/ssr` client, calls `supabase.auth.getClaims()` to validate the JWT signature and refresh expiring tokens, and propagates `Set-Cookie` and `Cache-Control` headers.
- When `GET /invite/accept?token=...` is visited, `updateSession` hashes the token with SHA-256, sets the short-lived `HttpOnly` `dc_pending_invite` cookie, strips `?token=` via a clean redirect (`Referrer-Policy: no-referrer`, `Cache-Control: private, no-store`), and keeps `resolvePostAuthPath()` routing invited users back to `/invite/accept` across `/login`, `/register`, and `/verify-email` without routing them into clinic-owner `/onboarding` and without overriding `dc_recovery_flow`.
- `logoutAction` clears `dc_recovery_flow` and `dc_pending_invite`, calls `supabase.auth.signOut()`, revalidates the root layout cache, and redirects to `/login?logged_out=1`.

---

## Protected Route Strategy

Defense-in-depth combines edge/proxy enforcement with authoritative server checks:
1. **`apps/web/lib/supabase/proxy.ts`:** Unauthenticated requests to `/dashboard`, `/onboarding`, or `/post-auth` (missing verified JWT claims) are immediately redirected to `/login?next=<pathname>`.
2. **Server Component Guards (`apps/web/lib/auth/guards.ts`):**
   - `requireAuthenticatedUser()` calls `supabase.auth.getUser()` (server-verified against Supabase Auth, catching deleted/signed-out accounts) and checks `user.email_confirmed_at`.
   - `getClinicAccessState()` / `requireActiveClinicMembership()` require **both** `membership.status === 'active'` and an active visible parent clinic (`clinics !== null && clinics.status === 'active'`), routing suspended, inactive, and clinic-restricted accounts to `/onboarding` restricted state so clinic restrictions cannot be bypassed.
   - `authorizeClinicPermission()` enforces Phase 2.4's deny-by-default RBAC permission matrix on protected pages (e.g., `/dashboard/staff` returns an explicit `403` state to unauthorized roles such as `doctor` and `receptionist`).
   - `requireNoClinicMembership()` ensures users with active clinic membership are routed to `/dashboard`.
   - `redirectIfAuthenticated()` keeps already signed-in users out of guest auth routes (`/login`, `/register`, `/forgot-password`, `/verify-email`).
3. **Dynamic Rendering:** Protected and auth routes export `dynamic = "force-dynamic"` so Next.js never caches user-specific HTML or session cookies.

---

## Required Manual Supabase Dashboard Configuration

Configure the following in the **Supabase Dashboard** for project `doctor-crm` (`wlnguubhwjovjoolnrig`):

1. **URL Configuration (`Authentication > URL Configuration`)**
   - **Site URL:** `http://localhost:3000` (development) / `https://<your-production-domain>` (production)
   - **Additional Redirect URLs:**
     - `http://localhost:3000/auth/callback`
     - `http://localhost:3000/auth/confirm`
     - `http://localhost:3000/reset-password`
     - `https://<your-production-domain>/auth/callback`
     - `https://<your-production-domain>/auth/confirm`
     - `https://<your-production-domain>/reset-password`

2. **Email Templates (`Authentication > Emails`)**
   - **Default PKCE links (`{{ .ConfirmationURL }}`)** work out of the box with `/auth/callback` once the Redirect URLs above are allowlisted.
   - **Optional Server Token-Hash Templates** (recommended for cross-device / prefetch-safe SSR verification):
     - **Confirm signup:**
       `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&next=/onboarding`
     - **Reset password:**
       `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password`

3. **Custom SMTP & Rate Limits (`Authentication > SMTP Settings` & `Rate Limits`)**
   - **Built-in SMTP Limitation:** Supabase's default built-in SMTP only sends emails to organization team members (`email_address_not_authorized` for external addresses) and is capped at a low hourly email quota (`over_email_send_rate_limit` / HTTP `429`).
   - **Production Requirement:** Configure a verified **Custom SMTP provider** (e.g., Resend, Postmark, SES) before testing external signups or launching to doctors/patients, and review rate limits (`sign_in_sign_ups`, `token_verifications`, `email_sent`).

4. **Auth Providers (`Authentication > Sign In / Providers`)**
   - Keep **Email** provider enabled and **Confirm email** enabled (`mailer_autoconfirm: false`).

---

## Environment Variables

Defined in `apps/web/.env.local` (never committed; see `apps/web/.env.example`):

- `NEXT_PUBLIC_SUPABASE_URL` — Project API URL (`https://wlnguubhwjovjoolnrig.supabase.co`)
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — Project publishable key (`sb_publishable_...`)
- `NEXT_PUBLIC_SITE_URL` *(required in production, `https://...`)* — Explicit canonical origin for auth email redirects and invitation URLs (`origin.ts` fails closed in production if missing or invalid and ignores untrusted `Host` / `X-Forwarded-Host` headers unless listed in `ALLOWED_APP_HOSTS`; local HTTP fallback applies only in development).

Never place `SUPABASE_SERVICE_ROLE_KEY` or `sb_secret_...` in `NEXT_PUBLIC_*` variables or browser code. See [`docs/SECURITY.md`](./SECURITY.md) for full HTTP security headers, `Content-Security-Policy-Report-Only`, and origin hardening details.

---

## Security Considerations

- **Open Redirect Prevention:** `sanitizeRedirectPath()` rejects protocol-relative paths (`//`), backslashes (`/\`), control characters, and external URLs. Route handlers also validate forwarded hosts.
- **Anti-Enumeration:** Registration and forgot-password flows return consistent generic responses when email confirmation is enabled.
- **No Credential Storage or Logging:** Passwords, OTP hashes, and tokens are never stored in `public.*` tables or logged by Server Actions.
- **Strict RLS Preservation:** All database queries in guards and onboarding/dashboard placeholders rely on the authenticated user's session and existing Phase 2.1 RLS policies.
- **Passwordless Patient OTP & Onboarding Isolation (`Phase 3.5`):** Public `/book/[clinicSlug]` uses Supabase Auth email OTP (`signInWithOtp` / `verifyOtp({ type: 'email' })`) + `enroll_patient_portal_account()` (`private.patient_only_accounts`). Patient-only OTP sessions are blocked at `/post-auth` and `/onboarding` (`PatientPortalIsolationNotice`), denied clinic/doctor profile creation (`403`), and gated by a 30-minute recent authentication check (`private.assert_recent_online_auth`) when reading linked patients, viewing online confirmations, or booking online. Password-based clinic self-registration via `/register` remains supported by the current architecture; restricting clinic registration to approved invitations would require a separate business decision. See [`docs/ONLINE-BOOKING.md`](./ONLINE-BOOKING.md).

---

## Testing Instructions

1. **Automated Build & Type Checks:**
   ```bash
   npx turbo run lint check-types build --force
   ```
2. **Start Local Server:**
   ```bash
   npm run dev --workspace=apps/web
   ```
3. **Manual / End-to-End Flow Verification:**
   - Visit `/dashboard` and `/onboarding` while logged out → confirm redirect to `/login?next=...`.
   - Submit `/register` with invalid inputs (short password, mismatched confirm, unchecked terms) → confirm inline errors; submit valid details with an authorized SMTP email → confirm redirect to `/verify-email` and `public.profiles` row creation.
   - Verify email via `/auth/confirm` or `/auth/callback` → confirm redirect to `/onboarding`.
   - Visit `/login` while signed in → confirm redirect to `/onboarding` (or `/dashboard` when `clinic_members` has an active row).
   - Trigger `/forgot-password` → verify recovery link establishes session on `/reset-password`, update password, confirm redirect and sign-in with new password, and confirm direct unauthenticated visits to `/reset-password` deny password updates.
   - Click **Sign out** → confirm redirect to `/login?logged_out=1` and protected routes require login again.
