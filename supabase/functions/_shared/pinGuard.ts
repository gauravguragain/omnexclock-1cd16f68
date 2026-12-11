// Wrong staff-code lockout for functions that accept an employee code instead of a sign-in.
// All counting lives in the database (pin_guard_locked / pin_guard_fail) so the kiosk,
// staff portal and these functions share one lockout: 5 wrong codes per address per 15 minutes.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export const INCORRECT_CODE = "Incorrect code. Please try again.";
export const LOCKED_OUT = "Too many incorrect attempts. Please wait 15 minutes and try again.";

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
}

export async function isLockedOut(db: SupabaseClient, ip: string): Promise<boolean> {
  const { data } = await db.rpc("pin_guard_locked", { _ip: ip });
  return data === true;
}

/** Records one wrong attempt; returns true when this attempt triggered or hit the lockout. */
export async function recordWrongCode(db: SupabaseClient, source: string, ip: string, businessCode: string, code: string, employeeId: string | null = null): Promise<boolean> {
  const { data } = await db.rpc("pin_guard_fail", { _source: source, _ip: ip, _business_code: businessCode, _code: code, _employee_id: employeeId });
  return data === true;
}

const CODE = /^[0-9A-Za-z-]{1,20}$/;
const BUSINESS = /^[0-9A-Za-z_-]{1,40}$/;

/**
 * Resolves an active staff member from the codes a signed-out screen sent.
 * Unknown business, unknown code and deactivated staff are indistinguishable to the caller.
 */
export async function resolveStaff(db: SupabaseClient, req: Request, source: string, employeeCode: unknown, businessCode: unknown):
  Promise<{ ok: true; employeeId: string; businessId: string } | { ok: false; status: number; error: string }> {
  const ip = clientIp(req);
  if (await isLockedOut(db, ip)) return { ok: false, status: 429, error: LOCKED_OUT };
  const code = typeof employeeCode === "string" ? employeeCode.trim() : "";
  const biz = typeof businessCode === "string" ? businessCode.trim().toUpperCase() : "";
  if (!CODE.test(code) || !BUSINESS.test(biz)) return { ok: false, status: 401, error: INCORRECT_CODE };
  const { data: business } = await db.from("businesses").select("id").eq("business_code", biz).maybeSingle();
  const { data: emp } = business
    ? await db.from("employees").select("id, active").eq("employee_code", code).eq("business_id", business.id).maybeSingle()
    : { data: null };
  if (!business || !emp?.active) {
    const locked = await recordWrongCode(db, source, ip, biz, code, emp?.id ?? null);
    return { ok: false, status: locked ? 429 : 401, error: locked ? LOCKED_OUT : INCORRECT_CODE };
  }
  return { ok: true, employeeId: emp.id, businessId: business.id };
}
