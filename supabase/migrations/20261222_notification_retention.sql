-- 20261222_notification_retention.sql
--
-- WHY: the 🔔 list only ever grew. Nothing deleted a notification, ever — the
-- bell read the last 30 rows and tapping one marked it read, so a row sat in
-- the list for the life of the account. The owner asked for two things: a
-- notification should disappear when he presses it, and old ones should age
-- out on their own.
--
-- ⚠️ THE OBVIOUS IMPLEMENTATION IS A DELETE POLICY, AND IT WOULD RE-OPEN A
-- COMPLAINT THAT WAS CLOSED TWO WEEKS AGO. `public.notifications` is not just
-- the bell's backing list; it is also the only dedupe ledger three emitters
-- have:
--
--   * `owner_alert_is_new(user, type, body, 7 days)` — added 20261208 because
--     the owner got the byte-identical health_alert and owner_digest email
--     every day for 14 days and asked twice for it to stop. It suppresses a
--     repeat by looking for a matching notification row inside a SEVEN-DAY
--     window. A tap that hard-deleted the row would make the next daily run
--     see nothing, send again, and bring the daily email straight back — and
--     the person doing the tapping is the admin, i.e. the only person who
--     receives those two types at all.
--   * the `bid_message` bell throttle — one per recipient per 15 minutes.
--   * `owner_daily_digest_cron` — one `owner_digest` per 20 hours.
--
-- So the row the user is pressing is load-bearing for something they cannot
-- see. It is hidden, not destroyed: `hidden_at` takes it out of the bell
-- immediately and permanently (which is indistinguishable from deletion from
-- the outside, and is what was actually asked for), while the throttles keep
-- reading what they have always read. The hard delete still happens — on the
-- purge below, at 30 days, which is longer than every window above, so the
-- purge cannot resurrect a suppressed alert either.
--
-- CONSEQUENCE TO KEEP IN MIND: a reader of `public.notifications` that is
-- answering "what should this person see?" must filter `hidden_at is null`.
-- A reader answering "have we already said this?" must NOT — that is the whole
-- point of the column. Only `NotificationBell` is in the first category today.
--
-- NO NEW RLS POLICY. The existing `Users update own notifications` policy
-- (UPDATE, using and check both `user_id = auth.uid()`) already permits a
-- client to stamp `hidden_at` on its own rows, exactly as it already permits
-- `read_at`. Adding a DELETE policy would widen the table's write surface for
-- no behaviour we need, and the four payout guards' lesson applies to policies
-- as well: make them stricter, never looser.

-- ---------------------------------------------------------------------------
-- 1. The column.
-- ---------------------------------------------------------------------------
alter table public.notifications
  add column if not exists hidden_at timestamptz;

comment on column public.notifications.hidden_at is
  'Set when the recipient taps or clears this notification. Hidden from the bell, still visible to the dedupe/throttle readers (owner_alert_is_new, the bid_message throttle, owner_daily_digest_cron). Hard removal happens in purge_old_notifications() at 30 days.';

-- The bell reads `user_id = me and hidden_at is null order by created_at desc`.
-- `notifications_user_unread_idx` covers the first and third but not the
-- filter, so the partial index keeps that read on an index-only path as the
-- hidden set grows past the live one — which it will, permanently, since
-- hidden rows only leave on the 30-day purge.
create index if not exists notifications_user_visible_idx
  on public.notifications (user_id, created_at desc)
  where hidden_at is null;

-- ---------------------------------------------------------------------------
-- 2. The purge.
-- ---------------------------------------------------------------------------
-- Modelled on prune_rate_limit_hits(): a one-statement SQL function, so there
-- is no branch to get wrong and nothing to log.
--
-- 30 DAYS IS NOT A ROUND NUMBER PICKED FOR TIDINESS — it has to clear every
-- dedupe window listed at the top of this file by a wide margin, and the
-- longest of those is the 7-day heartbeat. Lowering it below 7 days would make
-- the purge itself a duplicate-email emitter. If a future throttle wants a
-- longer window than 30 days, this interval moves first.
--
-- Read, not hidden, is deliberately NOT a factor. An unread notification older
-- than a month is not going to be read; keeping it only means the badge counts
-- something the person has already decided to ignore.
create or replace function public.purge_old_notifications()
 returns void
 language sql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
  delete from public.notifications where created_at < now() - interval '30 days';
$function$;

-- `create or replace` on a NEW function leaves Supabase's default per-role
-- grants (anon=X, authenticated=X) in place as their own ACL entries, so
-- revoking from `public` alone strips nothing and reports nothing. Both halves,
-- then the one role that needs it.
revoke execute on function public.purge_old_notifications() from public, anon, authenticated;
grant  execute on function public.purge_old_notifications() to service_role;

comment on function public.purge_old_notifications() is
  'Hard-deletes notifications older than 30 days, read or not, hidden or not. 30 days must stay above every dedupe window that reads this table — see 20261222_notification_retention.sql.';

-- ---------------------------------------------------------------------------
-- 3. The schedule.
-- ---------------------------------------------------------------------------
-- 04:41 UTC, in the same quiet pre-dawn band as prune-rate-limits (04:17) and
-- away from every outbound job, because a DELETE on the table the
-- send-notification webhook fires off should not be competing with inserts.
-- The trigger is AFTER INSERT only, so a delete emails nobody.
--
-- Not added to set_platform_mode's quiet list and not gated on
-- outbound_paused(): this function sends nothing and posts nowhere, so there
-- is no pause for it to bypass.
select cron.unschedule('purge-notifications')
 where exists (select 1 from cron.job where jobname = 'purge-notifications');

select cron.schedule('purge-notifications', '41 4 * * *',
                     'select public.purge_old_notifications();');
