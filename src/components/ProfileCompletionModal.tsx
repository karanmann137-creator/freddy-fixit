import { useEffect, useMemo, useState } from "react";
import { ensureUiStyles } from "./ui/uiStyles";
import { DASH_NAV_EVENT } from "@/lib/notificationRoutes";
import { credentialsOwed, credentialsLabel } from "@/pages/contractor/shared";
import { getDismissals, dismiss } from "@/lib/dismissals";

// Shows ONCE per browser if a contractor still has unfinished profile info:
// payouts (Stripe), licence & insurance, company name. Carries the escrow
// reassurance, because the thing a contractor is really asking at this point is
// when the money arrives.
//
// 2026-12-20: the CLIENT half was removed. It listed exactly two items — phone
// and name — which is the same pair the inline "Complete your profile" banner
// on the Requests tab already lists, with a button that works. Two surfaces
// stating one fact is the clutter the owner reported; the banner is the one
// that survives because it sits next to the work rather than in front of it.
//
// 2026-12-22: "seen" moved off localStorage onto public.ui_dismissals, because
// browser storage is per-BROWSER — closing this on a laptop did nothing for the
// same contractor's phone, and clearing site data brought it back. The owner
// asked for X to mean gone, so it is recorded against the account. One
// consequence, accepted: a contractor who already dismissed it in this browser
// sees it once more, since the old flag was never on the server to migrate.
//
// ⚠️ 2026-12-22, owner: PAYOUTS IS THE ONE ITEM THAT CANNOT BE DISMISSED. It is
// not a profile nicety, it is a blocker on the client's side of the platform —
// `contract_ready()`'s fifth reason requires `contractors.stripe_payouts_enabled`,
// so until this pro connects a bank account NO CLIENT CAN BE CHARGED FOR THEIR
// JOB AT ALL. The deposit cannot be taken, so the job cannot start, so the pro
// cannot be hired, and from their side it looks like the platform simply has no
// work. Permanently silencing that prompt would hide the single thing standing
// between them and every job on the board. So while payouts is owed the popup
// returns on every dashboard load, and no dismissal key is written for a gap set
// containing it — a key with "payouts" in it would also, via the superset test
// below, silence some smaller set later on.
const PREFIX = "profile_modal:";

type Item = { key: string; label: string; detail: string };

