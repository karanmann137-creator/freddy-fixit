import { useState, useEffect } from "react";
import { Ic } from "@/components/Ic";
import { myBlockedPeople, unblockUser, type BlockedPerson } from "@/lib/abuse";

/**
 * The way back out of a block — the other half of App Store guideline 1.2.
 *
 * ⚠️ THIS CARD IS WHAT MAKES THE BLOCK BUTTON HONEST. `ReportMessage` closes a
 * conversation in both directions on a single checkbox, and `JobChat` /
 * `BidChat` both tell a person who blocked someone that they "can undo this in
 * Settings". Without this panel that sentence is a lie and the block is a
 * one-way door — a control that cannot succeed, which this repo treats as worse
 * than no control at all.
 *
 * IT RENDERS NOTHING WHEN THE LIST IS EMPTY AND THE READ SUCCEEDED, and that is
 * a deliberate trade rather than laziness. Almost nobody has blocked anybody, so
 * a permanent "You haven't blocked anyone" card would be a row in every
 * person's Settings for a feature they will never use. The reason it is safe:
 * the only person told to come here is someone whose own block closed a thread,
 * and their list is non-empty by construction. A person blocked BY someone else
 * has nothing to undo and is never pointed here.
 *
 * A FAILED READ IS NOT AN EMPTY LIST, so it renders the card with a retry
 * rather than silently disappearing — vanishing on error would hide the one
 * control a blocked-out person came looking for, and tell them nothing.
 */
export default function BlockedPeople() {
  const [people, setPeople] = useState<BlockedPerson[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = () => {
    setFailed(null);
    void myBlockedPeople().then(r => {
      if (r.ok) { setPeople(r.people); return; }
      setPeople(null);
      setFailed(r.reason);
    });
  };
  useEffect(() => {
    void myBlockedPeople().then(r => {
      if (r.ok) { setPeople(r.people); return; }
      setFailed(r.reason);
    });
  }, []);

  const undo = async (p: BlockedPerson) => {
    setBusy(p.user_id);
    setErr(null);
    const r = await unblockUser(p.user_id);
    setBusy(null);
    if (!r.ok) { setErr(r.reason); return; }
    // Drop the row rather than re-reading the list: the RPC succeeding IS the
    // proof it is gone, and a re-read that failed would blank a list we know
    // the shape of.
    setPeople(prev => (prev ?? []).filter(x => x.user_id !== p.user_id));
  };

  // Nothing to show and nothing went wrong — see the header.
  if (!failed && (!people || people.length === 0)) return null;

  const card: React.CSSProperties = {
    background: "rgba(var(--ff-fg), .04)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .1)",
    borderRadius: "12px", padding: "1rem 1.05rem", marginBottom: "1.1rem",
  };
  const sectionTitle: React.CSSProperties = {
    fontFamily: "'DM Sans',sans-serif", fontSize: ".72rem", letterSpacing: ".08em", textTransform: "uppercase",
    color: "rgb(var(--ff-muted))", margin: "0 0 .6rem", fontWeight: 600,
  };

  return (
    <div style={card}>
      <p style={sectionTitle}>Blocked people</p>

      {failed ? (
        <>
          <p style={{ fontSize: ".88rem", color: "rgb(var(--ff-muted))", margin: "0 0 .8rem", lineHeight: 1.5 }}>
            {failed}
          </p>
          <button
            onClick={load}
            style={{
              width: "100%", padding: ".7rem 1rem", minHeight: 48,
              background: "rgba(var(--ff-fg), .06)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .14)",
              borderRadius: "10px", color: "var(--ff-text)", fontFamily: "inherit",
              fontWeight: 600, fontSize: ".88rem", cursor: "pointer",
            }}
          >Try again</button>
        </>
      ) : (
        <>
          <p style={{ fontSize: ".88rem", color: "rgb(var(--ff-muted))", margin: "0 0 .8rem", lineHeight: 1.5 }}>
            You and these people can't message each other. Any job, agreement or money
            held carries on as normal — unblocking only re-opens your messages.
          </p>

          <div style={{ display: "flex", flexDirection: "column", gap: ".5rem" }}>
            {(people ?? []).map(p => (
              <div
                key={p.user_id}
                style={{
                  display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto",
                  gap: ".6rem", alignItems: "center",
                  padding: ".6rem .7rem", borderRadius: "10px",
                  background: "rgba(var(--ff-fg), .04)",
                  border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .1)",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{
                    fontSize: ".9rem", color: "var(--ff-text)",
                    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                  }}>{p.name?.trim() || "Someone you blocked"}</div>
                  <div style={{ fontSize: ".74rem", color: "rgb(var(--ff-muted))", marginTop: ".1rem" }}>
                    {p.role === "contractor" ? "Contractor" : p.role === "client" ? "Homeowner" : "Blocked"}
                  </div>
                </div>
                <button
                  onClick={() => undo(p)}
                  disabled={busy === p.user_id}
                  style={{
                    padding: ".6rem .9rem", minHeight: 48, flexShrink: 0,
                    background: "rgba(var(--ff-fg), .06)",
                    border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .14)",
                    borderRadius: "10px", color: "var(--ff-text)",
                    fontFamily: "inherit", fontSize: ".85rem", fontWeight: 600,
                    cursor: busy === p.user_id ? "default" : "pointer",
                    opacity: busy === p.user_id ? .7 : 1,
                  }}
                >{busy === p.user_id ? "Unblocking…" : "Unblock"}</button>
              </div>
            ))}
          </div>

          {err && (
            <p style={{
              display: "flex", gap: ".4rem", alignItems: "flex-start",
              fontSize: ".82rem", color: "var(--ff-danger)", lineHeight: 1.5, margin: ".75rem 0 0",
            }}>
              <span style={{ flexShrink: 0, marginTop: ".1rem" }}><Ic name="alert-triangle" size={13} /></span>
              <span>{err}</span>
            </p>
          )}
        </>
      )}
    </div>
  );
}
