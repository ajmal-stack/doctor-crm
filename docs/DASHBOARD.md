# Dashboard Foundation and Design System

Phase 2.6 establishes a unified healthcare SaaS design system, a shared responsive `DashboardShell`, centralized role-aware navigation, an authorization-scoped Overview page, read-only Clinic Details, constrained personal profile editing, and full integration of Staff Management inside the dashboard workspace.

---

## 1. Architecture Overview

Authenticated clinic workspace routes live under `apps/web/app/(protected)/dashboard/`:

| Route | View Component | Required Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `/dashboard` | `OverviewView` | Active clinic membership (`clinic.view`) | Role-aware clinic status summary, authorized counts, setup readiness, quick actions, and roadmap preview. |
| `/dashboard/doctors` | `DoctorsDirectoryView` + detail/new/edit views | `doctors.view` *(sub-routes role-gated)* | Clinic practitioner directory, self-service profile creation, owner clinic-fee configuration, and practitioner lifecycle (`Phase 3.1`). |
| `/dashboard/patients` | `PatientsDirectoryView` + detail/new/edit views | `patients.view` *(practitioner assoc. req. for doctors)* | Keyset-paginated patient directory, walk-in registration with duplicate detection, PII-masked doctor view, and archive/restore lifecycle (`Phase 3.2`, [`docs/PATIENTS.md`](./PATIENTS.md)). |
| `/dashboard/schedules` | `SchedulesDirectoryAndWorkspace` + `DoctorScheduleWorkspace` (`/schedules/[doctorId]`) | `schedules.view` *(edits gated by `schedules.manage` + `schedules.exceptions.manage`)* | Doctor availability hub, recurring multi-shift weekly editor (`24:00` end-of-day, copy weekdays), whole-date exception & partial-leave converter, and dynamic slot preview (`Phase 3.3`, [`docs/SCHEDULES.md`](./docs/SCHEDULES.md)). |
| `/dashboard/appointments` | `AppointmentsDirectoryView` + `AppointmentBookingView` (`/new`) + `AppointmentDetailView` (`/[appointmentId]`) | `appointments.view` or `appointments.view_own` *(booking requires `appointments.create`)* | Staff & Walk-In appointment booking (including inline 2-step quick patient registration & Next Open Slot), bounded 31-day directory with booking source filters (`staff`, `walk_in`, `online`), doctor masking, launch-gated consultation stubs (hiding `Start Consultation` & consultation notices when clinical launch is disabled), and snapshot detail views (`Phase 3.4`–`Phase 3.7`, [`docs/APPOINTMENTS.md`](./APPOINTMENTS.md), [`docs/ONLINE-BOOKING.md`](./ONLINE-BOOKING.md)). |
| `/dashboard/visits/[visitId]` | `ConsultationWorkspaceView` + `VisitVitalsPanel` + `VisitAmendmentModal` + `PatientClinicalHistoryPanel` + `ClinicalUnavailableState` | Active practitioner (`visits.start`, `visits.view_care_history`, etc.) + enabled clinic launch gate | Consultation start/resume workspace, vitals with live BMI & non-destructive voiding, diagnoses, draft medications & investigations, `complete & finalize`, post-finalization amendments, and reactive chronological patient visit history; blocked with `<ClinicalUnavailableState />` (`"Clinical consultation features are not currently enabled for this clinic."`) before clinical fetches when disabled (`Phase 3.7`, [`docs/CONSULTATIONS.md`](./CONSULTATIONS.md)). |
| `/dashboard/visits/[visitId]/prescription` | `PrintablePrescriptionView` + `ClinicalUnavailableState` | Active practitioner with care relationship (`visits.prescription.view`) + enabled clinic launch gate | Dedicated `@media print` prescription view with self-reported registration disclosure, non-signature notice, allergy banner, and superseded prescription tracking; blocked with `<ClinicalUnavailableState />` when clinical consultations are disabled (`Phase 3.7`). |
| `/dashboard/staff` | `StaffManagementView` / `AccessDeniedState` | `staff.view` | Staff directory (Owner + Manager) and invite/role/status administration (Owner only), embedded cleanly inside `DashboardShell`. |
| `/dashboard/clinic` | `ClinicDetailsView` + `ClinicOnlineBookingSettingsCard` | `clinic.view` *(online settings writes require `clinic.settings.update`)* | Read-only workspace identity/operational baseline plus owner-only clinic online booking rules (`lead time`, `max days`, `max active per user`, public contact/address) alongside the global launch status disclosure (`Phase 3.5`). |
| `/dashboard/profile` | `MyProfileView` | `staff.self.view` | Verified account email summary, active clinic memberships list, and constrained profile editor (`full_name`, `phone`, `avatar_url`). |

