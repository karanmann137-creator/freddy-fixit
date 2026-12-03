// Supabase Edge Function: sms-webhook
//
// The one public URL Twilio posts to. It serves TWO different jobs, and they
// are one function on purpose:
//   - Inbound messages: STOP / UNSTOP / HELP from a person's phone.
//   - Delivery status callbacks: what the carrier did with a message we sent.
// Twilio lets you configure one URL per number for inbound and one per message
// for status. Two functions would mean two deploys, two signature verifiers and
// two chances to point one of them at the wrong path — and a mistyped callback
// URL is invisible, because the symptom is simply that no receipts arrive.
// Branching on whether the form carries `MessageStatus` is one line.
//
// Deployed with --no-verify-jwt. It MUST be: Twilio does not send a Supabase
// JWT, so with verify_jwt on, every callback is rejected at the gateway before
// this code runs and the only symptom is silence. That is not a hole, because
// the real authentication is the signature below.
//
// ============================================================================
// X-TWILIO-SIGNATURE IS THE AUTHENTICATION, AND IT IS FRAGILE BY DESIGN
// ============================================================================
// Twilio signs HMAC-SHA1, keyed on the auth token, over the full request URL
// concatenated with every POST parameter in alphabetical order by key, as
// key+value with no separators. Any disagreement about the URL breaks it:
//   - http vs https (we are always behind TLS, so force https)
//   - a redirect (the signature covers the URL Twilio POSTED to, not the one
//     that finally answered — never put a rewrite in front of this)
//   - a host that differs from the one configured in the Twilio console
// So when verification fails the log says WHICH url string we hashed. Without
// that, a signature failure is indistinguishable from a wrong auth token and
// the debugging is guesswork. That log line is the only reason the fault below
// took minutes instead of days, which is the whole argument for printing it.
//
// ⚠️ THE GATEWAY IS ITSELF THE REWRITE THE COMMENT ABOVE WARNS ABOUT (2026-12-02).
// Twilio POSTs to `https://<ref>.supabase.co/functions/v1/sms-webhook` and signs
// THAT string. Inside the Deno runtime, `new URL(req.url).pathname` is
// `/sms-webhook` — the `/functions/v1` prefix has already been stripped by the
// edge gateway before our code sees the request. So the obvious one-liner hashes
// a URL Twilio never signed and EVERY callback 403s.
//
// The failure mode is the nastiest shape on this platform: an ABSENCE. Sending
// works, Twilio accepts the message, `sms_log.status='sent'`, the person's phone
// buzzes — and `delivery_status` stays NULL forever, so the line type is never
// learned, `sms_delivering` (health check 10) can never go green off real
// traffic, and a carrier filter (30007) becomes invisible again. Nothing errors.
// The first live verification text on this project hit exactly this.
//
// So we hash a CANDIDATE LIST: the path as received, and the path with the
// prefix restored. Both are literally this function's own public address, so
// accepting either is not a weakening — it is the same URL written the two ways
// the stack spells it. Keep both: if the gateway ever stops stripping, the
// first candidate starts matching and nothing here needs touching.
//
// It fails CLOSED: a bad or missing signature is 403 and nothing is written.
// The whole point is that this URL is public — anyone can POST
// `Body=STOP&From=+1...` and silence someone else's notifications, or forge a
// `delivered` receipt that makes the health check go green through an outage.
//
// A MISSING AUTH TOKEN IS ALSO 403, not a bypass. "We could not verify" is a
// refusal, same as a gate that cannot read its credential.
//
// ============================================================================
// WHAT EACH BRANCH IS ALLOWED TO DO
// ============================================================================
// Inbound keywords write through `sms_record_opt_out`, which only matches
// phones belonging to a `profiles` row — so a STOP from a number we have never
// heard of records nothing here. That is acceptable only because Twilio
// enforces STOP itself at the account level: it will refuse to send to that
// number afterwards regardless of what our table thinks (we learn it as error
// 21610 in send-sms). Our row is bookkeeping so the person's own settings
// screen tells the truth; Twilio is the actual stop.
//
// Status callbacks write `delivery_status` via `sms_record_delivery` and NEVER
// touch `sms_log.status`. `status` means WHAT WE DID and is frozen at insert,
// because `sms_log_dedupe_key_uniq` and `sms_log_month_idx` are both PARTIAL on
// `status='sent'` — mutating it to 'delivered' would silently drop the row out
// of both, freeing the dedupe key for a second send of the same event and
// removing the message from the monthly cap count.
//
// Secrets: TWILIO_AUTH_TOKEN  (SUPABASE_URL / SERVICE_ROLE_KEY auto-injected)

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SUPABASE_URL     = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TWILIO_TOKEN     = Deno.env.get("TWILIO_AUTH_TOKEN") ?? "";

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

// Twilio wants TwiML or an empty 2xx. It is not a browser, so no CORS here.
const xml = (body: string) =>
  new Response(body, { status: 200, headers: { "Content-Type": "text/xml" } });

const twiml = (msg: string) =>
  xml(`<?xml version="1.0" encoding="UTF-8"?><Response><Message>${
    msg.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] as string))
  }</Message></Response>`);

const empty = () => xml('<?xml version="1.0" encoding="UTF-8"?><Response/>');

