// Ad-hoc usage limits. The backend has no built-in limiter, so calls are counted in the
// database (usage_limit_hit). If the counter itself fails the call is allowed, so a counter
// problem never takes a feature down.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

export const TOO_MANY = "Too many requests. Please wait a few minutes and try again.";

export function ipOf(req: Request): string {
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
}

/** True when the call may go ahead. With record = false it only checks and counts nothing. */
export async function allow(db: SupabaseClient, bucket: string, subject: string, max: number, windowSeconds: number, record = true): Promise<boolean> {
  const { data, error } = await db.rpc("usage_limit_hit", { _bucket: bucket, _subject: subject, _max: max, _window_seconds: windowSeconds, _record: record });
  if (error) { console.error("usage limit check failed", error.message); return true; }
  return data !== false;
}

// Public links: only wrong tokens are counted, so people with a real link are never slowed down.
const BAD_TOKEN_MAX = 20, BAD_TOKEN_WINDOW = 600;
export const badTokenBlocked = async (db: SupabaseClient, req: Request) => !(await allow(db, "bad_token", ipOf(req), BAD_TOKEN_MAX, BAD_TOKEN_WINDOW, false));
export const noteBadToken = async (db: SupabaseClient, req: Request) => { await allow(db, "bad_token", ipOf(req), BAD_TOKEN_MAX, BAD_TOKEN_WINDOW, true); };

// Per signed-in user, per hour.
export const AI_PER_HOUR = 120;
export const EMAIL_PER_HOUR = 200;
