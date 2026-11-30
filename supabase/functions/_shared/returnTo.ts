// ─────────────────────────────────────────────────────────────────────────────
// supabase/functions/_shared/returnTo.ts — where Stripe sends someone BACK to.
//
// The mobile app opens the same Checkout Session and the same Connect
// AccountLink the website does. The only thing that differs is the redirect
// target, so the request body carries an enum — "web" | "app" — and this module
// turns it into the pair of URLs Stripe wants. Nothing else about the charge
// changes: same amounts, same fee, same line items, same expiry, same webhook.
//
// ⚠️ IT IS AN ENUM AND NEVER A URL, AND THAT IS THE WHOLE SECURITY PROPERTY.
// A `success_url` taken from the request body would be an open redirect signed
// by our own Stripe account: `verify_jwt=true` is not authentication (the anon
// key ships in the public JS bundle), so anyone at all could point a genuine
// Freddy Fix It Checkout page at a site of their choosing and the address bar
// would say stripe.com the whole way. The ONLY caller-supplied thing that
// reaches a URL here is the enum, compared with `===`. Everything else is a
// value we looked up ourselves, and it goes through URLSearchParams rather than
// string interpolation.
//
// ⚠️ AN UNKNOWN VALUE IS THE WEBSITE, NOT AN ERROR. A redirect target is not
// worth refusing a charge over, and a 400 here would mean a new app version
// could break payment for everyone on the old one. `"app"` or nothing.
//
// ⚠️ THE WEB URLS BELOW ARE A ROUTE THAT EXISTS, AND SO ARE THE APP ONES. The
// site's 404 is `<Redirect to="/" />`, so a redirect target that is not a real
// route does not 404 — it lands the client on the marketing homepage with no
// confirmation and no reason to believe their payment worked. That is not
// hypothetical: these functions used to point at `/client`, which was never a
// route, and that is why the comments at each call site name it. `/app/return/*`
// is served by src/pages/AppReturn.tsx (route in src/App.tsx) for exactly this
// reason — the app normally intercepts the URL as a universal link and the web
// page is never seen, but on a desktop browser or a phone with no app installed
// it is the only thing standing between a paying client and the front page.
// ─────────────────────────────────────────────────────────────────────────────

/** "web" = finish in the browser. "app" = hand back to the mobile app. */
export type ReturnTo = "web" | "app";

// ONE copy of the site origin for the whole redirect path. It used to be a
// `const SITE` in each of the five charging/onboarding functions.
const SITE = "https://freddyfixit.ca";

/**
 * Reads the `return` field off an already-parsed request body.
 * Anything that is not exactly the string "app" is "web" — including a missing
 * body, a null body, a number, or a URL someone tried to smuggle in.
 */
export function returnTo(body: unknown): ReturnTo {
  return (body as { return?: unknown } | null | undefined)?.return === "app" ? "app" : "web";
}

/**
 * success_url / cancel_url for a Checkout Session.
 * `params` is what the destination needs in order to show the right thing —
 * `{ job: <uuid> }` for a job charge, `{ tab: "recurring" }` for a prepay pool.
 * The web keys stay `payment=success|cancelled` because ClientDashboard already
 * reads exactly that; the app gets `status=` on its own route.
 */
export function payUrls(to: ReturnTo, params: Record<string, string>): { success_url: string; cancel_url: string } {
  const base = to === "app" ? `${SITE}/app/return/payment` : `${SITE}/client-dashboard`;
  const url = (outcome: "success" | "cancelled") => {
    const q = new URLSearchParams(to === "app" ? { status: outcome } : { payment: outcome });
    for (const [k, v] of Object.entries(params)) q.set(k, v);
    return `${base}?${q.toString()}`;
  };
  return { success_url: url("success"), cancel_url: url("cancelled") };
}

/**
 * refresh_url / return_url for a Connect AccountLink. Both keep the `stripe=`
 * key the contractor dashboard already reads, so one reader serves both ends.
 * Neither is proof of anything: `refresh-connect-status` and
 * `contractors.stripe_payouts_enabled` are what say whether payouts are on.
 */
export function connectUrls(to: ReturnTo): { refresh_url: string; return_url: string } {
  const base = to === "app" ? `${SITE}/app/return/connect` : `${SITE}/contractor-dashboard`;
  return { refresh_url: `${base}?stripe=refresh`, return_url: `${base}?stripe=connected` };
}
