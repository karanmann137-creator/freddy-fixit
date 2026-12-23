# Notifications & email

## Pausing outbound email (2026-08-19)
**There is ONE switch, not two.** `public.outbound_paused()` = `platform_mode() in ('paused','waitlist')` — it owns no flag of its own, it reads the site pause the admin Platform tab already sets. So **`set_platform_mode('open')` turns every emitter back on by itself**; there is nothing to remember to flip back, which is the whole point (a second switch is one somebody forgets, and then the site reopens silently and nobody hears from us).

Gated with an early return: `trg_dispatch_new_request`, `kick_newsletter`, `kick_visit_reminders`, `run_reminders` and the job-thread branch of `notify_new_message`. The two Database Webhook triggers — `"send-notification-email"` on `notifications` and `"notify-admin-client "` on `client_requests` (**trailing space, load-bearing**) — were **recreated with a `WHEN` clause** rather than `ALTER TABLE … DISABLE TRIGGER`, because a WHEN clause is self-re-arming and a disabled trigger needs a manual, forgettable reversal. A trigger WHEN clause may **call a function but may not contain a subquery**, which is why the health-check exemption is keyed on `NEW.type = 'health_alert'` and not on a `profiles` lookup of the admin recipients.

**The in-app 🔔 survives the pause** — the `notifications` ROW is still inserted, only the email fan-out is suppressed. Unread counts, badges and `my_conversations()` are untouched.

**Gate placement is deliberate.** In `notify_new_message` it sits *before* the `message_email_log` upsert so the 15-minute throttle isn't burned on a message nobody was told about. In `run_reminders` it's the very first statement so `reminder_log` and `visit_reminder_sent_at` are never stamped — nothing is permanently skipped, the nudges just resume.

**Not gated, on purpose:** `enqueue_admin_alert` and the `health_alert` type (the owner's only warning system while the site is dark — his call); payment receipts and the money sweeps `reconcile-payouts` / `auto-confirm-stale-jobs` / `release-unconfirmed-visits` (a payout that is owed is owed whether or not we're open — also his call); **GoTrue auth mail**, since silencing signup confirmation and password reset reproduces the Aug 2026 lockout incident exactly; and **both signup welcome emails** (see below).

**Signup welcome mail was un-gated on 2026-08-23 — owner's call, and it belongs with GoTrue.** `send_contractor_welcome` used to return early on `outbound_paused()`, so a pro who signed up during the pause heard *nothing at all* from us. That is the Aug 2026 shape exactly: our welcome was the only mail that reliably reached a new account, so muting it makes a broken GoTrue confirmation completely invisible — no welcome, no confirmation, no error, nothing to reply to. The pause is about not soliciting people, not about refusing to answer someone who just handed us their email address. Instead of a gate, **the copy is mode-aware**: in `waitlist`/`paused` the client email says plainly that we aren't taking jobs yet, rather than promising estimates that can't arrive. Verified with a rolled-back probe under `outbound_paused() = true`: both welcomes still enqueue, and a contractor signup does not enqueue a client email.

Cron stand-down is belt-and-braces — the real guarantee is `outbound_paused()` **inside** each emitter, so hand-re-arming a cron job still can't send mail while the site is paused. While paused, 4 jobs run (`reconcile-payouts`, `auto-confirm-stale-jobs`, `release-unconfirmed-visits`, `platform-health-check`) and 6 are stood down (`daily-reminders`, `visit-reminders`, `newsletter-client`, `newsletter-contractor`, `refire-stale-requests`, `escalate-unbid-requests`).

**`set_platform_mode`'s quiet-list had a gap** — it named only three cron jobs, so `newsletter-contractor` stayed armed for the entire pause and kept firing every Tuesday 16:00 UTC at 25 subscribers with 8 issues queued. It now names all six. If you add an outbound cron job, add it to that list *and* gate its `kick_*` function; the list alone is not the guarantee.

## The duplicate-email rule
A **Database Webhook fires on EVERY `public.notifications` INSERT** → `send-notification`. Some notification types are ALSO emailed by a richer, dedicated function. When that happens the type goes in **`EMAIL_HANDLED_ELSEWHERE`** in `send-notification` — the in-app 🔔 still writes and shows, only the generic email is skipped.

Current set: `job_in_field`, `rehire_request`, `contractor_guide`, `chat_time_proposed`, `chat_time_agreed`, `visit_reminder`, `bid_received`.

**Before adding a type, verify it has exactly one emitter** — suppressing a type with several emitters silently kills legitimate mail. Conversely, a genuinely transactional type (`visit_slot_released`, `contract_signature`) is deliberately left OUT so it does email.

Historical duplicates fixed: the legacy `notify-admin-contractor` trigger duplicated `contractor-welcome` + `admin-alert` (dropped; `notify-admin` v17 reduced to client-confirmation-only — note the sibling trigger name **`"notify-admin-client "` has a trailing space**); `job_in_field` doubled with `dispatch-job`; `rehire_request` doubled with `dispatch-job` inside the 48h reservation window (fixed by making dispatch-job v16 reservation-aware rather than dropping the richer email); `bid_received` doubled with `send-bid-email`, whose copy carries the pro's name, the price and the one-tap `/pick/<token>` link while the generic one only offered a login wall.

