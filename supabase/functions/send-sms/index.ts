// Supabase Edge Function: send-sms
//
// The ONE place a text message leaves this platform. Nothing else talks to
// Twilio, so every rule about consent, volume, kind and channel is enforced in
// exactly one spot and a caller cannot route around it by forgetting a check.
//
// Deployed with --no-verify-jwt is WRONG for this one: it must stay JWT-on and
// is additionally guarded in code, because verify_jwt=true is not
// authentication on this project (the anon key is a valid project-signed JWT
// and ships in the browser bundle). Callers prove themselves one of two ways:
//   - x-ff-internal: a single-use token minted by Postgres
//     (issue_internal_token -> consume_internal_token). This is how a DB
//     trigger or a pg_cron kicker calls us.
//   - Authorization: Bearer <service-role key>, for another edge function that
//     already holds the key. Compared in constant time.
// An unauthenticated caller gets 403 and no text is sent.
//
// ============================================================================
// WHAT THIS FUNCTION REFUSES, AND WHY A REFUSAL IS A 200
// ============================================================================
// `sms_send_allowed(user_id, kind)` is asked on every single send and returns
// NULL to allow or a plain-English reason to refuse. A refusal is NORMAL
// OPERATION, not an error: the platform is off until Dec 3, most people have
// not opted in, half the notification kinds never text at all, and a person
// with the app gets a push instead. So a refusal returns HTTP 200 with
// `{ok:true, skipped:"<reason>"}` and is written to `sms_log` with
// status='blocked'.
//
// That choice is deliberate. The caller is almost always a notification path
// that has ALREADY SENT THE EMAIL. If a refusal were a 5xx, a retrying kicker
// would hammer us forever over a person who simply never opted in, and a
// caller that treats errors as failures would start logging noise for the
// commonest case on the platform. The genuine failures — no credentials, no
// from-number, Twilio returning an error — are the ones that get a non-2xx.
//
// ============================================================================
// THE LINE-TYPE SELF-HEAL, WHICH IS WHY THIS FUNCTION CAN RE-ASK
// ============================================================================
// `sms_send_allowed` refuses a number whose `line_type` is still 'unknown',
// because texting a landline costs money and reaches nobody. But only this
// function holds the Twilio credential, so only this function can find out.
// Left alone that is a deadlock: the gate waits for a fact that nothing is
// able to establish, and the symptom is a platform that never sends a single
// text while every check reads green.
//
// So on exactly that one reason, we run a Lookup, record the answer with
// `sms_record_line_type`, and ask the gate ONCE more. One retry, on one
// reason, and the second answer is final. A Lookup failure is not a licence to
// send: we fall through and the original refusal stands.
//
// ============================================================================
// THE OPT-OUT FOOTER IS APPENDED ON THE FIRST TEXT TO A PERSON
// ============================================================================
// Canadian carriers filter A2P long-code traffic silently, and the single
// biggest thing that reads as legitimate is a visible way out. Twilio handles
// the STOP keyword itself, but it does not tell anyone that STOP exists. So the
// first text we ever send a person carries " Reply STOP to opt out." and later
// ones do not — a footer on every message burns a segment forever and makes
// routine updates look like broadcast.
//
// "First" is read off `sms_log` (status='sent'), which is served by a partial
// index. A failed read means we DO append: a duplicate footer is cosmetic, a
// missing one is a compliance problem.
//
// Secrets: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN
//          (SUPABASE_URL / SERVICE_ROLE_KEY auto-injected)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SUPABASE_URL     = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TWILIO_SID       = Deno.env.get("TWILIO_ACCOUNT_SID") ?? "";
const TWILIO_TOKEN     = Deno.env.get("TWILIO_AUTH_TOKEN") ?? "";

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-ff-internal",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

// A text costs money and a body is attacker-influenced in the chat case, so cap
// it. 300 GSM-7 chars is two segments with room for the footer; a third segment
// is a 50% cost increase for a message nobody reads to the end anyway.
const BODY_MAX = 300;
const FOOTER   = " Reply STOP to opt out.";

// Timing-safe compare. A length check first is fine — the length of a key is
// not the secret.
function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Either proof is enough. The internal token is single-use, so it is checked
// LAST — a service-role caller must not burn one.
async function callerIsTrusted(req: Request): Promise<boolean> {
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (bearer && sameSecret(bearer, SERVICE_ROLE_KEY)) return true;

  const t = req.headers.get("x-ff-internal") ?? "";
  if (!t) return false;
  const { data, error } = await admin.rpc("consume_internal_token", {
    p_token: t,
    p_purpose: "edge-internal",
  });
  return !error && data === true;
}

