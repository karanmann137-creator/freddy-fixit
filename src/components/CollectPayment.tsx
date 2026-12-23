// ─────────────────────────────────────────────────────────────────────────────
// src/components/CollectPayment.tsx — "Collect payment now", the thing the
// contractor presses while they are still standing in the kitchen.
//
// WHY IT EXISTS. A 40/60 job leaves a balance the CLIENT has to pay before
// anybody gets paid, and until 2026-12-22 the only thing that ever asked for it
// was `run_reminders()` step 8, on a 24h → 3d → 7d ladder. So the contractor
// with their tools packed, three feet from the one person who can clear the
// balance, had nothing to press and the job sat for a day before the platform
// said a word. The copy that used to live here said "a friendly message from
// you usually speeds it up" — advice, with no control attached to it.
//
// WHAT IT CANNOT DO. It does not take money, it does not touch Stripe, and it
// cannot move a cent. The button calls `request_job_balance(uuid)`, which
// writes ONE `balance_owed` notification; the client still pays through the
// same `create-balance-payment` path behind the same 428 contract gate. The
// QR is a link to the client's own dashboard — a scan by the wrong phone lands
// a stranger on a login screen, not on a payment form.
//
// ── THE FOUR PAYOUT GUARDS: NONE ARE TOUCHED ─────────────────────────────────
//   1. confirm_job_completion()   — unchanged
//   2. auto_confirm_stale_jobs()  — unchanged
//   3. release-payment            — unchanged
//   4. reconcile-payouts          — unchanged
// Nothing here writes `funded_amount` or anything `fully_funded` is generated
// from, and this is the browser, which cannot authorise a transfer in any case.
//
// ── TWO WAYS TO ASK, BECAUSE ONLY ONE OF THEM WORKS AT THE DOOR ──────────────
// The ask (the button) goes through the platform: bell + email + a text to a
// client who has opted in — none of which is any use when the client is standing
// right there with a phone in their hand. The QR is the half that works with no
// messaging infrastructure at all: they point their camera at the contractor's
// screen and land on their own dashboard with the balance in front of them.
//
// ⚠️ THE BUTTON'S SUCCESS MESSAGE NAMES THE CHANNELS THAT ACTUALLY FIRED, AND
// THAT WORDING IS LOAD-BEARING. It used to say bell and email only, because
// `sms_enabled` was false and nothing bridged a notification row to `send-sms`
// — a message promising "we've texted them" would have been a lie the
// contractor discovered at the client's silence. Both halves landed 20261222
// (`sms_on_notification_insert` on `public.notifications`, and the Settings
// opt-in card that is the only way anyone can consent), so the sentence now
// names the text too — CONDITIONALLY, and that is not hedging.
//
// The text is conditional on something THIS BROWSER CANNOT KNOW: the kick is a
// fire-and-forget `net.http_post` from a trigger, so at the moment the RPC
// returns, nobody — not the trigger, not `request_job_balance` — knows whether
// Twilio accepted it, and most clients have not opted in at all. "and a text,
// if they've turned texts on" is the only form that is true in both cases.
// Asking the server to resolve it would mean `request_job_balance` reporting on
// a POST it does not wait for, which is a promise no caller could keep.
//
// Bell and email stay unconditional: the Database Webhook on
// `public.notifications` emails `balance_owed` because it is deliberately
// absent from `EMAIL_HANDLED_ELSEWHERE` in `send-notification`.
//
// ── NO QR PACKAGE ────────────────────────────────────────────────────────────
// `src/lib/qr.ts` is ~420 lines of encoder rather than a dependency because the
// app ships six runtime dependencies and a QR library is 40KB+ for one card on
// one screen. It is verified mechanically by `tools/check_qr.py`, which decodes
// every code it produces with an independent spec decoder — read that file's
// header before touching the encoder.
// ─────────────────────────────────────────────────────────────────────────────

import { useMemo, useState } from "react";
import { Ic } from "@/components/Ic";
import { supabase } from "@/lib/supabase";
import { jobBalanceDue } from "@/lib/jobFunding";
import { qrPath } from "@/lib/qr";

/** The client's own dashboard, deep-linked to the job. Mirrors the URL the RPC
 *  puts in the notification, so the scan and the email land in one place. */
const payUrl = (jobId: string) =>
  "https://freddyfixit.ca/client-dashboard?job=" + jobId;

