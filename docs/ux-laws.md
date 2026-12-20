# UX laws — what this project already enforces, and where it leaks

Written 2026-11-08, after the question "what UI/UX laws exist in this project?" turned out to
have an awkward answer: **nine of them are enforced, several of them unusually well, and not
one of them is named.** The rules were discovered one outage at a time and recorded as
mechanics — "orange appears exactly once per screen", "only the first three attention rows
render", "44px min-height under coarse pointers" — scattered across `CLAUDE.md`'s Frontend
block, `docs/brand-and-motion.md` and `src/CLAUDE.md`.

**Naming them is not decoration, and this file is not a reading list.** An unnamed rule has
three specific failure modes in this repo, all of which have already happened to the brand
tokens:

1. **It cannot be argued with.** "Don't put a second orange thing here" sounds like one
   person's taste, so the next session overrides it. "That is the Von Restorff effect, and
   the orange is only legible as a call to action because it is rationed" is a claim about
   how people work, and it survives a disagreement.
2. **It gets re-derived instead of reused.** Three dashboards each invented a row height
   before `--ff-h-row` existed. The same thing is happening to the accent colour right now
   (see the ranked list below).
3. **It cannot be checked.** The project's instinct is to make a rule mechanical —
   `check_mounts.py` for the critical mounts, `platform_health_check()` for the data. When
   this file was written there was **no checker of any kind for a UX rule**, so every law
   here was enforced by whoever happened to remember it.

**Four of them are now checked**, all on 2026-11-08: `tools/check_ux.py` holds the orange
ratchet, both focus-ring rules and — added last, once the Law of Proximity was measured — the
spacing ratchet; `tools/check_tokens.py` holds the light/dark literal parity; both run in
`ship.py` and CI. The rest remain judgement calls, and the file says so rather than
pretending. See *The two phantom checkers, and the four that now exist* at the bottom —
including the one that was specified and deliberately **not** built.

**Both checked laws are RATCHETS, and that shape is the finding, not a compromise.** Orange
and spacing are each a population of hundreds of call sites with a permanent irreducible
remainder, so "must be 0" would have been red on arrival and taught the owner to skip the
whole run. A ratchet has a reachable green state on day one and still forbids the only thing
that actually matters day to day, which is the number going **up**. The two laws that could
have been checked as absolutes — the focus rules — are checked as absolutes.

**This file is reasoning, not hard rules.** The rules that must hold on every turn are in the
root `CLAUDE.md` under *UX laws*. What is here is why, where, and what is currently broken.

---

## The scoreboard

| Law | What it says | Enforced? | Where |
|---|---|---|---|
| **Fitts's Law** | Time to hit a target falls with its size | **Strong** — the hole is closed | `--ff-h-ctl` + the `@media (pointer: coarse)` block in `main.tsx`: a 48px floor, opt-**out** since 2026-11-08, with the prose-link restore beside it |
| **Von Restorff** | The one thing that differs is the thing that's seen | **Stated twice; now ratcheted** | `main.tsx` token comments + `StateLine.tsx:12-25`; 971 raw orange literals → 96 → **18**, and `check_ux.py` won't let that number rise |
| **Law of Proximity** | Things placed close together are read as one group | **Was ABSENT; now ratcheted** | The `--ff-s1..s10` scale existed and was unused — 39 of 1731 single-value spacing declarations, **1.5%**. `migrate_spacing.py` + `SPACING_BASELINE` in `check_ux.py` |
| **Doherty Threshold** | Feedback under ~400ms keeps attention | **Strong** | `.ff-sk` / `.ff-enter` / `.ff-btn-spin`, `main.tsx:425-513` |
| **Miller's Law** | Working memory holds ~4 chunks | **Strong** | `<AttentionCard max={3}>` / `max={4}`, `ClientDashboard.tsx:2187`, `ContractorDashboard.tsx:1990` |
| **Hick's Law** | Decision time rises with the number of choices | **Partial — mitigated, not reduced** | `ServicePicker.tsx:7-9,25` wraps a 36-item list in search |
| **Serial Position** | First and last items are remembered | **Strong** | Attention-row push order, money-gating first; `docs/gotchas.md:34` |
| **Peak-End Rule** | A journey is judged by its peak and its end | **Strong** | Success-screen springs, `ClientSuccess.tsx` / `ContractorSuccess.tsx` |
| **Tesler's Law** | Complexity is conserved — someone absorbs it | **Very strong** | `contract_ready()` returning plain English; the one-predicate rule |
| **Postel's Law** | Be liberal in what you accept | **Strong** | `tidyDescription()`, `compressImage()` returning the original on every failure |
| **Occam's Razor** | Remove until removing breaks it | **Strong** | `StateLine` has four states and refuses a fifth |
| **Law of Common Region** | A shared border groups things | **Strong** | One `--ff-gut`, shared by a row's icon column and its separator inset |
| **Goal-Gradient** | Effort rises as the goal nears | **Partial** | `Stepper` exists; no evidence it's mounted on every multi-step flow |
| **Jakob's Law** | People expect your site to work like the others | **No evidence** | Conventional controls are used, but nothing records it as a principle |
| **Aesthetic-Usability** | Attractive things are perceived as more usable | **Deliberate** | Band rhythm; the hand-drawn icon filters, `main.tsx:402-407` |

---

## Fitts's Law — the best-enforced law here, and the one with a precise hole

`--ff-h-ctl` is **44px** (`main.tsx:144`) and the comment above it at `141-142` already states
the mechanic: a control shorter than this "would be silently grown on a phone and agree with
nothing beside it". That is Fitts's Law and the single-source-of-truth rule arriving at the
same number together, which is why it has held.

The enforcement is `main.tsx:338-368`. Two things in it are worth preserving verbatim because
they are not obvious:

The **16px `!important` font floor** is not a typography decision. iOS Safari zooms the whole
viewport when you focus a field computing under 16px; `--ff-font-scale` is 1.1, so the
habitual inline `fontSize:".85rem"` lands at ~15px — one pixel under. The comment records
what that actually cost: *"Tapping the bid price field zoomed the page in and shifted the form
half off-screen, which is most of what 'bidding doesn't work on my phone' actually was."* The
`!important` is honest rather than lazy, because the size is written inline at roughly forty
call sites and inline styles beat the injected sheet. **Do not remove it, and do not "clean
it up" by moving the forty inline sizes** — the next new input would silently miss the fix.

Checkboxes and radios are excluded from **both** rules deliberately: a 44px checkbox breaks
the walkthrough opt-in row, and they never trigger the zoom.

**The hole: the 44px floor is opt-in for links and labels, and exactly one element opts in.**
The selector is `button, [role="button"], a.ff-tap, label.ff-tap, select`. A bare `<button>`
or `<select>` is covered automatically. An `<a>` or a `<label>` is covered **only** if it
carries `.ff-tap` — and across all of `src/` that class appears on precisely one element,
`IconButton` at `ui/Pass.tsx:108`. The other two occurrences (`ui/JobSwitcher.tsx:57,70`) are
`.ff-tap-auto`, which is the *opt-out*. So every link-styled-as-a-button and every tappable
label on the platform — and there are many, because this codebase reaches for `<a>` and
`<label>` freely — is under the thumb-target floor on a phone, which is the only device most
contractors use on a job site.

> **CLOSED 2026-11-08 — the two paragraphs above describe the PRE-FIX tree and are kept
> because the reason is the fix.** The floor is now **48px** and opt-**out**: the selector
> covers every `<a>` and `<label>` by default, and `.ff-tap-auto` is the escape hatch for the
> handful (`ui/JobSwitcher.tsx`) that must stay inline. `.ff-tap` changed jobs — it no longer
> opts a link *in*, there is nothing left to opt in to. The direction-of-failure argument is
> what settled it: an over-tall link is ugly and visible, an under-tall link is a miss on a
> job site in the rain and is invisible from here. See *Violations → 3* below for the
> `:where()` prose-link restore that makes the floor safe to apply this broadly.

One genuine bright spot: `IconButton` takes `label` and spends it on `aria-label`
(`ui/Pass.tsx:108`), so an icon-only control **cannot** be mounted without an accessible
name. That is the right shape for every law in this file — make the correct thing the only
thing the signature allows.

## Von Restorff — stated twice, in two different places, and enforced in neither

This law is stated **at the token level and at the component level**, independently, and the
two statements agree. That is rare and worth preserving.

`main.tsx:60-76` defines the 60/30/10 ratio and spends four lines on the accent:

> `10% --ff-c10` accent. **Reserved for ONE action per view** plus the few marks that certify
> trust. If you are reaching for orange a third time in a section, the answer is `--ff-c30`.
> […] **Use the ramp rather than a raw hex** — 600 is the pressed state, 500 the brand
> orange, 400 the hover, and `-soft`/`-line` are the tinted fill and border that used to be
> written out as rgba literals in twenty places.

