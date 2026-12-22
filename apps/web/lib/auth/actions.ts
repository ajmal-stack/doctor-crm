"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import {
  getRecoverySessionState,
  RECOVERY_FLOW_COOKIE,
  resolvePostAuthPath,
} from "./guards";
import { sanitizeRedirectPath } from "./redirects";
import {
  type AuthFieldErrors,
  normalizeEmail,
  validateConfirmPassword,
  validateEmail,
  validateLoginPassword,
  validatePassword,
  validateRegisterInput,
} from "./validation";

export interface AuthActionResult {
  ok: boolean;
  message?: string;
  fieldErrors?: AuthFieldErrors;
  needsVerification?: boolean;
  email?: string;
}

async function getRequestOrigin(): Promise<string> {
  const configuredUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (configuredUrl) {
    try {
      const parsed = new URL(configuredUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed env var and inspect validated request headers.
    }
  }

  const headerStore = await headers();
  const hostHeader = headerStore.get("x-forwarded-host") ?? headerStore.get("host");
  const validHost =
    hostHeader && /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(hostHeader)
      ? hostHeader
      : null;

  const originHeader = headerStore.get("origin");
  if (originHeader && validHost) {
    try {
      const parsed = new URL(originHeader);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.host === validHost
      ) {
        return parsed.origin;
      }
    } catch {
      // Ignore invalid origin header.
    }
  }

  if (validHost) {
    const forwardedProto = headerStore.get("x-forwarded-proto");
    const proto =
      forwardedProto === "https" || forwardedProto === "http"
        ? forwardedProto
        : validHost.startsWith("localhost") || validHost.startsWith("127.0.0.1")
          ? "http"
          : "https";
    return `${proto}://${validHost}`;
  }

  return "http://localhost:3000";
}

function isRateLimitError(error: {
  status?: number;
  code?: string;
  message?: string;
}): boolean {
  return (
    error.status === 429 ||
    error.code === "over_email_send_rate_limit" ||
    error.code === "over_request_rate_limit" ||
    Boolean(error.message?.toLowerCase().includes("rate limit"))
  );
}

export async function loginAction(input: {
  email: string;
  password: string;
  next?: string | null;
}): Promise<AuthActionResult> {
  const email = normalizeEmail(input.email ?? "");
  const password = input.password ?? "";

  const emailError = validateEmail(email);
  const passwordError = validateLoginPassword(password);
  if (emailError || passwordError) {
    return {
      ok: false,
      fieldErrors: {
        ...(emailError ? { email: emailError } : {}),
        ...(passwordError ? { password: passwordError } : {}),
      },
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    if (isRateLimitError(error)) {
      return {
        ok: false,
        message: "Too many sign-in attempts. Please wait a moment and try again.",
      };
    }

    if (error.code === "email_not_confirmed") {
      return {
        ok: false,
        needsVerification: true,
        email,
        message: "Please verify your email address before signing in.",
      };
    }

    return {
      ok: false,
      message: "Invalid email or password.",
    };
  }

  if (!data.user) {
    return {
      ok: false,
      message: "Unable to sign in right now. Please try again.",
    };
  }

  if (!data.user.email_confirmed_at) {
    await supabase.auth.signOut();
    return {
      ok: false,
      needsVerification: true,
      email,
      message: "Please verify your email address before signing in.",
    };
  }

  const cookieStore = await cookies();
  cookieStore.delete(RECOVERY_FLOW_COOKIE);

  const safeNext = sanitizeRedirectPath(input.next, "/post-auth");
  const destination = await resolvePostAuthPath(
    supabase,
    data.user.id,
    safeNext.startsWith("/reset-password") ? "/post-auth" : safeNext
  );

  revalidatePath("/", "layout");
  redirect(destination);
}

export async function registerAction(input: {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
  termsAccepted: boolean;
}): Promise<AuthActionResult> {
  const fullName = (input.fullName ?? "").trim();
  const email = normalizeEmail(input.email ?? "");
  const password = input.password ?? "";
  const confirmPassword = input.confirmPassword ?? "";
  const termsAccepted = input.termsAccepted === true;

  const fieldErrors = validateRegisterInput({
    fullName,
    email,
    password,
    confirmPassword,
    termsAccepted,
  });

  if (fieldErrors) {
    return { ok: false, fieldErrors };
  }

  const origin = await getRequestOrigin();
  const supabase = await createClient();

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        full_name: fullName,
      },
      emailRedirectTo: `${origin}/auth/callback?next=/onboarding`,
    },
  });

  if (error) {
    if (isRateLimitError(error)) {
      return {
        ok: false,
        message:
          "Too many verification email requests. Please wait before trying again.",
      };
    }

    if (error.code === "email_address_not_authorized") {
      return {
        ok: false,
        message:
          "Verification email could not be delivered because this Supabase project uses built-in SMTP (restricted to project team members). Configure custom SMTP or use an authorized address.",
      };
    }

    if (error.code === "weak_password") {
      return {
        ok: false,
        fieldErrors: {
          password:
            "Password does not meet security requirements. Use a stronger password.",
        },
      };
    }

    if (error.code === "user_already_exists") {
      redirect(`/verify-email?email=${encodeURIComponent(email)}`);
    }

    return {
      ok: false,
      message:
        "Unable to complete registration. Please check your details and try again.",
    };
  }

  // Never bypass email verification even if a session is returned unexpectedly without confirmation.
  if (data.session && data.user?.email_confirmed_at) {
    const destination = await resolvePostAuthPath(supabase, data.user.id);
    revalidatePath("/", "layout");
    redirect(destination);
  }

  if (data.session) {
    await supabase.auth.signOut();
  }

  redirect(`/verify-email?email=${encodeURIComponent(email)}`);
}

