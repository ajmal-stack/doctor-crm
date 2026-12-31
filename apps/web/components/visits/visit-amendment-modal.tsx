"use client";

import React, { useRef, useState, useTransition } from "react";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { Alert, Button, Input, InputNumber, Modal, Select } from "antd";
import { amendFinalizedVisitAction } from "@/lib/visits/actions";
import type { VisitPrescriptionRecord } from "@/lib/visits/data";
import {
  AMENDMENT_CORRECTION_TYPES,
  AMENDMENT_TARGET_SECTIONS,
  type AmendmentCorrectionType,
  type AmendmentTargetSection,
  CLINICAL_MEDICATION_ROUTES,
  getAmendmentCorrectionTypeLabel,
  getAmendmentSectionLabel,
  getMedicationRouteLabel,
  type MedicationRoute,
  type PrescriptionItemDraftInput,
  resolveVisitMutationIdempotencyKey,
} from "@/lib/visits/validation";

function emptyMedicineItem(): PrescriptionItemDraftInput {
  return {
    medicineName: "",
    strength: "",
    dosage: "",
    route: "oral",
    frequency: "",
    durationText: "",
    durationDays: null,
    quantityText: "",
    specialInstructions: "",
  };
}

export function VisitAmendmentModal({
  open,
  onClose,
  clinicId,
  visitId,
  visitCode,
  expectedVisitVersion,
  currentIssuedPrescription,
  onSuccess,
  onStaleVersion,
}: {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  visitId: string;
  visitCode: string;
  expectedVisitVersion: number;
  currentIssuedPrescription: VisitPrescriptionRecord | null;
  onSuccess: () => void;
  onStaleVersion: (currentVersion?: number, message?: string) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [targetSection, setTargetSection] =
    useState<AmendmentTargetSection>("general_note");
  const [correctionType, setCorrectionType] =
    useState<AmendmentCorrectionType>("clarification");
  const [reasonText, setReasonText] = useState("");
  const [amendmentText, setAmendmentText] = useState("");
  const [rxGeneralInstr, setRxGeneralInstr] = useState(
    currentIssuedPrescription?.generalInstructions ?? ""
  );
  const [replacementItems, setReplacementItems] = useState<
    PrescriptionItemDraftInput[]
  >(() =>
    currentIssuedPrescription && currentIssuedPrescription.items.length > 0
      ? currentIssuedPrescription.items.map((item) => ({
          medicineName: item.medicineName,
          strength: item.strength ?? "",
          dosage: item.dosage,
          route: item.route,
          frequency: item.frequency,
          durationText: item.durationText,
          durationDays: item.durationDays,
          quantityText: item.quantityText ?? "",
          specialInstructions: item.specialInstructions ?? "",
        }))
      : [emptyMedicineItem()]
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const idemRef = useRef<{ key: string | null; sig: string | null }>({
    key: null,
    sig: null,
  });

  const handleCorrectionTypeChange = (nextType: AmendmentCorrectionType) => {
    setCorrectionType(nextType);
    if (nextType === "prescription_revision") {
      setTargetSection("prescription");
    }
  };

  const handleTargetSectionChange = (nextSec: AmendmentTargetSection) => {
    setTargetSection(nextSec);
    if (
      nextSec !== "prescription" &&
      correctionType === "prescription_revision"
    ) {
      setCorrectionType("clarification");
    }
  };

  const handleSubmit = () => {
    setErrorMsg(null);
    const itemsPayload =
      correctionType === "prescription_revision" ? replacementItems : null;

    const idem = resolveVisitMutationIdempotencyKey({
      previousKey: idemRef.current.key,
      previousSignature: idemRef.current.sig,
      nextSignatureObj: {
        clinicId,
        visitId,
        expectedVisitVersion,
        targetSection,
        correctionType,
        reasonText: reasonText.trim(),
        amendmentText: amendmentText.trim(),
        rxGeneralInstr:
          correctionType === "prescription_revision"
            ? rxGeneralInstr.trim()
            : null,
        itemsPayload,
      },
      generateKey: () => crypto.randomUUID(),
    });
    idemRef.current = { key: idem.key, sig: idem.signature };

    startTransition(async () => {
      try {
        const res = await amendFinalizedVisitAction({
          clinicId,
          visitId,
          expectedVisitVersion,
          idempotencyKey: idem.key,
          targetSection,
          correctionType,
          reasonText,
          amendmentText,
          replacementGeneralInstructions:
            correctionType === "prescription_revision"
              ? rxGeneralInstr.trim() || null
              : null,
          replacementItems: itemsPayload,
        });

        if (!res.ok) {
          if (res.code === "STALE_WRITE") {
            onStaleVersion(res.currentVersion, res.message);
            onClose();
            return;
          }
          setErrorMsg(res.message ?? "Unable to save clinical amendment.");
          return;
        }

        idemRef.current = { key: null, sig: null };
        setReasonText("");
        setAmendmentText("");
        onSuccess();
        onClose();
      } catch {
        // Keep idemRef.current intact so retrying unchanged addendum cleanly replays on server.
        setErrorMsg(
          "Connection interrupted before amendment confirmation arrived. Keep the same reason/addendum and submit again to safely retry without recording a duplicate amendment."
        );
      }
    });
  };

  return (
    <Modal
      open={open}
      onCancel={() => {
        if (!isPending) onClose();
      }}
      title={`Amend Finalized Record · ${visitCode}`}
      okText="Record Attributed Addendum"
      onOk={handleSubmit}
      confirmLoading={isPending}
      width={780}
      destroyOnHidden
    >
      <div className="space-y-4 pt-1">
        <Alert
          type="info"
          showIcon
          className="rounded-lg"
          title="Immutable Record Policy"
          description="Original clinical documentation and issued prescriptions remain permanently preserved. Amendments are appended chronologically under your practitioner attribution."
        />

        {errorMsg ? (
          <Alert type="error" showIcon className="rounded-lg" title={errorMsg} />
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="amend-target-section"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Target Section
            </label>
            <Select
              id="amend-target-section"
              className="w-full"
              value={targetSection}
              onChange={handleTargetSectionChange}
              options={AMENDMENT_TARGET_SECTIONS.map((sec) => ({
                value: sec,
                label: getAmendmentSectionLabel(sec),
              }))}
            />
          </div>

          <div>
            <label
              htmlFor="amend-correction-type"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Correction Type
            </label>
            <Select
              id="amend-correction-type"
              className="w-full"
              value={correctionType}
              onChange={handleCorrectionTypeChange}
              options={AMENDMENT_CORRECTION_TYPES.map((ct) => ({
                value: ct,
                label: getAmendmentCorrectionTypeLabel(ct),
              }))}
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="amend-reason"
            className="mb-1 block text-xs font-medium text-slate-700"
          >
            Reason for Amendment (Required)
          </label>
          <Input
            id="amend-reason"
            value={reasonText}
            maxLength={500}
            onChange={(e) => setReasonText(e.target.value)}
            placeholder="e.g. Patient reported penicillin sensitivity right after discharge; adjusted antibiotic"
          />
        </div>

        <div>
          <label
            htmlFor="amend-text"
            className="mb-1 block text-xs font-medium text-slate-700"
          >
            Addendum Clinical Note (Required)
          </label>
          <Input.TextArea
            id="amend-text"
            rows={3}
            maxLength={3000}
            value={amendmentText}
            onChange={(e) => setAmendmentText(e.target.value)}
            placeholder="Document clear factual addendum details."
          />
        </div>

        {correctionType === "prescription_revision" ? (
          <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
            <div className="text-xs font-semibold text-amber-900">
              Replacement Prescription Details
              {currentIssuedPrescription?.prescriptionCode
                ? ` (Supersedes ${currentIssuedPrescription.prescriptionCode})`
                : " (Issues Initial Prescription)"}
            </div>

            <div>
              <label
                htmlFor="amend-rx-instr"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                General Prescription Instructions
              </label>
              <Input.TextArea
                id="amend-rx-instr"
                rows={2}
                maxLength={1000}
                value={rxGeneralInstr}
                onChange={(e) => setRxGeneralInstr(e.target.value)}
                placeholder="Take medications after meals..."
              />
            </div>

            <div className="space-y-2.5">
              {replacementItems.map((item, idx) => (
                <div
                  key={idx}
                  className="space-y-2 rounded-md border border-slate-200 bg-white p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700">
                      Medicine #{idx + 1}
                    </span>
                    {replacementItems.length > 1 ? (
                      <Button
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        onClick={() =>
                          setReplacementItems((prev) =>
                            prev.filter((_, i) => i !== idx)
                          )
                        }
                      >
                        Remove
                      </Button>
                    ) : null}
                  </div>

                  <div className="grid gap-2 sm:grid-cols-3">
                    <Input
                      placeholder="Medicine name *"
                      value={item.medicineName}
                      onChange={(e) =>
                        setReplacementItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, medicineName: e.target.value }
                              : row
                          )
                        )
                      }
                    />
                    <Input
                      placeholder="Strength (e.g. 500 mg)"
                      value={item.strength ?? ""}
                      onChange={(e) =>
                        setReplacementItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, strength: e.target.value }
                              : row
                          )
                        )
                      }
                    />
                    <Input
                      placeholder="Dosage * (e.g. 1 tablet)"
                      value={item.dosage}
                      onChange={(e) =>
                        setReplacementItems((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, dosage: e.target.value } : row
                          )
                        )
                      }
                    />
                    <Select
                      value={item.route}
                      onChange={(val: MedicationRoute) =>
                        setReplacementItems((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, route: val } : row
                          )
                        )
                      }
                      options={CLINICAL_MEDICATION_ROUTES.map((r) => ({
                        value: r,
                        label: getMedicationRouteLabel(r),
                      }))}
                    />
                    <Input
                      placeholder="Frequency * (e.g. 1-0-1)"
                      value={item.frequency}
                      onChange={(e) =>
                        setReplacementItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, frequency: e.target.value }
                              : row
                          )
                        )
                      }
                    />
                    <Input
                      placeholder="Duration * (e.g. 5 days)"
                      value={item.durationText}
                      onChange={(e) =>
                        setReplacementItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, durationText: e.target.value }
                              : row
                          )
                        )
                      }
                    />
                    <InputNumber
                      className="w-full"
                      min={1}
                      max={365}
                      precision={0}
                      placeholder="Days (optional)"
                      value={item.durationDays ?? null}
                      onChange={(val) =>
                        setReplacementItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? {
                                  ...row,
                                  durationDays:
                                    typeof val === "number" ? val : null,
                                }
                              : row
                          )
                        )
                      }
                    />
                    <Input
                      placeholder="Quantity (e.g. 10 tabs)"
                      value={item.quantityText ?? ""}
                      onChange={(e) =>
                        setReplacementItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, quantityText: e.target.value }
                              : row
                          )
                        )
                      }
                    />
                    <Input
                      placeholder="Special instructions"
                      value={item.specialInstructions ?? ""}
                      onChange={(e) =>
                        setReplacementItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, specialInstructions: e.target.value }
                              : row
                          )
                        )
                      }
                    />
                  </div>
                </div>
              ))}

              <Button
                size="small"
                icon={<PlusOutlined />}
                onClick={() =>
                  setReplacementItems((prev) => [...prev, emptyMedicineItem()])
                }
              >
                Add Medicine Row
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
