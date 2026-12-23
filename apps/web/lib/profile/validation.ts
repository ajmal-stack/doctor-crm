export interface ProfileFieldErrors {
  fullName?: string;
  phone?: string;
  avatarUrl?: string;
}

export interface ProfileUpdateInput {
  fullName: string;
  phone?: string | null;
  avatarUrl?: string | null;
}

export interface NormalizedProfileUpdateInput {
  fullName: string;
  phone: string | null;
  avatarUrl: string | null;
}

const CONTROL_CHARS_REGEX = /[\x00-\x1F\x7F]/;
const PROFILE_PHONE_REGEX = /^\+?[0-9][0-9\s-]{5,18}[0-9]$/;
const AVATAR_URL_REGEX =
  /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,63}(?::[0-9]{1,5})?(?:\/[^\s<>"'`\\]*)?$/i;

export function validateProfileFullName(value: string): string | null {
  if (typeof value !== "string") {
    return "Full name is required.";
  }

  if (CONTROL_CHARS_REGEX.test(value)) {
    return "Full name contains unsupported control characters.";
  }

  const trimmed = value.trim().replace(/\s+/g, " ");
  if (trimmed.length < 2) {
    return "Full name must be at least 2 characters.";
  }
  if (trimmed.length > 100) {
    return "Full name must be 100 characters or fewer.";
  }

  return null;
}

export function normalizeProfilePhone(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim().replace(/\s+/g, " ");
  return normalized.length > 0 ? normalized : null;
}

export function validateProfilePhone(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") {
    return null;
  }
  if (CONTROL_CHARS_REGEX.test(value)) {
    return "Phone number contains unsupported characters.";
  }
  const normalized = normalizeProfilePhone(value);
  if (!normalized) {
    return null;
  }
  if (normalized.length < 7 || normalized.length > 20) {
    return "Phone number must be between 7 and 20 characters.";
  }
  if (!PROFILE_PHONE_REGEX.test(normalized)) {
    return "Enter a valid phone number using digits, spaces, hyphens, and an optional leading +.";
  }
  return null;
}

export function sanitizeSafeAvatarUrl(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > 2048 || CONTROL_CHARS_REGEX.test(trimmed)) {
    return null;
  }
  if (!AVATAR_URL_REGEX.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (parsed.port) {
      const portNum = Number(parsed.port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        return null;
      }
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function validateProfileAvatarUrl(
  value: string | null | undefined
): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > 2048) {
    return "Avatar URL must be 2048 characters or fewer.";
  }
  if (CONTROL_CHARS_REGEX.test(trimmed)) {
    return "Avatar URL contains unsupported control characters.";
  }
  if (!sanitizeSafeAvatarUrl(trimmed)) {
    return "Enter a valid public https:// image URL (for example, https://cdn.example.com/avatar.png).";
  }
  return null;
}

export function validateProfileUpdateInput(input: ProfileUpdateInput):
  | { ok: true; data: NormalizedProfileUpdateInput }
  | { ok: false; fieldErrors: ProfileFieldErrors } {
  const fieldErrors: ProfileFieldErrors = {};

  const fullNameError = validateProfileFullName(input.fullName ?? "");
  if (fullNameError) {
    fieldErrors.fullName = fullNameError;
  }

  const phoneError = validateProfilePhone(input.phone);
  if (phoneError) {
    fieldErrors.phone = phoneError;
  }

  const avatarUrlError = validateProfileAvatarUrl(input.avatarUrl);
  if (avatarUrlError) {
    fieldErrors.avatarUrl = avatarUrlError;
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    data: {
      fullName: input.fullName.trim().replace(/\s+/g, " "),
      phone: normalizeProfilePhone(input.phone),
      avatarUrl: sanitizeSafeAvatarUrl(input.avatarUrl),
    },
  };
}
