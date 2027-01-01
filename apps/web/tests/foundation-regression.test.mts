import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizeRedirectPath } from "@/lib/auth/redirects";
import {
  normalizeEmail,
  validateConfirmPassword,
  validateEmail,
  validateFullName,
  validatePassword,
  validateRegisterInput,
} from "@/lib/auth/validation";
import {
  buildDashboardHref,
  getActiveNavKey,
  getAuthorizedNavGroups,
  getDashboardBreadcrumbs,
  getFutureClinicalModulesForRole,
  getInitials,
} from "@/lib/dashboard/navigation";
import {
  generateClinicSlug,
  normalizeIndianPhone,
  validateClinicSlug,
  validateIndianPhone,
  validateOnboardingInput,
  validateOptionalPinCode,
} from "@/lib/onboarding/validation";
import {
  sanitizeSafeAvatarUrl,
  validateProfileUpdateInput,
} from "@/lib/profile/validation";
import {
  hashInvitationToken,
  isValidRawInvitationToken,
  validateStaffInvitationInput,
} from "@/lib/rbac/invitations";
import {
  collapseDoctorWhitespace,
  formatDoctorFee,
  normalizeRegistrationNumber,
  parseDoctorConsultationFee,
  validateAssociateDoctorInput,
  validateDoctorProfileInput,
} from "@/lib/doctors/validation";
import {
  formatPatientAgeSummary,
  getClinicTodayParts,
  validatePatientInput,
} from "@/lib/patients/validation";
import {
  addClinicCalendarDays,
  computeRemainingWindowsAfterBlock,
  getClinicCalendarToday,
  getClinicWeekday,
  isValidIsoDate,
  parseScheduleTimeToMinutes,
  validateDateRangeQuery,
  validateDateScheduleReplacementInput,
  validateTimeWindowsList,
  validateWeeklyScheduleInput,
} from "@/lib/schedules/validation";
import { createScopedAsyncCoordinator } from "@/lib/schedules/async-guard";
import {
  getPrimaryUnsavedPrompt,
  removeUnsavedGuard,
  shouldInterceptPrimaryLinkClick,
  type UnsavedGuardEntry,
  upsertUnsavedGuard,
} from "@/lib/navigation/unsaved-guard";
import {
  ALL_APPOINTMENT_CHANGE_REASON_CODES,
  evaluatePatientSelfServiceEligibility,
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatCurrencyAmount,
  getAppointmentChangeReasonLabel,
  isValidAppointmentBookingSource,
  isValidStaffBookingSource,
  resolveAppointmentMutationIdempotencyKey,
  resolveBookingIdempotencyKey,
  validateAppointmentDirectoryFilterInput,
  validateCancelAppointmentInput,
  validateCreateAppointmentInput,
  validateMarkAppointmentNoShowInput,
  validateRescheduleAppointmentInput,
  validateUpdateClinicAppointmentPoliciesInput,
} from "@/lib/appointments/validation";
import {
  buildNewPatientSignature,
  isValidPatientLinkRelation,
  isValidPublicClinicSlug,
  ONLINE_BOOKING_PRIVACY_NOTICE_VERSION,
  resolveOnlineBookingIdempotencyKey,
  validateClinicOnlineBookingSettingsInput,
  validateCreateOnlineAppointmentInput,
  validatePublicSlotsWindow,
} from "@/lib/online-booking/validation";
import {
  getAppointmentStatusLabel,
  getQueueTokenStatusLabel,
  hasAnyClinicPermission,
  hasClinicPermission,
  hasPlatformPermission,
  hasPractitionerClinicalCapability,
  isInvitableClinicRole,
  isPractitionerEligibleRole,
  PLATFORM_PERMISSIONS,
} from "@/lib/rbac/permissions";
import {
  evaluateQueueFeatureVisibility,
  getQueueTokenStatusTone,
  resolveQueueMutationIdempotencyKey,
  STALE_TOKEN_BATCH_DEFAULT_LIMIT,
  TOKEN_SLIP_PRINT_LAYOUTS,
  validateCheckInAppointmentInput,
  validateCloseStaleTokensInput,
  validateQueueBoardPaginationInput,
  validateTokenActionInput,
  validateUpdateClinicQueueSettingsInput,
} from "@/lib/queue/validation";
import {
  CLINICAL_BLOOD_GROUPS,
  CLINICAL_MEDICATION_ROUTES,
  computeBmiPreview,
  evaluateClinicalFeatureVisibility,
  evaluateConsultationRefreshSync,
  getAmendmentCorrectionTypeLabel,
  getAmendmentSectionLabel,
  resolveVisitMutationIdempotencyKey,
  validateAmendVisitInput,
  validateFinalizeVisitInput,
  validateSaveVisitVitalsInput,
  validateStartPatientVisitInput,
  validateUpdateVisitDraftInput,
} from "@/lib/visits/validation";
import {
  isRateLimitedError,
  parseRpcEnvelope,
} from "@/lib/supabase/rpc-envelope";

describe("Authentication validation", () => {
  it("normalizes and validates email addresses", () => {
    assert.equal(normalizeEmail("  Dr.User@Clinic.IN "), "dr.user@clinic.in");
    assert.equal(validateEmail("valid@clinic.in"), null);
    assert.ok(validateEmail(""));
    assert.ok(validateEmail("not-an-email"));
    assert.ok(validateEmail(`${"a".repeat(250)}@b.com`));
  });

  it("enforces full name bounds and control-character checks", () => {
    assert.equal(validateFullName("Dr. Ananya Rao"), null);
    assert.ok(validateFullName("A"));
    assert.ok(validateFullName("A".repeat(101)));
    assert.ok(validateFullName("Dr.\x07Bad"));
  });

  it("enforces password complexity and registration terms", () => {
    assert.equal(validatePassword("ValidPass123"), null);
    assert.ok(validatePassword("short1A"));
    assert.ok(validatePassword("alllowercase123"));
    assert.ok(validatePassword("ALLUPPERCASE123"));
    assert.ok(validatePassword("NoDigitsHere"));
    assert.ok(validateConfirmPassword("ValidPass123", "Different123"));

    const errors = validateRegisterInput({
      fullName: "Dr. Test",
      email: "test@clinic.in",
      password: "ValidPass123",
      confirmPassword: "ValidPass123",
      termsAccepted: false,
    });
    assert.ok(errors?.termsAccepted);
  });
});

describe("Open redirect sanitization", () => {
  it("allows safe internal paths and preserves query/hash", () => {
    assert.equal(
      sanitizeRedirectPath("/dashboard/staff?clinic=123#invites"),
      "/dashboard/staff?clinic=123#invites"
    );
    assert.equal(sanitizeRedirectPath("/onboarding"), "/onboarding");
  });

  it("blocks external URLs, protocol-relative paths, encoded slashes, and auth callback loops", () => {
    assert.equal(sanitizeRedirectPath("https://evil.com/phish"), "/post-auth");
    assert.equal(sanitizeRedirectPath("http://evil.com"), "/post-auth");
    assert.equal(sanitizeRedirectPath("//evil.com/path"), "/post-auth");
    assert.equal(sanitizeRedirectPath("/\\evil.com"), "/post-auth");
    assert.equal(sanitizeRedirectPath("/%2fevil.com"), "/post-auth");
    assert.equal(sanitizeRedirectPath("/%5cevil.com"), "/post-auth");
    assert.equal(sanitizeRedirectPath("/dashboard\r\nSet-Cookie: a=1"), "/post-auth");
    assert.equal(sanitizeRedirectPath("/auth/callback?next=/dashboard"), "/post-auth");
    assert.equal(sanitizeRedirectPath("/auth/confirm", "/dashboard"), "/dashboard");
  });
});

describe("Clinic onboarding validation", () => {
  it("generates safe slugs and blocks reserved slugs", () => {
    assert.equal(generateClinicSlug("Tiwari Health Care!"), "tiwari-health-care");
    assert.equal(generateClinicSlug("Dashboard"), "dashboard-clinic");
    assert.ok(validateClinicSlug("admin"));
    assert.ok(validateClinicSlug("onboarding"));
    assert.equal(validateClinicSlug("arogya-clinic"), null);
  });

  it("normalizes Indian phone numbers and validates PIN codes", () => {
    assert.equal(normalizeIndianPhone("98765 43210"), "+919876543210");
    assert.equal(normalizeIndianPhone("+91-9876543210"), "+919876543210");
    assert.equal(normalizeIndianPhone("9999999999"), null);
    assert.ok(validateIndianPhone("12345"));
    assert.equal(validateOptionalPinCode("560038"), null);
    assert.ok(validateOptionalPinCode("056001"));
  });

  it("locks MVP clinic preferences and rejects invalid durations", () => {
    const valid = validateOnboardingInput({
      clinicName: "Arogya Care Clinic",
      slug: "arogya-care-clinic",
      phone: "9876543210",
      email: "  CARE@Arogya.in ",
      address: "10 MG Road",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
      appointmentDuration: 15,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    });
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.data.timezone, "Asia/Kolkata");
      assert.equal(valid.data.currency, "INR");
      assert.equal(valid.data.onlineBookingEnabled, false);
      assert.equal(valid.data.email, "care@arogya.in");
    }

    const badDuration = validateOnboardingInput({
      clinicName: "Arogya Care Clinic",
      slug: "arogya-care-clinic",
      phone: "9876543210",
      appointmentDuration: 45,
    });
    assert.equal(badDuration.ok, false);
    if (!badDuration.ok) {
      assert.equal(badDuration.step, 2);
      assert.ok(badDuration.fieldErrors.appointmentDuration);
    }
  });
});

describe("RBAC permissions & invitation helpers", () => {
  it("restricts invitable roles and enforces deny-by-default permissions", () => {
    assert.equal(isInvitableClinicRole("manager"), true);
    assert.equal(isInvitableClinicRole("doctor"), true);
    assert.equal(isInvitableClinicRole("receptionist"), true);
    assert.equal(isInvitableClinicRole("owner"), false);
    assert.equal(isInvitableClinicRole("platform_admin"), false);

    assert.equal(hasClinicPermission("owner", "staff.invite"), true);
    assert.equal(hasClinicPermission("owner", "subscription.manage"), true);
    assert.equal(hasClinicPermission("owner", "clinical_records.access"), false);

    assert.equal(hasClinicPermission("manager", "staff.view"), true);
    assert.equal(hasClinicPermission("manager", "staff.invite"), false);
    assert.equal(hasClinicPermission("manager", "staff.invitation.view"), false);
    assert.equal(hasClinicPermission("manager", "subscription.manage"), false);

    assert.equal(hasClinicPermission("doctor", "staff.view"), false);
    assert.equal(hasClinicPermission("doctor", "clinical_records.access"), true);

    assert.equal(hasClinicPermission("receptionist", "staff.view"), false);
    assert.equal(hasClinicPermission("receptionist", "clinical_records.access"), false);

    assert.equal(hasClinicPermission(null, "clinic.view"), false);
    assert.equal(hasPlatformPermission(false, "platform.clinics.view"), false);
    assert.equal(hasPlatformPermission(true, "platform.audit.view"), true);
  });

  it("validates invitation payloads and hashes only well-formed raw tokens", () => {
    const valid = validateStaffInvitationInput({
      clinicId: "11111111-1111-4111-8111-111111111111",
      email: "  Doc@Clinic.IN ",
      role: "doctor",
    });
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.data.email, "doc@clinic.in");
    }

    const ownerAttempt = validateStaffInvitationInput({
      clinicId: "11111111-1111-4111-8111-111111111111",
      email: "owner@clinic.in",
      role: "owner",
    });
    assert.equal(ownerAttempt.ok, false);

    const sampleToken = "a".repeat(43);
    assert.equal(isValidRawInvitationToken(sampleToken), true);
    assert.equal(isValidRawInvitationToken("too-short"), false);
    const hash = hashInvitationToken(sampleToken);
    assert.match(hash ?? "", /^[0-9a-f]{64}$/);
    assert.equal(hashInvitationToken("bad"), null);
  });
});