Each page runs as a server-rendered dynamic route (`export const dynamic = "force-dynamic"`), validates the session and selected `?clinic=<uuid>` context via `requireActiveClinicMembership()` or `authorizeClinicPermission()`, loads `public.profiles` once via `loadUserProfileRecord()`, and renders its content inside `<DashboardShell>`.

Route-level loading and recovery boundaries live alongside the routes in:
- `apps/web/app/(protected)/dashboard/loading.tsx` (`LoadingSkeleton`)
- `apps/web/app/(protected)/dashboard/error.tsx` (`ErrorState` — never exposes raw error stack traces or PostgreSQL diagnostics)

---

## 2. Design System & Theme Configuration

The global design system extends Ant Design 6 and Tailwind CSS v4 without adding third-party UI libraries or breaking Ant Design SSR/CSP compatibility.

### Key Tokens (`apps/web/components/providers/antd-provider.tsx`)

| Token | Value | Usage |
| :--- | :--- | :--- |
| `colorPrimary` | `#0F766E` | Healthcare teal primary buttons, active nav pill, focus rings, progress bars, links |
| `Layout.siderBg` | `#102B3C` | Deep navy workspace sidebar surface |
| `Layout.bodyBg` | `#F5F7FA` | Light neutral dashboard workspace canvas |
| `colorBgContainer` | `#FFFFFF` | Content cards, tables, modals, sticky header |
| `colorText` | `#0F172A` | Primary headings and body copy |
| `colorTextSecondary` | `#475569` | Secondary labels and descriptions |
| `colorBorder` / `colorBorderSecondary` | `#E2E8F0` | Card borders, subtle table splits, dividers |
| `borderRadius` / `borderRadiusLG` | `8px` / `12px` | Controls and card containers |

Ant Design `ConfigProvider` preserves `hashed: false` alongside `@ant-design/nextjs-registry`'s `<AntdRegistry layer>` and CSS layer declaration `@layer theme, base, antd, components, utilities;` in `apps/web/app/globals.css`.

`apps/web/app/globals.css` adds CSS custom properties (`--dc-*`), accessible keyboard `:focus-visible` outlines (`2px solid #0f766e`), a skip-to-content `.dc-skip-link` control, and `@media (prefers-reduced-motion: reduce)` handling.

### Component Styling & Shared UI Primitives

Component defaults are configured globally in `antd-provider.tsx` for `Layout`, `Menu`, `Button`, `Input`, `Select`, `Form`, `Table`, `Card`, `Modal`, `Drawer`, `Dropdown`, `Tag`, `Badge`, `Alert`, `Skeleton`, `Tooltip`, `Avatar`, `Pagination`, and `Empty`.

Reusable layout primitives in `apps/web/components/dashboard/ui-primitives.tsx`:
- `PageHeader` — title, subtitle, semantic role/status badge, action slot
- `SectionCard` — consistent white card container with optional header metadata
- `StatCard` — metric summary tile with optional navigation link
- `StatusBadge` — accessible WCAG AA semantic status pill (`success`, `warning`, `error`, `info`, `neutral`)
- `QuickActionCard` — directional card link to authorized modules
- `ComingSoonCard` — disabled non-interactive roadmap card for planned clinical modules
- `EmptyState`, `ErrorState`, `LoadingSkeleton`, `SecurityNoticeBanner`

