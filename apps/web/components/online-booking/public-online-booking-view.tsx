"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  EnvironmentOutlined,
  LogoutOutlined,
  MailOutlined,
  MedicineBoxOutlined,
  PhoneOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  UserOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Checkbox,
  Collapse,
  Descriptions,
  Input,
  Radio,
  Select,
  Tag,
  Typography,
} from "antd";
import {
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatCurrencyAmount,
} from "@/lib/appointments/validation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import {
  createOnlineAppointmentAction,
  fetchMyOnlineBookingPatientsAction,
  fetchPublicDoctorSlotsAction,
  type OnlineBookingFeeChangedPayload,
  sendPatientBookingOtpAction,
  signOutPatientPortalAction,
  verifyPatientBookingOtpAction,
} from "@/lib/online-booking/actions";
import type {
  OnlineLinkedPatientItem,
  PublicAvailableSlotItem,
  PublicClinicBookingProfile,
  PublicClinicDoctorCard,
} from "@/lib/online-booking/data";
import {
  buildNewPatientSignature,
  ONLINE_BOOKING_PRIVACY_NOTICE_VERSION,
  type OnlineBookingSelectionFingerprint,
  PATIENT_ACCOUNT_LINK_RELATION_OPTIONS,
  resolveOnlineBookingIdempotencyKey,
  validateCreateOnlineAppointmentInput,
} from "@/lib/online-booking/validation";
import {
  getClinicTodayParts,
  PATIENT_GENDER_OPTIONS,
  PATIENT_MIN_BIRTH_YEAR,
  PATIENT_RELATION_OPTIONS,
  type PatientAgeMode,
} from "@/lib/patients/validation";
import type {
  PatientAccountLinkRelation,
  PatientContactRelation,
  PatientGender,
} from "@/lib/rbac/permissions";
import { createScopedAsyncCoordinator } from "@/lib/schedules/async-guard";
import { addClinicCalendarDays } from "@/lib/schedules/validation";

const { Text } = Typography;