describe("Profile validation & SSRF-safe URL rules", () => {
  it("accepts valid HTTPS public URLs and rejects unsafe schemes/hosts", () => {
    assert.equal(
      sanitizeSafeAvatarUrl("https://cdn.example.com/u/doc.png"),
      "https://cdn.example.com/u/doc.png"
    );
    assert.equal(sanitizeSafeAvatarUrl("http://example.com/doc.png"), null);
    assert.equal(sanitizeSafeAvatarUrl("javascript:alert(1)"), null);
    assert.equal(sanitizeSafeAvatarUrl("data:image/png;base64,AAAA"), null);
    assert.equal(sanitizeSafeAvatarUrl("https://localhost/doc.png"), null);
    assert.equal(sanitizeSafeAvatarUrl("https://127.0.0.1/doc.png"), null);
    assert.equal(
      sanitizeSafeAvatarUrl("https://user:pass@example.com/doc.png"),
      null
    );
  });

  it("validates allowed personal profile fields consistently with DB checks", () => {
    const okResult = validateProfileUpdateInput({
      fullName: "  Dr.   Aditi  Sharma ",
      phone: " +91   9876543210 ",
      avatarUrl: "",
    });
    assert.equal(okResult.ok, true);
    if (okResult.ok) {
      assert.equal(okResult.data.fullName, "Dr. Aditi Sharma");
      assert.equal(okResult.data.phone, "+91 9876543210");
      assert.equal(okResult.data.avatarUrl, null);
    }

    const badResult = validateProfileUpdateInput({
      fullName: "A",
      phone: "123",
      avatarUrl: "http://localhost:3000/bad.png",
    });
    assert.equal(badResult.ok, false);
    if (!badResult.ok) {
      assert.ok(badResult.fieldErrors.fullName);
      assert.ok(badResult.fieldErrors.phone);
      assert.ok(badResult.fieldErrors.avatarUrl);
    }
  });
});

describe("RPC envelope parser", () => {
  it("extracts success envelopes, HTTP 429 retry guidance, and non-2xx PostgREST errors", () => {
    const okEnv = parseRpcEnvelope<{ id: string }>(
      { ok: true, message: "Created", data: { id: "clinic-1" } },
      null
    );
    assert.equal(okEnv.ok, true);
    if (okEnv.ok) {
      assert.equal(okEnv.data.id, "clinic-1");
    }

    const rateErr = parseRpcEnvelope(null, {
      status: 429,
      code: "RATE_LIMITED",
      message: "Too many requests",
      retry_after_seconds: 120,
    });
    assert.equal(rateErr.ok, false);
    assert.equal(isRateLimitedError(rateErr), true);
    if (!rateErr.ok) {
      assert.equal(rateErr.retryAfterSeconds, 120);
    }

    const invalid = parseRpcEnvelope("corrupt", null);
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.equal(invalid.code, "INVALID_RESPONSE");
    }
  });
});

describe("Role-based dashboard navigation", () => {
  it("filters sidebar groups by active clinic role permissions", () => {
    const ownerGroups = getAuthorizedNavGroups("owner");
    const ownerKeys = ownerGroups.flatMap((g) => g.items.map((i) => i.key));
    assert.ok(ownerKeys.includes("staff"));
    assert.ok(ownerKeys.includes("billing"));

    const managerGroups = getAuthorizedNavGroups("manager");
    const managerKeys = managerGroups.flatMap((g) => g.items.map((i) => i.key));
    assert.ok(managerKeys.includes("staff"));
    assert.ok(managerKeys.includes("reports"));
    assert.equal(managerKeys.includes("billing"), false);

    const doctorGroups = getAuthorizedNavGroups("doctor");
    const doctorKeys = doctorGroups.flatMap((g) => g.items.map((i) => i.key));
    assert.equal(doctorKeys.includes("staff"), false);
    assert.equal(doctorKeys.includes("devices"), false);
    assert.equal(doctorKeys.includes("billing"), false);
    assert.ok(doctorKeys.includes("overview"));
    assert.ok(doctorKeys.includes("clinic"));
    assert.ok(doctorKeys.includes("profile"));

    const clinicalModules = getFutureClinicalModulesForRole("receptionist");
    assert.equal(clinicalModules.every((m) => m.disabled && m.comingSoon), true);
  });

  it("preserves clinic query parameter, computes breadcrumbs, and renders safe initials", () => {
    const href = buildDashboardHref("/dashboard/staff", "clinic-abc");
    assert.equal(href, "/dashboard/staff?clinic=clinic-abc");
    assert.equal(getActiveNavKey("/dashboard/clinic"), "clinic");
    assert.equal(getActiveNavKey("/dashboard/doctors"), "doctors");
    assert.equal(getActiveNavKey("/dashboard/doctors/new"), "doctors");
    assert.equal(getDashboardBreadcrumbs("/dashboard/profile", "c1").at(-1)?.label, "My Profile");
    assert.equal(getActiveNavKey("/dashboard/patients"), "patients");
    assert.equal(getActiveNavKey("/dashboard/patients/new"), "patients");
    assert.equal(getDashboardBreadcrumbs("/dashboard/patients", "c1").at(-1)?.label, "Patients");
    assert.equal(
      getDashboardBreadcrumbs("/dashboard/patients/new", "c1").at(-1)?.label,
      "Register Patient"
    );
    assert.equal(getDashboardBreadcrumbs("/dashboard/doctors", "c1").at(-1)?.label, "Doctors");
    assert.equal(getActiveNavKey("/dashboard/schedules"), "schedules");
    assert.equal(
      getActiveNavKey("/dashboard/schedules/148ab189-cb18-477f-be56-5ca31ebc3770"),
      "schedules"
    );
    assert.equal(getDashboardBreadcrumbs("/dashboard/schedules", "c1").at(-1)?.label, "Schedules");
    assert.equal(
      getDashboardBreadcrumbs("/dashboard/schedules/doc-1", "c1").at(-1)?.label,
      "Doctor Schedule"
    );
    assert.equal(
      getDashboardBreadcrumbs("/dashboard/doctors/new", "c1").at(-1)?.label,
      "Add or Associate Doctor"
    );
    const ownerKeys = getAuthorizedNavGroups("owner").flatMap((g) => g.items.map((i) => i.key));
    assert.ok(ownerKeys.includes("doctors"));
    assert.ok(ownerKeys.includes("appointments"));
    assert.ok(ownerKeys.includes("queue"));
    const doctorKeys = getAuthorizedNavGroups("doctor").flatMap((g) => g.items.map((i) => i.key));
    assert.ok(doctorKeys.includes("appointments"));
    assert.ok(doctorKeys.includes("queue"));
    assert.equal(getActiveNavKey("/dashboard/queue"), "queue");
    assert.equal(
      getActiveNavKey("/dashboard/queue/tokens/148ab189-cb18-477f-be56-5ca31ebc3770/slip"),
      "queue"
    );
    assert.equal(getDashboardBreadcrumbs("/dashboard/queue", "c1").at(-1)?.label, "Live Queue");
    assert.equal(
      getDashboardBreadcrumbs("/dashboard/queue/tokens/tok-1/slip", "c1").at(-1)?.label,
      "Printable Token Slip"
    );
    assert.equal(getActiveNavKey("/dashboard/appointments"), "appointments");
    assert.equal(
      getActiveNavKey("/dashboard/appointments/new"),
      "appointments"
    );
    assert.equal(
      getActiveNavKey("/dashboard/appointments/148ab189-cb18-477f-be56-5ca31ebc3770"),
      "appointments"
    );
    assert.equal(
      getDashboardBreadcrumbs("/dashboard/appointments", "c1").at(-1)?.label,
      "Appointments"
    );
    assert.equal(
      getDashboardBreadcrumbs("/dashboard/appointments/new", "c1").at(-1)?.label,
      "Book Appointment"
    );
    assert.equal(
      getDashboardBreadcrumbs(
        "/dashboard/appointments/148ab189-cb18-477f-be56-5ca31ebc3770",
        "c1"
      ).at(-1)?.label,
      "Appointment Details"
    );
    assert.equal(getInitials("Dr. Aditi Sharma"), "DS");
    assert.equal(getInitials("Ajmal"), "AJ");
    assert.equal(getInitials(""), "DC");
  });
});

describe("Phase 3.1 doctor profile RBAC and validation", () => {
  it("enforces doctor permission boundaries across owner, manager, doctor, and receptionist", () => {
    assert.equal(isPractitionerEligibleRole("owner"), true);
    assert.equal(isPractitionerEligibleRole("doctor"), true);
    assert.equal(isPractitionerEligibleRole("manager"), false);
    assert.equal(isPractitionerEligibleRole("receptionist"), false);

    assert.equal(hasClinicPermission("owner", "doctors.associate"), true);
    assert.equal(hasClinicPermission("owner", "doctor_profile.create_self"), true);
    assert.equal(hasClinicPermission("manager", "doctors.history.view"), true);
    assert.equal(hasClinicPermission("manager", "doctors.associate"), false);
    assert.equal(hasClinicPermission("manager", "doctor_profile.create_self"), false);
    assert.equal(hasClinicPermission("doctor", "doctor_profile.edit_own"), true);
    assert.equal(hasClinicPermission("doctor", "doctors.configure"), false);
    assert.equal(hasClinicPermission("receptionist", "doctors.view"), true);
    assert.equal(hasClinicPermission("receptionist", "doctors.history.view"), false);
  });

  it("normalizes doctor profiles and rejects unpaired or malformed credentials", () => {
    assert.equal(collapseDoctorWhitespace("  Dr.  Priya   Nair "), "Dr. Priya Nair");
    assert.equal(normalizeRegistrationNumber(" mh / 12345 "), "MH/12345");

    const okProfile = validateDoctorProfileInput({
      professionalName: "  Dr. Aarav   Sharma ",
      specialization: " Cardiology ",
      qualifications: " MBBS, MD ",
      registrationNumber: "mh/12345",
      registrationCouncil: " Maharashtra Medical Council ",
      yearsOfExperience: "12",
      bio: "Experienced consultant.",
    });
    assert.equal(okProfile.ok, true);
    if (okProfile.ok) {
      assert.equal(okProfile.data.registrationNumber, "MH/12345");
      assert.equal(okProfile.data.yearsOfExperience, 12);
    }

    const unpaired = validateDoctorProfileInput({
      professionalName: "Dr. Test",
      specialization: "General Medicine",
      qualifications: "MBBS",
      registrationNumber: "MC-9001",
      registrationCouncil: "",
    });
    assert.equal(unpaired.ok, false);
    if (!unpaired.ok) {
      assert.ok(unpaired.fieldErrors.registrationCouncil);
    }
  });

  it("enforces finite two-decimal consultation fees, valid durations, and online booking guard", () => {
    assert.equal(parseDoctorConsultationFee(500).ok, true);
    assert.equal(parseDoctorConsultationFee("750.50").ok, true);
    assert.equal(parseDoctorConsultationFee(-1).ok, false);
    assert.equal(parseDoctorConsultationFee("100.123").ok, false);
    assert.equal(parseDoctorConsultationFee(Number.NaN).ok, false);
    assert.equal(parseDoctorConsultationFee(1_000_001).ok, false);
    assert.ok(formatDoctorFee(500, "INR").includes("500.00"));

    const invalidAssoc = validateAssociateDoctorInput({
      clinicId: "not-a-uuid",
      clinicMemberId: "not-a-uuid",
      consultationFee: "99.999",
      appointmentDuration: 25,
      onlineBookingEnabled: true,
    });
    assert.equal(invalidAssoc.ok, false);
    if (!invalidAssoc.ok) {
      assert.ok(invalidAssoc.fieldErrors.clinicId);
      assert.ok(invalidAssoc.fieldErrors.consultationFee);
      assert.ok(invalidAssoc.fieldErrors.appointmentDuration);
      assert.equal(invalidAssoc.fieldErrors.onlineBookingEnabled, undefined);
    }

    const validOnlineAssoc = validateAssociateDoctorInput({
      clinicId: "148ab189-cb18-477f-be56-5ca31ebc3770",
      clinicMemberId: "248ab189-cb18-477f-be56-5ca31ebc3771",
      consultationFee: 600,
      appointmentDuration: 15,
      onlineBookingEnabled: true,
    });
    assert.equal(validOnlineAssoc.ok, true);
    if (validOnlineAssoc.ok) {
      assert.equal(validOnlineAssoc.data.onlineBookingEnabled, true);
    }
  });
});