**`notify_user` double-sent all thirteen of its types, and it did it in a way the suppression set could never have caught (2026-08-23).** The helper wrote the bell row — firing the webhook, which emails — **and** separately posted the same title and body to the `send-reminder` edge function, which emailed a second, thinner copy from the same address. `EMAIL_HANDLED_ELSEWHERE` was no defence: it suppresses the *webhook's* email in favour of a richer one elsewhere, and here the webhook's copy was the better of the two. **The duplicate emitter has to be found by reading the emitting function, not by reading the type list.** The post is gone, `send-notification` v16 is the sole emitter for those types, and `send-reminder` — the open relay described in the security section — lost its last caller as a result and is now a 410 tombstone.

Two things that were being lost with it, and one that wasn't. `notify_user` carried a per-call CTA the webhook cannot see, because **the `notifications` table does not store one**; eleven of the thirteen pointed at the dashboard `dashboardFor(role)` already resolves, so those lost nothing. `recurring_due` and `seasonal` pointed at `/new-request` — they are re-booking nudges, and sending them to a dashboard with nothing on it would put a click between the nudge and the thing it nudges — so they are preserved explicitly in `CTA_OVERRIDE` in `send-notification`. **Keep that map small and justified**: the dashboard is the right destination for nearly everything, because it is where the thing being notified about actually lives.

The direct post was also **invisible to `outbound_paused()`**. The webhook honours the pause through its trigger `WHEN` clause, but a raw `net.http_post` in a function body answers to nothing — so while the site sat in `waitlist`, the *only* mail going out for those thirteen types was the thin duplicate, and it was going out precisely when the pause said nothing should. A new `net.http_post` in a function body is a pause bypass unless the function calls `outbound_paused()` itself.

## Retention — the bell clears, the ledger doesn't (2026-12-22)

The owner asked for two things: a notification should disappear when he presses it, and old ones should age out by themselves. `20261222_notification_retention.sql` is the answer, and the reason it is not a DELETE policy is the whole point of the write-up.

**`public.notifications` is not only the bell's backing list. It is the only dedupe ledger three emitters have**, and all three ask the same question of it — *have we already said this?* — by looking for a matching row:

- `owner_alert_is_new(user, type, body, 7 days)`, added 20261208 because the owner got the byte-identical `health_alert` and `owner_digest` email every day for fourteen days and asked twice for it to stop.
- the `bid_message` bell throttle, one per recipient per 15 minutes.
- `owner_daily_digest_cron`, one `owner_digest` per 20 hours.

So the row the user is pressing is load-bearing for something they cannot see, and **a tap that hard-deleted it would have reopened that duplicate-email complaint two weeks after it closed** — the admin is both the person doing the tapping and the only recipient of those two types. The row is therefore **hidden, not destroyed**: `hidden_at` takes it out of the bell immediately and permanently, which is indistinguishable from deletion from the outside and is what was actually asked for, while the throttles keep reading exactly what they always read. The hard delete still happens, in `purge_old_notifications()` at 30 days — **chosen so it clears every window above by a wide margin, not for tidiness.** Lowering it under 7 days would make the purge itself a duplicate-email emitter; a future throttle wanting a longer window moves this interval first. Read-vs-unread is deliberately not a factor: a month-old unread notification is not going to be read, and keeping it only means the badge counts something already ignored. Scheduled `41 4 * * *`, beside `prune-rate-limits`, and not on `set_platform_mode`'s quiet list because it sends nothing (the webhook is `AFTER INSERT` only, so a delete emails nobody).

**The consequence to carry forward: a reader of `public.notifications` answering "what should this person see?" must filter `hidden_at is null`; a reader answering "have we already said this?" must NOT.** `NotificationBell` is the only reader in the first category today, and that one filter is needled in `tools/check_mounts.py` — drop it and the query is still valid, typecheck is clean, and the bell silently refills with everything the owner has cleared.

**No new RLS policy.** The existing `Users update own notifications` (UPDATE, `user_id = auth.uid()` on both using and check) already lets a client stamp `hidden_at` on its own rows, exactly as it already lets it stamp `read_at`. A DELETE policy would widen the table's write surface for no behaviour we need.

"Mark all read" became **"Clear all"** in the same pass, and that was forced rather than chosen: once a tap clears the row it lands on, a tap is also a *navigation*, so the only way to empty the bell would have been one notification per visit.

## Routing
`src/lib/notificationRoutes.ts` — `noteTarget(type, jobId, dashboardPath)` → `{path, tab?, jobId?}`. `PAGE_BY_TYPE` handles dedicated pages (`contractor_guide → /contractor-guide`); then a per-role map resolves the tab (~42 types enumerated by regexing `pg_proc.prosrc` for `_notify`/`notify_user`). **Unknown types fall back to the dashboard root**, so a new type can never break navigation.

