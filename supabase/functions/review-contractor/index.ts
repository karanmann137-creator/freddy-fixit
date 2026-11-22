// review-contractor v14 (2026-11-20): read the printed expiry dates and act on them.
// WHY THIS IS A SEPARATE AXIS FROM pass/fail. The prompt has always told the model
// "not expired", but the only thing that came back was a boolean, so a lapsed policy
// and a forged one arrived here indistinguishable, and NOTHING downstream held a date.
// `insurance_on_file` on the public profile is literally `doc_urls->>'insurance' <> ''`
// — a file exists — so it kept saying "insurance on file" for a policy that ran out in
// March. The marker's own migration wrote that trap down in 2026-08 and asked for a
// parsed date; this is the version that supplies one.
//
// ⚠️ THE MODEL READS THE DATE; THE SERVER DECIDES WHAT IT MEANS. Everything below the
// parse is deterministic arithmetic on a YYYY-MM-DD string, because "is this in the
// past" is not a judgement call and must not be re-litigated by a language model on
// every run — the same verdict has to come out tomorrow for the same document.
// Anything unparseable is NULL, and NULL is "we don't know", never "fine": it leaves
// the verdict exactly where the model left it. A failed read is not an empty result.
//
// ⚠️ ONLY insurance AND wcb CAN FORCE A REJECTION ON A DATE. Those two are coverage
// documents — a validity window is the whole point of them, and outside it the
// contractor is uninsured on a client's property, which is the one fact this platform
// cannot be wrong about in the client's favour. A trade certificate does NOT expire
// (Red Seal is for life), so a date the model finds on one is far likelier to be a
// misread than a lapse, and rejecting on it would email a qualified tradesman that his
// ticket has run out. Those are reported to the admin and change nothing.
//
// review-contractor v13 (2026-11-20): three-way verdict; a failed check is NOT a rejection.
// ⚠️ v12 sent model "claude-sonnet-4-6" (does not exist) and never read the response
//    status. Every call 404'd, rawText fell back to "{}", and `overall` collapsed
//    anything-not-"approved" into "rejected" — so 11 contractors were marked rejected
//    with review_result '{}' and emailed "action needed" about documents nothing read.
//    That is why 0 of 25 contractors were ever approved. Fixed three ways: an ordered
//    model candidate list retried on 404 ONLY, an explicit aiRes.ok check, and a third
//    outcome `needs_review` for every "could not tell" path.
//
// review-contractor v12 (2026-07-29): solo-operator WCB-exempt review.
// - Never changes contractors.status — the AI verdict is saved for the admin,
//   who approves/deactivates manually (profile-page Admin Review panel).
// - verify_jwt=true + in-code gate: only the contractor themselves (after a doc
//   upload) or an admin can trigger a review.
// - operates_alone contractors are WCB-exempt: WCB is not required or reviewed.
// - On pass: contractor gets a "docs passed initial checks, final review
//   underway" email (NOT "you're approved"). On fail: action-needed email.
// - Admin (hello@) gets a verdict email either way with a profile-page link.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY")!;
const SUPABASE_URL       = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY   = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY           = Deno.env.get("SUPABASE_ANON_KEY")!;
const RESEND_API_KEY     = Deno.env.get("RESEND_API_KEY")!;
const FROM_EMAIL         = "noreply@freddyfixit.ca";
const ADMIN_EMAIL        = "hello@freddyfixit.ca";

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function sendEmail(to: string, subject: string, html: string) {
  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${RESEND_API_KEY}` },
      body: JSON.stringify({ from: `Freddy Fix It <${FROM_EMAIL}>`, to, subject, html }),
    });
  } catch (e) { console.error("email failed", e); }
}

async function docToBlock(bucket: string, path: string): Promise<any | null> {
  const { data, error } = await admin.storage.from(bucket).download(path);
  if (error || !data) return null;
  const buf = await data.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin);
  const ext = path.split(".").pop()?.toLowerCase();
  const mediaType = ext === "pdf" ? "application/pdf" : ext === "png" ? "image/png" : "image/jpeg";
  return mediaType === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: mediaType, data: b64 } }
    : { type: "image",    source: { type: "base64", media_type: mediaType, data: b64 } };
}

/* ── Dates: transcription in, arithmetic out ───────────────────────────────────
   `day()` accepts ONE shape, YYYY-MM-DD, and validates it by round-trip rather
   than by regex alone: `new Date("2027-02-31")` does not throw, it rolls over to
   March 3rd, so the only way to know the model didn't hand us a day that doesn't
   exist is to format it back and compare. Anything else — a slashed date, a month
   name, "N/A", an empty string, a number — is null, and null means we never
   learned the date, which leaves the verdict untouched.

   ⚠️ `ageDays` works in whole UTC days on purpose. The platform is in Calgary
   (UTC-7), so a date-only value is ambiguous by up to a day at the boundary, and
   the GRACE constant below exists so that ambiguity can never be the thing that
   rejects somebody: a certificate is only called expired once it is a clear day
   past, not at the instant the clock rolls over in a different timezone. */
const DAY_MS = 86400000;
function day(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const t = Date.parse(s + "T00:00:00Z");
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().slice(0, 10) === s ? s : null;
}
/** Whole days from `iso` to today in UTC. Negative = in the future. */
function ageDays(iso: string): number {
  const now = Date.parse(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
  return Math.round((now - Date.parse(iso + "T00:00:00Z")) / DAY_MS);
}
const GRACE_DAYS = 1;   // timezone slack — never reject on the boundary day
const SOON_DAYS = 30;   // "renew this soon", reported, changes no verdict
const WCB_MAX_AGE = 90; // the age limit already in CHECKS.wcb

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    // Who's calling? Only the contractor themselves or an admin may trigger a review.
    const anon = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await anon.auth.getUser();
    if (!user) return json({ error: "Not authenticated" }, 401);

    const { contractor_id } = await req.json();
    if (!contractor_id) return json({ error: "contractor_id required" }, 400);
    if (user.id !== contractor_id) {
      const { data: me } = await admin.from("profiles").select("role").eq("id", user.id).maybeSingle();
      if (me?.role !== "admin") return json({ error: "Not authorized" }, 403);
    }

    const { data: contractor, error: conErr } = await admin.from("contractors").select("doc_urls, operates_alone").eq("id", contractor_id).single();
    if (conErr || !contractor) return json({ error: "Contractor not found" }, 404);
    const { data: profile } = await admin.from("profiles").select("first_name, last_name, email").eq("id", contractor_id).maybeSingle();

    const docUrls: Record<string, string> = contractor.doc_urls || {};
    // Solo operators (no employees) are WCB-exempt in Alberta — don't require or review WCB.
    const soloExempt = !!contractor.operates_alone;
    const DOC_KEYS = soloExempt ? ["insurance", "certification", "gov_id"] : ["insurance", "wcb", "certification", "gov_id"];
    const DOC_LABELS: Record<string, string> = { insurance: "Liability Insurance Certificate", wcb: "WCB Certificate", certification: "Trade Certification", gov_id: "Government-Issued Photo ID" };
    const contentBlocks: any[] = [];
    const uploaded: string[] = [];
    const hasPdf: boolean[] = [];
    for (const key of DOC_KEYS) {
      const path = docUrls[key];
      if (!path) continue;
      const block = await docToBlock("contractor-docs", path);
      if (!block) continue;
      uploaded.push(key);
      if (block.source?.media_type === "application/pdf") hasPdf.push(true);
      contentBlocks.push({ type: "text", text: `--- ${DOC_LABELS[key]} ---` });
      contentBlocks.push(block);
    }
    if (uploaded.length === 0) {
      await admin.from("contractors").update({ review_result: { summary: "No documents uploaded." }, review_status: "pending" }).eq("id", contractor_id);
      return json({ status: "no_docs" });
    }

    const CHECKS: Record<string, string> = {
      insurance: "insurance=valid CoI, not expired, covers Alberta, min $1M",
      wcb: "wcb=valid clearance, issued within 90 days",
      certification: "certification=valid trade cert or Red Seal",
      gov_id: "gov_id=government photo ID with visible name",
    };
    const checkClause = DOC_KEYS.map(k => CHECKS[k]).join("; ");
    // Every document gets `expires`; WCB additionally gets `issued`, because its rule is
    // an age limit rather than an expiry. Both are asked for as plain YYYY-MM-DD so the
    // server can do arithmetic on them without a date library and without guessing a
    // locale (03/04/2027 is two different days depending on who printed it).
    const schemaInner = DOC_KEYS.map(k =>
      k === "wcb"
        ? `"${k}":{"uploaded":bool,"pass":bool,"reason":"...","expires":"YYYY-MM-DD or null","issued":"YYYY-MM-DD or null"}`
        : `"${k}":{"uploaded":bool,"pass":bool,"reason":"...","expires":"YYYY-MM-DD or null"}`
    ).join(",");
    // "Transcribe, do not infer" is the whole instruction on dates. A policy term of one
    // year plus an issue date is NOT an expiry date, and a model that helpfully computes
    // one hands us a confident fiction that the server will then act on.
    const dateClause = "For each document, read the expiry / \"valid to\" / \"expires\" date PRINTED on it and return it as `expires` in YYYY-MM-DD. For the WCB clearance also return `issued`, the date the letter was issued. Transcribe only what is printed \u2014 do NOT calculate, infer or estimate a date from a policy term, and do NOT use today's date. If no such date is printed, or you cannot read it with confidence, return null. A null is expected and fine.";
    contentBlocks.push({ type: "text", text: `Review these contractor documents for Freddy Fix It (Calgary home repair platform). Uploaded: ${uploaded.map(k => DOC_LABELS[k]).join(", ")}. Check: ${checkClause}. Be lenient - pass if clearly legitimate.${soloExempt ? " This contractor operates alone with no employees, so WCB coverage is NOT required \u2014 do not consider or mention it." : ""} ${dateClause} Return ONLY JSON:\n{"results":{${schemaInner}},"overall":"approved" or "rejected","summary":"one sentence for contractor"}` });

    const hdrs: Record<string, string> = { "Content-Type": "application/json", "x-api-key": ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" };
    if (hasPdf.length > 0) hdrs["anthropic-beta"] = "pdfs-2024-09-25";

    // ⚠️ The previous version sent a model string that does not exist and never looked at
    // the response status, so every call 404'd and the failure was recorded as a REJECTION.
    // Try an ordered candidate list, retrying ONLY on 404 — a 401/429/5xx is a real fault
    // and must surface, never be mistaken for a verdict about somebody's paperwork.
    const MODEL_CANDIDATES = ["claude-sonnet-5-5", "claude-sonnet-4-5"];
    let aiData: any = null;
    let aiFailure: string | null = null;
    for (const model of MODEL_CANDIDATES) {
      let res: Response;
      try {
        res = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST", headers: hdrs,
          body: JSON.stringify({ model, max_tokens: 1024, messages: [{ role: "user", content: contentBlocks }] }),
        });
      } catch (e) {
        aiFailure = "network error calling Anthropic: " + String(e);
        break;
      }
      if (res.status === 404) { aiFailure = "model " + model + " not available (404)"; continue; }
      if (!res.ok) { aiFailure = "Anthropic returned HTTP " + res.status; break; }
      try { aiData = await res.json(); aiFailure = null; } catch (e) { aiFailure = "unreadable Anthropic response: " + String(e); }
      break;
    }

    // THREE outcomes, not two. "Could not tell" is NOT a rejection — it routes to a human
    // as needs_review. Collapsing it into "rejected" is what falsely rejected 11
    // contractors (all with review_result '{}') and emailed them action-needed notices
    // about documents that nothing had ever read.
    let reviewResult: any;
    let overall: "approved" | "rejected" | "needs_review";
    if (aiFailure || !aiData) {
      reviewResult = {
        overall: "needs_review",
        summary: "Automated review could not complete — a person needs to check these documents.",
        error: aiFailure ?? "no response from Anthropic",
      };
      overall = "needs_review";
    } else {
      const rawText: string = aiData.content?.[0]?.text ?? "";
      let parsed: any = null;
      try { const m = rawText.match(/\{[\s\S]*\}/); if (m) parsed = JSON.parse(m[0]); } catch { parsed = null; }
      if (parsed && (parsed.overall === "approved" || parsed.overall === "rejected")) {
        reviewResult = parsed;
        overall = parsed.overall;
      } else {
        reviewResult = {
          overall: "needs_review",
          summary: "Automated review returned an unreadable verdict — a person needs to check these documents.",
          raw: rawText.slice(0, 500),
        };
        overall = "needs_review";
      }
    }

    /* ── Expiry pass ────────────────────────────────────────────────────────────
       Runs only when the model actually returned per-document results. On a
       needs_review there is nothing to read, and inventing an expiry verdict out
       of a failed call is the v12 mistake in a new costume. */
    type Flag = { key: string; label: string; date: string; days: number; kind: "expired" | "soon" | "stale" };
    const flags: Flag[] = [];
    let insuranceExpiry: string | null = null;
    let wcbIssued: string | null = null;

    if (reviewResult?.results && typeof reviewResult.results === "object") {
      for (const key of DOC_KEYS) {
        const r = (reviewResult.results as Record<string, any>)[key];
        if (!r || typeof r !== "object") continue;
        const exp = day(r.expires);
        const iss = key === "wcb" ? day(r.issued) : null;
        // Normalise what we store back onto the row: a date we could not parse is
        // recorded as null rather than left as whatever string arrived, so the
        // admin panel and any later reader see the same value this code acted on.
        r.expires = exp;
        if (key === "wcb") r.issued = iss;
        if (key === "insurance") insuranceExpiry = exp;
        if (key === "wcb") wcbIssued = iss;

        if (exp) {
          const d = ageDays(exp);
          if (d > GRACE_DAYS) flags.push({ key, label: DOC_LABELS[key], date: exp, days: d, kind: "expired" });
          else if (d > -SOON_DAYS) flags.push({ key, label: DOC_LABELS[key], date: exp, days: d, kind: "soon" });
        }
        if (iss) {
          const age = ageDays(iss);
          if (age > WCB_MAX_AGE) flags.push({ key, label: DOC_LABELS[key], date: iss, days: age, kind: "stale" });
        }
      }
      if (flags.length) reviewResult.expiry_flags = flags;
    }

    /* ⚠️ The ONLY deterministic override of the model's verdict, and it is one
       direction: a coverage document whose printed expiry has passed cannot be
       approved, whatever the model thought of it. Insurance and WCB only — see
       the header for why a date on a trade certificate changes nothing.
       It never moves a verdict the other way, and it never touches needs_review:
       "we couldn't check" plus "and the date looks old" is still a human's call. */
    const lapsed = flags.filter(f => f.kind === "expired" && (f.key === "insurance" || f.key === "wcb"));
    if (overall === "approved" && lapsed.length) {
      overall = "rejected";
      reviewResult.overall = "rejected";
      reviewResult.expired_override = true;
      // Name the document AND the date we read. If the transcription is wrong the
      // contractor can see that at a glance and say so — a vague "action needed"
      // gives him nothing to push back on, and this is the one branch where a
      // misread date reaches a real person.
      reviewResult.summary = lapsed
        .map(f => `Your ${f.label} shows an expiry date of ${f.date}, which has passed — please upload a current copy.`)
        .join(" ") + " If that date is not right, reply to this email and we'll take another look.";
    }

    // ADVISORY ONLY: save the verdict for the admin — never touch contractors.status.
    // The two date columns are the point of the exercise: `insurance_expiry_date`
    // is what lets `insurance_on_file` stop vouching for a lapsed policy. Written
    // only when parsed — a null here means "not read", so an update must never
    // overwrite a good date with a null from a run that couldn't read the file.
    const patch: Record<string, unknown> = { review_result: reviewResult, review_status: overall };
    if (insuranceExpiry) patch.insurance_expiry_date = insuranceExpiry;
    if (wcbIssued) patch.wcb_issued_date = wcbIssued;
    await admin.from("contractors").update(patch).eq("id", contractor_id);

    // A renewal date is a courtesy, not a problem, so it rides on the pass email as
    // one line and never on the action-needed one — that email has exactly one job.
    const soonLine = flags.filter(f => f.kind === "soon").map(f =>
      `<p style="font-size:.9rem;color:rgba(240,244,255,.75);">Heads up: your ${f.label} expires on ${f.date}. Upload the renewal when you have it so your profile stays current.</p>`
    ).join("");

    const name = profile?.first_name || "there";
    const fullName = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "A contractor";
    const email = profile?.email;
    if (email) {
      if (overall === "approved") {
        await sendEmail(email, "Documents received — final review underway",
          `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;background:#1a2236;color:#f0f4ff;padding:2rem;border-radius:12px;"><h2 style="color:#ea6b14;">Thanks, ${name} — your documents look good!</h2><p>Your documents passed our automated checks. Our team is completing your final review now — you'll get an email as soon as your account is active and you can start taking jobs.</p>${soonLine}</div>`);
      } else if (overall === "needs_review") {
        // Our fault, not theirs. Never imply their paperwork fell short when the
        // automated check never ran — that is the email 11 people wrongly received.
        await sendEmail(email, "Documents received — under review",
          `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;background:#1a2236;color:#f0f4ff;padding:2rem;border-radius:12px;"><h2 style="color:#ea6b14;">Thanks, ${name} — we've got your documents.</h2><p>They're with our team for review now. Nothing further is needed from you — you'll get an email as soon as your account is active and you can start taking jobs.</p></div>`);
      } else {
        await sendEmail(email, "Document review — action needed",
          `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;background:#1a2236;color:#f0f4ff;padding:2rem;border-radius:12px;"><h2 style="color:#ea6b14;">Document Review — Action Required</h2><p>Hi ${name}, we need a couple things before activating your account.</p><p style="background:rgba(255,255,255,.06);padding:1rem;border-radius:8px;border-left:3px solid #ea6b14;">${reviewResult.summary}</p><p>Log in to re-upload your documents or contact <a href="mailto:hello@freddyfixit.ca" style="color:#ea6b14;">hello@freddyfixit.ca</a>.</p><a href="https://freddyfixit.ca/login" style="display:inline-block;margin-top:1.5rem;padding:.75rem 1.5rem;background:#ea6b14;color:#fff;border-radius:8px;text-decoration:none;font-weight:600;">Log In →</a></div>`);
      }
    }

    // Tell the admin the AI verdict is in, with a one-click link to review + approve.
    // needs_review is called out as OUR fault so it can't be read as a thin rejection.
    // Every date flag goes to the admin, including the ones that changed nothing —
    // a trade certificate that reads as expired is either a misread worth knowing
    // about or a document worth a second look, and he is the one who can tell.
    const adminDates = flags.length
      ? `<div style="margin-top:1rem;font-size:.9rem;"><strong>Dates read off the documents:</strong>${flags.map(f =>
          f.kind === "expired" ? `<div>⚠️ ${f.label} — expired ${f.date} (${f.days} days ago)${(f.key === "insurance" || f.key === "wcb") ? " · forced this to rejected" : " · advisory only, verdict unchanged"}</div>`
          : f.kind === "stale" ? `<div>⚠️ ${f.label} — issued ${f.date}, ${f.days} days old (limit ${WCB_MAX_AGE}) · advisory only</div>`
          : `<div>• ${f.label} — expires ${f.date} (in ${-f.days} days)</div>`
        ).join("")}<div style="margin-top:.4rem;color:rgba(240,244,255,.6);">Transcribed by the model from the document image. Check it against the document before acting on it.</div></div>`
      : "";

    const adminLede = overall === "needs_review"
      ? `<p style="background:rgba(234,107,20,.14);padding:1rem;border-radius:8px;border-left:3px solid #ea6b14;">The automated check <strong>did not run</strong> — this is not a verdict on their documents. Reason: ${reviewResult.error ?? "unreadable response"}. Open the profile and review the documents yourself.</p>`
      : `<p>The AI verdict is advisory — nothing was activated. Review the documents and approve on their profile page.</p>`;
    await sendEmail(ADMIN_EMAIL, `AI doc review: ${fullName} — ${overall}`,
      `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;background:#1a2236;color:#f0f4ff;padding:2rem;border-radius:12px;"><h2 style="color:#ea6b14;">AI doc review: ${overall}</h2><p><strong>${fullName}</strong> — ${reviewResult.summary ?? ""}</p>${adminLede}${adminDates}<a href="https://freddyfixit.ca/contractors/${contractor_id}" style="display:inline-block;margin-top:1rem;padding:.75rem 1.5rem;background:#ea6b14;color:#fff;border-radius:8px;text-decoration:none;font-weight:600;">Open Admin Review →</a></div>`);

    return json({ status: overall, result: reviewResult });
  } catch (e) {
    console.error(e);
    return json({ error: String(e) }, 500);
  }
});