describe("Phase 3.2 patient management RBAC and validation", () => {
  it("enforces role boundaries for patient registration, contact details, archive, and history", () => {
    assert.equal(hasClinicPermission("owner", "patients.archive"), true);
    assert.equal(hasClinicPermission("manager", "patients.restore"), true);
    assert.equal(hasClinicPermission("manager", "patients.history.view"), true);
    assert.equal(hasClinicPermission("receptionist", "patients.register"), true);
    assert.equal(hasClinicPermission("receptionist", "patients.edit"), true);
    assert.equal(hasClinicPermission("receptionist", "patients.contact.view"), true);
    assert.equal(hasClinicPermission("receptionist", "patients.archive"), false);
    assert.equal(hasClinicPermission("receptionist", "patients.history.view"), false);
    assert.equal(hasClinicPermission("doctor", "patients.view"), true);
    assert.equal(hasClinicPermission("doctor", "patients.contact.view"), false);
    assert.equal(hasClinicPermission("doctor", "patients.register"), false);
    assert.equal(hasClinicPermission("doctor", "patients.edit"), false);
    assert.equal(hasClinicPermission("doctor", "patients.archive"), false);
  });

  it("supports single-char Unicode names, clinic-TZ approximate birth year, optional contacts, and guardian relations", () => {
    const clinicId = "148ab189-cb18-477f-be56-5ca31ebc3770";
    const singleUnicode = validatePatientInput({
      clinicId,
      fullName: "  ई  ",
      ageMode: "none",
    });
    assert.equal(singleUnicode.ok, true);
    if (singleUnicode.ok) {
      assert.equal(singleUnicode.data.fullName, "ई");
      assert.equal(singleUnicode.data.phone, null);
      assert.equal(singleUnicode.data.dateOfBirth, null);
      assert.equal(singleUnicode.data.approximateBirthYear, null);
    }

    const { year: istYear } = getClinicTodayParts("Asia/Kolkata");
    const approx = validatePatientInput(
      {
        clinicId,
        fullName: "Aarav Verma",
        ageMode: "approx_age",
        approximateAgeYears: 10,
        phone: "",
        emergencyContactName: "Meena Verma",
        emergencyContactPhone: "9876543210",
        emergencyContactRelation: "guardian",
      },
      "Asia/Kolkata"
    );
    assert.equal(approx.ok, true);
    if (approx.ok) {
      assert.equal(approx.data.approximateBirthYear, istYear - 10);
      assert.equal(approx.data.emergencyContactPhone, "+919876543210");
      assert.equal(approx.data.emergencyContactRelation, "guardian");
    }

    const summary = formatPatientAgeSummary(null, istYear - 34, "Asia/Kolkata");
    assert.deepEqual(summary, { label: "~34 yrs (approx.)", isApproximate: true });
  });

  it("rejects empty names, future dates of birth, malformed phones, and orphan relations", () => {
    const clinicId = "148ab189-cb18-477f-be56-5ca31ebc3770";
    const bad = validatePatientInput({
      clinicId,
      fullName: "   ",
      ageMode: "dob",
      dateOfBirth: "2099-12-31",
      phone: "123",
      email: "bad",
      emergencyContactRelation: "parent",
    });
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.ok(bad.fieldErrors.fullName);
      assert.ok(bad.fieldErrors.dateOfBirth);
      assert.ok(bad.fieldErrors.phone);
      assert.ok(bad.fieldErrors.email);
      assert.ok(bad.fieldErrors.emergencyContactRelation);
    }

    const hintRateErr = parseRpcEnvelope(null, {
      code: "RATE_LIMITED",
      message: "Too many patient detail requests.",
      hint: "Retry after 45 seconds",
    });
    assert.equal(hintRateErr.ok, false);
    if (!hintRateErr.ok) {
      assert.equal(hintRateErr.retryAfterSeconds, 45);
    }
  });
});

describe("Phase 3.3 doctor availability & scheduling RBAC and validation", () => {
  it("enforces owner/manager write and doctor/receptionist read-only scheduling permissions", () => {
    for (const role of ["owner", "manager"] as const) {
      assert.equal(hasClinicPermission(role, "schedules.view"), true);
      assert.equal(hasClinicPermission(role, "schedules.slots.view"), true);
      assert.equal(hasClinicPermission(role, "schedules.manage"), true);
      assert.equal(hasClinicPermission(role, "schedules.exceptions.manage"), true);
    }

    for (const role of ["doctor", "receptionist"] as const) {
      assert.equal(hasClinicPermission(role, "schedules.view"), true);
      assert.equal(hasClinicPermission(role, "schedules.slots.view"), true);
      assert.equal(hasClinicPermission(role, "schedules.manage"), false);
      assert.equal(hasClinicPermission(role, "schedules.exceptions.manage"), false);
    }
  });

  it("validates whole-minute times, 24:00 end boundary, adjacent shifts, and rejects overlaps/seconds/overnight", () => {
    assert.deepEqual(parseScheduleTimeToMinutes("00:00", false), {
      ok: true,
      minutes: 0,
      normalized: "00:00",
    });
    assert.deepEqual(parseScheduleTimeToMinutes("24:00", true), {
      ok: true,
      minutes: 1440,
      normalized: "24:00",
    });
    assert.equal(parseScheduleTimeToMinutes("24:00", false).ok, false);
    assert.equal(parseScheduleTimeToMinutes("09:00:30", false).ok, false);
    assert.equal(parseScheduleTimeToMinutes("09:00:00.5", true).ok, false);

    // Adjacent windows [09:00,13:00) and [13:00,17:00) allowed; 24:00 end allowed
    const adjacentOk = validateTimeWindowsList([
      { startTime: "09:00", endTime: "13:00" },
      { startTime: "13:00", endTime: "17:00" },
      { startTime: "22:00", endTime: "24:00" },
    ]);
    assert.equal(adjacentOk.ok, true);

    // Overnight & overlapping rejected
    assert.equal(
      validateTimeWindowsList([{ startTime: "22:00", endTime: "06:00" }]).ok,
      false
    );
    assert.equal(
      validateTimeWindowsList([
        { startTime: "09:00", endTime: "13:00" },
        { startTime: "12:30", endTime: "15:00" },
      ]).ok,
      false
    );

    const clinicId = "148ab189-cb18-477f-be56-5ca31ebc3770";
    const docId = "248ab189-cb18-477f-be56-5ca31ebc3770";
    const weeklyOk = validateWeeklyScheduleInput({
      clinicId,
      clinicDoctorId: docId,
      expectedScheduleVersion: 1,
      intervals: [
        { dayOfWeek: 1, startTime: "09:00", endTime: "13:00" },
        { dayOfWeek: 1, startTime: "16:00", endTime: "19:00" },
      ],
    });
    assert.equal(weeklyOk.ok, true);
  });

  it("handles clinic-local calendar calculations, partial-day leave conversion, and date exception invariants", () => {
    // UTC midnight edge: 2026-12-24T20:00:00Z is already 2026-12-25 in Asia/Kolkata (+05:30)
    const istToday = getClinicCalendarToday(
      "Asia/Kolkata",
      new Date("2026-12-24T20:00:00.000Z")
    );
    assert.equal(istToday, "2026-12-25");
    assert.equal(getClinicWeekday("2026-12-25"), 5); // Friday
    assert.equal(addClinicCalendarDays("2026-12-25", 1), "2026-12-26");
    // Partial typing / invalid calendar dates must safely fail validation without throwing
    assert.equal(isValidIsoDate("0002-12-28"), false);
    assert.equal(isValidIsoDate("2026-02-30"), false);

    // Partial leave conversion trims overlapping morning shift while keeping evening shift
    const trimmed = computeRemainingWindowsAfterBlock(
      [
        { startTime: "09:00", endTime: "13:00" },
        { startTime: "16:00", endTime: "19:00" },
      ],
      "11:00",
      "12:00"
    );
    assert.equal(trimmed.ok, true);
    if (trimmed.ok) {
      assert.deepEqual(trimmed.windows, [
        { startTime: "09:00", endTime: "11:00" },
        { startTime: "12:00", endTime: "13:00" },
        { startTime: "16:00", endTime: "19:00" },
      ]);
    }

    const clinicId = "148ab189-cb18-477f-be56-5ca31ebc3770";
    const docId = "248ab189-cb18-477f-be56-5ca31ebc3770";
    const realToday = getClinicCalendarToday("Asia/Kolkata");
    const tomorrow = addClinicCalendarDays(realToday, 1);
    const yesterday = addClinicCalendarDays(realToday, -1);

    // Rejects past date and empty custom_windows
    assert.equal(
      validateDateScheduleReplacementInput({
        clinicId,
        clinicDoctorId: docId,
        exceptionDate: yesterday,
        expectedScheduleVersion: 1,
        mode: "full_day_off",
        reasonCategory: "doctor_leave",
        windows: [],
      }).ok,
      false
    );
    assert.equal(
      validateDateScheduleReplacementInput({
        clinicId,
        clinicDoctorId: docId,
        exceptionDate: tomorrow,
        expectedScheduleVersion: 1,
        mode: "custom_windows",
        reasonCategory: "partial_leave",
        windows: [],
      }).ok,
      false
    );
    // Explicit use_weekly_schedule accepted
    assert.equal(
      validateDateScheduleReplacementInput({
        clinicId,
        clinicDoctorId: docId,
        exceptionDate: tomorrow,
        expectedScheduleVersion: 1,
        mode: "use_weekly_schedule",
        reasonCategory: null,
        windows: [],
      }).ok,
      true
    );

    // Query span > 31 days or preview horizon > 90 days rejected
    assert.equal(
      validateDateRangeQuery({
        startDate: realToday,
        endDate: addClinicCalendarDays(realToday, 31),
        mode: "slots",
      }).ok,
      false
    );
    assert.equal(
      validateDateRangeQuery({
        startDate: addClinicCalendarDays(realToday, 80),
        endDate: addClinicCalendarDays(realToday, 91),
        mode: "slots",
      }).ok,
      false
    );
  });
});

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Phase 3.3 delayed response and race protection (deferred promises)", () => {
  it("ignores older slot date-range responses resolving out of order after newer selection", async () => {
    const coordinator = createScopedAsyncCoordinator("clinic-a", "doc-1");
    let visibleSlotRange = "initial";

    const slow31Days = createDeferred<string>();
    const fastToday = createDeferred<string>();

    const startRangeFetch = async (
      rangeLabel: string,
      deferredPromise: Promise<string>
    ) => {
      const ticket = coordinator.begin("slots");
      const result = await deferredPromise;
      if (coordinator.isCurrent(ticket)) {
        visibleSlotRange = `${rangeLabel}:${result}`;
      }
    };

    const req1 = startRangeFetch("31d", slow31Days.promise);
    const req2 = startRangeFetch("1d", fastToday.promise);

    // Request 2 resolves first
    fastToday.resolve("2026-12-25");
    await req2;
    assert.equal(visibleSlotRange, "1d:2026-12-25");

    // Delayed Request 1 resolves later -> must NOT overwrite 1d state
    slow31Days.resolve("2026-12-25..2027-01-24");
    await req1;
    assert.equal(visibleSlotRange, "1d:2026-12-25");
  });

  it("ignores delayed responses resolving after doctor switching, clinic switching, and unmount", async () => {
    const coordinator = createScopedAsyncCoordinator("clinic-a", "doc-1");
    let visibleOwnerState = "clinic-a:doc-1:clean";

    // Doctor switch race
    const slowDoc1 = createDeferred<string>();
    const tDoc1 = coordinator.begin("slots");
    const doc1Promise = slowDoc1.promise.then((payload) => {
      if (coordinator.isCurrent(tDoc1)) {
        visibleOwnerState = payload;
      }
    });

    coordinator.setScope("clinic-a", "doc-2");
    visibleOwnerState = "clinic-a:doc-2:loaded";
    slowDoc1.resolve("clinic-a:doc-1:stale");
    await doc1Promise;
    assert.equal(visibleOwnerState, "clinic-a:doc-2:loaded");

    // Clinic switch race
    const slowClinicA = createDeferred<string>();
    const tClinicA = coordinator.begin("exceptions");
    const clinicAPromise = slowClinicA.promise.then((payload) => {
      if (coordinator.isCurrent(tClinicA)) {
        visibleOwnerState = payload;
      }
    });

    coordinator.setScope("clinic-b", "doc-9");
    visibleOwnerState = "clinic-b:doc-9:loaded";
    slowClinicA.resolve("clinic-a:doc-2:stale");
    await clinicAPromise;
    assert.equal(visibleOwnerState, "clinic-b:doc-9:loaded");

    // Unmount cancellation race
    const inFlightBeforeUnmount = createDeferred<string>();
    const scopeBeforeUnmount = coordinator.getScope();
    const ticketBeforeUnmount = coordinator.begin("slots");
    const unmountPromise = inFlightBeforeUnmount.promise.then((payload) => {
      if (
        coordinator.isScopeCurrent(scopeBeforeUnmount) &&
        coordinator.isCurrent(ticketBeforeUnmount)
      ) {
        visibleOwnerState = payload;
      }
    });

    coordinator.dispose();
    inFlightBeforeUnmount.resolve("post-unmount-mutation");
    await unmountPromise;
    assert.equal(visibleOwnerState, "clinic-b:doc-9:loaded");
  });
});

