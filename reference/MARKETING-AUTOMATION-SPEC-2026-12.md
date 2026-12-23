# Marketing automation — what to build, in order

*Written 2026-12-22. Companion to `LOCAL-BRAND-PLAYBOOK-2026-12.md` — read Part 0 of that
file first. This one answers "what do I build so the systems do the work and I only
approve?"*

> **This is a spec, not instructions.** Per `CLAUDE.md`, `reference/` describes what someone
> intended. Where this file and the code disagree, the code and `docs/` win. Nothing here
> is built until the owner says build it.

---

## The rule this whole file obeys

`CLAUDE.md`, scope discipline: **do not build an agent, harness, registry row, cron or edge
function ahead of use.** Seven of eight roster agents have never run. `lead-response` has
raised 14 findings and 11 of them expired unread. Adding a ninth agent to a queue nobody
opens is spend proportional to nothing.

So every item below is scored on one question: **does it remove a step the owner is doing
by hand today, or does it add a surface he has to go look at?** Items that add a surface are
listed and then rejected, with the reason, so the next session doesn't rediscover them as
good ideas.

Second rule, also from `CLAUDE.md`: **a Postgres harness with no network client cannot spend
a token even by accident.** `agent_lead_response_run()` is that shape. Prefer it. Reach for
an edge function only where the job genuinely needs the network — sending a text, calling
Graph, hitting Stripe.

---

## Part 1 — Time to first bid: 149 hours → under 24

**This is the whole spec. Everything after it is optional.**

### What the data says

14 requests ever. Every single one received at least one bid, so matching works. But the
**average time from request to first bid is 149 hours — six days and five hours.** And 12 of
the 13 requests still pending have `pick_views = 0`: the client never once opened the link
that shows them their quotes.

Those two facts are the same fact. A homeowner with a leaking tank does not wait six days.
By hour 149 they have already called someone off Google, paid them, and forgotten they
posted. The pick screen shows zero views not because the screen is bad but because **there
is nothing left to pick.** The 1-in-14 job conversion is downstream of a late quote.

Buying traffic into a six-day wait makes this worse, not better, and in one city with a
trust positioning it makes it worse *permanently*. Fix the clock first.

### Where the time actually goes

Three candidate gaps, and the fix differs for each. **Measure before building** — this is a
rolled-back probe against `client_requests` and `bids`, not a guess:

1. **Request → contractors notified.** Should be seconds; `notify_contractors_new_request()`
   fires on insert. If this is the gap, it's a bug, not a product problem.
2. **Notified → contractor opens the job.** Email latency plus "I'll look tonight."
3. **Opened → bid submitted.** Friction in the bid form, or the contractor wanting to see
   the address/photos before pricing.

Run this first, as a read-only query, and let the answer pick the build:

```sql
select r.id,
       public.ff_local_ts(r.created_at)        as requested,
       public.ff_local_ts(min(b.created_at))   as first_bid,
       extract(epoch from (min(b.created_at) - r.created_at))/3600 as hours,
       r.service_needed,
       public.trade_reach(r.service_needed)    as pros_who_could_see_it,
       cardinality(coalesce(r.dispatched_to,'{}')) as pros_told
  from client_requests r
  left join bids b on b.request_id = r.id
 group by r.id
 order by r.created_at desc;
```

If `pros_told` is small relative to `pros_who_could_see_it`, the dispatch is the gap. If
they match and the hours are still high, it's contractor response time — a human problem
that automation can only *prompt*, not solve.

### The build: escalating bid chase

A single Postgres function on a short cron. No network client, so no token spend, no API
key, no new outbound host (which would otherwise trip `check_legal.py`).

**`request_bid_chase()`** — runs every 15 minutes, reads `client_requests` where
`status = 'pending'`, and escalates by age:

| Age | Action |
|---|---|
| 30 min, 0 bids | In-app 🔔 to every dispatched contractor: "still open, be first to quote" |
| 2 h, 0 bids | SMS to dispatched contractors who have opted in (`sms_set_opt_in`), subject to `sms_kind_allowed` |
| 6 h, 0 bids | `enqueue_admin_alert` — the owner phones contractors himself |
| 24 h, 0 bids | Widen: if `trade_reach(service_needed) < 6`, the existing `client_requests_outreach_gap` trigger already queued recruitment. Re-fire to the widened pool via `refire_request`, bumping `refire_count` |
| 24 h, ≥1 bid | Nudge the **client**: "you have quotes waiting" (this is `bids_waiting`, which already exists — 19 sent) |

