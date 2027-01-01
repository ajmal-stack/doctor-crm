"use client";

import React, { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  PhoneOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
  UserOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Checkbox,
  Form,
  Input,
  Radio,
  Select,
  Tag,
  Typography,
} from "antd";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { formatIndianPhoneForDisplay, normalizeIndianPhone } from "@/lib/onboarding/validation";
import {
  checkPatientDuplicatesAction,
  createPatientAction,
  updatePatientAction,
} from "@/lib/patients/actions";
import type {
  ClinicPatientDetails,
  PatientDuplicateCandidate,
} from "@/lib/patients/data";
import {
  formatPatientAgeSummary,
  getClinicTodayParts,
  PATIENT_GENDER_OPTIONS,
  PATIENT_MIN_BIRTH_YEAR,
  PATIENT_RELATION_OPTIONS,
  type PatientAgeMode,
  validatePatientInput,
} from "@/lib/patients/validation";
import type {
  PatientContactRelation,
  PatientGender,
} from "@/lib/rbac/permissions";

const { Text } = Typography;

function deriveInitialAgeMode(patient: ClinicPatientDetails | null): PatientAgeMode {
  if (!patient) return "none";
  if (patient.dateOfBirth) return "dob";
  if (patient.approximateBirthYear !== null) return "approx_age";
  return "none";
}

