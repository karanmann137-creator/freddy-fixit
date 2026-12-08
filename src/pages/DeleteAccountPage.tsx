import { PageTitle } from "../components/ui";

// The PUBLIC "how to delete your account" page, at /delete-account.
//
// WHY A PAGE AND NOT JUST THE BUTTON. The button already exists and has for
// months — `src/components/DeleteAccount.tsx`, mounted in SettingsModal and on
// the contractor profile tab, calling the `delete-account` edge function. What
// did not exist is a page a person can reach WITHOUT SIGNING IN. Both app
// stores require the deletion route to be documented at a URL they can open
// themselves during review, and Apple rejects a listing whose only account-
// deletion path is behind a login wall. So this page is a store requirement
// first and a customer courtesy second.
//
// ⚠️ IT DESCRIBES THE EDGE FUNCTION, SO THE TWO DRIFT TOGETHER OR NOT AT ALL.
// Every claim below is a claim about `supabase/functions/delete-account/
// index.ts` — which rows go, which are nulled, which buckets are swept, and the
// one condition that refuses (a job still under way). If that function changes,
// this page is part of the change. A deletion page that overstates what is
// removed is worse than no page: it is a promise in writing that the code does
// not keep.
//
// Retention periods are deliberately NOT restated here — they live in Privacy
// Policy §8, which is the one place they are maintained, and a second copy of a
// number like "3 years" is a copy that goes stale silently.
// The two repeated rhythms, hoisted so there is one copy of each rather than
// one per section, and spelled in --ff-s* rather than in rem. The scale is in
// px while call sites are in rem against --ff-font-scale 1.1, so a round rem
// value (the "2.5rem" the older legal pages use) lands at 44px — off the 4px
// grid, and off it by a different amount than the heading gap beside it. The
// Law of Proximity is about the RELATIONSHIP between the two numbers, so both
// have to be on the grid for either to mean anything. 48px for the title gap
// is deliberate: there is no s12 token, and `calc` on the grid beats a literal
// off it.
const SECTION: React.CSSProperties = { marginBottom: "var(--ff-s10)" };
const H2: React.CSSProperties = { fontSize: "1.4rem", marginBottom: "var(--ff-s3)" };