describe("Reusable unsaved navigation guard registry", () => {
  it("tracks multiple dirty editors, cleans up on discard/unmount, and respects modifier link clicks", () => {
    let guards: ReadonlyMap<string, UnsavedGuardEntry> = new Map();

    guards = upsertUnsavedGuard(guards, {
      id: "weekly-editor",
      title: "Unsaved Schedule Changes",
      message: "Weekly schedule edits are unsaved.",
    });
    guards = upsertUnsavedGuard(guards, {
      id: "exceptions-editor",
      title: "Unsaved Schedule Changes",
      message: "Date override edits are unsaved.",
    });
    assert.equal(guards.size, 2);
    assert.equal(
      getPrimaryUnsavedPrompt(guards).message,
      "Weekly schedule edits are unsaved."
    );

    // Clearing one editor keeps remaining dirty guard active
    guards = removeUnsavedGuard(guards, "weekly-editor");
    assert.equal(guards.size, 1);
    assert.equal(
      getPrimaryUnsavedPrompt(guards).message,
      "Date override edits are unsaved."
    );

    // Removing on unmount leaves zero guards cleanly
    guards = removeUnsavedGuard(guards, "exceptions-editor");
    assert.equal(guards.size, 0);

    // Primary click intercepted; modifier/middle clicks bypass interception cleanly
    assert.equal(
      shouldInterceptPrimaryLinkClick({
        defaultPrevented: false,
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      }),
      true
    );
    assert.equal(
      shouldInterceptPrimaryLinkClick({
        defaultPrevented: false,
        button: 0,
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      }),
      false
    );
    assert.equal(
      shouldInterceptPrimaryLinkClick({
        defaultPrevented: false,
        button: 1,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      }),
      false
    );
  });
});

describe("Phase 3.4 appointment RBAC, validation, idempotency, and race safety", () => {
  it("enforces fine-grained appointment permissions and eliminates placeholder appointments.manage", () => {
    for (const role of ["owner", "manager", "receptionist"] as const) {
      assert.equal(hasClinicPermission(role, "appointments.view"), true);
      assert.equal(hasClinicPermission(role, "appointments.create"), true);
      assert.equal(hasClinicPermission(role, "appointments.contact.view"), true);
      assert.equal(hasClinicPermission(role, "appointments.view_own"), false);
    }

    assert.equal(hasClinicPermission("doctor", "appointments.view"), false);
    assert.equal(hasClinicPermission("doctor", "appointments.create"), false);
    assert.equal(hasClinicPermission("doctor", "appointments.contact.view"), false);
    assert.equal(hasClinicPermission("doctor", "appointments.view_own"), true);
    assert.equal(
      hasAnyClinicPermission("doctor", [
        "appointments.view",
        "appointments.view_own",
      ]),
      true
    );
  });

  it("extracts FEE_CHANGED structured data payloads cleanly from PostgREST error envelopes", () => {
    const feeErr = parseRpcEnvelope(null, {
      status: 409,
      code: "FEE_CHANGED",
      message: "Consultation fee changed.",
      data: {
        current_fee: 750,
        currency: "INR",
        appointment_duration_minutes: 15,
        schedule_version: 4,
      },
    });
    assert.equal(feeErr.ok, false);
    if (!feeErr.ok) {
      assert.equal(feeErr.code, "FEE_CHANGED");
      assert.deepEqual(feeErr.data, {
        current_fee: 750,
        currency: "INR",
        appointment_duration_minutes: 15,
        schedule_version: 4,
      });
    }
  });

  it("validates appointment booking inputs, 31-day directory ranges, and idempotency key lifecycle", () => {
    const validId = "148ab189-cb18-477f-be56-5ca31ebc3770";
    const patientId = "248ab189-cb18-477f-be56-5ca31ebc3771";
    const doctorId = "348ab189-cb18-477f-be56-5ca31ebc3772";
    const idemId = "448ab189-cb18-477f-be56-5ca31ebc3773";

    const okCreate = validateCreateAppointmentInput({
      clinicId: validId,
      patientId,
      clinicDoctorId: doctorId,
      startAt: "2027-01-10T03:30:00Z",
      expectedScheduleVersion: 2,
      idempotencyKey: idemId,
      expectedConsultationFee: 500,
    });
    assert.equal(okCreate.ok, true);

    const okZeroFeeCreate = validateCreateAppointmentInput({
      clinicId: validId,
      patientId,
      clinicDoctorId: doctorId,
      startAt: "2027-01-10T03:30:00Z",
      expectedScheduleVersion: 2,
      idempotencyKey: idemId,
      expectedConsultationFee: 0,
    });
    assert.equal(okZeroFeeCreate.ok, true);

    const missingFeeCreate = validateCreateAppointmentInput({
      clinicId: validId,
      patientId,
      clinicDoctorId: doctorId,
      startAt: "2027-01-10T03:30:00Z",
      expectedScheduleVersion: 2,
      idempotencyKey: idemId,
      expectedConsultationFee: undefined as unknown as number,
    });
    assert.equal(missingFeeCreate.ok, false);
    if (!missingFeeCreate.ok) {
      assert.ok(missingFeeCreate.fieldErrors.expectedConsultationFee);
    }

    const badCreate = validateCreateAppointmentInput({
      clinicId: validId,
      patientId,
      clinicDoctorId: doctorId,
      startAt: "not-a-timestamp",
      expectedScheduleVersion: 0,
      idempotencyKey: idemId,
      expectedConsultationFee: -1,
    });
    assert.equal(badCreate.ok, false);

    const rangeOk = validateAppointmentDirectoryFilterInput({
      clinicId: validId,
      startDate: "2027-01-01",
      endDate: "2027-01-31",
    });
    assert.equal(rangeOk.ok, true);

    const rangeTooWide = validateAppointmentDirectoryFilterInput({
      clinicId: validId,
      startDate: "2027-01-01",
      endDate: "2027-02-01",
    });
    assert.equal(rangeTooWide.ok, false);

    const unpairedCursor = validateAppointmentDirectoryFilterInput({
      clinicId: validId,
      cursorStartAt: "2027-01-01T00:00:00Z",
      cursorId: null,
    });
    assert.equal(unpairedCursor.ok, false);

    let seq = 0;
    const gen = () => `key-${++seq}`;
    const fp1 = {
      clinicId: validId,
      patientId,
      clinicDoctorId: doctorId,
      startAt: "2027-01-10T03:30:00.000Z",
      expectedScheduleVersion: 2,
      expectedConsultationFee: 500,
    };
    const k1 = resolveBookingIdempotencyKey({
      previousKey: null,
      previousSelection: null,
      nextSelection: fp1,
      generateKey: gen,
    });
    assert.equal(k1, "key-1");

    // Unchanged selection (including confirmed fee) preserves key across retry
    const kRetry = resolveBookingIdempotencyKey({
      previousKey: k1,
      previousSelection: fp1,
      nextSelection: fp1,
      generateKey: gen,
    });
    assert.equal(kRetry, "key-1");

    // Fee change rotates key automatically
    const kFeeMismatch = resolveBookingIdempotencyKey({
      previousKey: k1,
      previousSelection: fp1,
      nextSelection: { ...fp1, expectedConsultationFee: 750 },
      generateKey: gen,
    });
    assert.equal(kFeeMismatch, "key-2");

    // Slot change rotates key
    const kSlotChange = resolveBookingIdempotencyKey({
      previousKey: kFeeMismatch,
      previousSelection: { ...fp1, expectedConsultationFee: 750 },
      nextSelection: {
        ...fp1,
        expectedConsultationFee: 750,
        startAt: "2027-01-10T04:00:00.000Z",
      },
      generateKey: gen,
    });
    assert.equal(kSlotChange, "key-3");

    // FEE_CHANGED forced confirmation rotates key
    const kFeeConfirm = resolveBookingIdempotencyKey({
      previousKey: kSlotChange,
      previousSelection: {
        ...fp1,
        expectedConsultationFee: 750,
        startAt: "2027-01-10T04:00:00.000Z",
      },
      nextSelection: {
        ...fp1,
        expectedConsultationFee: 750,
        startAt: "2027-01-10T04:00:00.000Z",
      },
      forceRotate: true,
      generateKey: gen,
    });
    assert.equal(kFeeConfirm, "key-4");

    assert.ok(formatCurrencyAmount(500, "INR").includes("500"));
    assert.ok(formatClinicDateLabel("2027-01-10", "Asia/Kolkata").includes("2027"));
    assert.ok(
      formatClinicTimeRange(
        "2027-01-10T03:30:00Z",
        "2027-01-10T03:45:00Z",
        "Asia/Kolkata"
      ).includes("9:00")
    );
  });

  it("ignores delayed out-of-order booking patient search, slot fetch, and post-unmount responses", async () => {
    function createDeferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    }

    const coordinator = createScopedAsyncCoordinator("clinic-a", "doc-1");
    let visiblePatients: string[] = [];
    let visibleSlots: string[] = [];

    // 1. Out-of-order patient search responses
    const slowSearch = createDeferred<string[]>();
    const fastSearch = createDeferred<string[]>();
    const tSearch1 = coordinator.begin("patient-search");
    const pSearch1 = slowSearch.promise.then((rows) => {
      if (coordinator.isCurrent(tSearch1)) visiblePatients = rows;
    });
    const tSearch2 = coordinator.begin("patient-search");
    const pSearch2 = fastSearch.promise.then((rows) => {
      if (coordinator.isCurrent(tSearch2)) visiblePatients = rows;
    });

    fastSearch.resolve(["PAT-000002"]);
    await pSearch2;
    slowSearch.resolve(["PAT-000001"]);
    await pSearch1;
    assert.deepEqual(visiblePatients, ["PAT-000002"]);

    // 2. Doctor slot fetch superseded by doctor/clinic switch and unmount
    const slowDoc1Slots = createDeferred<string[]>();
    const tSlot1 = coordinator.begin("slots");
    const pSlot1 = slowDoc1Slots.promise.then((s) => {
      if (coordinator.isCurrent(tSlot1)) visibleSlots = s;
    });

    coordinator.setScope("clinic-b", "doc-9");
    visibleSlots = ["11:00"];
    slowDoc1Slots.resolve(["09:00"]);
    await pSlot1;
    assert.deepEqual(visibleSlots, ["11:00"]);

    const beforeUnmount = createDeferred<string[]>();
    const tSlot2 = coordinator.begin("slots");
    const pSlot2 = beforeUnmount.promise.then((s) => {
      if (coordinator.isCurrent(tSlot2)) visibleSlots = s;
    });
    coordinator.dispose();
    beforeUnmount.resolve(["14:00"]);
    await pSlot2;
    assert.deepEqual(visibleSlots, ["11:00"]);
  });
});

