import { PageTitle } from "../components/ui";

// The PUBLIC support page, at /support.
//
// WHY IT EXISTS. Both app stores require a Support URL on the listing, and it
// must be reachable WITHOUT SIGNING IN — a reviewer opens it cold, from a
// browser, with no account. The in-app help chat cannot be that URL for the
// same reason the Settings deletion button could not be the deletion URL: it is
// behind a login wall. So this page is the one place that states, in public,
// every way to reach a human and what happens after you do.
//
// It is deliberately a STATIC page with no form. A contact form here would be a
// fourth inbox to watch on a platform where messages already arrive by chat,
// email and phone, and an unwatched form is worse than no form — it accepts a
// message, says thank you, and loses it. "Simple beats complete": the channels
// below all already exist and are already read.
//
// The response windows are the only promises on this page. Keep them loose
// enough to hold on a bad week; a support page that misses its own stated
// timeline teaches people not to believe the rest of it.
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

export default function Support() {
  return (
    <div style={{ fontFamily:"'DM Sans',sans-serif", background:"var(--ff-bg)", color:"var(--ff-text)", minHeight:"100vh", padding:"6rem clamp(1rem, 4vw, 1.5rem) 4rem" }}>
      <link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:wght@300;400;500;600&display=swap" rel="stylesheet" />
      <style>{"h1,h2{font-family:var(--ff-font-display);font-weight:var(--ff-display-wght);letter-spacing:-.015em} h3{font-family:'Bebas Neue',sans-serif;letter-spacing:.06em} h2{color:var(--ff-c10)} h3{color:var(--ff-text);font-size:1.05rem;margin-top:1.4rem;margin-bottom:.4rem} p,li{line-height:1.8;color:rgba(var(--ff-muted), .85);font-weight:300} strong{color:var(--ff-text);font-weight:500} a{color:var(--ff-c10)} ul,ol{padding-left:1.5rem;margin:.5rem 0} li{margin:.3rem 0}"}</style>
      {/* --ffu-ptitle-w tracks this column, not the sheet's 860px default. */}
      <div style={{ maxWidth:"800px", margin:"0 auto", ["--ffu-ptitle-w" as any]:"800px" }}>

        <PageTitle title="Support" style={{ marginBottom:"calc(var(--ff-s10) + var(--ff-s2))" }}>
          <p style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .4)", margin:0, textTransform:"uppercase", letterSpacing:".1em" }}>Calgary, Alberta &nbsp;&middot;&nbsp; Freddy FixIt Contractors Inc.</p>
        </PageTitle>

        <section style={SECTION}>
          <h2 style={H2}>1. How to Reach Us</h2>
          <p>A real person reads every one of these. You do not need an account to use any of them.</p>
          <ul>
            <li><strong>Email &mdash;</strong> <a href="mailto:hello@freddyfixit.ca">hello@freddyfixit.ca</a>. Best for anything with detail: a job that went wrong, a payment question, a privacy request. We reply within <strong>one business day</strong>.</li>
            <li><strong>Phone &mdash;</strong> <a href="tel:+18255618331">(825) 561-8331</a>, Monday to Saturday, 8am&ndash;6pm Mountain Time. Leave a message outside those hours and we will call back the next business day.</li>
            <li><strong>In-app help chat &mdash;</strong> the chat bubble in the bottom corner of the app and the website, once you are signed in. Fastest route if you are in the middle of a job.</li>
          </ul>
          <p>If a job is <strong>under way right now</strong> and something has gone wrong on site, call. Email is the wrong channel for anything urgent.</p>
        </section>

        <section style={SECTION}>
          <h2 style={H2}>2. Things You Can Fix Faster Than We Can</h2>

          <h3>The app or site is behaving oddly</h3>
          <p>If a screen looks stale or an action will not go through, <strong>refresh first</strong> &mdash; pull down to refresh in the app, or press Cmd+Shift+R (Ctrl+Shift+R on Windows) in a browser. A tab left open across an update is the single most common cause, and a refresh clears it.</p>

          <h3>You cannot sign in</h3>
          <p>Use <strong>Forgot password</strong> on the <a href="/login">sign-in screen</a>. If the reset email does not arrive within a few minutes, check your spam folder for mail from <strong>noreply@freddyfixit.ca</strong>, then email us. If you originally signed up with Google or Apple, use that same button rather than a password &mdash; one email address holds one account here, and the account remembers how it was created.</p>

          <h3>You want to delete your account</h3>
          <p>You can do it yourself, in Settings, without asking us. The full explanation of what is removed and what is kept is on the <a href="/delete-account">Delete Your Account</a> page.</p>

          <h3>You have not had any estimates yet</h3>
          <p>Estimates arrive as the service professionals we notified get a chance to look. If a day has passed with nothing, email us the job and we will widen who sees it &mdash; usually it means your trade needs more coverage in your part of the city, which is a problem on our side, not yours.</p>
        </section>

        <section style={SECTION}>
          <h2 style={H2}>3. Money, Jobs and Complaints</h2>
          <p>Payments are held securely and released when a job is confirmed finished. If you believe you were charged incorrectly, or a job was not completed as agreed, email <a href="mailto:hello@freddyfixit.ca">hello@freddyfixit.ca</a> with the job and what happened &mdash; do not start a chargeback with your bank first, because that freezes our ability to put it right.</p>
          <p>Homeowners: the claims process, what is eligible and the 14-day reporting window are set out in the <a href="/homeowner-protection-promise">Homeowner Protection Promise</a>.</p>
          <p>Service professionals: for questions about payouts, verification documents or your profile, email us and say which it is in the subject line.</p>
        </section>

        <section style={SECTION}>
          <h2 style={H2}>4. Privacy and Your Data</h2>
          <p>To ask what we hold about you, correct it, or have it erased, email <a href="mailto:hello@freddyfixit.ca">hello@freddyfixit.ca</a>. We confirm your identity first and aim to answer within <strong>30 days</strong>. What we keep and for how long is in <a href="/privacy-policy">Privacy Policy &sect;8</a>.</p>
        </section>

        <section style={SECTION}>
          <h2 style={H2}>5. Safety</h2>
          <p>If you feel unsafe, or there is a fire, gas leak, flood or medical emergency, <strong>call 911 first</strong>. Tell us afterwards &mdash; we need to know, but we are not an emergency service and nobody should wait on us.</p>
          <p>To report another user&rsquo;s behaviour, use the report option in the job chat if you can reach it, or email us. We read every report.</p>
        </section>

        <section style={SECTION}>
          <h2 style={H2}>6. Who We Are</h2>
          <p>
            <strong>Freddy FixIt Contractors Inc.</strong><br />
            20 Whiteram Mews NE<br />
            Calgary, AB &nbsp;T1Y 5W5<br />
            <a href="mailto:hello@freddyfixit.ca">hello@freddyfixit.ca</a> &nbsp;&middot;&nbsp; <a href="tel:+18255618331">(825) 561-8331</a>
          </p>
        </section>

        <div style={{ borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", paddingTop:"var(--ff-s8)", marginTop:"var(--ff-s8)", textAlign:"center" }}>
          <p style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .3)" }}>
            &copy; {new Date().getFullYear()} Freddy FixIt Contractors Inc. &nbsp;&middot;&nbsp;
            <a href="/delete-account" style={{ color:"rgba(var(--ff-muted), .4)" }}>Delete Your Account</a> &nbsp;&middot;&nbsp;
            <a href="/privacy-policy" style={{ color:"rgba(var(--ff-muted), .4)" }}>Privacy Policy</a> &nbsp;&middot;&nbsp;
            <a href="/user-agreement" style={{ color:"rgba(var(--ff-muted), .4)" }}>User Agreement</a>
          </p>
        </div>
      </div>
    </div>
  );
}
