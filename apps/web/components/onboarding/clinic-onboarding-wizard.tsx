"use client";

import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckOutlined,
  MedicineBoxOutlined,
} from "@ant-design/icons";
import { Alert, App as AntdApp, Button, Card, Form, Space, Steps, Typography } from "antd";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { LogoutButton } from "@/components/auth/logout-button";
import {
  checkSlugAvailabilityAction,
  createClinicAction,
} from "@/lib/onboarding/actions";
import {
  DEFAULT_APPOINTMENT_DURATION,
  DEFAULT_CLINIC_CURRENCY,
  DEFAULT_CLINIC_TIMEZONE,
  generateClinicSlug,
  normalizeClinicSlug,
  type OnboardingFieldErrors,
  type OnboardingFormInput,
} from "@/lib/onboarding/validation";
import {
  type SlugAvailabilityState,
  StepClinicInfo,
} from "./step-clinic-info";
import { StepClinicPreferences } from "./step-clinic-preferences";
import { StepContactLocation } from "./step-contact-location";
import { StepReviewConfirm } from "./step-review-confirm";

const { Text, Title } = Typography;

const STEP_ITEMS = [
  { title: "Clinic Info", content: "Name & slug" },
  { title: "Contact", content: "Phone & address" },
  { title: "Preferences", content: "Slots & defaults" },
  { title: "Review", content: "Confirm & create" },
];

const STEP_FIELD_NAMES: Record<number, Array<keyof OnboardingFormInput>> = {
  0: ["clinicName", "slug"],
  1: ["phone", "email", "address", "city", "state", "pincode"],
  2: ["appointmentDuration"],
};

function isNextRedirectError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const digest = (error as { digest?: unknown }).digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

function createIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "00000000-0000-4000-8000-000000000000";
}