Design constraints this must honour, all of them already written down and all of them
previously learned the hard way:

- **`outbound_paused()` / `notify_suppressed(p_type)` gating inside the function**, not on
  the cron list. A new `net.http_post` in a function body is a pause bypass unless the
  function asks itself. The nudge types here are about **work already under way**, so they
  are correctly *not* on the six-broadcast suppress list — but say so explicitly in the
  migration rather than leaving it to inference.
- **Every `net.http_post` kicker sets `timeout_milliseconds`.** pg_net defaults to 5s and
  that silently recorded 29 of 69 responses as timeouts on 2026-11-11. `kick_newsletter` is
  the pattern.
- **One escalation per request per stage, ever.** Stamp into `reminder_log` before sending,
  not after. A chase that re-fires on every 15-minute tick is how you teach 27 contractors
  to filter your domain — the same Resend domain that carries signup confirmation and
  password reset.
- **The whole body inside an exception block that warns rather than raises.** This runs
  near request insert paths; a recruiting nicety is never worth a client's request. That is
  the pgcrypto lesson and the `client_requests_outreach_gap` precedent.
- **Touches no money guard.** It computes no charge, writes no `funded_amount`, reads no
  `fully_funded`. State that in the ship.

**Expected effect:** the 6-hour admin alert is the one that actually moves the number,
because today nothing tells the owner a request is going cold. The first three tiers are
cheap; the fourth is the real lever and it is a phone call.

### The manual version, starting today

The build takes a session. The behaviour doesn't. **When a request lands, phone three
contractors the same day.** Part 5 of the playbook puts this in Week 2 and it should start
before any of the above ships — if the manual version doesn't move time-to-first-bid, the
automated version won't either, and you'll have learned that for free.

---

## Part 2 — Reviews: 0 → 5

Zero reviews. Zero referrals. Both mechanics are built and at 0% use —
`GROWTH-PLAYBOOK.md` already called this out and nothing has changed.

A trust brand with no reviews cannot run trust advertising. This is the second-cheapest
unlock on the platform and it is almost entirely a timing problem: the ask has to land
while the job is fresh.

**`review_chase()`** — same shape as above, no network client of its own:

- Job hits `completed` + client-confirmed → 🔔 and email at +2 h, once.
- No review at +3 days → one follow-up, once, then stop forever.
- Review posted → fire `ff:google-review` (the event already exists) to offer the Google
  Business Profile ask as a second step. **Never incentivise** — Alberta / Competition Act,
  and `marketing-brief.md` already forbids it.

**Hard stop at two asks.** A third is harassment and a trust brand cannot afford to be the
company that nags.

The referral side stays manual until there is a review to attach it to. A referral program
with nothing to refer to is a surface, not a system.

---

## Part 3 — Contractor supply: fix the files you have before recruiting more

27 contractors. **0 at `review_status = 'approved'`. Only 7 with
`stripe_payouts_enabled = true`.**

`contract_ready()` requires `stripe_payouts_enabled`, and it **fails closed** — so a client
matched to any of the other 20 cannot be charged at all, with the correct refusal and no
way forward. Recruiting a 28th contractor does not help; working the 27 files does.

This is deliberately **not** an automation item. It is a morning of admin work on the
existing AI doc review (`review-contractor` v14) plus emails the owner sends himself. The
only automation worth building here is a **detector, not a worker**:

**`platform_health_check()` check 12 — `supply_payable`.** Red when the count of contractors
with `stripe_payouts_enabled` falls under a floor, or when approved-but-unpayable is
non-zero. Self-clearing by construction (onboard one, it goes green), which is the
membership test for a new check.

Note that `review-contractor` sometimes records `review_status='rejected'` with an empty
`review_result={}` — that's in `docs/open-queued.md` and will confuse anyone working the 27
files. Fix or at least read it before the admin morning.

**Stop contractor recruitment advertising for now.** `contractor-outreach` v14 stays
list-only; CASL review hasn't cleared and it shares the Resend domain and quota with auth
mail, so an outreach blast that trips a spam complaint threshold locks real people out of
signup. That is the Aug 2026 lockout shape reached from the other end.

