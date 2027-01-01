"use client";

import React, { useEffect, useRef, useState, useTransition } from "react";
import {
  CheckCircleOutlined,
  PhoneOutlined,
  SearchOutlined,
  UserAddOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { Alert, Button, Checkbox, Input, Radio, Select, Tag } from "antd";
import {
  formatIndianPhoneForDisplay,
  normalizeIndianPhone,
} from "@/lib/onboarding/validation";
import {
  checkPatientDuplicatesAction,
  createPatientAction,
} from "@/lib/patients/actions";
import type {
  ClinicPatientDirectoryRow,
  PatientDuplicateCandidate,
} from "@/lib/patients/data";
import {
  formatPatientAgeSummary,
  getClinicTodayParts,
  PATIENT_GENDER_OPTIONS,
  PATIENT_MIN_BIRTH_YEAR,
  type PatientAgeMode,
  validatePatientInput,
} from "@/lib/patients/validation";
import type { PatientGender } from "@/lib/rbac/permissions";

export function QuickWalkInPatientPanel({
  clinicId,
  clinicTimezone,
  disabled = false,
  onPatientRegistered,
  onUseExistingPatient,
}: {
  clinicId: string;
  clinicTimezone: string;
  disabled?: boolean;
  onPatientRegistered: (patient: ClinicPatientDirectoryRow) => void;
  onUseExistingPatient: (patient: ClinicPatientDirectoryRow) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [isCheckingDuplicates, setIsCheckingDuplicates] = useState(false);
  const isMountedRef = useRef(true);
  const duplicateSeqRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    duplicateSeqRef.current += 1;
    return () => {
      isMountedRef.current = false;
      duplicateSeqRef.current += 1;
    };
  }, [clinicId]);

  const { todayIso, year: clinicYear } = getClinicTodayParts(clinicTimezone);
  const maxApproxAge = Math.max(0, clinicYear - PATIENT_MIN_BIRTH_YEAR);

  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [gender, setGender] = useState<PatientGender | undefined>(undefined);
  const [ageMode, setAgeMode] = useState<PatientAgeMode>("none");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [approximateAgeYears, setApproximateAgeYears] = useState("");

  const [duplicates, setDuplicates] = useState<PatientDuplicateCandidate[]>([]);
  const [confirmSeparateRecord, setConfirmSeparateRecord] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{
    type: "error" | "warning" | "success";
    text: string;
  } | null>(null);

  useEffect(() => {
    const cleanPhone = phone.trim() ? normalizeIndianPhone(phone) : null;
    const cleanName = fullName.trim();
    const cleanDob = ageMode === "dob" ? dateOfBirth.trim() : "";

    const canCheckPhone = Boolean(cleanPhone);
    const canCheckNameDob =
      cleanName.length >= 2 && /^\d{4}-\d{2}-\d{2}$/.test(cleanDob);

    if (!canCheckPhone && !canCheckNameDob) {
      const clearTimer = setTimeout(() => {
        setDuplicates([]);
        setConfirmSeparateRecord(false);
      }, 0);
      return () => clearTimeout(clearTimer);
    }

    let cancelled = false;
    const seq = duplicateSeqRef.current + 1;
    duplicateSeqRef.current = seq;

    const timer = setTimeout(async () => {
      setIsCheckingDuplicates(true);
      try {
        const res = await checkPatientDuplicatesAction({
          clinicId,
          fullName: cleanName || null,
          phone: cleanPhone,
          dateOfBirth: canCheckNameDob ? cleanDob : null,
        });
        if (
          cancelled ||
          !isMountedRef.current ||
          duplicateSeqRef.current !== seq
        ) {
          return;
        }
        if (!res.ok) {
          return;
        }
        setDuplicates(res.data ?? []);
        if ((res.data ?? []).length === 0) {
          setConfirmSeparateRecord(false);
        }
      } catch {
        // Ignore transient network errors during optional background duplicate preview.
      } finally {
        if (
          !cancelled &&
          isMountedRef.current &&
          duplicateSeqRef.current === seq
        ) {
          setIsCheckingDuplicates(false);
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [ageMode, clinicId, dateOfBirth, fullName, phone]);

  const clearError = (key: string) => {
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handleRegisterAndSelect = () => {
    setFeedback(null);

    if (duplicates.length > 0 && !confirmSeparateRecord) {
      setFeedback({
        type: "warning",
        text: "Potential existing patient matches share this phone or profile. Pick an existing match below or confirm creating a separate walk-in record.",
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
      },
      clinicTimezone
    );

    if (!validated.ok) {
      setFieldErrors(validated.fieldErrors);
      setFeedback({ type: "error", text: validated.message });
      return;
    }

    setFieldErrors({});
    startTransition(async () => {
      const res = await createPatientAction(idempotencyKey, {
        clinicId,
        fullName: validated.data.fullName,
        ageMode,
        dateOfBirth: validated.data.dateOfBirth,
        approximateAgeYears:
          ageMode === "approx_age" ? approximateAgeYears : null,
        gender: validated.data.gender,
        phone: validated.data.phone,
        email: null,
        address: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        emergencyContactRelation: null,
      });

      if (!res.ok || !res.data) {
        if (res.fieldErrors) {
          setFieldErrors(res.fieldErrors);
        }
        setFeedback({
          type: res.code === "RATE_LIMITED" ? "warning" : "error",
          text:
            res.message ??
            "Unable to register walk-in patient right now. Please review details and retry.",
        });
        return;
      }

      const ageSummary = formatPatientAgeSummary(
        validated.data.dateOfBirth,
        validated.data.approximateBirthYear,
        clinicTimezone
      );

      const nowIso = new Date().toISOString();
      const newRow: ClinicPatientDirectoryRow = {
        id: res.data.id,
        clinicId: res.data.clinicId,
        patientCode: res.data.patientCode,
        fullName: res.data.fullName,
        dateOfBirth: validated.data.dateOfBirth,
        approximateBirthYear: validated.data.approximateBirthYear,
        gender: validated.data.gender,
        phone: validated.data.phone,
        status: res.data.status,
        version: res.data.version,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      setIdempotencyKey(crypto.randomUUID());
      setFeedback({
        type: "success",
        text: `Walk-in patient ${newRow.fullName} (${newRow.patientCode}${
          ageSummary ? `, ${ageSummary.label}` : ""
        }) registered and selected for booking.`,
      });
      onPatientRegistered(newRow);
    });
  };

  return (
    <div className="space-y-4 rounded-lg border border-teal-200 bg-teal-50/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-semibold text-slate-900">
            Quick Walk-In Registration (Step 1 of 2)
          </div>
          <p className="m-0 text-xs text-slate-600">
            Registers the patient in the clinic directory first so their record is preserved even if the selected slot changes.
          </p>
        </div>
        {isCheckingDuplicates ? (
          <Tag icon={<SearchOutlined />} color="processing">
            Checking duplicates…
          </Tag>
        ) : null}
      </div>

      {feedback ? (
        <Alert
          type={feedback.type}
          showIcon
          icon={feedback.type === "success" ? <CheckCircleOutlined /> : undefined}
          title={feedback.text}
          className="rounded-md"
        />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label
            htmlFor="walkin-patient-name"
            className="block text-xs font-medium text-slate-700"
          >
            Patient Full Name <span className="text-red-600">*</span>
          </label>
          <Input
            id="walkin-patient-name"
            size="large"
            placeholder="e.g. Rohan Verma"
            value={fullName}
            disabled={isPending || disabled}
            status={fieldErrors.fullName ? "error" : ""}
            onChange={(e) => {
              setFullName(e.target.value);
              clearError("fullName");
            }}
          />
          {fieldErrors.fullName ? (
            <p className="m-0 text-xs text-red-600">{fieldErrors.fullName}</p>
          ) : null}
        </div>

        <div className="space-y-1">
          <label
            htmlFor="walkin-patient-phone"
            className="block text-xs font-medium text-slate-700"
          >
            Mobile Phone (India +91, optional)
          </label>
          <Input
            id="walkin-patient-phone"
            size="large"
            prefix={<PhoneOutlined className="text-slate-400" />}
            placeholder="e.g. 9876543210"
            value={phone}
            disabled={isPending || disabled}
            status={fieldErrors.phone ? "error" : ""}
            onChange={(e) => {
              setPhone(e.target.value);
              clearError("phone");
            }}
          />
          {fieldErrors.phone ? (
            <p className="m-0 text-xs text-red-600">{fieldErrors.phone}</p>
          ) : null}
        </div>

        <div className="space-y-1">
          <label
            htmlFor="walkin-patient-gender"
            className="block text-xs font-medium text-slate-700"
          >
            Gender (optional)
          </label>
          <Select
            id="walkin-patient-gender"
            aria-label="Walk-in patient gender"
            size="large"
            allowClear
            placeholder="Select gender"
            value={gender}
            disabled={isPending || disabled}
            className="w-full"
            onChange={(val) => setGender(val)}
            options={[...PATIENT_GENDER_OPTIONS]}
          />
        </div>

        <div className="space-y-1">
          <span className="block text-xs font-medium text-slate-700">
            Age / Date of Birth (optional)
          </span>
          <Radio.Group
            value={ageMode}
            disabled={isPending || disabled}
            onChange={(e) => {
              setAgeMode(e.target.value as PatientAgeMode);
              clearError("dateOfBirth");
              clearError("approximateAgeYears");
            }}
            className="flex flex-wrap gap-2"
          >
            <Radio value="none">Unknown</Radio>
            <Radio value="dob">Exact DOB</Radio>
            <Radio value="approx_age">Approx Age</Radio>
          </Radio.Group>
        </div>
      </div>

      {ageMode === "dob" ? (
        <div className="space-y-1 sm:max-w-xs">
          <label
            htmlFor="walkin-patient-dob"
            className="block text-xs font-medium text-slate-700"
          >
            Date of Birth
          </label>
          <input
            id="walkin-patient-dob"
            type="date"
            value={dateOfBirth}
            min={`${PATIENT_MIN_BIRTH_YEAR}-01-01`}
            max={todayIso}
            disabled={isPending || disabled}
            onChange={(e) => {
              setDateOfBirth(e.target.value);
              clearError("dateOfBirth");
            }}
            className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900"
          />
          {fieldErrors.dateOfBirth ? (
            <p className="m-0 text-xs text-red-600">{fieldErrors.dateOfBirth}</p>
          ) : null}
        </div>
      ) : null}

      {ageMode === "approx_age" ? (
        <div className="space-y-1 sm:max-w-xs">
          <label
            htmlFor="walkin-patient-approx-age"
            className="block text-xs font-medium text-slate-700"
          >
            Approximate Age (Years, 0–{maxApproxAge})
          </label>
          <Input
            id="walkin-patient-approx-age"
            size="large"
            inputMode="numeric"
            placeholder="e.g. 34"
            value={approximateAgeYears}
            disabled={isPending || disabled}
            status={fieldErrors.approximateAgeYears ? "error" : ""}
            onChange={(e) => {
              setApproximateAgeYears(e.target.value);
              clearError("approximateAgeYears");
            }}
          />
          {fieldErrors.approximateAgeYears ? (
            <p className="m-0 text-xs text-red-600">
              {fieldErrors.approximateAgeYears}
            </p>
          ) : null}
        </div>
      ) : null}

      {duplicates.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          title="Possible Existing Patient Matches Found"
          description={
            <div className="space-y-2">
              <p className="m-0 text-xs">
                Shared family phone numbers are allowed. Use an existing patient below or confirm creating a separate clinic record.
              </p>
              <div className="space-y-1.5">
                {duplicates.map((cand, idx) => (
                  <div
                    key={cand.patientId ?? `${cand.fullName}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-200 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-slate-900">
                        {cand.fullName}
                      </span>{" "}
                      {cand.patientCode ? (
                        <span className="font-mono text-slate-600">
                          ({cand.patientCode})
                        </span>
                      ) : null}
                      {cand.phone ? (
                        <span className="text-slate-600">
                          {" "}
                          · {formatIndianPhoneForDisplay(cand.phone)}
                        </span>
                      ) : null}
                      {cand.status === "archived" ? (
                        <Tag color="warning" className="ml-1.5 text-[10px]">
                          Archived
                        </Tag>
                      ) : null}
                    </div>
                    {cand.status === "active" &&
                    cand.patientId &&
                    cand.patientCode ? (
                      <Button
                        size="small"
                        onClick={() =>
                          onUseExistingPatient({
                            id: cand.patientId!,
                            clinicId,
                            patientCode: cand.patientCode!,
                            fullName: cand.fullName,
                            dateOfBirth: cand.dateOfBirth,
                            approximateBirthYear: cand.approximateBirthYear,
                            gender: null,
                            phone: cand.phone,
                            status: cand.status,
                            version: 1,
                            createdAt: new Date().toISOString(),
                            updatedAt: new Date().toISOString(),
                          })
                        }
                      >
                        Select Existing Patient
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
              <Checkbox
                checked={confirmSeparateRecord}
                onChange={(e) => setConfirmSeparateRecord(e.target.checked)}
              >
                Register as a separate new patient (shared phone / family member)
              </Checkbox>
            </div>
          }
          className="rounded-md"
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="primary"
          icon={<UserAddOutlined />}
          loading={isPending}
          disabled={disabled}
          onClick={handleRegisterAndSelect}
        >
          Save Walk-In Patient & Continue
        </Button>
      </div>
    </div>
  );
}