describe("Phase 3.5 online and walk-in booking validation", () => {
  it("enforces staff vs walk_in channels cleanly while blocking online channel on staff endpoint", () => {
    const clinicId = "148ab189-cb18-477f-be56-5ca31ebc3770";
    const patientId = "248ab189-cb18-477f-be56-5ca31ebc3771";
    const doctorId = "348ab189-cb18-477f-be56-5ca31ebc3772";
    const idemId = "448ab189-cb18-477f-be56-5ca31ebc3773";

    assert.equal(isValidAppointmentBookingSource("walk_in"), true);
    assert.equal(isValidAppointmentBookingSource("online"), true);
    assert.equal(isValidStaffBookingSource("walk_in"), true);
    assert.equal(isValidStaffBookingSource("online"), false);

    const walkInOk = validateCreateAppointmentInput({
      clinicId,
      patientId,
      clinicDoctorId: doctorId,
      startAt: "2027-01-10T04:00:00Z",
      expectedScheduleVersion: 1,
      idempotencyKey: idemId,
      expectedConsultationFee: 500,
      bookingSource: "walk_in",
    });
    assert.equal(walkInOk.ok, true);

    const blockedOnlineOnStaff = validateCreateAppointmentInput({
      clinicId,
      patientId,
      clinicDoctorId: doctorId,
      startAt: "2027-01-10T04:00:00Z",
      expectedScheduleVersion: 1,
      idempotencyKey: idemId,
      expectedConsultationFee: 500,
      bookingSource: "online" as unknown as "walk_in",
    });
    assert.equal(blockedOnlineOnStaff.ok, false);

    const sourceFilterOk = validateAppointmentDirectoryFilterInput({
      clinicId,
      bookingSource: "online",
    });
    assert.equal(sourceFilterOk.ok, true);
  });

  it("reserves /book paths in workspace slugs and validates public booking slugs and windows", () => {
    assert.ok(validateClinicSlug("book"));
    assert.ok(validateClinicSlug("booking"));
    assert.ok(validateClinicSlug("my-appointments"));
    assert.equal(isValidPublicClinicSlug("tiwari-health-care"), true);
    assert.equal(isValidPublicClinicSlug("../etc"), false);
    assert.equal(isValidPatientLinkRelation("self"), true);
    assert.equal(isValidPatientLinkRelation("uncle"), false);

    const validWin = validatePublicSlotsWindow({
      clinicToday: "2027-01-10",
      maxDays: 14,
      startDate: "2027-01-10",
      endDate: "2027-01-16",
    });
    assert.equal(validWin.ok, true);

    const pastWin = validatePublicSlotsWindow({
      clinicToday: "2027-01-10",
      maxDays: 14,
      startDate: "2027-01-09",
      endDate: "2027-01-10",
    });
    assert.equal(pastWin.ok, false);

    const over7Days = validatePublicSlotsWindow({
      clinicToday: "2027-01-10",
      maxDays: 14,
      startDate: "2027-01-10",
      endDate: "2027-01-17",
    });
    assert.equal(over7Days.ok, false);

    const beyondHorizon = validatePublicSlotsWindow({
      clinicToday: "2027-01-10",
      maxDays: 14,
      startDate: "2027-01-24",
      endDate: "2027-01-25",
    });
    assert.equal(beyondHorizon.ok, false);
  });

  it("validates clinic online settings, first-visit online booking inputs, privacy notice, and v2 key rotation", () => {
    const clinicId = "148ab189-cb18-477f-be56-5ca31ebc3770";
    const doctorId = "348ab189-cb18-477f-be56-5ca31ebc3772";
    const idemId = "448ab189-cb18-477f-be56-5ca31ebc3773";
    const userId = "548ab189-cb18-477f-be56-5ca31ebc3774";

    const okSettings = validateClinicOnlineBookingSettingsInput({
      clinicId,
      onlineBookingEnabled: true,
      minLeadMinutes: 60,
      maxDays: 14,
      maxActivePerUser: 3,
      publicBookingDisplayAddress: "Floor 2, MG Road",
      publicBookingContactPhone: "9876543210",
    });
    assert.equal(okSettings.ok, true);
    if (okSettings.ok) {
      assert.equal(okSettings.data.publicBookingContactPhone, "+919876543210");
    }

    const badSettings = validateClinicOnlineBookingSettingsInput({
      clinicId,
      onlineBookingEnabled: true,
      minLeadMinutes: 45,
      maxDays: 31,
      maxActivePerUser: 6,
      publicBookingContactPhone: "123",
    });
    assert.equal(badSettings.ok, false);

    const missingPrivacy = validateCreateOnlineAppointmentInput({
      clinicId,
      clinicDoctorId: doctorId,
      startAt: "2027-01-12T04:00:00Z",
      expectedScheduleVersion: 1,
      idempotencyKey: idemId,
      expectedConsultationFee: 500,
      patientMode: "new_patient",
      newPatient: {
        relationshipLabel: "self",
        fullName: "Aarav Mehta",
        ageMode: "none",
      },
      privacyAcknowledged: false,
    });
    assert.equal(missingPrivacy.ok, false);
    if (!missingPrivacy.ok) {
      assert.ok(missingPrivacy.fieldErrors.privacyAcknowledged);
    }

    const validOnlineNew = validateCreateOnlineAppointmentInput({
      clinicId,
      clinicDoctorId: doctorId,
      startAt: "2027-01-12T04:00:00Z",
      expectedScheduleVersion: 1,
      idempotencyKey: idemId,
      expectedConsultationFee: 500,
      patientMode: "new_patient",
      newPatient: {
        relationshipLabel: "self",
        fullName: "Aarav Mehta",
        ageMode: "none",
        phone: "9876543210",
      },
      privacyAcknowledged: true,
    });
    assert.equal(validOnlineNew.ok, true);

    let seq = 0;
    const gen = () => `online-key-${++seq}`;
    const sig1 = buildNewPatientSignature({
      relationshipLabel: "self",
      fullName: "Aarav Mehta",
      dateOfBirth: null,
      approximateBirthYear: null,
      gender: null,
      phone: "+919876543210",
      address: null,
      emergencyContactName: null,
      emergencyContactPhone: null,
      emergencyContactRelation: null,
    });
    const fp1 = {
      actorUserId: userId,
      clinicId,
      clinicDoctorId: doctorId,
      startAt: "2027-01-12T04:00:00.000Z",
      expectedScheduleVersion: 1,
      expectedConsultationFee: 500,
      patientMode: "new_patient" as const,
      patientId: null,
      privacyNoticeVersion: ONLINE_BOOKING_PRIVACY_NOTICE_VERSION,
      privacyAcknowledged: true,
      newPatientSignature: sig1,
    };

    const k1 = resolveOnlineBookingIdempotencyKey({
      previousKey: null,
      previousSelection: null,
      nextSelection: fp1,
      generateKey: gen,
    });
    const kRetry = resolveOnlineBookingIdempotencyKey({
      previousKey: k1,
      previousSelection: fp1,
      nextSelection: fp1,
      generateKey: gen,
    });
    assert.equal(kRetry, k1);

    const kChangedPhone = resolveOnlineBookingIdempotencyKey({
      previousKey: k1,
      previousSelection: fp1,
      nextSelection: {
        ...fp1,
        newPatientSignature: buildNewPatientSignature({
          relationshipLabel: "self",
          fullName: "Aarav Mehta",
          dateOfBirth: null,
          approximateBirthYear: null,
          gender: null,
          phone: "+919876500000",
          address: null,
          emergencyContactName: null,
          emergencyContactPhone: null,
          emergencyContactRelation: null,
        }),
      },
      generateKey: gen,
    });
    assert.notEqual(kChangedPhone, k1);
  });
});

