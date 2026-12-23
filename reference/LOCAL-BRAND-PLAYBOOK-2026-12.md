# Freddy Fix It — Local Brand Playbook

*Researched 2026-12-22. Supersedes the channel sections of `GROWTH-PLAYBOOK.md` (2026-09),
which assumed Facebook-only and predates the Nextdoor Canada launch and the Local Services
Ads eligibility finding. The six "moves" in that file are still the right manual tactics —
this file is the channel economics and the legal reality underneath them.*

> **This is `reference/` material: background, not instructions.** It describes what to do
> about marketing, which is the owner's call, not a rule the code enforces.

Two deliverables were merged into this one file: the ranked channel playbook and the
physical/guerrilla tactic list. They turned out to be the same list — the best channels
available in Calgary *are* the physical ones — and splitting them would have produced two
documents that each told half the story. The automation spec is separate, in
`MARKETING-AUTOMATION-SPEC-2026-12.md`, because it is an engineering document.

---

## Part 0 — The pre-flight check, and why it comes before the budget

You asked for advertising. The honest answer is that advertising is not the constraint
right now, and I would be doing you a disservice to hand you a media plan without saying so
first. Here is what the database says as of today.

Fourteen requests have ever been posted. **Every single one of them received at least one
bid** — the matching works. Twenty-eight bids have been delivered, an average of two per
request, from twelve different contractors. One hundred and four `bid_received`
notifications went out, plus nineteen `bids_waiting` nudges and thirteen `job_still_open`
reminders. Clients were told, repeatedly.

**One of the fourteen became a job.** The other thirteen are still sitting at `pending`,
the oldest 144 days old with five bids on it. Twelve of those thirteen have never been
opened through the pick link at all (`pick_views = 0`), and the thirteenth was opened once,
36 days ago. There are **zero reviews** on the platform and **zero referrals**.

And here is the number that explains the rest: **the average time from a request being
posted to its first bid arriving is 149 hours — six days and five hours.**

That is the whole problem in one figure. A homeowner with a leaking pipe does not wait six
days. By the time the first Freddy Fix It quote lands, they have already called somebody
from Google, the job is done, and the email is irrelevant. They never open the pick link
because there is nothing left to pick. The 1-in-14 conversion rate is not a design flaw in
the pick screen — it is the downstream symptom of a quote that arrived after the decision
was made.

The promise on the homepage is "up to 3 fixed-price quotes." What is actually being
delivered is two quotes, six days late.

**Why this comes before the budget.** Paid advertising is a multiplier, and this funnel
multiplies to roughly zero. At the real Calgary numbers in Part 2, a $1,000 Google Ads
month buys about 130 clicks on handyman terms, which converts to roughly 17 requests, which
at the current pick rate produces **one job** — and that job yields about $21 in commission
on a $300 ticket. You would be buying jobs at a 98% loss. That is not a reason to never
advertise; it is a reason to fix the two numbers above first, because the same $1,000 after
the fix is a completely different arithmetic.

There is a second reason, and for your specific goal it is the bigger one. You said you want
this to be a *big local brand*. Calgary's home-services market runs on reputation, and
97% of homeowners read reviews before hiring. A marketing push that drives a few hundred
Calgarians into a six-day quote wait does not produce zero brand — it produces **negative**
brand, in the one city you need to be trusted in, and you cannot buy that back. Advertising
into a broken experience is the most expensive way to teach a city not to use you.

**The three things to fix before the first dollar of paid spend:**

1. **Time to first bid, from 149 hours to under 24.** Everything else is downstream of this.
   The automation spec opens with it.
2. **At least one real review, and preferably five.** Zero reviews against a 97%
   review-reading market is a closed door. The one completed job never produced a review —
   that is the first thing to chase, by phone, personally.
3. **The vetting claim.** Of 27 contractor records, **none** currently sit at
   `review_status = 'approved'` — 15 are `pending` and 12 are `needs_review`. The marketing
   copy says "every contractor is screened." Until those files are worked through, that
   sentence is ahead of the facts, and the Competition Bureau takes a dim view of
   unsubstantiated trust claims. Also only **7 of 27 can actually be paid**
   (`stripe_payouts_enabled`), and the contract gate fails closed on payouts, so twenty of
   your contractors cannot legally be put on a job today even if they win one.

