// Client pays the DEPOSIT on a job via Stripe-hosted Checkout.
//
// A job is collected in two charges:
//   1. here — a deposit (platform_deposit_rate(), currently 40% of the quote)
//      plus the full 3% client service fee, charged onto the PLATFORM balance
//      (separate charges & transfers).
//   2. create-balance-payment — the remaining 60%, once the contractor has
//      marked the work complete.
//
// Both charges are HELD. Nothing reaches the contractor until the client
// confirms the work AND the job is fully funded, at which point release-payment
// transfers 93% of the quote and the platform retains the 7% commission.
//
// jobs.total_charged is always the FULL amount owed; jobs.funded_amount tracks
// how much has actually been collected. Those two are what every payout path
// compares — 'held' on its own no longer means "paid in full".
//
// NOTE: Clients pay a standard 3% service fee, EXCEPT a referred client's very
// first job, where the 3% is waived (referral reward). Eligibility is checked
// read-only here; stripe-webhook consumes the reward only on a successful charge.
//
// v19 (2026-09-01) — the Pay button is now IDEMPOTENT. v18 minted a fresh
// Checkout Session on every press and stored nothing, so an abandoned session
// stayed payable for its full 2h life alongside its replacement and a client
// who reopened the old tab could pay the deposit twice. stripe-webhook captures
// a duplicate into funded_amount and alerts the owner to refund it, but that is
// a remedy, not a fix. See the settle-prior-session block below.
//
// -- 2026-11-29 ---------------------------------------------------------------
// THIS REPO COPY WAS STALE AND HAS BEEN REWRITTEN FROM THE DEPLOYED v25. The
// committed file predated v19 entirely — no `stripe_session_id`, no `reused`,
// no settle-prior-session block — so editing it in place and shipping would
// have silently reverted the idempotency protection described above, and the
// duplicate-deposit charge it exists to prevent would have come straight back.
// CLAUDE.md is right that the deployed function is the truth; the marker grep
// that proved it was `prior.status === "complete"`, which the repo copy had 0 of.
//
// THE FEE IS NOW COMPUTED IN INTEGER CENTS. `r2(amount * feeRate)` multiplied
// DOLLARS as IEEE-754: `450.50 * 0.03` is 13.514999999999999, so `Math.round`
// floored a fee that Postgres's exact-decimal `round(450.50 * 0.03, 2)` takes up
// to $13.52. This is the function that actually charges the card, so it was the
// one of four quoting surfaces that disagreed with the other three — the client
// saw $464.02 on the dashboard and was charged $464.01. The arithmetic lives in
// ONE place now (../_shared/money.ts), shared by all four charging functions.
//
// MONEY: touches NONE of the four payout guards. confirm_job_completion(),
// auto_confirm_stale_jobs(), release-payment's !fully_funded 409 and
// reconcile-payouts' fully_funded filter are all unmodified. `deposit`,
// `dueNow` and `balance` keep their exact v25 values at every live rate
// (0.03 / 0.40 are bit-identical under both forms, proven across 5,000,000
// amounts), and `jobs.fully_funded` is a generated column with a one-cent
// tolerance (`funded_amount >= total_charged - 0.01`) whose two inputs are
// written by this function and its webhook, so moving a fee by a cent cannot
// unfund a job. What changed is only how many checkout sessions can be open at
// once — strictly fewer — and which of two roundings the fee lands on.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import Stripe from "https://esm.sh/stripe@16.12.0?target=deno";
// Cent arithmetic comes from ONE place for every function that charges a card.
// A fee computed in float dollars lands a cent away from what the client was
// shown and from what Postgres would say. See ../_shared/money.ts.
import { feeOn, totalWith, shareOf, payoutAfter } from "../_shared/money.ts";
// Where Stripe sends the client back to. An ENUM off the body — "web" | "app" —
// never a URL. See ../_shared/returnTo.ts for why that distinction is the whole
// security property, and for why the URLs it builds are real routes.
import { returnTo, payUrls } from "../_shared/returnTo.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
// `r2` survives for the SUMS below (dueNow, balance), where both operands are
// already whole cents and the rounding only clears float noise. Every RATE
// MULTIPLICATION now goes through ../_shared/money.ts instead.
const r2 = (n: number) => Math.round(n * 100) / 100;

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

    // Parsed ONCE: `job_id` and the `return` enum both come off this body, and
    // req.json() can only be read once.
    const body = await req.json();
    const { job_id } = body;
    if (!job_id) return json({ error: "Missing job_id" }, 400);

    const { data: job } = await admin.from("jobs")
      .select("id, client_id, amount, payment_status, stripe_session_id").eq("id", job_id).maybeSingle();
    if (!job) return json({ error: "Job not found" }, 404);
    if (job.client_id !== user.id) return json({ error: "Not your job" }, 403);
    if (!job.amount || Number(job.amount) <= 0) return json({ error: "Job has no agreed price yet" }, 400);
    if (job.payment_status === "held")
      return json({ error: "The deposit on this job is already paid." }, 409);
    if (job.payment_status === "released")
      return json({ error: "This job is already paid" }, 409);

    // Every job requires a signed service agreement before any money is collected.
    // Fail-CLOSED: if we can't confirm the agreement is signed (unsigned OR a check
    // error), block checkout and ask the client to refresh — never charge for a job
    // that isn't legally bound by a signed contract.
    try {
      const { data: needs, error: needErr } = await admin.rpc("contract_required", { p_job_id: job.id });
      if (needErr) throw needErr;
      if (needs === true) {
        const { data: signed, error: signErr } = await admin.rpc("contract_signed", { p_job_id: job.id });
        if (signErr) throw signErr;
        if (signed !== true)
          return json({ error: "Please sign the service agreement for this job before paying." }, 428);
      }
    } catch (_) {
      return json({ error: "We couldn't verify the signed service agreement for this job. Please refresh the page and try again." }, 428);
    }

    const amount = Number(job.amount);
    // Standard 3% service fee — waived on a referred client's FIRST job.
    // Eligibility is checked read-only here; stripe-webhook consumes the reward
    // only once the charge actually succeeds (so an abandoned checkout keeps it).
    let waived = false;
    try {
      const { data: elig } = await admin.rpc("referral_waiver_eligible", { p_client: user.id, p_job_id: job.id });
      waived = elig === true;
    } catch (_) { /* fee waiver is best-effort; never block checkout */ }
    // Base service-fee rate lives in ONE place: the platform_fee_rate() DB fn.
    // Read it here so the charge can never drift from what the dashboard shows;
    // fall back to 0.03 only if the read fails, and never block checkout.
    let baseRate = 0.03;
    try {
      const { data: pr } = await admin.rpc("platform_fee_rate");
      if (typeof pr === "number" && pr >= 0 && pr < 0.2) baseRate = Number(pr);
    } catch (_) { /* keep fallback */ }
    const feeRate = waived ? 0 : baseRate;
    // Integer cents, not float dollars — see the 2026-11-29 note in the header.
    // `totalWith` is the SUM of the two lines the client reads (quote + fee), not
    // `amount * (1 + rate)`: breakdown sum wins (owner's decision). The 0.07
    // lines are bit-identical either way and are converted only so no reader has
    // to wonder which of two forms in one function is the right one.
    const clientFee = feeOn(amount, feeRate);
    const total = totalWith(amount, feeRate);
    const platformFee = shareOf(amount, 0.07);
    // SUBTRACTED, never re-rated: only `amount - commission` guarantees that
    // `payout + platformFee` is exactly `amount`.
    const payout = payoutAfter(amount, 0.07);

    // How much of the job we collect up front. Read from ONE place so the split
    // can never drift from what the dashboard promises; fall back to charging in
    // full (the old behaviour) rather than under-collecting if the read fails.
    let depositRate = 1;
    try {
      const { data: dr } = await admin.rpc("platform_deposit_rate");
      if (typeof dr === "number" && dr > 0 && dr <= 1) depositRate = Number(dr);
    } catch (_) { /* keep the safe fallback */ }
    // The service fee is charged once, in full, with the deposit — splitting it
    // proportionally would break the fee/amount ratio that adjust-payment and
    // stripe-webhook reconstruct, and the health check that verifies it.
    //
    // The `>= 1` short-circuit is kept deliberately rather than folded into
    // `shareOf`: at rate 1 the share IS the amount, but spelling it out is what
    // documents that a failed deposit-rate read charges in FULL rather than
    // under-collecting.
    const deposit = depositRate >= 1 ? amount : shareOf(amount, depositRate);
    const dueNow = r2(deposit + clientFee);
    const balance = r2(total - dueNow);
    const isSplit = balance > 0;

    // The figures the dashboard renders. Built once so the reuse branch below
    // and the new-session branch can never disagree about what is being charged.
    const quoted = {
      amount: dueNow,          // what the client is charged right now
      due_now: dueNow,
      balance_due: balance,
      deposit: deposit,
      deposit_rate: depositRate,
      total: total,
      client_fee: clientFee,
      quote: amount,
      fee_waived: waived,
    };

    // ---- Settle any prior checkout on this job BEFORE opening another one.
    //
    // Three outcomes, and the reuse branch is the important one: if the prior
    // session is still open for the SAME amount, hand back the same URL rather
    // than minting a replacement. That is what makes the Pay button idempotent
    // — there is never a second live session to be paid at all, so there is no
    // duplicate to capture and refund afterwards.
    if (job.stripe_session_id) {
      try {
        const prior = await stripe.checkout.sessions.retrieve(job.stripe_session_id);
        if (prior.status === "complete") {
          // The client already paid and the webhook simply hasn't landed yet —
          // payment_status is still 'processing', so the 409s above did not
          // catch it. Opening another session here would charge them twice for
          // the same deposit.
          return json({
            error: "This payment has already gone through. Please refresh the page — it can take a few seconds to appear.",
          }, 409);
        }
        if (prior.status === "open") {
          if (prior.url && prior.amount_total === Math.round(dueNow * 100)) {
            // Same job, same price, session still live: send them back to it.
            // checkout_started_at is deliberately NOT refreshed — the session's
            // 2h expiry was fixed when it was created, and extending the
            // deletion block past the session's own life would strand the job.
            await admin.from("jobs").update({ payment_status: "processing" }).eq("id", job.id);
            return json({ url: prior.url, ...quoted, reused: true });
          }
          // The amount has moved since that session opened (a price change, or
          // a referral waiver consumed elsewhere). Kill it before opening a new
          // one, or two sessions for two DIFFERENT amounts are both payable.
          await stripe.checkout.sessions.expire(job.stripe_session_id);
        }
        // status === "expired": already dead, nothing to settle.
      } catch (e) {
        // Fail OPEN, deliberately. The alternative is a client who cannot pay
        // for up to two hours because we could not reach Stripe to tidy up —
        // and the pay button is deliberately never disabled during 'processing'
        // for exactly that reason. A duplicate charge is captured by
        // stripe-webhook into funded_amount, alerts the owner, and is
        // refundable; a payment we refused to take is not recoverable at all.
        console.error("create-payment-intent: could not settle prior session", job.stripe_session_id, String(e));
      }
    }

    const { data: profile } = await admin.from("profiles").select("email").eq("id", user.id).maybeSingle();
    const receiptEmail = profile?.email ?? user.email ?? undefined;

    // Card-on-file for the balance. ONLY on a split job -- a job charged in full
    // has no later balance, so saving a card there would collect consent for a
    // charge that can never happen.
    //
    // setup_future_usage requires a Customer, which customer_creation:"always"
    // provides. stripe-webhook stores pi.customer + pi.payment_method against
    // the job so collect-balance-auto can charge it off-session.
    //
    // The consent is captured HERE, in Stripe's own UI, at the moment the client
    // is already entering the card -- not buried in the User Agreement. It names
    // the amount, when it will be taken, and how to turn it off.
    const autopayText = isSplit
      ? `The remaining $${balance.toFixed(2)} is due when the work is finished. We'll save this card and charge that balance automatically once your pro marks the job complete. That money is held securely and only reaches your pro after you confirm the work. You can turn this off any time from your dashboard.`
      : null;

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      // These used to point at /client, which is not a route on this site — the
      // catch-all redirected it to the marketing homepage, so every client who
      // paid landed on the front page with no confirmation and no reason to
      // believe the payment had worked. Both targets payUrls can return are
      // real routes: /client-dashboard, and /app/return/payment (AppReturn.tsx).
      ...payUrls(returnTo(body), { job: job.id }),
      // Bound the life of the session. A job sits in 'processing' while a
      // checkout is open, and the deletion guards (job_money_block) refuse to
      // destroy it for 3h from checkout_started_at — so the session must not
      // outlive that window, or a client could pay for a job that had since
      // been withdrawn.
      expires_at: Math.floor(Date.now() / 1000) + 2 * 60 * 60,
      customer_email: receiptEmail,
      ...(isSplit ? { customer_creation: "always" as const } : {}),
      ...(autopayText ? { custom_text: { submit: { message: autopayText } } } : {}),
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "cad",
          unit_amount: Math.round(dueNow * 100),
          product_data: {
            name: isSplit
              ? "Freddy Fix It — deposit"
              : "Freddy Fix It — service payment",
            description: [
              isSplit
                ? `Deposit $${deposit.toFixed(2)} of $${amount.toFixed(2)} — $${balance.toFixed(2)} due when the work is done`
                : `Service $${amount.toFixed(2)}`,
              waived
                ? "3% service fee waived (referral reward \u{1F389})"
                : `+ 3% service fee $${clientFee.toFixed(2)}`,
            ].join(" "),
          },
        },
      }],
      payment_intent_data: {
        description: isSplit
          ? `Freddy Fix It — deposit on job ${job.id}`
          : `Freddy Fix It — job ${job.id}`,
        // Stripe emails an automatic receipt to this address on a successful
        // live charge (in addition to the in-app downloadable receipt).
        receipt_email: receiptEmail,
        ...(isSplit ? { setup_future_usage: "off_session" as const } : {}),
        metadata: { job_id: job.id, client_id: user.id, kind: "deposit" },
      },
      metadata: { job_id: job.id, kind: "deposit" },
    });

    // total_charged stays the FULL amount owed. funded_amount (written by the
    // webhook once the charge succeeds) is what says how much is actually held.
    await admin.from("jobs").update({
      client_fee: clientFee, platform_fee: platformFee, total_charged: total,
      contractor_payout: payout, payment_status: "processing",
      deposit_rate: depositRate,
      // The pointer that makes the next press of Pay idempotent instead of
      // opening a second payable session alongside this one.
      stripe_session_id: session.id,
      // Stamps when this checkout opened. job_money_block() reads it to decide
      // whether the job is mid-payment and must not be destroyed; without it
      // the guard would have to block 'processing' forever and an abandoned
      // checkout would strand the job.
      checkout_started_at: new Date().toISOString(),
    }).eq("id", job.id);

    return json({ url: session.url, ...quoted });
  } catch (err) {
    console.error("create-payment-intent:", String(err));
    return json({ error: String(err) }, 500);
  }
});
