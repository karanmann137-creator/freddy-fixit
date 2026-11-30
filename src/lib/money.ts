// ─────────────────────────────────────────────────────────────────────────────
// src/lib/money.ts — cent arithmetic, in ONE place, so the browser, Postgres and
// Stripe cannot disagree about what a job costs.
//
// WHY THIS FILE EXISTS. Four surfaces quoted a $450.50 job four ways. Three said
// $464.02 (`get_job_fee`, `price_preview`, `estimateJobTotal`) and one said
// $464.01 — `create-payment-intent`, the only one of the four that actually
// charges the card. The cause was one line repeated in fourteen places:
//
//     const r2 = (n: number) => Math.round(n * 100) / 100;
//     const clientFee = r2(amount * 0.03);
//
// In IEEE-754, `450.50 * 0.03` is 13.514999999999999, not 13.515 — so `r2` floors
// a fee that Postgres's exact-decimal `round(450.50 * 0.03, 2)` rounds up to
// 13.52. The platform under-charged its own fee by a cent on 359 of the 200,000
// prices between $0.01 and $2,000.00, and told the client two different totals
// depending on which screen they were looking at.
//
// THE RULE: MULTIPLY IN INTEGER CENTS, NEVER IN DOLLARS. An amount is exact as an
// integer number of cents, so the only lossy step is the rate multiplication, and
// doing that on the integer puts the half-cent exactly on .5 where `Math.round`
// (half-up, like Postgres's `round()`) can see it.
//
// VERIFIED, not reasoned about: `shareOfCents` was compared against
// `round(a * rate, 2)` in Postgres for every amount from $0.01 to $2,000.00 at
// rates 0.03, 0.07 and 0.40 — 600,000 comparisons, agreeing on every one. The old
// `r2` form agreed at 0.07 and 0.40 but was 359 cents light in aggregate at 0.03,
// which is why the fee is the only line that needed changing.
//
// WHAT THIS FILE DOES NOT DO. It touches NONE of the four payout guards
// (`confirm_job_completion`, `auto_confirm_stale_jobs`, release-payment's
// `!fully_funded` 409, reconcile-payouts' `fully_funded` filter). It is pure
// arithmetic: no reads, no writes, no network, no React, no DOM. It cannot move
// `funded_amount` or authorise a transfer. `jobs.fully_funded` is a generated
// column with a one-cent tolerance built in
// (`funded_amount >= total_charged - 0.01`), and both of its inputs are written
// by the same edge function, so moving a fee by a cent cannot unfund a job.
//
// THE EDGE FUNCTIONS CANNOT IMPORT THIS. They are Deno and deploy separately, so
// the charge path needs its own module: `supabase/functions/_shared/money.ts`,
// which is a deliberate mirror of this file — the same arrangement as
// `photo_rules_start()` living in three places. ⚠️ CHANGE ONE, CHANGE BOTH.
// There are exactly TWO copies and there must never be a third: the four
// functions that charge a card (`create-payment-intent`,
// `create-milestone-payment`, `adjust-payment`, `stripe-webhook`) each used to
// carry their own `r2`, and by the time anyone compared them they had drifted —
// `stripe-webhook` alone was recovering the fee rate unrounded and computing the
// payout as `amount * 0.93` instead of subtracting the commission.
//
// `src/lib/` syncs verbatim to the mobile repo, so this is also the app's answer.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Dollars → integer cents. The lossless representation everything below works in.
 *
 * `Math.round` is correct here rather than paranoid: a price is at most two
 * decimal places, so `n * 100` is within a half-cent of an integer and rounding
 * lands on it exactly. A non-finite or missing amount is 0, not NaN — a NaN here
 * would propagate into a rendered total as "$NaN".
 */
export const toCents = (n: unknown): number => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v * 100) : 0;
};

/** Integer cents → dollars, for display and for the amounts we store as numeric. */
export const fromCents = (cents: number): number => Math.round(cents) / 100;