None of this needs money. It needs about two weeks of your 10 hours.

---

## Part 1 — "Target clients and contractors in the same ads": the answer is no, with one real exception

You asked for this specifically, so it gets a straight answer rather than a diplomatic one.

**For anything with a conversion objective — Meta, Google, Nextdoor — do not put both
audiences in one ad.** Not because the messaging gets muddy, though it does, but because of
the ad platforms' own mechanics. Meta needs roughly 50 conversion events per ad set per week
to exit its learning phase and start optimising properly. Freddy Fix It has produced
fourteen job requests *in its entire history*. One conversion signal is already starved
below the threshold; splitting the same budget across two different conversion events
(a homeowner request and a contractor signup) means neither ad set ever leaves learning, and
you pay the learning-phase premium forever on both. A dual-audience performance campaign at
this scale is not merely suboptimal — it is arithmetically inoperable.

The marketplace practitioner consensus says the same thing from the messaging side: supply
and demand are different people wanting opposite things, and the standing prescription is
separate campaigns, separate landing pages, separate reporting.

**The exception is real and you should lean on it.** Where a single artifact is seen by both
audiences and *cannot be targeted anyway*, dual-audience is not just acceptable, it is free
efficiency. That covers: the yard sign on a lawn, the decal on your vehicle, the community
newsletter page, the flyer on a supply-house noticeboard, local press, and your own
homepage. A plumber drives past the same lawn sign the homeowner's neighbour sees.

So the operating rule is: **one brand, two doors. Never two doors in one ad.**

In practice that means every physical asset carries the same logo, the same colours, the
same promise — and then one line of copy pointing at the door that fits the reader. On a
yard sign the big type is for the homeowner and a small second line reads *"Calgary trades:
bid free at freddyfixit.ca"*. On Meta or Google, two completely separate campaigns, and you
run the contractor one only when jobs exist for them to bid on, which per Part 0 is not yet.

---

## Part 2 — Channels, ranked, with real Calgary numbers

Ranked by what to do first given 10 hours a week, no hard budget cap, and the pre-flight
state above. Costs are researched December 2026; the confidence column matters, because a
plausible number nobody publishes is worse than an admitted blank.

### Tier 1 — Start here (cheap, legal, proven, reaches both sides)

**Yard signs on completed jobs.** A corrugated-plastic sign with an H-stake costs **$8–15**
locally. Calgary's Land Use Bylaw 1P2007 treats these as Basic (Class A) signs: **no
development permit** required on private residential property, max **1 m²** where a home is
on the property, at least **7.5 m from a vehicle access**, one sign per frontage under 75 m.
You need the homeowner's permission and nothing else. One documented contractor case tracked
**127 calls over six months at $2.30 per lead** — the lowest cost-per-lead figure in all of
this research, by an order of magnitude. Jiffy, the Toronto competitor closest to your
model, used exactly these to get started. Both audiences see it. **Do this on every single
job, starting with job number two.**

**Door hangers to the neighbours of a completed job.** Response rates for cold home-services
door hangers run 1–3%, but neighbourhoods *with a completed job in them* convert two to three
times better — one HVAC case recorded 4.5% response and $67 cost-per-acquisition against
$140 on Google Ads. The copy writes itself: *"We just fixed a furnace two doors down."*
Delivery through Flyer Force runs **$48–65 per thousand** (the cheapest real distribution
number found); Knocks Media is $0.25/door GPS-tracked. **Hand-deliver to doors and door
handles only — putting anything in a Canada Post mailbox is a federal offence**, not a bylaw
matter.

**Calgary community association newsletters (Great News Media).** This is the highest-signal
hyperlocal channel in the city and almost nobody outside Calgary knows it exists. GNM
publishes **91 community magazines monthly to 400,000+ Calgary households**, delivered
through Canada Post Total Points of Call. Display ads run **$61–$538 per magazine per month**
depending on size and community; **classifieds start at $53/month**, with 10–20% off on
3/6/12-month bookings. A printed-and-delivered flyer insert is **25¢ per household, all in**
— cheaper than Canada Post's 20¢ *postage before printing* — and it lands inside a
publication people actually open, carrying the community association's institutional trust.
At the small end this is **$61/month to own a neighbourhood**. Request the 2026 media kit;
per-community rates are quote-only. Both audiences read it.

