# Using the agents — a plain-English guide

This is written for you, not for a developer. It explains what the agents are, what you do
with them each day, what they cost, and what the business actually gets out of them.

## What an "agent" is here

An agent is a small worker that looks at your platform on a schedule, notices something that
needs a human, and **puts a note in a queue for you**. It does not act. It does not email
your clients. It does not move money. It writes down what it found and waits for you.

That restraint is the whole design. The one thing that has gone wrong on this platform over
and over is not a robot doing something rash — it is **nobody noticing something quietly
broken**. Five of the six client requests that ever got a real quote sat stranded and
invisible for two to three months. No error appeared anywhere. You found it by looking.
The agents exist so that the looking happens every morning whether or not you remember.

So the mental model is: **an agent is a very attentive assistant who leaves notes on your
desk.** You read the notes, you decide, you act. Nothing happens behind your back.

## Where you find them

Admin dashboard → **Follow-ups** tab. (This used to be its own **Agents** tab. It was merged
on 2026-12-01 — see below for why, because the reason is the honest part.)

Everything waiting on you is one list: estimate requests people typed into the website, and
the notes the overnight check leaves you, newest concern first. Each note tells you in a
sentence what was found, who it concerns, and their phone and email so you don't have to go
looking.

## Your day with it, in practice

You open **Follow-ups**. There are a handful of notes. For each one:

**Read the sentence at the top of the card.** That is the whole finding in plain English.

**Act on it** — make the call, send the message, fix the thing it points at.

**Then press "Mark done".** That clears the note off your list. Nothing automatic happens
when you press it; it just records that you dealt with it, so only press it once you
actually have.

**Or press "Dismiss"** if the note is not worth acting on. If the problem is still there
tomorrow, the overnight check will raise it again — so dismissing is safe, and clearing your
list is always possible.

**Neither button asks you for a sign-in code any more, and that was the point of the
change.** Before, marking a note done needed the emailed two-step code, because the same
button could also release work to a robot. Now the two are separated: these notes are things
*you* do, so the button just writes down what already happened. Anything a robot would
actually execute still needs the code — the platform refuses to let that kind through this
button at all.

## Why the Agents tab went away

Worth knowing, because it is a lesson about the product rather than a tidy-up. The Agents
tab ran for a month. In that month it raised **14 notes. You acted on 2. Eleven expired
without ever being touched.**

The notes were not the problem — they were real findings about real stranded requests. The
problem was that they lived on a tab you had no other reason to open, and clearing one cost
you an emailed code. Two small frictions, and the list quietly stopped being read, which is
exactly the failure the agents were built to prevent.

So the notes moved to where you already go, and the code requirement came off the half that
never needed it. **A list nobody reads is the same as no list.**

The one thing the old tab did that a merged list cannot is show you whether an agent has
*silently stopped running* — an agent with nothing to say looks identical to an agent that
died. That question moved somewhere better: the **daily health email**, which now includes a
line about whether the overnight check actually ran. You get told, instead of having to go
and look.

Also gone: the **"Draft a message"** button, which wrote a text and an email for a lead in
Freddy's voice. It was the only place the platform spent money on an AI model behind a
click, and in the month it existed it was used **zero times** — the tab it sat on was the
unread one. If you want it back, say so and it comes back on the new list; it is a small
piece of work, not a rebuild.

## What it costs you

Almost nothing, by design, and the design is the reason rather than a promise.

**Finding things is free.** Six of the eight agents never call an AI model at all — they
read your database and do arithmetic. The lead agent in particular is a database function
with **no way to reach the internet**, so it cannot spend money even by mistake. That is a
stronger guarantee than a rule in a document.

**Nothing currently costs an AI call at all.** The one button that did — "Draft a message" —
was removed on 2026-12-01 because it was never used. So today the agents cost you nothing
whatsoever. The rule it was built to prove still stands and is worth keeping in mind if you
ask for drafting back: **finding things runs on a timer, writing things runs on a click.** A
quiet week then costs nothing and a busy week costs exactly as much as the work you chose to
do, because spend follows your decisions rather than the clock.

