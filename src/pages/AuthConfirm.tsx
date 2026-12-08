import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { supabase } from "@/lib/supabase";
import { isTransientAuthError } from "@/lib/authRead";
import DeadEnd from "@/components/ui/DeadEnd";

// ─────────────────────────────────────────────────────────────────────────────
// /auth/confirm — the landing page for an emailed confirmation link, ON OUR OWN
// DOMAIN, and the one place a one-time email token is spent.
//
// ⚠️ WHY THIS EXISTS WHEN /auth/callback ALREADY FINISHES A SIGN-IN. The link
// Supabase puts in a confirmation email points at
// `<project>.supabase.co/auth/v1/verify?token=…&redirect_to=…`, which 302s to
// our domain. Two things follow from that, and both are the whole reason for
// this file:
//
//   1. A UNIVERSAL LINK DOES NOT FIRE ON A CROSS-DOMAIN REDIRECT. iOS and
//      Android only hand a URL to an installed app when the user TAPS a link on
//      a claimed domain — not when a server redirects them to one. So however
//      the app is configured, a tap on today's confirmation email opens a
//      browser and stays there. The fix is not an app setting; it is that the
//      link in the email has to be ours in the first place, which is this path
//      with `token_hash` on it (Supabase email template: `{{ .TokenHash }}`).
//   2. The default flow is PKCE, so the redirect lands with `?code=` and the
//      verifier that redeems it sits in the localStorage OF THE BROWSER THAT
//      SIGNED UP. Sign up on your phone, open the email on your laptop, and the
//      confirmation fails with nothing to do about it. `verifyOtp({token_hash})`
//      carries its own proof and needs no verifier, so it works on any device —
//      a customer-side fix that stands on its own, app or no app.
//
// ⚠️ IT IS DELIBERATELY A SECOND PATH, NOT A RENAME OF /auth/callback, AND THE
// SPLIT IS LOAD-BEARING. /auth/callback is also the OAuth redirect target, and
// an OAuth round-trip finished in the phone's browser carries a PKCE verifier
// that only that browser holds. If the app claimed /auth/callback, the OS would
// pull that redirect out of the browser and into an app that cannot complete
// it. So: /auth/confirm is app-claimable, /auth/callback must NEVER be.
//
// WHAT IT DOES NOT DO: decide anything about who the person is. Spending the
// token is all that happens here; the profile row, the role clamp, the terms
// redemption, the two-step factor and the new-account chooser are all
// /auth/callback's job and are not repeated — one copy, per CLAUDE.md. This
// page verifies, then hands over.
//
// BACKWARD COMPATIBLE ON PURPOSE: with no `token_hash` it forwards to
// /auth/callback with the query string intact, so an old-style link (or the
// Supabase template before the owner updates it) behaves exactly as it does
// today. Nothing about this page needs the template change to be safe; the
// template change is what makes it useful.
// ─────────────────────────────────────────────────────────────────────────────

// The email OTP types Supabase can put in a link. `EmailOtpType` in auth-js is
// widened with `(string & {})`, so it accepts ANY string and typecheck would
// never catch a typo'd or hostile `type=` — which makes this runtime list the
// only real guard, not a belt-and-braces one.
const EMAIL_OTP_TYPES = ["signup", "invite", "magiclink", "recovery", "email_change", "email"] as const;
type EmailOtp = (typeof EMAIL_OTP_TYPES)[number];

const isEmailOtp = (t: string | null): t is EmailOtp =>
  !!t && (EMAIL_OTP_TYPES as readonly string[]).includes(t);

