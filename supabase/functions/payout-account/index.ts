// Cash out now — instant payouts for contractors, the Uber shape.
//
// MONEY: THIS TOUCHES NONE OF THE FOUR PAYOUT GUARDS.
// It moves money that is ALREADY sitting in the contractor's own Stripe balance,
// i.e. strictly downstream of a `release-payment` that already passed guards 1-4.
// It creates no transfer, reads no `jobs` row, writes no `jobs` row, and cannot
// alter `funded_amount` or `fully_funded`. If every line of this file were wrong,
// the worst outcome is a contractor's own money staying where it already is.
//
// Deliberately standalone: no existing money edge function is edited, so the
// "repo copy may lag the deployed one" hazard on release-payment /
// create-payment-intent / stripe-webhook is not in play here.
//
// Why automatic payouts are LEFT ON: Stripe's default schedule is the free floor,
// so a contractor who never presses the button still gets paid in ~2 business days.
// Switching the account to a manual schedule to make the button feel necessary
// would strand exactly the people least likely to press it.
//
// Fee model: the contractor pays what Stripe charges us (1% + CA$0.60), set in the
// Dashboard Platform Pricing Tool — NOT in this code. We never add our own markup.
// The fee shown to the contractor is computed as gross - net, so the number on
// screen is whatever Stripe will actually take, configured or not.
//
// OWNER PREREQUISITES IN THE STRIPE DASHBOARD (no code can satisfy these):
//   1. Connect → Payouts → External Accounts → "Allow debit cards?" = Yes.
//      Canada supports instant payouts to DEBIT CARDS ONLY, never bank accounts.
//   2. Confirm the platform has an active Instant Payouts daily volume limit.
//   3. Set Instant Payouts platform pricing to 1% + CA$0.60 minimum. If pricing is
//      left unset, `net_available` equals gross and the PLATFORM eats the 1%.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import Stripe from "https://esm.sh/stripe@16.12.0?target=deno";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Stripe's own Canadian instant-payout bounds. Hardcoded because they are
// Stripe's limits, not ours — reading them over the network inside the payout
// path would turn a published constant into a failure mode.
const MIN_CENTS = 60;         // CA$0.60
const MAX_CENTS = 999_900;    // CA$9,999
// Owner decision 2026-12-22: cap at 3 cash-outs per rolling 24h, no minimum
// beyond Stripe's own. A ROLLING window, not a calendar day, because Stripe's
// limits reset at midnight US Central and ours would have reset in Calgary —
// two different midnights is a cap nobody can explain. Copy says "any 24 hours".
const DAILY_CAP = 3;

function cadBalance(list: any[] | undefined): { amount: number } | null {
  if (!Array.isArray(list)) return null;
  const hit = list.find((b) => String(b?.currency).toLowerCase() === "cad");
  return hit ? { amount: Number(hit.amount) || 0 } : null;
}

// The card instant payouts would land on. Canada = debit cards only, and a card
// only qualifies if Stripe itself says so in available_payout_methods.
function instantCard(externals: any[]): any | null {
  for (const ea of externals) {
    if (ea?.object !== "card") continue;
    const methods: string[] = Array.isArray(ea?.available_payout_methods) ? ea.available_payout_methods : [];
    if (methods.includes("instant")) return ea;
  }
  return null;
}