Because wouter no-ops on same-path navigation, `openNote` dispatches a `ff:dash-nav` CustomEvent when already on the target path, and otherwise navigates to `?tab=…&job=…`. All three dashboards mount `readDashNavFromUrl()` + `clearDashNavFromUrl()` (a `history.replaceState` so a later refresh isn't yanked back) and validate the tab against their own nav array. Contractor also clears `jobFilter` (a stage filter could hide the very job being opened) and scrolls to `#job-<id>`.

**`job_id` is NULL on ~94% of notifications**, so type→tab routing is the workhorse; `?job=` deep-linking is a bonus. Backfilling `p_job` across ~30 notifier functions was deliberately NOT done.

Sidebar badges render on the collapsed/mobile icon rail too (absolutely-positioned orange pill, `9+` cap).

## Edge functions that send
`send-notification` (webhook fan-out) · `notify-email` (v8, `verify_jwt=false`, `contract_copy` — **write-once**, guarded by `contract_copy_sent_at` with an `.is(...,null)` update so the Alberta 10-day clock can't be reset) · `dispatch-job` (v16, subject **"URGENT — new {service} job in {area}, bid now"**, reservation-aware, `BID_CAP = 7`) · `notify-accepted` · `admin-alert` (new_contractor / new_job to hello@, fired by AFTER INSERT triggers via `net.http_post`, wrapped in `enqueue_admin_alert` so a mail hiccup never blocks the insert) · `contractor-welcome` (v2, leads with the guide; fired by the `contractor_welcome_email` AFTER INSERT trigger → `send_contractor_welcome()`; **no expiry** — a leftover campaign guard in that fn would have silently no-opped from Sept 12) · **`client-welcome`** (v1, 2026-08-23 — see below) · `payment-receipt` · `visit-reminder` (**email OFF**) · `support-request` · `admin-message` · `finish-signup-nudge` · `contractor-outreach` (v13) · `newsletter-send` / `newsletter-unsubscribe` / `newsletter-ai-draft` · **`mfa-code`** (v1, two-step sign-in codes, gated on `x-ff-internal`).

**`client-welcome` (2026-08-23) — clients had never had a welcome email at all.** Contractors have had one since launch; a client signed up and the only thing that ever reached them was a GoTrue confirmation from a sender they don't recognise. Fired by the **`client_welcome_email` AFTER INSERT trigger on `public.profiles`, `WHEN (new.role = 'client')`** → `send_client_welcome()`. On `profiles` rather than `auth.users` because the role lives there and a WHEN clause is the cheapest filter — which also means `ensure_profile()`'s orphan repair sends it, the one case where somebody most needs to hear from us. `verify_jwt=false`, `{test:true}` previews to hello@.

**The load-bearing paragraph is the one naming the second email.** It says a separate confirmation is coming, to check spam, that they can't sign in until they click it, and to **reply to this email** if it doesn't arrive — so the Aug 2026 failure produces a reply instead of silence. The rest of the copy is mode-aware (`platform_settings.mode`, defaulting to `open` on any read failure, since the open copy is the superset), and it carries the referral code worded as **one friend**, matching `apply_referral_code` — promising "invite your friends" and then refusing the second one would be our bug showing up as their embarrassment.

**v2 (2026-08-30) dropped the words "different sender".** The paragraph originally told clients the confirmation mail came from a sender other than this one, which was true right up until GoTrue was pointed at Resend over SMTP on the same `noreply@freddyfixit.ca` address. **The paragraph itself stays, and that is the point** — it is still a second *transport*, and still the one nothing in our code can retry, so naming it is what turns a silent lockout into a reply. Only the sender claim changed.

`send_client_welcome()` is wrapped in its own exception block because it runs **inside the signup transaction**; an unguarded raise would roll back the profiles insert and orphan the auth user, which is the exact shape of the bug that killed every signup for a month. **A welcome email is never worth an account.**

**Neither welcome trigger carries an anon JWT any more.** Both target `verify_jwt=false` functions, so the bearer bought nothing — verified by posting to `contractor-welcome` with no `Authorization` header and getting its own `400 {"error":"missing id"}` back, which proves the body ran. `pg_proc.prosrc` is publicly readable and the repo is public.

**CASL:** mailing address `20 Whiteram Mews NE, Calgary`, `List-Unsubscribe` + `List-Unsubscribe-Post` headers (Gmail one-click sends **POST**, per RFC 8058), and unsubscribe handled **before** any auth gate, always returning the same page (no id-existence leak).

**DKIM:** an outage once killed ALL platform email — a second, truncated TXT record at `resend._domainkey.freddyfixit.ca` with no `p=`. Check for stray records first if Resend returns "domain not verified". **Since 2026-08-30 this is worse than it was**: auth mail rides the same key, so a DKIM fault now locks people out of their accounts as well as silencing receipts.

**⚠️ There WERE two email systems; since 2026-08-30 both are Resend — but they are still two different SENDERS with different failure modes.** Everything above — welcome, dispatch, receipts, reminders, newsletter — is ours, sent from edge functions via the Resend **API** as `noreply@freddyfixit.ca`. **Signup confirmation and password reset are sent by Supabase's GoTrue mailer**, which until 2026-08-30 was an unmonitored shared sender on a domain we did not own. It is now pointed at Resend over **SMTP** (`smtp.resend.com:465`) with the same `noreply@freddyfixit.ca` sender — so both paths share a domain, a DKIM key and a quota, but they are still **two different transports**, and GoTrue's is the one nothing in our code can retry. In Aug 2026 that path broke on its own: people signed up, got our Resend welcome, never got the GoTrue confirmation, and were **silently locked out with no error visible to anyone**. Three accounts were stranded — one an already-approved contractor who had been receiving job emails for five days that he could not act on — and we only found out because one of them phoned. Password reset runs through the same mailer, so "just reset your password" fails too and is not a workaround. That specific outage is closed, but the shape can recur any time GoTrue's transport fails, which is why `auth-rescue` exists.

Diagnosing it: **GoTrue returns HTTP 500 on SMTP failure and 200 on a successful handoff**, so triggering a real auth email from Postgres (`net.http_post` → `/auth/v1/recover`, then re-select `net._http_response` after `pg_sleep(12)`) tells you whether the mailer accepted it. A 200 proves handoff, never delivery — only an inbox proves that. The permanent detection net is health check 7 `no_stuck_signups`.

Standing owner instruction: **don't send bulk email without asking.**

## Signup rescue — `auth-rescue` (2026-08-30)

Health check 7 could only ever *tell* us somebody was locked out. `auth-rescue`
is the remedy, and it exists because on 2026-08-30 an account (`auth.users`
`5c597221`) was stuck in exactly the Aug 2026 shape: our Resend welcome arrived, the GoTrue
confirmation did not, no error was visible to anyone.

**This one was a DELIVERY failure, not an outage.** A live `net.http_post` to
`/auth/v1/recover` came back **200**, and `confirmation_sent_at` was stamped —
so GoTrue accepted the handoff and tried. The mail died somewhere past the
sender (spam, recipient filtering, or the reputation of Supabase's shared
free-tier sender), which is a place we have no visibility into and cannot
retry into. **Diagnosing a 200 as "email works" is the trap** — a 200 proves
handoff, never delivery.

**The fix removes GoTrue's mailer from the path while keeping its token
minting.** `admin.auth.admin.generateLink()` returns an action link and **sends
nothing**, so the edge function mints the link and delivers it over Resend, on
the DKIM-verified `freddyfixit.ca` domain that already carries every receipt,
dispatch and reminder we send — the one sender we monitor and whose failures
we would notice.

**A magic link is not a force-confirm, and the distinction is the whole
safety argument.** The recipient still has to receive the mail to use it, so it
proves address ownership exactly as the confirmation email did — it is a change
of *carrier*, not a weakening of verification. `admin.updateUserById({
email_confirm: true })` would unlock an account with no proof at all and was
deliberately rejected. Clicking the link both signs them in and confirms the
address, which is what finally clears health check 7.

**`auth-rescue` v1, `verify_jwt=false`, gated in code two ways.** Either an
`x-ff-internal` single-use token redeemed through `consume_internal_token`
(proving the caller is Postgres) or a real admin JWT resolved via
`admin.auth.getUser()` → `profiles.role`. `verify_jwt` buys nothing here, as
always — the anon key is a valid project-signed JWT and ships publicly.
Verified: a valid anon bearer with **no** internal token gets **403**.
**Identity comes from `auth_rescue_target(p_user)`, never from the request
body** — the body carries a uuid and nothing else, so it cannot name an email
to mail.

Two copy variants. **`apology`** says plainly that this was our fault, that
they did nothing wrong, that the link expires in 24h, and to reply for a fresh
one; **`stuck`** is the gentler automated nudge that suggests checking spam.
Both reply to hello@, so a failure produces a human reply instead of silence —
the same reasoning as the paragraph in `client-welcome` that names the second
email.

The sweep `rescue_stuck_signups()` runs hourly (pg_cron `rescue-stuck-signups`,
`37 * * * *`) over accounts **6h–7d old** with no confirmation and no sign-in,
**max 2 successful rescues ever and none within 24h**, 25 per pass, **each row
in its own exception block** so one bad row can't strand everyone behind it.
`admin_rescue_signup(user, kind)` is the `is_admin()`-gated one-shot and ignores
the cap on purpose. Every send lands in `signup_rescue_log` (RLS on, no policy).

**It is deliberately NOT in `set_platform_mode`'s quiet list.** Silencing signup
rescue during a pause reproduces the Aug 2026 lockout exactly. The pause is
about not soliciting people, not about refusing to answer someone who already
handed us their email address — same call as the two welcome emails and GoTrue
itself.

**The failure class was closed the same day: custom SMTP is now configured
(2026-08-30).** Dashboard → Authentication → Emails → Enable custom SMTP, host
`smtp.resend.com`, port 465, user `resend`, sender `noreply@freddyfixit.ca`,
min interval 10s. GoTrue no longer sends anything itself — confirmation and
password-reset mail now leave over the same DKIM-verified domain, from the same
provider, as every receipt and dispatch we send. A live `/auth/v1/recover`
probe returned **200** afterwards, which now means more than it used to: bad
credentials or a bad host would fail the SMTP connection and return **500**, so
a 200 proves Resend accepted the message. It still does not prove delivery —
only an inbox does that.

**This trades an invisible failure for a correlated one, deliberately.** Auth
mail and transactional mail now share one provider, one domain and one quota,
so a Resend outage or a blown sending limit takes down **both** at once, where
before they failed independently. `auth-rescue` rides Resend too, so it is no
help in that scenario. The trade is worth it because the old independence was
worthless: the second sender was one we did not own, did not monitor, and could
not retry into — an outage there was silent, and silence is what stranded three
accounts in Aug 2026 and one more on 2026-08-30. A shared failure we would
notice within minutes beats a separate one we would learn about by phone.
**Watch the Resend quota as a platform-wide dependency now, not just a
marketing one.**

`auth-rescue` stays as the net underneath: it is what recovers accounts that
were stranded *before* SMTP was fixed, and what catches any future delivery
failure that a 200 hides.

## Newsletter
Sender **tips@freddyfixit.ca** (reply-to hello@). Two audiences: client (home & vehicle tips) and contractor (business tips).

`newsletter_subscribers` (email, audience, first_name, source, `unsub_token`, unsubscribed_at) + `newsletter_content` (audience, seq, subject, preheader, body_md, blog_title, blog_tag, status draft|queued|sent) pre-loaded with a **24-issue bank**. `newsletter_subscribe(...)` RPC (anon+authenticated). pg_cron `newsletter-contractor` (Tue 16:00 UTC) + `newsletter-client` (Thu 16:00 UTC) via `kick_newsletter(audience)`.

**Cadence is biweekly, not weekly (2026-09-24).** The two cron schedules above are unchanged and still fire every Tue/Thu — pg_cron has no native "every N weeks" — so `kick_newsletter()` gates internally instead: `v_weeks := (date_trunc('week', now())::date - '2000-01-03'::date) / 7`, and it returns early on odd `v_weeks` (same early-return shape as the `outbound_paused()` check right above it). Anchoring both audiences to the same fixed Monday epoch is what keeps them synchronized — contractor (Tue) and client (Thu) always fall in the same calendar week, so they can never drift onto opposite weeks. Verified by exhaustive `generate_series` over Sept–Nov 2026: clean 14-day alternation, both audiences always agree on which week is "on."

`newsletter-send` picks the **lowest-seq queued** issue, renders md → branded HTML, and **auto-publishes a `blog_posts` row** when `blog_title` is set. `{test:true}` previews to hello@ only. 5-day per-audience rate guard (it's anon-callable). `newsletter-ai-draft` is admin-gated and **`ANTHROPIC_API_KEY` IS now set** (confirmed 2026-09-03 — this line used to say it was dormant for want of the key, which was stale). It drafts to status `draft` and never auto-sends, so it still cannot mail anyone by itself.

Subscribe surfaces: footer form, and an un-prechecked CASL opt-in on both onboarding flows.

---


## SMS — the third channel (built 2026-11-19 → 2026-11-22, **not armed**)

**It is off, and the switch is the only thing holding it.** `platform_settings.sms_enabled`
is false and `sms_effective_date` is **2026-12-03**, which is 14 days after the Privacy
Policy §6.2 row was published — UA §12 / Privacy §14 promise 14 days' notice before an
amendment takes effect, so flipping the switch early breaches the term that authorises the
texting. `sms_send_allowed()` refuses on both, independently, before it looks at a person.
**`sms_from_number` is also still an empty string**, and that is the one step only the owner
can do: buy a Twilio 825 number — a **separate** one, not the WhatsApp line, which is
hardcoded in `notify-admin`, `notify-accepted`, `chat` and `profile-updated` — complete A2P
Brand & Campaign (or Persona) verification, set `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN`,
set the from-number, and point the number's inbound webhook at `/functions/v1/sms-webhook`.

**Why long-code SMS in Canada is a different animal from the US.** Canada never adopted
10DLC, so provider-side registration buys no carrier trust at all: Bell, Rogers and Telus
filter long-code A2P traffic **silently**, and Twilio's API says `delivered` while the
carrier has dropped the message. The only place that fault is visible is the status
callback, as **ErrorCode 30007**. That single fact is why the delivery-receipt path and
health check 10 exist — without them, a platform-wide SMS blackout looks exactly like a
quiet week.

### The partial-index trap — read this before touching `sms_log`

`sms_log_dedupe_key_uniq` is `UNIQUE (dedupe_key) WHERE dedupe_key is not null AND
status='sent'`, and `sms_log_month_idx` is `(created_at DESC) WHERE status='sent'`. So the
obvious implementation of a status callback — `update sms_log set status='delivered'` —
**silently drops the row out of both**: it frees the dedupe key for a second send of the
same event, and it removes the message from the monthly cap count. Nothing throws. The
symptom of the first is a duplicate text; of the second, an overrun bill.

**Hence: `status` means WHAT WE DID and is frozen at insert.** The carrier's verdict lives
in the separate `delivery_status` / `delivery_at` / `delivery_reason` columns, written only
by `sms_record_delivery()`, which also refuses to overwrite a terminal `delivered` /
`undelivered` / `failed` (Twilio can deliver callbacks out of order, so a late `sent` must
not undo a `delivered`). `blocked` and `failed` rows are logged with `status` set to those
words precisely so they consume neither index.

### One gate, and every send passes through it

`sms_send_allowed(p_user_id, p_kind)` returns NULL when a text may go, else the
plain-English reason — the same shape as `job_money_block()`, `role_change_block()` and
`contract_ready()`. Order matters and is deliberate: authorisation, then **policy before
people** (`sms_kind_allowed`, then `notify_suppressed`), then `sms_account_blocked()`, which
holds platform state (`sms_enabled`, `sms_effective_date`), `push_live`, and the per-user
facts (a number, consent, the number consent was recorded against still matching, a line
type that can receive texts) and finishes on the monthly cap. A disallowed kind therefore
costs zero row reads, and a refusal the person cannot change is never reported to them as a
consent problem.

**`sms_account_blocked(p_user_id)` is the per-account half, and it exists because splitting
it fixed a bug that the gate itself could not show.** `sms_status()` fills its `blocked`
field for the settings toggle, and it had been doing so by asking `sms_send_allowed(uid,
null)` — which, from the moment the kind gate landed, answered *"This kind of update is not
sent by text"* for **every** account, a correctly opted-in one included. The gate was right
and the status read was wrong, and they were the same function. Both now read the same
account facts and cannot drift, while the gate keeps its fail-closed NULL-kind refusal.
`sms_account_blocked` is **service_role-only on purpose**: its reasons name account facts, so
a direct call would answer whether an arbitrary uuid has a mobile number on file.

### The pause, shared with push — `notify_suppressed(p_type)`

Owner decision, 2026-11-22: **a pause must not silence updates about work already under
way.** While `outbound_paused()` is true, notifications for live jobs keep going and only the
broadcasts are held — `job_in_field`, `job_still_open`, `job_reopened`, `seasonal`,
`vetting_reminder`, `contractor_guide`. That list lives in **one** function,
`notify_suppressed(p_type)`, which the mobile plan (PLAN.md §5a, where it was going to be
called `push_suppressed`) will call rather than copy. SMS replaced its flat
`outbound_paused()` call with it.

**⚠️ Unknown and new types are NOT suppressed — the opposite direction from
`sms_kind_allowed`, and deliberate.** A suppress list fails as "a broadcast went out during a
pause": visible, recoverable, the owner's call. An allow list would fail as "every
notification about a live job went silent the moment someone added a type", which nobody
would see. Adding a broadcast type means adding it to that array in the same ship.

**⚠️ And the consequence, which was not obvious: no kind on the SMS whitelist is on that
broadcast list, so the pause is now a no-op for SMS.** `set_platform_mode('paused')` no
longer stops a text. That is exactly what was asked for, and
`platform_settings.sms_enabled = false` remains the kill switch — but if you reach for the
pause expecting it to stop texts, it will not. The call stays in `sms_send_allowed` rather
than being deleted as dead code so the day a broadcast kind joins the SMS list, the pause
covers it with no further change.

**`sms_kind_allowed()` is an explicit whitelist and is DEFAULT-DENY** — an unknown kind, and
a NULL kind, both return false. A text costs money, lands on a device nobody asked us to
interrupt, and is the one channel a carrier can penalise us for, so the failure we want is a
missing text, never a surprise one. (Contrast `agent_kind_needs_harness`, which defaults
TRUE, because there the unsafe direction is invisible-unhandled. Same pattern; the fail-safe
direction is decided per case.) **Thirty-two kinds qualify**, all of them things happening
*during* a job where being told an hour later costs the person something real: someone
arriving, a time proposed or moved, a bid or assignment, a contract to sign, a balance owed
or paid, a price change, a dispute settled, and chat. The exclusions and their reasons are in
`supabase/migrations/20261122_notify_suppressed.sql` — read it before adding a kind.

**The first sixteen missed three whole categories, and the miss is the lesson.** Price
changes, disputes and chat were absent because the list was built from `select distinct type
from notifications` — a sweep that can only see types that have already fired. Reading
`pg_proc.prosrc` for `notify_user(...)` literals and grepping `p_type: "..."` across
`supabase/functions` turned up 24 more types with zero rows. **A type list built from the
data is a list of what has happened, not of what the code can do.** The
milestone and prepay money events are on the list **for symmetry** with the plain
`balance_*` ones: excluding them would make an escrowed job behave silently differently from
a normal one, which is the asymmetric-guard shape to grep for rather than introduce. Chat is
bounded by a throttle it inherits rather than one it adds — `notify_new_message()` already
holds ~15 minutes per (job, recipient) in `message_email_log`, so riding that path cannot
produce a text per message.

The consequential exclusion is **`job_in_field`**, the new-job alert to
contractors and at 141 rows the highest-volume type on the platform: it is lead flow, not a
job in progress, texting every matched pro on every request would exhaust the shared
500/month cap in days, and it is the shape a carrier reads as promotional. The nudge and
digest family is excluded because texting it would contradict the Privacy Policy's published
*"We do not send marketing or promotional text messages"* — a legal term, not a preference.

### Push vs SMS, and the rule that makes it safe to get wrong

**Email is never suppressed by either channel.** Push and SMS are both ADDITIONS to email,
never replacements for it, so if push is dead and SMS is suppressed the person still gets
the email they have always got — **nothing in the arbitration can produce silence.** Do not
"optimise" this by gating email on push: that converts a cosmetic duplicate into the absence
class that every real outage on this platform has belonged to.

Within the two interrupting channels, **push wins** — it is free, richer, and the person
installed the app on purpose — so a live push token suppresses the text for that event.
`push_live()` is written and **INERT**: it checks `to_regclass('public.push_tokens')` first
and returns false while the mobile app's table is absent, so today every caller gets false
and nothing changes. It uses EXECUTE rather than a static reference both to stay runnable
now and to record no catalog dependency on a table another repo owns. Landing it ahead of
the mobile PR is the point — the alternative is that PR having to remember to come back and
edit a function in this repo, which is how the `photo_rules_start()` three-copy problem
happened. Proved with a rolled-back probe in both directions: create a fake `push_tokens`
with one live row and `on_my_way` immediately returns *"The app will push this instead"*;
stamp `disabled_at` and the text comes back.

**⚠️ The contract the mobile side must honour, and it is load-bearing:**
`push_tokens.disabled_at` MUST be stamped when Expo returns `DeviceNotRegistered` (app
deleted, notifications switched off at the OS, token rotated). A row that stays NULL after
the device stopped accepting push makes `push_live()` return true forever, suppressing the
text for a push that goes nowhere. Email still arrives, so it is a degradation and not a
blackout — but it is exactly the "a registered thing is not a working thing" mistake, and
the receipt is the only place it can be caught.

### `send-sms` — the one place a text leaves the platform

`verify_jwt: true`, but that is **not** the authentication: the anon key is a valid
project-signed JWT and ships in the browser bundle. Real proof is a constant-time compare of
the bearer against the service-role key, **or** a single-use `x-ff-internal` token redeemed
through `consume_internal_token`. The token is checked second so a service-role caller does
not burn one.

**A refusal is a 200** — `{ok:true, skipped:"<reason>"}` plus an `sms_log` row with
`status='blocked'`. The caller has already sent the email, and a 5xx would make a retrying
kicker hammer us forever over someone who simply never opted in. The things that *are* real
non-2xx: a missing credential or a blank from-number (503, each with its own named reason,
explicitly so the one manual step left cannot read as "no consent"), and a gate that cannot
be read (500 — **a gate that cannot be read is a refusal, never a send**).

Two details worth keeping. The phone is normalised through the same `sms_e164` the gate
used, so the number texted and the number consent was recorded against cannot differ by
formatting. And the **line-type self-heal** — rewritten 2026-12-02, see the next section,
which replaces the Lookup described here with a verification text. The opt-out footer (`" Reply STOP to opt out."`) rides the **first** text only, decided off
`sms_log`; a failed read appends it, because a duplicate footer is cosmetic and a missing one
is a compliance problem. Twilio error **21610** (the recipient replied STOP to Twilio
directly) calls `sms_record_opt_out(..., 'twilio_21610')`.

### The line type is learned by SENDING, not by asking (2026-12-02)

`sms_account_blocked` refuses a number whose `line_type` is unknown, because texting a
landline costs money and reaches nobody. `send-sms` used to resolve that itself with a
Twilio Lookup, since it is the only thing holding the credential.

**That can never work in Canada, and it failed invisibly.** Lookup answers HTTP 200,
`valid: true`, and `line_type_intelligence: {type: null, error_code: 60601}` —
*"Authorization required for Canada lookups"*. Carrier data on Canadian numbers sits
behind a paid **CLNPC** (Canadian Local Number Portability Consortium) contract this
account does not hold, and every customer of a Calgary marketplace has a Canadian number.
Because the failure was **inside a 200**, `!res.ok` never fired and no log line existed
anywhere; it was found only by adding a `console.warn` on the null case. **Generalise it:
when a provider answers 200, read the payload before believing the envelope.** This is the
absence class again — the deadlock's symptom would have been a platform that never sends a
single text while every check reads green.

**What replaces it (owner's choice of mechanism): prove it by sending.** On that one
refusal, `send-sms` calls `sms_kick_verify`, which posts one message back through itself
with `kind='sms_verify'`, and the carrier's own delivery receipt is the evidence —
`sms_record_delivery` turns `delivered` into `mobile` and `undelivered`/`failed` carrying
**21614** or **30006** into `landline`. A receipt is better evidence than a guess anyway:
it is the carrier saying it handed the message to a handset. The verification text is also
the first text the person ever gets, so it carries the STOP footer and states what the
channel will and will not be used for — one message doing the line-type check and the
compliance confirmation at once.

Four properties hold it together, and each is the answer to a way it could go wrong:

**It is no longer a retry.** The old block could clear the refusal and let the current
message through; this one cannot, because the answer arrives asynchronously on a different
message. The triggering message is still refused and the heal is for the *next* one.

**Anything other than those codes teaches nothing, with no retry.** 30007 (carrier
filtering) and 30003 (unreachable) both happen to real mobiles, so guessing from them
would permanently blacklist a working number. The digit test is boundary-anchored, so
`306006` cannot match `30006`. The escape hatch is `sms_record_line_type(phone, 'mobile')`,
service_role only.

**One verify per number, ever** — enforced in `sms_send_allowed`, keyed on the phone and
`status='sent'`, not on the account, because the thing being learned is a property of the
number and a second account on the same handset must not pay for a second text. That cap
is what makes the kick safe: a storm of refused notifications cannot become a storm of
verification texts.

**No recursion, structurally.** An `sms_verify` send is gated by the branch that passes
`p_ignore_line_type := true`, which can never return the `"We have not yet checked"` string
that triggers a kick.

`action=lookup` survives in `send-sms` as a diagnostic nothing in the product calls. It is
kept because it is how the 60601 finding was made, and because it starts working unchanged
on the day the CLNPC contract is bought.

**⚠️ The ACL trap this change walked into, which is the more general lesson.** The migration
ended every section with `revoke all on function … from public; grant execute … to
service_role;` — the block this repo prescribes — and removed **nothing**. `drop function` +
`create` resets the ACL to Supabase's defaults, and those are issued as their own per-role
entries (`anon=X/postgres`), not as PUBLIC, so the revoke was a silent no-op. `sms_kick_verify`
has **no guard of its own by design** — "service_role only" is its written justification — so
anon-executable meant anyone holding the public anon key out of the JS bundle could fire a
verification text at any uuid they could guess. It was harmless only because `sms_enabled`
was still false, and that switch was scheduled to flip the next day: a hole that is harmless
until someone flips an unrelated switch is the shape this platform keeps getting hurt by.
Caught only by reading `pg_proc.proacl` after applying, per the standing rule. Fixed by
`20261202b_sms_line_type_fix_default_grants.sql`, after grepping `src/` to prove no
legitimate caller exists. `sms_status()` and `sms_set_opt_in()` keep `authenticated` — they
are what the opt-in UI will call, and they resolve the caller from `auth.uid()` themselves.

### `sms-webhook` — one public URL, two jobs, deliberately

Inbound keywords and delivery callbacks share one function because Twilio takes one URL for
each and two functions would mean two deploys, two signature verifiers and two chances to
point one at the wrong path — and **a mistyped callback URL is invisible**, since the symptom
is simply that no receipts arrive. Branching on whether the form carries `MessageStatus` is
one line.

Deployed `--no-verify-jwt`, and it **must** be: Twilio sends no Supabase JWT, so with
verify_jwt on every callback is rejected at the gateway before the code runs and the only
symptom is silence. That is not a hole, because **the `X-Twilio-Signature` is the
authentication** — HMAC-SHA1 keyed on the auth token over the full request URL concatenated
with every POST parameter in alphabetical order by key, as key+value with no separators. Any
disagreement about the URL breaks it: http vs https (so https is forced), a redirect (the
signature covers the URL Twilio POSTed to — **never put a rewrite in front of this**), or a
host differing from the console's. So the rejection log names the exact string that was
hashed, plus whether a token and a signature were present, because otherwise a signature
failure is indistinguishable from a wrong auth token and both look like silence.

**⚠️ The Supabase edge gateway IS that rewrite, and it 403'd every receipt (2026-12-02).**
Twilio POSTs to `https://<ref>.supabase.co/functions/v1/sms-webhook` and signs **that**
string, but inside the Deno runtime `new URL(req.url).pathname` is `/sms-webhook` — the
gateway strips the `/functions/v1` prefix before our code sees the request. So the obvious
one-liner hashed a URL Twilio never signed, and the first live verification text on this
project was rejected twice with `hashed url = https://<ref>.supabase.co/sms-webhook`. The
fix hashes a **candidate list** — the path as received, and the path with the prefix
restored — which is not a weakening, because both strings are literally this function's own
public address written the two ways the stack spells it; keeping the as-received candidate
first means a gateway that someday stops stripping needs no code change. **The rejection log
line is the entire reason this took minutes**: it printed the string it had hashed, and the
missing prefix was then obvious. Never remove it to tidy the output.

Generalise the shape rather than the cause: **the symptom was an ABSENCE, and it was green
everywhere.** Sending worked, Twilio accepted the message, `sms_log.status` was `'sent'`,
the handset buzzed — and `delivery_status` stayed NULL forever. That silently takes out
three things at once: the line type is never learned (so the next real notification is
refused for want of one, forever), health check 10 `sms_delivering` can never go green off
real traffic, and a carrier filter — error 30007, the exact silent drop that check exists to
catch — becomes invisible again. Nothing errored, nothing was red, and no row said so.
**When a provider's receipt is the only evidence a channel works, the receipt path needs
proving by sending, same as the line type itself** — reading the sender's own log proves
only that we handed the message over.

It **fails closed**: a bad *or missing* signature is 403 and nothing is written. A missing
auth token is also 403, not a bypass — "we could not verify" is a refusal. The URL is
public, so without this anyone could POST `Body=STOP&From=+1…` to silence someone else's
notifications, or forge a `delivered` receipt that makes health check 10 go green through an
outage.

Inbound STOP writes through `sms_record_opt_out`, which only matches a phone belonging to a
`profiles` row — so a STOP from a number we have never heard of records nothing. That is
acceptable **only** because Twilio enforces STOP itself at the account level and will refuse
to send to that number afterwards regardless of what our table thinks (we learn it as 21610
in `send-sms`). Our row is bookkeeping so the person's own settings screen tells the truth;
Twilio is the actual stop. The platform stays quiet on STOP, because Twilio sends its own
confirmation and two messages for one word is worse than none. **START / YES is deliberately
NOT a re-opt-in** — consent is recorded with a surface and a timestamp by `sms_set_opt_in`
from a screen the person signed into, and a texted "YES" from a number cannot prove who is
holding the phone, so it points at Settings. Anything else gets a reply saying the number
only sends job updates and asking them to answer in the dashboard, because people reply to
notifications expecting a human and silence reads as a broken number.

### Still to do

The sender exists and nothing calls it yet: **wiring the notification paths is a separate
ship** (each must mint an internal token and choose a `dedupe_key`), as is the opt-in UI —
un-prechecked in both onboarding flows and a reversible toggle in `SettingsModal`, reading
`sms_status()` and writing `sms_set_opt_in()`. Add its mounts to `tools/check_mounts.py` in
that ship.

**The consent wording is FINAL and this is its only copy.** The web UI and the mobile app
both use it word for word — two wordings is two promises, and the one a carrier or a
regulator reads is whichever is worse. Checkbox label:

> **Text me about my jobs**

Fine print beneath it:

> Estimates, visit reminders, schedule changes and payment confirmations — the time-sensitive
> things, while a job is on. **We will never send you spam, marketing or promotional texts.**
> Message and data rates may apply. Reply STOP any time to turn texts off, or HELP for help.

The never-spam sentence is the owner's own promise (2026-11-22) and is also a published
Privacy Policy term, so it is load-bearing in both directions: it is why the nudge and digest
kinds can never be texted. "Message and data rates may apply" and the STOP/HELP line are
what A2P campaign review looks for in opt-in copy, so neither is decoration.

Both Twilio hosts are already declared in
`check_legal.py` (`api.twilio.com` gets the number **and** the message body,
`lookups.twilio.com` the number only — declared separately because they carry different
data, and **a declared host is a disclosed host, never a permitted one**: the prohibition
until Dec 3 is enforced by `sms_enabled`, not by the list). The §12/§14 notice email still
needs drafting and owner approval — **publication is not notice.**

---
