import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { allow, TOO_MANY, AI_PER_HOUR } from "../_shared/usageLimit.ts";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { getCaller, hasBusinessRole, serviceClient } from "../_shared/auth.ts";

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const SCHEMA = `Return ONLY JSON: {"name":string,"title":string (as printed),"code":string|null,"form_type":"daily_grid"|"weekly_checklist"|"event_log"|"two_step","period":"monthly"|"weekly",
"headers":[{"key","label","type":"text"|"dropdown"|"month"|"week","options"?:string[]}],
"sections":[{"key","label","min"?:number,"max"?:number}] (items staff choose from, e.g. fridges; empty for event logs),
"sectionAttrs":[{"key","label","options"?}] (weekly checklist item columns other than the item name and days),
"checks":[{"key","label","due"?:"HH:MM"}] (e.g. AM/Mid/PM for daily grid),
"fields":[{"key","label" (exactly as on sheet),"type":"temperature"|"number"|"text"|"date"|"time"|"datetime"|"dropdown"|"yesno"|"photo"|"signature","required"?:bool,"autofill"?:"date"|"time"|"datetime"|"staff","options"?:string[],"min"?:number,"max"?:number,"conditionalLimits"?:[{"field","value","min"?,"max"?}],"hiddenWhen"?:[{"field","value"}],"step"?:"start"|"finish"}],
"limitField"?:string (field that section limits apply to),
"corrective":{"field":string,"triggers":[{"field","value"}],"defaultInRange"?:string}|null,
"exception":null|{"label","noteLabel","appliesTo","neverForField","neverFor":string[]},
"instructions":string (footer notes for staff),"openAlertHours"?:number,
"excel":{"headerCells":{headerKey:"B2"},"startRow":number (first empty data row),"columns":{key:"C"}}}
Excel column keys: daily_grid "section|check|field"; weekly "section", "attr:<key>", "day:MON".."day:SUN"; event logs the field key.
Use snake_case keys. Temperature limits in °C. Never invent fields that are not on the sheet.`;

// Parses AI JSON; if the reply was cut off, keeps every complete entry before the cut.
function parseLoose(t: string): any {
  try { return JSON.parse(t); } catch { /* repair below */ }
  for (let i = t.lastIndexOf("}"); i > 0; i = t.lastIndexOf("}", i - 1)) {
    const cut = t.slice(0, i + 1);
    for (const tail of ["]}", "}", "]}}", ""]) { try { return JSON.parse(cut + tail); } catch { /* next */ } }
  }
  throw new Error("The AI reply was incomplete — try a smaller sheet");
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const { businessId, sheetName, gridText, mode, formConfig } = await req.json();
    if (typeof businessId !== "string" || !/^[0-9a-f-]{36}$/i.test(businessId) || typeof gridText !== "string" || !gridText || gridText.length > 2_000_000 || (sheetName != null && String(sheetName).length > 200)) return json({ error: "businessId and gridText are required" }, 400);
    const caller = await getCaller(req, serviceClient());
    if (!caller || !hasBusinessRole(caller, businessId, ["admin", "super_admin", "food_safety_manager" as any, "owner" as any])) return json({ error: "Your account is not allowed to import food safety forms" });
    if (!(await allow(serviceClient(), "ai", caller.userId, AI_PER_HOUR, 3600))) return json({ error: TOO_MANY });
    const key = Deno.env.get("LOVABLE_API_KEY"); if (!key) return json({ error: "AI service is not configured" });
    const ask = async (prompt: string, maxTokens: number) => {
      const r = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: "google/gemini-2.5-flash", messages: [{ role: "user", content: prompt }], response_format: { type: "json_object" }, max_tokens: maxTokens, temperature: 0.1 }),
      });
      if (!r.ok) { const t = await r.text(); console.error("AI failed", r.status, t); throw new Error(r.status === 429 ? "AI is busy — try again in a minute" : r.status === 402 ? "AI credits have run out" : `AI service failed (${r.status})`); }
      const body = await r.json();
      const txt = String(body.choices?.[0]?.message?.content || "{}").replace(/^```(?:json)?\s*|\s*```$/g, "");
      return parseLoose(txt);
    };
    if (mode === "entries") {
      const cfg = JSON.stringify(formConfig).slice(0, 12000);
      const lines = String(gridText).split("\n");
      const head = lines.slice(0, 15).join("\n");
      const chunks: string[] = []; let cur: string[] = [];
      for (const l of lines.slice(15)) { cur.push(l); if (cur.join("\n").length > 6000) { chunks.push(cur.join("\n")); cur = []; } }
      if (cur.length || !chunks.length) chunks.push(cur.join("\n"));
      const results = await Promise.all(chunks.slice(0, 12).map((c) => ask(`You read a FILLED paper food-safety (HACCP) log sheet exported to Excel and extract every recorded entry for this form configuration:\n${cfg}\n
Return ONLY JSON: {"header_values":{headerKey:value},"entries":[{"entry_date":"YYYY-MM-DD","section_key":string|null,"check_key":string|null,"staff_name":string|null,"field_values":{fieldKey:value}}]}
Rules: use the config's section/check/field keys exactly. daily_grid: one entry per filled section+check per day (check_key from checks). weekly_checklist: one entry per ticked/initialled item per day (section_key = item key, check_key = "MON".."SUN"). event_log/two_step: one entry per filled row, section_key and check_key null.
Infer full dates from the month/year headers. Temperatures as numbers. Times as "HH:MM" 24h. Dates "YYYY-MM-DD". yesno as "yes"/"no". staff_name = initials/name/signature written on that row if any. Skip empty rows. Never invent values. Only extract entries from the BODY cells; the TOP cells are context (titles, headers, dates).\n\nSheet name: ${sheetName}\nTOP cells:\n${head}\n\nBODY cells (address=value):\n${c}`, 32768).catch((e) => { console.error(e); return { entries: [] }; })));
      const header_values = Object.assign({}, ...results.map((x: any) => x.header_values || {}));
      return json({ header_values, entries: results.flatMap((x: any) => Array.isArray(x.entries) ? x.entries : []) });
    }
    return json(await ask(`You convert a paper food-safety (HACCP) log sheet from Excel into a form configuration.\n${SCHEMA}\n\nSheet name: ${sheetName}\nCells (address=value):\n${String(gridText).slice(0, 15000)}`, 16384));
  } catch (e) { return json({ error: e instanceof Error ? e.message : "Unable to read sheet" }, 200); }
});
