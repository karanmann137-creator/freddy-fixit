import { useState, useEffect, useRef } from "react";
import { ensureUiStyles } from "./ui/uiStyles";
import { Ic } from "@/components/Ic";
import FadeImg from "@/components/FadeImg";
import { Sk } from "@/components/Skeleton";
import { REPORT_REASONS, reportMessage, blockUser, liveJobsWith } from "@/lib/abuse";

/**
 * Report a message, and block its sender in the same breath.
 *
 * ONE sheet, not two controls, and that is the design decision worth recording.
 * App Store guideline 1.2 asks for a report mechanism AND the ability to block
 * an abusive user, and the obvious reading is two buttons. In a 440px chat
 * drawer two buttons means two cramped affordances, two confirm dialogs, and a
 * person who reports someone and then cannot work out how to also stop them
 * messaging. Blocking is offered here as a checkbox on the report, because the
 * moment you want to block someone is the moment you are reporting them.
 *
 * ⚠️ IT TAKES THE SENDER OFF THE MESSAGE, AND THAT IS WHAT MAKES IT WORK IN
 * BOTH CHATS. `BidChat` on the contractor side never learns the client's id —
 * the available-jobs feed is masked by `list_open_jobs()` and a direct read of
 * `client_requests.user_id` is not his to make — so a counterparty-shaped prop
 * would have been undeliverable there, and a bid-stage thread is exactly where
 * a stranger can reach you. `messages.sender_id` is already loaded on every row
 * the viewer can see, it is exact rather than inferred, and it limits blocking
 * to people who have actually messaged you, which is precisely the abuse case.
 *
 * Reporting and blocking are independent on purpose: a report with no block is
 * the common case ("someone should look at this"), and `block_user()` never
 * refuses, so an unticked box is never a silent failure to protect anyone.
 *
 * ⚠️ `attachment` IS NOT OPTIONAL DECORATION — A PHOTO IS THE COMMON REPORT.
 * Chat media is not a separate kind of content here: it is a `messages` row
 * carrying `attachment_path`, and a photo sent on its own has `content = ''`.
 * So the confirm block, which existed only for `excerpt`, rendered NOTHING for
 * exactly the message people most want to report — the sheet asked "what was
 * wrong with it?" about a blank. Presence of the prop means there is an
 * attachment; a missing `url` inside it means the signed URL has not landed
 * yet, which is a spinner, never a reason to pretend there is no picture.
 * The caller passes the URL it has ALREADY signed for the bubble, so opening
 * this sheet mints nothing and cannot fail on its own. The server snapshots the
 * PATH, never this URL — signatures last an hour and the admin reads the row
 * days later.
 */
