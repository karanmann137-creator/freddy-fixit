import { useState, useEffect } from "react";
import { supabase } from "@/lib/supabase";
import { Ic } from "@/components/Ic";
import DeadEnd from "@/components/ui/DeadEnd";

/**
 * THE ONLY PLACE ANYONE CAN ASK TO BE TEXTED.
 *
 * ⚠️ WITHOUT THIS CARD THE WHOLE SMS FEATURE IS UNREACHABLE, AND THAT WAS THE
 * LITERAL STATE OF IT UNTIL 2026-12-22. Thirteen `sms_*` functions, a consent
 * table, a line-type check, a monthly cap, a Twilio number and a health check
 * all existed and were correct — and `sms_set_opt_in` was called from NO
 * SURFACE AT ALL, so the only row in `sms_consent` was the owner's, inserted by
 * hand in SQL. That is the "correct, granted and gated correctly can still be
 * unreachable, and nothing reports it" case CLAUDE.md names: 0 consent rows
 * against 32 accounts with a phone on file was never an engagement problem,
 * it was a missing button.
 *
 * IT ASKS `sms_status()` AND BRANCHES ON STATE, NEVER ON PROSE. The server
 * returns `enabled`, `has_phone`, `opted_in`, `stale_phone` and `line_type` as
 * fields precisely so this file does not have to read `blocked`'s wording to
 * decide what to render — `blocked` is DISPLAYED, never matched on.
 *
 * THE THREE STATES, in the order CLAUDE.md puts them:
 *   * not needed yet  → render nothing. Signed out, or `sms_enabled` false
 *     platform-wide: nobody needs a control for something that does not run.
 *   * blocked, reason known → render the reason AND the thing that clears it.
 *     No mobile number is the common one, and the fix lives in ProfileBar's
 *     "Edit profile" — so this card says so in words rather than growing a
 *     second phone write path. A landline that cannot receive texts is the
 *     other, and there is no fix for it, so it says email continues instead.
 *   * we could not tell → `DeadEnd`. A failed read here hides the one control
 *     an opted-in person came to Settings to turn OFF, which is the worst
 *     possible thing to hide: STOP still works from the phone, but a control
 *     that silently vanishes reads as a platform that will not let you leave.
 *
 * There is deliberately no disabled toggle on any branch. A dead switch next
 * to "you have no mobile number" is a control that can never succeed.
 */

type Status = {
  signed_in?: boolean;
  enabled?: boolean;
  has_phone?: boolean;
  phone?: string | null;
  opted_in?: boolean;
  stale_phone?: boolean;
  line_type?: string | null;
  blocked?: string | null;
};

/**
 * The one sentence under "On", built in priority order so two true things can
 * never both speak. `line_type` is null until `send-sms` has resolved the
 * number with Twilio's Lookup, which happens on the verification text the
 * opt-in itself kicks — so "still checking" is the normal first state, not a
 * fault, and it must not read like one.
 */
function onNote(s: Status): string {
  if (s.line_type === "landline")
    return "This number is a landline, so it can't receive texts. Your email updates carry on as normal.";
  if (!s.line_type)
    return "We're checking that this number can receive texts. You should get a confirmation text shortly.";
  if (s.blocked) return s.blocked;
  return "You'll get a text when something needs you — a new estimate, a balance to pay, or your pro on the way.";
}