And it names the failure mode it was built to fix, at `:61-64`: *"it's that orange was doing
everything — headings, dividers, icons, links, stat numbers, background glows — so nothing
read as important because everything did."*

`ui/StateLine.tsx:12-25` then says the same thing from the component side, and is the single
best piece of UX reasoning in the codebase:

> Orange appears EXACTLY ONCE per screen, and only when the answer is "you". A screen where
> the client is waiting on a pro to accept has no orange on it anywhere. That is not an
> aesthetic preference — it is what makes the orange legible as a call to action on the
> screens that do have it. The old dashboards used orange for headings, dividers, icons, stat
> numbers and background glows, so nothing read as important because everything did.

It also rations the *pulse* on the same logic — reserved for `turn`, because "a pulsing dot on
a state the person cannot act on is an alarm with no off switch."

**Both statements are unenforceable as written, and the numbers are not close.** Counted
across `src/`:

| | count |
|---|---|
| `#ea6b14` raw hex | **524** |
| `rgba(234,107,20…)` raw tinted fills and borders | **458** |
| **raw orange literals total** | **982, across 81 files** |
| every ramp token combined (`--ff-c10`, `--ff-accent-600/500/400`, `-soft`, `-line`) | **45** |

So the ramp that exists specifically to stop this is used about **4%** of the time. The
`-soft`/`-line` tokens were introduced to replace "rgba literals in twenty places"; there are
now 458 of them. `ServicePicker.tsx` alone paints orange on the search icon, every one of 36
tile icons and every checkmark (`:43,:49,:57`) — on a screen whose actual call to action is
the Next button.

This costs two separate things. The **UX cost** is that `StateLine` is rationing a colour 81
other files spend freely, so the one orange that means "it's on you" competes with dozens
that mean nothing — which is verbatim the pre-ratio failure `main.tsx:61-64` describes, having
returned by a different route.

The **theming cost** is subtler and is a real bug, not a tidiness complaint. `--ff-c10` is
`#ea6b14` in dark mode (`main.tsx:79`) but **`#d65f10` in light mode** (`:168`), darkened for
contrast against the light ground — and `--ff-accent-500` moves the same way (`:81` vs `:164`).
A hardcoded `#ea6b14` never sees either, so **every one of those 982 literals renders the
dark-mode orange on the light ground**, at a contrast ratio the light palette deliberately
rejected. That is exactly the class of silent-wrong-theme bug the `.ff-on-dark` literal-parity
rule exists to prevent, arriving through the one door that rule doesn't cover.

**The replacement token is `var(--ff-c10)` (or `var(--ff-accent-500)`), not
`var(--ff-accent-400)`** — 400 is the *hover* step and is `#f78b3d` in dark mode, so swapping
a brand-orange literal to it would lighten every accent on the site.

> **MOSTLY CLOSED 2026-11-08. The table above is the PRE-FIX count and stays as the
> measurement that justified the work.** Two numbers in it need reading carefully now. The
> **982** was counted with comment prose included; the number of literals that actually
> RENDER was **971**, and that is the one `tools/check_ux.py` ratchets, because a literal
> inside a comment paints nothing and counting it would mean the only way to lower the
> number is to delete the explanation. `tools/migrate_orange.py --apply` then swapped **875**
> of them mechanically, leaving **96**; a hand pass the same day took those to **18**, and
> `BASELINE = 18` in `check_ux.py` now refuses to let that rise. The finding above also
> under-read the rgba problem: folding 458 literals onto `-soft` (0.12) and `-line` (0.32)
> would have been a visual redesign, because fifteen distinct alphas are in use and some are
> load-bearing — hence `--ff-accent-rgb` and `rgba(var(--ff-accent-rgb), A)`, which preserves
> the alpha exactly. See *Violations → 2* for the breakdown of the 18 that remain and why
> each group is permanent.

## Doherty Threshold — enforced, and the fail-safe instinct is already right

Everything needed to stay inside ~400ms is in one place and shared: the `.ff-sk` shimmer
(`main.tsx:429-442`), the 220ms `.ff-enter` (`445-452`), the em-sized `.ff-btn-spin`
(`500-513`). The comments show the thinking is already ahead of the name — `.ff-fade` exists
separately from `.ff-enter` because 10px of travel on a skeleton handing over to real content
"would look like the layout moving rather than settling", and the skeleton is `user-select:
none` because "a skeleton is scenery, never content."

The image safety animation (`479-488`) deserves calling out as the model for the whole file:
an image that somehow reaches none of its three reveal paths is forced visible after 4s,
because *"a slightly late image is a cosmetic miss; an image that never appears is a bug."*
That is the frontend expression of the project's fail-closed/fail-open discipline, applied to
perception instead of money.

`.ff-lift` is correctly gated to `(hover: hover) and (pointer: fine)` (`518-521`) — on touch,
`:hover` sticks after a tap and would leave the last-touched card permanently raised.

## Hick's Law — mitigated by search, which is the right answer, but say so

`ClientOnboarding.SERVICES` is **36 options** (`:29-66`) and
`ContractorOnboarding.SPECIALTIES` is **31**. A 36-item flat grid is a textbook Hick's Law
problem, and the project solved it the correct way rather than the obvious one:
`ServicePicker.tsx` makes the list **searchable** (`:25`) instead of chunking it into
categories, and lets a client add a service that isn't listed at all (`:30-37`). Search
collapses 36 choices to one typed word; category chunking would only have turned one 36-way
decision into a 6-way plus a 6-way.

`allowCustom={false}` for contractors is a deliberate asymmetry with a real reason recorded at
`:17-19` — a specialty outside `service_specialty_map` matches no client request, so letting a
pro invent one "would quietly hand them a trade we never send them jobs for." **Keep that
asymmetry;** it is matching logic wearing a UI constraint.

## Progressive disclosure — a control appears only when it can be used (owner rule, 2026-12-19)

Owner's words: *"a button should only show up once the person needs to use it, otherwise it
should stay hidden so the space does not feel so cluttered and overwhelming."* This is the
default for every surface, and it binds hardest on the dashboards, where a card can carry a
dozen actions of which one is live.

It is Hick's Law applied to **actions** rather than options, and it is the same instinct
`AttentionCard` already has — returning **null** when empty, because a chunk spent on nothing
is worse than a missing chunk. Generalise that: a disabled button, a greyed tile, a "not
available yet" pill and a tooltip explaining why you can't click are all chunks spent on
nothing. Delete them.

**But hiding has a failure mode that disabling does not, and it is the expensive one here.**
A control that is absent and a control that was *dropped* look identical — to the user, to
`npm run typecheck`, and to `platform_health_check()`, which reads rows and cannot see a
button. This repo has already paid for that twice: the superset installer that dropped the
`<ContractPanel/>` mounts made **every job unpayable with no error anywhere**, and `c12d446`
dropped `position:fixed` from the chat bubble while every check stayed green. Progressive
disclosure is a machine for manufacturing that bug class on purpose. So:

**Three states, not two. Decide which one you are in before you hide anything.**

1. **Not needed yet, and we know it** — hide. This is the rule, and it is most of the cases:
   the balance-payment button before the deposit clears, "leave a review" before completion,
   the reschedule prompt on a job with no visit booked.
2. **Needed but blocked, and we know why** — do not render a dead control; render **the
   reason**, with the thing that clears it. `contract_ready()` and `job_money_block()` already
   return plain English for exactly this, and the existing corollary stands unchanged: *a
   control that can never succeed is worse than no control*, and the note must be keyed on the
   thing it claims, not on the predicate that hid the button.
3. **We could not tell** — a failed read, a dropped connection, a lapsed session. **Never
   hide on unknown.** That is the endless-spinner and the unreachable-feature at once. Render
   `ui/DeadEnd` with a way out. `getMyProfile` returning `ok:false`, and the
   `contractsFailed` / `expensesFailed` / `jobLoadFailed` suppressions, are all this case
   handled correctly — they suppress the *nudge*, they do not assert a zero.

**The predicate that hides a control is one of the shared ones, never a fresh inline test.**
`photosMissing(job)`, `canWithdraw(job)`, `canRemoveRequest(req, job)`, `addressMissing(job)`,
`chatReadOnly(job)`, `jobFullyFunded(job)` exist so a gate, a dimmed button, a hint and an
attention card can never disagree. Hiding multiplies the number of surfaces that must agree,
so it raises the value of that rule rather than lowering it. A hand-rolled `{x && <Button/>}`
with its own notion of `x` is how a button goes missing for a month.

**A load-bearing control moved behind a predicate earns a needle in
`tools/check_mounts.py`.** The membership test there is *"its absence must be invisible at
runtime"* — which is now the literal design goal of every control this rule touches. That is
not an argument against the rule; it is the tax it comes with.