**Every agent has a written budget and the platform enforces it.** Each one declares the
most expensive model it is allowed to reach for and how many calls and how many notes it may
produce per run. Those limits are checked in the one place notes get written, so an agent
cannot talk its way past them.

Those budgets are no longer shown on a screen, because with nothing spending anything there
was nothing to show. If you ever ask for an agent that writes prose, the budget needs to go
back onto the daily health email in the same breath — a limit nobody can see enforced is
not really a limit.

If a draft is ever too thin and you want better writing on one specific agent, the fix is to
raise that one agent's budget — not to loosen the policy for all of them.

## The eight agents

One is running. The other seven are declared but switched off, which is deliberate: an agent
shows as overdue only once you have said it is supposed to be running. Lighting them all up
on day one would have made the page red immediately, and a page that is always red is a page
you learn to scroll past.

| Agent | What it watches | Status |
|---|---|---|
| **lead-response** | Leads falling through the cracks: a request whose job vanished, quotes nobody chose in 30 days, a trade no contractor can even see, a request that got no bids after two re-sends | **Running daily, 7am** |
| **ops-watchdog** | The nine platform health checks, the two build checks, deploy state, real visitors' errors | Off — needs its worker |
| **contractor-supply** | Trades where clients are asking and you have nobody who could take the job | Off — needs its worker |
| **outreach** | Finding and qualifying contractors worth inviting | Off — **also needs a CASL review before it may contact anyone** |
| **social-bot** | Replies to social mentions and questions, for you to approve | Off — built, never switched on |
| **customer-care** | Drafting replies to client and contractor messages | Off — needs its worker |
| **marketing** | Blog and page copy | Off — needs its worker |
| **dev-test** | Running the test suite and proposing fixes | Off — needs its worker |

**On `outreach` specifically:** it shares an email domain and sending quota with your sign-in
emails. An outreach agent burning through that quota would lock real people out of signing
up. That is a harder limit than any budget, and it is why that one stays list-only until the
anti-spam review clears.

## What the business actually gets

**Revenue that was already yours and leaking out.** The lead agent's first run surfaced nine
requests with quotes sitting on them that nobody ever chased. Those are people who asked for
work, got a price, and were never followed up — the most likely customers you will ever
have, already past the hardest part of the funnel. One recovered job pays for the entire
agent system for years.

**Faults found in hours instead of months.** The stranded-request bug was invisible from
every screen at once and sat for three months. It is now the first thing the lead agent looks
for, every morning, before your health check email goes out. The pattern generalises: every
outage this platform has had was something *missing*, and missing things do not raise errors.
An agent that checks for absence is the only thing that catches them.

**Speed of response, which is the thing you compete on.** A client who gets a text the day
their quote stalls is a different client from one who hears nothing for a month. You now get
the lead and the message written for you in the same place, in under a minute.

**Your attention spent on deciding, not on looking.** You still make every call. What you no
longer do is go hunting through dashboards to find out whether anything needs a call.

**A shape you can extend cheaply.** The hard parts — the queue, the approval gate, the
budgets, the roster, the audit trail — are built and proven by a working agent. Each new
agent is now just the worker that fills it, and the ceiling is whichever one is worth the
most to you next. `ops-watchdog` and `contractor-supply` are the cheapest to add, because
like the lead agent they are answerable with a database query and would cost nothing to run.

## One thing to do

**Work the Follow-ups list for a week.** That is the whole ask, and it is the thing that
decides whether any more of this gets built. The nine recovered leads are two to three
months old, which is too old for an automated nudge — a cron job is the wrong sender for
"your estimates are waiting" on a request from August — so they need you personally, and
they are on the list now with names, phones and emails.

Eleven notes have already expired unread once. If the merged list gets worked, the next
agent is worth building. If it doesn't, the answer is fewer agents, not more surface.

(`ANTHROPIC_API_KEY` is still needed in Supabase → Edge Functions → Secrets, but not for
this — the drafting button is gone. It is what contractor document review, the repair
analyser and the chat assistant use.)
