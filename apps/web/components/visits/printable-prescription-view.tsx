"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeftOutlined, PrinterOutlined } from "@ant-design/icons";
import { Alert, Button, Tag } from "antd";
import { formatClinicDateLabel } from "@/lib/appointments/validation";
import { buildDashboardHref } from "@/lib/dashboard/navigation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import { formatPatientAgeSummary } from "@/lib/patients/validation";
import { getPatientGenderLabel } from "@/lib/rbac/permissions";
import type { PrintablePrescriptionData } from "@/lib/visits/data";
import { getMedicationRouteLabel } from "@/lib/visits/validation";

function formatIssuedDateTime(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: tz || "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function PrintablePrescriptionView({
  clinicId,
  prescription,
}: {
  clinicId: string;
  prescription: PrintablePrescriptionData;
}) {
  const ageSummary = formatPatientAgeSummary(
    prescription.patient.dateOfBirth,
    prescription.patient.approximateBirthYear,
    prescription.timezone
  );

  const isSuperseded = prescription.status === "superseded";

  return (
    <div className="space-y-4">
      <div className="dc-print-hide flex flex-wrap items-center justify-between gap-3">
        <Link
          href={buildDashboardHref(
            `/dashboard/visits/${prescription.visitId}`,
            clinicId
          )}
        >
          <Button icon={<ArrowLeftOutlined />}>Back to Consultation</Button>
        </Link>

        <Button
          type="primary"
          icon={<PrinterOutlined />}
          onClick={() => window.print()}
        >
          Print Prescription
        </Button>
      </div>

      {isSuperseded ? (
        <Alert
          type="warning"
          showIcon
          className="rounded-lg"
          title={`Superseded Prescription (${prescription.prescriptionCode})`}
          description={`This prescription was superseded${
            prescription.replacedByPrescriptionCode
              ? ` by ${prescription.replacedByPrescriptionCode}`
              : ""
          }${
            prescription.supersededReason
              ? `: ${prescription.supersededReason}`
              : ""
          }. Original medicine records remain preserved for audit traceability.`}
        />
      ) : null}

      <article className="mx-auto max-w-3xl rounded-xl border border-slate-300 bg-white p-6 shadow-xs print:max-w-none print:rounded-none print:border-0 print:p-2 print:shadow-none sm:p-8">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-800 pb-4">
          <div className="space-y-1">
            <h1 className="text-xl font-bold text-slate-900">
              {prescription.clinicNameSnapshot}
            </h1>
            {prescription.clinicAddressSnapshot ? (
              <p className="mb-0 text-xs text-slate-600">
                {prescription.clinicAddressSnapshot}
              </p>
            ) : null}
            {prescription.clinicPhoneSnapshot ? (
              <p className="mb-0 text-xs text-slate-600">
                Phone: {formatIndianPhoneForDisplay(prescription.clinicPhoneSnapshot)}
              </p>
            ) : null}
          </div>

          <div className="text-left sm:text-right">
            <div className="font-mono text-sm font-bold text-teal-900">
              {prescription.prescriptionCode}
            </div>
            <div className="text-xs text-slate-600">
              Visit: {prescription.visitCode}
            </div>
            <div className="text-xs text-slate-600">
              Issued: {formatIssuedDateTime(prescription.issuedAt, prescription.timezone)}
            </div>
            {isSuperseded ? (
              <Tag color="warning" className="mt-1 m-0">
                SUPERSEDED
              </Tag>
            ) : null}
          </div>
        </header>

        <section className="mt-4 grid gap-4 border-b border-slate-200 pb-4 sm:grid-cols-2">
          <div className="space-y-1 text-xs">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Patient Details
            </div>
            <div className="text-sm font-semibold text-slate-900">
              {prescription.patient.fullName}{" "}
              <span className="font-mono text-xs font-normal text-slate-600">
                ({prescription.patient.patientCode})
              </span>
            </div>
            <div className="text-slate-700">
              {getPatientGenderLabel(prescription.patient.gender)} ·{" "}
              {ageSummary ? ageSummary.label : "Age not recorded"}
            </div>
          </div>

          <div className="space-y-1 text-xs sm:text-right">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Prescribing Practitioner
            </div>
            <div className="text-sm font-semibold text-slate-900">
              {prescription.prescriberNameSnapshot}
            </div>
            {prescription.prescriberQualificationsSnapshot ? (
              <div className="text-slate-700">
                {prescription.prescriberQualificationsSnapshot}
                {prescription.prescriberSpecializationSnapshot
                  ? ` · ${prescription.prescriberSpecializationSnapshot}`
                  : ""}
              </div>
            ) : null}
            <div className="text-[11px] text-slate-600">
              {prescription.prescriberRegNumberSnapshot
                ? `Reg. No: ${prescription.prescriberRegNumberSnapshot}${
                    prescription.prescriberRegCouncilSnapshot
                      ? ` (${prescription.prescriberRegCouncilSnapshot})`
                      : ""
                  }${
                    prescription.prescriberRegVerified
                      ? ""
                      : " — Self-reported (unverified)"
                  }`
                : "Medical registration number not provided on file"}
            </div>
          </div>
        </section>

        {prescription.confirmedAllergies ? (
          <div className="mt-4 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900">
            <strong>Documented Allergies:</strong>{" "}
            {prescription.confirmedAllergies}
          </div>
        ) : null}

        <section className="mt-5">
          <div className="mb-2 text-sm font-bold text-slate-900">Rx</div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-y border-slate-300 bg-slate-50 text-slate-700">
                  <th className="py-2 pr-3 font-semibold">#</th>
                  <th className="py-2 pr-3 font-semibold">Medicine & Strength</th>
                  <th className="py-2 pr-3 font-semibold">Dosage & Route</th>
                  <th className="py-2 pr-3 font-semibold">Frequency</th>
                  <th className="py-2 pr-3 font-semibold">Duration</th>
                  <th className="py-2 font-semibold">Instructions</th>
                </tr>
              </thead>
              <tbody>
                {prescription.items.map((item) => (
                  <tr
                    key={item.id}
                    className="border-b border-slate-200 align-top"
                  >
                    <td className="py-2.5 pr-3 font-mono text-slate-600">
                      {item.sortOrder}
                    </td>
                    <td className="py-2.5 pr-3 font-medium text-slate-900">
                      {item.medicineName}
                      {item.strength ? ` (${item.strength})` : ""}
                      {item.quantityText ? (
                        <div className="text-[11px] font-normal text-slate-500">
                          Qty: {item.quantityText}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-800">
                      {item.dosage} · {getMedicationRouteLabel(item.route)}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-800">
                      {item.frequency}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-800">
                      {item.durationText}
                    </td>
                    <td className="py-2.5 text-slate-700">
                      {item.specialInstructions ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {prescription.generalInstructions ? (
          <section className="mt-4 text-xs text-slate-800">
            <div className="font-semibold text-slate-900">
              General Instructions
            </div>
            <p className="mt-1 whitespace-pre-line">
              {prescription.generalInstructions}
            </p>
          </section>
        ) : null}

        {prescription.followUpInstructions ||
        prescription.recommendedFollowUpDate ? (
          <section className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800">
            <div className="font-semibold text-slate-900">Follow-Up Guidance</div>
            {prescription.recommendedFollowUpDate ? (
              <div className="mt-1">
                <strong>Recommended Date:</strong>{" "}
                {formatClinicDateLabel(
                  prescription.recommendedFollowUpDate,
                  prescription.timezone
                )}
              </div>
            ) : null}
            {prescription.followUpInstructions ? (
              <div className="mt-1 whitespace-pre-line">
                {prescription.followUpInstructions}
              </div>
            ) : null}
          </section>
        ) : null}

        <footer className="mt-8 flex flex-wrap items-end justify-between gap-4 border-t border-slate-200 pt-4 text-[11px] text-slate-500">
          <div className="max-w-md space-y-1">
            <div>
              Clinic record generated via Doctor CRM ({prescription.visitCode} /{" "}
              {prescription.prescriptionCode}).
            </div>
            <div>
              Notice: This printed prescription record does not constitute a
              cryptographically verified digital signature. Clinician
              registration metadata is self-reported unless separately verified.
            </div>
          </div>
          <div className="text-right">
            <div className="mt-4 border-t border-slate-400 pt-1 font-medium text-slate-800">
              {prescription.prescriberNameSnapshot}
            </div>
            <div>Signature / Clinic Stamp</div>
          </div>
        </footer>
      </article>
    </div>
  );
}
