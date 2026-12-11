import { supabase } from "@/integrations/supabase/client";

export type PublicBusiness = { name: string; logo_url: string | null };

/**
 * The only business details a signed-out screen (kiosk, staff portal) may read:
 * name and logo of one active business, looked up by its exact code.
 */
export async function fetchPublicBusiness(
  businessCode: string,
): Promise<{ data: PublicBusiness | null; error: unknown }> {
  const { data, error } = await supabase.rpc("get_public_business", {
    _business_code: businessCode.trim().toUpperCase(),
  });
  if (error) return { data: null, error };
  const row = Array.isArray(data) ? data[0] : null;
  return { data: row ? { name: row.name, logo_url: row.logo_url ?? null } : null, error: null };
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
