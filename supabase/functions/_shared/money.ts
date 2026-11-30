// ─────────────────────────────────────────────────────────────────────────────
// supabase/functions/_shared/money.ts — cent arithmetic for the functions that
// actually charge a card. The Deno twin of `src/lib/money.ts`.
//
// WHY A SECOND COPY EXISTS AT ALL. Edge functions are Deno and deploy
// separately; they cannot import from `src/`. So the browser and the charge path
// each need their own module. ⚠️ CHANGE ONE, CHANGE BOTH — `src/lib/money.ts`
// names this file in its own header for the same reason. Two copies is the floor,
// not the target: before this file there were FOUR (`create-payment-intent`,
// `create-milestone-payment`, `adjust-payment`, `stripe-webhook` each carried
// their own `r2`), and they had already drifted apart from each other — see the
// two bugs below.
//
// WHY IT IS NOT A DB READ. `platform_fee_rate()` is read over the network because
// a RATE is policy and can move. The ARITHMETIC is not policy, and a network read
// inside the charge path is a blocked checkout waiting to happen — the same
// reasoning that keeps the `0.07`/`0.93` literals local in these functions rather
// than looking up `platform_commission_rate()` mid-charge.
//
// BUG 1 — THE FEE WAS COMPUTED IN FLOAT DOLLARS. `r2(amount * rate)` multiplies
// dollars as IEEE-754. `450.50 * 0.03` is 13.514999999999999, so `Math.round`
// floors the fee to $13.51 where Postgres's exact-decimal
// `round(450.50 * 0.03, 2)` gives $13.52 — and the browser, `price_preview` and
// the charge then quote three totals for one job. Swept across every cent from
// $0.01 to $50,000.00 (5,000,000 amounts): at 3% the old and new forms disagree
// on 9,899 of them. At 7% and 40% they are BIT-IDENTICAL (0 disagreements), so
// converting those lines was provably free — which is why they were converted
// too, rather than left as a trap for the next reader to "fix" blind.
//
// BUG 2 — A COMMISSION MUST BE SUBTRACTED, NEVER RE-RATED. `stripe-webhook`
// computed the payout as `r2(amount * 0.93)` while its three siblings used
// `r2(amount - platformFee)`. Those two disagree on 50,000 of the same 5,000,000
// amounts — every half-dollar price. At $0.50 the fee rounds to $0.04, so the
// subtraction pays $0.46 and the 0.93 form pays $0.47, and the platform's books
// are a cent short. Only the subtraction guarantees `payout + platformFee` is
// exactly `amount`, so `payoutAfter()` below is the one way to compute it.
//
// THE FIX. Multiply INTEGER CENTS. An amount is exact as an integer number of
// cents, so the only lossy step is the rate multiplication, and doing that on the
// integer puts the half-cent exactly on `.5` where `Math.round` (half-up, like
// Postgres's `round()`) can see it.
//
// ⚠️ NOT SAFE FOR NEGATIVES. `Math.round(-0.5)` is `-0` in JS where Postgres
// `round(-0.5)` is `-1`. Every caller here charges or pays out a positive amount,
// so none is affected — but do not reuse this for a refund delta unchecked.
//
// MONEY: pure arithmetic. No reads, no writes, no network. It touches NONE of the
// four payout guards (`confirm_job_completion`, `auto_confirm_stale_jobs`,
// release-payment's `!fully_funded` 409, reconcile-payouts' `fully_funded`
// filter), and it cannot move `funded_amount` or authorise a transfer.
// `jobs.fully_funded` is a generated column with a one-cent tolerance built in
// (`funded_amount >= total_charged - 0.01`) and both of its inputs are written by
// the same function, so moving a fee by a cent cannot unfund a job.
// ─────────────────────────────────────────────────────────────────────────────

/** Dollars (or anything number-ish) to whole cents. Non-finite reads as 0. */
export const toCents = (n: unknown): number => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v * 100) : 0;
};

/** Whole cents back to dollars. */
export const fromCents = (cents: number): number => Math.round(cents) / 100;

/**
 * `rate` of `cents`, in whole cents, rounded half-up.
 *
 * The `.toFixed(6)` is LOAD-BEARING: `45050 * 0.03` is 1351.4999999999998 in
 * float, so rounding that product directly reproduces the very bug this file
 * exists to fix. Six places is far more than any rate needs and far fewer than
 * the noise. A zero or negative rate short-circuits to 0 (a waived fee).
 */
export const shareOfCents = (cents: number, rate: number): number => {
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return 0;
  return Math.round(Number((Math.round(cents) * r).toFixed(6)));
};

/** The service fee on `amount` at `rate`, in dollars. */
export const feeOn = (amount: unknown, rate: unknown): number =>
  fromCents(shareOfCents(toCents(amount), Number(rate)));

/**
 * `amount` plus its fee at `rate` — the SUM, never `amount * (1 + rate)`.
 *
 * The two are equal in exact decimal arithmetic but not in float, and the sum is
 * the only form guaranteed to equal the two lines the client reads above it
 * ("breakdown sum wins", owner's decision).
 */
export const totalWith = (amount: unknown, rate: unknown): number => {
  const a = toCents(amount);
  return fromCents(a + shareOfCents(a, Number(rate)));
};

/** Any share of `amount` — a deposit, a commission — in dollars. */
export const shareOf = (amount: unknown, rate: unknown): number =>
  fromCents(shareOfCents(toCents(amount), Number(rate)));

/**
 * What the contractor is paid: `amount` LESS the platform's commission.
 *
 * Subtraction, deliberately — see BUG 2 in the header. This is the only form in
 * which `payoutAfter(a, r) + shareOf(a, r)` is exactly `a`.
 */
export const payoutAfter = (amount: unknown, rate: unknown): number => {
  const a = toCents(amount);
  return fromCents(a - shareOfCents(a, Number(rate)));
};

/**
 * The fee rate a job was ACTUALLY charged at, recovered from its stored fee.
 *
 * ⚠️ ROUNDED TO 2dp, because `price_preview()` and `adjust-payment` both derive
 * it as `round(client_fee / amount, 2)` and every reader must land on one rate.
 * The raw quotient on a $450.50 job charged a $13.52 fee is 0.03001110, which
 * prices a $500 revision at $15.01 against the $15.00 the others compute.
 * `stripe-webhook` was using the raw quotient and was the last reader doing so.
 *
 * A fee of 0 recovers a rate of 0 — a waived fee must stay waived through a
 * price change. `fallback` is only for a job with no usable amount to divide by.
 */
export const agreedRate = (clientFee: unknown, amount: unknown, fallback: number): number => {
  const fee = Number(clientFee);
  const amt = Number(amount);
  if (!Number.isFinite(fee) || !Number.isFinite(amt) || amt <= 0) return Number(fallback) || 0;
  return Math.round((fee / amt) * 100) / 100;
};