export default function CollectPayment({ job, onError }: {
  job: any;
  onError?: (m: string) => void;
}) {
  const [busy, setBusy]   = useState(false);
  const [sent, setSent]   = useState<string | null>(null);
  const [showQr, setQr]   = useState(false);
  const [copied, setCopy] = useState(false);

  const url  = payUrl(job.id);
  const owed = jobBalanceDue(job);

  // Built only once the contractor opens it. A v5 code is 1,369 modules and the
  // path string is ~15KB; computing it for every collapsed card on the jobs
  // list would be work for a thing nobody is looking at.
  //
  // The try/catch is not defensive theatre: `encodeQR` REFUSES a payload over
  // 106 bytes rather than emitting a code that cannot be scanned, and this URL
  // is 81 bytes for every uuid there will ever be — so the throw is reachable
  // only if the URL shape changes. If it ever does, the link below still works
  // and the contractor is told the picture is the part that broke.
  const qr = useMemo(() => {
    if (!showQr) return null;
    try { return qrPath(url); } catch { return "failed" as const; }
  }, [showQr, url]);

  const ask = async () => {
    setBusy(true);
    setSent(null);
    try {
      const { data, error } = await supabase.rpc("request_job_balance", { p_job_id: job.id });
      if (error) throw error;
      const r: any = data ?? {};
      if (r.ok) {
        setSent("Asked. " + (job.client?.first_name || "Your client")
          + " just got a notification and an email with a link to pay $"
          + Number(r.owed ?? owed).toFixed(2)
          + " — and a text, if they've turned texts on.");
      } else {
        // The server's own sentence, shown as written. Branching on its wording
        // is how "a platform settlement delay" once got reported to a client as
        // "you owe a balance" with no button anywhere to pay it.
        setSent(String(r.reason || "We couldn't ask for the balance just now."));
      }
    } catch (e: any) {
      let m = "We couldn't ask for the balance just now. Refresh and try again.";
      try { const j = await (e as any).context?.json?.(); if (j?.error) m = j.error; } catch {}
      if (onError) onError(m); else setSent(m);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopy(true);
      setTimeout(() => setCopy(false), 2200);
    } catch {
      // Clipboard blocked (http, or an OS that wants a user gesture we already
      // had). Reveal the QR instead of failing silently — the contractor still
      // has a way to hand the link over.
      setQr(true);
    }
  };

  const btn: React.CSSProperties = {
    flex: "1 1 10rem", minHeight: 48, padding: "var(--ff-s3) var(--ff-s4)", borderRadius: 10,
    fontFamily: "'Bebas Neue',sans-serif", letterSpacing: ".04em", fontSize: "1rem",
    cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center",
    gap: "var(--ff-s1)",
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--ff-s3)", marginTop: "var(--ff-s3)" }}>
      <div style={{ display: "flex", gap: "var(--ff-s2)", flexWrap: "wrap" }}>
        <button
          onClick={ask}
          disabled={busy}
          style={{ ...btn, background: "var(--ff-c10)", color: "#fff", border: "none", fontWeight: 700 }}>
          <Ic name="dollar" size={15} color="#fff" />
          {busy ? "Asking…" : "Ask for the balance"}
        </button>
        <button
          onClick={() => setQr(v => !v)}
          style={{ ...btn, background: "rgba(var(--ff-fg), .06)", color: "var(--ff-text)",
                   border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .18)" }}>
          <Ic name="smartphone" size={15} />
          {showQr ? "Hide code" : "Show code to scan"}
        </button>
      </div>

      {sent && (
        <div style={{ fontSize: ".8rem", color: "var(--ff-text)", lineHeight: 1.5,
                      background: "rgba(var(--ff-fg), .05)", borderRadius: 8, padding: "var(--ff-s2) var(--ff-s3)" }}>
          <Ic name="bell" size={12} color="var(--ff-c10)" style={{ marginRight: 4 }} />
          {sent}
        </div>
      )}

      {showQr && (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center",
                      gap: "var(--ff-s2)", padding: "var(--ff-s4)", borderRadius: 10,
                      background: "rgba(var(--ff-fg), .05)" }}>
          {qr === "failed" || qr === null ? (
            <div style={{ fontSize: ".8rem", color: "var(--ff-text)", textAlign: "center", lineHeight: 1.5 }}>
              We couldn't draw the code on this device. Use Copy pay link below and
              send it to {job.client?.first_name || "your client"} instead.
            </div>
          ) : (
            <>
              {/* White plate, always. A QR is read as dark-on-light and the
                  dashboard is navy; drawing the modules in --ff-text on the
                  card's own background produces a picture that looks like a QR
                  code and scans on nothing. */}
              <svg
                viewBox={"0 0 " + qr.side + " " + qr.side}
                width={200} height={200}
                shapeRendering="crispEdges"
                role="img"
                aria-label="Scan to pay the balance"
                style={{ background: "#fff", borderRadius: 8, maxWidth: "min(240px, 70vw)", height: "auto" }}>
                <path d={qr.d} fill="#000" />
              </svg>
              <div style={{ fontSize: ".78rem", color: "var(--ff-c10)", textAlign: "center", lineHeight: 1.5 }}>
                {(job.client?.first_name || "Your client")} points their camera at this to
                open their dashboard and pay {"$" + owed.toFixed(2)}.
              </div>
            </>
          )}
          <button
            onClick={copy}
            style={{ ...btn, flex: "0 0 auto", minHeight: 44, fontSize: ".9rem",
                     background: "transparent", color: "var(--ff-text)",
                     border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .18)" }}>
            <Ic name="link" size={14} />
            {copied ? "Copied" : "Copy pay link"}
          </button>
        </div>
      )}
    </div>
  );
}
