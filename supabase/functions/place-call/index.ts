// Supabase Edge Function: place-call
//
// Masked calling. The client and the pro on a job can speak without either one
// learning the other's number, and without a phone number ever crossing into
// the browser.
//
// WHY IT EXISTS. `chat_guard()` BLOCKS a phone number typed into chat, because
// handing a number over is how a job leaves the platform. That is the right
// call, and it leaves a real need unanswered: a pro standing outside a locked
// gate needs the client NOW, and a chat message is not a doorbell. This is the
// sanctioned third option — not "break the rule", not "don't reach them".
//
// ============================================================================
// TWO OUTBOUND LEGS FROM ONE NUMBER — AND THE CALLER NEEDS A PHONE TOO
// ============================================================================
// The press rings THE CALLER first. When they pick up, Twilio dials the other
// party with `callerId` set to the platform number. Neither handset is ever
// told the other's digits.
//
// It is NOT a number pool and NOT Twilio Proxy: there is no per-pair number to
// allocate, no inbound routing table, no second number to rent. The surprising
// consequence is that **the caller needs a phone number on file as well** — we
// ring them first — so `call_block_for` names that in plain English rather
// than letting the press fail silently.
//
// ============================================================================
// NO PUBLIC TwiML ENDPOINT, DELIBERATELY
// ============================================================================
// The textbook build hosts a TwiML URL that Twilio fetches when the first leg
// answers. We pass `Twiml` INLINE on the create-call request instead (the two
// parameters are mutually exclusive in Twilio's API). That deletes an entire
// internet-facing endpoint, its signature verification, and the token table it
// would have needed to map a ringing call back to a job — three things that can
// only ever be wrong. `<Dial>` needs no action callback, so the absolute-URL
// rule that applies to `<Gather>`/`<Record>`/`<Pay>` does not apply here.
//
// ============================================================================
// WHAT THIS FUNCTION DOES NOT TOUCH
// ============================================================================
// None of the four payout guards. Nothing here reads or writes `funded_amount`,
// `fully_funded`, or any money column. A phone call cannot move a cent.
//
// ============================================================================
// verify_jwt=true IS NOT AUTHENTICATION, SO THE CALLER IS RESOLVED IN CODE
// ============================================================================
// The anon key is a valid project-signed JWT and ships in the browser bundle.
// So the caller is resolved with `admin.auth.getUser(jwt)` and taken from the
// token — **never** from the request body. A body-supplied `caller_id` would
// let anyone ring anyone by editing one field. There is no `caller_id`
// parameter at all; that is the enforcement.
//
// ============================================================================
// A REFUSAL IS A 200, A FAULT IS NOT
// ============================================================================
// `call_block_for` returns NULL (allowed) or a plain-English reason, the same
// shape as `job_money_block()` and `contract_ready()`. A refusal is NORMAL —
// the other party has no number, the job closed, the daily cap is hit — so it
// comes back as HTTP 200 `{ok:false, error:"<reason>"}` and the browser shows
// that sentence as written. Genuine faults (no credentials, no voice number, an
// unreadable gate, Twilio erroring) are the only non-2xx answers.
//
// That split keeps the frontend to ONE read. `supabase.functions.invoke`
// throws the response body away on a non-2xx, so a refusal sent as a 4xx would
// force every caller through the `error.context.json()` dance to recover the
// one sentence it exists to show — and a caller that forgot would render
// "Edge Function returned a non-2xx status code" to a homeowner.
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
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

/**
 * Escape for XML text and attributes.
 *
 * E.164 numbers are `+` and digits, so nothing here will ever need escaping in
 * practice — which is exactly why it is applied anyway. The numbers arrive from
 * `sms_e164()` today; the day someone passes this function a name or a job
 * title to read out, the escaping must already be in place rather than be the
 * thing that was obvious in hindsight. Inline TwiML means an unescaped `&` is a
 * malformed document and a call that never connects.
 */
