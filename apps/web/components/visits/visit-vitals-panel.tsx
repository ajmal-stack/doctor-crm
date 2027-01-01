"use client";

import React, { useMemo, useRef, useState, useTransition } from "react";
import {
  HeartOutlined,
  PlusOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { Alert, Button, Input, InputNumber, Modal, Tag, Typography } from "antd";
import { SectionCard } from "@/components/dashboard/ui-primitives";
import { saveVisitVitalsAction } from "@/lib/visits/actions";
import type { VisitVitalRecord } from "@/lib/visits/data";
import {
  computeBmiPreview,
  resolveVisitMutationIdempotencyKey,
  VITAL_PLAUSIBILITY_BOUNDS,
} from "@/lib/visits/validation";

const { Text } = Typography;

function formatObservedTime(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: tz || "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function VisitVitalsPanel({
  clinicId,
  visitId,
  visitVersion,
  timezone,
  canEdit,
  vitals,
  onVitalsUpdated,
  onStaleVersion,
}: {
  clinicId: string;
  visitId: string;
  visitVersion: number;
  timezone: string;
  canEdit: boolean;
  vitals: VisitVitalRecord[];
  onVitalsUpdated: (nextVersion: number) => void;
  onStaleVersion: (currentVersion?: number, message?: string) => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [composerOpen, setComposerOpen] = useState(false);

  const [bpSystolic, setBpSystolic] = useState<number | null>(null);
  const [bpDiastolic, setBpDiastolic] = useState<number | null>(null);
  const [pulseBpm, setPulseBpm] = useState<number | null>(null);
  const [respiratoryRate, setRespiratoryRate] = useState<number | null>(null);
  const [temperatureC, setTemperatureC] = useState<number | null>(null);
  const [spo2Pct, setSpo2Pct] = useState<number | null>(null);
  const [weightKg, setWeightKg] = useState<number | null>(null);
  const [heightCm, setHeightCm] = useState<number | null>(null);
  const [notes, setNotes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const [voidTarget, setVoidTarget] = useState<VisitVitalRecord | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voidError, setVoidError] = useState<string | null>(null);

  const idemRef = useRef<{ key: string | null; sig: string | null }>({
    key: null,
    sig: null,
  });

  const bmiPreview = useMemo(
    () => computeBmiPreview(weightKg, heightCm),
    [weightKg, heightCm]
  );

  const resetComposer = () => {
    setBpSystolic(null);
    setBpDiastolic(null);
    setPulseBpm(null);
    setRespiratoryRate(null);
    setTemperatureC(null);
    setSpo2Pct(null);
    setWeightKg(null);
    setHeightCm(null);
    setNotes("");
    setFormError(null);
  };

  const handleSaveObservation = () => {
    setFormError(null);
    const idem = resolveVisitMutationIdempotencyKey({
      previousKey: idemRef.current.key,
      previousSignature: idemRef.current.sig,
      nextSignatureObj: {
        mode: "record",
        clinicId,
        visitId,
        expectedVersion: visitVersion,
        bpSystolic,
        bpDiastolic,
        pulseBpm,
        respiratoryRate,
        temperatureC,
        spo2Pct,
        weightKg,
        heightCm,
        notes: notes.trim(),
      },
      generateKey: () => crypto.randomUUID(),
    });
    idemRef.current = { key: idem.key, sig: idem.signature };

    startTransition(async () => {
      try {
        const res = await saveVisitVitalsAction({
          clinicId,
          visitId,
          expectedVersion: visitVersion,
          idempotencyKey: idem.key,
          mode: "record",
          bpSystolicMmhg: bpSystolic,
          bpDiastolicMmhg: bpDiastolic,
          pulseBpm,
          respiratoryRate,
          temperatureC,
          spo2Pct,
          weightKg,
          heightCm,
          notes: notes.trim() || null,
        });

        if (!res.ok || !res.data) {
          if (res.code === "STALE_WRITE") {
            setComposerOpen(false);
            setFormError(
              res.message ??
                "Record was updated in another session. Reload latest state before saving vitals."
            );
            onStaleVersion(res.currentVersion, res.message);
            return;
          }
          setFormError(res.message ?? "Unable to save vital signs observation.");
          return;
        }

        idemRef.current = { key: null, sig: null };
        resetComposer();
        setComposerOpen(false);
        onVitalsUpdated(res.data.visitVersion);
      } catch {
        setFormError(
          "Connection interrupted before vitals save confirmation arrived. Click Save Vitals again to safely retry without recording a duplicate observation."
        );
      }
    });
  };

  const handleConfirmVoid = () => {
    if (!voidTarget) return;
    setVoidError(null);
    const idem = resolveVisitMutationIdempotencyKey({
      previousKey: idemRef.current.key,
      previousSignature: idemRef.current.sig,
      nextSignatureObj: {
        mode: "void",
        clinicId,
        visitId,
        expectedVersion: visitVersion,
        voidVitalId: voidTarget.id,
        voidReason: voidReason.trim(),
      },
      generateKey: () => crypto.randomUUID(),
    });
    idemRef.current = { key: idem.key, sig: idem.signature };

    startTransition(async () => {
      try {
        const res = await saveVisitVitalsAction({
          clinicId,
          visitId,
          expectedVersion: visitVersion,
          idempotencyKey: idem.key,
          mode: "void",
          voidVitalId: voidTarget.id,
          voidReason: voidReason.trim(),
        });

        if (!res.ok || !res.data) {
          if (res.code === "STALE_WRITE") {
            setVoidTarget(null);
            onStaleVersion(res.currentVersion, res.message);
            return;
          }
          setVoidError(res.message ?? "Unable to void vital entry.");
          return;
        }

        idemRef.current = { key: null, sig: null };
        setVoidTarget(null);
        setVoidReason("");
        onVitalsUpdated(res.data.visitVersion);
      } catch {
        setVoidError(
          "Connection interrupted before vital void confirmation arrived. Click Confirm Void again to safely retry without duplicating changes."
        );
      }
    });
  };

  return (
    <SectionCard
      title="Vital Signs"
      description="Multiple timestamped observations supported during consultation. Clinically abnormal values are accepted within wide data plausibility bounds."
      extra={
        <div className="flex items-center gap-2">
          <HeartOutlined className="text-teal-700" />
          {canEdit ? (
            <Button
              size="small"
              type={composerOpen ? "default" : "primary"}
              icon={<PlusOutlined />}
              onClick={() => {
                setFormError(null);
                setComposerOpen((prev) => !prev);
              }}
            >
              {composerOpen ? "Close Entry" : "Record Vitals"}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-4">
        {canEdit && composerOpen ? (
          <div className="space-y-3 rounded-lg border border-teal-200 bg-teal-50/40 p-4">
            <div className="text-xs font-semibold uppercase tracking-wide text-teal-900">
              New Vital Signs Observation
            </div>
            {formError ? (
              <Alert
                type="error"
                showIcon
                className="rounded-md"
                title={formError}
              />
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label
                  htmlFor="vitals-bp-sys"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Systolic BP (mmHg)
                </label>
                <InputNumber
                  id="vitals-bp-sys"
                  className="w-full"
                  placeholder="e.g. 120"
                  min={VITAL_PLAUSIBILITY_BOUNDS.bpSystolicMin}
                  max={VITAL_PLAUSIBILITY_BOUNDS.bpSystolicMax}
                  precision={0}
                  value={bpSystolic}
                  onChange={(v) => setBpSystolic(typeof v === "number" ? v : null)}
                />
              </div>

              <div>
                <label
                  htmlFor="vitals-bp-dia"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Diastolic BP (mmHg)
                </label>
                <InputNumber
                  id="vitals-bp-dia"
                  className="w-full"
                  placeholder="e.g. 80"
                  min={VITAL_PLAUSIBILITY_BOUNDS.bpDiastolicMin}
                  max={VITAL_PLAUSIBILITY_BOUNDS.bpDiastolicMax}
                  precision={0}
                  value={bpDiastolic}
                  onChange={(v) => setBpDiastolic(typeof v === "number" ? v : null)}
                />
              </div>

              <div>
                <label
                  htmlFor="vitals-pulse"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Pulse Rate (bpm)
                </label>
                <InputNumber
                  id="vitals-pulse"
                  className="w-full"
                  placeholder="e.g. 76"
                  min={VITAL_PLAUSIBILITY_BOUNDS.pulseMin}
                  max={VITAL_PLAUSIBILITY_BOUNDS.pulseMax}
                  precision={0}
                  value={pulseBpm}
                  onChange={(v) => setPulseBpm(typeof v === "number" ? v : null)}
                />
              </div>

              <div>
                <label
                  htmlFor="vitals-rr"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Resp. Rate (/min)
                </label>
                <InputNumber
                  id="vitals-rr"
                  className="w-full"
                  placeholder="e.g. 16"
                  min={VITAL_PLAUSIBILITY_BOUNDS.respiratoryRateMin}
                  max={VITAL_PLAUSIBILITY_BOUNDS.respiratoryRateMax}
                  precision={0}
                  value={respiratoryRate}
                  onChange={(v) =>
                    setRespiratoryRate(typeof v === "number" ? v : null)
                  }
                />
              </div>

              <div>
                <label
                  htmlFor="vitals-temp"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Temperature (°C)
                </label>
                <InputNumber
                  id="vitals-temp"
                  className="w-full"
                  placeholder="e.g. 37.0"
                  min={VITAL_PLAUSIBILITY_BOUNDS.temperatureMinC}
                  max={VITAL_PLAUSIBILITY_BOUNDS.temperatureMaxC}
                  step={0.1}
                  precision={1}
                  value={temperatureC}
                  onChange={(v) =>
                    setTemperatureC(typeof v === "number" ? v : null)
                  }
                />
              </div>

              <div>
                <label
                  htmlFor="vitals-spo2"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  SpO2 (%)
                </label>
                <InputNumber
                  id="vitals-spo2"
                  className="w-full"
                  placeholder="e.g. 98"
                  min={VITAL_PLAUSIBILITY_BOUNDS.spo2Min}
                  max={VITAL_PLAUSIBILITY_BOUNDS.spo2Max}
                  precision={0}
                  value={spo2Pct}
                  onChange={(v) => setSpo2Pct(typeof v === "number" ? v : null)}
                />
              </div>

              <div>
                <label
                  htmlFor="vitals-weight"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Weight (kg)
                </label>
                <InputNumber
                  id="vitals-weight"
                  className="w-full"
                  placeholder="e.g. 70.5"
                  min={VITAL_PLAUSIBILITY_BOUNDS.weightMinKg}
                  max={VITAL_PLAUSIBILITY_BOUNDS.weightMaxKg}
                  step={0.1}
                  precision={2}
                  value={weightKg}
                  onChange={(v) => setWeightKg(typeof v === "number" ? v : null)}
                />
              </div>

              <div>
                <label
                  htmlFor="vitals-height"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Height (cm)
                </label>
                <InputNumber
                  id="vitals-height"
                  className="w-full"
                  placeholder="e.g. 172"
                  min={VITAL_PLAUSIBILITY_BOUNDS.heightMinCm}
                  max={VITAL_PLAUSIBILITY_BOUNDS.heightMaxCm}
                  step={0.5}
                  precision={1}
                  value={heightCm}
                  onChange={(v) => setHeightCm(typeof v === "number" ? v : null)}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label
                  htmlFor="vitals-notes"
                  className="mb-1 block text-xs font-medium text-slate-700"
                >
                  Observation Note (Optional)
                </label>
                <Input
                  id="vitals-notes"
                  value={notes}
                  maxLength={300}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g. Resting sitting position, left arm"
                />
              </div>
              <div className="flex items-end">
                <div className="w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs">
                  <span className="text-slate-500">Calculated BMI: </span>
                  <span className="font-mono font-semibold text-slate-900">
                    {bmiPreview !== null ? `${bmiPreview} kg/m²` : "—"}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <Button
                onClick={() => {
                  resetComposer();
                  setComposerOpen(false);
                }}
                disabled={isPending}
              >
                Cancel
              </Button>
              <Button
                type="primary"
                loading={isPending}
                onClick={handleSaveObservation}
              >
                Save Vitals Reading
              </Button>
            </div>
          </div>
        ) : null}

        {vitals.length === 0 ? (
          <Text type="secondary" className="block text-sm">
            No vital signs recorded for this consultation yet.
          </Text>
        ) : (
          <div className="space-y-2.5">
            {vitals.map((v) => (
              <div
                key={v.id}
                className={`rounded-lg border p-3 text-xs ${
                  v.isVoided
                    ? "border-slate-200 bg-slate-100/80 opacity-75"
                    : "border-slate-200 bg-white"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">
                      {formatObservedTime(v.recordedAt, timezone)}
                    </span>
                    {v.recordedByName ? (
                      <span className="text-slate-500">
                        by {v.recordedByName}
                      </span>
                    ) : null}
                    {v.isVoided ? (
                      <Tag color="default" className="m-0 text-[11px]">
                        Voided Entry
                      </Tag>
                    ) : null}
                  </div>

                  {canEdit && !v.isVoided ? (
                    <Button
                      size="small"
                      danger
                      icon={<StopOutlined />}
                      onClick={() => {
                        setVoidError(null);
                        setVoidReason("");
                        setVoidTarget(v);
                      }}
                    >
                      Void Reading
                    </Button>
                  ) : null}
                </div>

                <div
                  className={`mt-2 grid gap-2 sm:grid-cols-4 ${
                    v.isVoided ? "line-through text-slate-500" : "text-slate-800"
                  }`}
                >
                  {v.bpSystolicMmhg !== null || v.bpDiastolicMmhg !== null ? (
                    <div>
                      <span className="text-slate-500">BP: </span>
                      <span className="font-mono font-semibold">
                        {v.bpSystolicMmhg ?? "—"}/{v.bpDiastolicMmhg ?? "—"} mmHg
                      </span>
                    </div>
                  ) : null}
                  {v.pulseBpm !== null ? (
                    <div>
                      <span className="text-slate-500">Pulse: </span>
                      <span className="font-mono font-semibold">
                        {v.pulseBpm} bpm
                      </span>
                    </div>
                  ) : null}
                  {v.respiratoryRate !== null ? (
                    <div>
                      <span className="text-slate-500">RR: </span>
                      <span className="font-mono font-semibold">
                        {v.respiratoryRate} /min
                      </span>
                    </div>
                  ) : null}
                  {v.temperatureC !== null ? (
                    <div>
                      <span className="text-slate-500">Temp: </span>
                      <span className="font-mono font-semibold">
                        {v.temperatureC} °C
                      </span>
                    </div>
                  ) : null}
                  {v.spo2Pct !== null ? (
                    <div>
                      <span className="text-slate-500">SpO2: </span>
                      <span className="font-mono font-semibold">
                        {v.spo2Pct}%
                      </span>
                    </div>
                  ) : null}
                  {v.weightKg !== null ? (
                    <div>
                      <span className="text-slate-500">Weight: </span>
                      <span className="font-mono font-semibold">
                        {v.weightKg} kg
                      </span>
                    </div>
                  ) : null}
                  {v.heightCm !== null ? (
                    <div>
                      <span className="text-slate-500">Height: </span>
                      <span className="font-mono font-semibold">
                        {v.heightCm} cm
                      </span>
                    </div>
                  ) : null}
                  {v.bmiKgM2 !== null ? (
                    <div>
                      <span className="text-slate-500">BMI: </span>
                      <span className="font-mono font-semibold">
                        {v.bmiKgM2} kg/m²
                      </span>
                    </div>
                  ) : null}
                </div>

                {v.notes ? (
                  <div className="mt-1.5 text-slate-600">Note: {v.notes}</div>
                ) : null}
                {v.isVoided && v.voidReason ? (
                  <div className="mt-1.5 font-medium text-rose-700">
                    Void Reason: {v.voidReason}
                    {v.voidedByName ? ` (${v.voidedByName})` : ""}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <Modal
        open={voidTarget !== null}
        title="Void Erroneous Vital Observation"
        okText="Void Observation"
        okButtonProps={{ danger: true }}
        onOk={handleConfirmVoid}
        onCancel={() => {
          if (!isPending) setVoidTarget(null);
        }}
        confirmLoading={isPending}
        destroyOnHidden
      >
        <div className="space-y-3 pt-1">
          <p className="text-sm text-slate-700">
            Voiding marks this measurement as entered in error while preserving
            audit attribution. Record a new reading afterwards if needed.
          </p>
          {voidError ? (
            <Alert type="error" showIcon title={voidError} />
          ) : null}
          <div>
            <label
              htmlFor="void-vital-reason"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Reason for Voiding (Required)
            </label>
            <Input
              id="void-vital-reason"
              value={voidReason}
              maxLength={250}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="e.g. Cuff size error; re-measured manually"
            />
          </div>
        </div>
      </Modal>
    </SectionCard>
  );
}