**Not mechanised on purpose.** A checker cannot tell a deliberate `{needsX && <Button/>}` from
an accidental one — the shapes are identical — so a "find hidden controls" sweep would flag
most of both dashboards and teach everyone to skip it, the same reason the 0-rows sweep was
designed and rejected. The enforcement is the three-state question above, asked at review.

**Where this rule does NOT apply:** navigation, and anything whose absence removes the only
route to a feature. A tab that vanishes because its list is empty is not tidy, it is a dead
end with no door — *"a form that is correct, granted and gated correctly can still be
unreachable, and nothing reports it."* Empty states belong inside a tab, not instead of it.

### Two corollaries the client dashboard paid for the same day (2026-12-19)

**Gate chrome to where it BELONGS, never away from where it obviously doesn't.** The state
band and the attention card were first gated `activeTab !== "messages"`, on the correct
reasoning that a native inbox is the list and nothing else. The reasoning was right and the
*shape of the condition* was wrong: a blacklist of one left the band on Account, My Pros,
Recurring and History too, and the owner caught it on Account — *"the account tab still holds
the top box that we recently changed, that should stay in the requests tab."* Someone opening
Account to change their phone number was being told `YOUR TURN` about a job, above a switcher
for requests that tab does not show. Both are now `activeTab === "requests"`, and the two
conditions must stay identical: the pass renders `attnRows[0]` and the card renders
`.slice(1)`, so a tab that shows one without the other publishes a decapitated list. **An
exclusion list silently adopts every tab added after it; an inclusion list makes the author of
the next tab decide.**

**A once-a-year control is a CHANNEL, not a hidden control.** Freddy Rewind — the client's
year-in-review — moved off the band to the Account tab that morning and was removed outright
that afternoon: *"my rewind just fades out most of the page and u have to scroll all the way
down to see the rewind, it should pop to that area, honestly might as well remove it and save
it for a year end review we send out near new years."* The first half is a real defect (a
full-bleed overlay opened from a row part-way down a long tab leaves the page scrolled where
it was, so the scrim dims everything and the content sits below the fold — the fix is a
scroll-lock plus scroll-to-top, and it applies to any overlay opened from a long list). The
second half is the better answer, and it is this rule taken to its conclusion: **the most
honest form of "only when they need it" is sometimes not a hidden control but no control.** A
retrospective is relevant one week in fifty-two; email arrives on the week it is relevant and
costs nothing the other fifty-one.

**Hours later the owner generalised it himself, and the generalisation is the more useful
rule:** *"take the rewind off of all dashboards and only keep it as a email and share token
when someone has passed a certain threshold of jobs."* So the contractor entry went too — a
star button in the top-right of the Earnings "This week" card — and with it the last mount,
which under the import-graph rule means `src/components/FreddyRewind.tsx` was **deleted**, not
left unmounted. Two further things came out of that and both generalise past this feature:

- **A layout container that exists to position a control is part of that control.** The
  contractor button sat in a `display:flex; justify-content:space-between; flex-wrap:wrap` row
  whose only other child was the week's earnings. Removing the button and keeping the row
  leaves `space-between` distributing one item, and on a 380px phone a wrapping flex row still
  reserves its own line — a card with a shape nobody chose. Delete the frame with the picture.
- **Deleting a file that holds ratcheted literals is a TWO-SHIP operation.** `FreddyRewind`
  held 4 of `check_ux.py`'s 17 raw-orange literals (the canvas `ctx.fillStyle` group, which is
  permanent *because* it is canvas). `tools/ship.py` runs the style checkers against the
  working tree at **preflight**, while the `git rm` it emits runs later on the owner's machine
  — so a baseline of 13 would refuse the very ship that earns it. Ship the delete at 17, drop
  to 13 next. Loose is safe; false is not.

The two RPCs survive with no UI reader at all now — `get_contractor_rewind()` and
`get_client_rewind()` are the data source the email build calls, and the 1080×1350 canvas
share card is recoverable from git history. **The email is NOT built**, on the count rather
than on taste: one completed job exists on the platform, so every threshold above zero has
zero recipients. See `docs/open-queued.md`.

## Miller's Law and Serial Position — one mechanism, two laws

`<AttentionCard max={3}>` on the client side (`ClientDashboard.tsx:2187`) and `max={4}` on the
contractor side (`ContractorDashboard.tsx:1990`, with the deviation flagged in a comment at
`:1976`) is Miller's Law: a capped list of chunks rather than everything that is true at once.
`AttentionCard` returning **null** when empty is part of it — an empty "needs your attention"
card is a chunk spent on nothing.

Because the list is capped, **push order decides what a human actually sees**, which makes it
a Serial Position problem too. The existing rule — money-gating rows first
(`docs/gotchas.md:34`) — is the correct resolution: the first position is the strongest, and
the row that unblocks a payment is the one that must have it. The contractor side is an
`else if` chain, so a new overlapping predicate must be inserted **before** the one it
overlaps or it is unreachable.

## Tesler's Law — the law this project is best at without trying

Complexity cannot be deleted, only moved; the question is who carries it. This codebase
consistently makes the *platform* carry it:

`contract_ready(p_job_id)` returns NULL or **the plain-English reason** rather than a boolean,
so the frontend never has to reconstruct why a job is unpayable. `job_money_block(p_job_id)`
is the one answer to "can this job be destroyed?", in the same shape. The one-predicate rule
(`photosMissing`, `canWithdraw`, `chatReadOnly`, `jobFullyFunded`, …) exists so "a gate, a
dimmed button, a hint and an attention card can never disagree" — four surfaces, one truth,
complexity absorbed once.

The corollary already in `CLAUDE.md` is the Tesler's Law failure mode named exactly: **"a
control that can never succeed is worse than no control"**, and an explanatory note must be
keyed on the thing it claims, not on the predicate that hid the button. That is complexity
handed back to the user disguised as a feature.

## Postel's Law — be liberal in what you accept

`tidyDescription()` **normalises and never rewrites** — spacing, case, punctuation only,
because a contractor prices the job off that text. `compressImage()` returns the **original
file on every failure path**. HEIC photos arriving with an empty `f.type` fall back to the
extension. `applyReferralAtSignup()` cannot throw, and a network error is explicitly not
treated as a bad code. Phone numbers are formatted as typed
(`ContractorOnboarding.tsx:95-96`); postal codes are normalised in `lib/calgaryAreas.ts:62-68`.

The matching rule on the other side is the one that keeps this honest: **a failed read is not
an empty result.** Being liberal about *input* must not become being confident about
*absence*.

## Occam's Razor and Common Region — small, and already right

`StateLine` has four states "and only four, by design", with the explicit instruction that
wanting a fifth means you want `wait` or a neutral pill. `--ff-gut` is **one** token shared by
a row's icon column, the left inset of its separator and the hanging indent beneath it,
because spelled as three numbers they drift and "a hairline that disagrees with the column
above it by 2px is the kind of flaw that reads as sloppiness without anyone being able to name
it." `.ffu-ri-wrap` renders even with no icon for the same reason.

## The state band's label grammar — three shapes, not five words (2026-12-19)

`StateLine` rations the *colour*; this rations the *words*. The owner reported two faults in
one sentence — *"the message at the top of the dashboard doesnt match with the actions that i
need to do, it says out to pros when its me who needs to pick a pro"* and *"that box at the
top doesnt need that much text"* — and they had the same root: the band was describing **what
the platform had done** rather than **whose court the ball is in**.

The client Requests band used five labels: `YOUR TURN`, `NOTHING OPEN`, `ALL DONE`,
`BOOKED IN`, `WITH YOUR PRO`, `OUT TO PROS`. Three of those are the same state — waiting —
spelled three ways, so the reader had to infer from each one's phrasing whether anything was
expected of them. "Booked in" is genuinely ambiguous about that: it sounds like a result, and
a result sounds like something you might need to act on.

**The grammar now has three shapes, and a client learns all of it in one glance:**

- `YOUR TURN` — something is blocked on them. **The only branch that paints orange.**
- `WAITING ON <who>` — it is on somebody else, and we name who (`WAITING ON JAMES`,
  `WAITING ON PROS`).
- `ALL DONE` / `NOTHING OPEN` — settled; nobody is waiting on anybody.

Two structural rules hold it together, and both exist because the first version of this band
violated them:

**Whose turn it is is a fact about the job, never a fact about the UI.** The band read
`attnRows.length > 0` — the *dismissal-filtered* list — and `bids` was in `PERMANENT_ATTN`, so
one press of × on "3 pros have sent you an estimate" permanently removed the row and dropped
the band to its last branch: `OUT TO PROS`, printed over a screen full of estimates waiting to
be picked. Nothing threw, the estimates were right there, and the only wrong thing on the page
was the sentence a person reads first. The flag is now on the row (`turn?: boolean`), one
derived predicate (`clientTurn`) answers the question, and the band and both copies of the
request-switcher chip all read that one answer. `tools/check_mounts.py` needles the code shapes
rather than the name, because three of nine occurrences of `clientTurn` in that file are prose
and **a needle a comment can satisfy is not a needle.**

**A turn row is not dismissible.** The filter checks `a.turn` *before* it checks the key, which
means dismissals already written to storage stop biting the moment it ships — no migration,
nothing to clear. The × is hidden on those rows in both the band and the card, so the rule
leaves no dead control behind. And turn rows partition to the front of the list, so the row the
band hoists and the state the band names are always about the same thing. Enforcing it in the
filter rather than by keeping a key out of `PERMANENT_ATTN` matters: remembering to keep the key
out is exactly the remembering that failed.

The text cut follows from the same move. The band is now **label + one line**, so anything
load-bearing had to move *into* the hero — the balance figure and the suggested visit time were
both living in a second sentence that no longer renders. One exception survives: a failed
payment release keeps a `detail` line, because that explanation cannot compress to a headline
and the attention card below renders `.slice(1)`, so when it is row 0 there is nowhere else for
it to appear at all.

**The contractor dashboard has not been converted yet** and still uses its own label set. When
it is, it gets the same three shapes with the roles swapped (`WAITING ON THE CLIENT`), or the
two dashboards teach two vocabularies for one fact.

## Law of Proximity — the law this document originally MISSED

The first version of this page scored fourteen laws and had no Proximity row. That is the
most interesting omission in the file, because Proximity is the law that governs the thing
the owner actually asked about — *"spacing and good placement of buttons and info that
belongs together"* — and because the project had already built the right tool for it and
then not used it.

**The finding, measured rather than asserted.** `--ff-s1` through `--ff-s10` exist in
`main.tsx` as a proper 4px-based scale. Across `src/`, single-value spacing declarations in
style objects (`gap`, `padding*`, `margin*`, `rowGap`, `columnGap`) numbered **1731**. Of
those, **39** used a token. **1.5% adoption** — worse than the orange ramp's 4%, and for the
same structural reason: a developer writing an inline style object has the literal in reach
and the token two files away.

**Why this is Proximity and not tidiness.** Proximity says a reader infers grouping from
distance alone, before reading a word. That makes the *ratios* between gaps the carrier of
meaning, not the absolute values — a label 6px above its field and 24px below the previous
field reads as one group; at 12px and 14px it reads as five loose rows. Ratios survive only
if the numbers come from one scale. 1731 independently-chosen numbers cannot express a
ratio, which is why the symptom is the vague "this page feels unorganised" rather than any
single visible defect. **This is also why it could never have been found by looking.**

**Two things were deliberately NOT done.** A full migration was rejected: most of the 1731
are correct-looking numbers whose nearest token is 2–3px away, and moving them all would
have been an un-reviewable visual redesign on a platform that takes money. And `rem` was not
converted to `px`: the scale is in px while the call sites are overwhelmingly in `rem`, which
is a real finding on its own — `--ff-font-scale` is 1.1, so `1rem` is ~17.6px and a `rem`
call site and a px token *drift apart as the user changes their text size*. Reconciling that
is a separate decision about whether spacing should scale with type at all, and it is
recorded here as open rather than guessed at.

**What was done instead: migrate only the provably-safe tier, then ratchet.**
`tools/migrate_spacing.py` snaps a literal to a token only when it is already within 0.5px
of that token's value — i.e. where the swap is a spelling change and cannot move a pixel. It
prints every refusal with a reason. `SPACING_BASELINE` in `check_ux.py` then holds the line:
may fall, never rise.

**And the ratchet has fallen three times without a single migration pass**, which turned out
to be the real lesson. 1503 → 1486 came from converting 13 dialogs to `.ffu-scrim` /
`.ffu-modal`, which deleted their hand-rolled overlay and card style objects outright and
every `padding: "1.5rem"` inside them. 1486 → 1481 came from moving three read pages' titles
into `<PageTitle>`. 1481 → 1478 came from the last two ordinary centred dialogs
(`ProfileCompleteCelebration`, `FreddyRewind`) moving onto that same modal primitive. **Three
falls, three by deleting a hand-rolled layout — treat that as the rule, not a coincidence.**
**Proximity improves fastest when a layout moves to a shared primitive,
not when a literal is swapped for a token one site at a time** — because the primitive
decides the ratios once, for everything that mounts it. The token scale is how a primitive
spells its spacing; it was never going to be how 1731 call sites got fixed.

---

# Violations — what the 2026-11-08 pass fixed, and what is still open

The six below were the ranked list when this document was first written as a doc-only audit.
Four of them were then fixed in the same day's build pass. **The original finding text is kept
for each, because a fix you cannot read the reason for is a fix someone undoes** — and three of
these were already undone once by an edit that looked harmless.

## 1. ✅ FIXED — keyboard focus was effectively unstyled outside the home page

*The finding:* `:focus-visible` appeared in **two files only** — `Home.tsx`
(`:664,:758-760,:775`, done properly: `:focus` kills the outline and `:focus-visible` restores
a 2px orange ring, with the ordering reasoned at `:755`) and `OverhaulNotice.tsx:198` (a
border-bottom, not a ring). **`ui/uiStyles.ts` contained no focus rule at all**, so every
shared `Button`, `Row`, `IconButton`, `Pill` and `Stepper` — i.e. all three dashboards — fell
back to the browser default ring: technically visible, unbranded, and close to invisible on
navy in some browsers.

*What the fix actually had to be, which is not what the finding assumed.* "One rule in the
shared sheet" was only half of it. A sweep found **14 files carrying an inline
`outline: "none"` with no ring anywhere in the file** — `ChatWidget`, `NewRequest`,
`ProfileBar`, `DeleteAccount`, `TwoStepPanel`, `Footer`, `VerifyCodeModal`, `DashSearch`,
`JobChat`, `Login`, `ContractorOnboarding`, `UpdatePassword`, `ClientOnboarding`, `GetQuote`.
**An inline `style` attribute beats the injected stylesheet**, so no sheet rule could ever have
restored those rings. The 14 inline declarations were **removed**, not overridden. (Three other
files merely *mention* `outline:none` in prose, and `Home.tsx` suppresses it and re-draws it
correctly — all four are legitimate and were left alone.)

Then two rules, in the two places that cover everything:

- **`ui/uiStyles.ts:32-78`** — `:focus-visible` on `.ffu-btn`, `.ffu-row`, `.ffu-iconbtn`,
  `.ffu-jobchip`, `.ffu-step` and links/buttons inside `.ffu-sheet`. `:focus-visible` and
  never `:focus`, because `:focus` fires on a mouse click too and would leave an orange ring
  sitting on whatever you last clicked. There is deliberately **no `:focus{outline:none}`
  anywhere in that file**.
- **`main.tsx`**, the global field rule, immediately after `input, select, textarea
  { max-width: 100% }` — `box-shadow: 0 0 0 3px var(--ff-accent-soft)` on `:focus` plus
  `outline: 2px solid var(--ff-accent-400); outline-offset: 2px` on `:focus-visible`.
  **`box-shadow` and not `border-color`**, because those field style objects set the `border`
  **shorthand** inline and the shorthand would win. Checkboxes and radios are excluded, the
  same carve-out the `pointer: coarse` block makes.

`--ff-accent-400` is used here **on purpose and only here**. It is the hover step of the ramp
and is wrong for a surface colour, but a focus ring is the one thing that should be the
brightest step available.

**Now gated:** `tools/check_ux.py` checks (2) and (3) — the shared sheet must contain a
`:focus-visible` rule, and no file may kill the outline without re-drawing it.

## 2. ✅ FIXED — 971 raw orange literals, now 18, which is the floor

*The finding:* 982 raw orange literals across 81 files (524 `#ea6b14` + 458
`rgba(234,107,20…)`) against 45 uses of the whole accent ramp — ~4% token adoption. This
defeats the Von Restorff ration *and*, because `--ff-c10` is `#ea6b14` in dark but `#d65f10`
in light, renders the dark-mode orange on the off-white ground in all 81 files. A live bug,
not untidiness: nothing throws, and you find out by switching the theme and looking.

(971 was the count once comment prose was excluded, which is the number the ratchet uses.)

**`tools/migrate_orange.py` swapped 875 of them across 78 files, mechanically, with zero
visual change in dark mode.** Two substitutions, both exact:

```
#ea6b14              ->  var(--ff-c10)
rgba(234,107,20,A)   ->  rgba(var(--ff-accent-rgb), A)      alpha preserved
```