export default function ReportMessage({
  messageId, senderId, senderName, excerpt, attachment, onClose, onDone, onBlocked,
}: {
  messageId: string;
  /** The person who sent it. null when it cannot be resolved — hides the block option. */
  senderId?: string | null;
  senderName?: string | null;
  /** What they said, for the person to confirm they are reporting the right thing. */
  excerpt?: string | null;
  /**
   * Present iff the message carries media. `url` is the caller's already-signed
   * URL and may be absent while it is being minted; `type` is 'image' | 'video'.
   */
  attachment?: { url?: string | null; type?: string | null } | null;
  onClose: () => void;
  /** Called with the sentence to show in the chat once the sheet closes. */
  onDone: (notice: string) => void;
  /** Fired only when a block was actually written, so the chat can shut its composer. */
  onBlocked?: () => void;
}) {
  ensureUiStyles();
  const who = senderName?.trim() || "this person";
  const [reason, setReason] = useState("");
  const [detail, setDetail] = useState("");
  const [alsoBlock, setAlsoBlock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // null = we have not asked yet or could not tell. Never rendered as "0".
  const [live, setLive] = useState<number | null>(null);
  // A LATCH, NOT STATE. Its only job is "we have already asked once"; nothing
  // renders it, so holding it in state bought a second render per tick of the
  // box and made the effect depend on the flag it sets — the self-feeding shape
  // `react-hooks/set-state-in-effect` flags. A ref read and written INSIDE an
  // effect is legal for both that rule and `react-hooks/refs`; the ask still
  // happens exactly once per mount, and `live` is still state because `live` is
  // the thing on screen.
  const asked = useRef(false);

  // Ask about work under way only once the block box is ticked — before the
  // block is written, so the warning arrives while the person can still change
  // their mind. `block_user()` returns the same count, but only afterwards,
  // which is the shape of every "are you sure?" that comes too late.
  useEffect(() => {
    if (!alsoBlock || asked.current || !senderId) return;
    asked.current = true;
    void liveJobsWith(senderId).then(setLive);
  }, [alsoBlock, senderId]);

  const submit = async () => {
    if (!reason) { setErr("Please choose what was wrong with the message."); return; }
    if (reason === "other" && !detail.trim()) { setErr("Please tell us a little about what happened."); return; }
    setBusy(true);
    setErr(null);

    const rep = await reportMessage(messageId, reason, detail);
    if (!rep.ok) { setErr(rep.reason); setBusy(false); return; }

    // The report is in. A block failing after that is worth saying out loud
    // rather than folding into the success line — the report still stands, and
    // the person needs to know the part that protects them did not happen.
    if (alsoBlock && senderId) {
      const blk = await blockUser(senderId, reason);
      setBusy(false);
      if (!blk.ok) {
        setErr(`Your report is with us, but we couldn't block ${who}. ${blk.reason}`);
        return;
      }
      onBlocked?.();
      onDone(
        rep.already
          ? `${who} is blocked. Your earlier report is already with Freddy Fix It.`
          : `Reported, and ${who} is blocked. Your messages are closed — someone at Freddy Fix It will read this.`,
      );
      onClose();
      return;
    }

    setBusy(false);
    onDone(
      rep.already
        ? "You've already reported this message — it's with Freddy Fix It."
        : "Thanks — this is with Freddy Fix It and someone will read it.",
    );
    onClose();
  };

  const label: React.CSSProperties = {
    fontSize: ".72rem", textTransform: "uppercase", letterSpacing: ".1em",
    color: "rgba(var(--ff-muted), .5)", marginBottom: ".45rem", display: "block",
  };
  const field: React.CSSProperties = {
    width: "100%", padding: ".6rem .8rem", background: "rgba(var(--ff-fg), .06)",
    border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", borderRadius: "8px",
    color: "var(--ff-text)", fontFamily: "inherit", fontSize: ".88rem", boxSizing: "border-box",
  };

  // No inline z-index on the scrim: `.ffu-scrim` is already 10000, which clears
  // JobChat's and BidChat's 9998 drawers on its own. An inline override here
  // would have put this sheet BELOW SettingsModal, which uses the same class.
  return (
    <div onClick={busy ? undefined : onClose} className="ffu-scrim">
      <div
        onClick={e => e.stopPropagation()}
        className="ffu-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Report this message"
        style={{ ["--ffu-modal-w" as any]: "440px" }}
      >
        <span className="ffu-grab" aria-hidden="true" />
        <div style={{
          fontFamily: "'Bebas Neue',sans-serif", fontSize: "1.4rem", letterSpacing: ".05em",
          color: "var(--ff-c10)", marginBottom: ".4rem",
        }}>Report This Message</div>
        <div style={{ fontSize: ".84rem", color: "rgba(var(--ff-muted), .7)", lineHeight: 1.55, marginBottom: "1rem" }}>
          A person at Freddy Fix It reads every report. Nothing is sent to {who} about it.
        </div>

        {/* What you are reporting. The media comes first, in the order it sits in
            the bubble, so the person recognises the message rather than having to
            match a caption to a picture. */}
        {(!!excerpt?.trim() || !!attachment) && (
          <div style={{
            background: "rgba(var(--ff-fg), .05)", borderLeft: "3px solid rgba(var(--ff-danger-rgb), .5)",
            borderRadius: "6px", padding: ".55rem .7rem", marginBottom: "1.1rem",
          }}>
            {!!attachment && (
              <div style={{ marginBottom: excerpt?.trim() ? ".45rem" : 0 }}>
                {attachment.url
                  ? (attachment.type === "video"
                      ? <video src={attachment.url} controls playsInline
                          style={{ maxWidth: "100%", maxHeight: 180, borderRadius: 6, display: "block" }} />
                      : <FadeImg src={attachment.url} alt="The attachment you are reporting"
                          style={{ maxWidth: "100%", maxHeight: 180, borderRadius: 6, display: "block" }} />)
                  // Still being signed. A skeleton the rough shape of the picture,
                  // never an empty space: the person has to be able to tell that
                  // the attachment is part of what they are about to send.
                  : <div aria-busy="true">
                      <span className="ff-sr-only">Loading the attachment</span>
                      <Sk w={160} h={110} r={6} />
                    </div>}
              </div>
            )}
            {!!excerpt?.trim() && (
              <div style={{
                fontSize: ".82rem", lineHeight: 1.55, color: "rgba(var(--ff-muted), .85)",
                whiteSpace: "pre-wrap", maxHeight: 110, overflowY: "auto",
              }}>{excerpt.trim().slice(0, 400)}</div>
            )}
            {!excerpt?.trim() && !!attachment && (
              <div style={{ fontSize: ".74rem", color: "rgba(var(--ff-muted), .55)", marginTop: "var(--ff-s1)" }}>
                {attachment.type === "video" ? "A video with no message." : "A photo with no message."}
              </div>
            )}
          </div>
        )}

        <div style={{ marginBottom: "1rem" }}>
          <label style={label}>What was wrong with it? *</label>
          <div style={{ display: "flex", flexDirection: "column", gap: ".3rem" }}>
            {REPORT_REASONS.map(r => {
              const on = reason === r.value;
              return (
                <button
                  key={r.value}
                  onClick={() => { setReason(r.value); setErr(null); }}
                  aria-pressed={on}
                  style={{
                    textAlign: "left", width: "100%", padding: ".55rem .7rem", borderRadius: "8px",
                    cursor: "pointer", fontFamily: "inherit",
                    background: on ? "rgba(var(--ff-accent-rgb), .12)" : "rgba(var(--ff-fg), .04)",
                    border: on
                      ? "1px solid rgba(var(--ff-accent-rgb), .45)"
                      : "var(--ff-hair-w) solid rgba(var(--ff-fg), .1)",
                  }}
                >
                  <div style={{ fontSize: ".88rem", color: "var(--ff-text)", fontWeight: on ? 600 : 400 }}>{r.label}</div>
                  <div style={{ fontSize: ".74rem", color: "rgba(var(--ff-muted), .55)", marginTop: ".1rem" }}>{r.hint}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ marginBottom: "1rem" }}>
          <label style={label}>Anything else we should know?{reason === "other" ? " *" : " (optional)"}</label>
          <textarea
            value={detail}
            rows={3}
            placeholder="What happened, in your own words…"
            onChange={e => { setDetail(e.target.value); setErr(null); }}
            style={{ ...field, resize: "vertical" }}
          />
        </div>

        {!!senderId && (
          <label style={{
            display: "flex", gap: ".6rem", alignItems: "flex-start", cursor: "pointer",
            padding: ".7rem .8rem", borderRadius: "8px", marginBottom: ".9rem",
            background: alsoBlock ? "rgba(var(--ff-danger-rgb), .08)" : "rgba(var(--ff-fg), .04)",
            border: alsoBlock
              ? "1px solid rgba(var(--ff-danger-rgb), .35)"
              : "var(--ff-hair-w) solid rgba(var(--ff-fg), .1)",
          }}>
            <input
              type="checkbox"
              checked={alsoBlock}
              onChange={e => { setAlsoBlock(e.target.checked); setErr(null); }}
              style={{ marginTop: ".15rem", flexShrink: 0 }}
            />
            <span>
              <span style={{ fontSize: ".88rem", color: "var(--ff-text)" }}>Also block {who}</span>
              <span style={{ display: "block", fontSize: ".75rem", color: "rgba(var(--ff-muted), .6)", marginTop: ".15rem", lineHeight: 1.5 }}>
                Your messages with each other close straight away. You can undo this in Settings.
              </span>
            </span>
          </label>
        )}

        {alsoBlock && (live === null || live > 0) && (
          <div style={{
            display: "flex", gap: ".5rem", alignItems: "flex-start",
            fontSize: ".8rem", lineHeight: 1.55, color: "var(--ff-text)",
            background: "rgba(var(--ff-accent-rgb), .12)",
            border: "1px solid rgba(var(--ff-accent-rgb), .4)",
            borderRadius: "8px", padding: ".65rem .75rem", marginBottom: ".9rem",
          }}>
            <span style={{ flexShrink: 0, marginTop: ".1rem" }}><Ic name="alert-triangle" size={14} /></span>
            <span>
              {live === null
                // Couldn't tell is NOT the same as none, and must not render as
                // silence: the whole risk of blocking is doing it mid-job.
                ? "If you have a job under way with them, blocking closes your messages but the job, the agreement and any money held all carry on. We'll let Freddy Fix It know so someone can help."
                : `You have ${live} job${live === 1 ? "" : "s"} under way with them. Blocking closes your messages, but the job, the agreement and any money held all carry on. We'll let Freddy Fix It know so someone can help.`}
            </span>
          </div>
        )}

        {err && (
          <div style={{ fontSize: ".82rem", color: "var(--ff-danger)", lineHeight: 1.55, marginBottom: ".75rem" }}>{err}</div>
        )}

        <div style={{ display: "flex", gap: ".6rem" }}>
          <button
            onClick={submit}
            disabled={busy}
            style={{
              flex: 1, padding: ".8rem 1rem", minHeight: 48,
              background: "var(--ff-danger)", color: "#fff", border: "none", borderRadius: "8px",
              fontFamily: "inherit", fontSize: ".9rem", fontWeight: 500,
              cursor: busy ? "default" : "pointer", opacity: busy ? .7 : 1,
            }}
          >
            {busy
              ? <><span className="ff-btn-spin" aria-hidden="true" />Sending…</>
              : (alsoBlock ? "Report and block" : "Send report")}
          </button>
          <button
            onClick={onClose}
            disabled={busy}
            style={{
              padding: ".8rem 1.1rem", minHeight: 48,
              background: "rgba(var(--ff-fg), .06)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .1)",
              borderRadius: "8px", color: "rgba(var(--ff-muted), .7)",
              fontFamily: "inherit", fontSize: ".9rem", cursor: busy ? "default" : "pointer",
            }}
          >Cancel</button>
        </div>
      </div>
    </div>
  );
}
