import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { resolveStaff } from "../_shared/pinGuard.ts";

// Returns a short-lived signed URL for an employee to view their own document.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const { employee_code, business_code, file_path } = await req.json();
    if (typeof file_path !== "string" || !file_path || file_path.length > 1024 || file_path.includes("..")) return json({ error: "Invalid input" }, 400);
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const staff = await resolveStaff(admin, req, "documents", employee_code, business_code);
    if (!staff.ok) return json({ error: staff.error }, staff.status);

    // Validate the file_path belongs to this employee via RPC
    const { data: docs } = await admin.rpc("get_my_employee_documents", {
      _employee_code: employee_code,
      _business_code: business_code,
    });
    const owned = (docs as any[] | null)?.some((d) => d.file_path === file_path);
    if (!owned) return json({ error: "Not allowed" }, 403);

    const { data, error } = await admin.storage.from("employee-documents").createSignedUrl(file_path, 300);
    if (error || !data) return json({ error: "Could not open the document" }, 500);
    return json({ url: data.signedUrl });
  } catch (e) {
    console.error("employee-doc-signed-url failed", e);
    return json({ error: "Could not open the document" }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
