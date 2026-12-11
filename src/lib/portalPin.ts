import { supabase } from "@/integrations/supabase/client";

/** The bank-details PIN is exactly 6 digits and must differ from the staff code. */
export const PORTAL_PIN_LENGTH = 6;
export function isValidPortalPin(pin: string, employeeCode: string): boolean {
  return /^\d{6}$/.test(pin) && pin !== employeeCode.trim();
}

export type PortalPaymentResult<T = unknown> =
  | ({ ok: true } & T)
  | { ok: false; reason: string; error: string };

/** Calls the bank-details backend; expected refusals come back as { ok: false, reason, error }. */
export async function portalPayment<T = unknown>(body: Record<string, unknown>): Promise<PortalPaymentResult<T>> {
  const { data, error } = await supabase.functions.invoke("portal-payment-details", { body });
  if (error || !data || typeof data.ok !== "boolean") {
    return { ok: false, reason: "error", error: "Something went wrong. Please try again." };
  }
  return data as PortalPaymentResult<T>;
}
