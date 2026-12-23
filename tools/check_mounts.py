#!/usr/bin/env python3
"""
Critical-mount guard -- the ONE copy of the invariant table.

WHY THIS FILE EXISTS (2026-11-04). The table below lived inside tools/ship.py,
where it was checked only for files that a given ship happened to touch. That is
the wrong trigger twice over:

  * A mount can be dropped by a route that isn't a ship -- a hand edit, a
    half-applied installer, a bad merge -- and ship.py would never look at the
    file again unless something else changed it.
  * The failure it exists to catch is SILENT. fa5e2b5 dropped the
    <ContractPanel/> mounts and, because the payment gate fails CLOSED, made
    every job on the platform unpayable with no error anywhere: the client
    simply had no surface on which to sign. Nothing in the product reported it.

So the table moved here, ship.py imports it, and CI runs this script on every
push with no regard for what changed. A guard that only fires when you remember
to look is not a guard.

The entries are deliberately COARSE -- a substring, not a parse. The question
being asked is "is this component still mounted at all", and a substring answers
that without pretending to understand JSX. A renamed component will trip this
and should: renaming a mount is exactly when you want to be asked.

Usage:  python3 tools/check_mounts.py        # exits 1 and prints every miss
"""

import os
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# ---------------------------------------------------------------------------
# A file may be edited freely, but if one of these strings stops appearing in
# it, something upstream deleted a mount and the tree is refused.
#
# Each entry is here because its absence is INVISIBLE AT RUNTIME -- the page
# still renders, the build still passes, and the capability is simply gone.
# That is the only test for membership. Do not add a mount whose absence throws.
# ---------------------------------------------------------------------------
INVARIANTS = {
    # The payment gate fails closed, so no ContractPanel means no job can ever
    # be paid for, with no error on any surface. This is the costliest entry.
    # 2026-11-08: <DashShell> is the ONLY thing that puts `ffdash` on the page,
    # and three rule blocks in ui/uiStyles.ts are scoped to it -- the button
    # press, the disabled state, and `.ff-pulse`. Swap it back for a plain
    # <div> and the page renders pixel-identical at rest while every attention
    # button silently stops ringing the control it names: focusJobAnchor()
    # still scrolls, ringAnchor() still sets the class, the class simply has no
    # animation attached. Nothing throws and nothing looks wrong on a Mac.
    #
    # This already happened once, in the other direction -- Admin was applying
    # `.ff-pulse` to elements that were outside any `.ffdash` wrapper -- which
    # is what Dash.tsx's docblock is warning about. Needled on all three pages
    # because the wrapper is per page; losing one loses one dashboard's worth
    # of feedback, which is the sort of thing only the owner would find.
    "src/pages/ClientDashboard.tsx": [
        "<ContractPanel", "<DashShell",
        # 2026-12-19: the two "we could not tell" branches on the earned tabs.
        # `visibleNav` now KEEPS My Pros / Recurring Plans in the nav when
        # `list_my_pros` or `list_my_recurring_plans` errored, because hiding a
        # tab on a failed read is the unreachable feature. That only helps if
        # the tab body says so -- drop these two branches and the tab opens
        # straight onto its empty state, telling a client with eight saved pros
        # and a live monthly plan that they have neither. Nothing throws, the
        # nav entry is still there, and the wrong fact is stated confidently.
        # MIN_COUNTS carries the count because the two are the same shape and a
        # plain `in` test passes while one of them is gone.
        "<DeadEnd",
        # 2026-11-07: the ONLY surface on the platform that can approve or
        # decline a pending price change. adjust-payment and
        # decline_price_change both need a real auth.uid(), so neither is
        # reachable from a SQL session, an email or an artifact. Drop these and
        # a held job with a pending change has no exit in ANY direction: the
        # client cannot approve, cannot decline, confirm_job_completion blocks,
        # auto_confirm_stale_jobs filters the job out, and run_reminders step 6
        # keeps mailing the client about a decision they have no button for.
        # Nothing throws, nothing renders red, and the pro never gets paid.
        "approvePriceChange",
        "declinePriceChange",
        # 2026-11-16: the terms gate on the payment path. Its absence is
        # invisible in the ordinary way -- the checkout still opens and the
        # money still moves, under terms this client never accepted. One of
        # three call sites; keep them in step with docs/legal.md.
        'ensureTermsAccepted("pay")',
        # 2026-11-17: the client's only route to a CREDIT NOTE -- the one
        # document that says money came back and why. Its absence is invisible
        # in the worst way: the refund itself still happened, the three columns
        # on `jobs` still hold the record, typecheck and the build are clean,
        # and the only symptom is a client with money back on their card and
        # nothing on paper accounting for it. There is no second surface: the
        # invoice points at this document by name, and a refund is exactly the
        # moment a client goes looking for paperwork.
        "openCreditNote(activeJob)",
        # 2026-11-19: the client's only route to a COMPLETION CERTIFICATE -- the
        # one document on the platform that is not about money, and the one a
        # client reaches for months later for an insurer, a landlord or a buyer.
        # Invisible in the usual way: the job stays complete, the photos stay in
        # storage, nothing throws. It is also the one printable whose absence
        # nobody would report quickly, because it is wanted rarely and urgently
        # -- the worst combination for a silently dropped mount.
        "openCompletionCert(activeJob)",
        # 2026-12-19: the client's ENTIRE navigation on a phone. The sidebar is
        # now rendered only when `!narrow`, so if this mount goes, a phone gets a
        # dashboard with no nav at all -- no Messages, no Account, no History, no
        # Settings, and no way to post a second request except the JobSwitcher
        # chip. Invisible in the usual way and then some: typecheck is clean (the
        # sidebar branch still compiles and still renders on the owner's
        # desktop), the build is clean, every RPC behind every tab still works,
        # and nobody on a Mac can see anything wrong. The one person who would
        # notice is a client on a phone, which is every client.
        #
        # This is also the first entry whose absence is invisible because of a
        # BREAKPOINT rather than a branch of state -- the two mounts are
        # mutually exclusive by viewport, so a half-dropped pair reads as working
        # on whichever half you happen to be looking at.
        "<DashboardBottomBar",
        # 2026-12-19: the predicate that decides WHOSE TURN IT IS, and the one
        # row flag the owner personally caught being wrong. The band at the top
        # of the Requests tab used to read `attnRows.length > 0`, which is the
        # DISMISSAL-filtered list, so one press of x on "3 pros have sent you an
        # estimate" dropped it through to its waiting branch and published
        # "OUT TO PROS" over a screen full of estimates waiting to be picked.
        #
        # Both halves are invisible in the purest form of the usual way: delete
        # `turn: true` from the bids row and nothing throws, the row still
        # renders, the estimates are still there, every RPC still works, and the
        # ONLY symptom is a headline telling a client the platform is waiting on
        # somebody else while the platform is waiting on them. Delete
        # `clientTurn` and typecheck DOES catch it (noUnusedLocals) -- it is
        # needled anyway because the dangerous edit is not deleting it, it is
        # someone "simplifying" the band back to a length test and leaving the
        # const read by the two switcher chips, which compiles clean and
        # resurrects the exact bug for the exact person who reported it.
        #
        # Needled as the CODE SHAPES, not as the bare name: `clientTurn` occurs
        # nine times in this file and three of those are prose explaining it, so
        # a needle on the name alone would be satisfied by the comments after
        # every real reader had drifted back to a length test. A needle a
        # comment can satisfy is not a needle. The chip form is MIN_COUNTS 2 --
        # the rail copy and the search copy, byte-identical, and losing one is
        # how a dot comes to read "turn" over a band that says WAITING ON.
        "state: clientTurn ?",
        '&& clientTurn) ? "turn" as const',
        'key: "bids", turn: true',
        # 2026-12-19: the gate that puts the state band and the attention card on
        # the Requests tab -- and ONLY the Requests tab. Two of the three are the
        # band's gate and the card's gate, and those two must stay identical: the
        # band renders attnRows[0] and the card renders .slice(1), so a tab that
        # shows one without the other publishes a decapitated list. The third is
        # the Requests tab body's own gate -- see the floor note at the bottom.
        #
        # It is needled for the direction that is INVISIBLE, which is not the one
        # the owner reported. He caught the band appearing where it shouldn't
        # ("the account tab still holds the top box"), and that direction is
        # self-reporting -- it is wrong on screen, in front of him. The silent
        # direction is the opposite: narrow or invert this test by one word and
        # the band, the hero, the job switcher, the "+ NEW" chip and the top two
        # attention rows all vanish from the ONE tab that is the dashboard's
        # front door. Typecheck is clean, the build is clean, <Pass> and
        # <JobSwitcher> are still mounted in the tree so their own needles still
        # match, and the symptom is a client who opens their dashboard, sees a
        # bare list, and has no route to post a second request.
        #
        # Deliberately the WHOLE expression including `&& (`, and MIN_COUNTS is
        # 3 rather than 2 because there turned out to be a THIRD: the Requests
        # tab body itself carries the same gate. Counting it is not sloppiness --
        # it fails the same way and worse. All three are checked as one floor, so
        # removing any single one refuses the tree.
        '{activeTab === "requests" && (',
        # 2026-11-29: the ONLY surface that can run a milestone job, needled on
        # all three dashboards because each role owns a different step of the one
        # flow -- contractor proposes, client approves the plan then funds and
        # releases each stage, admin oversees.
        #
        # Its absence is invisible in the ContractPanel way, reached through a
        # different door. Stage money deliberately never touches funded_amount,
        # so a milestone job is NEVER fully_funded and reconcile-payouts' job
        # sweep filters it out by construction -- the stage sweep is the only
        # thing that can pay it, and it only ever sees stages this panel created,
        # funded and marked complete. Drop the mount and a milestone job has no
        # route to propose, approve, fund, complete or release anything: the RPCs
        # still exist, the grants still hold, the 15-minute reconcile still runs
        # and finds nothing, typecheck and the build are clean, and the only
        # symptom is a big job sitting at 'proposed' forever with the contractor
        # unpaid and no error on any surface.
        "<MilestonePanel",
        # 2026-12-19: the button for the attention row the BAND promotes --
        # added with the contractor's twin, which is where the reasoning is
        # written out in full. Short version: <AttentionCard> renders
        # `attnRows.slice(1)`, so row 0 lives in exactly one place in the tree
        # and the hoist and the slice have to move together. Lose this and the
        # client keeps the headline (the pass still publishes `attnRows[0].hero`)
        # and loses the only control for it anywhere -- "Review & sign", "Pay
        # balance", "Pick your pro" -- with nothing thrown.
        "runAttn(attnRows[0])",
        # 2026-12-20: the three-state contract gate on the four payment buttons
        # (two deposit copies, two balance copies). The hide-until-needed rule
        # was applied to the highest-risk surface on the platform, so it is
        # needled in BOTH directions, which is unusual and deliberate.
        #
        # `payBlockedByContract` is the hide. Its absence shows a payment button
        # on a job whose agreement is genuinely unsigned -- not a charge (the
        # button stays `disabled` on `contractBlocked`, and the edge functions
        # fail closed with HTTP 428 regardless), but it is the dead control the
        # owner asked us to stop rendering, four times over on the one screen
        # where a greyed-out "Pay" is most alarming.
        #
        # `contractGateNote()` is the REASON. This is the half whose absence is
        # genuinely invisible and genuinely bad: drop it and the button is
        # hidden with nothing in its place, so the client sees a job, a price
        # and no way to pay -- the "we hid it and said nothing" state, which
        # reads as a broken checkout and generates the support call that the
        # three-state rule exists to prevent. The note is the entire difference
        # between "blocked and we know why" and a blank space.
        #
        # MIN_COUNTS carries 4 on each because the four copies are
        # byte-identical and a plain `in` test passes while three are gone.
        "payBlockedByContract",
        "contractGateNote()",
        # The DECLARATION, needled separately from its four uses, because the
        # dangerous edit here is not deleting it -- it is deleting the
        # `&& !contractCheckError` half. That reads like a simplification, it
        # typechecks, and it quietly converts a FAILED READ into a hidden
        # checkout: `contractBlocked` starts true and only clears on a positive
        # `contract_signed`, so a dropped network call would hide the pay button
        # from every client on the platform with no error on any surface. The
        # note would even still render, saying "we couldn't verify" -- with
        # nothing to press and no button coming back. That is the unreachable
        # checkout, which is the one thing the DeadEnd rule exists to forbid.
        "const payBlockedByContract = contractBlocked && !contractCheckError;",
        # 2026-12-23: the masked-call entry, needled on both dashboards. The
        # membership case is the strongest in this table since TrustNumbers,
        # because CallButton RENDERS NULL ON THREE OF ITS FOUR STATES BY DESIGN
        # -- no voice number on the platform, status not read yet, or canCall()
        # false for this job. So "no button here" is the correct and commonest
        # appearance, and a dropped mount is INDISTINGUISHABLE from the component
        # working exactly as specified. Nothing throws, the card still renders,
        # the Message button beside it still works, typecheck is clean.
        #
        # What makes it worth a needle rather than trust in the tree is WHAT the
        # absence restores. `chat_guard()` BLOCKS a phone number typed into chat,
        # because handing a number over is how a job leaves the platform -- and
        # before this button the pro at a locked gate had exactly two options,
        # break the rule or lose the afternoon. That is circumvention PRESSURE,
        # not a user-education problem. Deleting this mount does not remove a
        # convenience; it puts the pressure back, and the symptom surfaces as
        # tokenised chat messages weeks later rather than as a bug report.
        #
        # ⚠️ The needle is the JSX `<CallButton ` and not the bare name, per the
        # `clientTurn` lesson above: the long mount comment at each call site
        # spells "CallButton" in prose, so a needle on the name alone would be
        # satisfied by the comment left behind after the mount was deleted. A
        # needle a comment can satisfy is not a needle. Regression-tested in the
        # failing direction at both sites before it was added here.
        "<CallButton ",
    ],
    # 2026-11-19: the client's only route to a STATEMENT OF ACCOUNT -- a year of
    # spending on one page. MIN_COUNTS carries the count: it renders on BOTH
    # branches of this tab (the empty-history branch too, because a request can
    # be handed back while its paid job survives in the money record), and
    # losing one leaves the other passing a plain `in` test while the client
    # most likely to need the statement is the one who cannot reach it. The
    # asymmetric-sibling shape, pre-empted rather than suffered.
    "src/pages/client/ClientHistoryTab.tsx": ["{bookkeeping}"],
    "src/pages/ContractorDashboard.tsx": [
        "<ContractPanel", "STAGE_MATCH", "JobsCalendar", "<DashShell",
        # 2026-11-07: the pro's only undo for a price change they proposed
        # themselves. Without it the proposal sits 'pending' forever, the client
        # keeps getting nudged about a figure the pro no longer wants, and the
        # pro's only escape is to ask the client to "decline" them -- which
        # records the wrong thing. Invisible: the RPC, the grant and the banner
        # all keep existing.
        "withdrawPriceChange",
        # 2026-11-16: the terms gate on the bid path. See the ClientDashboard
        # entry above.
        'ensureTermsAccepted("bid")',
        # 2026-11-29: the pro's half of the milestone flow -- proposing the
        # stage plan and marking a stage complete. See the ClientDashboard
        # entry for why the absence is invisible.
        "<MilestonePanel",
        # 2026-12-22: "Collect payment now" -- the pro's only control for the
        # balance that is blocking their own payout. Textbook membership: the
        # surrounding `awaitingBalance(job)` card still renders, still names the
        # amount, still explains that the payout waits on it, and typecheck is
        # happy -- so the absence reads as the card the sentence has ALWAYS been,
        # not as a missing feature. Nobody looking at the screen can tell that a
        # button was meant to be there.
        #
        # Worse than a plain missing button, and this is the reason it is here
        # rather than in a doc: the ask is throttled on run_reminders() step 8's
        # own reminder_log key, so a pro with no button falls back to the 24h ->
        # 3d -> 7d cron ladder and the job sits for a day before anyone asks --
        # which is the exact pre-2026-12-22 behaviour this shipped to fix. A
        # regression that restores the old behaviour exactly is the hardest kind
        # to notice, because the platform looks like it is working.
        "<CollectPayment",
        # 2026-12-19: the contractor's ENTIRE navigation on a phone, the same
        # breakpoint-invisible shape as the client's entry above -- the sidebar
        # is rendered only when `!narrow`, so losing this leaves a phone with no
        # nav at all. Two things make it WORSE on this side than on the client's,
        # and both are reasons the needle is not redundant with that one:
        #
        #   1. Messages lives INSIDE the Account parent here, not top-level, so
        #      this mount is also the pro's only route to a client conversation
        #      on a phone. A pro who cannot answer a message loses the job.
        #   2. `<DashboardSkeleton bottomNav />` is in the loading branch of this
        #      same file. Drop the bar and the skeleton still reserves no rail,
        #      so the loading shell and the loaded page AGREE about a chrome
        #      neither of them has -- the shell stops being the tell.
        #
        # Deliberately the same needle string as the client's so a grep for
        # "<DashboardBottomBar" finds both call sites and this table's two
        # entries at once; the per-file dict is what keeps them independent.
        "<DashboardBottomBar",
        # 2026-12-19: the per-job unread chip on the COLLAPSED job row -- the
        # pro's only one-tap route to a waiting message now that ship 1 put the
        # Messages tab two taps deep under Account. Needled on its own label
        # rather than on `unreadFor(job.id) > 0`, which the in-card button also
        # spells, so losing the chip while keeping the button still fails.
        #
        # Textbook membership: nothing throws, the count is still correct, the
        # Messages tab still works, and the symptom is a pro who looks at a list
        # of five jobs, sees nothing, and doesn't answer a client for two days.
        # Invisible on a desktop in particular, where the sidebar still carries a
        # Messages entry with the same badge -- so the person most able to notice
        # is the one least affected.
        '"9+ new"',
        # 2026-12-19: the button for the attention row the BAND promotes.
        # <AttentionCard> below renders `shownAttn.slice(1)`, so row 0 exists in
        # exactly one place in the tree -- this block -- and the two have to
        # move together. Lose the button and the most urgent thing on the page
        # KEEPS its headline (the Pass still publishes `shownAttn[0].hero` and
        # its sentence) and loses its only control anywhere: the claim that
        # needs a reply, the agreement that has to go out, the photos that
        # unlock payment. Nothing throws, the list is still correct, the counts
        # are still right, and the page reads as though it were merely
        # informing you.
        #
        # Needled on the handler rather than on the "more below" span beside it,
        # which survives the button's deletion, or on `shownAttn[0]`, which the
        # hero and sub also spell -- the point is to fail when the CONTROL goes
        # while the headline stays, since that is the failure the pairing
        # creates.
        "shownAttn[0].onClick",
        # 2026-12-20: the gate that keeps the state band, the three setup
        # banners, the attention card and the job list on My Jobs -- and ONLY on
        # My Jobs. The client's twin above carries the long version of why this
        # is needled; the contractor's differs in two ways worth writing down.
        #
        # First, MIN_COUNTS is 4, not 3. There is a fourth gated region here
        # because the setup banners are their own fragment: payout setup,
        # profile gaps and the contractor guide are three full-width orange
        # boxes that STACK, and before this gate a brand-new pro met all three
        # above the fold of every tab, including Earnings.
        #
        # Second, the blast radius of inverting it is bigger. The band renders
        # `shownAttn[0]` and <AttentionCard> renders `.slice(1)`, so those two
        # gates are halves of ONE list and must stay identical -- a tab that
        # shows one without the other either repeats row 0 or decapitates the
        # list. Needled for the INVISIBLE direction: narrow or invert this and
        # the band, the hero, the pipeline strip's filter target, the switcher
        # and the top attention rows all vanish from the pro's front door while
        # <Pass>, <JobSwitcher> and <AttentionCard> stay mounted in the tree, so
        # their own needles still match, typecheck is clean and the build is
        # clean.
        #
        # ⚠️ Write it `activeTab === "jobs"`, never `activeTab !== "x"`. The
        # negated form silently adopts every tab added later, which is exactly
        # how the band came to sit on top of Earnings in the first place.
        '{activeTab === "jobs" && (',
        # 2026-12-20: the one table that names a pipeline stage. There were
        # THREE namings of these five states on this page -- a lowercase table
        # for the filter caption, inline strings on the strip chips, and the raw
        # database enum on the job card's pill -- so one job was "pending
        # confirmation" on its card and "Awaiting payment" on the chip that
        # filtered to it, and "assigned" stood for the two OPPOSITE turns the
        # strip correctly splits.
        #
        # Membership: its absence is invisible. Delete `jobStatusLabel` and the
        # obvious repair is to put `job.status.replace("_"," ")` back, which
        # typechecks, builds, renders, and quietly reintroduces the drift. Both
        # halves are needled because the table without the function is just the
        # chips again.
        "const STAGE_LABEL",
        "jobStatusLabel(job)",
        # 2026-12-23: the masked-call entry. Same needle, same reasoning as the
        # ClientDashboard twin above -- and THIS is the side the feature was
        # built for. The client ringing their pro is rarely urgent; the pro
        # standing at a locked gate with a client who isn't reading messages is
        # the entire reason this exists. Losing it here is the full regression
        # even if the client's mount survives.
        "<CallButton ",
    ],
    "src/pages/AdminDashboard.tsx": [
        "<ContractPanel", "<DashShell",
        # 2026-11-04: without this mount every admin_guard() RPC refuses with
        # "Verify your sign-in code first" and there is no surface anywhere in
        # the product that can request that code. The owner sat locked out of
        # his own dashboard, unable to approve a waiting contractor, with the
        # remedy named in an error message and reachable from nowhere.
        "<VerifyCodeModal",
        "offerVerify",
        # 2026-11-04, rewritten 2026-12-01: the Follow-ups tab is the ONLY
        # surface that can clear a finding off the nightly sweep's list.
        #
        # This replaces the three Agents-tab needles. The queue they guarded was
        # real but the tab it lived on was never read: fourteen findings were
        # raised, two were acted on, and ELEVEN expired untouched -- so the
        # queue was merged into Follow-ups, where the owner already goes to
        # chase people. The guard has to follow the surface, or it guards a tab
        # that no longer exists while the live one is unprotected.
        #
        # Both needles, because they fail in opposite directions: the nav entry
        # without the handler is a tab that lists findings it cannot clear, and
        # the handler without the nav entry is a tab that cannot be reached.
        # NEITHER THROWS. This is also precisely how the predecessor queue died
        # -- social_actions was correct, granted and gated, with working
        # propose/list/review RPCs, and no UI was ever built for them, so it sat
        # at 0 rows for months and read as dead code.
        #
        # Dropping either half here is worse than it looks, because the sweep is
        # the only standing watcher for a stranded request -- the defect that
        # accounted for five of the six requests that ever got an accepted bid.
        # A finding nobody can clear backs the list up until the real ones are
        # buried, and an unread list is indistinguishable from a quiet platform.
        'label: "Follow-ups"',
        'tab === "leads"',
        "const closeFollowup",
        # 2026-11-29: admin oversight of a milestone job -- the only place the
        # stage plan, its funding state and a frozen (disputed) stage can be
        # read at all. See the ClientDashboard entry for the failure shape.
        "<MilestonePanel",
        # 2026-12-07: the ONE place a reported photo is signed. The tabs hold no
        # state, so AdminFlaggedTab cannot sign for itself -- this call is the
        # whole supply. Drop it and every path stays `undefined` forever, which
        # the tab renders as a skeleton: a report row that loads, looks busy and
        # never resolves, on the one surface whose entire job is to show the
        # admin WHAT was sent. No error, no empty state, and the row is right
        # about everything except the evidence.
        "createSignedUrls",
    ],
    # 2026-11-09: the same lockout one surface further in. The admin-message
    # edge fn asks admin_action_allowed(), so once the 12-hour window lapses it
    # returns 403 with the literal "Verify your sign-in code first, then try
    # again." -- which this modal correctly DISPLAYED and could not act on,
    # because it had no verify gate at all. The owner read an instruction with
    # no surface behind it and retried forever. Invisible in the ordinary way:
    # the modal renders, the button works, the error is even accurate.
    #
    # Both needles, because they fail in opposite directions. Drop the mount and
    # the gate still opens -- onto nothing, so Send silently does nothing at
    # all, which is worse than the dead end. Drop `mfaOwed` and the gate never
    # opens, and we are back to the dead end exactly.
    "src/components/AdminMessageModal.tsx": ["<VerifyCodeModal", "mfaOwed"],
    # Same lockout reached from the other side: the OAuth route had no MFA
    # handling at all, so Google sign-in walked straight past the second factor
    # AND never refreshed the 12-hour window that admin_guard() reads.
    "src/pages/AuthCallback.tsx": ["<VerifyCodeModal", "mfaOwed"],
    # One predicate behind every "you need to verify" surface. If this export
    # disappears the two mounts above go with it.
    "src/lib/mfa.ts": ["export async function mfaOwed"],
    # 2026-11-16: <TermsSheet/> is the asking half of the terms-acceptance gate.
    # ensureTermsAccepted() counts sheet mounts and returns TRUE when none is
    # listening, deliberately -- the alternative is askConfirm's failure mode,
    # where a missing mount hangs the button forever with no error. The price of
    # that choice is paid here: with this line gone, typecheck passes, the build
    # is clean, every gated action still works, and the platform silently stops
    # asking anybody to accept the terms. The only symptom is an evidentiary
    # record that quietly stops filling, discovered whenever someone next asks
    # "prove this person agreed, and to which version". Textbook membership.
    # 2026-11-29: `/app/return/:kind` is the route Stripe sends a MOBILE-APP
    # client back to after a checkout, and a contractor after payout setup
    # (supabase/functions/_shared/returnTo.ts builds the URL from a "web"|"app"
    # enum). Textbook membership, and the one case where the absence is not
    # merely invisible but ACTIVELY DISGUISED: the catch-all two screens below is
    # `<Redirect to="/" />`, so a missing route does not 404 -- it serves the
    # marketing homepage, 200 OK, to somebody who has just been charged. No
    # error, no blank page, nothing in any log, and the client's only evidence
    # that their money went somewhere is a front page asking them to get a quote.
    # That is the /client incident verbatim, and it was found by a client
    # complaining. The needle is the path rather than the component name because
    # the path is what Stripe was handed and cannot be changed after the fact.
    # 2026-12-08: `/auth/confirm` is where an emailed confirmation link lands
    # once the Supabase template points at our own domain. Same membership
    # argument as `/app/return/:kind` and the same disguise: the catch-all is
    # `<Redirect to="/" />`, so losing this route does not 404 -- it serves the
    # marketing homepage, 200 OK, to somebody who has just clicked "confirm your
    # email", and their account is left unconfirmed with no error anywhere. The
    # needle is the PATH, not the component, because the path is baked into
    # emails already sent and into the app's claimed-domain list; neither can be
    # changed after the fact. It is also the one path the mobile app may claim,
    # so a rename here silently breaks deep links in a shipped binary.
    # 2026-12-08: `/delete-account` and `/support` are the two URLs typed into
    # the App Store and Play Store listings. Same membership argument and the
    # same disguise as the two above -- the catch-all is `<Redirect to="/" />`,
    # so losing either one serves the marketing homepage, 200 OK, with no 404,
    # no error and nothing in any log. What earns them a needle rather than
    # trust in the tree is WHO hits them: a store reviewer opening a dead
    # Support URL fails the whole submission, and `/delete-account` dying shows
    # somebody who came to delete their account a page asking them to get a
    # quote instead. Neither path can be changed once a listing is live, so the
    # needle is the PATH, not the component name.
    "src/App.tsx": ["<ChatWidget", "<GoogleReviewModal", "<FinishSignupBanner", "<ScrollToTop", "<TermsSheet", '"/app/return/:kind"', '"/auth/confirm"', '"/delete-account"', '"/support"'],
    # 2026-11-16: the terms gate on the signing path, needled twice because it
    # guards two sibling functions -- contractorSign and clientSign -- and an
    # asymmetric guard between siblings is the bug shape that bit AuthCallback's
    # ?role= clamp. A plain `in` test passes while one of the two is gone, so
    # MIN_COUNTS below carries the count. See the ClientDashboard entry.
    "src/components/ContractPanel.tsx": ['ensureTermsAccepted("sign-contract")'],
    "src/main.tsx": ["initAnalytics"],
    # 2026-12-22. A FILTER, not a mount, and it earns its place the same way the
    # ChatWidget declaration does: its absence is invisible everywhere except in
    # front of the user.
    #
    # Pressing a notification hides it (`hidden_at`) rather than deleting it,
    # because the same table is the dedupe ledger for the 7-day owner heartbeat,
    # the 15-minute bid_message throttle and the 20-hour digest -- so the rows
    # stay, and this one filter is the ONLY thing standing between the owner and
    # a bell that refills itself with everything he has ever cleared. Drop it
    # and the query is still valid, typecheck is clean, the build is clean, and
    # the symptom is "clearing a notification does nothing", which reads as the
    # feature never having shipped.
    "src/components/NotificationBell.tsx": ['.is("hidden_at", null)'],
    # 2026-11-08. NOT a mount -- a POSITIONING declaration, and the first entry
    # in this table that is one. It earns its place by the membership test
    # rather than by shape: its absence is invisible at build time and loud at
    # runtime, which is exactly what nothing else catches.
    #
    # c12d446 split both of these style objects to add a comment above the
    # bottom/inset calc, and dropped `position: "fixed"` from each in the
    # process. Everything downstream still LOOKED right -- bottom, left and
    # zIndex were all still there, reading as if they were doing something --
    # but on a static element all three are inert. So the bubble rendered
    # inline at the top of the document over the nav logo, and opening the
    # panel pushed the entire homepage down. Nothing threw, typecheck passed,
    # the build was clean, and check (8) in check_ux.py was satisfied because
    # the env() inset it looks for was present and correct on a property that
    # no longer applied.
    #
    # Two needles because the panel and the bubble are separate style objects
    # and were broken independently by the same edit. Count them: 2.
    "src/components/ChatWidget.tsx": ['position: "fixed"'],
    # 2026-12-19. Three needles, all of them the ChatWidget shape rather than a
    # mount, on the component that IS the client's phone navigation:
    #
    #   position: "fixed"  -- same declaration, same reason, same disguise. On a
    #     static <nav> the bottom/left/right/zIndex below it are all inert and
    #     the bar renders inline at the top of the scroll, which on a dashboard
    #     whose first element is the Pass reads as a styling oddity rather than
    #     as broken navigation.
    #   env(safe-area-inset-bottom  -- without it the whole row of controls sits
    #     under the iPhone home indicator, where a tap is a system gesture and
    #     not a tap. check_ux (8) also looks for this, but it was satisfied on
    #     ChatWidget while position:fixed was gone, so it is not a substitute.
    #   --ff-botnav-h  -- the published height. Its absence is the quietest of
    #     the three: everything still renders, and the only symptom is that the
    #     chat bubble and the toast sit ON the nav, over the controls they are
    #     covering, which is a thing you have to be on a phone to see.
    "src/components/DashboardBottomBar.tsx": [
        'position: "fixed"', "env(safe-area-inset-bottom", "--ff-botnav-h",
    ],
    # 2026-11-09. The dead-end screens, and they belong here for the reason the
    # whole table exists: a render branch that returns nothing renders NOTHING.
    # React throws no error for a missing child, typecheck is happy, and the
    # symptom is a blank page on the one screen whose entire job is to stop a
    # blank page. That is the failure being fixed, reintroduced by the fix.
    #
    # ClientOnboarding's is the "we couldn't tell whether you're signed in"
    # branch of the three-outcome auth read. NewRequest's is the failed-profile
    # -read retry. Both are terminal: nothing downstream of either renders, so
    # there is no second surface to notice the absence from.
    #
    # 2026-11-09: BOTH intake forms also carry the multi-trade split prompt, and
    # on ClientOnboarding the absence is quieter than on NewRequest. It is the
    # first-job signup form, so its request is inserted by `handle_new_user()`.
    # Drop `detectJobSplit(` here and `split_jobs` never reaches the signup
    # metadata, the trigger takes its single-row default -- which is exactly the
    # fallback that makes a malformed split safe -- and the only trace anywhere
    # is a contractor wondering why he was emailed a masonry job. A fallback
    # designed to swallow a bad split swallows a missing one identically, which
    # is precisely the membership test for this table.
    #
    # 2026-11-20: `<TrustNumbers` joins this file's list (and gets a key of its
    # own for ContractorOnboarding below). It is the strongest membership case in
    # the table, because TrustNumbers RENDERS NULL BY DESIGN on a failed read --
    # so a dropped mount is not merely invisible, it is INDISTINGUISHABLE from
    # the component working correctly on a bad connection. No error, no empty
    # state, no layout gap, no second surface to notice from; the only symptom is
    # that the one number on the site that makes both funnels credible quietly
    # stops appearing, to everybody, forever. It moved here from Home.tsx and
    # ForContractors.tsx the same day, which is why those two keys are gone --
    # the needle follows the mount, and a needle left on a file that no longer
    # mounts the thing is a gate that cries wolf.
    "src/pages/ClientOnboarding.tsx": ["<DeadEnd", "<SplitJobDialog", "detectJobSplit(", "<TrustNumbers"],
    # The split prompt is here for a reason worth stating because it is the
    # opposite of the ContractPanel case.
    #
    # submit() sets `splitSuggestion` and returns, having deliberately NOT used
    # the askConfirm promise pattern -- so dropping the mount does not hang the
    # button, it just means a multi-trade description silently posts as one
    # request again. That is a quiet regression to the exact bug this feature
    # exists to fix, on the one form at the top of the funnel, and the only
    # person who could notice is a contractor wondering why he was emailed a
    # masonry job. Nothing throws; typecheck is clean either way.
    #
    # `detectJobSplit(` is needled separately because the mount and the call
    # fail in opposite directions: the dialog with no caller is a component that
    # never opens, the caller with no dialog is a submit that quietly no-ops the
    # split. Each looks fine on its own.
    "src/components/NewRequest.tsx": ["<DeadEnd", "<SplitJobDialog", "detectJobSplit("],
    # The refusal surface for a role write that can never succeed. Drop this and
    # AuthCallback's `showBlocked(w.reason, ...)` has nowhere to put the reason,
    # which puts us back in the endless redirect the sentence exists to end --
    # and the account is in no worse state, so there is nothing in the data to
    # find afterwards either.
    "src/lib/roleWrite.ts": ["export async function setMyRole", "role_change_block"],
    # The contractor half of the same 2026-11-20 move -- see the TrustNumbers
    # note on ClientOnboarding above for why a dropped mount here is silent.
    "src/pages/ContractorOnboarding.tsx": ["<TrustNumbers"],
    # 2026-12-07: the report/block affordances, built for App Store guideline
    # 1.2. These are the clearest membership cases added since TrustNumbers,
    # because a chat with no <ReportMessage> is a chat that WORKS: the thread
    # still renders, the composer still sends, every message still shows its
    # author and timestamp, typecheck is clean and the build is clean. The only
    # symptom is that the one control a person has for "this message is abusive"
    # is gone -- and there is no second surface anywhere in the product that can
    # report a message, so nothing else can notice on their behalf. The absence
    # does not surface as a bug report either: somebody being harassed does not
    # file a ticket saying the flag button is missing, they leave.
    #
    # Needled on both chats and not just one, because the two are separate
    # components with separate mounts and a reported message can originate in
    # either -- JobChat after a bid is accepted, BidChat before. Guideline 1.2
    # wants the affordance wherever user-generated content appears, so half of
    # it is a failed review, not a partial pass.
    #
    # 2026-12-07, same day, one layer in: `attachment=` is needled alongside the
    # mount because the prop is OPTIONAL and a photo-only message carries
    # `content = ''`. Drop it and the sheet still opens, the reasons still work,
    # the report still lands -- it just asks "what was wrong with it?" above an
    # empty box, and the server then snapshots a report with no evidence in it.
    # Every layer reports success at the only thing it measures. That is the
    # exact bug this ship was opened to fix, and nothing but this line stops it
    # coming back.
    "src/components/JobChat.tsx": ["<ReportMessage", "attachment="],
    "src/components/BidChat.tsx": ["<ReportMessage", "attachment="],
    # The admin end of the same evidence. A report row with no <ReportedMedia>
    # renders cleanly and reads as "they reported a message that had no text in
    # it" -- a sentence that is false and unfalsifiable from the screen. The
    # three outcomes it keeps apart (signed / asked-and-refused / not asked yet)
    # are why it is a component and not an <img>: collapsing the middle two is
    # how a deleted bid thread's unreadable object would pass for no object.
    "src/pages/admin/AdminFlaggedTab.tsx": ["<ReportedMedia"],
    # The other half of the same obligation, and the quieter one. A block is
    # enforced server-side by `messages_block_guard`, so dropping this mount
    # does not un-block anybody -- it strands them. The block keeps biting, the
    # blocked person keeps being unable to message, and the one screen that
    # lists who you have blocked and offers the undo is simply absent from
    # Settings. There is no error, no empty state, and nothing in the data to
    # find afterwards: `user_blocks` looks identical whether or not the person
    # can see it. An irreversible-by-accident block is worse than no block.
    # 20261222: <TextUpdates /> rides in the same entry because its absence is
    # the same shape and worse. `sms_set_opt_in` is called from NOWHERE ELSE in
    # the tree -- this card is the entire consent surface -- so dropping the
    # mount does not disable SMS, it makes consent UNASKABLE while every other
    # part of the feature goes on working perfectly: the trigger fires, the
    # kicker runs, `sms_account_blocked` answers "has not asked for texts", and
    # that refusal is CORRECT. 0 rows in `sms_consent` against 32 phoned
    # accounts is exactly what this looked like for the five weeks before the
    # mount existed, and nobody read it as a missing button -- which is the
    # whole argument for the needle. A person already opted in loses their only
    # way to turn it OFF, which is the half with a legal edge on it.
    "src/components/SettingsModal.tsx": ["<BlockedPeople />", "<TextUpdates />"],
    # 2026-12-07: the server's stage price, and it earns its place on the
    # membership test more cleanly than almost anything above it, because the
    # fallback that makes a failed read safe swallows a MISSING read identically.
    #
    # Drop the rpc and the panel keeps quoting a price: `feeOn(m.amount, feeRate)`
    # and `totalWith(...)` are still imported, still correct arithmetic, and still
    # right on every stage except the one that matters. Nothing throws, the number
    # is plausible, the Fund button works, typecheck is clean. The only symptom is
    # that a referred client reads "+ 3% service fee" above a button that charges
    # them nothing extra -- which errs in the client's favour, so it is the one
    # discrepancy on this platform that is guaranteed never to be reported.
    #
    # `preview.id === m.id` is needled beside it for the opposite direction. The
    # id comparison is what keeps one stage's figures from rendering under
    # another stage's Fund button while a newer read is in flight; delete it and
    # the fetch still happens, the fee line still fills in, and the wrong total
    # shows only during the moment between two reads. A staleness window is not a
    # state anything can be queried for after the fact.
    "src/components/MilestonePanel.tsx": ['rpc("stage_fee_preview"', "preview.id === m.id"],
    # 2026-12-22. Cash out now, and it earns a needle for the reason the
    # three-states rule exists rather than for being new.
    #
    # This card is DESIGNED to hide: no account, setup unfinished, no debit
    # card, nothing above the minimum -- four predicates, any of which correctly
    # renders nothing. So "the card isn't there" is the normal case most of the
    # time, and a contractor who can cash out but doesn't see the button has no
    # way to tell those apart from the outside and neither does anybody else. A
    # hidden control and a dropped control are indistinguishable here by
    # construction, which is precisely the membership test.
    #
    # Typecheck cannot help: the six props arrive destructured from `props`, and
    # an unused PROP is invisible to noUnusedLocals on both sides of the call --
    # the same hole that let the retired `setRewindOpen` sit in this file's
    # prop list. The build stays clean with the whole card deleted.
    #
    # `<DeadEnd` is needled beside it for the opposite direction. The balance is
    # read live from Stripe on every mount, so a failed read is routine -- a
    # network blip, a Stripe incident, an expired Connect account. Lose the
    # DeadEnd branch and `payoutFailed` falls through to rendering nothing,
    # which is the same screen as "you have nothing to cash out": the identical
    # pixels for "we couldn't check" and "there is no money", on the one surface
    # where those two sentences are furthest apart.
    "src/pages/contractor/ContractorEarningsTab.tsx": ['<Group label="CASH OUT NOW">', "<DeadEnd"],
}