export default function DeleteAccountPage() {
  return (
    <div style={{ fontFamily:"'DM Sans',sans-serif", background:"var(--ff-bg)", color:"var(--ff-text)", minHeight:"100vh", padding:"6rem clamp(1rem, 4vw, 1.5rem) 4rem" }}>
      <link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:wght@300;400;500;600&display=swap" rel="stylesheet" />
      <style>{"h1,h2{font-family:var(--ff-font-display);font-weight:var(--ff-display-wght);letter-spacing:-.015em} h3{font-family:'Bebas Neue',sans-serif;letter-spacing:.06em} h2{color:var(--ff-c10)} h3{color:var(--ff-text);font-size:1.05rem;margin-top:1.4rem;margin-bottom:.4rem} p,li{line-height:1.8;color:rgba(var(--ff-muted), .85);font-weight:300} strong{color:var(--ff-text);font-weight:500} a{color:var(--ff-c10)} ul,ol{padding-left:1.5rem;margin:.5rem 0} li{margin:.3rem 0}"}</style>
      {/* --ffu-ptitle-w tracks this column, not the sheet's 860px default. */}
      <div style={{ maxWidth:"800px", margin:"0 auto", ["--ffu-ptitle-w" as any]:"800px" }}>

        <PageTitle title="Delete Your Account" compact="Delete Account" style={{ marginBottom:"calc(var(--ff-s10) + var(--ff-s2))" }}>
          <p style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .4)", margin:0, textTransform:"uppercase", letterSpacing:".1em" }}>Freddy FixIt Contractors Inc.</p>
        </PageTitle>

        <section style={SECTION}>
          <h2 style={H2}>1. Delete It Yourself, in Two Taps</h2>
          <p>You do not need to email anyone or wait for us. The control is in your own account, and it works the same way in the app and on the website.</p>
          <ul>
            <li><strong>In the Freddy Fix It app:</strong> open the menu, choose <strong>Settings</strong>, scroll to <strong>Delete account</strong>, and confirm.</li>
            <li><strong>On the website:</strong> sign in at <a href="/login">freddyfixit.ca/login</a>, open <strong>Settings</strong> from your dashboard, scroll to <strong>Delete account</strong>, and confirm. Service professionals will also find it at the bottom of the <strong>Profile</strong> tab.</li>
          </ul>
          <p>Deletion happens immediately when you confirm. There is no cooling-off period and no way for us to undo it, so please read section 2 first.</p>
        </section>

        <section style={SECTION}>
          <h2 style={H2}>2. What Is Removed</h2>
          <p>Confirming deletion removes, permanently:</p>
          <ul>
            <li>your <strong>login</strong> — you will not be able to sign in again, with a password or with Google or Apple;</li>
            <li>your <strong>profile</strong>: name, email address, phone number and role;</li>
            <li>your <strong>job requests</strong> and the estimates attached to them;</li>
            <li>the <strong>messages you sent</strong> in job chats;</li>
            <li>your <strong>notifications</strong> and, for a service professional, your <strong>service-professional profile, estimates, portfolio and the reviews written about you</strong>;</li>
            <li>the <strong>photos you uploaded</strong> — problem photos, completion photos and portfolio photos.</li>
          </ul>
        </section>

        <section style={SECTION}>
          <h2 style={H2}>3. What Stays, and Why</h2>
          <p>Two things survive deletion, and we would rather say so plainly than have you find out later.</p>
          <ul>
            <li><strong>Finished jobs stay as anonymous records.</strong> A completed job is a financial record of money that moved between two independent businesses, so the job itself is kept — but your name is detached from it. The other side of that job keeps their own record of it, as you would expect of any invoice.</li>
            <li><strong>Payment and tax records stay as long as the law requires.</strong> Deleting your account does not shorten a retention period we are obliged to observe. The schedule is set out in <a href="/privacy-policy">Privacy Policy &sect;8</a>, which is the only place we maintain those periods.</li>
          </ul>
          <p>If you are a service professional whose reviews averaged poorly, we also keep a <strong>one-way fingerprint</strong> — not your details, but an irreversible hash of them — so that the same person signing up again can be flagged for a human to look at. It cannot be read back into a name, an email address or a phone number, and it holds nothing else.</p>
        </section>

        <section style={SECTION}>
          <h2 style={H2}>4. One Thing Will Stop It</h2>
          <p>If you have a <strong>job still under way</strong> — booked, scheduled, in progress, or waiting for you to confirm it is finished — deletion is refused and the screen tells you so. That guard exists because someone on the other side of that job is either expecting work or expecting to be paid for it, and deleting an account mid-job would leave them with no one to deal with.</p>
          <p>Finish or cancel the job and the deletion goes through. If a job looks stuck and you cannot clear it, email <a href="mailto:hello@freddyfixit.ca">hello@freddyfixit.ca</a> and we will sort it out with you.</p>
        </section>

        <section style={SECTION}>
          <h2 style={H2}>5. If You Cannot Sign In</h2>
          <p>Email <a href="mailto:hello@freddyfixit.ca">hello@freddyfixit.ca</a> from the address on the account and ask us to delete it. We will confirm your identity before we touch anything, and we aim to complete the deletion within <strong>30 days</strong> of a verified request. We will email you when it is done.</p>
          <p>If you cannot reach your old email address either, write to us anyway and tell us what you can — we will ask you for whatever we need to be confident the account is yours. We will not delete an account on an unverified request, because doing so on someone else's word is its own kind of harm.</p>
        </section>

        <section style={SECTION}>
          <h2 style={H2}>6. Contact</h2>
          <p>
            <strong>Freddy FixIt Contractors Inc.</strong><br />
            20 Whiteram Mews NE<br />
            Calgary, AB &nbsp;T1Y 5W5<br />
            <a href="mailto:hello@freddyfixit.ca">hello@freddyfixit.ca</a> &nbsp;&middot;&nbsp; in-app help chat
          </p>
        </section>

        <div style={{ borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", paddingTop:"var(--ff-s8)", marginTop:"var(--ff-s8)", textAlign:"center" }}>
          <p style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .3)" }}>
            &copy; {new Date().getFullYear()} Freddy FixIt Contractors Inc. &nbsp;&middot;&nbsp;
            <a href="/support" style={{ color:"rgba(var(--ff-muted), .4)" }}>Support</a> &nbsp;&middot;&nbsp;
            <a href="/privacy-policy" style={{ color:"rgba(var(--ff-muted), .4)" }}>Privacy Policy</a> &nbsp;&middot;&nbsp;
            <a href="/user-agreement" style={{ color:"rgba(var(--ff-muted), .4)" }}>User Agreement</a>
          </p>
        </div>
      </div>
    </div>
  );
}