export function PatientForm({
  mode,
  clinicId,
  clinicName,
  clinicTimezone,
  initialPatient = null,
}: {
  mode: "create" | "edit";
  clinicId: string;
  clinicName: string;
  clinicTimezone: string;
  initialPatient?: ClinicPatientDetails | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [isCheckingDuplicates, setIsCheckingDuplicates] = useState(false);
  const isMountedRef = useRef(true);
  const activeClinicIdRef = useRef(clinicId);
  const duplicateSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    activeClinicIdRef.current = clinicId;
    duplicateSeqRef.current += 1;

    return () => {
      isMountedRef.current = false;
      duplicateSeqRef.current += 1;
    };
  }, [clinicId]);

  const { todayIso, year: clinicYear } = getClinicTodayParts(clinicTimezone);
  const maxApproxAge = Math.max(0, clinicYear - PATIENT_MIN_BIRTH_YEAR);

  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    crypto.randomUUID()
  );
  const [fullName, setFullName] = useState(initialPatient?.fullName ?? "");
  const [ageMode, setAgeMode] = useState<PatientAgeMode>(() =>
    deriveInitialAgeMode(initialPatient)
  );
  const [dateOfBirth, setDateOfBirth] = useState(
    initialPatient?.dateOfBirth ?? ""
  );
  const [approximateAgeYears, setApproximateAgeYears] = useState(() => {
    if (
      initialPatient?.approximateBirthYear !== null &&
      initialPatient?.approximateBirthYear !== undefined
    ) {
      return String(Math.max(0, clinicYear - initialPatient.approximateBirthYear));
    }
    return "";
  });
  const [gender, setGender] = useState<PatientGender | undefined>(
    initialPatient?.gender ?? undefined
  );
  const [phone, setPhone] = useState(initialPatient?.phone ?? "");
  const [email, setEmail] = useState(initialPatient?.email ?? "");
  const [address, setAddress] = useState(initialPatient?.address ?? "");
  const [emergencyContactName, setEmergencyContactName] = useState(
    initialPatient?.emergencyContactName ?? ""
  );
  const [emergencyContactPhone, setEmergencyContactPhone] = useState(
    initialPatient?.emergencyContactPhone ?? ""
  );
  const [emergencyContactRelation, setEmergencyContactRelation] = useState<
    PatientContactRelation | undefined
  >(initialPatient?.emergencyContactRelation ?? undefined);

  const [duplicates, setDuplicates] = useState<PatientDuplicateCandidate[]>([]);
  const [duplicateCheckNote, setDuplicateCheckNote] = useState<string | null>(
    null
  );
  const [confirmSharedOrNew, setConfirmSharedOrNew] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "warning";
    code?: string;
    text: string;
  } | null>(null);

  const isArchived =
    mode === "edit" && initialPatient?.status === "archived";

  const clearFieldError = (key: string) => {
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  useEffect(() => {
    if (mode !== "create") {
      return;
    }
    const cleanPhone = phone.trim() ? normalizeIndianPhone(phone) : null;
    const cleanName = fullName.trim();
    const cleanDob = ageMode === "dob" ? dateOfBirth.trim() : "";

    const canCheckPhone = Boolean(cleanPhone);
    const canCheckNameDob = cleanName.length >= 2 && /^\d{4}-\d{2}-\d{2}$/.test(cleanDob);

    if (!canCheckPhone && !canCheckNameDob) {
      const clearTimer = setTimeout(() => {
        setDuplicates([]);
        setDuplicateCheckNote(null);
        setConfirmSharedOrNew(false);
      }, 0);
      return () => clearTimeout(clearTimer);
    }

    let cancelled = false;
    const requestClinicId = clinicId;
    const requestSeq = duplicateSeqRef.current + 1;
    duplicateSeqRef.current = requestSeq;

    const timer = setTimeout(async () => {
      setIsCheckingDuplicates(true);
      try {
        const res = await checkPatientDuplicatesAction({
          clinicId: requestClinicId,
          fullName: cleanName || null,
          phone: cleanPhone,
          dateOfBirth: canCheckNameDob ? cleanDob : null,
        });
        if (
          cancelled ||
          !isMountedRef.current ||
          activeClinicIdRef.current !== requestClinicId ||
          duplicateSeqRef.current !== requestSeq
        ) {
          return;
        }
        if (!res.ok) {
          setDuplicateCheckNote(
            res.code === "RATE_LIMITED"
              ? (res.message ?? "Duplicate lookup temporarily rate-limited.")
              : null
          );
          return;
        }
        setDuplicates(res.data ?? []);
        setDuplicateCheckNote(null);
        if ((res.data ?? []).length === 0) {
          setConfirmSharedOrNew(false);
        }
      } catch {
        if (
          !cancelled &&
          isMountedRef.current &&
          activeClinicIdRef.current === requestClinicId &&
          duplicateSeqRef.current === requestSeq
        ) {
          setDuplicateCheckNote(null);
        }
      } finally {
        if (
          !cancelled &&
          isMountedRef.current &&
          activeClinicIdRef.current === requestClinicId &&
          duplicateSeqRef.current === requestSeq
        ) {
          setIsCheckingDuplicates(false);
        }
      }
    }, 450);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [ageMode, clinicId, dateOfBirth, fullName, mode, phone]);

  const handleManualDuplicateCheck = async () => {
    const requestClinicId = clinicId;
    const requestSeq = duplicateSeqRef.current + 1;
    duplicateSeqRef.current = requestSeq;
    setIsCheckingDuplicates(true);
    setDuplicateCheckNote(null);
    try {
      const res = await checkPatientDuplicatesAction({
        clinicId: requestClinicId,
        fullName: fullName.trim() || null,
        phone: phone.trim() || null,
        dateOfBirth: ageMode === "dob" && dateOfBirth ? dateOfBirth : null,
      });
      if (
        !isMountedRef.current ||
        activeClinicIdRef.current !== requestClinicId ||
        duplicateSeqRef.current !== requestSeq
      ) {
        return;
      }
      if (!res.ok) {
        setDuplicateCheckNote(
          res.message ?? "Unable to check duplicates right now."
        );
        return;
      }
      const list = res.data ?? [];
      setDuplicates(list);
      if (list.length === 0) {
        setDuplicateCheckNote("No potential duplicate patient records found.");
      }
    } catch {
      if (
        isMountedRef.current &&
        activeClinicIdRef.current === requestClinicId &&
        duplicateSeqRef.current === requestSeq
      ) {
        setDuplicateCheckNote("Unable to check duplicates right now.");
      }
    } finally {
      if (
        isMountedRef.current &&
        activeClinicIdRef.current === requestClinicId &&
        duplicateSeqRef.current === requestSeq
      ) {
        setIsCheckingDuplicates(false);
      }
    }
  };

  const handleResetSubmissionKey = () => {
    setIdempotencyKey(crypto.randomUUID());
    setFeedback(null);
  };

  const handleFinish = () => {
    setFeedback(null);

    if (mode === "create" && duplicates.length > 0 && !confirmSharedOrNew) {
      setFeedback({
        type: "warning",
        text: "Review the possible duplicate matches below or confirm registering a separate clinic patient record.",
      });
      return;
    }

    const validated = validatePatientInput(
      {
        clinicId,
        fullName,
        ageMode,
        dateOfBirth: ageMode === "dob" ? dateOfBirth : null,
        approximateAgeYears:
          ageMode === "approx_age" ? approximateAgeYears : null,
        gender: gender ?? null,
        phone,
        email,
        address,
        emergencyContactName,
        emergencyContactPhone,
        emergencyContactRelation: emergencyContactRelation ?? null,
      },
      clinicTimezone
    );

    if (!validated.ok) {
      setFieldErrors(validated.fieldErrors);
      setFeedback({
        type: "error",
        text: validated.message,
      });
      return;
    }

    setFieldErrors({});
    startTransition(async () => {
      if (mode === "create") {
        const res = await createPatientAction(idempotencyKey, {
          clinicId,
          fullName: validated.data.fullName,
          ageMode,
          dateOfBirth: validated.data.dateOfBirth,
          approximateAgeYears:
            ageMode === "approx_age" ? approximateAgeYears : null,
          gender: validated.data.gender,
          phone: validated.data.phone,
          email: validated.data.email,
          address: validated.data.address,
          emergencyContactName: validated.data.emergencyContactName,
          emergencyContactPhone: validated.data.emergencyContactPhone,
          emergencyContactRelation: validated.data.emergencyContactRelation,
        });

        if (!res.ok) {
          if (res.fieldErrors) {
            setFieldErrors(res.fieldErrors);
          }
          setFeedback({
            type:
              res.code === "RATE_LIMITED" || res.code === "IDEMPOTENCY_CONFLICT"
                ? "warning"
                : "error",
            code: res.code,
            text: res.message ?? "Unable to register patient right now.",
          });
          return;
        }

        const createdId = res.data?.id;
        setIdempotencyKey(crypto.randomUUID());
        if (createdId) {
          router.push(
            buildDashboardHref(`/dashboard/patients/${createdId}`, clinicId)
          );
          router.refresh();
          return;
        }
        router.push(buildDashboardHref("/dashboard/patients", clinicId));
        router.refresh();
        return;
      }

      if (!initialPatient) {
        return;
      }

      const res = await updatePatientAction(
        initialPatient.id,
        initialPatient.version,
        {
          clinicId,
          fullName: validated.data.fullName,
          ageMode,
          dateOfBirth: validated.data.dateOfBirth,
          approximateAgeYears:
            ageMode === "approx_age" ? approximateAgeYears : null,
          gender: validated.data.gender,
          phone: validated.data.phone,
          email: validated.data.email,
          address: validated.data.address,
          emergencyContactName: validated.data.emergencyContactName,
          emergencyContactPhone: validated.data.emergencyContactPhone,
          emergencyContactRelation: validated.data.emergencyContactRelation,
        }
      );

      if (!res.ok) {
        if (res.fieldErrors) {
          setFieldErrors(res.fieldErrors);
        }
        setFeedback({
          type:
            res.code === "RATE_LIMITED" || res.code === "STALE_WRITE"
              ? "warning"
              : "error",
          code: res.code,
          text: res.message ?? "Unable to update patient details right now.",
        });
        return;
      }

      setFeedback({
        type: "success",
        text: res.message ?? "Patient details updated successfully.",
      });
      router.push(
        buildDashboardHref(`/dashboard/patients/${initialPatient.id}`, clinicId)
      );
      router.refresh();
    });
  };

  const previewApproxBirthYear =
    ageMode === "approx_age" && /^\d{1,3}$/.test(approximateAgeYears.trim())
      ? clinicYear - Number(approximateAgeYears.trim())
      : null;

  return (
    <div className="space-y-5">
      {isArchived ? (
        <Alert
          type="warning"
          showIcon
          className="rounded-lg"
          title="Archived patient cannot be edited"
          description="Restore this patient record to active status before modifying demographic or contact details."
        />
      ) : null}

      {feedback ? (
        <Alert
          type={feedback.type}
          showIcon
          icon={feedback.type === "success" ? <CheckCircleOutlined /> : undefined}
          className="rounded-lg"
          title={feedback.text}
          action={
            feedback.code === "STALE_WRITE" ? (
              <Button
                size="small"
                icon={<ReloadOutlined />}
                onClick={() => router.refresh()}
              >
                Refresh Record
              </Button>
            ) : feedback.code === "IDEMPOTENCY_CONFLICT" ? (
              <Button
                size="small"
                icon={<ReloadOutlined />}
                onClick={handleResetSubmissionKey}
              >
                Start Fresh Submission
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {mode === "create" && duplicates.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          className="rounded-lg"
          title="Possible matching clinic patient records found"
          description={
            <div className="mt-2 space-y-2.5">
              <div className="text-xs text-amber-950">
                Matching phone numbers may reflect shared family mobile numbers
                (e.g., parent and child). Confirm before creating a new patient
                record.
              </div>
              <ul className="space-y-2">
                {duplicates.map((dup, index) => (
                  <li
                    key={`${dup.patientId ?? "archived"}-${index}`}
                    className="flex flex-col justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-slate-900">
                          {dup.fullName}
                        </span>
                        {dup.patientCode ? (
                          <Tag className="m-0 font-mono text-[11px]">
                            {dup.patientCode}
                          </Tag>
                        ) : null}
                        <Tag
                          className={`m-0 ${
                            dup.status === "archived"
                              ? "border-slate-300 bg-slate-100 text-slate-700"
                              : "border-emerald-200 bg-emerald-50 text-emerald-800"
                          }`}
                        >
                          {dup.status === "archived" ? "Archived" : "Active"}
                        </Tag>
                      </div>
                      <div className="text-slate-600">
                        {dup.phone ? `${formatIndianPhoneForDisplay(dup.phone)} · ` : ""}
                        {dup.matchReasons.join(" · ")}
                      </div>
                    </div>
                    {dup.canOpenRecord && dup.patientId ? (
                      <Link
                        href={buildDashboardHref(
                          `/dashboard/patients/${dup.patientId}`,
                          clinicId
                        )}
                      >
                        <Button size="small">Open Existing Record</Button>
                      </Link>
                    ) : (
                      <span className="text-[11px] font-medium text-amber-900">
                        Ask Owner/Manager to review archived record
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              <Checkbox
                id="confirm-separate-patient"
                checked={confirmSharedOrNew}
                onChange={(e) => setConfirmSharedOrNew(e.target.checked)}
              >
                <span className="text-xs font-medium text-slate-900">
                  Confirm this is a separate person and proceed with registering
                  a new clinic patient record
                </span>
              </Checkbox>
            </div>
          }
        />
      ) : null}

      {mode === "create" && duplicateCheckNote && duplicates.length === 0 ? (
        <Alert
          type="info"
          showIcon
          icon={<ExclamationCircleOutlined />}
          title={duplicateCheckNote}
          className="rounded-lg"
        />
      ) : null}

      <Form layout="vertical" onFinish={handleFinish} noValidate>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Form.Item
            htmlFor="patient-full-name"
            label="Patient Full Name"
            required
            validateStatus={fieldErrors.fullName ? "error" : undefined}
            help={
              fieldErrors.fullName ??
              "Only patient name is mandatory for walk-in registration (1 to 120 characters)."
            }
          >
            <Input
              id="patient-full-name"
              name="fullName"
              prefix={<UserOutlined className="text-slate-400" />}
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                clearFieldError("fullName");
              }}
              maxLength={120}
              placeholder="e.g. Suresh Malhotra"
              disabled={isPending || isArchived}
              autoComplete="name"
            />
          </Form.Item>

          <Form.Item
            htmlFor="patient-gender"
            label="Gender"
            validateStatus={fieldErrors.gender ? "error" : undefined}
            help={fieldErrors.gender ?? "Optional demographic selection."}
          >
            <Select
              id="patient-gender"
              allowClear
              placeholder="Select gender (optional)"
              value={gender}
              onChange={(val) => {
                setGender(val);
                clearFieldError("gender");
              }}
              disabled={isPending || isArchived}
              options={[...PATIENT_GENDER_OPTIONS]}
            />
          </Form.Item>
        </div>

        <div className="mb-5 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <Text strong className="block text-sm text-slate-900">
                Date of Birth or Approximate Age
              </Text>
              <Text type="secondary" className="text-xs">
                Evaluated against clinic timezone ({clinicTimezone}). Approximate
                age records birth year without fabricating an exact birth date.
              </Text>
            </div>
            <Radio.Group
              aria-label="Patient age entry mode"
              value={ageMode}
              onChange={(e) => {
                const nextMode = e.target.value as PatientAgeMode;
                setAgeMode(nextMode);
                clearFieldError("dateOfBirth");
                clearFieldError("approximateAgeYears");
              }}
              disabled={isPending || isArchived}
              optionType="button"
              size="small"
              options={[
                { value: "none", label: "Unknown" },
                { value: "dob", label: "Exact DOB" },
                { value: "approx_age", label: "Approx. Age" },
              ]}
            />
          </div>

          {ageMode === "dob" ? (
            <Form.Item
              htmlFor="patient-dob"
              label="Date of Birth"
              required
              validateStatus={fieldErrors.dateOfBirth ? "error" : undefined}
              help={
                fieldErrors.dateOfBirth ??
                `Valid range: ${PATIENT_MIN_BIRTH_YEAR}-01-01 to ${todayIso}.`
              }
              className="!mb-0 sm:max-w-xs"
            >
              <Input
                id="patient-dob"
                name="dateOfBirth"
                type="date"
                min={`${PATIENT_MIN_BIRTH_YEAR}-01-01`}
                max={todayIso}
                value={dateOfBirth}
                onChange={(e) => {
                  setDateOfBirth(e.target.value);
                  clearFieldError("dateOfBirth");
                }}
                disabled={isPending || isArchived}
                autoComplete="bday"
              />
            </Form.Item>
          ) : null}

          {ageMode === "approx_age" ? (
            <Form.Item
              htmlFor="patient-approx-age"
              label="Approximate Age (Years)"
              required
              validateStatus={
                fieldErrors.approximateAgeYears ? "error" : undefined
              }
              help={
                fieldErrors.approximateAgeYears ??
                (previewApproxBirthYear !== null &&
                previewApproxBirthYear >= PATIENT_MIN_BIRTH_YEAR
                  ? `Stored as approximate birth year ${previewApproxBirthYear} (${formatPatientAgeSummary(null, previewApproxBirthYear, clinicTimezone)?.label ?? ""}).`
                  : `Enter whole years between 0 and ${maxApproxAge}.`)
              }
              className="!mb-0 sm:max-w-xs"
            >
              <Input
                id="patient-approx-age"
                name="approximateAgeYears"
                type="text"
                inputMode="numeric"
                maxLength={3}
                value={approximateAgeYears}
                onChange={(e) => {
                  setApproximateAgeYears(e.target.value);
                  clearFieldError("approximateAgeYears");
                }}
                placeholder="34"
                disabled={isPending || isArchived}
                autoComplete="off"
              />
            </Form.Item>
          ) : null}
        </div>

        <div className="grid gap-x-4 sm:grid-cols-2">
          <Form.Item
            htmlFor="patient-phone"
            label="Mobile Number"
            validateStatus={fieldErrors.phone ? "error" : undefined}
            help={
              fieldErrors.phone ??
              "Optional Indian 10-digit number. Shared family numbers are supported."
            }
          >
            <Input
              id="patient-phone"
              name="phone"
              prefix={<PhoneOutlined className="text-slate-400" />}
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                clearFieldError("phone");
              }}
              maxLength={20}
              placeholder="+91 9876543210"
              disabled={isPending || isArchived}
              autoComplete="tel"
            />
          </Form.Item>

          <Form.Item
            htmlFor="patient-email"
            label="Email Address"
            validateStatus={fieldErrors.email ? "error" : undefined}
            help={fieldErrors.email ?? "Optional contact email."}
          >
            <Input
              id="patient-email"
              name="email"
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                clearFieldError("email");
              }}
              maxLength={254}
              placeholder="patient@example.com"
              disabled={isPending || isArchived}
              autoComplete="email"
            />
          </Form.Item>
        </div>

        <Form.Item
          htmlFor="patient-address"
          label="Residential Address"
          validateStatus={fieldErrors.address ? "error" : undefined}
          help={
            fieldErrors.address ??
            "Optional local residential address (up to 300 characters)."
          }
        >
          <Input.TextArea
            id="patient-address"
            name="address"
            value={address}
            onChange={(e) => {
              setAddress(e.target.value);
              clearFieldError("address");
            }}
            rows={2}
            maxLength={300}
            showCount
            placeholder="House/flat number, street, locality, city"
            disabled={isPending || isArchived}
            autoComplete="street-address"
          />
        </Form.Item>

        <div className="mb-5 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
          <Text strong className="block text-sm text-slate-900">
            Emergency or Guardian Contact (Optional)
          </Text>
          <Text type="secondary" className="mb-3 block text-xs">
            Helpful for minor patients or walk-ins without a personal mobile
            phone.
          </Text>

          <div className="grid gap-x-4 sm:grid-cols-3">
            <Form.Item
              htmlFor="patient-emerg-name"
              label="Contact Name"
              validateStatus={
                fieldErrors.emergencyContactName ? "error" : undefined
              }
              help={fieldErrors.emergencyContactName}
              className="sm:!mb-0"
            >
              <Input
                id="patient-emerg-name"
                name="emergencyContactName"
                value={emergencyContactName}
                onChange={(e) => {
                  setEmergencyContactName(e.target.value);
                  clearFieldError("emergencyContactName");
                  clearFieldError("emergencyContactRelation");
                }}
                maxLength={120}
                placeholder="Guardian / relative name"
                disabled={isPending || isArchived}
                autoComplete="off"
              />
            </Form.Item>

            <Form.Item
              htmlFor="patient-emerg-phone"
              label="Contact Phone"
              validateStatus={
                fieldErrors.emergencyContactPhone ? "error" : undefined
              }
              help={fieldErrors.emergencyContactPhone}
              className="sm:!mb-0"
            >
              <Input
                id="patient-emerg-phone"
                name="emergencyContactPhone"
                value={emergencyContactPhone}
                onChange={(e) => {
                  setEmergencyContactPhone(e.target.value);
                  clearFieldError("emergencyContactPhone");
                  clearFieldError("emergencyContactRelation");
                }}
                maxLength={20}
                placeholder="9876543210"
                disabled={isPending || isArchived}
                autoComplete="off"
              />
            </Form.Item>

            <Form.Item
              htmlFor="patient-emerg-relation"
              label="Relationship"
              validateStatus={
                fieldErrors.emergencyContactRelation ? "error" : undefined
              }
              help={fieldErrors.emergencyContactRelation}
              className="!mb-0"
            >
              <Select
                id="patient-emerg-relation"
                allowClear
                placeholder="Select relation"
                value={emergencyContactRelation}
                onChange={(val) => {
                  setEmergencyContactRelation(val);
                  clearFieldError("emergencyContactRelation");
                }}
                disabled={isPending || isArchived}
                options={[...PATIENT_RELATION_OPTIONS]}
              />
            </Form.Item>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            icon={<SaveOutlined />}
            loading={isPending}
            disabled={isArchived}
          >
            {mode === "create"
              ? `Register Patient in ${clinicName}`
              : "Save Patient Details"}
          </Button>
          {mode === "create" ? (
            <Button
              type="default"
              size="large"
              icon={<SearchOutlined />}
              loading={isCheckingDuplicates}
              onClick={handleManualDuplicateCheck}
              disabled={isPending}
            >
              Check Duplicates
            </Button>
          ) : null}
        </div>
      </Form>
    </div>
  );
}