**Nextdoor.** Self-serve ads went live for Canadian advertisers on **14 April 2026** —
recent enough that almost no Calgary trade is using it yet. Nextdoor reports reaching
**nearly 1 in 4 Calgary households**, with Alberta among its three strongest provinces.
Opening bids are ~$2 CPC / $10 CPM; realistic delivery is **$2.50–3.50 CPC and ~$20 CPM**,
with home-services cost-per-lead around **$26 when well configured** and $100+ when not.
No minimum spend. Practical budget is $20–50/day, or $100–300/month for one to three
neighbourhoods. This is the one *paid* channel where a zero-review platform can still get
traction, because the context is neighbours recommending things.

**Google Search, handyman terms only.** Two facts converge here and it is the best piece of
news in this report. Calgary CPCs: *"plumber calgary"* is **$24.20/click** and furnace repair
spikes to **$90** in winter, but **"handyman" is $8.07** and *"handyman near me"* $8.44 —
and handyman has the best funnel in the category at **13.45% conversion and $54 cost per
lead**. Meanwhile `trade_reach()` says you have **18 contractors who can see a General
Handyman job** versus **5 for plumbing and 5 for electrical**. Your cheapest,
highest-converting keyword is also your deepest supply. **Advertise handyman, not plumbing.**
Start at $20–30/day, Calgary-geofenced, after the pre-flight fixes.

### Tier 2 — Do these with your own hands (free, 10 hrs/week)

**Facebook community groups, from your personal profile.** This is already the only thing
that has ever produced a job for Freddy Fix It, per the note in `docs/growth-and-seo.md`.
It is also what Jiffy used. No compliant automation can reach it — personal-profile
activity is outside every API — so it stays manual, and that is fine. 74% of homeowners
would follow a neighbour's recommendation before anything else, and the groups are where
those recommendations now get posted.

