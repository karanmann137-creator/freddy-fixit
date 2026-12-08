// Supabase Edge Function: admin-alert
// Emails the platform admin (hello@freddyfixit.ca) when something worth knowing happens:
//   - new_contractor  → a contractor signed up (or finished their profile)
//   - new_job         → a client posted a new job request
//   - message_report  → someone reported a message (App Store guideline 1.2)
// Fired fire-and-forget from Postgres triggers via net.http_post (anon bearer).
// verify_jwt = false (called by the DB, not an end user). No user data is trusted for auth;
// the function only reads (via service role) and emails a fixed internal address.
// Deploy: supabase functions deploy admin-alert --no-verify-jwt
// Secret needed: RESEND_API_KEY  (SUPABASE_URL / SERVICE_ROLE_KEY are auto-injected)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const RESEND_API_KEY   = Deno.env.get("RESEND_API_KEY")!;
const SUPABASE_URL     = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const FROM_EMAIL       = "noreply@freddyfixit.ca";
const ADMIN_EMAIL      = "hello@freddyfixit.ca";
const SITE             = "https://freddyfixit.ca";

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

const wrap = (inner: string) => `
  <div style="font-family:sans-serif;max-width:600px;margin:0 auto;background:#1a2236;color:#f0f4ff;padding:2rem;border-radius:12px;">
    <h2 style="color:#ea6b14;margin:0 0 1rem;">Freddy Fix It</h2>
    ${inner}
    <a href="${SITE}/admin-dashboard" style="display:inline-block;margin-top:1.5rem;padding:.75rem 1.5rem;background:#ea6b14;color:#fff;text-decoration:none;border-radius:8px;font-weight:500;">Open the admin dashboard</a>
    <p style="margin-top:1.5rem;font-size:12px;color:#9aa4bf;">You're receiving this because you're the Freddy Fix It admin.</p>
  </div>
`;

const row = (label: string, val: unknown) =>
  val === null || val === undefined || val === "" ? "" :
  `<p style="margin:.25rem 0;"><strong style="color:#9aa4bf;">${esc(label)}:</strong> ${esc(val)}</p>`;

async function sendEmail(subject: string, html: string) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM_EMAIL, to: ADMIN_EMAIL, subject, html }),
  });
  const data = await res.json();
  if (!res.ok) console.error("Resend error:", JSON.stringify(data));
  return data;
}