export async function forgotPasswordAction(input: {
  email: string;
}): Promise<AuthActionResult> {
  const email = normalizeEmail(input.email ?? "");
  const emailError = validateEmail(email);

  if (emailError) {
    return {
      ok: false,
      fieldErrors: { email: emailError },
    };
  }

  const origin = await getRequestOrigin();
  const supabase = await createClient();

  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${origin}/auth/callback?next=/reset-password`,
  });

  if (error) {
    if (isRateLimitError(error)) {
      return {
        ok: false,
        message:
          "Too many password reset requests. Please wait before trying again.",
      };
    }

    if (error.code === "email_address_not_authorized") {
      return {
        ok: false,
        message:
          "Password reset email could not be delivered because this Supabase project uses built-in SMTP (restricted to project team members). Configure custom SMTP in Supabase Auth settings.",
      };
    }
  }

  return {
    ok: true,
    message:
      "If an account exists for that email address, we have sent password recovery instructions.",
  };
}

export async function resetPasswordAction(input: {
  password: string;
  confirmPassword: string;
}): Promise<AuthActionResult> {
  const password = input.password ?? "";
  const confirmPassword = input.confirmPassword ?? "";

  const passwordError = validatePassword(password);
  const confirmError = validateConfirmPassword(password, confirmPassword);
  if (passwordError || confirmError) {
    return {
      ok: false,
      fieldErrors: {
        ...(passwordError ? { password: passwordError } : {}),
        ...(confirmError ? { confirmPassword: confirmError } : {}),
      },
    };
  }

  const { isRecovery, isOrdinaryAuthenticatedSession, user, supabase } =
    await getRecoverySessionState();

  if (!user || !isRecovery) {
    return {
      ok: false,
      message: isOrdinaryAuthenticatedSession
        ? "A password recovery link is required to reset your password here. Request a reset link via Forgot Password."
        : "Your password recovery session is missing or expired. Request a new reset link.",
    };
  }

  const { error } = await supabase.auth.updateUser({ password });

  if (error) {
    if (error.code === "same_password") {
      return {
        ok: false,
        fieldErrors: {
          password: "New password must be different from your current password.",
        },
      };
    }

    if (error.code === "weak_password") {
      return {
        ok: false,
        fieldErrors: {
          password: "Password does not meet security requirements.",
        },
      };
    }

    if (isRateLimitError(error)) {
      return {
        ok: false,
        message: "Too many password update attempts. Please wait and try again.",
      };
    }

    return {
      ok: false,
      message: "Unable to update password. Please request a fresh recovery link.",
    };
  }

  const cookieStore = await cookies();
  cookieStore.delete(RECOVERY_FLOW_COOKIE);

  try {
    await supabase.auth.signOut({ scope: "others" });
  } catch {
    // Non-fatal if global/other session revocation fails.
  }

  const destination = await resolvePostAuthPath(supabase, user.id);
  revalidatePath("/", "layout");
  redirect(destination);
}

export async function resendVerificationAction(input: {
  email: string;
}): Promise<AuthActionResult> {
  const email = normalizeEmail(input.email ?? "");
  const emailError = validateEmail(email);

  if (emailError) {
    return {
      ok: false,
      fieldErrors: { email: emailError },
    };
  }

  const origin = await getRequestOrigin();
  const supabase = await createClient();

  const { error } = await supabase.auth.resend({
    type: "signup",
    email,
    options: {
      emailRedirectTo: `${origin}/auth/callback?next=/onboarding`,
    },
  });

  if (error) {
    if (isRateLimitError(error)) {
      return {
        ok: false,
        message:
          "Too many verification email requests. Please wait a few minutes before trying again.",
      };
    }

    if (error.code === "email_address_not_authorized") {
      return {
        ok: false,
        message:
          "Verification email could not be sent because this Supabase project uses built-in SMTP (restricted to project team members).",
      };
    }
  }

  return {
    ok: true,
    message:
      "If an unverified account exists for that email address, a new verification link has been sent.",
  };
}

export async function logoutAction() {
  const supabase = await createClient();
  await supabase.auth.signOut();

  const cookieStore = await cookies();
  cookieStore.delete(RECOVERY_FLOW_COOKIE);

  revalidatePath("/", "layout");
  redirect("/login?logged_out=1");
}