---

## 3. Shared Dashboard Shell (`DashboardShell`)

Implemented in `apps/web/components/dashboard/dashboard-shell.tsx`, composed with `ClinicSwitcher` (`clinic-switcher.tsx`) and `UserMenu` (`user-menu.tsx`):

- **Desktop Sidebar (`lg` and above, `>= 1024px`):** Fixed-height sticky deep navy (`#102B3C`) sidebar, `252px` expanded and `76px` collapsed, with collapsed tooltips and active clinic footer context.
- **Mobile & Tablet Navigation (`< 1024px`):** Slide-out navigation `Drawer` triggered from the sticky header button; closes automatically after navigation.
- **Sticky Global Header (`64px`):** Sidebar collapse/drawer trigger, interactive breadcrumbs (`getDashboardBreadcrumbs`), `ClinicSwitcher`, and `UserMenu`.
- **Intentional Minimalism:** Nonfunctional notification bells, fake global search boxes, and placeholder settings gear buttons are excluded.
- **Nested Layout Elimination:** Standalone outer `<main>` headers, duplicate clinic-switcher tag strips, and extra logout buttons were removed from `StaffManagementView` (`components/rbac/staff-management-view.tsx`) and `AccessDeniedState` (`components/rbac/access-denied-state.tsx` supports `embedded`).

---

## 4. Navigation Model & Role-Based Presentation

Centralized navigation helpers reside in `apps/web/lib/dashboard/navigation.ts` and reuse `hasClinicPermission(role, permission)` from `apps/web/lib/rbac/permissions.ts`:

### Navigation Groups

