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
  hasClinicPermission,
  hasPlatformPermission,
  isInvitableClinicRole,
  isPractitionerEligibleRole,
} from "@/lib/rbac/permissions";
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
    assert.equal(
      getDashboardBreadcrumbs("/dashboard/doctors/new", "c1").at(-1)?.label,
      "Add or Associate Doctor"
    );
    const ownerKeys = getAuthorizedNavGroups("owner").flatMap((g) => g.items.map((i) => i.key));
    assert.ok(ownerKeys.includes("doctors"));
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
      assert.ok(invalidAssoc.fieldErrors.onlineBookingEnabled);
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
