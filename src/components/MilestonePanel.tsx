// MilestonePanel — the full milestone-escrow control surface for a big job
// (agreed price > $2,000). Self-contained: reads job_milestones via the
// get_job_milestones RPC and renders role-specific controls.
//
//  contractor: builds/edits the 2–5 stage plan (propose_milestones) while it's
//              unapproved; once approved, marks each FUNDED stage complete (+photo).
//  client:     approves the plan, funds the current stage (create-milestone-payment
//              → Stripe Checkout), approves & releases each completed stage
//              (approve_milestone → release-payment), or disputes a stage.
//  admin:      read-only oversight + manual release of an approved stage.
//
// Economics per stage mirror the whole-job flow: the client pays the stage
// amount plus the platform service fee, and on release the contractor is paid
// the stage amount less commission.
//
// ⚠️ THE STAGE PRICE IS READ FROM THE SERVER (stage_fee_preview), NOT COMPUTED
// HERE. This comment used to say the panel "can never contradict what Stripe
// does" because it read platform_fee_rate() instead of a literal — and that was
// the wrong test. A correct rate applied by the wrong party is still a
// prediction: the panel had no way to know that create-milestone-payment waives
// the fee on seq 1 for a referred client, so it quoted the full 3% above a
// button that charged nothing extra. A rate is not the whole rule.
import { useEffect, useState, useCallback } from "react";
import { Ic } from "@/components/Ic";
import { supabase } from "@/lib/supabase";
import { compressImage } from "@/lib/imageCompress";
import { scanImage, shouldBlock, rejectMessage } from "@/lib/imageSafety";
import ConfirmDialog, { type ConfirmState } from "@/components/ConfirmDialog";
import { beforeRequired } from "@/components/JobPhotos";
import { sendContractCopy, CONTRACT_COPY_FAILED } from "@/lib/contractCopy";
// The stage fee preview sits directly above the "Fund this stage" button, so it
// must land on the same cent `create-milestone-payment` charges — hence the shared
// integer-cent arithmetic rather than a bare `amount * feeRate`. See src/lib/money.ts.
import { feeOn, totalWith } from "@/lib/money";

type Role = "contractor" | "client" | "admin";
type Milestone = {
  id: string; job_id: string; seq: number; title: string;
  amount: number; client_fee: number; contractor_payout: number; platform_fee: number;
  status: "pending" | "funded" | "completed" | "released" | "disputed" | "refunded";
  completion_photo_path: string | null;
  funded_at: string | null; completed_at: string | null;
  client_approved_at: string | null; released_at: string | null; disputed_at: string | null;
};

const money = (n: number) => "$" + (Math.round(n * 100) / 100).toFixed(2);

const STATUS_META: Record<Milestone["status"], { label: string; color: string }> = {
  pending:   { label: "Not funded", color: "#94a3b8" },
  funded:    { label: "Funded — in progress", color: "#3b82f6" },
  completed: { label: "Done — awaiting your OK", color: "#f59e0b" },
  released:  { label: "Paid out", color: "#22c55e" },
  disputed:  { label: "Disputed", color: "#ef4444" },
  refunded:  { label: "Refunded to client", color: "#a3a3a3" },
};

const DEFAULT_SPLIT = [
  { title: "Deposit", pct: 0.20 },
  { title: "Rough-in", pct: 0.30 },
  { title: "Substantial", pct: 0.30 },
  { title: "Final", pct: 0.20 },
];

// ONE predicate for "which stage can be funded right now", shared by the effect
// that fetches the server price and by the row that renders the Fund button.
// It used to be three expressions (canFundIndex / firstPendingId /
// earlierAllReleased) recombined at the call site, which was fine while there was
// exactly one reader — adding a second reader is exactly how a gate and the hint
// beside it start disagreeing. Refunded is terminal too (matches
// release-payment/refund-milestone), so a refunded earlier stage must not block
// the next one, and a dispute pauses the whole plan.
function nextToFund(ms: Milestone[] | null): Milestone | null {
  if (!ms) return null;
  if (ms.some(m => m.status === "disputed")) return null;
  const m = ms.find(x => x.status === "pending");
  if (!m) return null;
  const earlierDone = ms.filter(x => x.seq < m.seq).every(x => x.status === "released" || x.status === "refunded");
  return earlierDone ? m : null;
}