**Google Business Profile.** 71% of homeowners start on Google, and Google reviews are the
single most-read review source (56%, ahead of a company's own site at 51%). See the
correction already recorded in `GROWTH-PLAYBOOK.md` Move 6 before acting. Note the
constraint in Tier 4 below — a lead-generation site is formally ineligible for a GBP, so
how this is framed matters.

**Supply-house counters, for contractor recruitment.** The two trade corridors are
**9 St SE / 42–76 Ave SE** and **32 Ave NE** — a single morning on foot hits many counters.
Confirmed Calgary locations: Wolseley (730 10 Ave SW, 1691 32 Ave NE, 10775 42 St SE,
905 34 Ave SE, 5516 3 St SE), EMCO (5480 76 Ave SE, 7110 44 St SE), Bartle & Gibson
(3405 9 St SE, 4300 21 St NE), ECCO Supply (1145 65 Ave NE, 11150 38 St SE), plus Robinson,
Sinclair (4033 9 St SE), Brafasco, Viking SupplyNet, Nedco and Westburne. **Whether these
counters allow noticeboard postings is undocumented — I could not find a source either way.**
It is also free, which makes it the highest-return unknown in this report. Six phone calls
answers it. *(Hold this until jobs exist — see Part 3 on sequencing.)*

**Crossroads Market, 1235 26 Ave SE.** A weekend stall is **$45**, or $560 for a 16-week
season. This is the cheapest physical presence available anywhere in this research and the
best way to test homeowner messaging on actual Calgarians in person.

### Tier 3 — Real but expensive or slow; revisit once the funnel converts

**Vehicle advertising.** Full wrap in Calgary runs **$3,500 (sedan) / $4,500 (SUV) /
$5,000 (truck)**, range $3,500–8,500; a partial wrap is **$1,400–2,800** (Executive Wraps,
C3 Auto, CHD17 Customs, Calgary PPF Pros). Two cautions. The "30,000–70,000 impressions a
day" figures every wrap shop quotes all trace back to a second-hand OAAA citation I could
not find a primary source for — directionally real, numerically unproven. More importantly:
**insurers generally treat a vehicle with a business name on it as commercial use**, which
can trigger the business-use exclusion on a personal policy, and some insurers will not
write a signed vehicle at all. I could not confirm an Alberta-specific commercial-plate
rule either way. **Call your broker before the wrap, not after**, and start with magnetic
door signs as the removable hedge.

**BUILDEX Alberta, BMO Centre, 21–22 October 2026** — 2,300 construction professionals and
130 exhibitors. This is a **contractor-recruitment** event, not a homeowner one. Booth cost
not published; ask. The **Calgary Fall Home Show** is the homeowner equivalent at
**$20.49/sq ft** (a 10×10 is ~$2,049, plus $250 corner, $199 listing, $150 direct-sell fee).
Calgary Home + Garden Show booth cost and attendance figures: **not found** — request them.

**Canada Post Neighbourhood Mail.** **$0.187/piece** standard (≤50 g) plus 1.3¢ transport =
**$0.20 all-in**, oversize $0.22, since 23 March 2026, plus a **$250 annual non-refundable
fee** and printing on top. Uniform nationally, no volume discount. Strictly worse than Great
News Media's 25¢ printed-and-delivered — use GNM instead unless you need a walk GNM
doesn't cover.

**Calgary Transit** (sold by Pattison Outdoor, 403-770-5700, who hold bus and LRT rights):
bus king **$500–1,200 per bus per 4 weeks**; shelter poster from **$300/4 weeks** discounted
against $650 retail, plus $75–105 per panel production. The discounted figures come from a
chamber benefits page rather than Pattison's own card — verify. This is brand-awareness
spend, which is the right *kind* of channel for dual-audience messaging but the wrong stage
of company.

**Calgary radio** (Country 105, QR 770/CHQR, CJAY 92): **$150–600 per 30-second drive-time
spot** — but **no Calgary station publishes a rate card and these are market estimates
only**. Treat as unverified; call them. **Calgary Herald**: quarter-page colour rate card
**$2,894**, full page $3,000–15,000, digital from $229/month.

### Tier 4 — Ruled out, and why

**Google Local Services Ads / "Google Guaranteed" — you are ineligible, structurally.** This
matters because it is the channel every home-services marketing article recommends first,
and you will keep being told to use it. Four independent blocks: Google's policy states
*"the leads you receive are only to be fulfilled by you or the vetted technicians of your
company"* and *"you may not sell the leads you receive"*; a separate clause bans *"advertising
on behalf of call centres that reroute requests to other businesses not listed in your
ads"*, which is a literal description of a marketplace; LSA requires a verified Google
Business Profile whose name, address and phone match exactly, and **lead-generation
companies are ineligible for a GBP outright**; and verification demands a business licence
plus a **$1M general liability certificate in the advertiser's own name** plus technician
background checks. The tell is that neither Angi nor Thumbtack runs LSA — they appear only
as organic aggregator results. **Don't build around it.** The usable angle is the reverse:
help your *approved* contractors get their own LSA and route that credibility back to the
platform. (For reference, if it were open: plumbing $67/lead, HVAC $61, electrical $39, US
benchmarks; no Canadian figure is published.)

**Bandit signs on boulevards and poles — don't.** Technically Bylaw 29M97 permits small-format
commercial signs on some boulevards, but the conditions are unachievable in practice: max
**0.6 m²**, **30 m from any intersection, bus shelter, bench, bus zone or LRT platform**,
2 m from the curb, never on an island or median, and the sign must legibly state the owner's
name, address and posting date. Attaching anything to a street light pole is flatly
prohibited. The specified penalty rose to **$300 on 1 January 2024** (schedule runs
$125–$1,000; second offence within 12 months doubles), and enforcement is active, not
theoretical — the City pulled thousands of illegal signs and reported 95% compliance by
November 2024. The fine is not the real cost. The real cost is that a brand built on trust
would be doing the exact thing Calgarians phone their councillor about.

**Door-knocking — needs two licences first.** Calgary's Business Licence Bylaw 32M98 requires
an approval for a business operating door-to-door, *and* Alberta requires a provincial
**direct seller's licence** under the Consumer Protection Act for door-to-door solicitation
of services (Service Alberta, 1-877-427-4088). **This intersects with the prepaid-contracting
licensing question already flagged as a blocking risk in `docs/open-queued.md` — ask the
lawyer about both in the same call.** Note the distinction: **delivering flyers needs
neither licence; knocking and pitching needs both.**

**HomeStars and TrustedPros** are competitors, not channels — no marketplace angle exists on
either. But HomeStars' 2025 move to pay-per-shortlist pricing, at a reported **$30–80 per
shortlist**, hands you your contractor pitch: it is a number your recruits already know and
resent.

---

## Part 3 — Sequencing: which side, and where

**Demand first, and stop recruiting contractors for now.** The marketplace canon
(Andrew Chen) says supply-first and "almost all the best marketplaces end up supply
constrained," but Lenny Rachitsky's survey of operators found the documented exceptions —
**Rover, TaskRabbit and Zillow were demand-constrained**, and TaskRabbit specifically "was
never supply constrained." Home services is in that exception group, and Angi's own decline
is read by analysts as falling *homeowner* engagement, not pro scarcity.

You have 28 contractors, 12 of whom have ever bid, against 14 requests ever. That is
textbook demand-constrained, and the instruction for that state is to spend only on the
constrained side. **More contractors right now actively hurts you**: pros who sign up, see
nothing to bid on, and leave are harder to win back than pros who never heard of you. Hold
the supply-side push — BUILDEX, supply houses, contractor Meta ads — until there is a
steady flow of jobs for them to bid on. The exception is the free, passive stuff: the second
line on a yard sign costs nothing and recruits while you sleep.

**Pick one quadrant and refuse the rest.** A marketplace with 50 pros and 500 homeowners in
one postal code feels alive; the same numbers across a city feels dead. Uber saturated San
Francisco before moving; DoorDash went neighbourhood by neighbourhood and only expanded
after local liquidity. Your current 13 open requests are scattered across T2P, T1Y, T2R,
T3G, T3P, T2X, T3R and T2S — downtown, NE, NW and SE — which is exactly the thin-everywhere
failure mode. **Choose three to five adjacent communities in one quadrant**, geofence every
dollar of demand spend there, buy the Great News Media page for those specific communities,
and plant every yard sign inside that footprint. 28 contractors is ample supply for five
communities. NW has the most current activity; that or wherever your strongest handyman
lives is the defensible pick.

**The first hundred jobs are hand-walked, by you.** Thumbtack scraped Craigslist for pros and
routed every match manually. Angie's List's founder spent **six months going door to door**.
Jiffy used Facebook groups, emails to people they knew, yard signs and door-knocking to a
$3M run-rate in 18 months. In every case **the founder was the matching algorithm**. Your
149-hour time-to-first-bid is a problem you can personally solve tomorrow by phoning
contractors when a request lands — and that is the correct solution for now, not a feature.

---

## Part 4 — What the content should actually say

**The trust problem is the content problem.** 97% of homeowners read reviews and 77% are
deterred by negatives; you have zero reviews, which reads worse than a few mixed ones.
Until that changes, **every piece of content has to borrow trust from something other than
reviews**: the community association's masthead, the neighbour whose lawn the sign is on,
the supply house's noticeboard, your own face at a farmers market. That is why the Tier 1
channels are all physical and all local — they are the only ones that work at zero reviews.

**For homeowners, the four messages, in order of proven pull:**

1. **Price certainty.** "Fixed-price quotes, no hourly surprises." Cost transparency plus
   local specificity is the angle already working in the blog, and it is what the research
   says wins the cautious homeowner persona. Lead with it everywhere.
2. **Proximity.** "We just fixed a furnace on your street." Nothing outperforms this on a
   door hanger, and it is the whole reason the neighbour tactic converts 2–3× cold.
3. **No-commitment.** "See what your job costs before you sign up." The free-quote CTA is
   already the lowest-friction door on the site; point every ad at it, not at the homepage.
4. **Payment protection** — worded as *held securely*, never "escrow", per the standing
   wording rule.

Seasonal Calgary hooks, which is where the organic reach is: **furnace and HVAC
(now through February)**, ice dams and frozen pipes, **spring hail and roofing (April–June,
the single biggest Calgary trigger moment)**, gutters and leaves (September–October), snow
removal. Note that *"furnace repair"* hits $90/click in Calgary right now — so cover winter
through free content and community newsletters, and save paid search for handyman.

**For contractors, one message, and it isn't 7%.** Contractor sentiment toward lead-buying is
genuinely hostile and there is a regulator on record: the **FTC found HomeAdvisor
misrepresented lead quality**, with businesses losing money chasing people who were not
looking to hire. Contractors report leads shared with three or four pros at once and being
charged for leads nobody could reach; Angi roofing leads at $60–150 closing around 7% work
out to roughly **$857 per booked job**. HomeStars now charges $30–80 per shortlist.

But **7% is not a differentiator** — contractors.com charges 7.5% and the normal band is
5–12%. The hook is the **risk shape, not the rate**: *"Free to bid. You pay nothing until
you've been paid."* Zero downside is the thing no lead platform can match, and it only works
because you process the payment. Put that one line on the yard sign's second row, the
supply-house flyer, and `/for-contractors`.

**What not to say.** Do not claim every contractor is screened until the 27 vetting files
are actually worked through — right now none are at `approved`. Do not fabricate
testimonials; the homepage already handles the empty state honestly and should keep doing
so. Keep comparisons to HomeStars and Jiffy factual.

---

## Part 5 — The next four weeks, concretely

**Week 1 — unblock, spend nothing.** Phone the client from the one completed job and ask
for a review; that single review unlocks the homepage's "Built On Trust" section. Work the
27 contractor vetting files to a decision. Get more than 7 contractors through Stripe payout
onboarding. Pick the quadrant.

**Week 2 — fix the clock.** Ship the time-to-first-bid work in the automation spec, and in
the meantime do it by hand: when a request lands, phone three contractors the same day. Then
phone all 13 stranded clients personally — they each have live bids sitting on a job they
have probably forgotten posting, and some of those jobs still need doing. That is thirteen
possible jobs for the price of thirteen phone calls, and it is the highest-return hour in
this entire document.

**Week 3 — place the cheap physical bets.** Order 50 yard signs and 1,000 door hangers
(~$600 all in). Request the Great News Media media kit and book classifieds or an eighth-page
in your three to five chosen communities ($53–200/month). Call six supply-house counters
about noticeboards. Book a $45 Crossroads Market weekend.

**Week 4 — turn on exactly one paid channel.** Nextdoor at $20/day in the chosen
communities, *or* Google Search on handyman terms at $25/day — not both, because with
fourteen lifetime conversions you cannot read two experiments at once. Measure
cost-per-*job*, not cost-per-lead; at this scale leads are noise.

**Hold until the funnel converts:** vehicle wrap, BUILDEX, trade shows, transit, radio,
Canada Post, and all contractor-side paid acquisition.

---

## The five numbers to watch

Everything above is in service of these, in this order:

1. **Hours to first bid** — today 149. Target under 24. Nothing else matters until this moves.
2. **Requests that become jobs** — today 1 of 14 (7%). Target 40%.
3. **Reviews collected** — today 0. Target 5.
4. **Contractors who can actually be paid** — today 7 of 27.
5. **Cost per completed job** — unmeasurable today. Only becomes meaningful after #1 and #2.

---

## What I could not find a real number for

Stated explicitly, because a plausible figure nobody publishes is more dangerous than a
blank: Calgary/Alberta LSA eligibility by postal code (check Google's own tool); any
Canada-specific LSA cost-per-lead; CPC for contractor-recruitment keywords in Calgary
(inferred cheap because home-services advertisers negative-keyword them, but not measured);
cost per lead for recruiting tradespeople on Meta; published rate cards for any Calgary radio
station; Great News Media's per-community display rates; whether Calgary supply houses permit
noticeboard postings; Calgary Home + Garden Show booth cost and attendance; BUILDEX booth
cost; Calgary Construction Association and BILD membership fees; Calgary prices for magnetic
door signs and rear-window decals; the Alberta commercial-plate rule for a signed personal
vehicle; a primary OAAA source for vehicle-wrap impression claims; and whether referral fees
paid to licensed realtors or mortgage brokers engage RECA disclosure rules.

One more worth flagging for a different reason: **contractor recruitment on Meta trips the
Employment Special Ad Category**, which strips age, gender, postal-code targeting,
exclusions, lookalikes and saved audiences. Homeowner ads do *not* trip the Housing category
— that covers listings, rentals and mortgages, not repair services — so full Calgary geo and
demographic targeting is available on the demand side. The asymmetry is another reason the
two sides cannot share a campaign even if you wanted them to.