export default function AuthConfirm() {
  const [, setLocation] = useLocation();
  // "working" is the only state anyone should normally see, and only for as
  // long as one network call takes.
  //
  // An unreadable `type=` is settled IN THE INITIALISER rather than in the
  // effect, because it is a fact the very first render already has: the query
  // string does not change. Deciding it in an effect instead would commit one
  // frame of "Confirming your link…" before the refusal — a flash of the wrong
  // screen, and the cascading render `react-hooks/set-state-in-effect` flags.
  const [phase, setPhase] = useState<"working" | "expired" | "unknown" | "changed">(() => {
    const q = new URLSearchParams(window.location.search);
    return q.get("token_hash") && !isEmailOtp(q.get("type")) ? "unknown" : "working";
  });
  // A LATCH, NOT STATE. `verifyOtp` spends a ONE-TIME token: the second call
  // with the same hash fails with "expired or invalid", so a double-invoked
  // effect would report a perfectly good confirmation as a dead link. React's
  // StrictMode double-invokes every effect in dev (main.tsx wraps the tree), so
  // this is not a hypothetical — without the latch the dev experience of a
  // successful confirm IS the failure screen. Written and read inside the
  // effect, which is legal for `react-hooks/refs`.
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    const q = new URLSearchParams(window.location.search);
    const tokenHash = q.get("token_hash");
    const type = q.get("type");

    // Where to send someone once the token is spent. `role` is forwarded
    // untouched because it is the INTENT OF THE PAGE THEY SIGNED UP ON and
    // /auth/callback is the thing that clamps it against the role the account
    // actually holds — re-deciding that here would be a second copy of a rule
    // that has already been got wrong once (the 2026-11-09 asymmetric clamp).
    const onward = () => {
      const role = q.get("role");
      setLocation(`/auth/callback${role ? `?role=${encodeURIComponent(role)}` : ""}`);
    };

    // No token_hash: an old-style link, where Supabase has already put a
    // session in the URL hash (or a `?code=` for the client to exchange) and
    // /auth/callback's own poll is what waits for it. Forward the query string
    // verbatim rather than rebuilding it — `?code=` must survive.
    if (!tokenHash) {
      const qs = window.location.search;
      setLocation(`/auth/callback${qs}`);
      return;
    }

    // A link with a hash but no type we recognise: already settled by the
    // initialiser above, so this is the TYPE NARROWING, not a second decision
    // about what to show. Keeping it as a real runtime check matters — auth-js
    // widens EmailOtpType with `(string & {})`, so a cast would let any string
    // reach verifyOtp with typecheck entirely happy.
    if (!isEmailOtp(type)) return;

    // ⚠️ A REQUEST THAT NEVER SETTLES IS THE ENDLESS SPINNER, which is the
    // failure this codebase keeps rediscovering. `verifyOtp` has no timeout of
    // its own, so a dead connection leaves "Confirming your link…" on screen
    // with no way forward and nothing to read. Ten seconds, then the same
    // not-spent dead end a network error gets — identical wording, because from
    // the person's side it is the identical situation.
    let settled = false;
    const t = setTimeout(() => { if (!settled) setPhase("unknown"); }, 10000);

    void (async () => {
      const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
      settled = true;
      clearTimeout(t);

      if (error) {
        // Same split as readAuthUser(): the connection, not the credential.
        // A transient failure gets a Refresh that can actually work, because
        // the token has NOT been spent — the request never reached Supabase.
        // An expired or already-used token is settled, and telling someone to
        // refresh there sends them round a loop that can only ever fail.
        setPhase(isTransientAuthError(error) ? "unknown" : "expired");
        return;
      }

      // A recovery link means "let me set a new password", which is a form, not
      // a dashboard. RecoveryRedirect in App.tsx already routes the hash-style
      // version of this; sending it to the same place keeps the two shapes of
      // the same email arriving at the same screen.
      if (type === "recovery") { setLocation("/update-password"); return; }

      // An email change has no onward journey: the person is already signed in
      // somewhere and asked for a new address. Saying so and stopping is the
      // honest end of this link.
      if (type === "email_change") { setPhase("changed"); return; }

      onward();
    })();

    // No cleanup for `t` on purpose. The once-latch above means StrictMode's
    // setup/cleanup/setup rehearsal would clear the timer on the simulated
    // unmount and never re-arm it, quietly removing the safety net in dev; and
    // a setState after unmount is a no-op in React 18, so the orphan timer
    // costs nothing. Clearing it in the resolved path is where it matters.
  }, [setLocation]);

  // NOT a DeadEnd: this is the one branch that is genuinely still working, and
  // DeadEnd's contract is that it always offers a way out — which is a promise
  // you cannot keep while the answer is still in flight. The timeout above is
  // what guarantees this screen ends.
  if (phase === "working") {
    return (
      <div style={{ minHeight: "60vh", display: "flex", alignItems: "center", justifyContent: "center", padding: "2rem 1rem" }}>
        <p style={{ color: "rgba(var(--ff-muted), .7)", fontWeight: 300, textAlign: "center" }}>
          Confirming your link…
        </p>
      </div>
    );
  }

  if (phase === "changed") {
    return (
      <DeadEnd
        msg="Your email address is confirmed. You can sign in with it from now on."
        retryLabel="Go to sign in"
        onRetry={() => setLocation("/login")}
      />
    );
  }

  if (phase === "expired") {
    // Settled: this exact link will never work again. The way out is a NEW
    // link, which is a thing only /login can issue — so that is the door, and
    // it is stated as the remedy rather than offered as a consolation.
    return (
      <DeadEnd
        msg="This link has expired or has already been used. Confirmation links are good for a short while and only work once."
        retry={false}
        alt={
          <span>
            Sign in to get a fresh one:{" "}
            <a href="/login" style={{ color: "var(--ff-c10)" }}>freddyfixit.ca/login</a>
          </span>
        }
      />
    );
  }

  // "unknown" — either a link we can't read, or a network fault that means the
  // token is still unspent. Refresh is honest in the second case and harmless
  // in the first, and the alt covers the first.
  return (
    <DeadEnd
      msg="We couldn't confirm this link just now. Nothing has been lost — your link is still good if the connection was the problem."
      retryLabel="Try again"
      alt={
        <span>
          Still stuck? <a href="/login" style={{ color: "var(--ff-c10)" }}>Sign in</a> and we'll send a new link.
        </span>
      }
    />
  );
}