export function ClinicOnboardingWizard({
  ownerName,
  ownerEmail,
}: {
  ownerName: string;
  ownerEmail: string;
}) {
  const router = useRouter();
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<OnboardingFormInput>();

  const [currentStep, setCurrentStep] = useState(0);
  const [wizardValues, setWizardValues] = useState<OnboardingFormInput>({
    clinicName: "",
    slug: "",
    phone: "",
    email: "",
    address: "",
    city: "",
    state: undefined,
    pincode: "",
    appointmentDuration: DEFAULT_APPOINTMENT_DURATION,
    timezone: DEFAULT_CLINIC_TIMEZONE,
    currency: DEFAULT_CLINIC_CURRENCY,
  });

  const [slugCustomized, setSlugCustomized] = useState(false);
  const [slugStatus, setSlugStatus] = useState<SlugAvailabilityState>({
    state: "idle",
  });
  const [actionError, setActionError] = useState<string | null>(null);
  const [isCheckingStep, setIsCheckingStep] = useState(false);
  const [isPending, startTransition] = useTransition();

  const inFlightRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const applyErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (applyErrorTimerRef.current) {
        clearTimeout(applyErrorTimerRef.current);
      }
    };
  }, []);

  const getIdempotencyKey = () => {
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = createIdempotencyKey();
    }
    return idempotencyKeyRef.current;
  };

  const syncWizardValues = (
    overrides?: Partial<OnboardingFormInput>
  ): OnboardingFormInput => {
    const merged: OnboardingFormInput = {
      ...wizardValues,
      ...form.getFieldsValue(true),
      ...overrides,
    };
    setWizardValues(merged);
    return merged;
  };

  const handleClinicNameChange = (value: string) => {
    if (slugCustomized) {
      return;
    }
    const generated = generateClinicSlug(value);
    form.setFieldValue("slug", generated);
    setWizardValues((prev) => ({
      ...prev,
      clinicName: value,
      slug: generated,
    }));
    setSlugStatus({ state: "idle" });
  };

  const handleSlugChange = (value: string) => {
    const normalized = value.toLowerCase().replace(/[^a-z0-9-]/g, "");
    form.setFieldValue("slug", normalized);
    setSlugCustomized(normalized.trim().length > 0);
    setWizardValues((prev) => ({
      ...prev,
      slug: normalized,
    }));
    setSlugStatus({ state: "idle" });
  };

  const handleApplySuggestedSlug = (suggestedSlug: string) => {
    form.setFields([
      {
        name: "slug",
        value: suggestedSlug,
        errors: [],
      },
    ]);
    setSlugCustomized(true);
    setWizardValues((prev) => ({
      ...prev,
      slug: suggestedSlug,
    }));
    setSlugStatus({
      state: "available",
      checkedSlug: suggestedSlug,
    });
    setActionError(null);
  };

  const handleJumpToStep = (targetStep: number) => {
    if (isPending || isCheckingStep) {
      return;
    }
    const snapshot = syncWizardValues();
    form.setFieldsValue(snapshot);
    setActionError(null);
    setCurrentStep(targetStep);
  };

  const handlePrevious = () => {
    if (currentStep === 0 || isPending || isCheckingStep) {
      return;
    }
    handleJumpToStep(currentStep - 1);
  };

  const handleContinue = async () => {
    if (isPending || isCheckingStep) {
      return;
    }

    setActionError(null);
    const fields = STEP_FIELD_NAMES[currentStep];

    try {
      await form.validateFields(fields);
    } catch {
      return;
    }

    if (currentStep === 0) {
      const rawSlug = String(form.getFieldValue("slug") ?? "");
      const cleanSlug = normalizeClinicSlug(rawSlug);
      if (cleanSlug !== rawSlug) {
        form.setFieldValue("slug", cleanSlug);
      }

      setIsCheckingStep(true);
      setSlugStatus({ state: "checking", checkedSlug: cleanSlug });

      try {
        const slugCheck = await checkSlugAvailabilityAction(cleanSlug);
        if (slugCheck.ok && !slugCheck.available) {
          const conflictMsg =
            slugCheck.message ?? "This workspace slug is already taken.";
          setSlugStatus({
            state: "taken",
            checkedSlug: cleanSlug,
            suggestedSlug: slugCheck.suggestedSlug,
            message: conflictMsg,
          });
          form.setFields([{ name: "slug", errors: [conflictMsg] }]);
          return;
        }

        if (slugCheck.ok && slugCheck.available) {
          setSlugStatus({
            state: "available",
            checkedSlug: cleanSlug,
          });
        } else {
          setSlugStatus({
            state: "error",
            checkedSlug: cleanSlug,
            message: slugCheck.message,
          });
        }
      } catch {
        setSlugStatus({ state: "idle" });
      } finally {
        setIsCheckingStep(false);
      }
    }

    const updated = syncWizardValues();
    form.setFieldsValue(updated);
    setCurrentStep((prev) => Math.min(prev + 1, STEP_ITEMS.length - 1));
  };

  const applyServerFieldErrors = (
    fieldErrors: OnboardingFieldErrors,
    targetStep?: number
  ) => {
    const entries = Object.entries(fieldErrors)
      .filter(([, err]) => Boolean(err))
      .map(([name, err]) => ({
        name: name as keyof OnboardingFormInput,
        errors: [err as string],
      }));

    if (typeof targetStep === "number" && targetStep !== currentStep) {
      const snapshot = syncWizardValues();
      setCurrentStep(targetStep);
      if (applyErrorTimerRef.current) {
        clearTimeout(applyErrorTimerRef.current);
      }
      applyErrorTimerRef.current = setTimeout(() => {
        form.setFieldsValue(snapshot);
        if (entries.length > 0) {
          form.setFields(entries);
        }
      }, 0);
      return;
    }

    if (entries.length > 0) {
      form.setFields(entries);
    }
  };

  const handleFinalSubmit = () => {
    if (inFlightRef.current || isPending || isCheckingStep) {
      return;
    }

    const snapshot = syncWizardValues();
    setActionError(null);
    inFlightRef.current = true;

    const payload: OnboardingFormInput = {
      clinicName: snapshot.clinicName,
      slug: snapshot.slug,
      phone: snapshot.phone,
      email: snapshot.email,
      address: snapshot.address,
      city: snapshot.city,
      state: snapshot.state,
      pincode: snapshot.pincode,
      appointmentDuration:
        snapshot.appointmentDuration ?? DEFAULT_APPOINTMENT_DURATION,
      timezone: DEFAULT_CLINIC_TIMEZONE,
      currency: DEFAULT_CLINIC_CURRENCY,
      idempotencyKey: getIdempotencyKey(),
    };

    startTransition(async () => {
      try {
        const result = await createClinicAction(payload);
        if (!result) {
          return;
        }

        if (result.redirectTo && !result.ok) {
          if (result.message) {
            message.info(result.message);
          }
          router.push(result.redirectTo);
          return;
        }

        if (!result.ok) {
          if (result.code === "DUPLICATE_SLUG") {
            setSlugStatus({
              state: "taken",
              checkedSlug: snapshot.slug,
              suggestedSlug: result.suggestedSlug,
              message: result.fieldErrors?.slug ?? result.message,
            });
            // Rotate idempotency key only if the user needs to modify slug and submit fresh.
            idempotencyKeyRef.current = null;
          } else if (result.code === "IDEMPOTENCY_CONFLICT") {
            idempotencyKeyRef.current = null;
          }

          if (result.fieldErrors) {
            applyServerFieldErrors(result.fieldErrors, result.step);
          }

          const errorMessage =
            result.message ??
            "Unable to create clinic right now. Please try again.";
          setActionError(errorMessage);
          message.error(errorMessage);
        }
      } catch (error) {
        if (isNextRedirectError(error)) {
          throw error;
        }
        const networkMsg =
          "Network interruption while creating your clinic. Click Create Clinic again to safely retry without duplicates.";
        setActionError(networkMsg);
        message.error(networkMsg);
      } finally {
        inFlightRef.current = false;
      }
    });
  };

  const selectedDuration =
    wizardValues.appointmentDuration ?? DEFAULT_APPOINTMENT_DURATION;
  const busy = isPending || isCheckingStep;

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Space size="middle" align="center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-white shadow-sm">
              <MedicineBoxOutlined className="text-xl" />
            </div>
            <div>
              <Title level={3} className="!mb-0">
                Set up your clinic
              </Title>
              <Text type="secondary">
                Signed in as {ownerName || ownerEmail}
              </Text>
            </div>
          </Space>

          <LogoutButton />
        </div>

        <Card className="rounded-2xl border-slate-200 shadow-sm">
          <div className="space-y-6">
            <Steps
              current={currentStep}
              size="small"
              items={STEP_ITEMS}
              className="w-full"
            />

            {actionError && (
              <Alert type="error" showIcon title={actionError} />
            )}

            <Form<OnboardingFormInput>
              form={form}
              layout="vertical"
              requiredMark={false}
              noValidate
              preserve
              initialValues={wizardValues}
              onValuesChange={(_, allValues) => {
                setWizardValues((prev) => ({
                  ...prev,
                  ...allValues,
                }));
              }}
              onFinish={() => {
                if (currentStep < STEP_ITEMS.length - 1) {
                  void handleContinue();
                  return;
                }
                handleFinalSubmit();
              }}
            >
              {currentStep === 0 && (
                <StepClinicInfo
                  ownerName={ownerName}
                  ownerEmail={ownerEmail}
                  slugPreview={wizardValues.slug}
                  slugStatus={slugStatus}
                  isSubmitting={busy}
                  onClinicNameChange={handleClinicNameChange}
                  onSlugChange={handleSlugChange}
                  onApplySuggestedSlug={handleApplySuggestedSlug}
                />
              )}

              {currentStep === 1 && (
                <StepContactLocation isSubmitting={busy} />
              )}

              {currentStep === 2 && (
                <StepClinicPreferences
                  selectedDuration={selectedDuration}
                  isSubmitting={busy}
                />
              )}

              {currentStep === 3 && (
                <StepReviewConfirm
                  values={wizardValues}
                  ownerName={ownerName}
                  ownerEmail={ownerEmail}
                  isSubmitting={busy}
                  onEditStep={handleJumpToStep}
                />
              )}

              <div className="mt-6 flex flex-col-reverse gap-3 border-t border-slate-200 pt-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  {currentStep > 0 && (
                    <Button
                      size="large"
                      icon={<ArrowLeftOutlined />}
                      onClick={handlePrevious}
                      disabled={busy}
                      className="w-full sm:w-auto"
                    >
                      Previous
                    </Button>
                  )}
                </div>

                <div className="flex w-full sm:w-auto">
                  {currentStep < STEP_ITEMS.length - 1 ? (
                    <Button
                      type="primary"
                      htmlType="submit"
                      size="large"
                      icon={<ArrowRightOutlined />}
                      iconPlacement="end"
                      loading={isCheckingStep}
                      disabled={busy}
                      className="w-full sm:w-auto"
                    >
                      Continue
                    </Button>
                  ) : (
                    <Button
                      type="primary"
                      htmlType="submit"
                      size="large"
                      icon={<CheckOutlined />}
                      loading={isPending}
                      disabled={busy}
                      className="w-full sm:w-auto"
                    >
                      {isPending ? "Creating Clinic..." : "Create Clinic"}
                    </Button>
                  )}
                </div>
              </div>
            </Form>
          </div>
        </Card>
      </div>
    </main>
  );
}