describe("Phase 3.6 appointment lifecycle validation & RBAC parity", () => {
  const clinicId = "11111111-1111-4111-8111-111111111111";
  const appointmentId = "22222222-2222-4222-8222-222222222222";
  const idemId = "33333333-3333-4333-8333-333333333333";

  it("enforces owner/manager/receptionist cancel/reschedule vs doctor read-only history", () => {
    for (const role of ["owner", "manager", "receptionist"] as const) {
      assert.equal(hasClinicPermission(role, "appointments.cancel"), true);
      assert.equal(hasClinicPermission(role, "appointments.reschedule"), true);
      assert.equal(
        hasClinicPermission(role, "appointments.history.view"),
        true
      );
    }
    assert.equal(hasClinicPermission("doctor", "appointments.cancel"), false);
    assert.equal(
      hasClinicPermission("doctor", "appointments.reschedule"),
      false
    );
    assert.equal(
      hasClinicPermission("doctor", "appointments.history.view"),
      true
    );
    assert.equal(
      (PLATFORM_PERMISSIONS as readonly string[]).includes(
        "appointments.cancel"
      ),
      false
    );
    assert.equal(
      (PLATFORM_PERMISSIONS as readonly string[]).includes(
        "appointments.reschedule"
      ),
      false
    );
    assert.equal(hasPlatformPermission(true, "platform.clinics.view"), true);
  });

  it("rotates mutation idempotency keys whenever payload fields change", () => {
    const base = {
      operationType: "reschedule" as const,
      clinicId,
      appointmentId,
      expectedVersion: 1,
      reasonCode: "patient_request" as const,
      newStartAt: "2027-02-01T05:00:00.000Z",
      expectedScheduleVersion: 2,
      expectedConsultationFee: 500,
      expectedDurationMinutes: 15,
    };

    const first = resolveAppointmentMutationIdempotencyKey({
      currentKey: null,
      previousSignature: null,
      next: base,
    });
    const retry = resolveAppointmentMutationIdempotencyKey({
      currentKey: first.key,
      previousSignature: first.signature,
      next: base,
    });
    assert.equal(retry.key, first.key);

    const changedFee = resolveAppointmentMutationIdempotencyKey({
      currentKey: first.key,
      previousSignature: first.signature,
      next: { ...base, expectedConsultationFee: 600 },
    });
    assert.notEqual(changedFee.key, first.key);

    const changedReason = resolveAppointmentMutationIdempotencyKey({
      currentKey: first.key,
      previousSignature: first.signature,
      next: { ...base, reasonCode: "patient_schedule_conflict" },
    });
    assert.notEqual(changedReason.key, first.key);
  });

  it("validates staff vs patient-self-service cancellation and reschedule inputs", () => {
    assert.equal(
      validateCancelAppointmentInput(
        {
          clinicId,
          appointmentId,
          reasonCode: "doctor_unavailable",
          expectedVersion: 1,
          idempotencyKey: idemId,
        },
        { patientSelfServiceOnly: true }
      ).ok,
      false
    );

    assert.equal(
      validateCancelAppointmentInput({
        clinicId,
        appointmentId,
        reasonCode: "doctor_unavailable",
        expectedVersion: 1,
        idempotencyKey: idemId,
      }).ok,
      true
    );

    assert.equal(
      validateRescheduleAppointmentInput({
        clinicId,
        appointmentId,
        newStartAt: "2027-02-01T05:00:00Z",
        expectedScheduleVersion: 1,
        expectedConsultationFee: 500,
        expectedDurationMinutes: 25,
        reasonCode: "patient_request",
        expectedVersion: 1,
        idempotencyKey: idemId,
      }).ok,
      false
    );

    assert.equal(
      validateRescheduleAppointmentInput(
        {
          clinicId,
          appointmentId,
          newStartAt: "2027-02-01T05:00:00Z",
          expectedScheduleVersion: 1,
          expectedConsultationFee: 500,
          expectedDurationMinutes: 15,
          reasonCode: "patient_schedule_conflict",
          expectedVersion: 1,
          idempotencyKey: idemId,
        },
        { patientSelfServiceOnly: true }
      ).ok,
      true
    );

    for (const code of ALL_APPOINTMENT_CHANGE_REASON_CODES) {
      assert.ok(getAppointmentChangeReasonLabel(code).length > 3);
    }
  });

  it("validates clinic self-service policy bounds", () => {
    assert.equal(
      validateUpdateClinicAppointmentPoliciesInput({
        clinicId,
        allowPatientSelfCancellation: true,
        allowPatientSelfRescheduling: true,
        patientCancellationCutoffMinutes: 120,
        patientRescheduleCutoffMinutes: 0,
        maxPatientReschedulesPerAppointment: 2,
        expectedPolicyVersion: 1,
      }).ok,
      true
    );

    assert.equal(
      validateUpdateClinicAppointmentPoliciesInput({
        clinicId,
        allowPatientSelfCancellation: true,
        allowPatientSelfRescheduling: true,
        patientCancellationCutoffMinutes: 45,
        patientRescheduleCutoffMinutes: 120,
        maxPatientReschedulesPerAppointment: 2,
        expectedPolicyVersion: 1,
      }).ok,
      false
    );

    assert.equal(
      validateUpdateClinicAppointmentPoliciesInput({
        clinicId,
        allowPatientSelfCancellation: true,
        allowPatientSelfRescheduling: true,
        patientCancellationCutoffMinutes: 120,
        patientRescheduleCutoffMinutes: 120,
        maxPatientReschedulesPerAppointment: 6,
        expectedPolicyVersion: 1,
      }).ok,
      false
    );
  });

  it("evaluates pre-start cutoffs, separated counters, and status eligibility accurately", () => {
    const startAt = "2027-02-10T10:00:00.000Z";
    const startMs = Date.parse(startAt);

    // At exact start with 0-min cutoff -> strictly blocked (start_at > now)
    const atStart = evaluatePatientSelfServiceEligibility({
      status: "scheduled",
      startAtIso: startAt,
      nowMs: startMs,
      allowPatientSelfCancellation: true,
      allowPatientSelfRescheduling: true,
      patientCancellationCutoffMinutes: 0,
      patientRescheduleCutoffMinutes: 0,
      maxPatientReschedulesPerAppointment: 2,
      patientRescheduleCount: 0,
      rescheduleCount: 0,
      clinicOnlineBookingEnabled: true,
      doctorOnlineBookingEnabled: true,
      doctorStatus: "active",
      doctorMemberStatus: "active",
      patientStatus: "active",
    });
    assert.equal(atStart.canCancel, false);
    assert.equal(atStart.canReschedule, false);

    // 5 staff reschedules, 0 patient reschedules -> patient retains 2/2 reschedules
    const staffOnlyRescheduled = evaluatePatientSelfServiceEligibility({
      status: "scheduled",
      startAtIso: startAt,
      nowMs: startMs - 4 * 60 * 60_000,
      allowPatientSelfCancellation: true,
      allowPatientSelfRescheduling: true,
      patientCancellationCutoffMinutes: 120,
      patientRescheduleCutoffMinutes: 120,
      maxPatientReschedulesPerAppointment: 2,
      patientRescheduleCount: 0,
      rescheduleCount: 5,
      clinicOnlineBookingEnabled: true,
      doctorOnlineBookingEnabled: true,
      doctorStatus: "active",
      doctorMemberStatus: "active",
      patientStatus: "active",
    });
    assert.equal(staffOnlyRescheduled.canReschedule, true);
    assert.equal(staffOnlyRescheduled.reschedulesRemaining, 2);

    // Max patient reschedules hit -> cancel still allowed, reschedule blocked
    const limitReached = evaluatePatientSelfServiceEligibility({
      status: "scheduled",
      startAtIso: startAt,
      nowMs: startMs - 4 * 60 * 60_000,
      allowPatientSelfCancellation: true,
      allowPatientSelfRescheduling: true,
      patientCancellationCutoffMinutes: 120,
      patientRescheduleCutoffMinutes: 120,
      maxPatientReschedulesPerAppointment: 2,
      patientRescheduleCount: 2,
      rescheduleCount: 2,
      clinicOnlineBookingEnabled: true,
      doctorOnlineBookingEnabled: true,
      doctorStatus: "active",
      doctorMemberStatus: "active",
      patientStatus: "active",
    });
    assert.equal(limitReached.canCancel, true);
    assert.equal(limitReached.canReschedule, false);

    // Archived patient & paused online booking -> cancel still allowed, reschedule blocked
    const archivedPatient = evaluatePatientSelfServiceEligibility({
      status: "scheduled",
      startAtIso: startAt,
      nowMs: startMs - 4 * 60 * 60_000,
      allowPatientSelfCancellation: true,
      allowPatientSelfRescheduling: true,
      patientCancellationCutoffMinutes: 120,
      patientRescheduleCutoffMinutes: 120,
      maxPatientReschedulesPerAppointment: 2,
      patientRescheduleCount: 0,
      rescheduleCount: 0,
      clinicOnlineBookingEnabled: false,
      doctorOnlineBookingEnabled: false,
      doctorStatus: "inactive",
      doctorMemberStatus: "active",
      patientStatus: "archived",
    });
    assert.equal(archivedPatient.canCancel, true);
    assert.equal(archivedPatient.canReschedule, false);

    // Identical signature preserves idempotency key across ambiguous transport errors;
    // changing slot, reason, fee, or version rotates to a fresh key
    const first = resolveAppointmentMutationIdempotencyKey({
      currentKey: null,
      previousSignature: null,
      next: {
        operationType: "reschedule",
        clinicId,
        appointmentId,
        expectedVersion: 1,
        reasonCode: "patient_request",
        newStartAt: "2027-02-10T10:30:00.000Z",
        expectedScheduleVersion: 3,
        expectedConsultationFee: 500,
        expectedDurationMinutes: 15,
      },
    });
    const unchangedRetry = resolveAppointmentMutationIdempotencyKey({
      currentKey: first.key,
      previousSignature: first.signature,
      next: {
        operationType: "reschedule",
        clinicId,
        appointmentId,
        expectedVersion: 1,
        reasonCode: "patient_request",
        newStartAt: "2027-02-10T10:30:00.000Z",
        expectedScheduleVersion: 3,
        expectedConsultationFee: 500,
        expectedDurationMinutes: 15,
      },
    });
    assert.equal(unchangedRetry.key, first.key);

    const changedSlotAfterAmbiguousDrop = resolveAppointmentMutationIdempotencyKey({
      currentKey: first.key,
      previousSignature: first.signature,
      next: {
        operationType: "reschedule",
        clinicId,
        appointmentId,
        expectedVersion: 1,
        reasonCode: "patient_request",
        newStartAt: "2027-02-10T11:00:00.000Z",
        expectedScheduleVersion: 3,
        expectedConsultationFee: 500,
        expectedDurationMinutes: 15,
      },
    });
    assert.notEqual(changedSlotAfterAmbiguousDrop.key, first.key);
  });
});

describe("Phase 3.7 clinical consultation validation, vitals, Rx & RBAC", () => {
  const clinicId = "11111111-1111-4111-8111-111111111111";
  const visitId = "22222222-2222-4222-8222-222222222222";
  const appointmentId = "33333333-3333-4333-8333-333333333333";
  const idemId = "44444444-4444-4444-8444-444444444444";

  it("enforces practitioner association for clinical capabilities and blocks non-clinical roles", () => {
    assert.equal(hasPractitionerClinicalCapability("doctor", true, "visits.start"), true);
    assert.equal(hasPractitionerClinicalCapability("owner", true, "visits.finalize"), true);
    assert.equal(hasPractitionerClinicalCapability("owner", true, "visits.amend"), true);

    // Owner without active clinic_doctors association has zero clinical capability
    assert.equal(hasPractitionerClinicalCapability("owner", false, "visits.start"), false);
    assert.equal(hasPractitionerClinicalCapability("owner", false, "visits.view_care_history"), false);

    // Receptionist, manager, and suspended practitioners receive zero clinical access
    assert.equal(hasPractitionerClinicalCapability("receptionist", true, "visits.vitals.record"), false);
    assert.equal(hasPractitionerClinicalCapability("receptionist", false, "visits.vitals.record"), false);
    assert.equal(hasPractitionerClinicalCapability("manager", false, "visits.view_care_history"), false);
    assert.equal(hasPractitionerClinicalCapability("doctor", false, "visits.start"), false);
    assert.equal((PLATFORM_PERMISSIONS as readonly string[]).includes("visits.view_care_history"), false);
  });

  it("validates consultation start and finalization inputs", () => {
    assert.equal(
      validateStartPatientVisitInput({
        clinicId,
        appointmentId,
        expectedAppointmentVersion: 1,
        idempotencyKey: idemId,
      }).ok,
      true
    );

    assert.equal(
      validateStartPatientVisitInput({
        clinicId,
        appointmentId,
        expectedAppointmentVersion: 0,
        idempotencyKey: idemId,
      }).ok,
      false
    );

    assert.equal(
      validateFinalizeVisitInput({
        clinicId,
        visitId,
        expectedVisitVersion: 1,
        expectedAppointmentVersion: 2,
        confirmFinalize: false,
        idempotencyKey: idemId,
      }).ok,
      false
    );

    assert.equal(
      validateFinalizeVisitInput({
        clinicId,
        visitId,
        expectedVisitVersion: 1,
        expectedAppointmentVersion: 1,
        confirmFinalize: true,
        idempotencyKey: idemId,
      }).ok,
      false
    );

    assert.equal(
      validateFinalizeVisitInput({
        clinicId,
        visitId,
        expectedVisitVersion: 2,
        expectedAppointmentVersion: 2,
        confirmFinalize: true,
        idempotencyKey: idemId,
      }).ok,
      true
    );
  });

  it("validates wide vital sign plausibility bounds, BP ordering, BMI, and void reasons", () => {
    // Accepts severely abnormal yet plausible measurements (hypertensive crisis, high fever)
    const abnormalOk = validateSaveVisitVitalsInput({
      clinicId,
      visitId,
      expectedVersion: 1,
      idempotencyKey: idemId,
      mode: "record",
      bpSystolicMmhg: 220,
      bpDiastolicMmhg: 130,
      pulseBpm: 145,
      temperatureC: 40.6,
      spo2Pct: 86,
      weightKg: 70,
      heightCm: 175,
    });
    assert.equal(abnormalOk.ok, true);
    assert.equal(computeBmiPreview(70, 175), 22.86);

    // Rejects diastolic >= systolic or impossible values
    const invertedBp = validateSaveVisitVitalsInput({
      clinicId,
      visitId,
      expectedVersion: 1,
      idempotencyKey: idemId,
      mode: "record",
      bpSystolicMmhg: 110,
      bpDiastolicMmhg: 120,
    });
    assert.equal(invertedBp.ok, false);

    const badTemp = validateSaveVisitVitalsInput({
      clinicId,
      visitId,
      expectedVersion: 1,
      idempotencyKey: idemId,
      mode: "record",
      temperatureC: 55.2,
    });
    assert.equal(badTemp.ok, false);

    const emptyVitals = validateSaveVisitVitalsInput({
      clinicId,
      visitId,
      expectedVersion: 1,
      idempotencyKey: idemId,
      mode: "record",
    });
    assert.equal(emptyVitals.ok, false);

    const validVoid = validateSaveVisitVitalsInput({
      clinicId,
      visitId,
      expectedVersion: 2,
      idempotencyKey: idemId,
      mode: "void",
      voidVitalId: appointmentId,
      voidReason: "Incorrect patient cuff size used",
    });
    assert.equal(validVoid.ok, true);
  });

  it("validates consultation draft sections, single primary diagnosis, Rx routes & follow-up date", () => {
    assert.ok(CLINICAL_BLOOD_GROUPS.includes("O+"));
    assert.ok(CLINICAL_MEDICATION_ROUTES.includes("oral"));

    const validDraft = validateUpdateVisitDraftInput({
      clinicId,
      visitId,
      expectedVersion: 1,
      idempotencyKey: idemId,
      visitDate: "2026-12-31",
      chiefComplaints: "Persistent dry cough for 4 days",
      confirmedAllergies: "NKDA",
      bloodGroup: "O+",
      recommendedFollowUpDate: "2027-01-05",
      diagnoses: [
        {
          diagnosisType: "primary",
          certainty: "provisional",
          diagnosisText: "Acute viral bronchitis",
        },
        {
          diagnosisType: "secondary",
          certainty: "confirmed",
          diagnosisText: "Essential hypertension",
        },
      ],
      prescriptionItems: [
        {
          medicineName: "Paracetamol",
          strength: "500 mg",
          dosage: "1 tablet",
          route: "oral",
          frequency: "SOS fever",
          durationText: "3 days",
          durationDays: 3,
          quantityText: "6 tablets",
        },
      ],
      investigations: [
        {
          category: "laboratory",
          testName: "Complete Blood Count (CBC)",
          urgency: "routine",
        },
      ],
    });
    assert.equal(validDraft.ok, true);

    // Rejects two primary diagnoses
    const twoPrimary = validateUpdateVisitDraftInput({
      clinicId,
      visitId,
      expectedVersion: 1,
      idempotencyKey: idemId,
      diagnoses: [
        {
          diagnosisType: "primary",
          certainty: "provisional",
          diagnosisText: "Condition A",
        },
        {
          diagnosisType: "primary",
          certainty: "confirmed",
          diagnosisText: "Condition B",
        },
      ],
      prescriptionItems: [],
      investigations: [],
    });
    assert.equal(twoPrimary.ok, false);

    // Rejects follow-up date before visit date
    const pastFollowUp = validateUpdateVisitDraftInput({
      clinicId,
      visitId,
      expectedVersion: 1,
      idempotencyKey: idemId,
      visitDate: "2026-12-31",
      recommendedFollowUpDate: "2026-12-30",
      diagnoses: [],
      prescriptionItems: [],
      investigations: [],
    });
    assert.equal(pastFollowUp.ok, false);
  });

  it("validates clinical amendment payloads & rotation semantics", () => {
    const noteAmend = validateAmendVisitInput({
      clinicId,
      visitId,
      expectedVisitVersion: 2,
      idempotencyKey: idemId,
      targetSection: "diagnosis",
      correctionType: "clarification",
      reasonText: "Follow-up lab report confirmed culture sensitivity",
      amendmentText: "Confirmed diagnosis narrowed from provisional assessment.",
    });
    assert.equal(noteAmend.ok, true);
    assert.ok(getAmendmentSectionLabel("prescription").length > 3);
    assert.ok(getAmendmentCorrectionTypeLabel("prescription_revision").length > 3);

    // Replacement prescription without items must fail
    const badRxAmend = validateAmendVisitInput({
      clinicId,
      visitId,
      expectedVisitVersion: 2,
      idempotencyKey: idemId,
      targetSection: "prescription",
      correctionType: "prescription_revision",
      reasonText: "Switched antibiotic class",
      amendmentText: "Replaced drug regimen.",
      replacementItems: [],
    });
    assert.equal(badRxAmend.ok, false);

    // Prescription revision targeting non-prescription section fails
    const mismatchSection = validateAmendVisitInput({
      clinicId,
      visitId,
      expectedVisitVersion: 2,
      idempotencyKey: idemId,
      targetSection: "vitals",
      correctionType: "prescription_revision",
      reasonText: "Switched antibiotic",
      amendmentText: "Replaced Rx",
      replacementItems: [
        {
          medicineName: "Azithromycin",
          dosage: "1 tab",
          route: "oral",
          frequency: "1-0-0",
          durationText: "3 days",
        },
      ],
    });
    assert.equal(mismatchSection.ok, false);

    // Idempotency key rotates only on payload change
    const gen = (() => {
      let n = 0;
      return () => `00000000-0000-4000-8000-00000000000${++n}`;
    })();
    const k1 = resolveVisitMutationIdempotencyKey({
      previousKey: null,
      previousSignature: null,
      nextSignatureObj: { visitId, expectedVersion: 1, text: "A" },
      generateKey: gen,
    });
    const kRetry = resolveVisitMutationIdempotencyKey({
      previousKey: k1.key,
      previousSignature: k1.signature,
      nextSignatureObj: { visitId, expectedVersion: 1, text: "A" },
      generateKey: gen,
    });
    assert.equal(kRetry.key, k1.key);
    const kChanged = resolveVisitMutationIdempotencyKey({
      previousKey: k1.key,
      previousSignature: k1.signature,
      nextSignatureObj: { visitId, expectedVersion: 1, text: "B" },
      generateKey: gen,
    });
    assert.notEqual(kChanged.key, k1.key);

    // Dashboard href helper preserves existing query params & avoids double '?'
    assert.equal(
      buildDashboardHref(
        `/dashboard/visits/${visitId}/prescription?prescriptionId=${clinicId}`,
        clinicId
      ),
      `/dashboard/visits/${visitId}/prescription?prescriptionId=${clinicId}&clinic=${clinicId}`
    );
    assert.equal(
      buildDashboardHref(
        `/dashboard/visits/${visitId}/prescription?prescriptionId=abc&clinic=old#rx`,
        clinicId
      ),
      `/dashboard/visits/${visitId}/prescription?prescriptionId=abc&clinic=${clinicId}#rx`
    );
  });

  it("enforces fail-closed clinical launch gate visibility and FEATURE_DISABLED envelope parsing", () => {
    const deniedPractitioner = evaluateClinicalFeatureVisibility({
      hasPractitionerCapability: false,
      clinicalConsultationsEnabled: true,
    });
    assert.deepEqual(deniedPractitioner, {
      accessMode: "denied",
      allowClinicalFetch: false,
      showDisabledNotice: false,
    });

    const disabledGateForDoctor = evaluateClinicalFeatureVisibility({
      hasPractitionerCapability: true,
      clinicalConsultationsEnabled: false,
    });
    assert.deepEqual(disabledGateForDoctor, {
      accessMode: "feature_disabled",
      allowClinicalFetch: false,
      showDisabledNotice: true,
    });

    const deniedWhileDisabled = evaluateClinicalFeatureVisibility({
      hasPractitionerCapability: false,
      clinicalConsultationsEnabled: false,
    });
    assert.deepEqual(deniedWhileDisabled, {
      accessMode: "denied",
      allowClinicalFetch: false,
      showDisabledNotice: false,
    });

    const enabledForDoctor = evaluateClinicalFeatureVisibility({
      hasPractitionerCapability: true,
      clinicalConsultationsEnabled: true,
    });
    assert.deepEqual(enabledForDoctor, {
      accessMode: "enabled",
      allowClinicalFetch: true,
      showDisabledNotice: false,
    });

    const parsedJsonbGateError = parseRpcEnvelope(
      {
        ok: false,
        status: 403,
        code: "FEATURE_DISABLED",
        message: "Clinical consultation features are not currently enabled for this clinic.",
      },
      null
    );
    assert.equal(parsedJsonbGateError.ok, false);
    if (!parsedJsonbGateError.ok) {
      assert.equal(parsedJsonbGateError.status, 403);
      assert.equal(parsedJsonbGateError.code, "FEATURE_DISABLED");
    }

    const parsedPgrstGateError = parseRpcEnvelope(null, {
      code: "FEATURE_DISABLED",
      message: "Clinical consultation features are not currently enabled for this clinic.",
      details: null,
    });
    assert.equal(parsedPgrstGateError.ok, false);
    if (!parsedPgrstGateError.ok) {
      assert.equal(parsedPgrstGateError.code, "FEATURE_DISABLED");
      assert.equal(
        parsedPgrstGateError.message,
        "Clinical consultation features are not currently enabled for this clinic."
      );
    }
  });
});