export function PublicOnlineBookingView({
  clinicProfile,
  initialDoctorId,
  initialSlots,
  initialSlotsError,
  initialSession,
}: {
  clinicProfile: PublicClinicBookingProfile;
  initialDoctorId: string | null;
  initialSlots: PublicAvailableSlotItem[];
  initialSlotsError: string | null;
  initialSession: {
    userId: string | null;
    verifiedEmail: string | null;
    requiresFreshOtp: boolean;
    linkedPatients: OnlineLinkedPatientItem[];
    activeUpcomingCount: number;
    maxActivePerUser: number;
    hasActiveSelfLink: boolean;
  };
}) {
  const router = useRouter();
  const coordinatorRef = useRef(
    createScopedAsyncCoordinator(
      clinicProfile.clinicId,
      initialDoctorId ?? "none"
    )
  );

  const [isLoadingSlots, setIsLoadingSlots] = useState(false);
  const [isSendingOtp, startOtpSendTransition] = useTransition();
  const [isVerifyingOtp, startOtpVerifyTransition] = useTransition();
  const [isSigningOut, startSignOutTransition] = useTransition();
  const [isConfirming, startConfirmTransition] = useTransition();

  const [doctors, setDoctors] = useState<PublicClinicDoctorCard[]>(
    clinicProfile.doctors
  );
  const [selectedDoctorId, setSelectedDoctorId] = useState<string | null>(
    initialDoctorId
  );
  const [selectedDate, setSelectedDate] = useState<string>(
    clinicProfile.clinicToday
  );
  const [slots, setSlots] = useState<PublicAvailableSlotItem[]>(initialSlots);
  const [selectedSlotStartAt, setSelectedSlotStartAt] = useState<string | null>(
    null
  );
  const [slotsError, setSlotsError] = useState<string | null>(
    initialSlotsError
  );

  // Patient verification session state
  const [verifiedUserId, setVerifiedUserId] = useState<string | null>(
    initialSession.userId
  );
  const [verifiedEmail, setVerifiedEmail] = useState<string | null>(
    initialSession.verifiedEmail
  );
  const [requiresFreshOtp, setRequiresFreshOtp] = useState<boolean>(
    initialSession.requiresFreshOtp
  );

  const [otpEmailInput, setOtpEmailInput] = useState<string>(
    initialSession.verifiedEmail ?? ""
  );
  const [otpCodeSentTo, setOtpCodeSentTo] = useState<string | null>(null);
  const [otpTokenInput, setOtpTokenInput] = useState<string>("");
  const [otpCooldownSec, setOtpCooldownSec] = useState<number>(0);
  const [otpFeedback, setOtpFeedback] = useState<{
    type: "info" | "success" | "warning" | "error";
    text: string;
  } | null>(null);

  // Linked patients + cap state
  const [linkedPatients, setLinkedPatients] = useState<OnlineLinkedPatientItem[]>(
    initialSession.linkedPatients
  );
  const [activeUpcomingCount, setActiveUpcomingCount] = useState<number>(
    initialSession.activeUpcomingCount
  );
  const [maxActivePerUser, setMaxActivePerUser] = useState<number>(
    initialSession.maxActivePerUser || clinicProfile.onlineBookingMaxActivePerUser
  );
  const [hasActiveSelfLink, setHasActiveSelfLink] = useState<boolean>(
    initialSession.hasActiveSelfLink
  );

  const [patientMode, setPatientMode] = useState<
    "existing_link" | "new_patient"
  >(
    initialSession.linkedPatients.length > 0 ? "existing_link" : "new_patient"
  );
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(
    initialSession.linkedPatients[0]?.patientId ?? null
  );

  // New first-visit / dependent registration state
  const { todayIso: clinicTodayIso, year: clinicYear } = getClinicTodayParts(
    clinicProfile.timezone
  );
  const maxApproxAge = Math.max(0, clinicYear - PATIENT_MIN_BIRTH_YEAR);

  const [relationshipLabel, setRelationshipLabel] =
    useState<PatientAccountLinkRelation>(
      initialSession.hasActiveSelfLink ? "child" : "self"
    );
  const [fullName, setFullName] = useState("");
  const [ageMode, setAgeMode] = useState<PatientAgeMode>("none");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [approximateAgeYears, setApproximateAgeYears] = useState("");
  const [gender, setGender] = useState<PatientGender | undefined>(undefined);
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [emergName, setEmergName] = useState("");
  const [emergPhone, setEmergPhone] = useState("");
  const [emergRelation, setEmergRelation] = useState<
    PatientContactRelation | undefined
  >(undefined);
  const [privacyAcknowledged, setPrivacyAcknowledged] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [confirmFeedback, setConfirmFeedback] = useState<{
    type: "error" | "warning" | "info" | "success";
    code?: string;
    title: string;
    description: string;
    feeChanged?: OnlineBookingFeeChangedPayload;
  } | null>(null);
  const [pendingFeeChange, setPendingFeeChange] =
    useState<OnlineBookingFeeChangedPayload | null>(null);

  const idempotencyKeyRef = useRef<string | null>(null);
  const selectionFingerprintRef =
    useRef<OnlineBookingSelectionFingerprint | null>(null);

  useEffect(() => {
    const coordinator = coordinatorRef.current;
    return () => coordinator.dispose();
  }, []);

  useEffect(() => {
    if (otpCooldownSec <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      setOtpCooldownSec((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [otpCooldownSec]);

  const activeDoctor = useMemo(
    () => doctors.find((d) => d.clinicDoctorId === selectedDoctorId) ?? null,
    [doctors, selectedDoctorId]
  );

  const selectedSlot = useMemo(
    () => slots.find((s) => s.slotStartAt === selectedSlotStartAt) ?? null,
    [selectedSlotStartAt, slots]
  );

  const maxDate = useMemo(
    () =>
      addClinicCalendarDays(
        clinicProfile.clinicToday,
        clinicProfile.onlineBookingMaxDays
      ),
    [clinicProfile.clinicToday, clinicProfile.onlineBookingMaxDays]
  );

  const loadSlots = useCallback(
    (docId: string, dateIso: string, preserveSelection = false) => {
      const ticket = coordinatorRef.current.begin("public-slots");
      setIsLoadingSlots(true);
      setSlotsError(null);
      if (!preserveSelection) {
        setSelectedSlotStartAt(null);
      }

      void fetchPublicDoctorSlotsAction({
        clinicSlug: clinicProfile.clinicSlug,
        clinicDoctorId: docId,
        clinicToday: clinicProfile.clinicToday,
        maxDays: clinicProfile.onlineBookingMaxDays,
        startDate: dateIso,
        endDate: dateIso,
      })
        .then((res) => {
          if (!coordinatorRef.current.isCurrent(ticket)) {
            return;
          }
          setIsLoadingSlots(false);
          if (!res.ok) {
            setSlots([]);
            setSelectedSlotStartAt(null);
            setSlotsError(res.message);
            return;
          }

          setSlots(res.data);
          const firstSlot = res.data[0];
          if (firstSlot) {
            setDoctors((prev) =>
              prev.map((d) =>
                d.clinicDoctorId === docId
                  ? {
                      ...d,
                      consultationFee: firstSlot.consultationFee,
                      scheduleVersion: firstSlot.scheduleVersion,
                      appointmentDuration: firstSlot.durationMinutes,
                    }
                  : d
              )
            );
          }

          if (preserveSelection && selectedSlotStartAt) {
            const stillOpen = res.data.some(
              (s) => s.slotStartAt === selectedSlotStartAt
            );
            if (!stillOpen) {
              setSelectedSlotStartAt(null);
            }
          }
        })
        .catch(() => {
          if (!coordinatorRef.current.isCurrent(ticket)) {
            return;
          }
          setIsLoadingSlots(false);
          setSlots([]);
          setSelectedSlotStartAt(null);
          setSlotsError("Unable to load available consultation slots right now.");
        });
    },
    [
      clinicProfile.clinicSlug,
      clinicProfile.clinicToday,
      clinicProfile.onlineBookingMaxDays,
      selectedSlotStartAt,
    ]
  );

  const handleDoctorChange = (docId: string) => {
    setSelectedDoctorId(docId);
    setConfirmFeedback(null);
    setPendingFeeChange(null);
    coordinatorRef.current.setScope(clinicProfile.clinicId, docId);
    loadSlots(docId, selectedDate);
  };

  const handleDateChange = (nextDate: string) => {
    setSelectedDate(nextDate);
    setConfirmFeedback(null);
    setPendingFeeChange(null);
    if (selectedDoctorId) {
      coordinatorRef.current.setScope(clinicProfile.clinicId, selectedDoctorId);
      loadSlots(selectedDoctorId, nextDate);
    }
  };

  const resetLocalPatientDrafts = useCallback(() => {
    idempotencyKeyRef.current = null;
    selectionFingerprintRef.current = null;
    setLinkedPatients([]);
    setActiveUpcomingCount(0);
    setHasActiveSelfLink(false);
    setPatientMode("new_patient");
    setSelectedPatientId(null);
    setRelationshipLabel("self");
    setFullName("");
    setAgeMode("none");
    setDateOfBirth("");
    setApproximateAgeYears("");
    setGender(undefined);
    setPhone("");
    setAddress("");
    setEmergName("");
    setEmergPhone("");
    setEmergRelation(undefined);
    setPrivacyAcknowledged(false);
    setFieldErrors({});
    setConfirmFeedback(null);
    setPendingFeeChange(null);
  }, []);

  const handleSendOtp = () => {
    setOtpFeedback(null);
    startOtpSendTransition(async () => {
      const res = await sendPatientBookingOtpAction({
        email: otpEmailInput,
        clinicSlug: clinicProfile.clinicSlug,
      });

      if (!res.ok) {
        setOtpFeedback({
          type:
            res.code === "RATE_LIMITED" || res.code === "SMTP_RESTRICTED"
              ? "warning"
              : "error",
          text: res.message ?? "Unable to send verification code.",
        });
        return;
      }

      setOtpCodeSentTo(res.data?.email ?? otpEmailInput.trim().toLowerCase());
      setOtpCooldownSec(60);
      setOtpFeedback({
        type: "info",
        text:
          res.message ??
          "A 6-digit verification code has been sent if email delivery is enabled for your address.",
      });
    });
  };

  const handleVerifyOtp = () => {
    setOtpFeedback(null);
    const targetEmail = otpCodeSentTo ?? otpEmailInput;
    startOtpVerifyTransition(async () => {
      const res = await verifyPatientBookingOtpAction({
        email: targetEmail,
        token: otpTokenInput,
        clinicSlug: clinicProfile.clinicSlug,
      });

      if (!res.ok || !res.data) {
        setOtpFeedback({
          type: res.code === "RATE_LIMITED" ? "warning" : "error",
          text: res.message ?? "Invalid or expired verification code.",
        });
        return;
      }

      const previousUserId = verifiedUserId;
      if (previousUserId && previousUserId !== res.data.userId) {
        resetLocalPatientDrafts();
      }

      setVerifiedUserId(res.data.userId);
      setVerifiedEmail(res.data.verifiedEmail);
      setRequiresFreshOtp(false);
      setOtpCodeSentTo(null);
      setOtpTokenInput("");
      setOtpFeedback({
        type: "success",
        text: `Verified ${res.data.verifiedEmail} for this booking session.`,
      });

      const patientsRes = await fetchMyOnlineBookingPatientsAction(
        clinicProfile.clinicId
      );
      if (patientsRes.ok) {
        setLinkedPatients(patientsRes.data.patients);
        setActiveUpcomingCount(patientsRes.data.activeUpcomingCount);
        setMaxActivePerUser(patientsRes.data.maxActivePerUser);
        setHasActiveSelfLink(patientsRes.data.hasActiveSelfLink);
        if (patientsRes.data.patients.length > 0) {
          setPatientMode("existing_link");
          setSelectedPatientId(patientsRes.data.patients[0]?.patientId ?? null);
        } else {
          setPatientMode("new_patient");
          setRelationshipLabel(
            patientsRes.data.hasActiveSelfLink ? "child" : "self"
          );
        }
      }
    });
  };

  const handleSignOutSwitch = () => {
    startSignOutTransition(async () => {
      await signOutPatientPortalAction(clinicProfile.clinicSlug);
      setVerifiedUserId(null);
      setVerifiedEmail(null);
      setRequiresFreshOtp(false);
      setOtpEmailInput("");
      setOtpCodeSentTo(null);
      setOtpTokenInput("");
      setOtpFeedback(null);
      resetLocalPatientDrafts();
      router.refresh();
    });
  };

  const isVerifiedActive = Boolean(verifiedUserId && !requiresFreshOtp);
  const quotaReached =
    isVerifiedActive && activeUpcomingCount >= maxActivePerUser;

  const submitOnlineBooking = (options?: {
    overrideFee?: number;
    overrideScheduleVersion?: number;
    forceRotateKey?: boolean;
  }) => {
    if (!verifiedUserId || requiresFreshOtp) {
      setConfirmFeedback({
        type: "warning",
        code: "REAUTH_REQUIRED",
        title: "Email Verification Required",
        description:
          "Please verify your email with a fresh 6-digit code in Step 3 before confirming.",
      });
      return;
    }

    if (!activeDoctor || !selectedSlot) {
      setConfirmFeedback({
        type: "error",
        title: "Select Doctor and Slot",
        description:
          "Choose a doctor and an open consultation time slot above.",
      });
      return;
    }

    const expectedFee =
      options?.overrideFee ?? activeDoctor.consultationFee;
    const expectedScheduleVersion =
      options?.overrideScheduleVersion ?? activeDoctor.scheduleVersion;

    const preliminaryCheck = validateCreateOnlineAppointmentInput(
      {
        clinicId: clinicProfile.clinicId,
        clinicDoctorId: activeDoctor.clinicDoctorId,
        startAt: selectedSlot.slotStartAt,
        expectedScheduleVersion,
        idempotencyKey: idempotencyKeyRef.current ?? crypto.randomUUID(),
        expectedConsultationFee: expectedFee,
        patientMode,
        patientId: selectedPatientId,
        newPatient:
          patientMode === "new_patient"
            ? {
                relationshipLabel,
                fullName,
                ageMode,
                dateOfBirth: ageMode === "dob" ? dateOfBirth : null,
                approximateAgeYears:
                  ageMode === "approx_age" ? approximateAgeYears : null,
                gender: gender ?? null,
                phone,
                address,
                emergencyContactName: emergName,
                emergencyContactPhone: emergPhone,
                emergencyContactRelation: emergRelation ?? null,
              }
            : null,
        privacyAcknowledged,
        privacyNoticeVersion: ONLINE_BOOKING_PRIVACY_NOTICE_VERSION,
      },
      clinicProfile.timezone
    );

    if (!preliminaryCheck.ok) {
      setFieldErrors(preliminaryCheck.fieldErrors);
      setConfirmFeedback({
        type: "error",
        title: "Check Booking Details",
        description: preliminaryCheck.message,
      });
      return;
    }

    setFieldErrors({});
    setConfirmFeedback(null);
    setPendingFeeChange(null);

    const newPatientSig =
      preliminaryCheck.data.patientMode === "new_patient" &&
      preliminaryCheck.data.newPatient
        ? buildNewPatientSignature(preliminaryCheck.data.newPatient)
        : null;

    const fingerprint: OnlineBookingSelectionFingerprint = {
      actorUserId: verifiedUserId,
      clinicId: clinicProfile.clinicId,
      clinicDoctorId: activeDoctor.clinicDoctorId,
      startAt: selectedSlot.slotStartAt,
      expectedScheduleVersion,
      expectedConsultationFee: expectedFee,
      patientMode: preliminaryCheck.data.patientMode,
      patientId: preliminaryCheck.data.patientId,
      privacyNoticeVersion: ONLINE_BOOKING_PRIVACY_NOTICE_VERSION,
      privacyAcknowledged: true,
      newPatientSignature: newPatientSig,
    };

    const nextKey = resolveOnlineBookingIdempotencyKey({
      previousKey: idempotencyKeyRef.current,
      previousSelection: selectionFingerprintRef.current,
      nextSelection: fingerprint,
      forceRotate: options?.forceRotateKey,
      generateKey: () => crypto.randomUUID(),
    });

    idempotencyKeyRef.current = nextKey;
    selectionFingerprintRef.current = fingerprint;

    startConfirmTransition(async () => {
      try {
        const res = await createOnlineAppointmentAction(
          clinicProfile.clinicSlug,
          {
            clinicId: clinicProfile.clinicId,
            clinicDoctorId: activeDoctor.clinicDoctorId,
            startAt: selectedSlot.slotStartAt,
            expectedScheduleVersion,
            idempotencyKey: nextKey,
            expectedConsultationFee: expectedFee,
            patientMode,
            patientId: selectedPatientId,
            newPatient:
              patientMode === "new_patient"
                ? {
                    relationshipLabel,
                    fullName,
                    ageMode,
                    dateOfBirth: ageMode === "dob" ? dateOfBirth : null,
                    approximateAgeYears:
                      ageMode === "approx_age" ? approximateAgeYears : null,
                    gender: gender ?? null,
                    phone,
                    address,
                    emergencyContactName: emergName,
                    emergencyContactPhone: emergPhone,
                    emergencyContactRelation: emergRelation ?? null,
                  }
                : null,
            privacyAcknowledged: true,
            privacyNoticeVersion: ONLINE_BOOKING_PRIVACY_NOTICE_VERSION,
          },
          clinicProfile.timezone
        );

        if (!res.ok || !res.data) {
          if (res.fieldErrors) {
            setFieldErrors(res.fieldErrors);
          }

          if (res.code === "FEE_CHANGED" && res.feeChanged) {
            const feeInfo = res.feeChanged;
            setPendingFeeChange(feeInfo);
            setConfirmFeedback({
              type: "warning",
              code: "FEE_CHANGED",
              title: "Consultation Fee Updated — Review & Confirm",
              description:
                res.message ??
                `Consultation fee is now ${formatCurrencyAmount(
                  feeInfo.currentFee,
                  feeInfo.currency
                )}. Confirm below to proceed.`,
              feeChanged: feeInfo,
            });
            return;
          }

          if (res.code === "REAUTH_REQUIRED") {
            setRequiresFreshOtp(true);
            setConfirmFeedback({
              type: "warning",
              code: "REAUTH_REQUIRED",
              title: "Fresh Email Verification Needed",
              description:
                res.message ??
                "Your verification session timed out. Request a fresh 6-digit email code in Step 3.",
            });
            return;
          }

          if (
            res.code === "SLOT_UNAVAILABLE" ||
            res.code === "STALE_WRITE" ||
            res.code === "CONCURRENCY_CONFLICT"
          ) {
            idempotencyKeyRef.current = null;
            selectionFingerprintRef.current = null;
            setSelectedSlotStartAt(null);
            loadSlots(activeDoctor.clinicDoctorId, selectedDate);
            setConfirmFeedback({
              type: "error",
              code: res.code,
              title:
                res.code === "STALE_WRITE"
                  ? "Doctor Schedule Updated"
                  : "Selected Time Unavailable",
              description:
                res.message ??
                "Slots were refreshed. Your verification and entered details remain intact—select another open slot.",
            });
            return;
          }

          if (res.code === "BOOKING_LIMIT_REACHED") {
            setActiveUpcomingCount(maxActivePerUser);
          }

          setConfirmFeedback({
            type: res.code === "RATE_LIMITED" ? "warning" : "error",
            code: res.code,
            title:
              res.code === "BOOKING_LIMIT_REACHED"
                ? "Active Online Booking Limit Reached"
                : res.code === "RATE_LIMITED"
                  ? "Too Many Requests"
                  : "Unable to Confirm Booking",
            description:
              res.message ??
              "Could not complete your online appointment booking.",
          });
          return;
        }

        idempotencyKeyRef.current = null;
        selectionFingerprintRef.current = null;
        router.push(
          `/book/${clinicProfile.clinicSlug}/confirmation/${res.data.id}`
        );
        router.refresh();
      } catch {
        setConfirmFeedback({
          type: "error",
          title: "Connection Interrupted During Booking",
          description:
            "We could not confirm whether your booking completed. Click Confirm Online Appointment again to safely retry without duplicate creation.",
        });
      }
    });
  };

  return (
    <div className="min-h-screen bg-slate-50 px-3 py-5 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-800">
                <MedicineBoxOutlined />
                <span>Online Appointment Booking</span>
              </div>
              <h1 className="m-0 text-xl font-bold text-slate-900 sm:text-2xl">
                {clinicProfile.clinicName}
              </h1>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 sm:text-sm">
                {[clinicProfile.city, clinicProfile.state]
                  .filter(Boolean)
                  .join(", ") ? (
                  <span className="inline-flex items-center gap-1">
                    <EnvironmentOutlined className="text-slate-400" />
                    <span>
                      {[clinicProfile.city, clinicProfile.state]
                        .filter(Boolean)
                        .join(", ")}
                    </span>
                  </span>
                ) : null}
                {clinicProfile.publicBookingDisplayAddress ? (
                  <span>{clinicProfile.publicBookingDisplayAddress}</span>
                ) : null}
                {clinicProfile.publicBookingContactPhone ? (
                  <span className="inline-flex items-center gap-1">
                    <PhoneOutlined className="text-slate-400" />
                    <span>
                      {formatIndianPhoneForDisplay(
                        clinicProfile.publicBookingContactPhone
                      )}
                    </span>
                  </span>
                ) : null}
              </div>
            </div>
            <div className="space-y-1 text-left text-xs text-slate-500 sm:text-right">
              <div>Clinic Timezone: {clinicProfile.timezone}</div>
              <div>
                Booking window: up to {clinicProfile.onlineBookingMaxDays} days ahead
              </div>
              <div className="pt-1">
                <Link
                  href="/my-appointments"
                  className="font-medium text-teal-700 hover:underline"
                >
                  Manage My Online Appointments →
                </Link>
              </div>
            </div>
          </div>
        </header>

        {doctors.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-center shadow-2xs">
            <h2 className="text-base font-semibold text-slate-900">
              No Doctors Accepting Online Bookings Currently
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Please contact clinic reception directly to schedule an appointment.
            </p>
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="min-w-0 space-y-6 lg:col-span-2">
              <section
                aria-labelledby="step-doctor-heading"
                className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs"
              >
                <h2
                  id="step-doctor-heading"
                  className="mb-1 text-base font-semibold text-slate-900"
                >
                  1. Choose Doctor
                </h2>
                <p className="mb-4 text-xs text-slate-500">
                  Doctor qualifications shown below are self-reported practitioner credentials.
                </p>

                <div className="grid gap-3 sm:grid-cols-2">
                  {doctors.map((doc) => {
                    const selected = doc.clinicDoctorId === selectedDoctorId;
                    return (
                      <button
                        key={doc.clinicDoctorId}
                        type="button"
                        onClick={() => handleDoctorChange(doc.clinicDoctorId)}
                        disabled={isConfirming}
                        className={`flex min-h-[88px] cursor-pointer flex-col items-start justify-between rounded-lg border p-3.5 text-left transition focus:outline-none focus:ring-2 focus:ring-teal-700 ${
                          selected
                            ? "border-teal-700 bg-teal-50/70 shadow-2xs"
                            : "border-slate-200 bg-white hover:border-teal-500"
                        }`}
                      >
                        <div className="space-y-0.5">
                          <div className="text-sm font-semibold text-slate-900">
                            {doc.professionalName}
                          </div>
                          <div className="text-xs font-medium text-teal-800">
                            {doc.specialization}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {doc.qualifications} (Self-reported qualifications)
                            {doc.yearsOfExperience !== null
                              ? ` · ${doc.yearsOfExperience} yrs exp`
                              : ""}
                          </div>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-900">
                          <span>
                            {formatCurrencyAmount(
                              doc.consultationFee,
                              clinicProfile.currency
                            )}
                          </span>
                          <Tag className="m-0 text-[11px]">
                            {doc.appointmentDuration} min
                          </Tag>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section
                aria-labelledby="step-slots-heading"
                className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2
                      id="step-slots-heading"
                      className="m-0 text-base font-semibold text-slate-900"
                    >
                      2. Choose Date & Consultation Slot
                    </h2>
                    <p className="m-0 text-xs text-slate-500">
                      Requires at least {clinicProfile.onlineBookingMinLeadMinutes} min advance notice in {clinicProfile.timezone}.
                    </p>
                  </div>
                  {activeDoctor ? (
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      loading={isLoadingSlots}
                      onClick={() =>
                        loadSlots(activeDoctor.clinicDoctorId, selectedDate, true)
                      }
                    >
                      Refresh
                    </Button>
                  ) : null}
                </div>

                <div className="mb-4 flex flex-wrap items-end gap-3">
                  <div className="space-y-1">
                    <label
                      htmlFor="online-booking-date"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Consultation Date
                    </label>
                    <input
                      id="online-booking-date"
                      type="date"
                      value={selectedDate}
                      min={clinicProfile.clinicToday}
                      max={maxDate}
                      onChange={(e) => {
                        if (e.target.value) {
                          handleDateChange(e.target.value);
                        }
                      }}
                      className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="middle"
                      type={
                        selectedDate === clinicProfile.clinicToday
                          ? "primary"
                          : "default"
                      }
                      onClick={() => handleDateChange(clinicProfile.clinicToday)}
                    >
                      Today
                    </Button>
                    {maxDate >=
                    addClinicCalendarDays(clinicProfile.clinicToday, 1) ? (
                      <Button
                        size="middle"
                        type={
                          selectedDate ===
                          addClinicCalendarDays(clinicProfile.clinicToday, 1)
                            ? "primary"
                            : "default"
                        }
                        onClick={() =>
                          handleDateChange(
                            addClinicCalendarDays(clinicProfile.clinicToday, 1)
                          )
                        }
                      >
                        Tomorrow
                      </Button>
                    ) : null}
                  </div>
                </div>

                {slotsError ? (
                  <Alert type="warning" showIcon title={slotsError} className="rounded-lg" />
                ) : !activeDoctor ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-600">
                    Select a doctor above to view available appointment slots.
                  </div>
                ) : isLoadingSlots ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-600">
                    Checking open slots…
                  </div>
                ) : slots.length === 0 ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-600">
                    No open slots remain on {formatClinicDateLabel(selectedDate, clinicProfile.timezone)}. Try another date.
                  </div>
                ) : (
                  <div
                    role="radiogroup"
                    aria-label="Available online appointment slots"
                    className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4"
                  >
                    {slots.map((slot) => {
                      const isPicked = slot.slotStartAt === selectedSlotStartAt;
                      return (
                        <button
                          key={slot.slotStartAt}
                          type="button"
                          role="radio"
                          aria-checked={isPicked}
                          disabled={isConfirming}
                          onClick={() => {
                            setSelectedSlotStartAt(slot.slotStartAt);
                            setConfirmFeedback(null);
                            setPendingFeeChange(null);
                          }}
                          className={`flex min-h-[48px] cursor-pointer flex-col items-center justify-center rounded-lg border px-2 py-2 text-center transition focus:outline-none focus:ring-2 focus:ring-teal-700 ${
                            isPicked
                              ? "border-teal-700 bg-teal-50 text-teal-950"
                              : "border-slate-200 bg-white text-slate-900 hover:border-teal-500"
                          }`}
                        >
                          <span className="text-sm font-semibold">
                            {slot.startLocalTime}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {slot.durationMinutes}m
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              <section
                aria-labelledby="step-verify-heading"
                className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2
                      id="step-verify-heading"
                      className="m-0 text-base font-semibold text-slate-900"
                    >
                      3. Verify Email & Patient Details
                    </h2>
                    <p className="m-0 text-xs text-slate-500">
                      Passwordless 6-digit email verification links this appointment strictly within {clinicProfile.clinicName}.
                    </p>
                  </div>
                  {verifiedUserId ? (
                    <Button
                      size="small"
                      icon={<LogoutOutlined />}
                      loading={isSigningOut}
                      onClick={handleSignOutSwitch}
                    >
                      Switch Email
                    </Button>
                  ) : null}
                </div>

                {otpFeedback ? (
                  <Alert
                    type={otpFeedback.type}
                    showIcon
                    title={otpFeedback.text}
                    className="mb-4 rounded-lg"
                  />
                ) : null}

                {!isVerifiedActive ? (
                  <div className="space-y-4 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
                    {requiresFreshOtp ? (
                      <Alert
                        type="info"
                        showIcon
                        title="Fresh Verification Needed for Booking"
                        description="Your previous login is older than 30 minutes or from another workspace. Confirm a quick 6-digit email code to continue safely."
                        className="rounded-md"
                      />
                    ) : null}

                    <div className="grid gap-3 sm:grid-cols-3 sm:items-end">
                      <div className="space-y-1 sm:col-span-2">
                        <label
                          htmlFor="patient-otp-email"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Email Address <span className="text-red-600">*</span>
                        </label>
                        <Input
                          id="patient-otp-email"
                          size="large"
                          type="email"
                          prefix={<MailOutlined className="text-slate-400" />}
                          placeholder="patient@example.com"
                          value={otpEmailInput}
                          disabled={isSendingOtp || isVerifyingOtp}
                          onChange={(e) => setOtpEmailInput(e.target.value)}
                        />
                      </div>
                      <Button
                        type="primary"
                        size="large"
                        loading={isSendingOtp}
                        disabled={otpCooldownSec > 0 || !otpEmailInput.trim()}
                        onClick={handleSendOtp}
                      >
                        {otpCooldownSec > 0
                          ? `Resend in ${otpCooldownSec}s`
                          : otpCodeSentTo
                            ? "Resend Code"
                            : "Send 6-Digit Code"}
                      </Button>
                    </div>

                    {otpCodeSentTo ? (
                      <div className="grid gap-3 border-t border-slate-200 pt-3 sm:grid-cols-3 sm:items-end">
                        <div className="space-y-1 sm:col-span-2">
                          <label
                            htmlFor="patient-otp-code"
                            className="block text-xs font-medium text-slate-700"
                          >
                            6-Digit Verification Code sent to {otpCodeSentTo}
                          </label>
                          <Input
                            id="patient-otp-code"
                            size="large"
                            inputMode="numeric"
                            maxLength={8}
                            placeholder="Enter 6-digit code"
                            value={otpTokenInput}
                            disabled={isVerifyingOtp}
                            onChange={(e) => setOtpTokenInput(e.target.value)}
                          />
                        </div>
                        <Button
                          type="primary"
                          size="large"
                          icon={<SafetyCertificateOutlined />}
                          loading={isVerifyingOtp}
                          onClick={handleVerifyOtp}
                        >
                          Verify Email Code
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50/50 px-3.5 py-2.5 text-xs">
                      <span className="font-medium text-teal-950">
                        Verified email:{" "}
                        <strong className="font-semibold">{verifiedEmail}</strong>
                      </span>
                      <Tag color={quotaReached ? "warning" : "teal"} className="m-0">
                        {activeUpcomingCount} of {maxActivePerUser} upcoming clinic bookings used
                      </Tag>
                    </div>

                    {quotaReached ? (
                      <Alert
                        type="warning"
                        showIcon
                        title="Upcoming Online Booking Limit Reached"
                        description={`This verified email already holds ${maxActivePerUser} upcoming scheduled online appointments at ${clinicProfile.clinicName}. Contact clinic reception if you need assistance adjusting a visit.`}
                        className="rounded-lg"
                      />
                    ) : null}

                    {linkedPatients.length > 0 ? (
                      <Radio.Group
                        value={patientMode}
                        onChange={(e) =>
                          setPatientMode(
                            e.target.value as "existing_link" | "new_patient"
                          )
                        }
                        optionType="button"
                        buttonStyle="solid"
                        options={[
                          {
                            label: `Saved Profiles (${linkedPatients.length})`,
                            value: "existing_link",
                          },
                          {
                            label: "Add New Person / Dependent",
                            value: "new_patient",
                          },
                        ]}
                      />
                    ) : null}

                    {patientMode === "existing_link" && linkedPatients.length > 0 ? (
                      <div className="space-y-2">
                        <label
                          htmlFor="online-linked-patient-select"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Select Saved Patient Profile
                        </label>
                        <Select
                          id="online-linked-patient-select"
                          aria-label="Select saved clinic patient profile"
                          size="large"
                          className="w-full"
                          value={selectedPatientId}
                          onChange={(val) => setSelectedPatientId(val)}
                          options={linkedPatients.map((lp) => ({
                            value: lp.patientId,
                            label: `${lp.fullName} (${lp.patientCode}) · ${lp.relationshipLabel}`,
                          }))}
                        />
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {hasActiveSelfLink ? (
                          <Alert
                            type="info"
                            showIcon
                            title="Self Profile Already Linked"
                            description="Your verified account already has an active Self profile at this clinic. Use Saved Profiles above to book for yourself, or choose a dependent relationship below."
                            className="rounded-md"
                          />
                        ) : null}

                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <label
                              htmlFor="online-new-relationship"
                              className="block text-xs font-medium text-slate-700"
                            >
                              Who Is This Appointment For?{" "}
                              <span className="text-red-600">*</span>
                            </label>
                            <Select
                              id="online-new-relationship"
                              aria-label="Patient relationship to account"
                              size="large"
                              className="w-full"
                              value={relationshipLabel}
                              onChange={(val) => setRelationshipLabel(val)}
                              options={PATIENT_ACCOUNT_LINK_RELATION_OPTIONS.filter(
                                (opt) => !hasActiveSelfLink || opt.value !== "self"
                              )}
                            />
                            {fieldErrors.relationshipLabel ? (
                              <p className="m-0 text-xs text-red-600">
                                {fieldErrors.relationshipLabel}
                              </p>
                            ) : null}
                          </div>

                          <div className="space-y-1">
                            <label
                              htmlFor="online-new-full-name"
                              className="block text-xs font-medium text-slate-700"
                            >
                              Patient Full Name{" "}
                              <span className="text-red-600">*</span>
                            </label>
                            <Input
                              id="online-new-full-name"
                              size="large"
                              placeholder="Enter full name"
                              value={fullName}
                              status={fieldErrors.fullName ? "error" : ""}
                              onChange={(e) => setFullName(e.target.value)}
                            />
                            {fieldErrors.fullName ? (
                              <p className="m-0 text-xs text-red-600">
                                {fieldErrors.fullName}
                              </p>
                            ) : null}
                          </div>

                          <div className="space-y-1">
                            <label
                              htmlFor="online-new-phone"
                              className="block text-xs font-medium text-slate-700"
                            >
                              Mobile Phone (+91, optional)
                            </label>
                            <Input
                              id="online-new-phone"
                              size="large"
                              placeholder="e.g. 9876543210"
                              value={phone}
                              status={fieldErrors.phone ? "error" : ""}
                              onChange={(e) => setPhone(e.target.value)}
                            />
                            {fieldErrors.phone ? (
                              <p className="m-0 text-xs text-red-600">
                                {fieldErrors.phone}
                              </p>
                            ) : null}
                          </div>

                          <div className="space-y-1">
                            <label
                              htmlFor="online-new-gender"
                              className="block text-xs font-medium text-slate-700"
                            >
                              Gender (optional)
                            </label>
                            <Select
                              id="online-new-gender"
                              aria-label="Patient gender"
                              size="large"
                              allowClear
                              placeholder="Select gender"
                              className="w-full"
                              value={gender}
                              onChange={(val) => setGender(val)}
                              options={[...PATIENT_GENDER_OPTIONS]}
                            />
                          </div>
                        </div>

                        <div className="space-y-2">
                          <span className="block text-xs font-medium text-slate-700">
                            Date of Birth or Approximate Age (optional)
                          </span>
                          <Radio.Group
                            value={ageMode}
                            onChange={(e) =>
                              setAgeMode(e.target.value as PatientAgeMode)
                            }
                            className="flex flex-wrap gap-3"
                          >
                            <Radio value="none">Prefer not to say now</Radio>
                            <Radio value="dob">Exact Date of Birth</Radio>
                            <Radio value="approx_age">Approximate Age</Radio>
                          </Radio.Group>
                          {ageMode === "dob" ? (
                            <input
                              aria-label="Patient date of birth"
                              type="date"
                              value={dateOfBirth}
                              min={`${PATIENT_MIN_BIRTH_YEAR}-01-01`}
                              max={clinicTodayIso}
                              onChange={(e) => setDateOfBirth(e.target.value)}
                              className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900"
                            />
                          ) : null}
                          {ageMode === "approx_age" ? (
                            <Input
                              aria-label="Patient approximate age in years"
                              size="large"
                              className="max-w-xs"
                              inputMode="numeric"
                              placeholder={`Age in years (0–${maxApproxAge})`}
                              value={approximateAgeYears}
                              onChange={(e) =>
                                setApproximateAgeYears(e.target.value)
                              }
                            />
                          ) : null}
                          {fieldErrors.dateOfBirth ||
                          fieldErrors.approximateAgeYears ? (
                            <p className="m-0 text-xs text-red-600">
                              {fieldErrors.dateOfBirth ||
                                fieldErrors.approximateAgeYears}
                            </p>
                          ) : null}
                        </div>

                        <Collapse
                          size="small"
                          items={[
                            {
                              key: "optional-contact",
                              label: "Optional Address & Emergency Contact",
                              children: (
                                <div className="grid gap-3 sm:grid-cols-2">
                                  <div className="space-y-1 sm:col-span-2">
                                    <label
                                      htmlFor="online-new-address"
                                      className="block text-xs font-medium text-slate-700"
                                    >
                                      Address (optional)
                                    </label>
                                    <Input
                                      id="online-new-address"
                                      value={address}
                                      onChange={(e) => setAddress(e.target.value)}
                                      placeholder="Residential locality / street"
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <label
                                      htmlFor="online-new-emerg-name"
                                      className="block text-xs font-medium text-slate-700"
                                    >
                                      Emergency Contact Name
                                    </label>
                                    <Input
                                      id="online-new-emerg-name"
                                      value={emergName}
                                      onChange={(e) =>
                                        setEmergName(e.target.value)
                                      }
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <label
                                      htmlFor="online-new-emerg-phone"
                                      className="block text-xs font-medium text-slate-700"
                                    >
                                      Emergency Contact Phone
                                    </label>
                                    <Input
                                      id="online-new-emerg-phone"
                                      value={emergPhone}
                                      onChange={(e) =>
                                        setEmergPhone(e.target.value)
                                      }
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <label
                                      htmlFor="online-new-emerg-rel"
                                      className="block text-xs font-medium text-slate-700"
                                    >
                                      Emergency Relation
                                    </label>
                                    <Select
                                      id="online-new-emerg-rel"
                                      allowClear
                                      className="w-full"
                                      value={emergRelation}
                                      onChange={(val) => setEmergRelation(val)}
                                      options={[...PATIENT_RELATION_OPTIONS]}
                                    />
                                  </div>
                                </div>
                              ),
                            },
                          ]}
                        />
                      </div>
                    )}

                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <Checkbox
                        checked={privacyAcknowledged}
                        onChange={(e) => setPrivacyAcknowledged(e.target.checked)}
                      >
                        <span className="text-xs text-slate-700">
                          I acknowledge that my patient details and booking history with{" "}
                          <strong>{clinicProfile.clinicName}</strong> are stored scoped exclusively to this clinic for consultation scheduling and front-desk coordination.
                        </span>
                      </Checkbox>
                      {fieldErrors.privacyAcknowledged ? (
                        <p className="mt-1 m-0 text-xs text-red-600">
                          {fieldErrors.privacyAcknowledged}
                        </p>
                      ) : null}
                    </div>
                  </div>
                )}
              </section>
            </div>

            <aside className="min-w-0 space-y-5">
              <div className="sticky top-6 space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
                <h2 className="m-0 text-base font-semibold text-slate-900">
                  4. Review & Confirm
                </h2>

                {confirmFeedback ? (
                  <Alert
                    type={confirmFeedback.type}
                    showIcon
                    icon={
                      confirmFeedback.type === "warning" ? (
                        <WarningOutlined />
                      ) : undefined
                    }
                    title={confirmFeedback.title}
                    description={
                      <div className="min-w-0 space-y-2">
                        <p className="m-0 text-xs">{confirmFeedback.description}</p>
                        {confirmFeedback.code === "FEE_CHANGED" &&
                        confirmFeedback.feeChanged ? (
                          <Button
                            type="primary"
                            size="small"
                            block
                            className="!h-auto !whitespace-normal !py-1.5 text-center leading-snug"
                            loading={isConfirming}
                            onClick={() => {
                              const nextFee = confirmFeedback.feeChanged!;
                              setDoctors((prev) =>
                                prev.map((d) =>
                                  d.clinicDoctorId ===
                                  activeDoctor?.clinicDoctorId
                                    ? {
                                        ...d,
                                        consultationFee: nextFee.currentFee,
                                        appointmentDuration:
                                          nextFee.appointmentDurationMinutes,
                                        scheduleVersion:
                                          nextFee.scheduleVersion,
                                      }
                                    : d
                                )
                              );
                              submitOnlineBooking({
                                overrideFee: nextFee.currentFee,
                                overrideScheduleVersion:
                                  nextFee.scheduleVersion,
                                forceRotateKey: true,
                              });
                            }}
                          >
                            Accept Updated Fee (
                            {formatCurrencyAmount(
                              confirmFeedback.feeChanged.currentFee,
                              confirmFeedback.feeChanged.currency
                            )}
                            ) & Confirm
                          </Button>
                        ) : null}
                      </div>
                    }
                    className="min-w-0 overflow-hidden rounded-lg"
                  />
                ) : null}

                <Descriptions column={1} size="small" bordered>
                  <Descriptions.Item label="Doctor">
                    {activeDoctor ? (
                      <span className="font-medium text-slate-900">
                        {activeDoctor.professionalName}
                      </span>
                    ) : (
                      <Text type="secondary">Not selected</Text>
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label="Date & Time">
                    {selectedSlot ? (
                      <div className="space-y-0.5 text-xs">
                        <div className="font-semibold text-slate-900">
                          <CalendarOutlined className="mr-1 text-slate-400" />
                          {formatClinicDateLabel(
                            selectedSlot.slotDate,
                            clinicProfile.timezone
                          )}
                        </div>
                        <div className="font-semibold text-teal-800">
                          <ClockCircleOutlined className="mr-1" />
                          {formatClinicTimeRange(
                            selectedSlot.slotStartAt,
                            selectedSlot.slotEndAt,
                            clinicProfile.timezone
                          )}
                        </div>
                      </div>
                    ) : (
                      <Text type="secondary">Select a time slot</Text>
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label="Patient">
                    {!isVerifiedActive ? (
                      <Text type="secondary">Verify email first</Text>
                    ) : patientMode === "existing_link" ? (
                      linkedPatients.find(
                        (p) => p.patientId === selectedPatientId
                      )?.fullName ?? <Text type="secondary">Select profile</Text>
                    ) : fullName.trim() ? (
                      <span>
                        <UserOutlined className="mr-1 text-teal-700" />
                        {fullName.trim()} ({relationshipLabel})
                      </span>
                    ) : (
                      <Text type="secondary">Enter patient name</Text>
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label="Consultation Fee">
                    {activeDoctor ? (
                      <span className="font-semibold text-slate-900">
                        {formatCurrencyAmount(
                          activeDoctor.consultationFee,
                          clinicProfile.currency
                        )}{" "}
                        <Tag className="m-0 text-[11px]">
                          {activeDoctor.appointmentDuration} min
                        </Tag>
                      </span>
                    ) : (
                      "—"
                    )}
                  </Descriptions.Item>
                </Descriptions>

                <p className="m-0 text-[11px] leading-relaxed text-slate-500">
                  Consultation fee shown is payable at the clinic reception and is verified against live clinic configuration upon confirmation.
                </p>

                <Button
                  type="primary"
                  size="large"
                  block
                  icon={<CheckCircleOutlined />}
                  loading={isConfirming}
                  disabled={
                    !activeDoctor ||
                    !selectedSlot ||
                    !isVerifiedActive ||
                    quotaReached ||
                    !privacyAcknowledged ||
                    Boolean(pendingFeeChange)
                  }
                  onClick={() => submitOnlineBooking()}
                >
                  Confirm Online Appointment
                </Button>
              </div>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