/**
 * `cents * rate`, rounded to a whole cent the way Postgres rounds it.
 *
 * ⚠️ THE `.toFixed(6)` IS LOAD-BEARING AND IS NOT COSMETIC. The whole point of
 * multiplying the integer is to land the half-cent on exactly .5, but float
 * multiplication can still miss by an ulp — `45050 * 0.03` happens to give
 * exactly 1351.5, yet nothing in IEEE-754 promises that for every rate, and a
 * result of 1351.4999999999998 would round DOWN and silently reintroduce the
 * very bug this file exists to remove. Collapsing to six decimals first clears
 * noise at the 1e-12 scale while leaving a genuine 1351.4999 alone.
 *
 * `Math.round` is half-UP for positives, which is what Postgres's `round()` does
 * for positive numerics. Every rate here (fee, commission, deposit) and every
 * amount is non-negative, so the two never diverge. Do not reuse this for a
 * negative value without checking that: `Math.round(-0.5)` is -0 while Postgres
 * gives -1, because JS rounds half toward +∞ and Postgres rounds half away from
 * zero.
 */
export const shareOfCents = (cents: number, rate: number): number => {
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return 0;
  return Math.round(Number((Math.round(cents) * r).toFixed(6)));
};

/**
 * The service fee on `amount` at `rate`, in dollars.
 *
 * This is the figure Stripe is charged and the figure `jobs.client_fee` stores,
 * so it is the one number on the platform that four surfaces have to agree on.
 */
export const feeOn = (amount: unknown, rate: unknown): number =>
  fromCents(shareOfCents(toCents(amount), Number(rate)));

/**
 * `amount + feeOn(amount, rate)` — the total, as the SUM OF ITS BREAKDOWN.
 *
 * Deliberately not `amount * (1 + rate)`. The two are equal in exact decimal
 * arithmetic for a 2dp amount, but only the sum is guaranteed to equal the two
 * lines a client reads above it. Owner's decision on the quote breakdown was
 * "breakdown sum wins"; this is that rule applied to the fee.
 */
export const totalWith = (amount: unknown, rate: unknown): number => {
  const a = toCents(amount);
  return fromCents(a + shareOfCents(a, Number(rate)));
};

/**
 * A share of an amount — a deposit, a commission — in dollars.
 *
 * Same arithmetic as `feeOn`; a separate name because the caller's intent is
 * different and `feeOn` is about the client's 3% specifically. Both of this
 * one's live rates (0.07, 0.40) were already exact under the old `r2`, so this
 * exists to stop the next share that isn't.
 */
export const shareOf = (amount: unknown, rate: unknown): number =>
  fromCents(shareOfCents(toCents(amount), Number(rate)));

/**
 * The fee rate actually in force on a job, derived from what was charged.
 *
 * ⚠️ ROUNDED TO 2DP, AND THAT IS NOT A SIMPLIFICATION — IT IS MATCHING THE
 * SERVER. `adjust-payment` (the function that applies an approved price change)
 * and `price_preview` (the RPC that previews one) both derive the agreed rate as
 * `round(client_fee / amount, 2)`. `priceChangeMath` used the raw quotient, and
 * on a $450.50 job charged a $13.52 fee that quotient is 0.03001110, not 0.03 —
 * so a new price of $500 previewed a $15.01 fee in the browser against the
 * $15.00 the server would charge. The browser was the only one of the three not
 * rounding, and the one that charges wins.
 *
 * `fallback` is for a job with no `client_fee` yet (never charged), where there
 * is no agreed rate to recover and the live platform rate is the best answer.
 * A waived fee is rate 0 and must stay 0.
 */
export const agreedRate = (clientFee: unknown, amount: unknown, fallback: number): number => {
  const fee = Number(clientFee);
  const amt = Number(amount);
  if (!Number.isFinite(fee) || !Number.isFinite(amt) || amt <= 0) return Number(fallback) || 0;
  return Math.round((fee / amt) * 100) / 100;
};
