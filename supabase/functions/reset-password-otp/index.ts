import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { allow, TOO_MANY } from "../_shared/usageLimit.ts";
import { renderBrandedEmail, loadBrand, details, note, p, small, esc, button, heading } from "../_shared/emailLayout.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { clientIp, isLockedOut, recordWrongCode, LOCKED_OUT } from "../_shared/pinGuard.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

function generateOTP(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(n).padStart(6, "0");
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { action, email, otp, newPassword } = await req.json().catch(() => ({}));
    const ip = clientIp(req);
    if ((action === "verify" || action === "reset") && await isLockedOut(supabaseAdmin, ip)) {
      return new Response(JSON.stringify({ error: LOCKED_OUT }), { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
    if ((email != null && (typeof email !== "string" || email.length > 255)) || (otp != null && (typeof otp !== "string" || otp.length > 64)) || (newPassword != null && (typeof newPassword !== "string" || newPassword.length > 200))) {
      return new Response(JSON.stringify({ error: "Invalid request" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    // ── SEND OTP ──
    if (action === "send") {
      if (!email || typeof email !== "string" || !email.includes("@")) {
        return new Response(JSON.stringify({ error: "Valid email is required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const normalizedEmail = email.trim().toLowerCase();
      if (!(await allow(supabaseAdmin, "reset_send_ip", ip, 5, 3600)) || !(await allow(supabaseAdmin, "reset_send_email", normalizedEmail, 5, 3600))) {
        return new Response(JSON.stringify({ error: TOO_MANY }), { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // Find user by email
      const { data: userData, error: userError } = await supabaseAdmin.auth.admin.listUsers();
      if (userError) throw userError;

      const targetUser = userData.users.find(
        (u) => u.email?.toLowerCase() === normalizedEmail
      );

      if (!targetUser) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Check if user has admin or master role
      const { data: roleData } = await supabaseAdmin
        .from("user_roles")
        .select("role")
        .eq("user_id", targetUser.id)
        .in("role", ["admin", "master"])
        .limit(1);

      if (!roleData || roleData.length === 0) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Invalidate previous OTPs for this email
      await supabaseAdmin
        .from("password_reset_otps")
        .update({ used: true })
        .eq("email", normalizedEmail)
        .eq("used", false);

      // Generate and store OTP
      const otpCode = generateOTP();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString(); // 10 minutes

      const { error: insertError } = await supabaseAdmin
        .from("password_reset_otps")
        .insert({
          email: normalizedEmail,
          otp_code: otpCode,
          expires_at: expiresAt,
        });

      if (insertError) throw insertError;

      // Send OTP via Resend
      const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
      if (!RESEND_API_KEY) throw new Error("RESEND_API_KEY is not configured");

      const emailHtml = renderBrandedEmail({
        brand: { name: "Pro Regal Management", website: "https://www.regalmanagement.com.au" },
        eyebrow: "Account Security", title: "Password reset", preheader: "Your password reset code",
        bodyHtml: p("Use the following code to reset your password. This code expires in 10 minutes.") +
          `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:10px 0 24px;"><tr><td align="center" style="background:#F6F1EA;border:1px solid #E6DCCF;padding:22px;font-family:Georgia,serif;font-size:34px;letter-spacing:10px;color:#17191E;">${esc(otpCode)}</td></tr></table>` +
          small("If you did not request this, please ignore this email."),
      });

      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${RESEND_API_KEY}`,
        },
        body: JSON.stringify({
          from: "Security <noreply@regalmanagement.com.au>",
          to: [normalizedEmail],
          subject: "Password Reset Code",
          html: emailHtml,
        }),
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(`Email send failed: ${JSON.stringify(errData)}`);
      }

      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ── VERIFY OTP ──
    if (action === "verify") {
      if (!email || !otp) {
        return new Response(JSON.stringify({ error: "Email and OTP are required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const normalizedEmail = email.trim().toLowerCase();

      const { data: otpRows, error: fetchError } = await supabaseAdmin
        .from("password_reset_otps")
        .select("*")
        .eq("email", normalizedEmail)
        .eq("otp_code", otp.trim())
        .eq("used", false)
        .gte("expires_at", new Date().toISOString())
        .order("created_at", { ascending: false })
        .limit(1);

      if (fetchError) throw fetchError;

      if (!otpRows || otpRows.length === 0) {
        // Wrong codes count towards the lockout, and the outstanding code is cancelled once it trips.
        const locked = await recordWrongCode(supabaseAdmin, "password_reset", ip, "", `${normalizedEmail}:${String(otp).trim()}`);
        if (locked) await supabaseAdmin.from("password_reset_otps").update({ used: true }).eq("email", normalizedEmail).eq("used", false);
        return new Response(
          JSON.stringify({ error: locked ? LOCKED_OUT : "Invalid or expired code. Please try again." }),
          { status: locked ? 429 : 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      // Return a verification token (the OTP row ID) for the reset step
      return new Response(
        JSON.stringify({ success: true, verificationToken: otpRows[0].id }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // ── RESET PASSWORD ──
    if (action === "reset") {
      if (!email || !newPassword || !otp) {
        return new Response(
          JSON.stringify({ error: "Email, verification token, and new password are required" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      if (newPassword.length < 6) {
        return new Response(
          JSON.stringify({ error: "Password must be at least 6 characters" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const normalizedEmail = email.trim().toLowerCase();

      // Verify the token is still valid
      const { data: otpRow, error: otpError } = await supabaseAdmin
        .from("password_reset_otps")
        .select("*")
        .eq("id", otp)
        .eq("email", normalizedEmail)
        .eq("used", false)
        .gte("expires_at", new Date().toISOString())
        .single();

      if (otpError || !otpRow) {
        return new Response(
          JSON.stringify({ error: "Verification expired. Please start over." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      // Find the user
      const { data: userData } = await supabaseAdmin.auth.admin.listUsers();
      const targetUser = userData?.users.find(
        (u) => u.email?.toLowerCase() === normalizedEmail
      );

      if (!targetUser) {
        return new Response(
          JSON.stringify({ error: "User not found" }),
          { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      // Update password
      const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(
        targetUser.id,
        { password: newPassword }
      );

      if (updateError) throw updateError;

      // Mark OTP as used
      await supabaseAdmin
        .from("password_reset_otps")
        .update({ used: true })
        .eq("id", otpRow.id);

      // Cleanup old OTPs for this email
      await supabaseAdmin
        .from("password_reset_otps")
        .delete()
        .eq("email", normalizedEmail)
        .lt("expires_at", new Date().toISOString());

      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ error: "Invalid action" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Password reset error:", error);
    return new Response(JSON.stringify({ error: "Unable to process request. Please try again." }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
