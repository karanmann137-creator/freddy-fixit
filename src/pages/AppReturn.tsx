import { useRoute, useLocation } from "wouter";
import DeadEnd from "@/components/ui/DeadEnd";

// ─────────────────────────────────────────────────────────────────────────────
// /app/return/:kind — the WEB page behind the mobile app's Stripe return URLs.
//
// The app opens the same Checkout Session and the same Connect AccountLink the
// website does; only the redirect target differs, and supabase/functions/
// _shared/returnTo.ts turns the request's `return: "app"` enum into these URLs.
// On a phone with the app installed, iOS/Android claim this URL as a universal
// link and this component NEVER RENDERS — the app intercepts it and shows its
// own screen.
//
// ⚠️ IT EXISTS FOR THE CASE WHERE THAT DOESN'T HAPPEN, WHICH IS NOT RARE.
// A desktop browser, a phone with no app installed, an email client that
// rewrites links, a Stripe Checkout opened in Safari and finished after the app
// was swiped away — every one of those lands here. The site's 404 is
// `<Redirect to="/" />`, so WITHOUT this route a paying client lands on the
// marketing homepage with no confirmation and no reason to believe their
// payment worked. That is not hypothetical: it is exactly what `/client` did
// before 2026 (see the comment at each Checkout call site). A route that
// exists is the whole feature.
//
// ⚠️ THIS PAGE NEVER ASSERTS THAT MONEY MOVED. `status=success` in the query
// string is Stripe saying the browser finished the checkout, not our webhook
// saying `funded_amount` went up — and `stripe=connected` is not
// `contractors.stripe_payouts_enabled`. Both are a redirect, and a redirect is
// never proof. So every branch says what we actually know and points at the
// dashboard, which reads the real columns. Saying "paid!" here would be the
// most expensive possible lie: the client stops checking.
// ─────────────────────────────────────────────────────────────────────────────

export default function AppReturn() {
  const [, params] = useRoute("/app/return/:kind");
  const [, setLocation] = useLocation();
  const kind = params?.kind ?? "";
  const q = new URLSearchParams(window.location.search);

  // One door per audience, named so the two branches below can't swap them.
  const toClient = () => setLocation("/client-dashboard");
  const toContractor = () => setLocation("/contractor-dashboard");

  // The app is the place they started, so it gets a mention on every branch it
  // makes sense on — but as the SECOND line, because someone reading this page
  // at all is someone for whom the app didn't take over.
  const backToApp = "Already in the Freddy Fix It app? You can close this tab.";

  if (kind === "payment") {
    const status = q.get("status");
    if (status === "cancelled") {
      return (
        <DeadEnd
          msg="Payment cancelled — nothing has been charged. The job is still there, and you can pay whenever you're ready."
          retryLabel="Open my dashboard"
          onRetry={toClient}
          alt={backToApp}
        />
      );
    }
    if (status === "success") {
      return (
        <DeadEnd
          msg="Thanks — your checkout finished. We're confirming the payment with Stripe now, and your dashboard will show the job as paid once that lands. It usually takes a few seconds."
          retryLabel="Open my dashboard"
          onRetry={toClient}
          alt={backToApp}
        />
      );
    }
    // Neither value. Could be a truncated link, a bookmark, or a browser that
    // dropped the query. We genuinely do not know, so we say so rather than
    // guessing — guessing "success" is a false receipt and guessing "cancelled"
    // sends someone to pay a second time.
    return (
      <DeadEnd
        msg="You're back from the payment page. We can't tell from this link whether the payment went through — open your dashboard, which shows what's actually been paid."
        retryLabel="Open my dashboard"
        onRetry={toClient}
        alt={backToApp}
      />
    );
  }

  if (kind === "connect") {
    // `stripe=refresh` is Stripe telling us the AccountLink expired before it
    // was finished — a normal outcome, not an error, and the remedy is to start
    // it again from the dashboard rather than to refresh this page.
    if (q.get("stripe") === "refresh") {
      return (
        <DeadEnd
          msg="That Stripe setup link expired before it was finished. Nothing is lost — start payout setup again from your dashboard."
          retryLabel="Open my dashboard"
          onRetry={toContractor}
          alt={backToApp}
        />
      );
    }
    return (
      <DeadEnd
        msg="You're back from Stripe. We're checking whether your payouts are switched on — your dashboard shows where that stands, and whether anything is still outstanding."
        retryLabel="Open my dashboard"
        onRetry={toContractor}
        alt={backToApp}
      />
    );
  }

  // An unrecognised kind is a SETTLED refusal: refreshing will produce the
  // identical nothing, so offering "Refresh" would be a lie that sends someone
  // round the loop by hand. retry={false} therefore requires an `alt`, and the
  // alt is the one link that always works.
  return (
    <DeadEnd
      msg="This link was meant to open the Freddy Fix It app, and we don't recognise where it was pointing."
      retry={false}
      alt={<a href="/" style={{ color: "var(--ff-c10)" }}>Go to freddyfixit.ca</a>}
    />
  );
}