// The URL Twilio signed. Deno gives us the path and query; the host must come
// off the forwarded header because the function runs behind the gateway, and
// the scheme is forced to https because the signature was computed over the
// https URL the console holds.
function signedUrlCandidates(req: Request): string[] {
  const u = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") || u.host;
  const PREFIX = "/functions/v1";

  // As received, then with the gateway's stripped prefix restored. Order is
  // only a cost question - whichever matches, matches.
  const paths = [u.pathname];
  if (!u.pathname.startsWith(PREFIX)) paths.push(PREFIX + u.pathname);

  return paths.map((p) => `https://${host}${p}${u.search}`);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// HMAC-SHA1 over url + sorted(key + value) for every POST param.
async function signatureOk(
  urls: string[], params: Record<string, string>, header: string,
): Promise<boolean> {
  if (!TWILIO_TOKEN || !header || urls.length === 0) return false;

  let tail = "";
  for (const k of Object.keys(params).sort()) tail += k + params[k];

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(TWILIO_TOKEN),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );

  for (const url of urls) {
    const mac = await crypto.subtle.sign(
      "HMAC", key, new TextEncoder().encode(url + tail),
    );
    const want = btoa(String.fromCharCode(...new Uint8Array(mac)));
    if (timingSafeEqual(want, header.trim())) return true;
  }
  return false;
}

serve(async (req) => {
  if (req.method === "GET") {
    // A human pasting the URL into a browser to see if it is alive. Say the
    // one thing that is useful and nothing that is a secret.
    return new Response("sms-webhook is live. Twilio POSTs here.", { status: 200 });
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  try {
    const raw = await req.text();
    const form: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(raw)) form[k] = v;

    const urls = signedUrlCandidates(req);
    const sig = req.headers.get("x-twilio-signature") ?? "";

    if (!(await signatureOk(urls, form, sig))) {
      // Name the exact strings we hashed - a signature failure is otherwise
      // indistinguishable from a wrong auth token, and both look like silence.
      console.warn("sms-webhook: signature rejected. hashed urls =", urls.join(" | "),
                   "has_token =", TWILIO_TOKEN ? "yes" : "NO",
                   "has_sig =", sig ? "yes" : "no");
      return new Response("forbidden", { status: 403 });
    }

    // ---- Branch A: delivery status callback -------------------------------
    // `MessageStatus` is present on status callbacks and absent on inbound.
    const status = form["MessageStatus"] || form["SmsStatus"] || "";
    const sid    = form["MessageSid"] || form["SmsSid"] || "";

    if (status && sid && !form["Body"]) {
      // ErrorCode is the useful half: 30007 is a carrier filter (the silent
      // Canadian long-code drop), 30003 an unreachable handset, 21610 a STOP.
      const reason = [form["ErrorCode"], form["ErrorMessage"]]
        .filter(Boolean).join(" ").trim() || null;

      const { error } = await admin.rpc("sms_record_delivery", {
        p_provider_sid: sid, p_status: status, p_reason: reason,
      });
      if (error) console.error("sms-webhook: record delivery failed", sid, error);

      // A carrier filter is the fault this whole receipt path exists to catch,
      // so it gets its own line in the log rather than hiding inside a reason
      // string nobody greps for.
      if (form["ErrorCode"] === "30007") {
        console.error("sms-webhook: CARRIER FILTERED message", sid,
                      "- long-code A2P traffic is being dropped silently");
      }

      // 204 would be tidier, but Twilio treats any 2xx as success and an empty
      // TwiML body is what its docs show, so keep it boring.
      return empty();
    }

    // ---- Branch B: inbound message ---------------------------------------
    const fromPhone = (form["From"] || "").trim();
    const bodyText  = (form["Body"] || "").trim();
    const word      = bodyText.toUpperCase().replace(/[^A-Z]/g, "");

    if (!fromPhone) return empty();

    const STOPS   = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "ARRET"];
    const STARTS  = ["START", "UNSTOP", "YES", "SUBSCRIBE"];

    if (STOPS.includes(word)) {
      const { error } = await admin.rpc("sms_record_opt_out", {
        p_phone: fromPhone, p_source: "sms_stop",
      });
      if (error) console.error("sms-webhook: opt-out failed", error);
      // Twilio sends its own STOP confirmation on registered numbers, so an
      // extra one here would be two messages for one word. Stay quiet.
      return empty();
    }

    if (STARTS.includes(word)) {
      // Deliberately NOT a re-opt-in. Consent is recorded with a surface and a
      // timestamp by `sms_set_opt_in` from a screen the person signed into; a
      // texted "YES" from a number cannot prove who is holding the phone.
      // Point them at the place that can.
      return twiml(
        "Thanks! To turn job texts back on, sign in at freddyfixit.ca and switch "
        + "them on in Settings. Reply HELP for help.",
      );
    }

    if (word === "HELP" || word === "INFO") {
      return twiml(
        "Freddy Fix It: texts about your jobs only. Reply STOP to opt out. "
        + "Help: hello@freddyfixit.ca or freddyfixit.ca",
      );
    }

    // Anything else. People reply to notifications expecting a human, and
    // silence reads as a broken number - so say where the conversation lives.
    if (bodyText) {
      return twiml(
        "This number only sends job updates and isn't monitored. Please reply in "
        + "your dashboard at freddyfixit.ca so it stays on your job record.",
      );
    }

    return empty();
  } catch (e) {
    console.error("sms-webhook error:", e);
    // A 500 makes Twilio retry, which is right for a transient fault.
    return new Response("error", { status: 500 });
  }
});
