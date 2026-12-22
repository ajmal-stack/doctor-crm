"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  getAuthenticatedSessionUser,
  getClinicAccessState,
} from "@/lib/auth/guards";
import {
  buildCandidateSlugs,
  type OnboardingFieldErrors,
  type OnboardingFormInput,
  validateClinicSlug,
  validateOnboardingInput,
} from "./validation";

export interface SlugCheckResult {
  ok: boolean;
  available: boolean;
  slug: string;
  suggestedSlug?: string;
  message?: string;
}

export interface CreateClinicActionResult {
  ok: boolean;
  code?:
    | "VALIDATION_ERROR"
    | "UNAUTHENTICATED"
    | "UNVERIFIED_EMAIL"
    | "MEMBERSHIP_RESTRICTED"
    | "ALREADY_ONBOARDED"
    | "DUPLICATE_SLUG"
    | "IDEMPOTENCY_CONFLICT"
    | "PROVISIONING_FAILED";
  message?: string;
  fieldErrors?: OnboardingFieldErrors;
  step?: number;
  suggestedSlug?: string;
  redirectTo?: string;
}

async function findSuggestedAvailableSlug(
  supabase: Awaited<ReturnType<typeof getAuthenticatedSessionUser>>["supabase"],
  baseSlug: string
): Promise<string | undefined> {
  for (const candidate of buildCandidateSlugs(baseSlug)) {
    const { data, error } = await supabase.rpc("check_clinic_slug_available", {
      p_slug: candidate,
    });
    if (!error && data === true) {
      return candidate;
    }
  }
  return undefined;
}

export async function checkSlugAvailabilityAction(
  slugInput: string
): Promise<SlugCheckResult> {
  const slug = (slugInput ?? "").trim().toLowerCase();
  const formatError = validateClinicSlug(slug);
  if (formatError) {
    return {
      ok: false,
      available: false,
      slug,
      message: formatError,
    };
  }

  const { supabase, user } = await getAuthenticatedSessionUser();
  if (!user) {
    return {
      ok: false,
      available: false,
      slug,
      message: "Your session has expired. Please sign in again.",
    };
  }

  if (!user.email_confirmed_at) {
    return {
      ok: false,
      available: false,
      slug,
      message: "Please verify your email address before onboarding.",
    };
  }

  const { data: available, error } = await supabase.rpc(
    "check_clinic_slug_available",
    {
      p_slug: slug,
    }
  );

  if (error) {
    return {
      ok: false,
      available: false,
      slug,
      message: "Could not verify slug availability right now. You can continue and validate on submit.",
    };
  }

  if (available === true) {
    return {
      ok: true,
      available: true,
      slug,
    };
  }

  const suggestedSlug = await findSuggestedAvailableSlug(supabase, slug);
  return {
    ok: true,
    available: false,
    slug,
    suggestedSlug,
    message: suggestedSlug
      ? `The slug "${slug}" is already in use. Try "${suggestedSlug}".`
      : `The slug "${slug}" is already in use. Please choose another.`,
  };
}