**The second one is why `--ff-accent-rgb` exists, and the original finding got this wrong.**
It proposed folding the rgba tints onto `--ff-accent-soft` / `--ff-accent-line`. Those are
0.12 and 0.32; the tree used **15 distinct alphas**, and some are load-bearing — the
photo-pulse keyframe animates `.55 → 0`. Folding 451 sites onto two values would have been a
visual redesign wearing a token migration's clothes. `--ff-accent-rgb` (`234,107,20` dark /
`214,95,16` light) lets every alpha survive the move. **`-soft` and `-line` must stay spelled
out as literals** — a `var()` inside a `--ff-*` declaration is the `.ff-on-dark` alias trap,
and `check_tokens.py` now fails on it.

**The 96 that remained each needed a per-site human decision**, and the script refuses to
touch them by design, printing every one with `file:line` and a reason. The hand pass over
them was done the same day and took the count to **18**. Here is what the 96 were, and what
happened to each group — the second column is the part worth keeping:

| was | what it was, and how it resolved |
|---|---|
| 78 | **JSX/SVG presentation attributes** — `color=`, `stroke=`, `fill=`. `var()` support in a presentation attribute is uneven enough that a token passed that way can draw an **invisible icon**. **68 of the 78 were one component.** `Ic` took a `color` prop and spent it on `stroke={color}`, so every caller that wanted a themed icon had to hand a token to an attribute. Fixing `Ic` once — it now renders the constant `stroke="currentColor"` and turns the caller's `color` into a real CSS `color` declaration — made all 68 mechanically swappable in a single pass. **10 left**, each a raw `<svg>` rather than an `Ic`, which is still the original hazard and still refused |
| 9 | **custom-property declarations** in `main.tsx` — the token definitions themselves. **All 9 remain, permanently.** They are *supposed* to be literals; see the alias trap above, and `check_tokens.py` fails if one becomes a `var()` |
| 7 | **canvas / imperative / module constants.** **4 remain** — `ctx.fillStyle` in `FreddyRewind`, where `var()` never resolves on a canvas at all. The `el.style.borderColor` handler and the two `const ORANGE =` were real DOM/CSS and went |
| 2 | **a standalone document** — `ClientDashboard`'s printed receipt is a full `<!doctype html>` string opened in a new window. **Both remain, permanently.** It has no `:root`, so a `var()` there is not a fix, it is a blank |

**The reusable lesson is the 78 → 10 row, and it is not about orange.** A refusal list of 78
individually-justified sites looked like 78 judgement calls, and 68 of them were one
component's API making the hazard unavoidable for its callers. **When a refusal category is
large, check whether it is one mechanism before accepting it as N judgement calls.** The
corollary is a rule now in `CLAUDE.md`: a component that takes a colour must spend it on a
CSS declaration, never on a presentation attribute — because `currentColor` is the one value
that is universally supported in an attribute *and* defers to CSS.

**18 is believed to be the floor**, and the four remaining groups (10 raw-SVG attributes, 9
token declarations, 4 canvas, 2 the receipt — plus 3 of the 10 being `ui/Mark.tsx`, which is
a permanent exception documented in its own docstring) each rest on a fact that is not going
to change. That changes how to read a failure here: at 96 a rise meant someone typed a
literal instead of a token, which is ordinary drift. At 18 it much more likely means one of
the four hazards has been reintroduced — a `var()` in a `--ff-*` declaration, a token handed
to canvas, or a token in a presentation attribute. **Read the new site before lowering
anything.**

**Now gated:** the `check_ux.py` ratchet, `BASELINE = 18`, tight against the tree. It may fall
and never rise. Re-run `migrate_orange.py` after any hand pass to see what is left; it is
idempotent.

## 3. ✅ FIXED — the tap floor was opt-in, and exactly one element opted in

*The finding:* the 44px floor applied to `a.ff-tap, label.ff-tap` — opt-**in**, with one
element in all of `src/` opting in (`ui/Pass.tsx:108`). Every other tappable link and label on
the platform was under the thumb-target floor on a phone.

The floor is now **48px** (44 is the published minimum; 48 is what iOS actually ships for a
list row, it matches `--ff-h-row`, and the owner asked for generous), and it is **opt-out** for
`<a>` and `<label>` via `.ff-tap-auto`. **The direction is the whole argument:** a missed
opt-in is an invisible accessibility failure, a missed opt-out is a visibly too-tall link
someone fixes in a minute.

**The restore rule beneath it is not a refinement — it is what makes the floor safe to apply at
all.** `min-height` does nothing to a plain inline element, so the floor needs `inline-flex` to
bite; but an inline-flex element will not break its text across lines, so a blanket floor on
`a` turns every link inside a sentence into an unwrappable 48px box that overflows its column.
On the legal pages, where whole clauses are links, that is worse than the bug being fixed. So
prose links are restored to `inline`, keyed on the **container** — `:where(p, li, h1..h6,
blockquote, dd, dt, figcaption, small, label) a:not(.ff-tap)` — because the container is the
only thing that distinguishes a link that is a control from a link that is a word. `:where()`
so the restore carries **zero specificity** and the single class `.ff-tap` can still beat it;
with a plain descendant selector the restore would be 0,0,1,2 and the escape hatch would be
silently dead.

`.ff-tap` did not become dead when the default flipped — **it changed jobs.** Its only job now
is forcing the floor back **on** for a control link that happens to sit inside one of those
prose containers.

**And then the floor turned out to cover only ONE AXIS, which is finding 1 of the later pass
the same day.** `min-height: 48px` says nothing about width, so every control whose content is
narrow — an icon, a glyph, a chevron — passed the floor as a **tall sliver**. `FreddyRewind`'s
close `×` was about 14px wide and 48px tall. Home's two carousel arrows were worse, and worse
in an instructive way: they are declared `30px` square, and they rendered as a **30×48 pill**,
because **`min-height` beats `height` outright — they are different properties, not competing
selectors.** Specificity never enters it, so nothing in `Home.tsx` looked wrong and the
component's own declaration simply had no say. **A component can be mis-sized by a rule two
files away that it appears to override.**

Both fixes set the missing axis explicitly, and they deliberately land on **different numbers**,
which is the part worth keeping. `.ffu-iconbtn` goes to 48px square — it is the generic icon
button and 48 is what the floor already promised. The carousel arrows go to **44**, because
`.ff-ba-knob` sitting between them is already 44, and 48 would make the arrows the largest
circles in a component whose primary control is the knob; two stacked 48px circles also eat
~53% of the image height on a 360px-wide phone, where the image *is* the content. The 44 is
restated on the class so it outranks the element-level 48 from `main.tsx` (a class beats a type
selector). **The published minimum is a floor, not a target** — Fitts says make the target big
enough to hit, not make every target the same size as every other.

## 4. ✅ FIXED — `ServicePicker` hand-rolled its focus ring in event handlers

*The finding:* `ServicePicker.tsx:70` set `outline: "none"` and rebuilt the ring in imperative
`onFocus`/`onBlur` handlers (`:63-64`) mutating `style.borderColor` and `style.boxShadow`
directly. Three faults, and they compound: `onFocus` fires for mouse clicks too, so clicking
produced a keyboard affordance; the mitigation sat two handlers away from the thing it
mitigated, so deleting either one removed the indicator silently; and the hardcoded orange was
`#ea6b14`, so focusing the field painted the **dark-mode** orange in light mode.

Now two CSS rules (`:81-82`): `.ff-svc-q:focus` carries the border and shadow — `:focus` is
correct for *that* pair, because a clicked field should look focused, you are about to type —
and `.ff-svc-q:focus-visible` layers the keyboard-only ring on top.

**This is why `check_ux.py`'s outline check is scoped to the same file.** Cross-file reasoning
("the ring comes from the global sheet") is exactly the argument this component made by
accident. If a file kills the outline, that file shows the ring.

## 5. ⬜ OPEN — Goal-Gradient is unverified

`Stepper` exists in `components/ui/`, but nothing establishes that every multi-step flow mounts
a progress indicator. `ClientOnboarding` is a 3-step signup; `ContractorOnboarding` is longer.
Worth one pass to confirm each shows where you are and how much is left. **Not mechanically
checkable** — "this flow has steps" is not greppable.

## 6. ⬜ OPEN — Jakob's Law is nowhere

Not a defect, an absence: no doc records "use the control people already know" as a principle,
so a future session has no written reason not to invent a novel one. The highest-value place to
hold this line is any screen in the payment path, where an unfamiliar control reads as
untrustworthy rather than merely confusing.

---

# The two phantom checkers, and the six that now exist