---

## Part 4 — The personal-profile gap, stated plainly

`docs/growth-and-seo.md` records it and it has not moved:

> Every job the platform has won came from the owner commenting on other people's posts and
> Messenger chats on his personal profile. That traffic never touches a Page, so an
> own-Page-only scout structurally cannot reproduce what is working today. **No compliant
> automation reaches personal-profile activity.**

`meta-lead-scout` is live, correct, and watching the wrong surface — through no fault of
its own. Meta's ToS forbids scanning others' posts or groups, and that is exactly where the
jobs come from.

**Do not try to automate around this.** Scraping groups, automating a personal account, or
running a browser agent against Facebook all violate the ToS and risk the Page, the ad
account, and the personal profile the business currently runs on. The downside is losing
the only channel that works.

**What to automate instead — the part after the comment.** The owner's reply in a group is
the valuable act; the follow-through is the automatable one:

1. Keep F5Bot (free, already in use) for keyword alerts.
2. A **saved reply library** — not an agent, a markdown file with five pre-written replies
   he can paste, matching the playbook's Part 4 messages. One session to write, zero to run.
3. A **short tracked link per group** so the five numbers in the playbook can actually
   attribute. `pick_token` already proves per-link tracking works here.

Three items, none of them a cron job. That is the right answer for a channel whose active
ingredient is a human being recognisable in his own neighbourhood.

---

## Part 5 — Rejected, with reasons

Listed so they aren't rediscovered as good ideas:

- **A ninth roster agent for marketing.** 11 of 14 existing findings expired unread. The
  Agents tab was merged into Follow-ups on 2026-12-01 precisely because nobody opened it.
  A marketing agent would raise findings into the same queue.
- **Automated social posting.** Content isn't the constraint; 0 reviews and 149 hours are.
  Scheduled posts to a 0-follower Page and a 194-follower Instagram reach nobody.
- **AI-generated ad copy at volume.** The playbook delivers message *direction*. Volume
  without a conversion signal — 14 lifetime conversions — can't be tested, so it's variants
  nobody can choose between.
- **Re-arming `reddit-lead-scout`.** Blocked by Reddit's Responsible Builder Policy. Still
  blocked. F5Bot plus the manual cheatsheet is the interim and remains correct.
- **A lead-scoring model.** 14 requests. Score them by reading them.
- **Any new outbound host.** `check_legal.py` refuses a ship with an unplaceable host, and
  rightly: an undisclosed processor is an absence that typechecks and builds. A new vendor
  means a Privacy Policy §6.2 row and a `DECLARED` entry in the same ship, plus the UA §12
  14-day notice. Budget that cost before picking a tool.

---

## Part 6 — Build order

| # | Item | Shape | Why now |
|---|---|---|---|
| 1 | Measure where the 149 hours go | read-only SQL | Picks the build. Free |
| 2 | Phone three contractors per request, by hand | no build | Proves the fix before automating it |
| 3 | `request_bid_chase()` | Postgres fn + cron | The constraint |
| 4 | `review_chase()` | Postgres fn + cron | Unblocks trust advertising |
| 5 | Work the 27 contractor files | admin morning | Bought demand is unfulfillable without it |
| 6 | Health check 12 `supply_payable` | SQL | So #5 doesn't silently regress |
| 7 | Saved reply library + tracked links | markdown + links | Supports the only channel that works |

**One concern per ship.** Items 3 and 4 are separate ships even though they share a shape.

**Nothing in here spends on advertising.** The playbook's Tier 1 starts after items 1–4 have
moved the two numbers that make advertising worth buying: time to first bid under 24 hours,
and at least five public reviews.

---

## What this spec does not know

- Which of the three latency gaps is the real one. Item 1 answers it; until then the
  escalation ladder is a hedge covering all three.
- Whether contractors will answer a 2-hour SMS. `sms_delivering` (health check 10) exists
  because carriers filter long-code messages silently — a dropped text reports as
  `delivered` at the API.
- Whether the owner's phone call at hour 6 scales past one city quadrant. It almost
  certainly doesn't, which is the playbook's point about geofencing to 3–5 adjacent
  communities.
- Whether two review asks are enough. No prior data; two is the ceiling on taste grounds,
  not evidence.