1. **Workspace**
   - `Overview` (`/dashboard`, requires `clinic.view`) — all active clinic roles
   - `Doctors` (`/dashboard/doctors`, requires `doctors.view`) — active clinic roles *(Phase 3.1; `/new`, `/[doctorId]`, `/[doctorId]/edit`)*
   - `Patients` (`/dashboard/patients`, requires `patients.view`) — active `owner`, `manager`, `receptionist`, and active practitioner `doctor` members *(Phase 3.2; `/new`, `/[patientId]`, `/[patientId]/edit`)*
   - `Schedules` (`/dashboard/schedules`, requires `schedules.view`) — `owner` & `manager` (full schedule & exception management), `doctor` (read-only own active schedule + slots), `receptionist` (read-only active doctors' schedules + slots) *(Phase 3.3; `/dashboard/schedules/[doctorId]`)*
   - `Staff Management` (`/dashboard/staff`, requires `staff.view`) — `owner`, `manager` only
   - `Appointments` (`/dashboard/appointments`, requires `appointments.view` or `appointments.view_own`) — `owner`, `manager`, and `receptionist` (clinic directory, `'cancelled'` filtering, `Cancelled Today` KPI card, staff/walk-in booking, cancel & reschedule modals, and lifecycle timelines), `doctor` (read-only own active appointments & timelines with masked contact info) *(Phases 3.4–3.6; `/new`, `/[appointmentId]`)*
2. **Clinical Modules — Future** *(non-interactive `Coming Soon` items with `aria-disabled="true"`)*
   - `Live Queue` (`queues.view` or `queues.view_own` via `/dashboard/queue` & `/dashboard/queue/tokens/[tokenId]/slip`; fail-closed `FEATURE_DISABLED` empty state unless clinic is QA-allowlisted or globally enabled)
3. **Management — Future** *(non-interactive `Coming Soon` items filtered by role)*
   - `Display Devices` (`staff.view`) — `owner`, `manager`
   - `Reports` (`staff.view`) — `owner`, `manager`
   - `Billing and Subscription` (`subscription.manage`) — `owner` only
4. **Preferences**
   - `Clinic Details` (`/dashboard/clinic`, requires `clinic.view`) — all active clinic roles
   - `My Profile` (`/dashboard/profile`, requires `staff.self.view`) — all active clinic roles

### Multi-Clinic Query Continuity

All navigation links and breadcrumb parents preserve the active clinic selection via `buildDashboardHref(path, clinicId)`, which uses `URLSearchParams` to append or update `clinic=<uuid>` safely while preserving existing query parameters (`?prescriptionId=...&clinic=<uuid>`) and URL fragments without duplicate `?` separators. When a multi-clinic user uses `ClinicSwitcher` from `/dashboard/staff` to switch into another clinic where their role lacks `staff.view`, the switcher routes safely to `/dashboard?clinic=<targetClinicId>`. Manual navigation to `/dashboard/staff` without `staff.view` hits the server guard `authorizeClinicPermission("staff.view", ...)` and renders the 403 `AccessDeniedState` inside `DashboardShell`.

### Reusable Unsaved-Navigation Guard
`DashboardShell` wraps workspace routes in `UnsavedNavigationProvider` ([`unsaved-navigation-guard.tsx`](../apps/web/components/navigation/unsaved-navigation-guard.tsx)), protecting dirty forms (such as Phase 3.3 weekly and date-override schedule editors) across desktop and mobile sidebar `<GuardedLink>` items, header breadcrumbs, `ClinicSwitcher`, and `UserMenu` profile/clinic links alongside a single `beforeunload` reload/close listener while leaving `Sign Out` and auth redirects unblocked. Browser Back/Forward `popstate` soft transitions without document reload are not intercepted by design in App Router.

---

## 5. Authorization, Data Isolation & Security Boundaries

Navigation visibility is strictly a UI presentation layer; enforcement remains server-side and database-enforced:

- **Overview Metrics (`apps/web/lib/dashboard/data.ts`):**
  - `activeStaffCount` is queried (`head: true`) only when `hasClinicPermission(role, "staff.view")` is true (`owner`, `manager`).
  - `pendingInvitationsCount` is queried (`head: true`, `status = 'pending'` and `expires_at > now()`) only when `hasClinicPermission(role, "staff.invitation.view")` is true (`owner` only).
  - `appointmentsTodayCount` and `appointmentsUpcoming7DaysCount` are fetched via `get_clinic_appointment_summary` (`appointment_summary_read`, scoped `'clinic'` for `owner`/`manager`/`receptionist` and `'own'` for active `doctor` practitioners).
  - Ordinary `doctor` and `receptionist` sessions never trigger directory or invitation count queries and never receive directory metrics in props.
- **Role-Scoped Overview Summary Reads:** Staff and invitation overview counts use direct RLS-protected `clinic_members` and `clinic_invitations` queries without counter writes, while authorized appointment summary tiles invoke `get_clinic_appointment_operational_summary_v2` (`appointment_summary_read` `120` / `600s` per `clinic:user`) returning strictly operational status breakdowns (`Scheduled`, `Checked In`, `In Progress`, `Completed`, `Cancelled`, `No Show`) without clinical PHI.
- **Clinic Configuration & Policies (`/dashboard/clinic`):** `/dashboard/clinic` renders read-only clinic profile metadata for all active staff plus owner-only `ClinicOnlineBookingSettingsCard` (`update_clinic_online_booking_settings`) and `ClinicAppointmentPoliciesCard` (`update_clinic_appointment_policies`, protected by `useUnsavedChangesGuard` and optimistic `policy_version`). Direct table `INSERT`/`UPDATE`/`DELETE` remain revoked in PostgreSQL.
- **Constrained Profile Updates (`apps/web/lib/profile/validation.ts` & `actions.ts`):**
  - `updateOwnProfileAction` verifies authentication via `getCurrentUser()`, normalizes and validates only `(fullName, phone, avatarUrl)`, and updates `public.profiles` scoped to `.eq("id", user.id)`.
  - Client and server validation mirror PostgreSQL Phase 2.5 `CHECK` constraints (`profiles_full_name_check` 2–100 chars without control chars, `profiles_phone_check` 7–20 phone chars, `profiles_avatar_url_check` strict public `https://` URL without localhost/IPs/userinfo).
  - `sanitizeSafeAvatarUrl()` validates image URLs before passing `src` to `<Avatar>`, falling back cleanly to initials if blank or image load fails.
  - Authentication email changes, role edits, avatar file uploads, and self-service account deletion remain excluded.
- **Clinical Production Launch Gate UI (`Phase 3.7`):** Before querying `loadAppointmentVisitStub`, `loadPatientVisitHistoryPage`, `loadPatientVisitDetails`, or `loadVisitPrescriptionDetails`, protected Server Components and Server Actions (`authorizeClinicalAction`) resolve `loadClinicClinicalConsultationEnabled(supabase, clinic.id)` via `evaluateClinicalFeatureVisibility()`. When a clinic is disabled under `clinical_consultations_launch_enabled = false`, `/dashboard/patients/[patientId]` and `/dashboard/appointments/[appointmentId]` skip clinical queries and render calm availability notices (`<ClinicalUnavailableState embedded />` / Ant Design `Alert`), direct `/dashboard/visits/[visitId]` and `/prescription` requests render `<ClinicalUnavailableState />` without exposing any clinical records or QA allowlist contents, switching from an enabled QA clinic to a disabled clinic via `ClinicSwitcher` clears clinical DOM state immediately, and non-clinical operational workflows (patient directory, doctor management, staff directory, schedules, appointment booking/cancel/reschedule, overview KPIs) remain active.
- **HTTP Headers & CSP Compatibility:** All `/dashboard/*` routes continue inheriting `proxy.ts` session refresh, `Cache-Control: no-store`, nonced `Content-Security-Policy-Report-Only`, `X-Frame-Options: DENY`, and `Referrer-Policy` without inline scripts or unapproved hosts.

---

## 6. Architecture Review: Independent Route Shell Mounting

`DashboardShell` is mounted independently by each dynamic dashboard page route (`/dashboard`, `/dashboard/doctors`, `/dashboard/doctors/new`, `/dashboard/doctors/[doctorId]`, `/dashboard/doctors/[doctorId]/edit`, `/dashboard/patients`, `/dashboard/patients/new`, `/dashboard/patients/[patientId]`, `/dashboard/patients/[patientId]/edit`, `/dashboard/schedules`, `/dashboard/schedules/[doctorId]`, `/dashboard/appointments`, `/dashboard/appointments/new`, `/dashboard/appointments/[appointmentId]`, `/dashboard/visits/[visitId]`, `/dashboard/visits/[visitId]/prescription`, `/dashboard/staff`, `/dashboard/clinic`, and `/dashboard/profile`) rather than via a single shared `apps/web/app/(protected)/dashboard/layout.tsx`.

- **Reason:** In Next.js App Router, layouts do not receive URL `searchParams` (`?clinic=<uuid>`). Because `ClinicSwitcher`, header clinic context, active clinic permissions, and role-filtered sidebar items depend directly on the requested clinic resolved per request by `requireActiveClinicMembership()` or `authorizeClinicPermission()`, rendering `DashboardShell` from each page ensures server-validated multi-clinic state stays synchronized.
- **Impact on Sidebar State:** Local client UI state (`collapsed`) inside `DashboardShell` resets to expanded (`false`) when navigating across distinct route files (`/dashboard` -> `/dashboard/doctors` -> `/dashboard/patients` -> `/dashboard/staff` -> `/dashboard/clinic` -> `/dashboard/profile`). The mobile `Drawer` starts closed on route transitions.
- **Clinic-Switch State Reset & Delayed Search Cancellation:** Directory and intake views under `/dashboard/patients` and `/dashboard/appointments` reset client state on clinic transitions via React `key={clinic.id}` / `key={`${clinicId}:${patient.id}:${patient.version}`}` and discard stale async search/slot responses whose `createScopedAsyncCoordinator` ticket or sequence ref no longer matches, while keeping search terms out of browser URLs and browser storage. `ClinicSwitcher` also routes safely away from `/dashboard/appointments/new` and appointment/patient/doctor/schedule detail URLs when switching clinics or when target permissions shrink.
- **Impact on Clinic Context & Authorization:** Every route transition independently validates session authentication, clinic status, membership status, and `?clinic=<uuid>` selection on the server before rendering the shell, preventing stale tenant context or cached privileged links if a role changes or a membership is suspended.
- **Impact on Navigation Performance:** Each route navigation executes server-side auth/membership/profile checks (`export const dynamic = "force-dynamic"` and `Cache-Control: no-store`), trading cross-route client layout persistence for strict real-time security revocation and tenant consistency. Route-level suspense feedback (`loading.tsx`) renders cleanly during server transitions.

---

## 7. Final Verification Summary

- **Lint, Type-Check & Build:** `npx turbo run lint check-types build --force` passed cleanly (`4/4` tasks, `0` cached). `npm audit` and `npm audit --omit=dev` both reported `0` vulnerabilities.
- **Accessibility Verification (Chrome, `375x812` mobile & `1440x900` desktop):**
  - `/dashboard/profile` `<label htmlFor="profile-full-name">`, `<label htmlFor="profile-phone">`, and `<label htmlFor="profile-avatar-url">` correctly focus their corresponding inputs on click with **0** DevTools form-label issues.
  - Skip-to-content (`Skip to main content`) focuses `main#dashboard-main-content` via `Tab` + `Enter`; keyboard `Tab` progression shows `#0F766E` `:focus-visible` outlines.
  - Desktop sidebar collapse (`Collapse sidebar` / `Expand sidebar`) toggles `252px` <-> `76px` with accessible `aria-expanded` state; mobile `Drawer` opens via `Open navigation menu`, traps/receives focus cleanly, dismisses on `Escape` (returning focus to the trigger), and closes automatically on navigation.
- **Authorization & HTTP Status Distinction:**
  - Unauthenticated `/dashboard`, `/dashboard/clinic`, `/dashboard/profile`, and `/dashboard/staff` requests return actual **HTTP 307** redirects to `/login?next=...` with `Cache-Control: private, no-store, no-cache, max-age=0, must-revalidate`.
  - Authenticated `doctor` and `receptionist` navigations to `/dashboard/staff` return **HTTP 200 OK** SSR documents rendering the `"Access restricted"` 403 UI inside `DashboardShell` (not raw HTTP 403), with zero staff directory or invitation rows exposed in the rendered DOM.
  - Direct Supabase REST/RPC unauthorized calls (`get_clinic_staff_directory` as doctor, `create_clinic_invitation` as manager) return actual **HTTP 403** (`42501` / `FORBIDDEN`).
  - Browser Back after clicking `Sign Out` (`/login?logged_out=1`) triggers fresh dynamic validation (`GET /dashboard/staff?_rsc=...` returning **HTTP 307** to `/login?next=...`), preventing cached workspace exposure.
  - Suspended and inactive memberships redirect out of `/dashboard` and `/dashboard/staff` to `/onboarding` restricted-access notices without exposing clinic data.
- **Staff Management Regression Inside `DashboardShell`:**
  - Verified create invitation, copy link feedback, regenerate link, revoke invitation (plus revoked-link rejection UI), invitation acceptance by a synthetic verified user, update staff role (`doctor` -> `receptionist`), suspend (`active` -> `suspended`), reactivate (`suspended` -> `active`), deactivate (`active` -> `inactive`), safe UI rate-limit feedback (`429` retry guidance on the 21st `invite_write` attempt), empty filter state, and atomic `public.audit_logs` recording across all lifecycle actions.
- **Profile Security Verification:**
  - Confirmed only `(full_name, phone, avatar_url)` are mutable via `updateOwnProfileAction` and `public.profiles` privileges; cross-user profile updates affect `0` rows under `profiles_update_own` RLS; updating `id` or `updated_at` fails (`42501`); invalid names, phones, `http://`, `javascript:`, `data:`, and `https://localhost` avatar URLs are rejected on client and DB (`23514`); valid changes persist across reload and sign-out/sign-in; no server-side fetching occurs for `avatar_url`.
- **Responsive UI, Console & Browser Findings (`375x812`, `768x1024`, `1440x900`):**
  - Clean layout without unintended horizontal overflow; `0` `console.error`, `0` `console.warn`, `0` `pageerror`, `0` `securitypolicyviolation` CSP events, and `0` HTTP `>= 500` responses after Phase 2.7 header (`Permissions-Policy: camera=(), microphone=(), geolocation=()`) and accessibility refinements (`100` Accessibility score on `/dashboard` and `/dashboard/staff`, `0` form-field ID/autocomplete advisories).

---

## 8. Remaining Production Readiness Limitations (Preserved from `docs/SECURITY.md`)

1. **Custom SMTP & Real Inbox Verification:** Resend custom SMTP live inbox delivery verification for signup confirmation, verification resend, and password reset emails remains pending.
2. **Leaked-Password Protection:** `auth_leaked_password_protection` remains disabled in Supabase Auth (requires Supabase plan supporting HIBP integration).
3. **CSP Enforcement:** Promote `Content-Security-Policy-Report-Only` to enforced `Content-Security-Policy` after staging custom-domain HTTPS soak validation.
4. **Backup & Restore Testing:** Automated daily backups/PITR require upgrading off Supabase Free (`tier_free`), whereas manual encrypted backup and restore verification testing can be evaluated independently of purchasing a paid Supabase subscription before live patient onboarding.
5. **Privileged Multi-Session Concurrency Testing:** Complete `service_role`/multi-session race verification in an authorized staging environment.
6. **Infrastructure-Level Invitation Token Log Redaction:** Configure proxy/CDN/edge query-parameter redaction for initial `?token=...` requests hitting `/invite/accept`.
7. **Public Endpoint Abuse Protection:** Add edge/WAF rate limiting complementing PostgreSQL RPC throttling for read routes and SSR page loads.


---

## Phase 4.1 Live Queue Workspace & Printable Token Slips

- **Activated Route (`/dashboard/queue`):** Moved **Live Queue** out of placeholder stubs into the active `Workspace` group (`queues.view` for `owner`/`manager`/`receptionist`; `queues.view_own` read-only view for active doctors). Shows clinic-scoped daily stats, **Ready to Check In Today**, doctor queue selector, waiting/in-consultation/completed/no-show/cancelled token list, stale prior-day banner & manual closing (owner/manager), queue pause/resume/room-label controls (`update_clinic_queue_settings`), and past-due unchecked-in appointment no-show marking.
- **Printable Token Slip Route (`/dashboard/queue/tokens/[tokenId]/slip`):** Supports **58mm**, **80mm** thermal, and **A4** `@media print` stylesheets without rendering bare `<header>` elements that global print rules hide, strictly omitting patient name/phone/clinical data and reprinting cleanly without counter increments.
- **Clinic Switcher Guard:** Switching clinics cleanly checks `queues.view | queues.view_own` and remounts `QueueWorkspaceView` via `key={clinic.id}` so cached idempotency keys and clinic state never leak across clinics. See [`docs/QUEUE-OPERATIONS.md`](./QUEUE-OPERATIONS.md).