export default function TextUpdates() {
  const [s, setS] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = () => {
    setFailed(false);
    void supabase.rpc("sms_status").then(({ data, error }) => {
      // A failed read is not "signed out" and not "off" — see the header.
      if (error || !data) { setS(null); setFailed(true); return; }
      setS(data as Status);
    });
  };
  useEffect(() => {
    void supabase.rpc("sms_status").then(({ data, error }) => {
      if (error || !data) { setFailed(true); return; }
      setS(data as Status);
    });
  }, []);

  // `sms_set_opt_in` RETURNS the new status, so the write's own answer is what
  // re-renders the card. A re-read could fail and blank a state we were just
  // handed, which is the `BlockedPeople` unblock reasoning.
  const choose = async (on: boolean) => {
    setBusy(true);
    setErr(null);
    const { data, error } = await supabase.rpc("sms_set_opt_in", { p_opt_in: on, p_surface: "settings" });
    setBusy(false);
    if (error) { setErr(error.message || "That didn't go through. Try again."); return; }
    if (data) setS(data as Status);
  };

  if (failed) {
    return (
      <DeadEnd
        msg="We couldn't check your text message settings."
        retryLabel="Try again"
        onRetry={load}
      />
    );
  }

  // Still reading, signed out, or the feature isn't running platform-wide.
  if (!s || !s.signed_in || !s.enabled) return null;

  const card: React.CSSProperties = {
    background: "rgba(var(--ff-fg), .04)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .1)",
    borderRadius: "12px", padding: "1rem 1.05rem", marginBottom: "var(--ff-s5)",
  };
  const sectionTitle: React.CSSProperties = {
    fontFamily: "'DM Sans',sans-serif", fontSize: ".72rem", letterSpacing: ".08em", textTransform: "uppercase",
    color: "rgb(var(--ff-muted))", margin: "0 0 var(--ff-s3)", fontWeight: 600,
  };
  const body: React.CSSProperties = {
    fontSize: ".88rem", color: "rgb(var(--ff-muted))", margin: "0 0 var(--ff-s3)", lineHeight: 1.5,
  };
  const primary: React.CSSProperties = {
    width: "100%", padding: ".75rem 1rem", minHeight: 48,
    background: "var(--ff-c10)", color: "#fff", border: "none", borderRadius: "10px",
    fontFamily: "inherit", fontWeight: 700, fontSize: ".9rem",
    cursor: busy ? "default" : "pointer", opacity: busy ? .7 : 1,
  };
  const quiet: React.CSSProperties = {
    width: "100%", padding: ".7rem 1rem", minHeight: 48,
    background: "rgba(var(--ff-fg), .06)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .14)",
    borderRadius: "10px", color: "var(--ff-text)",
    fontFamily: "inherit", fontWeight: 600, fontSize: ".88rem",
    cursor: busy ? "default" : "pointer", opacity: busy ? .7 : 1,
  };

  return (
    <div style={card}>
      <p style={sectionTitle}>Text messages</p>

      {!s.has_phone ? (
        <p style={{ ...body, margin: 0 }}>
          We don't have a mobile number for you, so there's nothing to text yet. Add one with
          {" "}<strong style={{ color: "var(--ff-text)" }}>Edit profile</strong> at the top of this page and
          this setting will appear.
        </p>
      ) : s.stale_phone ? (
        <>
          <p style={body}>
            Your mobile number changed, so texts are paused. Turn them on again to confirm the new number.
          </p>
          <button onClick={() => choose(true)} disabled={busy} style={primary}>
            {busy ? "Turning on…" : "Text me at my new number"}
          </button>
        </>
      ) : s.opted_in ? (
        <>
          <p style={body}>
            <strong style={{ color: "var(--ff-text)" }}>On</strong> for {s.phone}. {onNote(s)}
          </p>
          <button onClick={() => choose(false)} disabled={busy} style={quiet}>
            {busy ? "Turning off…" : "Stop texting me"}
          </button>
        </>
      ) : (
        <>
          <p style={body}>
            Get a text when something needs you, instead of waiting on email. Job updates only — never
            marketing. Message and data rates may apply, and you can stop any time from here or by
            replying STOP.
          </p>
          <button onClick={() => choose(true)} disabled={busy} style={primary}>
            {busy ? "Turning on…" : "Text me job updates"}
          </button>
        </>
      )}

      {err && (
        <p style={{
          display: "flex", gap: "var(--ff-s1)", alignItems: "flex-start",
          fontSize: ".82rem", color: "var(--ff-danger)", lineHeight: 1.5, margin: ".75rem 0 0",
        }}>
          <span style={{ flexShrink: 0, marginTop: "var(--ff-s1)" }}><Ic name="alert-triangle" size={13} /></span>
          <span>{err}</span>
        </p>
      )}
    </div>
  );
}