export async function createClinicAction(
  input: OnboardingFormInput
): Promise<CreateClinicActionResult> {
  const { supabase, user } = await getAuthenticatedSessionUser();

  if (!user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in to finish creating your clinic.",
      redirectTo: "/login?next=/onboarding",
    };
  }

  if (!user.email_confirmed_at) {
    return {
      ok: false,
      code: "UNVERIFIED_EMAIL",
      message: "Please verify your email address before creating a clinic.",
      redirectTo: "/verify-email",
    };
  }

  const validation = validateOnboardingInput(input);
  if (!validation.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      fieldErrors: validation.fieldErrors,
      step: validation.step,
      message: "Please review and fix the highlighted clinic details.",
    };
  }

  const data = validation.data;
  const accessState = await getClinicAccessState(supabase, user.id);

  if (accessState.status === "restricted") {
    return {
      ok: false,
      code: "MEMBERSHIP_RESTRICTED",
      message:
        "Your clinic membership or clinic access is currently inactive or suspended. Please contact your clinic administrator or platform support.",
    };
  }

  if (accessState.status === "active") {
    const matchingIdempotentClinic = data.idempotencyKey
      ? accessState.activeMemberships.find(
          (membership) =>
            membership.clinics?.created_by === user.id &&
            membership.clinics?.onboarding_idempotency_key ===
              data.idempotencyKey
        )
      : undefined;

    if (!matchingIdempotentClinic) {
      return {
        ok: false,
        code: "ALREADY_ONBOARDED",
        message:
          "An active clinic already exists for your account. Redirecting to your workspace.",
        redirectTo: "/dashboard",
      };
    }
    // Delegate matching idempotent retries to the database RPC so canonical
    // SHA-256 request hash verification confirms or rejects the payload.
  }

  const { data: createdClinic, error } = await supabase.rpc(
    "create_clinic_with_owner",
    {
      p_name: data.clinicName,
      p_slug: data.slug,
      p_email: data.email ?? undefined,
      p_phone: data.phone,
      p_address: data.address ?? undefined,
      p_city: data.city ?? undefined,
      p_state: data.state ?? undefined,
      p_pincode: data.pincode ?? undefined,
      p_timezone: data.timezone,
      p_currency: data.currency,
      p_appointment_duration: data.appointmentDuration,
      p_online_booking_enabled: data.onlineBookingEnabled,
      p_idempotency_key: data.idempotencyKey ?? undefined,
    }
  );

  if (error) {
    const errText = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();

    if (
      errText.includes("idempotency key conflict") ||
      errText.includes("request hash") ||
      (error.code === "23505" && errText.includes("idempotency"))
    ) {
      return {
        ok: false,
        code: "IDEMPOTENCY_CONFLICT",
        message:
          "This onboarding submission conflicts with a previous request for the same idempotency key. Refresh your workspace or review your details before retrying.",
      };
    }

    if (
      error.code === "23505" &&
      (errText.includes("clinics_slug_key") || errText.includes("slug"))
    ) {
      const suggestedSlug = await findSuggestedAvailableSlug(
        supabase,
        data.slug
      );
      return {
        ok: false,
        code: "DUPLICATE_SLUG",
        step: 0,
        suggestedSlug,
        fieldErrors: {
          slug: suggestedSlug
            ? `Workspace slug "${data.slug}" is already taken. Suggested: "${suggestedSlug}".`
            : `Workspace slug "${data.slug}" is already taken. Please choose another.`,
        },
        message:
          "Another clinic is already using that workspace slug. Update it in Step 1 and try again.",
      };
    }

    if (
      errText.includes("already belongs to a clinic") ||
      errText.includes("clinic ownership limit")
    ) {
      const refreshedAccess = await getClinicAccessState(supabase, user.id);
      if (refreshedAccess.status === "restricted") {
        return {
          ok: false,
          code: "MEMBERSHIP_RESTRICTED",
          message:
            "Your existing clinic membership is inactive or suspended. Please contact your clinic administrator.",
        };
      }
      revalidatePath("/", "layout");
      revalidatePath("/dashboard");
      revalidatePath("/onboarding");
      redirect("/dashboard");
    }

    if (error.code === "42501") {
      return {
        ok: false,
        code: "MEMBERSHIP_RESTRICTED",
        message:
          "You are not permitted to create a clinic with the current account status.",
      };
    }

    if (error.code === "23514" || error.code === "22023") {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message:
          "One or more clinic details did not meet validation requirements. Please check your entries.",
      };
    }

    return {
      ok: false,
      code: "PROVISIONING_FAILED",
      message:
        "We could not complete clinic provisioning right now. No partial clinic records were saved. Please try again.",
    };
  }

  if (!createdClinic) {
    return {
      ok: false,
      code: "PROVISIONING_FAILED",
      message:
        "Clinic provisioning did not return a workspace confirmation. Please refresh and check your workspace.",
    };
  }

  revalidatePath("/", "layout");
  revalidatePath("/dashboard");
  revalidatePath("/onboarding");
  redirect("/dashboard?created=1");
}
