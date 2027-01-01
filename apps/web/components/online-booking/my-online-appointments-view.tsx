"use client";

import React, { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CalendarOutlined,
  CloseCircleOutlined,
  EnvironmentOutlined,
  HistoryOutlined,
  LogoutOutlined,
  MedicineBoxOutlined,
  PhoneOutlined,
  ReloadOutlined,
  SwapOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Alert, Button, Empty, Modal, Segmented, Tag } from "antd";
import {
  AppointmentCancelModal,
  AppointmentRescheduleModal,
} from "@/components/appointments/appointment-lifecycle-modals";
import { AppointmentLifecycleTimeline } from "@/components/appointments/appointment-lifecycle-timeline";
import { StatusBadge, type SemanticTone } from "@/components/dashboard/ui-primitives";
import type { AppointmentMutationResultPayload } from "@/lib/appointments/actions";
import {
  evaluatePatientSelfServiceEligibility,
  formatClinicDateLabel,
  formatClinicTimeRange,
  formatCurrencyAmount,
  formatNoticeCutoffLabel,
  getAppointmentChangeReasonLabel,
} from "@/lib/appointments/validation";
import { formatIndianPhoneForDisplay } from "@/lib/onboarding/validation";
import {
  fetchMyOnlineAppointmentEventsAction,
  fetchMyOnlineAppointmentsAction,
  signOutPatientPortalAction,
} from "@/lib/online-booking/actions";
import type {
  OnlineAppointmentEventItem,
  OnlinePortalAppointmentItem,
  OnlinePortalAppointmentsPage,
} from "@/lib/online-booking/data";
import {
  type AppointmentStatus,
  getAppointmentBookingSourceLabel,
  getAppointmentStatusLabel,
  getPatientAccountLinkRelationLabel,
} from "@/lib/rbac/permissions";
import { PatientInlineOtpCard } from "./patient-inline-otp-card";

function getPortalStatusTone(status: AppointmentStatus): SemanticTone {
  switch (status) {
    case "scheduled":
      return "info";
    case "checked_in":
    case "in_progress":
      return "warning";
    case "completed":
      return "success";
    case "cancelled":
    case "no_show":
      return "error";
  }
}

