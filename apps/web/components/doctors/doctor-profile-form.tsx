"use client";

import React, { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircleOutlined,
  IdcardOutlined,
  MedicineBoxOutlined,
  SafetyCertificateOutlined,
  SaveOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Alert, Button, Form, Input, Typography } from "antd";
import {
  createOwnDoctorProfileAction,
  updateOwnDoctorProfileAction,
} from "@/lib/doctors/actions";
import type { OwnDoctorProfileRecord } from "@/lib/doctors/data";
import {
  UNVERIFIED_CREDENTIAL_LABEL,
  validateDoctorProfileInput,
} from "@/lib/doctors/validation";
import { StatusBadge } from "@/components/dashboard/ui-primitives";

const { Text } = Typography;

export function DoctorProfileForm({
  mode,
  clinicId,
  clinicDoctorId = null,
  initialProfile = null,
  defaultProfessionalName = "",
  onCreated,
}: {
  mode: "create" | "edit";
  clinicId: string;
  clinicDoctorId?: string | null;
  initialProfile?: OwnDoctorProfileRecord | null;
  defaultProfessionalName?: string;
  onCreated?: () => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [professionalName, setProfessionalName] = useState(
    initialProfile?.professionalName ?? defaultProfessionalName
  );
  const [specialization, setSpecialization] = useState(
    initialProfile?.specialization ?? ""
  );
  const [qualifications, setQualifications] = useState(
    initialProfile?.qualifications ?? ""
  );
  const [registrationNumber, setRegistrationNumber] = useState(
    initialProfile?.registrationNumber ?? ""
  );
  const [registrationCouncil, setRegistrationCouncil] = useState(
    initialProfile?.registrationCouncil ?? ""
  );
  const [yearsOfExperience, setYearsOfExperience] = useState(
    initialProfile?.yearsOfExperience !== null &&
      initialProfile?.yearsOfExperience !== undefined
      ? String(initialProfile.yearsOfExperience)
      : ""
  );
  const [bio, setBio] = useState(initialProfile?.bio ?? "");

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "warning";
    text: string;
  } | null>(null);

  const clearFieldError = (field: string) => {
    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const handleFinish = () => {
    setFeedback(null);

    const validated = validateDoctorProfileInput({
      professionalName,
      specialization,
      qualifications,
      registrationNumber,
      registrationCouncil,
      yearsOfExperience,
      bio,
    });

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
      const payload = {
        professionalName: validated.data.professionalName,
        specialization: validated.data.specialization,
        qualifications: validated.data.qualifications,
        registrationNumber: validated.data.registrationNumber,
        registrationCouncil: validated.data.registrationCouncil,
        yearsOfExperience: validated.data.yearsOfExperience,
        bio: validated.data.bio,
      };

      const result =
        mode === "create"
          ? await createOwnDoctorProfileAction(clinicId, payload)
          : await updateOwnDoctorProfileAction(clinicId, clinicDoctorId, payload);

      if (!result.ok) {
        if (result.fieldErrors) {
          setFieldErrors(result.fieldErrors);
        }
        setFeedback({
          type: result.code === "RATE_LIMITED" ? "warning" : "error",
          text:
            result.message ??
            "Unable to save your professional doctor profile right now.",
        });
        return;
      }

      setProfessionalName(validated.data.professionalName);
      setSpecialization(validated.data.specialization);
      setQualifications(validated.data.qualifications);
      setRegistrationNumber(validated.data.registrationNumber ?? "");
      setRegistrationCouncil(validated.data.registrationCouncil ?? "");
      setYearsOfExperience(
        validated.data.yearsOfExperience !== null
          ? String(validated.data.yearsOfExperience)
          : ""
      );
      setBio(validated.data.bio ?? "");

      setFeedback({
        type: "success",
        text:
          result.message ??
          (mode === "create"
            ? "Professional doctor profile created."
            : "Professional doctor profile updated."),
      });
      router.refresh();
      if (mode === "create" && onCreated) {
        onCreated();
      }
    });
  };

  return (
    <div className="space-y-4">
      <Alert
        type="info"
        showIcon
        icon={<SafetyCertificateOutlined />}
        className="rounded-lg"
        title="Self-Service Shared Professional Identity"
        description={
          mode === "create"
            ? "Your professional profile belongs strictly to your account. After creating it, a clinic owner can associate you with one or more clinics and configure clinic-specific consultation fees and durations."
            : "Your professional profile is shared across any clinics where you practice. Updates here do not alter clinic-specific consultation fees or slot durations."
        }
      />

      {feedback ? (
        <Alert
          type={feedback.type}
          showIcon
          icon={feedback.type === "success" ? <CheckCircleOutlined /> : undefined}
          title={feedback.text}
          className="rounded-lg"
        />
      ) : null}

      <Form layout="vertical" onFinish={handleFinish} noValidate>
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Form.Item
            htmlFor="doctor-professional-name"
            label="Professional Display Name"
            required
            validateStatus={fieldErrors.professionalName ? "error" : undefined}
            help={
              fieldErrors.professionalName ??
              "Shown to clinic staff on directories and schedules (e.g. Dr. Aarav Sharma)."
            }
          >
            <Input
              id="doctor-professional-name"
              name="professionalName"
              prefix={<UserOutlined className="text-slate-400" />}
              value={professionalName}
              onChange={(e) => {
                setProfessionalName(e.target.value);
                clearFieldError("professionalName");
              }}
              maxLength={120}
              placeholder="Dr. Aarav Sharma"
              disabled={isPending}
              autoComplete="name"
            />
          </Form.Item>

          <Form.Item
            htmlFor="doctor-specialization"
            label="Primary Specialization"
            required
            validateStatus={fieldErrors.specialization ? "error" : undefined}
            help={
              fieldErrors.specialization ??
              "Primary medical specialty (e.g. General Medicine, Pediatrics, Cardiology)."
            }
          >
            <Input
              id="doctor-specialization"
              name="specialization"
              prefix={<MedicineBoxOutlined className="text-slate-400" />}
              value={specialization}
              onChange={(e) => {
                setSpecialization(e.target.value);
                clearFieldError("specialization");
              }}
              maxLength={120}
              placeholder="General Medicine"
              disabled={isPending}
              autoComplete="off"
            />
          </Form.Item>
        </div>

        <div className="grid gap-x-4 sm:grid-cols-3">
          <Form.Item
            htmlFor="doctor-qualifications"
            label="Qualifications"
            required
            className="sm:col-span-2"
            validateStatus={fieldErrors.qualifications ? "error" : undefined}
            help={
              fieldErrors.qualifications ??
              "Degrees and diplomas (e.g. MBBS, MD - Internal Medicine)."
            }
          >
            <Input
              id="doctor-qualifications"
              name="qualifications"
              prefix={<IdcardOutlined className="text-slate-400" />}
              value={qualifications}
              onChange={(e) => {
                setQualifications(e.target.value);
                clearFieldError("qualifications");
              }}
              maxLength={240}
              placeholder="MBBS, MD"
              disabled={isPending}
              autoComplete="off"
            />
          </Form.Item>

          <Form.Item
            htmlFor="doctor-years-experience"
            label="Years of Experience"
            validateStatus={fieldErrors.yearsOfExperience ? "error" : undefined}
            help={fieldErrors.yearsOfExperience ?? "Optional whole years (0–80)."}
          >
            <Input
              id="doctor-years-experience"
              name="yearsOfExperience"
              type="text"
              inputMode="numeric"
              value={yearsOfExperience}
              onChange={(e) => {
                setYearsOfExperience(e.target.value);
                clearFieldError("yearsOfExperience");
              }}
              maxLength={2}
              placeholder="10"
              disabled={isPending}
              autoComplete="off"
            />
          </Form.Item>
        </div>

        <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <Text strong className="block text-sm text-slate-900">
                Medical Registration Details (Optional)
              </Text>
              <Text type="secondary" className="text-xs">
                Enter both registration number and council together, or leave both blank.
              </Text>
            </div>
            <StatusBadge label={UNVERIFIED_CREDENTIAL_LABEL} tone="warning" />
          </div>

          <div className="grid gap-x-4 sm:grid-cols-2">
            <Form.Item
              htmlFor="doctor-reg-number"
              label="Registration Number"
              validateStatus={fieldErrors.registrationNumber ? "error" : undefined}
              help={
                fieldErrors.registrationNumber ??
                "Normalized uppercase alphanumeric (e.g. MH/12345 or KMC-99881)."
              }
              className="sm:!mb-0"
            >
              <Input
                id="doctor-reg-number"
                name="registrationNumber"
                value={registrationNumber}
                onChange={(e) => {
                  setRegistrationNumber(e.target.value);
                  clearFieldError("registrationNumber");
                  clearFieldError("registrationCouncil");
                }}
                maxLength={64}
                placeholder="MH/12345"
                disabled={isPending}
                autoComplete="off"
              />
            </Form.Item>

            <Form.Item
              htmlFor="doctor-reg-council"
              label="Medical Registration Council"
              validateStatus={fieldErrors.registrationCouncil ? "error" : undefined}
              help={
                fieldErrors.registrationCouncil ??
                "State Medical Council or NMC/HPR registering authority."
              }
              className="!mb-0"
            >
              <Input
                id="doctor-reg-council"
                name="registrationCouncil"
                value={registrationCouncil}
                onChange={(e) => {
                  setRegistrationCouncil(e.target.value);
                  clearFieldError("registrationCouncil");
                  clearFieldError("registrationNumber");
                }}
                maxLength={120}
                placeholder="Maharashtra Medical Council"
                disabled={isPending}
                autoComplete="off"
              />
            </Form.Item>
          </div>
        </div>

        <Form.Item
          htmlFor="doctor-bio"
          label="Clinical Biography"
          validateStatus={fieldErrors.bio ? "error" : undefined}
          help={
            fieldErrors.bio ??
            "Optional concise clinical focus summary (up to 1,500 characters)."
          }
        >
          <Input.TextArea
            id="doctor-bio"
            name="bio"
            value={bio}
            onChange={(e) => {
              setBio(e.target.value);
              clearFieldError("bio");
            }}
            maxLength={1500}
            rows={4}
            showCount
            placeholder="Special interests, outpatient consultation experience, and clinical focus."
            disabled={isPending}
          />
        </Form.Item>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            icon={<SaveOutlined />}
            loading={isPending}
          >
            {mode === "create"
              ? "Create My Doctor Profile"
              : "Save Professional Profile"}
          </Button>
        </div>
      </Form>
    </div>
  );
}