function suggestStages(total: number) {
  let running = 0;
  return DEFAULT_SPLIT.map((s, i) => {
    let amt: number;
    if (i === DEFAULT_SPLIT.length - 1) amt = Math.round((total - running) * 100) / 100;
    else { amt = Math.round(total * s.pct * 100) / 100; running += amt; }
    return { title: s.title, amount: String(amt) };
  });
}

export default function MilestonePanel({ job, role, onUpdated, contractBlocked = false }: { job: any; role: Role; onUpdated?: () => void; contractBlocked?: boolean }) {
  const total = Number(job?.amount ?? 0);
  const [milestones, setMilestones] = useState<Milestone[] | null>(null);
  // Which action is in flight. Everything is disabled while one runs (two
  // concurrent money operations on the same plan is never what anyone wants),
  // but only the stage being acted on shows the busy label.
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const busy = busyKey !== null;
  const [loadFailed, setLoadFailed] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [stages, setStages] = useState<{ title: string; amount: string }[]>([]);
  const [showBuilder, setShowBuilder] = useState(false);
  const [photoFor, setPhotoFor] = useState<Record<string, File | null>>({});
  const [disputeFor, setDisputeFor] = useState<string | null>(null);
  const [disputeText, setDisputeText] = useState("");
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const askConfirm = (o: Omit<ConfirmState, "resolve">) =>
    new Promise<boolean>(r => setConfirmState({ ...o, resolve: r }));

  const [schedStatus, setSchedStatus] = useState<string | null>(job?.milestone_schedule_status ?? null);

  // Live platform fee rate (single source of truth in the DB); 3% fallback so
  // the display never blocks if the RPC is unreachable.
  const [feeRate, setFeeRate] = useState(0.03);
  useEffect(() => {
    supabase.rpc("platform_fee_rate").then(({ data }) => {
      const r = Number(data);
      if (Number.isFinite(r) && r >= 0 && r < 0.5) setFeeRate(r);
    });
  }, []);

  // THE SERVER'S OWN ANSWER to "what does this stage cost?" — stage_fee_preview
  // restates what create-milestone-payment will charge, waiver included. The
  // browser arithmetic below it stays only as a fallback, because this panel
  // cannot know about the referral waiver on seq 1: the edge function waives the
  // fee when referral_waiver_eligible() is true, so a referred client was shown
  // "Pay $5,000.00 + 3% service fee ($150.00) = $5,150.00" above a button that
  // charges $5,000.00. It erred in the client's favour, which is exactly why
  // nobody would ever report it.
  //
  // ⚠️ A FAILED READ IS NOT A FREE STAGE, and it must not hide the Fund button
  // either — null means "fall back to today's rate", never "fee is zero".
  // The answer CARRIES THE STAGE ID IT IS ABOUT, and the reader below compares it
  // rather than the effect clearing state on the way in. Two reasons, and the
  // second is the money one: clearing synchronously in an effect body cascades a
  // render, and more importantly a stale figure that is merely *not yet
  // overwritten* would otherwise sit under a different stage's Fund button. An
  // id that doesn't match reads as "no preview", which falls back to today's rate.
  const [preview, setPreview] = useState<{ id: string; fee: number; total: number; rate: number; waived: boolean } | null>(null);
  const fundableId = nextToFund(milestones)?.id ?? null;
  useEffect(() => {
    if (!fundableId) return;
    let live = true;
    supabase.rpc("stage_fee_preview", { p_milestone_id: fundableId }).then(({ data, error }) => {
      if (!live || error) return;
      const row: any = Array.isArray(data) ? data[0] : data;
      if (!row) return;
      const fee = Number(row.fee), tot = Number(row.total), rate = Number(row.fee_rate);
      if (!Number.isFinite(fee) || !Number.isFinite(tot) || !Number.isFinite(rate)) return;
      setPreview({ id: fundableId, fee, total: tot, rate, waived: row.waived === true });
    });
    return () => { live = false; };
  }, [fundableId]);

  // A failed read used to fall through to an empty list, which reads as "there
  // is no plan yet" — so a client whose contractor HAD sent a plan was told to
  // sit and wait for one. Track the failure separately and say so.
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("get_job_milestones", { p_job_id: job.id });
    if (error) { setErr(error.message); setLoadFailed(true); setMilestones([]); return; }
    setLoadFailed(false);
    setMilestones((data ?? []) as Milestone[]);
  }, [job.id]);

  useEffect(() => { void load(); }, [load]);

  // Seed the builder from an existing plan, or from the auto-suggested split.
  useEffect(() => {
    if (!milestones) return;
    if (milestones.length > 0) {
      setStages(milestones.map(m => ({ title: m.title, amount: String(m.amount) })));
    } else {
      setStages(suggestStages(total));
    }
    if (role === "contractor" && schedStatus !== "approved" && milestones.length === 0) setShowBuilder(true);
  }, [milestones, role, schedStatus, total]);

  if (total <= 2000 && !job?.is_milestone) return null;

  // Styles used by the early returns below as well as the main render.
  const wrap: React.CSSProperties = { margin: "1rem 0 1.25rem", padding: "1rem 1.1rem", borderRadius: "12px", background: "rgba(var(--ff-accent-rgb), .05)", border: "1px solid rgba(var(--ff-accent-rgb), .25)" };
  const head: React.CSSProperties = { fontSize: ".72rem", textTransform: "uppercase", letterSpacing: ".1em", color: "var(--ff-c10)", marginBottom: ".75rem", fontWeight: 700, display: "flex", alignItems: "center", gap: 6 };

  // This panel gates real money, so a silent nothing is the worst outcome —
  // say we're loading, and say plainly when the read failed.
  if (milestones === null) {
    return (
      <div style={wrap}>
        <div style={head}><Ic name="clipboard-list" size={13} />Milestone payments</div>
        <div style={{ fontSize: ".82rem", color: "rgba(var(--ff-muted), .7)" }}>Loading the payment plan…</div>
      </div>
    );
  }
  if (loadFailed) {
    return (
      <div style={wrap}>
        <div style={head}><Ic name="alert-triangle" size={13} />Milestone payments</div>
        <div style={{ fontSize: ".82rem", color: "rgba(var(--ff-muted), .8)", lineHeight: 1.5 }}>
          We couldn't load the payment plan for this job just now. Nothing has changed and no payment has been affected — please refresh the page. If it keeps happening, email hello@freddyfixit.ca.
        </div>
      </div>
    );
  }

  const stageSum = stages.reduce((a, s) => a + (Number(s.amount) || 0), 0);
  const sumOk = Math.round(stageSum * 100) === Math.round(total * 100);
  const anyDisputed = milestones.some(m => m.status === "disputed");

  async function run(key: string, fn: () => Promise<void>) {
    if (busyKey) return;
    setBusyKey(key); setErr(null); setMsg(null);
    try { await fn(); } catch (e: any) { setErr(e?.message || String(e)); }
    finally { setBusyKey(null); }
  }

  // supabase.functions.invoke throws away the response body, so a 428 ("sign the
  // service agreement first") or a 409 arrives as a bare "non-2xx status code".
  // The real reason is on error.context — dig it out or the client is stuck with
  // an error they can't act on.
  async function invokeFn(name: string, body: any, fallback: string) {
    const { data, error } = await supabase.functions.invoke(name, { body });
    if (error) {
      let m = fallback;
      try { const j = await (error as any).context?.json?.(); if (j?.error) m = j.error; } catch { /* keep the fallback */ }
      throw new Error(m);
    }
    if (data?.error) throw new Error(data.error);
    return data;
  }

  const setStage = (i: number, patch: Partial<{ title: string; amount: string }>) =>
    setStages(prev => prev.map((s, j) => j === i ? { ...s, ...patch } : s));
  const addStage = () => setStages(prev => prev.length >= 5 ? prev : [...prev, { title: "Stage " + (prev.length + 1), amount: "0" }]);
  const removeStage = (i: number) => setStages(prev => prev.length <= 2 ? prev : prev.filter((_, j) => j !== i));

  const propose = () => run("plan", async () => {
    if (!sumOk) throw new Error("Stage amounts must add up to the estimate " + money(total));
    const payload = stages.map(s => ({ title: s.title.trim() || "Stage", amount: Number(s.amount) }));
    const { error } = await supabase.rpc("propose_milestones", { p_job_id: job.id, p_stages: payload });
    if (error) throw error;
    setShowBuilder(false); setSchedStatus("proposed"); setMsg("Plan sent — the client will approve it.");
    await load(); onUpdated?.();
  });

  const approveSchedule = () => run("plan", async () => {
    const { error } = await supabase.rpc("approve_milestone_schedule", { p_job_id: job.id });
    if (error) throw error;
    // Email the client a written contract copy (Alberta: starts the 10-day cancellation clock).
    // Retries internally; only surfaces a message if every attempt failed, and never
    // blocks the approval, which has already succeeded.
    void sendContractCopy(job.id).then(ok => { if (!ok) setMsg(CONTRACT_COPY_FAILED); });
    setSchedStatus("approved"); setMsg("Plan approved — you can fund the first stage.");
    await load(); onUpdated?.();
  });

  const fund = (m: Milestone) => run(m.id, async () => {
    const data = await invokeFn("create-milestone-payment", { milestone_id: m.id }, "Could not start checkout. Please refresh and try again.");
    if (data?.url) { window.location.href = data.url; return; }
    throw new Error("Could not start checkout");
  });

  const complete = (m: Milestone) => run(m.id, async () => {
    let path: string | null = null;
    const file = photoFor[m.id];
    // Mirrors the complete_milestone guards, so the pro gets the nudge before the
    // round-trip rather than a rejected RPC. The job-level "before" photo is
    // checked too — the RPC requires it, but only for jobs created after the
    // photo rules started (beforeRequired handles that grandfathering).
    if (!file && !m.completion_photo_path) {
      throw new Error("Add a photo of this stage's finished work first — the client can't release payment without it.");
    }
    if (!job?.before_photo_path && beforeRequired(job)) {
      throw new Error("Add the job's \"before\" photo first — it's in the Before & after photos box on this job.");
    }
    if (file) {
      const small = await compressImage(file, "photo");
      const p = job.id + "/milestone-" + m.id + "-" + Date.now() + "." + (small.name.split(".").pop() || "jpg");
      const { error: upErr } = await supabase.storage.from("completion-photos").upload(p, small, { contentType: small.type || undefined });
      if (upErr) throw upErr;
      // Scanned as EVIDENCE, same as the job-level completion photo: this is
      // what releases this stage's money, so only sexual content and hate
      // symbols stop it. The verdict is recorded either way.
      const scan = await scanImage("completion-photos", p);
      if (shouldBlock(scan, { evidence: true })) throw new Error(rejectMessage(scan));
      path = p;
    }
    const { error } = await supabase.rpc("complete_milestone", { p_milestone: m.id, p_photo: path });
    if (error) throw error;
    setPhotoFor(p => { const n = { ...p }; delete n[m.id]; return n; });
    setMsg("Stage marked complete — the client will review and release payment.");
    await load(); onUpdated?.();
  });

  const approveRelease = (m: Milestone) => run(m.id, async () => {
    const { error: aErr } = await supabase.rpc("approve_milestone", { p_milestone: m.id });
    if (aErr) throw aErr;
    await invokeFn("release-payment", { milestone_id: m.id }, "We approved the stage but couldn't release the payment just now. Refresh the page — if it still hasn't gone through, email hello@freddyfixit.ca.");
    setMsg("Approved — payment released for this stage.");
    await load(); onUpdated?.();
  });

  const adminRelease = (m: Milestone) => run(m.id, async () => {
    await invokeFn("release-payment", { milestone_id: m.id }, "Could not release this stage.");
    setMsg("Stage released.");
    await load(); onUpdated?.();
  });

  const adminRefund = async (m: Milestone) => {
    const ok = await askConfirm({
      title: "Refund this stage?",
      message: "This sends " + money(m.amount) + " for \"" + m.title + "\" back to the client. Use it only for a valid cancellation of a stage that hasn't been paid out yet — the contractor will not be paid for it.",
      confirmLabel: "Yes, refund the stage",
    });
    if (!ok) return;
    return run(m.id, async () => {
      await invokeFn("refund-milestone", { milestone_id: m.id }, "Could not refund this stage.");
      setMsg("Stage refunded to the client.");
      await load(); onUpdated?.();
    });
  };

  // Same rules as JobPhotos: iPhone HEIC often arrives with an empty f.type, so
  // fall back to the extension, and check the bucket's 10MB cap here rather than
  // letting the upload fail after the pro has already tapped "complete".
  const pickStagePhoto = (id: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return; // cancelled the picker — keep whatever was chosen
    const ext = (f.name.split(".").pop() || "").toLowerCase();
    const okType = f.type ? f.type.startsWith("image/") : ["jpg", "jpeg", "png", "webp", "heic", "heif"].includes(ext);
    if (!okType) {
      e.target.value = "";
      setErr("That file isn't a photo. Use a JPG, PNG, WEBP or a photo straight from your phone.");
      return;
    }
    if (f.size > 10 * 1024 * 1024) {
      e.target.value = "";
      setErr("That photo is over 10MB. Take it at a lower resolution or pick another one.");
      return;
    }
    setErr(null);
    setPhotoFor(p => ({ ...p, [id]: f }));
  };

  const submitDispute = (m: Milestone) => run(m.id, async () => {
    if (!disputeText.trim()) throw new Error("Please tell us what went wrong so we can review it.");
    const { error } = await supabase.rpc("dispute_milestone", { p_milestone: m.id, p_reason: disputeText.trim() });
    if (error) throw error;
    setDisputeFor(null); setDisputeText("");
    setMsg("Stage disputed — its payment is frozen while we review.");
    await load(); onUpdated?.();
  });

  const inp: React.CSSProperties ={ padding: ".45rem .6rem", background: "rgba(var(--ff-fg), .06)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .14)", borderRadius: "8px", color: "var(--ff-text)", fontFamily: "inherit", fontSize: ".85rem", boxSizing: "border-box" };
  const btn: React.CSSProperties = { padding: ".5rem .85rem", borderRadius: "8px", fontFamily: "inherit", fontSize: ".82rem", fontWeight: 600, cursor: "pointer", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .18)", background: "rgba(var(--ff-fg), .05)", color: "var(--ff-text)" };
  const btnPrimary: React.CSSProperties = { ...btn, background: "var(--ff-c10)", color: "#fff", border: "none" };
  const btnGreen: React.CSSProperties = { ...btn, background: "#22c55e", color: "#06210f", border: "none" };

  // A plain element, not a component: defining a component inside render makes
  // React throw it away and rebuild it on every render.
  const banner = (
    <>
      {err && <div style={{ fontSize: ".8rem", color: "#ef4444", marginBottom: ".5rem" }}>{err}</div>}
      {msg && <div style={{ fontSize: ".8rem", color: "#22c55e", marginBottom: ".5rem" }}>{msg}</div>}
    </>
  );

  const showContractorBuilder = role === "contractor" && schedStatus !== "approved";
  if (showContractorBuilder) {
    const proposed = schedStatus === "proposed";
    return (
      <div style={wrap}>
        <div style={head}><Ic name="clipboard-list" size={13} />Milestone payment plan</div>
        <div style={{ fontSize: ".82rem", color: "rgba(var(--ff-muted), .8)", lineHeight: 1.5, marginBottom: ".8rem" }}>
          This job is over $2,000, so the client can pay in stages. Break the {money(total)} estimate into 2–5 stages — they fund each stage as it starts and you're paid as each is approved.
        </div>
        {banner}
        {(showBuilder || !proposed) ? (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: ".5rem" }}>
              {stages.map((st, i) => (
                <div key={i} style={{ display: "flex", gap: ".5rem", alignItems: "center" }}>
                  <input value={st.title} onChange={e => setStage(i, { title: e.target.value })} placeholder={"Stage " + (i + 1)} style={{ ...inp, flex: "2 1 0", minWidth: 0 }} />
                  <input type="number" min="0" value={st.amount} onChange={e => setStage(i, { amount: e.target.value })} placeholder="$" style={{ ...inp, flex: "1 1 0", minWidth: 0 }} />
                  {stages.length > 2 && (
                    <button onClick={() => removeStage(i)} title="Remove" style={{ ...btn, padding: ".4rem .55rem", color: "#ef4444", borderColor: "rgba(239,68,68,.3)" }}>×</button>
                  )}
                </div>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: ".7rem 0", fontSize: ".82rem" }}>
              <button onClick={addStage} disabled={stages.length >= 5} style={{ ...btn, opacity: stages.length >= 5 ? .5 : 1 }}>+ Add stage</button>
              <span style={{ color: sumOk ? "#22c55e" : "#f59e0b", fontWeight: 600 }}>
                Stages total {money(stageSum)} / {money(total)}{sumOk ? " ✓" : " — must match"}
              </span>
            </div>
            <div style={{ display: "flex", gap: ".6rem", flexWrap: "wrap" }}>
              <button style={{ ...btnPrimary, opacity: (busy || !sumOk) ? .6 : 1 }} disabled={busy || !sumOk} onClick={propose}>{busy ? "Sending…" : proposed ? "Update plan" : "Send plan to client"}</button>
              <button style={btn} onClick={() => setStages(suggestStages(total))}>Reset to suggested</button>
            </div>
          </>
        ) : (
          <div>
            <div style={{ fontSize: ".82rem", color: "var(--ff-warn)", marginBottom: ".6rem" }}><Ic name="clock" size={13} style={{ marginRight: 4 }} />Plan sent — waiting for the client to approve it.</div>
            {milestones.map(m => (
              <div key={m.id} style={{ display: "flex", justifyContent: "space-between", fontSize: ".84rem", padding: ".3rem 0" }}>
                <span>{m.seq}. {m.title}</span><span style={{ fontWeight: 600 }}>{money(m.amount)}</span>
              </div>
            ))}
            <button style={{ ...btn, marginTop: ".5rem" }} onClick={() => setShowBuilder(true)}><Ic name="pencil" size={12} style={{ marginRight: 4 }} />Edit plan</button>
          </div>
        )}
      </div>
    );
  }

  if (milestones.length === 0) {
    if (role === "client" && schedStatus !== "proposed") {
      return (
        <div style={wrap}>
          <div style={head}><Ic name="clipboard-list" size={13} />Milestone payments</div>
          <div style={{ fontSize: ".82rem", color: "rgba(var(--ff-muted), .8)", lineHeight: 1.5 }}>
            This is a big job ({money(total)}). Your contractor is setting up a stage-by-stage payment plan so you only pay as work gets done. You'll be able to review and approve it here shortly.
          </div>
        </div>
      );
    }
    return null;
  }

  return (
    <div style={wrap}>
      <div style={head}><Ic name="clipboard-list" size={13} />Milestone payments — {money(total)} in {milestones.length} stages</div>
      {banner}

      {role === "client" && schedStatus === "proposed" && (
        <div style={{ marginBottom: "var(--ff-s4)", padding: ".7rem .8rem", borderRadius: "10px", background: "rgba(var(--ff-fg), .04)" }}>
          <div style={{ fontSize: ".82rem", color: "rgba(var(--ff-muted), .85)", lineHeight: 1.5, marginBottom: ".6rem" }}>
            Your contractor proposed this plan. You only pay each stage right before it starts — nothing is charged until you approve and fund the first stage.
          </div>
          <button style={{ ...btnPrimary, opacity: busy ? .6 : 1 }} disabled={busy} onClick={approveSchedule}>{busy ? "…" : "Approve this plan"}</button>
        </div>
      )}

      {anyDisputed && (
        <div style={{ fontSize: ".8rem", color: "#ef4444", marginBottom: "var(--ff-s3)", lineHeight: 1.5 }}>
          <Ic name="alert-triangle" size={13} style={{ marginRight: 4 }} />A stage is under dispute. The rest of the plan is paused until our team resolves it.
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: ".55rem" }}>
        {milestones.map(m => {
          const meta = STATUS_META[m.status];
          const isNextToFund = m.id === fundableId;
          // Server figures when we have them, today's rate when we don't. The
          // fallback is the old line verbatim, so a slow or failed preview looks
          // exactly like it did before rather than hiding the button.
          const pv = preview && preview.id === m.id ? preview : null;
          const pvRate = pv ? pv.rate : feeRate;
          const pvFee = pv ? pv.fee : feeOn(m.amount, feeRate);
          const pvTotal = pv ? pv.total : totalWith(m.amount, feeRate);
          return (
            <div key={m.id} style={{ padding: ".7rem .8rem", borderRadius: "10px", background: "rgba(var(--ff-fg), .04)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .08)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: ".5rem" }}>
                <div style={{ fontWeight: 600, fontSize: ".9rem" }}>{m.seq}. {m.title}</div>
                <div style={{ fontWeight: 600, fontSize: ".9rem", color: "#22c55e" }}>{money(m.amount)}</div>
              </div>
              <div style={{ fontSize: ".75rem", color: meta.color, fontWeight: 600, margin: ".2rem 0 .1rem" }}>● {meta.label}</div>

              {role === "client" && (
                <>
                  {m.status === "pending" && isNextToFund && (
                    <div style={{ marginTop: ".5rem" }}>
                      <div style={{ fontSize: ".78rem", color: "rgba(var(--ff-muted), .75)", marginBottom: ".4rem" }}>
                        {pv?.waived
                          ? <>Pay <strong>{money(pvTotal)}</strong>. Your service fee is waived on this job (referral reward). Held safely until you approve this stage.</>
                          : <>Pay {money(m.amount)} + {Math.round(pvRate * 1000) / 10}% service fee ({money(pvFee)}) = <strong>{money(pvTotal)}</strong>. Held safely until you approve this stage.</>}
                      </div>
                      {contractBlocked && (
                        <div style={{ display: "flex", alignItems: "center", gap: ".35rem", fontSize: ".76rem", color: "#f59e0b", marginBottom: ".4rem" }}><Ic name="alert-triangle" size={14} />Please sign the service agreement above before funding this stage.</div>
                      )}
                      <button style={{ ...btnPrimary, opacity: (busy || contractBlocked) ? .6 : 1 }} disabled={busy || contractBlocked} onClick={() => fund(m)}>{busyKey === m.id ? "Opening checkout…" : "Fund this stage"}</button>
                    </div>
                  )}
                  {m.status === "pending" && !isNextToFund && (
                    <div style={{ fontSize: ".76rem", color: "rgba(var(--ff-muted), .55)", marginTop: ".3rem" }}>Unlocks once the previous stage is released.</div>
                  )}
                  {m.status === "completed" && (
                    <div style={{ marginTop: ".5rem" }}>
                      <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap" }}>
                        <button style={{ ...btnGreen, opacity: busy ? .6 : 1 }} disabled={busy} onClick={() => approveRelease(m)}>{busyKey === m.id ? "…" : "Approve & release " + money(m.contractor_payout)}</button>
                        <button style={{ ...btn, color: "#ef4444", borderColor: "rgba(239,68,68,.3)" }} disabled={busy} onClick={() => { setDisputeFor(disputeFor === m.id ? null : m.id); setDisputeText(""); setErr(null); }}>Something's wrong</button>
                      </div>
                      {/* An inline form rather than window.prompt: a prompt can't be
                          styled, can't explain what happens next, and on mobile it
                          reads like a browser error. */}
                      {disputeFor === m.id && (
                        <div style={{ marginTop: ".6rem", padding: ".7rem .8rem", borderRadius: "10px", background: "rgba(239,68,68,.06)", border: "1px solid rgba(239,68,68,.25)" }}>
                          <div style={{ fontSize: ".78rem", color: "rgba(var(--ff-muted), .8)", lineHeight: 1.5, marginBottom: ".5rem" }}>
                            Tell us what's wrong with this stage. Its payment stays frozen — nothing is released to your contractor — while our team reviews it.
                          </div>
                          <textarea
                            value={disputeText}
                            onChange={e => setDisputeText(e.target.value)}
                            rows={3}
                            placeholder="What's wrong with the work in this stage?"
                            style={{ ...inp, width: "100%", boxSizing: "border-box", resize: "vertical", marginBottom: ".5rem" }}
                          />
                          <div style={{ display: "flex", gap: ".5rem", flexWrap: "wrap" }}>
                            <button style={{ ...btn, color: "#ef4444", borderColor: "rgba(239,68,68,.35)", opacity: (busy || !disputeText.trim()) ? .6 : 1 }} disabled={busy || !disputeText.trim()} onClick={() => submitDispute(m)}>{busyKey === m.id ? "Sending…" : "Report this stage"}</button>
                            <button style={btn} disabled={busy} onClick={() => { setDisputeFor(null); setDisputeText(""); }}>Cancel</button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {m.status === "funded" && (
                    <div style={{ fontSize: ".76rem", color: "rgba(var(--ff-muted), .6)", marginTop: ".3rem" }}>Funded and held. Your contractor is doing the work.</div>
                  )}
                </>
              )}

              {role === "contractor" && (
                <>
                  {m.status === "funded" && (
                    <div style={{ marginTop: ".5rem", display: "flex", flexDirection: "column", gap: ".4rem" }}>
                      <div style={{ fontSize: ".76rem", fontWeight: 700, color: "var(--ff-c10)" }}>
                        Photo of this stage's finished work — required
                      </div>
                      <input type="file" accept="image/*" onChange={e => pickStagePhoto(m.id, e)} style={{ fontSize: ".78rem", color: "rgba(var(--ff-muted), .7)" }} />
                      {photoFor[m.id] && <div style={{ fontSize: ".72rem", color: "#22c55e", fontWeight: 600 }}><Ic name="check-circle" size={12} style={{ marginRight: 4 }} />{photoFor[m.id]!.name}</div>}
                      <div style={{ fontSize: ".72rem", color: "rgba(var(--ff-muted), .6)", lineHeight: 1.4 }}>
                        The client can't release payment for this stage without it. Your job-level "before" photo is also needed.
                      </div>
                      <button style={{ ...btnGreen, alignSelf: "flex-start", opacity: busy || !(photoFor[m.id] || m.completion_photo_path) ? .6 : 1 }} disabled={busy || !(photoFor[m.id] || m.completion_photo_path)} onClick={() => complete(m)}>{busyKey === m.id ? "…" : "✓ Mark stage complete"}</button>
                    </div>
                  )}
                  {m.status === "pending" && <div style={{ fontSize: ".76rem", color: "rgba(var(--ff-muted), .55)", marginTop: ".3rem" }}>Waiting for the client to fund this stage.</div>}
                  {m.status === "completed" && <div style={{ fontSize: ".76rem", color: "var(--ff-warn)", marginTop: ".3rem" }}>Awaiting the client's approval to release {money(m.contractor_payout)}.</div>}
                  {m.status === "released" && <div style={{ fontSize: ".76rem", color: "#22c55e", marginTop: ".3rem" }}>{money(m.contractor_payout)} paid to you.</div>}
                </>
              )}

              {role === "admin" && (
                <div style={{ fontSize: ".76rem", color: "rgba(var(--ff-muted), .7)", marginTop: ".3rem" }}>
                  Payout {money(m.contractor_payout)} · fee {money(m.platform_fee)} · client fee {money(m.client_fee)}
                  {m.status === "completed" && (
                    <div style={{ marginTop: ".4rem" }}>
                      <button style={{ ...btn, opacity: busy ? .6 : 1 }} disabled={busy} onClick={() => adminRelease(m)}>{busyKey === m.id ? "Releasing…" : "Manual release"}</button>
                    </div>
                  )}
                  {(m.status === "funded" || m.status === "completed" || m.status === "disputed") && (
                    <div style={{ marginTop: ".4rem" }}>
                      <button style={{ ...btn, opacity: busy ? .6 : 1 }} disabled={busy} onClick={() => adminRefund(m)}>{busyKey === m.id ? "Refunding…" : "Refund stage to client"}</button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {/* askConfirm returns a promise that only settles when this dialog closes —
          without it mounted, "Refund stage" would hang silently. */}
      <ConfirmDialog state={confirmState} onClose={ok => { confirmState?.resolve(ok); setConfirmState(null); }} />
    </div>
  );
}