describe("Phase 3.8 cross-module integration guards", () => {
  it("distinguishes vitals-only refreshes from concurrent clinical draft edits", () => {
    const visitA = "11111111-1111-4111-8111-111111111111";
    const visitB = "22222222-2222-4222-8222-222222222222";
    const serverDraftV1 = JSON.stringify({
      chiefComplaints: "Initial complaint",
      clinicalAssessment: "Initial assessment",
    });
    const serverDraftV2EditedElsewhere = JSON.stringify({
      chiefComplaints: "Initial complaint",
      clinicalAssessment: "Updated assessment by Session B",
    });

    // 1. Vitals-only refresh (draft JSON unchanged on server): preserves dirty edits AND advances version safely
    assert.deepEqual(
      evaluateConsultationRefreshSync({
        prevIdentityKey: `${visitA}:draft`,
        nextIdentityKey: `${visitA}:draft`,
        prevBundleKey: `${visitA}:1:draft:2026-12-31T10:00:00Z:2`,
        nextBundleKey: `${visitA}:2:draft:2026-12-31T10:01:00Z:2`,
        prevSavedDraftSerialized: serverDraftV1,
        nextServerDraftSerialized: serverDraftV1,
        isDirty: true,
        forceReload: false,
      }),
      {
        identityChanged: false,
        bundleChanged: true,
        serverDraftChanged: false,
        conflictDetected: false,
        finalizedElsewhereWithUnsavedEdits: false,
        shouldResetDraftForm: false,
        shouldAdvanceVisitVersion: true,
      }
    );

    // 2. Concurrent clinical draft change in Session B while Session A has unsaved edits:
    //    MUST preserve Session A's dirty edits, MUST NOT advance local visitVersion, and MUST raise conflict!
    assert.deepEqual(
      evaluateConsultationRefreshSync({
        prevIdentityKey: `${visitA}:draft`,
        nextIdentityKey: `${visitA}:draft`,
        prevBundleKey: `${visitA}:1:draft:2026-12-31T10:00:00Z:2`,
        nextBundleKey: `${visitA}:2:draft:2026-12-31T10:01:00Z:2`,
        prevSavedDraftSerialized: serverDraftV1,
        nextServerDraftSerialized: serverDraftV2EditedElsewhere,
        isDirty: true,
        forceReload: false,
      }),
      {
        identityChanged: false,
        bundleChanged: true,
        serverDraftChanged: true,
        conflictDetected: true,
        finalizedElsewhereWithUnsavedEdits: false,
        shouldResetDraftForm: false,
        shouldAdvanceVisitVersion: false,
      }
    );

    // 3. Clean form syncs normally when server clinical draft advances
    assert.deepEqual(
      evaluateConsultationRefreshSync({
        prevIdentityKey: `${visitA}:draft`,
        nextIdentityKey: `${visitA}:draft`,
        prevBundleKey: `${visitA}:1:draft:2026-12-31T10:00:00Z:2`,
        nextBundleKey: `${visitA}:2:draft:2026-12-31T10:01:00Z:2`,
        prevSavedDraftSerialized: serverDraftV1,
        nextServerDraftSerialized: serverDraftV2EditedElsewhere,
        isDirty: false,
        forceReload: false,
      }),
      {
        identityChanged: false,
        bundleChanged: true,
        serverDraftChanged: true,
        conflictDetected: false,
        finalizedElsewhereWithUnsavedEdits: false,
        shouldResetDraftForm: true,
        shouldAdvanceVisitVersion: true,
      }
    );

    // 4. Explicit "Reload Server Version" clears conflict and adopts Session B's server snapshot
    assert.deepEqual(
      evaluateConsultationRefreshSync({
        prevIdentityKey: `${visitA}:draft`,
        nextIdentityKey: `${visitA}:draft`,
        prevBundleKey: `${visitA}:1:draft:2026-12-31T10:00:00Z:2`,
        nextBundleKey: `${visitA}:2:draft:2026-12-31T10:01:00Z:2`,
        prevSavedDraftSerialized: serverDraftV1,
        nextServerDraftSerialized: serverDraftV2EditedElsewhere,
        isDirty: true,
        forceReload: true,
      }),
      {
        identityChanged: false,
        bundleChanged: true,
        serverDraftChanged: true,
        conflictDetected: false,
        finalizedElsewhereWithUnsavedEdits: false,
        shouldResetDraftForm: true,
        shouldAdvanceVisitVersion: true,
      }
    );

    // 5. Remote finalization while Session A has unsaved edits resets to locked state and flags remote lock
    assert.deepEqual(
      evaluateConsultationRefreshSync({
        prevIdentityKey: `${visitA}:draft`,
        nextIdentityKey: `${visitA}:finalized`,
        prevBundleKey: `${visitA}:2:draft:2026-12-31T10:01:00Z:2`,
        nextBundleKey: `${visitA}:3:finalized:2026-12-31T10:05:00Z:3`,
        prevSavedDraftSerialized: serverDraftV1,
        nextServerDraftSerialized: serverDraftV2EditedElsewhere,
        isDirty: true,
        forceReload: false,
      }),
      {
        identityChanged: true,
        bundleChanged: true,
        serverDraftChanged: true,
        conflictDetected: false,
        finalizedElsewhereWithUnsavedEdits: true,
        shouldResetDraftForm: true,
        shouldAdvanceVisitVersion: true,
      }
    );

    // 6. Visit switch clears previous draft state cleanly without flagging same-visit finalization
    assert.deepEqual(
      evaluateConsultationRefreshSync({
        prevIdentityKey: `${visitA}:draft`,
        nextIdentityKey: `${visitB}:draft`,
        prevBundleKey: `${visitA}:1:draft:2026-12-31T10:00:00Z:2`,
        nextBundleKey: `${visitB}:1:draft:2026-12-31T10:05:00Z:1`,
        prevSavedDraftSerialized: serverDraftV1,
        nextServerDraftSerialized: serverDraftV2EditedElsewhere,
        isDirty: true,
        forceReload: false,
      }),
      {
        identityChanged: true,
        bundleChanged: true,
        serverDraftChanged: true,
        conflictDetected: false,
        finalizedElsewhereWithUnsavedEdits: false,
        shouldResetDraftForm: true,
        shouldAdvanceVisitVersion: true,
      }
    );
  });

  it("parses PGRST JSON auth/permission codes consistently without HTTP status reliance", () => {
    const unauth = parseRpcEnvelope(null, {
      code: "UNAUTHENTICATED",
      message: "Your session has expired.",
      details: null,
    });
    assert.equal(unauth.ok, false);
    if (!unauth.ok) {
      assert.equal(unauth.code, "UNAUTHENTICATED");
      assert.equal(unauth.status, undefined);
    }

    const forbidden = parseRpcEnvelope(null, {
      code: "FORBIDDEN",
      message: "Clinical history requires an active care relationship.",
      details: null,
    });
    assert.equal(forbidden.ok, false);
    if (!forbidden.ok) {
      assert.equal(forbidden.code, "FORBIDDEN");
      assert.equal(forbidden.status, undefined);
    }
  });

  it("enforces cross-module role isolation across scheduling, reception, practitioner, and platform roles", () => {
    assert.equal(hasClinicPermission("owner", "appointments.reschedule"), true);
    assert.equal(hasClinicPermission("manager", "appointments.reschedule"), true);
    assert.equal(hasClinicPermission("receptionist", "appointments.reschedule"), true);
    assert.equal(hasClinicPermission("doctor", "appointments.reschedule"), false);

    assert.equal(hasClinicPermission("receptionist", "visits.vitals.record"), false);
    assert.equal(hasClinicPermission("receptionist", "visits.start"), false);
    assert.equal(hasClinicPermission("owner", "visits.start"), false);

    assert.equal(hasPractitionerClinicalCapability("owner", true, "visits.start"), true);
    assert.equal(hasPractitionerClinicalCapability("owner", false, "visits.start"), false);
    assert.equal(hasPractitionerClinicalCapability("doctor", true, "visits.start"), true);
    assert.equal(hasPractitionerClinicalCapability("doctor", false, "visits.start"), false);
    assert.equal(hasPractitionerClinicalCapability("manager", true, "visits.start"), false);
    assert.equal(hasPractitionerClinicalCapability("receptionist", true, "visits.start"), false);

    assert.equal(hasPlatformPermission(true, "platform.audit.view"), true);
    assert.equal(hasPlatformPermission(false, "platform.audit.view"), false);
    assert.equal(PLATFORM_PERMISSIONS.includes("clinics.manage" as never), false);
    assert.equal(isPractitionerEligibleRole("owner"), true);
    assert.equal(isPractitionerEligibleRole("doctor"), true);
    assert.equal(isPractitionerEligibleRole("manager"), false);
    assert.equal(isPractitionerEligibleRole("receptionist"), false);
  });
});