# Needles that must appear a MINIMUM number of times rather than at least once.
# A plain `in` test passes when one of two identical declarations survives, and
# the ChatWidget bug was exactly two identical declarations lost together.
MIN_COUNTS = {
    ("src/components/ChatWidget.tsx", 'position: "fixed"'): 2,
    # 2026-12-19: the bottom bar SETS its measured height and CLEARS it on
    # unmount, and the two are a pair -- dropping the clear strands every
    # consumer with a phantom bar's worth of bottom offset the moment the
    # viewport crosses the breakpoint and the sidebar comes back, which is the
    # one direction nobody tests because it needs a resize mid-session.
    ("src/components/DashboardBottomBar.tsx", "--ff-botnav-h"): 2,
    # Two sibling signing functions, one gate each. Losing one leaves the other
    # passing a plain `in` test while half the signatures on the platform go
    # ungated -- the asymmetric-sibling shape, pre-empted rather than suffered.
    ("src/components/ContractPanel.tsx", 'ensureTermsAccepted("sign-contract")'): 2,
    # 2026-11-17: three branches of the client's job card can be the one a
    # refunded job lands on -- held/released, the new `refunded` branch, and
    # pending_confirmation -- and which one it is depends on payment_status and
    # status, not on anything the client chose. A credit note reachable from two
    # of the three is a credit note that is missing exactly when the job sits in
    # the third, which is the state nobody tests.
    ("src/pages/ClientDashboard.tsx", "openCreditNote(activeJob)"): 3,
    # The pros branch and the plans branch, which were written together and
    # would be deleted together by anyone "tidying" one of them.
    ("src/pages/ClientDashboard.tsx", "<DeadEnd"): 2,
    # The rail copy and the search copy of the request switcher chip.
    ("src/pages/ClientDashboard.tsx", '&& clientTurn) ? "turn" as const'): 2,
    # Three: the state band's gate, the attention card's gate, and the Requests
    # tab body's own. The first two are halves of ONE list -- row 0 renders in
    # the band, rows 1-2 in the card -- so a tab that shows one without the
    # other publishes a decapitated list; the third is the request list itself.
    # Between them they are the entire front door, and each one goes silently.
    ("src/pages/ClientDashboard.tsx", '{activeTab === "requests" && ('): 3,
    # Four on the contractor side, not three: the band's gate, the setup-banner
    # fragment's, the attention card's and the job list body's. The banners are
    # the extra one -- three stacked orange boxes that used to greet a new pro on
    # every tab. Band and card must stay IDENTICAL (row 0 / rows 1+ of one list).
    ("src/pages/ContractorDashboard.tsx", '{activeTab === "jobs" && ('): 4,
    ("src/pages/client/ClientHistoryTab.tsx", "{bookkeeping}"): 2,
    # Four payment surfaces, two deposit copies and two balance copies, and the
    # gate has to be on all four. Three-of-four is the worst outcome available:
    # it passes a plain `in` test, it looks right on whichever copy you opened,
    # and the one that slipped is a dead "Pay" button on an unsigned agreement
    # -- or, on the note, a hidden button with no reason given at all.
    #
    # The name floor is 5, not 4: four uses plus the `const` line, which the
    # bare name also matches. The separate whole-expression needle on that line
    # is not redundant with this -- this one would be satisfied by a declaration
    # reworded to drop `!contractCheckError`, which is the dangerous edit.
    ("src/pages/ClientDashboard.tsx", "payBlockedByContract"): 5,
    ("src/pages/ClientDashboard.tsx", "contractGateNote()"): 4,
    # 2026-12-22: TWO, not one -- found by regression-testing the needle in the
    # failing direction rather than by reading it. The cash-out label opens two
    # sibling Groups, the DeadEnd branch and the card branch, so a plain `in`
    # test passed with the entire working card deleted and only the error screen
    # left. That is the worst survivor of the pair: the tab then renders nothing
    # for every contractor who CAN cash out and the one screen still standing is
    # the one that only shows when Stripe is unreachable. Always run the needle
    # backwards; a needle that cannot fail is a line of documentation.
    ("src/pages/contractor/ContractorEarningsTab.tsx", '<Group label="CASH OUT NOW">'): 2,
}