async function settingText(key: string): Promise<string> {
  const { data } = await admin
    .from("platform_settings").select("value").eq("key", key).maybeSingle();
  const v = (data as any)?.value;
  return typeof v === "string" ? v.trim() : "";
}

// Twilio Lookup v2. Returns 'mobile' | 'landline' | 'voip' | null.
// null means "we could not tell", never "it is fine" — the caller treats it as
// a failed read and leaves the existing refusal in place.
async function lookupLineType(e164: string): Promise<string | null> {
  try {
    const url = "https://lookups.twilio.com/v2/PhoneNumbers/"
      + encodeURIComponent(e164) + "?Fields=line_type_intelligence";
    const res = await fetch(url, {
      headers: { Authorization: "Basic " + btoa(`${TWILIO_SID}:${TWILIO_TOKEN}`) },
    });
    if (!res.ok) {
      console.warn("send-sms: lookup HTTP " + res.status);
      return null;
    }
    const j = await res.json();
    const t = String(j?.line_type_intelligence?.type ?? "").toLowerCase();
    if (t === "mobile" || t === "landline" || t === "voip") return t;
    // Twilio also returns fixedVoip / nonFixedVoip / personal / tollFree / etc.
    if (t.includes("voip")) return "voip";
    if (t === "personal") return "mobile";
    return t ? "other" : null;
  } catch (e) {
    console.warn("send-sms: lookup threw", e);
    return null;
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    if (!(await callerIsTrusted(req))) {
      return json({ ok: false, error: "forbidden" }, 403);
    }

    const body = await req.json().catch(() => ({}));

    // ---- action=lookup: used by the opt-in flow, so the gate's line-type
    // ---- question is already answered by the time a real send happens.
    if (String(body?.action || "") === "lookup") {
      const phone = String(body?.phone || "").trim();
      if (!phone) return json({ ok: false, error: "missing phone" }, 400);
      const { data: e164 } = await admin.rpc("sms_e164", { p_phone: phone });
      if (!e164) return json({ ok: true, line_type: null, skipped: "not a mobile-shaped number" });
      if (!TWILIO_SID || !TWILIO_TOKEN) {
        return json({ ok: false, error: "Text messaging is not configured yet." }, 503);
      }
      const t = await lookupLineType(String(e164));
      if (t) await admin.rpc("sms_record_line_type", { p_phone: String(e164), p_line_type: t });
      return json({ ok: true, line_type: t });
    }

    const userId     = String(body?.user_id || "");
    const kind       = String(body?.kind || "");
    const jobId      = body?.job_id ? String(body.job_id) : null;
    const dedupeKey  = body?.dedupe_key ? String(body.dedupe_key) : null;
    let   text       = String(body?.body || "").trim();

    if (!userId) return json({ ok: false, error: "missing user_id" }, 400);
    if (!kind)   return json({ ok: false, error: "missing kind" }, 400);
    if (!text)   return json({ ok: false, error: "missing body" }, 400);

    // A refusal still gets logged, so the owner can see WHY nothing was sent.
    // Logging is best-effort: it must never turn a clean skip into a 500.
    const logSkip = async (reason: string, phone: string | null) => {
      try {
        await admin.rpc("sms_log_write", {
          p_user_id: userId, p_phone: phone, p_kind: kind,
          p_status: "blocked", p_reason: reason, p_job_id: jobId,
          p_provider_sid: null, p_segments: null, p_dedupe_key: null,
        });
      } catch (e) { console.warn("send-sms: skip log failed", e); }
    };

    // ---- Credentials and from-number are REAL failures, named explicitly.
    // A blank from-number is the state the platform is in right now, and the
    // one thing the owner has to do by hand, so it must not read as "consent".
    if (!TWILIO_SID || !TWILIO_TOKEN) {
      await logSkip("Twilio credentials are not set.", null);
      return json({ ok: false, error: "Text messaging is not configured yet." }, 503);
    }
    const from = await settingText("sms_from_number");
    if (!from) {
      await logSkip("No sending number is set (platform_settings.sms_from_number).", null);
      return json({ ok: false, error: "No text-message sending number is set yet." }, 503);
    }

    // ---- THE GATE. Consent, platform state, the effective date, the kind
    // ---- whitelist, push arbitration and the monthly cap, all in one answer.
    let { data: refusal, error: gateErr } = await admin.rpc("sms_send_allowed", {
      p_user_id: userId, p_kind: kind,
    });
    // A gate that cannot be read is a refusal, never a send.
    if (gateErr) {
      console.error("send-sms: gate read failed", gateErr);
      return json({ ok: false, error: "Could not check text-message permission." }, 500);
    }

    // Normalise through the SAME function the gate used, so the number we text
    // and the number consent was recorded against cannot differ by formatting.
    const { data: prof } = await admin
      .from("profiles").select("phone").eq("id", userId).maybeSingle();
    const { data: e164raw } = await admin.rpc("sms_e164", {
      p_phone: (prof as any)?.phone ?? null,
    });
    const to = e164raw ? String(e164raw) : null;

    // ---- The one self-heal: establish the line type, then ask once more.
    if (refusal && String(refusal).startsWith("We have not yet checked") && to) {
      const t = await lookupLineType(to);
      if (t) {
        await admin.rpc("sms_record_line_type", { p_phone: to, p_line_type: t });
        const re = await admin.rpc("sms_send_allowed", { p_user_id: userId, p_kind: kind });
        if (!re.error) refusal = re.data;
      }
    }

    if (refusal) {
      await logSkip(String(refusal), to);
      return json({ ok: true, skipped: String(refusal) });
    }
    if (!to) {
      await logSkip("No mobile number on this account.", null);
      return json({ ok: true, skipped: "No mobile number on this account." });
    }

    // ---- Footer on the first text only. A failed read appends.
    let firstEver = true;
    const prior = await admin
      .from("sms_log").select("id")
      .eq("user_id", userId).eq("status", "sent").limit(1);
    if (!prior.error && (prior.data?.length ?? 0) > 0) firstEver = false;

    if (text.length > BODY_MAX) text = text.slice(0, BODY_MAX - 1).trimEnd() + "…";
    if (firstEver && !/\bSTOP\b/i.test(text)) text += FOOTER;

    // ---- Send. The status callback is what later tells us whether a Canadian
    // ---- carrier quietly dropped it; Twilio signs the exact URL it posts to,
    // ---- so this string must match the webhook's own view of its URL.
    const params = new URLSearchParams({
      To: to,
      From: from,
      Body: text,
      StatusCallback: `${SUPABASE_URL}/functions/v1/sms-webhook`,
    });

    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(TWILIO_SID)}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: "Basic " + btoa(`${TWILIO_SID}:${TWILIO_TOKEN}`),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: params.toString(),
      },
    );
    const out = await res.json().catch(() => ({}));

    if (!res.ok) {
      const code = Number((out as any)?.code ?? 0);
      const msg  = String((out as any)?.message ?? `Twilio HTTP ${res.status}`);
      console.error("send-sms: Twilio error", code, msg);

      // 21610 = this number replied STOP to Twilio directly, so Twilio knows
      // and we did not. Record it, or we keep paying to be refused and the
      // person keeps appearing to be opted in on our side.
      if (code === 21610) {
        try {
          await admin.rpc("sms_record_opt_out", { p_phone: to, p_source: "twilio_21610" });
        } catch (e) { console.warn("send-sms: opt-out record failed", e); }
      }

      // Logged as 'failed', NOT 'sent' — both the dedupe index and the monthly
      // cap are partial on status='sent', so a failure must not consume either.
      try {
        await admin.rpc("sms_log_write", {
          p_user_id: userId, p_phone: to, p_kind: kind,
          p_status: "failed", p_reason: `${code || res.status}: ${msg}`.slice(0, 300),
          p_job_id: jobId, p_provider_sid: (out as any)?.sid ?? null,
          p_segments: null, p_dedupe_key: null,
        });
      } catch (e) { console.warn("send-sms: failure log failed", e); }

      return json({ ok: false, error: "send failed", code }, 502);
    }

    // ---- Logged with status='sent', which is the status the dedupe index and
    // ---- the monthly cap both read. It is never updated afterwards; the
    // ---- carrier's verdict lands in delivery_status via the webhook.
    const sid      = String((out as any)?.sid ?? "") || null;
    const segments = Number((out as any)?.num_segments ?? 0) || null;

    const { error: logErr } = await admin.rpc("sms_log_write", {
      p_user_id: userId, p_phone: to, p_kind: kind,
      p_status: "sent", p_reason: null, p_job_id: jobId,
      p_provider_sid: sid, p_segments: segments, p_dedupe_key: dedupeKey,
    });
    if (logErr) {
      // The text is already gone. Say so loudly rather than reporting failure:
      // a caller that retries on this would send a second real message.
      console.error("send-sms: SENT but log failed", sid, logErr);
    }

    return json({ ok: true, sid, segments });
  } catch (e) {
    console.error("send-sms error:", e);
    return json({ ok: false, error: String(e) }, 500);
  }
});
