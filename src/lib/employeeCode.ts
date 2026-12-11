/** Staff codes (kiosk, staff portal, food safety PIN) are 4 to 6 digits. */
export const EMPLOYEE_CODE_MIN = 4;
export const EMPLOYEE_CODE_MAX = 6;

/** One message for a wrong code and an unknown staff member, so neither can be told apart. */
export const INCORRECT_CODE_MESSAGE = "Incorrect code. Please try again.";
export const LOCKED_OUT_MESSAGE = "Too many incorrect attempts. Please wait 15 minutes and try again.";

export function isValidEmployeeCode(code: string): boolean {
  return /^\d{4,6}$/.test(code);
}

/** True when the backend refused the request because of the wrong-code lockout. */
export function isLockoutError(error: unknown): boolean {
  const message = String((error as { message?: string } | null)?.message ?? error ?? "");
  return /too many/i.test(message);
}

/** The next unused 4-digit code in sequence for a new staff member (admins may type up to 6 digits by hand). */
export function generateEmployeeCode(existing: string[]): string {
  const taken = new Set(existing);
  for (let i = 1; i <= 9999; i++) {
    const code = String(i).padStart(EMPLOYEE_CODE_MIN, "0");
    if (!taken.has(code)) return code;
  }
  for (let i = 10000; i <= 999999; i++) {
    const code = String(i);
    if (!taken.has(code)) return code;
  }
  throw new Error("No staff codes left");
}
