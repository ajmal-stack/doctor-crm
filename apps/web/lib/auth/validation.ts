export interface AuthFieldErrors {
  fullName?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
  termsAccepted?: string;
}

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function validateFullName(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return "Full name is required.";
  }
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return "Full name contains invalid characters.";
  }
  if (trimmed.length < 2) {
    return "Full name must be at least 2 characters.";
  }
  if (trimmed.length > 100) {
    return "Full name must be 100 characters or fewer.";
  }
  return null;
}

export function validateEmail(value: string): string | null {
  const normalized = normalizeEmail(value);
  if (!normalized) {
    return "Email address is required.";
  }
  if (normalized.length > 254 || !EMAIL_PATTERN.test(normalized)) {
    return "Enter a valid email address.";
  }
  return null;
}

export function validatePassword(value: string): string | null {
  if (!value) {
    return "Password is required.";
  }
  if (value.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (value.length > PASSWORD_MAX_LENGTH) {
    return `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.`;
  }
  if (!/[a-z]/.test(value) || !/[A-Z]/.test(value) || !/\d/.test(value)) {
    return "Password must include uppercase, lowercase, and at least one number.";
  }
  return null;
}

export function validateLoginPassword(value: string): string | null {
  if (!value) {
    return "Password is required.";
  }
  if (value.length > PASSWORD_MAX_LENGTH) {
    return `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.`;
  }
  return null;
}

export function validateConfirmPassword(
  password: string,
  confirmPassword: string
): string | null {
  if (!confirmPassword) {
    return "Please confirm your password.";
  }
  if (password !== confirmPassword) {
    return "Passwords do not match.";
  }
  return null;
}

export function validateRegisterInput(input: {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
  termsAccepted: boolean;
}): AuthFieldErrors | null {
  const errors: AuthFieldErrors = {};

  const fullNameError = validateFullName(input.fullName);
  if (fullNameError) errors.fullName = fullNameError;

  const emailError = validateEmail(input.email);
  if (emailError) errors.email = emailError;

  const passwordError = validatePassword(input.password);
  if (passwordError) errors.password = passwordError;

  const confirmError = validateConfirmPassword(
    input.password,
    input.confirmPassword
  );
  if (confirmError) errors.confirmPassword = confirmError;

  if (!input.termsAccepted) {
    errors.termsAccepted =
      "You must accept the Terms of Service and Privacy Policy.";
  }

  return Object.keys(errors).length > 0 ? errors : null;
}