**`check_tokens.js` and `check_rhythm.js` never existed.** Both were cited as live mechanical
gates — the root `CLAUDE.md` said *"`check_tokens.js` asserts 30/30"* and *"`check_rhythm.js`
fails on two adjacent bands landing on the same colour"*, and `docs/brand-and-motion.md`
repeated both claims as though they ran. `tools/` contained exactly two files: `ship.py` and
`check_mounts.py`. There was no `.js` checker anywhere in the repo outside `node_modules`.

A third was specified and **deliberately not built**: `check_rhythm.py`, the real version of
the phantom. Home's bands mix CSS classes with inline `<div>` backgrounds, and two `--ff-bg`
bands already sit near each other at `Home.tsx:1321` and `:1367`, so it would have been red
on arrival with nothing to do about it. **A gate that cries wolf is a gate someone learns to
skip**, and that costs more than the check was worth. The refusal is recorded in
`tools/check_ux.py`'s docstring so the next person reaches the same conclusion faster
instead of reaching the opposite one.

This is the failure mode `CLAUDE.md` already warns about in its own words, after `.github/`
turned out never to have existed: **"Treat a documented check as absent until you have seen the
file."** It happened again, in the same file, about different checks. **Keep applying that rule
to this page too** — including to the three checkers described below.

## What exists now

| file | asserts | shape |
|---|---|---|
| `tools/check_mounts.py` | 21 critical-mount needles across 7 files | enumerated — the list is the point |
| `tools/check_tokens.py` | every light override restored in `.ff-on-dark` (34/34); no `var()` in any `.ff-on-dark` declaration (37, none aliased) | **derived from the stylesheet** |
| `tools/check_ux.py` | the orange ratchet (`BASELINE = 18`); the spacing ratchet (`SPACING_BASELINE = 1478`); a `:focus-visible` rule in `ui/uiStyles.ts`; no `outline:none` without a `:focus-visible` sibling in the same file; all three display preferences answered in `main.tsx`; the hairline ratchet (`HAIRLINE_BASELINE = 21`) | derived |

(Three files, six checks: `check_ux.py` carries Von Restorff, Proximity, the hairline law, the
display preferences and both halves of the focus rule.)

**The three ratchets and the three absolutes are not a style choice — the shape follows from the
population.** Orange, spacing and hairlines each have an **irreducible remainder** that is
correct and will never reach zero: raw-SVG presentation attributes and the `Mark` logo; hundreds
of literals 2–3px from their nearest token whose migration would be an unreviewable redesign;
21 mixed ternaries whose two branches disagree about whether a border is a signal. A "must be 0"
on any of those three is permanently red, and *a permanently-red check teaches the reader to
ignore the whole report*. The shared focus rule, the unringed `outline: none` and the three
display preferences can all genuinely be zero / present, so they are absolutes. **Don't ratchet
something that can be zero, and don't demand zero of something that can't be.**

**One cross-script constraint worth knowing before editing either:** `migrate_hairlines.py`
imports `_strip_comments` and `_doc_lines` **from** `check_ux.py`, so the hairline needles are
duplicated in the checker deliberately. Importing them the other way would be a cycle.

All three run in `tools/ship.py` before it will push (gate 4b, `check_style_guards()`) and in
`.github/workflows/typecheck.yml` on push, PR and the nightly schedule, each with
`if: always()` so one failure doesn't hide the others.

**`check_tokens.py` and `check_ux.py` are derived rather than enumerated on purpose.** A
checker holding a hand-maintained list of 30 token names is a second copy of the thing it
checks, and it rots the same way the doc claiming it existed did. Both read the real
stylesheet and compute the assertion.

**Both were negative-tested in both directions, and the testing found a real hole in each.**
That is the argument for doing it: a checker nobody has seen fail is indistinguishable from
`check_tokens.js`.

- `check_tokens.py` returned **green** on an injected `--ff-c60: var(--ff-bg);` because its
  dict comprehension kept only the *last* declaration of a repeated token. Fixed by iterating
  a **list of pairs** — reasoning in `docs/brand-and-motion.md`.
- `check_ux.py`'s comment stripper was `re.sub(r"/\*.*?\*/", …, re.S)`, and every file picker
  in this tree writes `accept="image/*"`. **That `/*` opened a block comment the regex ran to
  the next genuine `*/`, hundreds of lines later**, swallowing every orange literal in between
  — the ratchet read 95 against a tree holding 96, and `migrate_orange.py` reported two live
  `color="#ea6b14"` props as "inside a comment". Replaced with a scanner that tracks string
  state, blanks comment bytes while **preserving length and line structure exactly**, and
  deliberately does *not* treat backticks as string delimiters, because `main.tsx`'s entire
  global stylesheet is one template literal whose CSS comments are real comments. The two
  scripts share that one scanner by import.

## Why comment prose is stripped before the ratchet counts

Three comments in this tree discuss the orange literal **by name** — `Home.tsx:473` explaining
why the hero marks are a knowing exception to once-per-screen, `ContractorDashboard.tsx:50` and
`:3217` explaining a value-blind orange already fixed, plus `main.tsx:88` describing the
migration itself. Counting those would mean **the ratchet could never reach them: the only way
to lower the number would be to delete the explanation.** A literal in prose renders nothing.

The first run of `migrate_orange.py` learned this the hard way — it rewrote all three comments
into *"a literal `var(--ff-c10)` here would have…"*, which is self-contradicting nonsense that
had to be undone by hand. Both tools are comment-aware now.

## One checker was designed and REJECTED, and the rejection is part of the spec

`check_rhythm.py`, asserting Home's bands alternate ground/surface. **Not built.** The bands are
a mix of CSS classes (`.ff-services`, `.ff-how`, `.ff-about`) and inline `<div>` backgrounds,
two `--ff-bg` bands already sit near each other at `Home.tsx:1321` and `:1367`, and resolving
JSX render order across ~1,400 lines is fragile. It would have been **red on arrival**, and *a
gate that cries wolf is a gate someone learns to skip* — which costs the three checks that do
work. Same treatment `CLAUDE.md` gives the rejected "feature table has 0 rows" sweep.

The six remaining laws in the `CLAUDE.md` block — Miller's cap, Doherty's 400ms, Tesler,
Postel, Occam, Hick — are judgement calls about ordering and wording. A regex cannot hold them,
and pretending otherwise would be worse than the honest *"enforced by whoever remembers it."*


## Formerly always-loaded in CLAUDE.md (moved verbatim 2026-11-11)

These lines sat in the root CLAUDE.md under "UX laws" and were loaded every turn. They were moved here unedited — nothing was deleted — because `tools/check_ux.py` enforces them mechanically and they cost ~20 KB of context on every session, including sessions that never touch styling.