describe("Phase 4.1 queue permissions, validation, and lifecycle eligibility", () => {
  it("enforces fine-grained queue permissions across clinic roles", () => {
    assert.equal(hasClinicPermission("owner", "queues.view"), true);
    assert.equal(hasClinicPermission("owner", "queues.checkin"), true);
    assert.equal(hasClinicPermission("owner", "queues.settings.manage"), true);
    assert.equal(hasClinicPermission("owner", "queues.stale.close"), true);
    assert.equal(hasClinicPermission("manager", "queues.settings.manage"), true);
    assert.equal(hasClinicPermission("manager", "queues.stale.close"), true);

    assert.equal(hasClinicPermission("receptionist", "queues.view"), true);
    assert.equal(hasClinicPermission("receptionist", "queues.checkin"), true);
    assert.equal(hasClinicPermission("receptionist", "queues.undo_checkin"), true);
    assert.equal(hasClinicPermission("receptionist", "queues.no_show"), true);
    assert.equal(hasClinicPermission("receptionist", "queues.slip.print"), true);
    assert.equal(hasClinicPermission("receptionist", "queues.settings.manage"), false);
    assert.equal(hasClinicPermission("receptionist", "queues.stale.close"), false);

    assert.equal(hasClinicPermission("doctor", "queues.view_own"), true);
    assert.equal(hasClinicPermission("doctor", "queues.view"), false);
    assert.equal(hasClinicPermission("doctor", "queues.checkin"), false);
    assert.equal(hasClinicPermission("doctor", "queues.undo_checkin"), false);
    assert.equal(hasClinicPermission("doctor", "queues.no_show"), false);
    assert.equal(hasClinicPermission("doctor", "queues.slip.print"), false);
    assert.equal(hasClinicPermission("doctor", "queues.settings.manage"), false);

    assert.deepEqual(
      evaluateQueueFeatureVisibility({
        hasQueuePermission: false,
        queueOperationsEnabled: true,
      }),
      { accessMode: "denied" }
    );
    assert.deepEqual(
      evaluateQueueFeatureVisibility({
        hasQueuePermission: true,
        queueOperationsEnabled: false,
      }),
      { accessMode: "feature_disabled" }
    );
    assert.deepEqual(
      evaluateQueueFeatureVisibility({
        hasQueuePermission: true,
        queueOperationsEnabled: true,
      }),
      { accessMode: "authorized" }
    );
  });

  it("validates check-in, token actions, no-show, stale closure, and queue settings", () => {
    const clinicId = "148ab189-cb18-477f-be56-5ca31ebc3770";
    const apptId = "248ab189-cb18-477f-be56-5ca31ebc3771";
    const tokenId = "348ab189-cb18-477f-be56-5ca31ebc3772";
    const queueId = "448ab189-cb18-477f-be56-5ca31ebc3773";
    const idemKey = "548ab189-cb18-477f-be56-5ca31ebc3774";

    assert.equal(
      validateCheckInAppointmentInput({
        clinicId,
        appointmentId: apptId,
        expectedAppointmentVersion: 1,
        idempotencyKey: idemKey,
      }).ok,
      true
    );
    assert.equal(
      validateCheckInAppointmentInput({
        clinicId,
        appointmentId: apptId,
        expectedAppointmentVersion: 0,
        idempotencyKey: idemKey,
      }).ok,
      false
    );

    assert.equal(
      validateTokenActionInput({
        clinicId,
        queueTokenId: tokenId,
        expectedTokenVersion: 1,
        idempotencyKey: idemKey,
      }).ok,
      true
    );
    assert.equal(
      validateMarkAppointmentNoShowInput({
        clinicId,
        appointmentId: apptId,
        expectedVersion: 1,
        idempotencyKey: idemKey,
      }).ok,
      true
    );
    assert.equal(
      validateCloseStaleTokensInput({
        clinicId,
        queueId,
        idempotencyKey: idemKey,
      }).ok,
      true
    );

    const badSettings = validateUpdateClinicQueueSettingsInput({
      clinicId,
      queueId,
      displayName: "A",
      roomLabel: "R".repeat(45),
      isAcceptingCheckins: true,
      isActive: true,
      expectedConfigVersion: 1,
    });
    assert.equal(badSettings.ok, false);

    const okSettings = validateUpdateClinicQueueSettingsInput({
      clinicId,
      queueId,
      displayName: "  Dr. Meera OPD Queue  ",
      roomLabel: "  Room 2 ",
      isAcceptingCheckins: true,
      isActive: true,
      expectedConfigVersion: 2,
    });
    assert.equal(okSettings.ok, true);
    if (okSettings.ok) {
      assert.equal(okSettings.data.displayName, "Dr. Meera OPD Queue");
      assert.equal(okSettings.data.roomLabel, "Room 2");
    }

    let seq = 1;
    const nextUuid = () => `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
    const first = resolveQueueMutationIdempotencyKey({
      previousKey: null,
      previousSignature: null,
      nextSignatureObj: { op: "check_in", appointmentId: apptId, v: 1 },
      generateKey: nextUuid,
    });
    const retry = resolveQueueMutationIdempotencyKey({
      previousKey: first.key,
      previousSignature: first.signature,
      nextSignatureObj: { op: "check_in", appointmentId: apptId, v: 1 },
      generateKey: nextUuid,
    });
    const bumped = resolveQueueMutationIdempotencyKey({
      previousKey: retry.key,
      previousSignature: retry.signature,
      nextSignatureObj: { op: "check_in", appointmentId: apptId, v: 2 },
      generateKey: nextUuid,
    });
    assert.equal(retry.rotated, false);
    assert.equal(retry.key, first.key);
    assert.equal(bumped.rotated, true);
    assert.notEqual(bumped.key, first.key);
  });

  it("disables patient online cancellation and rescheduling once checked_in", () => {
    const base = {
      startAtIso: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      nowMs: Date.now(),
      rescheduleCount: 0,
      patientRescheduleCount: 0,
      patientStatus: "active",
      doctorStatus: "active",
      doctorMemberStatus: "active",
      doctorOnlineBookingEnabled: true,
      clinicOnlineBookingEnabled: true,
      allowPatientSelfCancellation: true,
      allowPatientSelfRescheduling: true,
      patientCancellationCutoffMinutes: 120,
      patientRescheduleCutoffMinutes: 120,
      maxPatientReschedulesPerAppointment: 2,
    };

    const checkedInEligibility = evaluatePatientSelfServiceEligibility({
      ...base,
      status: "checked_in",
    });
    assert.equal(checkedInEligibility.canCancel, false);
    assert.equal(checkedInEligibility.canReschedule, false);
    assert.ok(checkedInEligibility.cancelBlockReason?.includes("checked in"));

    const noShowEligibility = evaluatePatientSelfServiceEligibility({
      ...base,
      status: "no_show",
    });
    assert.equal(noShowEligibility.canCancel, false);
    assert.equal(noShowEligibility.canReschedule, false);

    assert.equal(getAppointmentStatusLabel("checked_in"), "Checked In");
    assert.equal(getAppointmentStatusLabel("no_show"), "No Show");
    assert.equal(getQueueTokenStatusLabel("in_consultation"), "In Consultation");
    assert.equal(getQueueTokenStatusTone("waiting"), "info");
    assert.equal(getQueueTokenStatusTone("completed"), "success");
    assert.equal(getQueueTokenStatusTone("no_show"), "error");
  });

  it("enforces offline-reserved origin_device_id rejection, bounded queue pagination, and slip layout limits", () => {
    const clinicId = "11111111-1111-4111-8111-111111111111";
    const apptId = "22222222-2222-4222-8222-222222222222";
    const idemKey = "33333333-3333-4333-8333-333333333333";
    const devId = "44444444-4444-4444-8444-444444444444";

    const rejectedDevice = validateCheckInAppointmentInput({
      clinicId,
      appointmentId: apptId,
      expectedAppointmentVersion: 1,
      idempotencyKey: idemKey,
      originDeviceId: devId,
    });
    assert.equal(rejectedDevice.ok, false);

    const acceptedCorrelation = validateCheckInAppointmentInput({
      clinicId,
      appointmentId: apptId,
      expectedAppointmentVersion: 1,
      idempotencyKey: idemKey,
      originDeviceId: null,
      clientReferenceId: devId,
    });
    assert.equal(acceptedCorrelation.ok, true);
    if (acceptedCorrelation.ok) {
      assert.equal(acceptedCorrelation.data.originDeviceId, null);
      assert.equal(acceptedCorrelation.data.clientReferenceId, devId);
    }

    assert.equal(validateQueueBoardPaginationInput({ tokenLimit: 0 }).ok, false);
    assert.equal(validateQueueBoardPaginationInput({ tokenLimit: 201 }).ok, false);
    assert.equal(validateQueueBoardPaginationInput({ tokenOffset: -1 }).ok, false);
    assert.equal(validateQueueBoardPaginationInput({ eligibleLimit: 250 }).ok, false);
    const validPage = validateQueueBoardPaginationInput({
      tokenLimit: 50,
      tokenOffset: 100,
      eligibleLimit: 25,
      eligibleOffset: 0,
    });
    assert.equal(validPage.ok, true);

    assert.equal(
      validateCloseStaleTokensInput({ clinicId, batchLimit: 0 }).ok,
      false
    );
    assert.equal(
      validateCloseStaleTokensInput({ clinicId, batchLimit: 101 }).ok,
      false
    );
    const defaultBatch = validateCloseStaleTokensInput({ clinicId });
    assert.equal(defaultBatch.ok, true);
    if (defaultBatch.ok) {
      assert.equal(defaultBatch.data.batchLimit, STALE_TOKEN_BATCH_DEFAULT_LIMIT);
    }

    assert.deepEqual([...TOKEN_SLIP_PRINT_LAYOUTS], [
      "thermal-80",
      "thermal-58",
      "a4",
    ]);
  });
});
