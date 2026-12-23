import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { Ic } from "@/components/Ic";
import { canCall, type ChatViewer } from "@/lib/chatUnread";
import { usePlatformStatus } from "@/lib/platformStatus";

/**
 * THE ONLY WAY TO START A MASKED CALL.
 *
 * Pressing it rings YOUR phone first; when you pick up, we connect you to the
 * other party with the platform's number as the caller ID. Neither side ever
 * learns the other's digits, and no number is ever sent to the browser — see
 * `supabase/functions/place-call/index.ts` for the two-leg mechanics.
 *
 * ⚠️ WHY A BUTTON EXISTS AT ALL. `chat_guard()` BLOCKS a phone number typed
 * into chat, because handing a number over is how a job leaves the platform.
 * That rule is right and it left a real need unanswered: a pro at a locked gate
 * needs the client NOW, and a chat message is not a doorbell. Until this
 * shipped, the only two options were "break the rule" or "don't reach them" —
 * which is the circumvention-pressure case, not a user-education case. Remove
 * this button and that pressure comes straight back.
 *
 * THE THREE STATES, in the order CLAUDE.md puts them:
 *   * not needed yet  → render nothing. Three ways to get here, all meaning
 *     "a call is not a thing on this job": the platform holds no voice number
 *     (`status.calling`), the read hasn't landed (`!ready`), or `canCall()` is
 *     false for this job. None of them is a fault and none deserves a control.
 *   * blocked, reason known → the server's own sentence, rendered as written.
 *     EVERY refusal `call_block_for` can return names the thing that clears it,
 *     so there is nothing to add and nothing to rephrase here.
 *   * we could not tell → the same inline sentence, with a Try again. There is
 *     deliberately no `DeadEnd` on this surface: a failed call attempt does not
 *     hide anything a person came to the page for — messaging, which is the
 *     alternative every refusal points at, is right there on the same card.
 *     `DeadEnd` is for a surface that cannot answer its question at all.
 *
 * ⚠️ IT BRANCHES ON `ok`, NEVER ON THE WORDING OF `error`. Same contract as
 * `TextUpdates` and the `blocked` field it displays: the sentence is DISPLAYED,
 * never matched on. A refusal is a 200 `{ok:false, error}` and a fault is a
 * non-2xx — so the `error.context` dance below is only ever reached by a real
 * fault, and the one-line happy read handles everything normal.
 *
 * There is no disabled state. While a call is going out the label changes and
 * the press is ignored by the `busy` check — a greyed button would be a control
 * that cannot succeed, and the three-states rule forbids one.
 */
export default function CallButton({
  job,
  ctx,
  label = "Call",
}: {
  job: any;
  ctx?: ChatViewer;
  /** "Call" on a job card; pass e.g. "Call your pro" where it needs a subject. */
  label?: string;
}) {
  const { status, ready } = usePlatformStatus();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // Not needed yet — see the header. `calling` is false for every failed read of
  // `platform_status()` by design, so this also covers "we couldn't tell whether
  // the platform can call", which is the one place in this file where silence is
  // the right answer: there is no voice number to use and nothing a person could
  // do about it from here.
  if (!ready || !status.calling || !canCall(job, ctx)) return null;

  const press = async () => {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    setDone(false);
    try {
      const { data, error } = await supabase.functions.invoke("place-call", {
        body: { job_id: job.id },
      });
      if (error) {
        // A genuine fault. `invoke` throws the body away on a non-2xx, so the
        // reason has to be dug off `error.context` — the standing pattern.
        let m = "We couldn't start the call. Try again.";
        try {
          const j = await (error as any).context?.json?.();
          if (j?.error) m = j.error;
        } catch {
          // The body wasn't JSON (a gateway error page, a dropped connection).
          // The default sentence above already says the useful thing, and
          // throwing here would replace it with a blank screen.
        }
        setMsg(m);
        return;
      }
      if (!data?.ok) {
        // The normal refusal path: a 200 carrying one plain-English sentence
        // that names its own remedy. Rendered exactly as the server wrote it.
        setMsg(String(data?.error || "We couldn't start the call. Try again."));
        return;
      }
      setDone(true);
    } finally {
      setBusy(false);
    }
  };

  const btn: React.CSSProperties = {
    display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "var(--ff-s2)",
    padding: ".7rem 1rem", minHeight: 48,
    background: "rgba(var(--ff-fg), .06)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .14)",
    borderRadius: "10px", color: "var(--ff-text)",
    fontFamily: "'Bebas Neue',sans-serif", letterSpacing: ".04em",
    fontWeight: 600, fontSize: ".95rem",
    cursor: busy ? "default" : "pointer", opacity: busy ? .7 : 1,
  };

  // The top margin lives HERE and not in a wrapper at the mount, because this
  // component returns null on three of its four states — a wrapping div with
  // `marginTop` would leave the margin behind as dead space every time the
  // button hid itself, which is the invisible kind of layout bug.
  return (
    <div style={{ marginTop: "var(--ff-s4)" }}>
      <button onClick={press} style={btn}>
        <Ic name="phone" size={15} />
        <span>{busy ? "Ringing you…" : label}</span>
      </button>

      {done && (
        <p style={{
          fontSize: ".82rem", color: "rgb(var(--ff-muted))", lineHeight: 1.5, margin: ".6rem 0 0",
        }}>
          {/* Said in the order it happens, because the first thing that happens
              is the surprising one: the person's own phone rings. Without this
              an incoming call from an unknown Calgary number reads as spam and
              gets declined — by the person who just asked for it. */}
          Your phone is ringing now. Answer it and we'll connect you — neither of
          you will see the other's number.
        </p>
      )}

      {msg && (
        <p style={{
          display: "flex", gap: "var(--ff-s1)", alignItems: "flex-start",
          fontSize: ".82rem", color: "rgb(var(--ff-muted))", lineHeight: 1.5, margin: ".6rem 0 0",
        }}>
          <span style={{ flexShrink: 0, marginTop: "var(--ff-s1)" }}>
            <Ic name="alert-triangle" size={13} />
          </span>
          <span>{msg}</span>
        </p>
      )}
    </div>
  );
}
