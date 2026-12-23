"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth/guards";
import {
  type ProfileFieldErrors,
  type ProfileUpdateInput,
  validateProfileUpdateInput,
} from "./validation";

export interface ProfileActionResult {
  ok: boolean;
  code?: "UNAUTHENTICATED" | "VALIDATION_ERROR" | "FORBIDDEN" | "FAILED";
  message?: string;
  fieldErrors?: ProfileFieldErrors;
  data?: {
    fullName: string;
    phone: string | null;
    avatarUrl: string | null;
    updatedAt: string;
  };
}

function mapProfileUpdateError(error: {
  code?: string;
  message?: string;
}): ProfileActionResult {
  const pgCode = error.code ?? "";
  const msg = (error.message ?? "").toLowerCase();

  if (pgCode === "23514") {
    if (msg.includes("profiles_full_name_check")) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Please provide a valid full name between 2 and 100 characters.",
        fieldErrors: {
          fullName: "Full name must be between 2 and 100 characters.",
        },
      };
    }
    if (msg.includes("profiles_phone_check")) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Please provide a valid phone number.",
        fieldErrors: {
          phone:
            "Enter a valid phone number using 7 to 20 digits, spaces, hyphens, or leading +.",
        },
      };
    }
    if (msg.includes("profiles_avatar_url_check")) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Please provide a valid public HTTPS image URL.",
        fieldErrors: {
          avatarUrl: "Enter a valid public https:// URL.",
        },
      };
    }
  }

  if (pgCode === "42501") {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "You do not have permission to update this profile.",
    };
  }

  return {
    ok: false,
    code: "FAILED",
    message: "Unable to save your profile right now. Please try again.",
  };
}

export async function updateOwnProfileAction(
  input: ProfileUpdateInput
): Promise<ProfileActionResult> {
  const auth = await getCurrentUser();
  if (!auth?.user) {
    return {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Your session has expired. Please sign in again.",
    };
  }

  const { supabase, user } = auth;

  const validated = validateProfileUpdateInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Please review the highlighted profile fields.",
      fieldErrors: validated.fieldErrors,
    };
  }

  const { data, error } = await supabase
    .from("profiles")
    .update({
      full_name: validated.data.fullName,
      phone: validated.data.phone,
      avatar_url: validated.data.avatarUrl,
    })
    .eq("id", user.id)
    .select("full_name, phone, avatar_url, updated_at")
    .maybeSingle();

  if (error || !data) {
    if (error) {
      return mapProfileUpdateError(error);
    }
    return {
      ok: false,
      code: "FAILED",
      message:
        "Your profile record could not be located. Please contact your workspace administrator.",
    };
  }

  revalidatePath("/dashboard", "layout");
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/profile");
  revalidatePath("/dashboard/staff");
  revalidatePath("/dashboard/clinic");

  return {
    ok: true,
    message: "Your profile has been updated.",
    data: {
      fullName: data.full_name,
      phone: data.phone,
      avatarUrl: data.avatar_url,
      updatedAt: data.updated_at,
    },
  };
}