async function lookupPerson(userId: string) {
  let email: string | null = null, name = "", phone: string | null = null;
  const { data: p } = await admin.from("profiles")
    .select("first_name,last_name,email,phone").eq("id", userId).maybeSingle();
  if (p) {
    name = [p.first_name, p.last_name].filter(Boolean).join(" ").trim();
    email = p.email ?? null;
    phone = p.phone ?? null;
  }
  if (!email || !phone) {
    const { data: u } = await admin.auth.admin.getUserById(userId);
    email = email || (u?.user?.email ?? null);
    phone = phone || ((u?.user?.user_metadata as any)?.phone ?? null);
    if (!name) name = ((u?.user?.user_metadata as any)?.first_name ?? "") + "";
  }
  return { email, name: name || "(name not set yet)", phone };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const event = String(body?.event || "");

    if (event === "new_contractor") {
      const id = String(body?.id || "");
      const person = id ? await lookupPerson(id) : { email: null, name: "", phone: null };
      const { data: c } = id
        ? await admin.from("contractors")
            .select("company_name,specialties,service_area,work_type")
            .eq("id", id).maybeSingle()
        : { data: null } as any;
      const specs = Array.isArray(c?.specialties) ? c!.specialties.join(", ") : "";
      const area = Array.isArray(c?.service_area) ? c!.service_area.join(", ") : "";
      const html = wrap(`
        <p style="font-size:16px;">A new <strong>contractor</strong> just signed up.</p>
        ${row("Name", person.name)}
        ${row("Company", c?.company_name)}
        ${row("Email", person.email)}
        ${row("Phone", person.phone)}
        ${row("Trade / work type", c?.work_type)}
        ${row("Specialties", specs)}
        ${row("Service area", area)}
        <p style="margin-top:1rem;color:#9aa4bf;">Review their vetting details and documents in the Accounts tab.</p>
      `);
      await sendEmail("New contractor signup — " + (person.name || "Freddy Fix It"), html);
      return new Response(JSON.stringify({ ok: true }), { headers: { ...cors, "Content-Type": "application/json" } });
    }

    if (event === "new_job") {
      const id = String(body?.id || "");
      const { data: r } = id
        ? await admin.from("client_requests")
            .select("user_id,service_needed,location,job_description,preferred_schedule,recurring")
            .eq("id", id).maybeSingle()
        : { data: null } as any;
      const person = r?.user_id ? await lookupPerson(r.user_id) : { email: null, name: "", phone: null };
      const desc = String(r?.job_description || "");
      const html = wrap(`
        <p style="font-size:16px;">A client just posted a <strong>new job request</strong>.</p>
        ${row("Service", r?.service_needed)}
        ${row("Location", r?.location)}
        ${row("Preferred timing", r?.preferred_schedule)}
        ${row("Recurring", r?.recurring ? "Yes" : "")}
        ${row("Client", person.name)}
        ${row("Client email", person.email)}
        ${row("Client phone", person.phone)}
        ${desc ? `<p style="margin:.75rem 0 0;"><strong style="color:#9aa4bf;">Details:</strong><br>${esc(desc.slice(0, 600))}</p>` : ""}
      `);
      await sendEmail("New job posted — " + (r?.service_needed || "Freddy Fix It"), html);
      return new Response(JSON.stringify({ ok: true }), { headers: { ...cors, "Content-Type": "application/json" } });
    }

    // Someone reported a message. This is the PUSH half of guideline 1.2: the report
    // itself is a row anyone can find in the Flagged tab, but Apple asks for a report
    // mechanism AND a timely response, and the Agents tab already proved that a badge on
    // a tab nobody opens is not a surface (14 findings raised, 11 expired unread).
    // The matching PULL half is platform_health_check() check 12 `abuse_queue_clear`,
    // because a 200 from Resend proves handoff and never that anybody acted.
    if (event === "message_report") {
      const id = String(body?.id || "");
      // Read the report row directly rather than through admin_list_message_reports():
      // that RPC is is_admin()-gated and this function holds a service-role client with
      // no auth.uid(), so the guard would be false and it would return nothing.
      const { data: r } = id
        ? await admin.from("message_reports")
            .select("reason,detail,message_content,attachment_path,attachment_type,reporter_id,reported_id,job_id,request_id,created_at")
            .eq("id", id).maybeSingle()
        : { data: null } as any;
      if (!r) {
        // A report id we cannot read is not an error worth a 500 — the row may have been
        // resolved and the alert is advisory. Say so and stop, rather than emailing a
        // blank card that looks like a bug in the report button.
        console.error("admin-alert: message_report id not found:", id);
        return new Response(JSON.stringify({ ok: false, error: "report not found" }),
          { status: 404, headers: { ...cors, "Content-Type": "application/json" } });
      }
      const reporter = r.reporter_id ? await lookupPerson(r.reporter_id) : { email: null, name: "", phone: null };
      const reported = r.reported_id ? await lookupPerson(r.reported_id) : { email: null, name: "", phone: null };

      // The one fact that decides whether this needs a phone call today: is there work
      // under way between these two people? Stage list kept in step with LIVE_JOB_STAGES
      // in src/lib/jobStage.ts and with health check 12.
      let live = 0;
      if (r.reporter_id && r.reported_id) {
        const { data: lj } = await admin.from("jobs")
          .select("id,client_id,contractor_id,status")
          .in("status", ["assigned", "scheduled", "in_progress", "pending_confirmation"]);
        live = (lj ?? []).filter((j: any) =>
          (j.client_id === r.reporter_id && j.contractor_id === r.reported_id) ||
          (j.client_id === r.reported_id && j.contractor_id === r.reporter_id)).length;
      }

      let service = "";
      const reqId = r.request_id ?? null;
      if (reqId) {
        const { data: cr } = await admin.from("client_requests")
          .select("service_needed").eq("id", reqId).maybeSingle();
        service = String(cr?.service_needed || "");
      } else if (r.job_id) {
        const { data: j } = await admin.from("jobs")
          .select("request_id").eq("id", r.job_id).maybeSingle();
        if (j?.request_id) {
          const { data: cr } = await admin.from("client_requests")
            .select("service_needed").eq("id", j.request_id).maybeSingle();
          service = String(cr?.service_needed || "");
        }
      }

      const quoted = String(r.message_content || "").slice(0, 1200);
      // ⚠️ THE EMAIL NAMES THE ATTACHMENT AND DELIBERATELY DOES NOT CARRY IT.
      // A `message-media` signature lasts an hour and this email gets read days later,
      // so an embedded <img> would render broken — which reads as "there was nothing
      // attached", the exact illusion this ship exists to remove. Worse, an email is
      // forwardable and an hour-long signature in one is a leak of a stranger's photo.
      // The admin opens it in the Flagged tab, where it is signed fresh on load.
      // Saying it in WORDS is what makes a photo-only report legible here: without
      // this line the card carried a reason and nothing else, because `quoted` is ""
      // for a message whose whole content was the picture.
      const attLabel = r.attachment_path
        ? (r.attachment_type === "video" ? "A video was reported" : "A photo was reported")
        : "";
      const html = wrap(`
        <p style="font-size:16px;">A message has been <strong>reported</strong>.</p>
        ${row("Reason", String(r.reason || "").replace(/_/g, " "))}
        ${row("What they added", r.detail)}
        ${live > 0 ? `<p style="margin:.75rem 0;padding:.75rem;border-radius:8px;background:rgba(234,107,20,.15);border-left:3px solid #ea6b14;"><strong>${live} job(s) under way between these two.</strong> If either of them blocks the other, their messages close while the work, the agreement and any money held all carry on — somebody has to call them.</p>` : ""}
        ${attLabel ? `<p style="margin:.75rem 0;padding:.6rem .75rem;border-radius:6px;background:rgba(240,244,255,.05);border-left:3px solid rgba(239,68,68,.5);"><strong>${esc(attLabel)}.</strong> ${quoted ? "It came with the message below." : "There was no message with it."} Open the Flagged tab to see it — it is not attached here on purpose.</p>` : ""}
        ${quoted ? `<p style="margin:.75rem 0 0;"><strong style="color:#9aa4bf;">The message:</strong></p>
        <div style="white-space:pre-wrap;font-size:14px;line-height:1.6;background:rgba(240,244,255,.05);border-left:3px solid rgba(239,68,68,.5);border-radius:6px;padding:.6rem .75rem;">${esc(quoted)}</div>` : ""}
        <p style="margin:1rem 0 .25rem;color:#9aa4bf;"><strong>Reported by</strong></p>
        ${row("Name", reporter.name)}
        ${row("Email", reporter.email)}
        ${row("Phone", reporter.phone)}
        <p style="margin:1rem 0 .25rem;color:#9aa4bf;"><strong>Who sent it</strong></p>
        ${row("Name", reported.name)}
        ${row("Email", reported.email)}
        ${row("Phone", reported.phone)}
        ${row("Job", service)}
        <p style="margin-top:1rem;color:#9aa4bf;">Resolve it in the admin dashboard, Flagged tab. The person who reported it has been told we were notified, and the health check turns red if it is still open in 24 hours.</p>
      `);
      await sendEmail("Message reported — " + String(r.reason || "").replace(/_/g, " "), html);
      return new Response(JSON.stringify({ ok: true }), { headers: { ...cors, "Content-Type": "application/json" } });
    }

    return new Response(JSON.stringify({ ok: false, error: "unknown event" }),
      { status: 400, headers: { ...cors, "Content-Type": "application/json" } });
  } catch (e) {
    console.error("admin-alert error:", e);
    return new Response(JSON.stringify({ ok: false, error: String(e) }),
      { status: 500, headers: { ...cors, "Content-Type": "application/json" } });
  }
});
