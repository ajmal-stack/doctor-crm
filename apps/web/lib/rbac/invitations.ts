import crypto from "node:crypto";
import { validateEmail, normalizeEmail } from "@/lib/auth/validation";
import {
  type InvitableClinicRole,
  isInvitableClinicRole,
} from "./permissions";

export const INVITE_CONTEXT_COOKIE = "dc_pending_invite";
export const INVITE_CONTEXT_MAX_AGE_SECONDS = 30 * 60;
export const DEFAULT_INVITATION_EXPIRY_HOURS = 48;

const RAW_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function getConfiguredInvitationExpiryHours(): number {
  const raw = process.env.INVITATION_EXPIRY_HOURS;
  if (!raw) {
    return DEFAULT_INVITATION_EXPIRY_HOURS;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 168) {
    return DEFAULT_INVITATION_EXPIRY_HOURS;
  }
  return parsed;
}

/**
 * Generates a 256-bit CSPRNG token encoded as URL-safe base64url (43 characters).
 */
export function generateRawInvitationToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function isValidRawInvitationToken(token: string | null | undefined): boolean {
  if (typeof token !== "string") {
    return false;
  }
  return RAW_TOKEN_PATTERN.test(token.trim());
}

export function isValidTokenHash(hash: string | null | undefined): boolean {
  if (typeof hash !== "string") {
    return false;
  }
  return SHA256_HEX_PATTERN.test(hash.trim().toLowerCase());
}

export function hashInvitationToken(rawToken: string): string | null {
  const trimmed = rawToken.trim();
  if (!isValidRawInvitationToken(trimmed)) {
    return null;
  }
  return crypto.createHash("sha256").update(trimmed, "utf8").digest("hex");
}

export function isValidUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value.trim());
}

export function validateStaffInvitationInput(input: {
  clinicId: string;
  email: string;
  role: string;
}):
  | {
      ok: true;
      data: { clinicId: string; email: string; role: InvitableClinicRole };
    }
  | {
      ok: false;
      fieldErrors: { email?: string; role?: string };
      message: string;
    } {
  if (!isValidUuid(input.clinicId)) {
    return {
      ok: false,
      fieldErrors: {},
      message: "Invalid clinic workspace selected.",
    };
  }

  const email = normalizeEmail(input.email ?? "");
  const emailError = validateEmail(email);

  if (!isInvitableClinicRole(input.role) || emailError) {
    return {
      ok: false,
      fieldErrors: {
        ...(emailError ? { email: emailError } : {}),
        ...(isInvitableClinicRole(input.role)
          ? {}
          : { role: "Choose Manager, Doctor, or Receptionist." }),
      },
      message: "Please fix the highlighted invitation details.",
    };
  }

  return {
    ok: true,
    data: {
      clinicId: input.clinicId.trim(),
      email,
      role: input.role,
    },
  };
}

export function buildInvitationAcceptUrl(
  origin: string,
  rawToken: string
): string {
  const url = new URL("/invite/accept", origin);
  url.searchParams.set("token", rawToken);
  return url.toString();
}