Nine UX laws were already enforced here, discovered one outage at a time and recorded as bare mechanics with no name. **Named 2026-11-08, because an unnamed rule cannot be argued with, gets re-derived instead of reused, and cannot be checked** — all three of which have already happened to the colour tokens. The rules that must hold every turn:
- **Fitts: `--ff-h-ctl` is 44px on desktop, and the `@media (pointer: coarse)` block in `main.tsx` raises the floor to 48px on touch.** The **16px `!important` font floor in that block is load-bearing, not sloppy** — iOS Safari zooms the viewport on any field under 16px, `--ff-font-scale` is 1.1 so inline `.85rem` lands at ~15px, and the size is written inline at ~40 call sites where an inline style beats the sheet. That bug *was* "bidding doesn't work on my phone". Checkboxes and radios are excluded from both rules on purpose. **The floor is 48px and opt-OUT as of 2026-11-08** (44 is the published minimum, 48 is what iOS ships for a list row and matches `--ff-h-row`); it was `a.ff-tap, label.ff-tap` — opt-**in**, with exactly ONE element in all of `src/` opting in, so every other tappable link and label was under the thumb floor. The escape hatch is `.ff-tap-auto`, and **the direction is the argument**: a missed opt-in is an invisible accessibility failure, a missed opt-out is a visibly too-tall link someone fixes in a minute.
- **⚠️ THE TAP FLOOR HAS TWO AXES AND THAT BLOCK ONLY SETS ONE (2026-11-08).** `min-height: 48px` says nothing about width, so an icon, glyph or chevron button passes the floor as a **tall sliver** — `FreddyRewind`'s close × was ~14px wide and 48px tall, and Home's carousel arrows were declared `30px` square and rendered as a **30×48 pill**. Note *why* the arrows' own declaration lost: **`min-height` beats `height` outright because they are DIFFERENT PROPERTIES**, not competing selectors, so specificity never enters it and nothing in that file looked wrong. A component can be mis-sized by a rule two files away that it appears to override. **Set the missing axis explicitly, and pick the number locally:** `.ffu-iconbtn` is 48px square (the generic icon button, matching what the floor already promised), but the carousel arrows are **44**, because `.ff-ba-knob` beside them is already 44 and 48 would make the arrows the largest circles in a component whose primary control is the knob — plus two stacked 48px circles eat ~53% of the image height on a 360px phone, where the image *is* the content. The 44 is restated on the class so it outranks the element-level 48. **The published minimum is a floor, not a target.**
- **The prose-link restore under that floor is NOT a refinement — it is what makes the floor safe to apply at all.** `min-height` does nothing to an inline element so the floor needs `inline-flex`, but an inline-flex element will not wrap its text, so a blanket floor on `a` turns every link inside a sentence into an unwrappable 48px box that overflows its column — on the legal pages, where whole clauses are links, worse than the bug being fixed. Prose links are restored to `inline`, keyed on the **container** (`:where(p, li, h1..h6, blockquote, dd, dt, figcaption, small, label) a:not(.ff-tap)`), because the container is the only thing distinguishing a link that is a control from a link that is a word. **`:where()` so the restore carries ZERO specificity** and `.ff-tap` can still beat it — with a plain descendant selector the restore would be 0,0,1,2 and the escape hatch would be silently dead. `.ff-tap` did not become dead when the default flipped, it **changed jobs**: forcing the floor back on for a control link inside a prose container.
- **Von Restorff: orange appears EXACTLY ONCE per screen, and only when the answer is "you."** Stated twice and independently — at the token level (`main.tsx:60-76`: "`--ff-c10` … **Reserved for ONE action per view**"; "reaching for orange a third time in a section, the answer is `--ff-c30`"; "**use the ramp rather than a raw hex**") and at the component level (`ui/StateLine.tsx:12-25`, the gate). A waiting screen has no orange anywhere — that is what makes orange legible as a call to action elsewhere. Wanting a second orange thing means you want `wait` or a neutral `Pill`. Both statements were losing badly — 971 raw orange literals across 80 files against ~45 uses of the entire accent ramp, ~4% token adoption — and this is a live **light-mode bug**, not untidiness: `--ff-c10` is `#ea6b14` in dark but **`#d65f10` in light**, so every literal renders the dark-mode orange on the off-white ground, with nothing thrown. **`tools/migrate_orange.py` took it 971 → 96 on 2026-11-08, a hand pass the same day took it to 18, and `tools/check_ux.py` ratchets it (`BASELINE = 18`, may fall, never rise).** **Never add another — use `var(--ff-c10)` (or `--ff-accent-500`), NOT `--ff-accent-400`**, which is the hover step (`#f78b3d` dark) and correct only for a focus ring. **18 is the FLOOR, and all four remaining groups are permanent:** 10 raw-`<svg>` presentation attributes (3 of them `ui/Mark.tsx`, a documented permanent exception — a mark whose accent shifts with the theme is a different logo), 9 custom-property declarations in `main.tsx` (the alias trap), 4 `ctx.fillStyle` in `FreddyRewind` (`var()` never resolves on a canvas), 2 inside a `<!doctype html>` receipt string that has no `:root`. **So read a rise here differently than before:** at 96 it meant ordinary drift, at 18 it much more likely means one of those four hazards has been reintroduced. Re-run the script after any hand pass; it is idempotent and prints a reason per site.
- **Miller / Serial Position: the attention list is capped (3 client, 4 contractor) so push order decides what a human sees.** Money-gating rows go first. A capped list makes ordering a correctness question, not a preference.
- **Doherty: feedback inside ~400ms, from the shared primitives** (`.ff-sk`, `.ff-enter` at 220ms, `.ff-btn-spin`) — never a new per-page spinner. `.ff-lift` stays gated to `(hover: hover) and (pointer: fine)`; on touch, `:hover` sticks after a tap.
- **Tesler: the platform absorbs the complexity, never the user.** `contract_ready()` and `job_money_block()` return a plain-English reason rather than a boolean for exactly this reason, and the one-predicate rule is the same law applied to four surfaces. Corollary already in this file: **a control that can never succeed is worse than no control.**
- **Postel: liberal in what we accept, strict about what we claim.** `tidyDescription()` normalises and never rewrites; `compressImage()` returns the original on every failure path. But **a failed read is still not an empty result** — being liberal about input must never become confident about absence.
- **Occam: `StateLine` has four states and refuses a fifth.** Don't add one.
- **Hick: a long list gets SEARCH, not categories.** `ServicePicker` collapses 36 services to one typed word; chunking would only have turned one 36-way decision into two 6-way ones.
- **Proximity: things placed close together are read as one group, so the RATIOS between gaps carry the meaning — which means they must come from one scale.** `--ff-s1..s10` exist in `main.tsx` and were used by **39 of 1731** single-value spacing declarations in `src/` (1.5% — worse than orange's 4%). **This law was MISSING from the first version of the audit**, and it is the one that produces "this page feels unorganised" with no single visible defect, which is why nobody found it by looking. `tools/migrate_spacing.py` snaps a literal to a token **only when it is already within 0.5px** of it, so the swap cannot move a pixel; `check_ux.py` ratchets the rest (`SPACING_BASELINE`, may fall, never rise). **A full migration was deliberately refused** — most of the 1731 are plausible numbers 2–3px from their nearest token, and moving them all is an unreviewable visual redesign. **Open and unresolved: the scale is in px, the call sites are in `rem`, and `--ff-font-scale` is 1.1** — so a `rem` call site and a px token drift apart as the user changes their text size. Don't paper over that with a conversion; it is a real decision about whether spacing should scale with type.
- **Spacing improves by moving a layout onto a SHARED PRIMITIVE, not by swapping literals for tokens one site at a time.** All three falls in the ratchet so far came that way and none was a migration pass: 1503 → 1486 from converting 13 dialogs to `.ffu-scrim`/`.ffu-modal`, which deleted their hand-rolled overlay and card style objects whole; 1486 → 1481 from moving three read pages' titles into `<PageTitle>`; 1481 → 1478 from the last two dialogs. **Three falls, three by deleting a hand-rolled layout — treat that as the rule, not a coincidence.** The primitive decides the ratios once for everything that mounts it; the token scale is how a primitive **spells** its spacing.
- **⚠️ THE FOUR STATUS HUES ARE `--ff-success` / `--ff-warn` / `--ff-danger` / `--ff-info`, AND A RAW LITERAL IS WRONG IN *BOTH* THEMES, NOT ONE (2026-11-08).** This is the orange bug again in four more colours, found while aligning Contractor and Admin to Client, and it was worse: the same semantic colour was spelled two ways **inside one file** — `color:"#22c55e"` on one line and `color:"var(--ff-success)"` forty lines down — so it wasn't even cross-file drift you could blame on two authors. **Read the pairs as a SET and the reason is visible: the LIGHT value is DARKER than the dark value** (`--ff-success` #86efac dark / #15803d light; `--ff-warn` #fbbf24 / #b45309; `--ff-danger` #f87171 / #dc2626; `--ff-info` #93c5fd / #2563eb), because dark mode needs a pale hue to carry on navy and light mode needs a deep one to carry on off-white. **The literals sit BETWEEN the two**, so `#22c55e` is neither #86efac nor #15803d — wrong green on navy *and* wrong green on off-white. Orange at least looked right in dark mode. `tools/migrate_status.py` took the three dashboards to **ZERO** (99 sites: danger 41, success 36, warn 14, info 8) and reuses `migrate_orange._classify` **verbatim** — it is colour-blind by construction, which is the test of whether it was the right shape. **⚠️ THE ONE HAZARD NO REGEX CAN SEE IS A FILLED BUTTON'S PAIRED INK:** `background:"#22c55e", color:"#06210f"` is fine as near-black on mid-green, but rewrite only the background and light mode becomes near-black on #15803d, about **1.3:1**. **The correct ink for all four hues in both themes is `var(--ff-bg)`** — it is the page ground, so it is dark when the hue is pale and pale when the hue is dark, by construction. **All seven such pairs were fixed BY HAND BEFORE the script's first run**, so it saw none of them; that order is the only safe sequence, because a regex cannot tell a filled button from a tinted chip. **Grep `background:\s*"#\(22c55e\|f59e0b\|ef4444\|3b82f6\)"` before pointing `--all` at new files** — ~219 sites remain outside the dashboards, *including filled buttons in `ContractPanel` and `MilestonePanel`, the two highest-risk money surfaces on the platform*. Those want a reviewed pass, not a flag. The four `-rgb` triplets in `main.tsx` are **migration tokens** on the `--ff-accent-rgb` precedent (54 alpha tints across 15 distinct alphas; folding those onto two named steps would be a redesign wearing a migration's clothes) — a NEW tint wants a plain `var(--ff-success)`. And **an unknown status gets `rgb(var(--ff-muted))`, never one of the four**: a colour that claims a meaning for a state we have no entry for is a lie, and the `#94a3b8` it replaced sat at 2.6:1 on the off-white ground.
- **TEN checks now run mechanically — `tools/check_ux.py`, built 2026-11-08.** (1) the orange ratchet, (2) a `:focus-visible` rule present in `ui/uiStyles.ts`, (3) no `outline: none` without a `:focus-visible` sibling **in the same file**, (4) the spacing ratchet, (5) all three display preferences answered in `main.tsx`, (6) the hairline ratchet, and four added the same day: **(7) every `backdrop-filter` carries its `-webkit-` twin FIRST, (8) every bottom-fixed surface answers the home-indicator inset, (9) no `transition: all`, (10) the status-colour ratchet (`STATUS_BASELINE = 219`).** All ten are self-clearing (a ratchet has a reachable green state; "must be 0" would not). **Unlike orange's 18, 219 is NOT near its floor** — so a rise there still means ordinary drift, where a rise in the orange ratchet now most likely means one of its four permanent hazards came back. It sits beside `check_mounts.py`, one copy, imported by `ship.py` and run standalone in CI. **The same-file scope on the outline rule is deliberate** — cross-file reasoning ("the ring comes from the global sheet") is exactly the argument `ServicePicker` made by accident, where the mitigation sat two handlers away from the thing it mitigated. If a file kills the outline, that file shows the ring. **Note which laws got which shape:** the four that are populations with an irreducible remainder (orange, status colour, spacing, hairlines) are **ratchets**, and the six that can genuinely be zero (the shared focus rule, the unringed outline, the display preferences, the prefix, the inset, `transition: all`) are **absolutes** — don't ratchet something that can be zero, and don't demand zero of something that can't be. **Checks (7)–(9) each pair a per-SITE window, not a per-file count** — a file with three prefixed and three unprefixed declarations satisfies a count while pairing none of them, and check (8)'s window stops at the first `}` so one rule cannot borrow the next rule's answer. **Check (5) is also the one that admits what it cannot see** (the alpha of a frosted ground, which no regex decides) — a check that states its blind spot in its own docstring is worth more than one that lets the reader assume it covered everything. `migrate_hairlines.py` imports `_strip_comments` / `_doc_lines` **from** `check_ux.py`, so the hairline needles are duplicated in the checker on purpose: the other direction would be an import cycle.
- **The other six remain judgement calls, enforced by whoever remembers them.** Miller's cap, Doherty's 400ms, Tesler, Postel, Occam and Hick are about ordering and wording; a regex cannot hold them, and pretending otherwise is worse than saying so.
- **Keyboard focus is styled app-wide as of 2026-11-08, and the fix was NOT just "one rule in the shared sheet."** 14 files carried an inline `outline: "none"` with no ring anywhere, and **an inline `style` attribute beats the injected stylesheet**, so no sheet rule could have restored them — the 14 declarations were **removed**. Two rules then cover everything: `:focus-visible` on the primitives in `ui/uiStyles.ts`, and a global field rule in `main.tsx` using **`box-shadow`, not `border-color`**, because those field objects set the `border` **shorthand** inline and the shorthand would win. Checkboxes and radios excluded, same carve-out as the `pointer: coarse` block. **`:focus-visible` and never `:focus`** on the primitives — `:focus` fires on a mouse click and leaves a ring on whatever you last clicked.
- **Apple-ish means materials and feel, never the palette or the type.** Translucency, layered shadows, 0.5px hairlines, springy one-shot entrances, 48px targets, focus rings, bottom-sheet dialogs below 560px. Navy/orange and the Bebas-on-operated-surfaces split are **out of scope** by explicit decision. `ConfirmDialog` is the reference dialog. **15 of the 19 hand-rolled modals moved to `.ffu-scrim`/`.ffu-modal`/`.ffu-grab` on 2026-11-08, and the 4 left are shape constraints, not a backlog** — `OnboardingVideo` is a 55vw video panel, `OverhaulNotice` is a bottom bar plus a separate full-inset panel, `BidChat` and `JobChat` are chat panels bottom-aligned at *every* width. Converting any of those four changes how it looks, so it is a design decision. Per-file detail in `docs/brand-and-motion.md` → *The Apple material language*. A dialog whose body must reach the card's edge uses **`.ffu-modal-flush`** rather than re-rolling the card.
- **Three mechanics decide what a conversion may KEEP, and all three are one fact: an inline declaration beats the sheet, so the mobile sheet branch can only be overridden by accident.** Width and padding go in as `--ffu-modal-w` / `--ffu-modal-pad` **variables** — inline `maxWidth`/`padding` would beat the branch's own and un-sheet the dialog on a phone. An inline `border` **shorthand** beats `border-left/right/bottom: 0` and leaves a bottom sheet with four borders, no longer reading as attached to the device edge. An inline `animation` beats `ffu-sheet-in` and kills the slide-up. `ProfileCompleteCelebration` dropped its accent border and its bespoke `ffPop` for exactly those two reasons, keeping only its hand-painted navy gradient as a `--ff-glass` override. **And `.ffu-grab` is a CLAIM that the panel is dismissible** — mount it only where the scrim actually has an `onClick`, or the affordance is a lie.
- **`--ff-topnav-h` is MEASURED, not declared.** TopNav publishes its own rendered height on `:root` in px with a ResizeObserver; the `4.25rem` in `main.tsx` is a **first-paint fallback only**. Anything that must sit directly under the fixed bar reads the variable — never a constant, because the real height moves with the 560px breakpoint and with the user's text size. Three disagreeing hardcoded answers were already in the tree when this was added (a 3.75rem dashboard spacer, Home's 4.5rem padding, and a `--ff-h-nav: 42px` that nothing read at all, now deleted). **Write the measurement in px, never rem** — it is already resolved through `--ff-font-scale`, so re-expressing it in rem scales it twice.
- **`PageTitle` is the collapsing large title for READ pages, and ⚠️ mounting it on a dashboard is a bug** — TopNav hides itself on scroll there (`ff-nav-hidden`), so a bar parked at `top: var(--ff-topnav-h)` would float in the gap the nav just vacated. It tracks **h1s, never h2s**: it answers "which document am I in", which is why `UserAgreement` (two agreements on one route, both numbering from 1, both with a `14. Limitation of Liability`) is the page it exists for. **Multiple titles hand off** — an instance is stuck only when its own title has passed the nav *and* the next `.ffu-ptitle-h` in document order has not, read from the DOM each frame. The hysteresis is on its **own** edge only and the handoff edge is **exact**, or two fixed bars overlap or neither shows. Set `--ffu-ptitle-w` to the page's own column width.
- **TWO STACKED PIECES OF FIXED CHROME SHARE ONE SEPARATOR, AND THE LOWER ONE OWNS IT (2026-11-08).** A stuck `PageTitle` bar parks directly under the lifted nav and both carried a bottom hairline plus a shadow — two parallel lines 4px apart, which reads as a rendering fault rather than as structure. `PageTitle` puts **`ff-ptitle-stuck` on `<html>`** while any bar is stuck; `main.tsx` uses it to take the nav's `border-bottom-color` to `transparent` and its `box-shadow` to `none`. The lower edge is the one adjacent to the content, so it is the one actually separating anything. **The class comes from `PageTitle` (it owns the stuck state and is the only thing that knows) and the rule lives in `main.tsx`** beside the other two nav-border rules, because every decision about this nav's bottom edge belongs in one place. Scoped to `.ff-nav-lifted` — unlifted there is nothing to suppress.
- **`.ff-anchor` opts a subtree back into forced navy under light mode, and it is NOT dormant** — `main.tsx`'s own comment claimed nothing applied it while `ui/Pass.tsx` had been doing so all along via `forceNavy` (default true); `FreddyRewind` is the second user (corrected 2026-11-08). **What it is FOR: a subtree painted light-on-dark with LITERALS**, which cannot follow the theme, so its ground must not either — one class instead of re-tinting a dozen values. It is **not** a way to get navy because navy looks nicer there; that went the other way site-wide on 2026-08-24. Same staleness class as the `Button.tsx` press numbers, and nearly reintroduced *in the fix for it* — **grep before writing down that something is unused.**
- **A comment near a value must say WHERE the value lives, not what it is.** `Button.tsx`'s docblock restated the press as ".16s up, .1s down" for months after the numbers moved; prose beside code reads as authoritative, is checked by nothing, and the next person trusts it over the stylesheet. Same mechanism as the `check_tokens.js` and `.github/` claims this file carried. **⚠️ And the press has now DIVERGED: `.ffu-btn` releases on `.34s var(--ff-ease-spring)` while the three `.ffdash` sheets are still `.16s var(--ff-ease-out)`** — byte-identical to each other, as required, but no longer the same feel as the primitive. **That is an unresolved decision, not a pending sync.** Don't push the spring into the three sheets without answering whether an overshoot met fifty times a session is right for a dashboard; if it is, all three move in one edit.

---