function xml(s: string): string {
  return s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

async function settingText(key: string): Promise<string> {
  const { data } = await admin
    .from("platform_settings").select("value").eq("key", key).maybeSingle();
  const v = (data as any)?.value;
  return typeof v === "string" ? v.trim() : "";
}

/** Normalise through the same function SMS uses, so one number means one number. */
async function e164(phone: unknown): Promise<string | null> {
  const { data } = await admin.rpc("sms_e164", { p_phone: phone == null ? null : String(phone) });
  return data ? String(data) : null;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    // ---- Who is calling. From the token, never the body. Resolved BEFORE the
    // ---- job row is read, so a 404-vs-403 difference can never be used to
    // ---- probe whether a job id exists.
    const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!jwt) return json({ ok: false, error: "Sign in to call." }, 401);

    const { data: au, error: auErr } = await admin.auth.getUser(jwt);
    const callerId = au?.user?.id ?? null;
    if (auErr || !callerId) return json({ ok: false, error: "Sign in to call." }, 401);

    const body = await req.json().catch(() => ({}));
    const jobId = String((body as any)?.job_id || "");
    if (!jobId) return json({ ok: false, error: "missing job_id" }, 400);

    // ---- THE GATE. One answer, shared with nothing and duplicated nowhere.
    const { data: refusal, error: gateErr } = await admin.rpc("call_block_for", {
      p_job_id: jobId, p_user_id: callerId,
    });
    // A gate that cannot be read is a refusal, never a call.
    if (gateErr) {
      console.error("place-call: gate read failed", gateErr);
      return json({ ok: false, error: "We couldn't check whether this call is allowed. Try again." }, 500);
    }

    // The job row is read AFTER the gate has already confirmed this caller is a
    // party to it, so there is nothing here to learn by asking.
    const { data: job } = await admin
      .from("jobs").select("client_id, contractor_id").eq("id", jobId).maybeSingle();
    const calleeId = (job as any)
      ? (callerId === (job as any).client_id ? (job as any).contractor_id : (job as any).client_id)
      : null;

    // Best-effort logging: a log write must never turn a clean refusal into a
    // 500, and `callee_id` is NOT NULL on `call_log`, so a refusal we cannot
    // attribute to two people simply goes unlogged rather than throwing.
    const logRow = async (status: string, reason: string | null, sid: string | null) => {
      if (!calleeId) return;
      try {
        await admin.rpc("call_log_write", {
          p_job_id: jobId, p_caller_id: callerId, p_callee_id: calleeId,
          p_status: status, p_reason: reason, p_provider_sid: sid,
        });
      } catch (e) { console.warn("place-call: log failed", e); }
    };

    if (refusal) {
      await logRow("blocked", String(refusal), null);
      return json({ ok: false, error: String(refusal) });
    }

    // ---- Credentials and the voice number are REAL failures, named as such.
    // A blank `voice_from_number` is the state the platform is in until the
    // owner sets a number he has confirmed carries voice — and because
    // `platform_status().calling` reads the same row, the button is hidden
    // while that is true. Reaching this branch means a stale tab, so it says
    // the one thing that clears a stale tab.
    if (!TWILIO_SID || !TWILIO_TOKEN) {
      await logRow("failed", "Twilio credentials are not set.", null);
      return json({ ok: false, error: "Calling isn't configured yet." }, 503);
    }
    const from = await settingText("voice_from_number");
    if (!from) {
      await logRow("failed", "No voice number is set (platform_settings.voice_from_number).", null);
      return json({ ok: false, error: "Calling isn't switched on yet. Refresh the page." }, 503);
    }

    // ---- Both numbers. The gate already proved both exist; this re-reads them
    // ---- because the gate returns a reason, not a directory — it never hands
    // ---- a phone number back to anybody, including to us.
    const { data: rows, error: phErr } = await admin
      .from("profiles").select("id, phone").in("id", [callerId, calleeId]);
    if (phErr) {
      console.error("place-call: phone read failed", phErr);
      await logRow("failed", "Could not read phone numbers.", null);
      return json({ ok: false, error: "We couldn't start the call. Try again." }, 500);
    }
    const myRaw     = (rows ?? []).find((r: any) => r.id === callerId)?.phone ?? null;
    const theirRaw  = (rows ?? []).find((r: any) => r.id === calleeId)?.phone ?? null;
    const myPhone   = await e164(myRaw);
    const theirPhone = await e164(theirRaw);
    if (!myPhone || !theirPhone) {
      // Only reachable if a number was edited between the gate and here, or if
      // it is shaped in a way `sms_e164` rejects. Both are the person's own
      // number to fix, so say which end is wrong.
      const reason = !myPhone
        ? "We couldn't use your mobile number. Check it in Settings."
        : "We couldn't use their phone number. Send a message instead.";
      await logRow("blocked", reason, null);
      return json({ ok: false, error: reason });
    }

    // ---- The call. Leg one rings the CALLER; `<Dial>` is leg two.
    //
    // `timeout` is 25s rather than Twilio's default 60: a pro holding a phone
    // to their ear outside somebody's gate gives up long before a minute, and a
    // ring that outlives the caller's patience bills two legs for nothing. The
    // closing `<Say>` is what makes a no-answer legible — without it the line
    // just goes dead and the caller cannot tell a missed call from a broken
    // feature, which is the same ambiguity the three-states rule exists to kill.
    const twiml =
      "<Response>"
      + "<Say>Connecting your Freddy Fix It call. Please hold.</Say>"
      + '<Dial timeout="25" callerId="' + xml(from) + '">'
      + "<Number>" + xml(theirPhone) + "</Number>"
      + "</Dial>"
      + "<Say>They did not pick up. Try again later, or send a message instead.</Say>"
      + "</Response>";

    const params = new URLSearchParams({ To: myPhone, From: from, Twiml: twiml });

    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(TWILIO_SID)}/Calls.json`,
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
      // ⚠️ LOGS THE CODE AND THE HTTP STATUS, NEVER TWILIO'S `message`.
      // `call_log` holds user ids and not numbers by design, and Twilio's error
      // text QUOTES THE NUMBER IT REFUSED — so logging the message here would
      // put both parties' mobile numbers into the function logs and undo the
      // masking this function exists to provide. The numeric code is enough to
      // triage (21215 / 21210 / 13224 are the geo-permission family) and is the
      // one part of the payload that cannot carry a phone number.
      console.error("place-call: Twilio error", code, res.status);
      await logRow("failed", `${code || res.status}`, (out as any)?.sid ?? null);

      // 21215 / 21210 / 13224 are "this number can't originate or reach that",
      // which from the caller's side is the platform's problem, not theirs.
      return json({
        ok: false,
        error: "We couldn't connect that call. Try again, or send a message instead.",
      }, 502);
    }

    const sid = String((out as any)?.sid ?? "") || null;
    // Logged as 'placed', which is the ONLY status the daily cap counts — a run
    // of refusals can never lock somebody out of the one call they need.
    await logRow("placed", null, sid);

    return json({ ok: true, sid });
  } catch (e) {
    console.error("place-call error:", e);
    return json({ ok: false, error: "We couldn't start the call. Try again." }, 500);
  }
});
