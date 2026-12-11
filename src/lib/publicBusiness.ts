import { supabase } from "@/integrations/supabase/client";

export const PUBLIC_THEME_KEYS = ["primary", "background", "foreground", "card", "accent", "muted", "border"] as const;
export type PublicTheme = Partial<Record<(typeof PUBLIC_THEME_KEYS)[number], string>>;
export type PublicBusiness = { name: string; logo_url: string | null; theme: PublicTheme | null };

const HSL_TRIPLET = /^\d{1,3}(\.\d+)?\s+\d{1,3}(\.\d+)?%\s+\d{1,3}(\.\d+)?%$/;

/** Keeps only the known brand colour slots, and only values shaped like "30 33% 52%". */
export function sanitizePublicTheme(raw: unknown): PublicTheme | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: PublicTheme = {};
  for (const key of PUBLIC_THEME_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "string" && HSL_TRIPLET.test(value.trim())) out[key] = value.trim();
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The only business details a signed-out screen (kiosk, staff portal) may read:
 * name, logo and brand colours of one active business, looked up by its exact code.
 */
export async function fetchPublicBusiness(
  businessCode: string,
): Promise<{ data: PublicBusiness | null; error: unknown }> {
  const { data, error } = await supabase.rpc("get_public_business", {
    _business_code: businessCode.trim().toUpperCase(),
  });
  if (error) return { data: null, error };
  const row = Array.isArray(data) ? data[0] : null;
  return {
    data: row ? { name: row.name, logo_url: row.logo_url ?? null, theme: sanitizePublicTheme(row.theme) } : null,
    error: null,
  };
}

/** Whether the staff member who entered these codes is a supervisor or manager. */
export async function fetchIsPortalSupervisor(
  employeeCode: string,
  businessCode: string | null,
): Promise<boolean> {
  if (!businessCode) return false;
  const { data } = await supabase.rpc("is_portal_supervisor", {
    _employee_code: employeeCode,
    _business_code: businessCode,
  });
  return data === true;
}