export default function ProfileCompletionModal({
  role, contractor, onSetupPayouts,
}: {
  role: "contractor";
  contractor?: any;
  onSetupPayouts?: () => void;
}) {
  ensureUiStyles();
  const [open, setOpen] = useState(false);

  // Only decide once the data we need has actually loaded. A missing
  // `contractors` row is "we don't know yet", never "nothing is missing".
  const ready = !!contractor;

  const items = useMemo<Item[]>(() => {
    if (!ready) return [];
    const list: Item[] = [];
    if (!contractor?.stripe_payouts_enabled) {
      list.push({
        key: "payouts",
        label: "Set up your payouts — you can't be hired without it",
        detail: "Clients pay through the platform, so until your bank is connected we can't take their deposit — which means they can't book you, even if they pick you. It takes about 3 minutes with Stripe, and you'll be paid in full the moment a job is confirmed done.",
      });
    }
    // ⚠️ 2026-12-20: this read `!has_liability_insurance || !licensed` — an OR,
    // demanding BOTH, while the dashboard's own `contractorGaps()` asked for
    // either. Two predicates for one question, and this was the stricter of the
    // two by accident. Worse, the detail text below already hedged "if your
    // trade needs one" while the predicate demanded the licence unconditionally,
    // so the modal told a handyman his licence was optional in the same sentence
    // it refused to stop asking for it. `credentialsOwed()` in
    // pages/contractor/shared.tsx is now the one answer and carries the full
    // reasoning, including why `operates_alone` is NOT read here.
    const owed = credentialsOwed(contractor);
    if (owed.licence || owed.insurance) {
      list.push({
        key: "credentials",
        label: "Add your " + credentialsLabel(owed),
        detail: owed.licence && owed.insurance
          ? "Your trade needs a provincial certificate. Upload it along with proof of liability insurance so clients can hire you with confidence."
          : owed.licence
          ? "Your trade needs a provincial certificate — upload it so clients can hire you with confidence."
          : "Upload proof of liability insurance so clients can hire you with confidence.",
      });
    }
    if (!contractor?.company_name) {
      list.push({ key: "company", label: "Add your business name", detail: "Your company name appears on your public profile and estimates." });
    }
    return list;
  }, [ready, contractor]);

  // The key names the GAPS this popup is about, so closing it settles those
  // items and nothing else — a brand-new gap can still raise it once.
  const gapKey = useMemo(() => PREFIX + items.map(i => i.key).sort().join(","), [items]);

  // Read off the SAME flag the item is built from, so the prompt that keeps
  // returning and the reason it keeps returning can never disagree.
  const payoutsOwed = ready && !contractor?.stripe_payouts_enabled;

  useEffect(() => {
    if (!ready || items.length === 0) return;
    // Payouts owed: show it, every time, without asking the dismissal store.
    if (payoutsOwed) { setOpen(true); return; }
    let dead = false;
    // `contractors.id` IS the user id.
    getDismissals(contractor?.id).then(d => {
      if (dead) return;
      // Match by SUPERSET, not by equality. The key carries the gap set, so
      // fixing one of three items changes it — and an exact-match test would
      // then re-pop the modal to repeat two things the contractor has already
      // waved off. A dismissal that covered a larger set covers this one.
      // (A failed read reports no keys, so the popup SHOWS — the governing
      // rule in lib/dismissals.ts, and the safe direction here too.)
      const covered = d.keys.some(k => {
        if (!k.startsWith(PREFIX)) return false;
        const had = new Set(k.slice(PREFIX.length).split(","));
        return items.every(i => had.has(i.key));
      });
      if (!covered) setOpen(true);
    });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, contractor?.id, gapKey]);

  if (!open) return null;

  // Every way out of this modal runs through here — the ×, the scrim, "I'll do
  // it later" and the primary button — so recording the dismissal here is what
  // makes "if they x them then dont show up again" true of all four.
  const close = () => {
    setOpen(false);
    // No key while payouts is owed. Writing one would not only settle THIS set —
    // the superset test above would read it later as covering any smaller set
    // inside it, so a "payouts,company" key would silence the company prompt
    // forever too. Closing is therefore a dismissal for everything EXCEPT the
    // one item that blocks being hired, which simply comes back next load.
    if (!payoutsOwed) dismiss(contractor?.id, gapKey);
  };
  // ⚠️ This used to `setLocation("/contractor-dashboard")`, and the client half
  // `setLocation("/client-dashboard")` — the path the person is ALREADY on,
  // because this modal only ever renders from inside a dashboard. wouter no-ops
  // on same-path navigation, so the only button on the screen closed the modal
  // and did nothing at all, with nothing thrown and no way to tell from the
  // outside that it had failed. The dashboards listen for DASH_NAV_EVENT
  // exactly for this (see `applyDashNav` in both files) and both carry a
  // "profile" tab, so the event lands on the tab that holds the missing fields.
  const primary = () => {
    close();
    if (role === "contractor" && !contractor?.stripe_payouts_enabled && onSetupPayouts) { onSetupPayouts(); return; }
    window.dispatchEvent(new CustomEvent(DASH_NAV_EVENT, { detail: { tab: "profile" } }));
  };
  const primaryLabel = !contractor?.stripe_payouts_enabled ? "Set up payouts" : "Finish my profile";

  const escrow = "Heads up: clients pay a deposit to book you and the balance when the work is done. Both are held securely by us and released to you in full once the job is confirmed complete — so everyone's protected.";

  return (
    <div onClick={close} className="ffu-scrim">
      <div
        onClick={e => e.stopPropagation()}
        className="ffu-modal"
        role="dialog"
        aria-modal="true"
        style={{ ["--ffu-modal-w" as any]: "440px" }}
      >
        <span className="ffu-grab" aria-hidden="true" />
        <button onClick={close} aria-label="Close" style={{ position:"absolute", top:".7rem", right:".9rem", background:"none", border:"none", color:"rgba(var(--ff-muted), .6)", fontSize:"1.4rem", lineHeight:1, cursor:"pointer", fontFamily:"inherit" }}>×</button>

        <h3 style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.7rem", letterSpacing:".02em", margin:"0 0 .35rem", color:"var(--ff-text)" }}>{payoutsOwed ? "You can't be hired yet" : "Finish setting up your profile"}</h3>
        <p style={{ fontSize:".92rem", lineHeight:1.5, color:"rgba(var(--ff-muted), .85)", margin:"0 0 1.1rem" }}>
          {payoutsOwed
            ? "Clients can see you, but they can't book you until your payouts are connected. This is the one step standing between you and every job on the board:"
            : "A couple of things still need your attention before you're fully ready to take jobs and get paid:"}
        </p>

        <div style={{ display:"flex", flexDirection:"column", gap:".6rem", marginBottom:"1.1rem" }}>
          {items.map(it => (
            <div key={it.key} style={{ display:"flex", gap: "var(--ff-s3)", alignItems:"flex-start", padding:".75rem .85rem", background:"rgba(var(--ff-accent-rgb), .08)", border:"1px solid rgba(var(--ff-accent-rgb), .3)", borderRadius:"12px" }}>
              <span style={{ flexShrink:0, width:"22px", height:"22px", borderRadius:"50%", background:"var(--ff-c10)", color:"#fff", display:"flex", alignItems:"center", justifyContent:"center", fontSize:".8rem", fontWeight:700, marginTop:"1px" }}>!</span>
              <div>
                <div style={{ fontWeight:600, fontSize:".95rem", color:"var(--ff-text)", marginBottom:".15rem" }}>{it.label}</div>
                <div style={{ fontSize:".82rem", lineHeight:1.45, color:"rgba(var(--ff-muted), .78)" }}>{it.detail}</div>
              </div>
            </div>
          ))}
        </div>

        {/* The green here was two raw rgba literals, which render their dark
            value on the light theme's off-white ground with nothing thrown.
            --ff-success-rgb is the same green and follows the theme. */}
        <div style={{ display:"flex", gap:".6rem", alignItems:"flex-start", padding:".8rem .9rem", background:"rgba(var(--ff-success-rgb), .08)", border:"1px solid rgba(var(--ff-success-rgb), .3)", borderRadius:"12px", marginBottom:"1.2rem" }}>
          <span aria-hidden style={{ flexShrink:0, fontSize:"1.1rem" }}>🛡️</span>
          <div style={{ fontSize:".84rem", lineHeight:1.5, color:"var(--ff-text)" }}>{escrow}</div>
        </div>

        <button onClick={primary} style={{ width:"100%", padding:".85rem 1rem", background:"var(--ff-c10)", color:"#fff", border:"none", borderRadius:"10px", fontFamily:"'DM Sans',sans-serif", fontWeight:700, fontSize:".95rem", cursor:"pointer", marginBottom:".55rem" }}>{primaryLabel}</button>
        <button onClick={close} style={{ width:"100%", padding:".6rem", background:"rgba(var(--ff-fg), .06)", color:"rgba(var(--ff-muted), .8)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", borderRadius:"9px", fontFamily:"inherit", fontSize:".85rem", cursor:"pointer" }}>{payoutsOwed ? "Remind me next time" : "I'll do it later"}</button>
      </div>
    </div>
  );
}