def check(repo=REPO):
    """Return a list of (path, needle) pairs that are missing. [] means clean."""
    misses = []
    for rel, needles in sorted(INVARIANTS.items()):
        path = os.path.join(repo, rel)
        if not os.path.exists(path):
            misses.append((rel, "<file is missing entirely>"))
            continue
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            body = fh.read()
        # A file that got truncated to 0 bytes is the b1361b6 shape: esbuild
        # builds it fine and React.lazy explodes at runtime. Report it as such
        # rather than as a pile of missing needles.
        if not body.strip():
            misses.append((rel, "<file is EMPTY -- truncated, see b1361b6>"))
            continue
        for needle in needles:
            want = MIN_COUNTS.get((rel, needle), 1)
            got = body.count(needle)
            if got < want:
                misses.append((rel, needle if want == 1 else
                               "%s  (found %d, need %d)" % (needle, got, want)))
    return misses


def main():
    misses = check()
    if not misses:
        total = sum(len(v) for v in INVARIANTS.values())
        print("ok   critical mounts intact (%d needle(s) across %d file(s))"
              % (total, len(INVARIANTS)))
        return 0
    print("FAIL critical mount(s) missing -- refusing the tree\n")
    for rel, needle in misses:
        print("  %s" % rel)
        print("      missing: %s" % needle)
    print("\nThese are the mounts whose absence is invisible at runtime.")
    print("Dropping one is how fa5e2b5 made every job on the platform unpayable")
    print("with no error anywhere. Restore the mount; do not relax the guard.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