function cardLabel(card: any): string {
  const brand = String(card?.brand ?? "Card");
  const last4 = String(card?.last4 ?? "????");
  return brand + " ••" + last4;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY")!, { apiVersion: "2024-06-20" });
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } },
    );
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // verify_jwt=true is NOT authentication — the anon key ships in the bundle.
    // Resolve who is calling in code, and never from the request body.
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "Not signed in" }, 401);

    let body: any = {};
    try { body = await req.json(); } catch { /* no body is fine; defaults to status */ }
    const action = String(body?.action ?? "status");

    const { data: contractor } = await admin
      .from("contractors")
      .select("id, stripe_account_id, stripe_payouts_enabled")
      .eq("id", user.id)
      .maybeSingle();
    if (!contractor) return json({ error: "Not a contractor account" }, 403);

    const acctId = contractor.stripe_account_id as string | null;
    if (!acctId) {
      return json({
        payouts_enabled: false,
        instant_eligible: false,
        reason: "no_account",
      });
    }

    // ---- dashboard: a login link into the Express dashboard, where the
    // contractor adds or changes the debit card instant payouts land on.
    // Nothing else in this repo creates one, so without this there is no route
    // for a contractor to attach a card at all.
    if (action === "dashboard") {
      if (!contractor.stripe_payouts_enabled) return json({ error: "Finish payout setup first" }, 409);
      const link = await stripe.accounts.createLoginLink(acctId);
      return json({ url: link.url });
    }

    // ---- shared read: balance + eligibility + how many cash-outs are left.
    // `instant_available.net_available` MUST be expanded and MUST be what we pay
    // out — using the gross `instant_available.amount` while an application fee
    // is set causes the payout to fail outright.
    const [balance, externals, payouts] = await Promise.all([
      stripe.balance.retrieve({ expand: ["instant_available.net_available"] }, { stripeAccount: acctId }),
      stripe.accounts.listExternalAccounts(acctId, { limit: 20 }),
      stripe.payouts.list(
        { limit: 100, created: { gte: Math.floor(Date.now() / 1000) - 86_400 } },
        { stripeAccount: acctId },
      ),
    ]);

    const ia: any = (balance as any).instant_available;
    const gross = cadBalance(Array.isArray(ia) ? ia : [])?.amount ?? 0;
    // net_available is an array of destination buckets; the payable figure is the
    // CAD one. Fall back to gross only when Stripe returned no net breakdown at
    // all (pricing unset), which is also the case where gross === net anyway.
    const netList = Array.isArray(ia) ? ia.flatMap((b: any) => (Array.isArray(b?.net_available) ? b.net_available : [])) : [];
    const netHit = netList.find((n: any) => String(n?.currency).toLowerCase() === "cad");
    const net = netHit ? Number(netHit.amount) || 0 : gross;

    const standard = cadBalance((balance as any).available)?.amount ?? 0;
    const pending = cadBalance((balance as any).pending)?.amount ?? 0;

    const card = instantCard(externals.data ?? []);
    const usedToday = (payouts.data ?? []).filter((p: any) => p?.method === "instant").length;
    const left = Math.max(0, DAILY_CAP - usedToday);

    // One reason string, resolved once, so the button's gate and the sentence
    // under it can never disagree about why.
    let reason: string | null = null;
    if (!contractor.stripe_payouts_enabled) reason = "setup_incomplete";
    else if (!card) reason = "no_debit_card";
    else if (left <= 0) reason = "daily_cap";
    else if (net < MIN_CENTS) reason = "below_minimum";

    const statusBody = {
      payouts_enabled: !!contractor.stripe_payouts_enabled,
      instant_eligible: reason === null,
      reason,
      destination: card?.id ?? null,
      destination_label: card ? cardLabel(card) : null,
      instant_net: net,
      instant_gross: gross,
      instant_fee: Math.max(0, gross - net),
      standard_available: standard,
      pending: pending,
      cashouts_used: usedToday,
      cashouts_left: left,
      daily_cap: DAILY_CAP,
      min_cents: MIN_CENTS,
      max_cents: MAX_CENTS,
    };

    if (action === "status") return json(statusBody);

    // ---- cashout
    if (action !== "cashout") return json({ error: "Unknown action" }, 400);

    // The amount is re-read from Stripe above and never taken from the body: a
    // client-supplied amount is a request to move someone else's arithmetic.
    if (reason === "setup_incomplete") return json({ error: "Finish payout setup first", reason }, 409);
    if (reason === "no_debit_card") return json({ error: "Add a debit card to cash out instantly", reason }, 409);
    if (reason === "daily_cap") return json({ error: "You've used all " + DAILY_CAP + " instant cash-outs for today. Try again tomorrow.", reason }, 409);
    if (reason === "below_minimum") return json({ error: "You need at least $0.60 available to cash out.", reason }, 409);

    const amount = Math.min(net, MAX_CENTS);

    // Idempotency keyed to the MINUTE on purpose. Stripe caches errors as well as
    // successes against a key for 24h, so a key with no time component would make
    // one transient failure un-retryable for a day. A minute absorbs a double-tap
    // and still lets a real retry through.
    const minute = Math.floor(Date.now() / 60_000);
    const key = "instant:" + acctId + ":" + amount + ":" + minute;

    const payout = await stripe.payouts.create(
      {
        amount,
        currency: "cad",
        method: "instant",
        destination: card.id,
        statement_descriptor: "FREDDY FIX IT",
        metadata: { contractor_id: user.id, source: "cash_out_now" },
      },
      { stripeAccount: acctId, idempotencyKey: key },
    );

    return json({
      ok: true,
      payout_id: payout.id,
      amount: payout.amount,
      arrival: payout.arrival_date ?? null,
      destination_label: cardLabel(card),
      cashouts_left: Math.max(0, left - 1),
    });
  } catch (err: any) {
    // A Stripe refusal here is almost always actionable by the contractor
    // (card no longer supports instant, platform volume limit hit, balance moved
    // under us between the read and the create), so pass its message through
    // rather than flattening it to "something went wrong".
    const msg = err?.raw?.message || err?.message || String(err);
    console.error("payout-account:", String(err));
    return json({ error: msg }, 500);
  }
});
