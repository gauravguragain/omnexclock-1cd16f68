// Staff bank details for the signed-out staff portal.
// A staff code alone is never enough: the caller must log in with their personal PIN
// (or set one with a code emailed to the address on file) to get a 15-minute session
// token, and only that token reads or changes bank details. All PIN checks, lockout
// counting and token checks live in database functions that only this backend can call.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3";
import { allow, TOO_MANY } from "../_shared/usageLimit.ts";
import { clientIp, INCORRECT_CODE, LOCKED_OUT } from "../_shared/pinGuard.ts";
import { renderBrandedEmail, loadBrand, p, small, esc } from "../_shared/emailLayout.ts";

const Codes = { business_code: z.string().trim().regex(/^[0-9A-Za-z_-]{1,40}$/), employee_code: z.string().trim().regex(/^[0-9A-Za-z-]{1,20}$/) };
const Token = z.string().regex(/^[0-9a-f]{64}$/);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("request_code"), ...Codes }),
  z.object({ action: z.literal("set_pin"), ...Codes, code: z.string().regex(/^\d{6}$/), new_pin: z.string().max(20) }),
  z.object({ action: z.literal("login"), ...Codes, pin: z.string().max(20) }),
  z.object({ action: z.literal("get"), token: Token }),
  z.object({
    action: z.literal("update"), token: Token,
    abn: z.string().max(20).nullable(), account_name: z.string().max(120).nullable(),
    bsb: z.string().max(10).nullable(), account_number: z.string().max(20).nullable(),
  }),
]);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
// Expected refusals are answered with 200 and a reason so the portal can show the right screen.
const refuse = (reason: string, error: string) => json({ ok: false, reason, error });

const WRONG_PIN = "Incorrect PIN. Please try again.";
const WRONG_SETUP_CODE = "That code is incorrect or has expired. Please request a new one.";
const WEAK_PIN = "Choose a 6-digit PIN that is different from your staff code.";
const EXPIRED = "Your session has ended. Please enter your PIN again.";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
    const b = parsed.data;
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const ip = clientIp(req);

    if (b.action === "login") {
      const { data, error } = await db.rpc("portal_pin_login", { _business_code: b.business_code, _employee_code: b.employee_code, _pin: b.pin, _ip: ip });
      if (error) throw error;
      if (data?.status === "ok") return json({ ok: true, token: data.token });
      if (data?.status === "locked") return refuse("locked", LOCKED_OUT);
      if (data?.status === "no_pin") return refuse("no_pin", "You have not set a PIN yet.");
      return refuse("invalid", WRONG_PIN);
    }

    if (b.action === "request_code") {
      const subject = `${b.business_code.toUpperCase()}:${b.employee_code}`;
      if (!(await allow(db, "portal_pin_code_ip", ip, 5, 3600)) || !(await allow(db, "portal_pin_code_staff", subject, 3, 3600))) {
        return refuse("too_many", TOO_MANY);
      }
      const { data, error } = await db.rpc("portal_pin_request_code", { _business_code: b.business_code, _employee_code: b.employee_code, _ip: ip });
      if (error) throw error;
      if (data?.status === "locked") return refuse("locked", LOCKED_OUT);
      if (data?.status === "no_email") return refuse("no_email", "There is no email address on file for you. Ask your manager to add one.");
      if (data?.status !== "ok") return refuse("invalid", INCORRECT_CODE);

      const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
      if (!RESEND_API_KEY) throw new Error("RESEND_API_KEY is not configured");
      const brand = await loadBrand(db, { businessId: data.business_id });
      const html = renderBrandedEmail({
        brand, eyebrow: "Account Security", title: "Your PIN setup code", preheader: "Your bank details PIN setup code",
        bodyHtml: p(`Hi ${esc(data.name)},`) +
          p("Use this code to set the PIN that protects your bank details in the staff portal. It expires in 10 minutes.") +
          `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:10px 0 24px;"><tr><td align="center" style="background:#F6F1EA;border:1px solid #E6DCCF;padding:22px;font-family:Georgia,serif;font-size:34px;letter-spacing:10px;color:#17191E;">${esc(data.code)}</td></tr></table>` +
          small("If you did not request this, ignore this email and tell your manager. Never share this code or your PIN with anyone."),
      });
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${RESEND_API_KEY}` },
        body: JSON.stringify({ from: "Security <noreply@regalmanagement.com.au>", to: [data.email], subject: "Your PIN setup code", html }),
      });
      if (!res.ok) { console.error("pin code email failed", res.status, await res.text()); return json({ error: "The email could not be sent. Please try again." }, 502); }
      return json({ ok: true });
    }

    if (b.action === "set_pin") {
      const { data, error } = await db.rpc("portal_pin_set", { _business_code: b.business_code, _employee_code: b.employee_code, _code: b.code, _new_pin: b.new_pin, _ip: ip });
      if (error) throw error;
      if (data?.status === "ok") return json({ ok: true, token: data.token });
      if (data?.status === "locked") return refuse("locked", LOCKED_OUT);
      if (data?.status === "weak_pin") return refuse("weak_pin", WEAK_PIN);
      return refuse("invalid", WRONG_SETUP_CODE);
    }

    if (b.action === "get") {
      const { data, error } = await db.rpc("get_my_payment_details", { _token: b.token });
      if (error) { if (/PORTAL_SESSION_EXPIRED/.test(error.message)) return refuse("expired", EXPIRED); throw error; }
      const row = Array.isArray(data) ? data[0] : null;
      return json({ ok: true, details: { abn: row?.abn ?? "", account_name: row?.account_name ?? "", bsb: row?.bsb ?? "", account_number: row?.account_number ?? "" } });
    }

    const { data, error } = await db.rpc("update_my_payment_details", { _token: b.token, _abn: b.abn, _account_name: b.account_name, _bsb: b.bsb, _account_number: b.account_number });
    if (error) { if (/PORTAL_SESSION_EXPIRED/.test(error.message)) return refuse("expired", EXPIRED); throw error; }
    if (data !== true) return refuse("invalid_details", "Could not update details. Check the ABN has 11 digits.");
    return json({ ok: true });
  } catch (e) {
    console.error("portal-payment-details", (e as Error).message);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