export function MyOnlineAppointmentsView({
  verifiedEmail,
  initialPage,
  initialError,
}: {
  verifiedEmail: string | null;
  initialPage: OnlinePortalAppointmentsPage | null;
  initialError: string | null;
}) {
  const router = useRouter();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [filterMode, setFilterMode] = useState<"upcoming" | "past">("upcoming");

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const [pageData, setPageData] = useState<OnlinePortalAppointmentsPage>(
    initialPage ?? { rows: [], hasMore: false, nextCursor: null }
  );
  const [loadError, setLoadError] = useState<string | null>(initialError);
  const [isLoadingList, startListTransition] = useTransition();
  const [isSigningOut, startSignOutTransition] = useTransition();

  const [expandedHistoryIds, setExpandedHistoryIds] = useState<
    Record<string, boolean>
  >({});
  const [historyByApptId, setHistoryByApptId] = useState<
    Record<string, OnlineAppointmentEventItem[]>
  >({});
  const [historyErrors, setHistoryErrors] = useState<Record<string, string>>({});
  const [loadingHistoryId, setLoadingHistoryId] = useState<string | null>(null);

  const [cancelTarget, setCancelTarget] =
    useState<OnlinePortalAppointmentItem | null>(null);
  const [rescheduleTarget, setRescheduleTarget] =
    useState<OnlinePortalAppointmentItem | null>(null);
  const [reauthOpen, setReauthOpen] = useState(false);

  const [notice, setNotice] = useState<{
    type: "success" | "warning";
    title: string;
    description: string;
  } | null>(null);

  const listRequestSeqRef = useRef(0);

  const loadList = (nextMode: "upcoming" | "past", append = false) => {
    const requestSeq = listRequestSeqRef.current + 1;
    listRequestSeqRef.current = requestSeq;
    setLoadError(null);
    startListTransition(async () => {
      try {
        const res = await fetchMyOnlineAppointmentsAction({
          filterMode: nextMode,
          limit: 25,
          cursor: append ? pageData.nextCursor : null,
        });

        if (listRequestSeqRef.current !== requestSeq) {
          return;
        }

        if (!res.ok || !res.data) {
          setLoadError(
            res.message ?? "Unable to load your online appointments right now."
          );
          return;
        }

        if (append) {
          setPageData((prev) => ({
            rows: [...prev.rows, ...res.data!.rows],
            hasMore: res.data!.hasMore,
            nextCursor: res.data!.nextCursor,
          }));
        } else {
          setPageData(res.data);
        }
      } catch {
        if (listRequestSeqRef.current !== requestSeq) {
          return;
        }
        setLoadError("Unable to load your online appointments right now.");
      }
    });
  };

  const handleTabChange = (nextMode: "upcoming" | "past") => {
    setFilterMode(nextMode);
    loadList(nextMode, false);
  };

  const fetchHistoryEvents = async (clinicId: string, appointmentId: string) => {
    setLoadingHistoryId(appointmentId);
    setHistoryErrors((prev) => {
      const next = { ...prev };
      delete next[appointmentId];
      return next;
    });

    try {
      const res = await fetchMyOnlineAppointmentEventsAction({
        clinicId,
        appointmentId,
      });
      if (!res.ok || !res.data) {
        setHistoryErrors((prev) => ({
          ...prev,
          [appointmentId]: res.message ?? "Unable to load appointment history.",
        }));
      } else {
        setHistoryByApptId((prev) => ({
          ...prev,
          [appointmentId]: res.data!,
        }));
      }
    } catch {
      setHistoryErrors((prev) => ({
        ...prev,
        [appointmentId]: "Unable to load appointment history.",
      }));
    } finally {
      setLoadingHistoryId((curr) => (curr === appointmentId ? null : curr));
    }
  };

  const handleToggleHistory = async (appt: OnlinePortalAppointmentItem) => {
    const currentlyOpen = Boolean(expandedHistoryIds[appt.id]);
    if (currentlyOpen) {
      setExpandedHistoryIds((prev) => ({ ...prev, [appt.id]: false }));
      return;
    }

    setExpandedHistoryIds((prev) => ({ ...prev, [appt.id]: true }));
    if (historyByApptId[appt.id]) {
      return;
    }

    await fetchHistoryEvents(appt.clinicId, appt.id);
  };

  const handleMutationSuccess = (
    actionType: "rescheduled" | "cancelled",
    result: AppointmentMutationResultPayload
  ) => {
    if (result.supersededByLaterChanges) {
      setNotice({
        type: "warning",
        title: "Appointment changed after this update was first recorded",
        description:
          "Your earlier update request completed earlier, and a newer update has been recorded since. Showing your latest appointment list.",
      });
    } else {
      setNotice({
        type: "success",
        title:
          actionType === "rescheduled"
            ? `Appointment ${result.appointmentCode} rescheduled`
            : `Appointment ${result.appointmentCode} cancelled`,
        description:
          actionType === "rescheduled"
            ? `Updated to ${formatClinicDateLabel(result.appointmentDate, result.timezone)} · ${formatClinicTimeRange(result.startAt, result.endAt, result.timezone)}.`
            : "Your slot has been released cleanly.",
      });
    }

    setHistoryByApptId((prev) => {
      const next = { ...prev };
      delete next[result.id];
      return next;
    });
    if (expandedHistoryIds[result.id]) {
      void fetchHistoryEvents(result.clinicId, result.id);
    }
    loadList(filterMode, false);
    router.refresh();
  };

  const handleSignOut = () => {
    startSignOutTransition(async () => {
      try {
        await signOutPatientPortalAction();
      } finally {
        setPageData({ rows: [], hasMore: false, nextCursor: null });
        setExpandedHistoryIds({});
        setHistoryByApptId({});
        setHistoryErrors({});
        setCancelTarget(null);
        setRescheduleTarget(null);
        setReauthOpen(false);
        setNotice(null);
        setLoadError(null);
        if (typeof window !== "undefined") {
          window.location.replace("/my-appointments");
          return;
        }
        router.refresh();
      }
    });
  };

  if (!verifiedEmail) {
    return (
      <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 sm:py-12">
        <div className="mx-auto max-w-lg space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-800">
              <MedicineBoxOutlined />
              <span>Patient Self-Service Portal</span>
            </div>
            <h1 className="mt-3 text-xl font-bold text-slate-900 sm:text-2xl">
              My Online Appointments
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">
              View upcoming bookings, review consultation updates, reschedule eligible slots, or cancel an appointment.
            </p>
            <div className="mt-5">
              <PatientInlineOtpCard mode="portal" />
            </div>
            <div className="mt-5 border-t border-slate-200 pt-4 text-xs text-slate-500">
              Need to book a new visit? Use your clinic&apos;s public booking link or{" "}
              <Link href="/" className="font-medium text-teal-700 hover:underline">
                return to home
              </Link>
              .
            </div>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 px-3 py-5 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-800">
                <CalendarOutlined />
                <span>Verified Online Appointments Portal</span>
              </div>
              <h1 className="m-0 text-xl font-bold text-slate-900 sm:text-2xl">
                My Online Appointments
              </h1>
              <p className="m-0 text-xs text-slate-600 sm:text-sm">
                Signed in as <strong className="text-slate-900">{verifiedEmail}</strong>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                icon={<ReloadOutlined />}
                loading={isLoadingList}
                onClick={() => loadList(filterMode, false)}
              >
                Refresh
              </Button>
              <Button
                icon={<LogoutOutlined />}
                loading={isSigningOut}
                onClick={handleSignOut}
              >
                Sign Out
              </Button>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <Segmented
              value={filterMode}
              disabled={isLoadingList}
              onChange={(val) =>
                handleTabChange(val === "past" ? "past" : "upcoming")
              }
              options={[
                { label: "Active & Upcoming", value: "upcoming" },
                { label: "Past & Cancelled", value: "past" },
              ]}
            />
            <span className="text-xs text-slate-500">
              Showing {pageData.rows.length} appointment
              {pageData.rows.length === 1 ? "" : "s"}
            </span>
          </div>
        </header>

        {notice ? (
          <Alert
            type={notice.type}
            showIcon
            closable
            onClose={() => setNotice(null)}
            className="rounded-lg"
            title={notice.title}
            description={notice.description}
          />
        ) : null}

        {loadError ? (
          <Alert
            type="warning"
            showIcon
            className="rounded-lg"
            title="Unable to load online appointments"
            description={loadError}
          />
        ) : null}

        {pageData.rows.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center shadow-2xs">
            <Empty
              description={
                filterMode === "upcoming"
                  ? "You have no active or upcoming online appointments."
                  : "No past or cancelled online appointments found."
              }
            />
            <p className="mt-2 text-xs text-slate-500">
              To book a consultation, open your clinic&apos;s public booking page link.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {pageData.rows.map((appt) => {
              const eligibility = evaluatePatientSelfServiceEligibility({
                status: appt.status,
                startAtIso: appt.startAt,
                nowMs,
                allowPatientSelfCancellation: appt.allowPatientSelfCancellation,
                allowPatientSelfRescheduling: appt.allowPatientSelfRescheduling,
                patientCancellationCutoffMinutes:
                  appt.patientCancellationCutoffMinutes,
                patientRescheduleCutoffMinutes:
                  appt.patientRescheduleCutoffMinutes,
                maxPatientReschedulesPerAppointment:
                  appt.maxPatientReschedulesPerAppointment,
                patientRescheduleCount: appt.patientRescheduleCount,
                rescheduleCount: appt.rescheduleCount,
                clinicOnlineBookingEnabled: appt.clinicOnlineBookingEnabled,
                doctorOnlineBookingEnabled: appt.doctorOnlineBookingEnabled,
                doctorStatus: appt.doctorStatus,
                doctorMemberStatus: appt.doctorMemberStatus,
                patientStatus: appt.patientStatus,
              });

              const historyOpen = Boolean(expandedHistoryIds[appt.id]);
              const events = historyByApptId[appt.id] ?? [];

              return (
                <article
                  key={appt.id}
                  className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-teal-800">
                          {appt.appointmentCode}
                        </span>
                        <StatusBadge
                          label={getAppointmentStatusLabel(appt.status)}
                          tone={getPortalStatusTone(appt.status)}
                        />
                        <Tag color="green" className="m-0 text-[11px]">
                          {getAppointmentBookingSourceLabel(appt.bookingSource)}
                        </Tag>
                        {appt.rescheduleCount > 0 ? (
                          <Tag color="purple" className="m-0 text-[11px]">
                            Rescheduled {appt.rescheduleCount}x
                          </Tag>
                        ) : null}
                      </div>
                      <h2 className="m-0 text-base font-semibold text-slate-900">
                        {appt.clinicName} — {appt.doctorProfessionalName}
                      </h2>
                      <p className="m-0 text-xs text-slate-600">
                        {appt.doctorSpecialization} · {appt.doctorQualifications}
                      </p>
                    </div>
                    <div className="text-left text-xs text-slate-600 sm:text-right">
                      <div className="font-semibold text-slate-900">
                        {formatClinicDateLabel(appt.appointmentDate, appt.timezone)}
                      </div>
                      <div>
                        {formatClinicTimeRange(
                          appt.startAt,
                          appt.endAt,
                          appt.timezone
                        )}{" "}
                        ({appt.appointmentDurationMinutes} min)
                      </div>
                      <div className="mt-0.5 font-medium text-teal-800">
                        {formatCurrencyAmount(appt.consultationFee, appt.currency)}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 grid gap-2 text-xs text-slate-600 sm:grid-cols-2">
                    <div className="flex items-center gap-1.5">
                      <UserOutlined className="text-slate-400" />
                      <span>
                        Patient:{" "}
                        <strong className="text-slate-900">
                          {appt.patientFullName}
                        </strong>{" "}
                        ({appt.patientCode} ·{" "}
                        {getPatientAccountLinkRelationLabel(
                          appt.relationshipLabel
                        )}
                        )
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {[appt.clinicCity, appt.clinicState]
                        .filter(Boolean)
                        .join(", ") ? (
                        <span className="inline-flex items-center gap-1">
                          <EnvironmentOutlined className="text-slate-400" />
                          <span>
                            {[appt.clinicCity, appt.clinicState]
                              .filter(Boolean)
                              .join(", ")}
                          </span>
                        </span>
                      ) : null}
                      {appt.publicBookingContactPhone ? (
                        <span className="inline-flex items-center gap-1">
                          <PhoneOutlined className="text-slate-400" />
                          <span>
                            {formatIndianPhoneForDisplay(
                              appt.publicBookingContactPhone
                            )}
                          </span>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {appt.status === "cancelled" ? (
                    <Alert
                      type="error"
                      showIcon
                      className="mt-3 rounded-lg"
                      title={`Cancelled (${getAppointmentChangeReasonLabel(
                        appt.cancellationReasonCode
                      )})`}
                    />
                  ) : appt.status === "checked_in" ? (
                    <Alert
                      type="info"
                      showIcon
                      className="mt-3 rounded-lg"
                      title="Checked In at Clinic Desk"
                      description="Your arrival has been recorded for today's consultation queue. Self-service cancellation and rescheduling are disabled once checked in."
                    />
                  ) : (
                    <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                      <span>
                        Cancel window:{" "}
                        <strong>
                          {formatNoticeCutoffLabel(
                            appt.patientCancellationCutoffMinutes
                          )}
                        </strong>{" "}
                        · Reschedule window:{" "}
                        <strong>
                          {formatNoticeCutoffLabel(
                            appt.patientRescheduleCutoffMinutes
                          )}
                        </strong>{" "}
                        · Remaining reschedules:{" "}
                        <strong>
                          {eligibility.reschedulesRemaining}/
                          {appt.maxPatientReschedulesPerAppointment}
                        </strong>
                      </span>
                      {eligibility.rescheduleBlockReason ||
                      eligibility.cancelBlockReason ? (
                        <div className="mt-1 text-slate-500">
                          {eligibility.rescheduleBlockReason ??
                            eligibility.cancelBlockReason}
                        </div>
                      ) : null}
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/book/${encodeURIComponent(appt.clinicSlug)}/confirmation/${appt.id}`}
                      >
                        <Button size="small">View Confirmation</Button>
                      </Link>
                      <Button
                        size="small"
                        icon={<HistoryOutlined />}
                        loading={loadingHistoryId === appt.id}
                        onClick={() => handleToggleHistory(appt)}
                      >
                        {historyOpen ? "Hide History" : "View History"}
                      </Button>
                    </div>

                    {appt.status === "scheduled" ||
                    appt.status === "checked_in" ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="small"
                          icon={<SwapOutlined />}
                          disabled={!eligibility.canReschedule}
                          title={eligibility.rescheduleBlockReason ?? undefined}
                          onClick={() => setRescheduleTarget(appt)}
                        >
                          Reschedule
                        </Button>
                        <Button
                          size="small"
                          danger
                          icon={<CloseCircleOutlined />}
                          disabled={!eligibility.canCancel}
                          title={eligibility.cancelBlockReason ?? undefined}
                          onClick={() => setCancelTarget(appt)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {historyOpen ? (
                    <div className="mt-4 border-t border-slate-200 pt-4">
                      {historyErrors[appt.id] ? (
                        <Alert
                          type="warning"
                          showIcon
                          className="rounded-lg"
                          title={historyErrors[appt.id]}
                        />
                      ) : loadingHistoryId === appt.id ? (
                        <div className="text-xs text-slate-500">
                          Loading lifecycle timeline...
                        </div>
                      ) : (
                        <AppointmentLifecycleTimeline
                          events={events}
                          showStaffRole={false}
                        />
                      )}
                    </div>
                  ) : null}
                </article>
              );
            })}

            {pageData.hasMore ? (
              <div className="flex justify-center pt-2">
                <Button
                  loading={isLoadingList}
                  onClick={() => loadList(filterMode, true)}
                >
                  Load Older Appointments
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {cancelTarget ? (
        <AppointmentCancelModal
          open
          onClose={() => setCancelTarget(null)}
          mode="patient"
          clinicId={cancelTarget.clinicId}
          clinicSlug={cancelTarget.clinicSlug}
          appointment={{
            id: cancelTarget.id,
            appointmentCode: cancelTarget.appointmentCode,
            patientFullName: cancelTarget.patientFullName,
            doctorProfessionalName: cancelTarget.doctorProfessionalName,
            appointmentDate: cancelTarget.appointmentDate,
            startAt: cancelTarget.startAt,
            endAt: cancelTarget.endAt,
            appointmentDurationMinutes:
              cancelTarget.appointmentDurationMinutes,
            consultationFee: cancelTarget.consultationFee,
            currency: cancelTarget.currency,
            timezone: cancelTarget.timezone,
            scheduleVersion: cancelTarget.scheduleVersion,
            version: cancelTarget.version,
            rescheduleCount: cancelTarget.rescheduleCount,
            patientRescheduleCount: cancelTarget.patientRescheduleCount,
          }}
          onSuccess={(result) => handleMutationSuccess("cancelled", result)}
          onReauthRequired={() => {
            setCancelTarget(null);
            setReauthOpen(true);
          }}
        />
      ) : null}

      {rescheduleTarget ? (
        <AppointmentRescheduleModal
          open
          onClose={() => setRescheduleTarget(null)}
          mode="patient"
          clinicId={rescheduleTarget.clinicId}
          clinicSlug={rescheduleTarget.clinicSlug}
          clinicToday={new Intl.DateTimeFormat("en-CA", {
            timeZone: rescheduleTarget.timezone || "Asia/Kolkata",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(new Date(nowMs))}
          maxAdvanceDays={30}
          appointment={{
            id: rescheduleTarget.id,
            appointmentCode: rescheduleTarget.appointmentCode,
            patientFullName: rescheduleTarget.patientFullName,
            doctorProfessionalName: rescheduleTarget.doctorProfessionalName,
            appointmentDate: rescheduleTarget.appointmentDate,
            startAt: rescheduleTarget.startAt,
            endAt: rescheduleTarget.endAt,
            appointmentDurationMinutes:
              rescheduleTarget.appointmentDurationMinutes,
            consultationFee: rescheduleTarget.consultationFee,
            currency: rescheduleTarget.currency,
            timezone: rescheduleTarget.timezone,
            scheduleVersion: rescheduleTarget.scheduleVersion,
            version: rescheduleTarget.version,
            rescheduleCount: rescheduleTarget.rescheduleCount,
            patientRescheduleCount: rescheduleTarget.patientRescheduleCount,
          }}
          onSuccess={(result) => handleMutationSuccess("rescheduled", result)}
          onReauthRequired={() => {
            setRescheduleTarget(null);
            setReauthOpen(true);
          }}
        />
      ) : null}

      <Modal
        open={reauthOpen}
        onCancel={() => setReauthOpen(false)}
        footer={null}
        title="Verify Your Email Session"
        width={480}
        destroyOnHidden
      >
        <PatientInlineOtpCard
          mode="reauth"
          fixedEmail={verifiedEmail}
          onVerified={() => setReauthOpen(false)}
        />
      </Modal>
    </main>
  );
}
