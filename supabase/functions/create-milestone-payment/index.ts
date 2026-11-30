// Fund ONE milestone of a big (milestone) job via Stripe-hosted Checkout.
// Mirrors create-payment-intent but charges a single stage's amount + 3% service
// fee onto the PLATFORM balance (separate charges & transfers). Funds are HELD
// until the client approves that stage, then release-payment transfers 93% of the
// stage amount to the contractor and the platform keeps 7%. Summed across stages
// this is identical economics to charging the whole job once.
//
// Guards: the schedule must be client-approved; stages fund strictly IN ORDER
// (stage N+1 can't be funded until stage N is released); a disputed stage pauses
// the whole schedule. The 3% referral waiver applies to the FIRST stage only.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import Stripe from "https://esm.sh/stripe@16.12.0?target=deno";
// Cent arithmetic comes from ONE place for every function that charges a card.
// A stage fee computed in float dollars lands a cent away from what the client
// was shown and from what Postgres would say. See ../_shared/money.ts.
import { feeOn, totalWith, shareOf, payoutAfter } from "../_shared/money.ts";
// Redirect targets from an ENUM off the body — never a URL. ../_shared/returnTo.ts.
import { returnTo, payUrls } from "../_shared/returnTo.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { apiVersion: "2024-06-20" });
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } },
    );
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "Not signed in" }, 401);

    // Parsed ONCE: `milestone_id` and the `return` enum both come off this body.
    const body = await req.json();
    const { milestone_id } = body;
    if (!milestone_id) return json({ error: "Missing milestone_id" }, 400);

    const { data: m } = await admin.from("job_milestones")
      .select("id, job_id, seq, title, amount, status").eq("id", milestone_id).maybeSingle();
    if (!m) return json({ error: "Milestone not found" }, 404);

    const { data: job } = await admin.from("jobs")
      .select("id, client_id, amount, is_milestone, milestone_schedule_status").eq("id", m.job_id).maybeSingle();
    if (!job) return json({ error: "Job not found" }, 404);
    if (job.client_id !== user.id) return json({ error: "Not your job" }, 403);
    if (!job.is_milestone || job.milestone_schedule_status !== "approved")
      return json({ error: "The milestone plan is not approved yet" }, 409);
    if (m.status !== "pending")
      return json({ error: "This stage is already funded" }, 409);

    // Every job requires a signed service agreement before any money is collected.
    // Fail-CLOSED: unsigned OR a check error blocks funding and asks for a refresh.
    try {
      const { data: needs, error: needErr } = await admin.rpc("contract_required", { p_job_id: job.id });
      if (needErr) throw needErr;
      if (needs === true) {
        const { data: signed, error: signErr } = await admin.rpc("contract_signed", { p_job_id: job.id });
        if (signErr) throw signErr;
        if (signed !== true)
          return json({ error: "Please sign the service agreement for this job before funding a stage." }, 428);
      }
    } catch (_) {
      return json({ error: "We couldn't verify the signed service agreement for this job. Please refresh the page and try again." }, 428);
    }

    // A disputed stage pauses the whole schedule.
    const { data: disputed } = await admin.from("job_milestones")
      .select("id").eq("job_id", m.job_id).eq("status", "disputed").limit(1);
    if (disputed && disputed.length > 0)
      return json({ error: "A stage is under dispute — funding is paused until it is resolved" }, 409);

    // Strict order: every earlier stage must already be finished with.
    //
    // 'released' AND 'refunded' are BOTH terminal. This used to test only
    // 'released', so refunding stage 1 — the one remedy an admin has for a
    // stage that went wrong — permanently blocked stages 2..N with "Fund the
    // earlier stages first" and there was no way to unblock it. release-payment
    // already gets this right; the two now agree.
    const { data: earlier } = await admin.from("job_milestones")
      .select("id, seq, status").eq("job_id", m.job_id).lt("seq", m.seq)
      .not("status", "in", "(released,refunded)");
    if (earlier && earlier.length > 0)
      return json({ error: "Fund the earlier stages first" }, 409);

    const amount = Number(m.amount);
    // 3% service fee, waived only on the FIRST stage of a referred client's job.
    let waived = false;
    if (m.seq === 1) {
      try {
        const { data: elig } = await admin.rpc("referral_waiver_eligible", { p_client: user.id, p_job_id: job.id });
        waived = elig === true;
      } catch (_) { /* best-effort */ }
    }
    let baseRate = 0.03;
    try {
      const { data: pr } = await admin.rpc("platform_fee_rate");
      if (typeof pr === "number" && pr >= 0 && pr < 0.2) baseRate = Number(pr);
    } catch (_) { /* keep fallback */ }
    const feeRate = waived ? 0 : baseRate;
    // Integer cents, not float dollars. The 0.07 lines are bit-identical either
    // way (proven across 5,000,000 amounts) and are converted only so no reader
    // has to wonder which of two forms in one function is the right one.
    const clientFee = feeOn(amount, feeRate);
    const total = totalWith(amount, feeRate);
    const platformFee = shareOf(amount, 0.07);
    const payout = payoutAfter(amount, 0.07);

    const { data: profile } = await admin.from("profiles").select("email").eq("id", user.id).maybeSingle();
    const receiptEmail = profile?.email ?? user.email ?? undefined;

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      // /client is not a route — it used to redirect to the marketing homepage.
      // Both targets payUrls can return are real routes.
      ...payUrls(returnTo(body), { job: job.id }),
      expires_at: Math.floor(Date.now() / 1000) + 2 * 60 * 60,
      customer_email: receiptEmail,
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "cad",
          unit_amount: Math.round(total * 100),
          product_data: {
            name: `Freddy Fix It — ${m.title}`,
            description: waived
              ? `Stage \"${m.title}\" $${amount.toFixed(2)} — 3% service fee waived (referral reward \u{1F389})`
              : `Stage \"${m.title}\" $${amount.toFixed(2)} + 3% service fee $${clientFee.toFixed(2)}`,
          },
        },
      }],
      payment_intent_data: {
        description: `Freddy Fix It — job ${job.id} / stage ${m.seq} (${m.title})`,
        receipt_email: receiptEmail,
        metadata: { kind: "milestone", milestone_id: m.id, job_id: job.id, client_id: user.id },
      },
      metadata: { kind: "milestone", milestone_id: m.id, job_id: job.id },
    });

    // Record the fee actually being charged + the session; the webhook flips the
    // stage to 'funded' once the charge succeeds.
    await admin.from("job_milestones").update({
      client_fee: clientFee, platform_fee: platformFee, contractor_payout: payout,
      stripe_session_id: session.id,
    }).eq("id", m.id);

    return json({ url: session.url, amount: total, client_fee: clientFee, stage: amount, fee_waived: waived });
  } catch (err) {
    console.error("create-milestone-payment:", String(err));
    return json({ error: String(err) }, 500);
  }
});
