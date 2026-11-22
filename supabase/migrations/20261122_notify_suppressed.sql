-- 20261122_notify_suppressed.sql
--
-- Three things, all of them one idea: SMS, push and the in-app bell must agree
-- about WHICH events are worth interrupting someone, and they must agree by
-- sharing a function rather than by each carrying its own copy of a list.
--
-- 1. `public.notify_suppressed(p_type)` — the ONE answer to "is this event the
--    kind of thing the pause is meant to silence?". Owner decision 2026-11-22:
--    pausing the platform must NOT stop updates about work already under way,
--    only the broadcasts that go out to people who are not mid-job. The mobile
--    plan (freddy-fixit-mobile PR #1, PLAN.md §5a) was going to add this as
--    `push_suppressed`; the owner asked for one shared function under this
--    name, so SMS builds it and push will call the same one.
--
--    ⚠️ UNKNOWN AND NEW TYPES ARE NOT SUPPRESSED, which is the opposite
--    direction from `sms_kind_allowed` below, and the asymmetry is deliberate.
--    This is a SUPPRESS list, so the failure it can produce is "a broadcast
--    went out during a pause" — visible, recoverable, and the owner's call.
--    An ALLOW list here would make the failure "every notification about a live
--    job went silent the moment someone added a type", which nobody would see.
--    Adding a new broadcast type means adding it to the array in the same ship.
--
-- 2. `sms_kind_allowed` widened from 16 kinds to 32, to cover the five
--    categories the owner named that it was missing entirely: price changes,
--    disputes, chat, the balance/milestone/prepay money events, and the
--    reschedule/walkthrough half of scheduling. Exclusions are listed with
--    their reasons at the bottom of the body — an undocumented exclusion is
--    indistinguishable from an oversight, which is how the first sixteen came
--    to be missing three whole categories.
--
-- 3. `sms_account_blocked(p_user_id)` — a bug fix. `sms_status()` asks
--    `sms_send_allowed(uid, null)` to fill its `blocked` field, and
--    20261122_sms_channel_arbitration.sql taught that function to refuse a NULL
--    kind (an unnamed event cannot be shown to be urgent). Correct for a send;
--    wrong for a status read, because it made `blocked` report "This kind of
--    update is not sent by text" to EVERY user, including a correctly opted-in
--    one — a settings toggle that explains itself with a reason that has
--    nothing to do with the account. The per-account half is split out so the
--    status screen and the send gate read the same facts and cannot drift,
--    while the send gate keeps its fail-closed NULL-kind refusal.
--
-- `sms_status()` and `sms_set_opt_in()` keep their exact signatures and every
-- returned field, because a shipped mobile app calls them for weeks (owner,
-- 2026-11-22). `blocked` stays a nullable text reason; only its source changes.
--
-- All four are `create or replace`, never drop+create, so the ACLs set by
-- 20261119_sms_revoke_authenticated survive. Verified after applying by reading
-- `pg_proc.proacl`, never by reading this file.

-- --------------------------------------------------------------- notify_suppressed

create or replace function public.notify_suppressed(p_type text)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $$
  -- `coalesce(... , false)`: a NULL type is NOT suppressed. `x = any(array[...])`
  -- is NULL when x is NULL, and a NULL return from here would be read as false
  -- by one caller and crash another, so it is settled here once.
  select public.outbound_paused()
     and coalesce(lower(btrim(p_type)) = any (array[
           -- Broadcasts: these go to people who are not waiting on anything.
           -- Silencing them is the whole point of the pause.
           'job_in_field',
           'job_still_open',
           'job_reopened',
           'seasonal',
           'vetting_reminder',
           'contractor_guide'
         ]), false);
$$;

comment on function public.notify_suppressed(text) is
  'TRUE when the platform is paused AND this notification type is a broadcast '
  'that the pause is meant to silence. Unknown and new types are NOT suppressed. '
  'Shared by SMS, push and the bell - do not copy the list.';

revoke all on function public.notify_suppressed(text) from public;
grant execute on function public.notify_suppressed(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------- sms_kind_allowed

create or replace function public.sms_kind_allowed(p_kind text)
returns boolean
language sql
immutable
as $$
  select lower(btrim(coalesce(p_kind, ''))) in (
    -- Someone is coming to the house, or already on the way.
    'on_my_way',
    'visit_reminder',
    'visit_tomorrow',
    'visit_confirmed',
    'visit_slot_released',
    -- A time was proposed, moved or settled.
    'schedule_proposed',
    'schedule_confirmed',
    'chat_time_proposed',
    'chat_time_agreed',
    'reschedule_requested',
    'walkthrough_proposed',
    'walkthrough_approved',
    -- The job is live and something is waiting on this person.
    'bid_received',
    'bid_accepted',
    'job_assigned',
    'job_confirmed',
    'contract_signature',
    'estimate_owed',
    'completion_pending',
    -- Money. A balance owed blocks the job, and a payment landing or failing
    -- is the single thing people most want to hear about without opening email.
    'balance_owed',
    'balance_paid',
    'balance_autopaid',
    'balance_autopay_failed',
    -- The milestone and prepay families are here FOR SYMMETRY with the two
    -- lines above. Excluding them would make an escrowed job behave silently
    -- differently from a normal one - the asymmetric-guard shape that CLAUDE.md
    -- says to grep for rather than to introduce.
    'milestone_funded',
    'milestone_released',
    'prepay_funded',
    'prepay_released',
    -- The price of the job changed, which is the one update nobody should
    -- discover late.
    'price_change_waiting',
    'price_change_approved',
    -- Something went wrong and has been settled.
    'dispute_resolved',
    -- Chat. Bounded by the throttle it inherits: `notify_new_message()` already
    -- holds ~15 minutes per (job, recipient) in `message_email_log`, so riding
    -- that path cannot produce a text per message.
    'chat_message',
    'bid_message'
  );
  -- DELIBERATELY NOT TEXTED, with the reason, so a later reader can tell an
  -- exclusion from an oversight:
  --   job_in_field          lead flow, 141 rows and growing; would eat a shared
  --                         monthly cap in days and reads as promotional to a
  --                         carrier, which is what gets a long code filtered.
  --   nudges and digests    we publish "We do not send marketing or promotional
  --                         text messages". A nudge is exactly that.
  --   job_reopened          the owner classed it as a broadcast in the pause
  --                         list above; keeping it off SMS is consistent.
  --   recurring_due,        not "during a job" - these arrive between jobs.
  --   recurring_generated
  --   admin alerts          the owner has his own channels, and these would
  --                         burn a cap shared with real client/contractor sends.
  --   photo_request, request_received, application_approved, review_received,
  --   rehire_request, account_login_fixed, bid_declined
  --                         none of them block anything or expire.
$$;

comment on function public.sms_kind_allowed(text) is
  'TRUE when this notification kind may go out as a text. DEFAULTS DENY, '
  'including for NULL: a text costs money, interrupts a device nobody asked us '
  'to interrupt, and is the one channel a carrier can penalise us for, so the '
  'failure we want is a missing text and never a surprise one.';

-- ------------------------------------------------------------- sms_account_blocked

create or replace function public.sms_account_blocked(p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $$
declare
  v_enabled boolean;
  v_eff     date;
  v_phone   text;
  v_c       record;
  v_usage   jsonb;
begin
  -- No authz of its own: service_role and postgres only (see the grants at the
  -- bottom), reached otherwise only from inside `sms_send_allowed` and
  -- `sms_status`, which each guard first. Granting it to `authenticated` would
  -- let anyone ask whether an arbitrary uuid has a mobile number on file.
  if p_user_id is null then
    return 'Could not work out which account this is.';
  end if;

  v_enabled := coalesce((select (value #>> '{}')::boolean from public.platform_settings
                          where key = 'sms_enabled'), false);
  if not v_enabled then
    return 'Text messaging is not switched on yet.';
  end if;

  v_eff := coalesce((select (value #>> '{}')::date from public.platform_settings
                      where key = 'sms_effective_date'), date '2026-12-03');
  if (now() at time zone 'America/Edmonton')::date < v_eff then
    return 'Text messaging starts on ' || to_char(v_eff, 'FMMonth FMDD, YYYY')
        || '. Until then we only send email.';
  end if;

  -- One event, one interrupting channel. Push wins where it exists; email goes
  -- out either way, so this can never produce silence.
  if public.push_live(p_user_id) then
    return 'The app will push this instead, so no text is sent.';
  end if;

  select public.sms_e164(p.phone) into v_phone
    from public.profiles p where p.id = p_user_id;

  if not found then
    return 'We could not find that account.';
  end if;
  if v_phone is null then
    return 'There is no mobile number on this account.';
  end if;

  select * into v_c from public.sms_consent c where c.user_id = p_user_id;

  if not found or v_c.opt_in_at is null then
    return 'This account has not asked for text messages.';
  end if;
  if v_c.opt_out_at is not null and v_c.opt_out_at >= v_c.opt_in_at then
    return 'This account has turned text messages off.';
  end if;
  if v_c.phone is distinct from v_phone then
    return 'The mobile number on this account changed. Text messages need to be turned on '
        || 'again for the new number.';
  end if;
  if coalesce(v_c.line_type, 'unknown') not in ('mobile', 'voip') then
    return case coalesce(v_c.line_type, 'unknown')
             when 'landline' then 'That number is a landline, so it cannot receive texts.'
             else 'We have not yet checked whether that number can receive texts.'
           end;
  end if;

  v_usage := public.sms_month_usage();
  if (v_usage ->> 'at_cap')::boolean then
    return 'This month''s text-message limit (' || (v_usage ->> 'cap')
        || ') has been reached. Email is still going out as normal.';
  end if;

  return null;
end;
$$;

comment on function public.sms_account_blocked(uuid) is
  'NULL when nothing about the platform or this account stops a text, else the '
  'plain-English reason. The per-account half of sms_send_allowed, shared with '
  'sms_status so the toggle and the gate cannot disagree. service_role only.';

revoke all on function public.sms_account_blocked(uuid) from public, anon, authenticated;
grant execute on function public.sms_account_blocked(uuid) to service_role;

-- ---------------------------------------------------------------- sms_send_allowed

create or replace function public.sms_send_allowed(p_user_id uuid, p_kind text default null)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $$
begin
  -- `auth.uid() is null` FIRST and alone: `auth.uid() <> p_user_id` is NULL for
  -- an unauthenticated caller and a NULL `if` condition does not fire, which is
  -- the bug family this platform has had twenty-six of.
  if auth.uid() is null then
    null;
  elsif auth.uid() <> p_user_id and not public.is_admin() then
    return 'You are not allowed to ask about this account.';
  end if;

  if p_user_id is null then
    return 'Could not work out which account this is.';
  end if;

  -- Policy before people: a kind that never texts should not cause a single
  -- per-user lookup, and the refusal is not something this person can change.
  -- A NULL kind is refused too - an unnamed event cannot be shown to be urgent.
  if not public.sms_kind_allowed(p_kind) then
    return 'This kind of update is not sent by text'
        || coalesce(' (' || nullif(btrim(p_kind), '') || ')', '')
        || '. Email and the in-app bell carry it.';
  end if;

  -- The pause, asked the shared way. ⚠️ CONSEQUENCE, STATED ON PURPOSE: none of
  -- the kinds `sms_kind_allowed` permits are on the broadcast list, so this
  -- branch can never fire today and `set_platform_mode('paused')` no longer
  -- stops texts. That is exactly what the owner asked for on 2026-11-22 -
  -- a pause must not silence updates about work already under way - and
  -- `sms_enabled = false` remains the kill switch. The call stays here rather
  -- than being deleted as dead code so that the day a broadcast kind is added
  -- to the list above, the pause covers it with no further change.
  if public.notify_suppressed(p_kind) then
    return 'Outbound messages are paused while the site is under maintenance.';
  end if;

  return public.sms_account_blocked(p_user_id);
end;
$$;

-- ----------------------------------------------------------------------- sms_status
-- Signature and every returned field unchanged - a shipped app calls this.
-- `blocked` now asks the account question instead of asking the send gate with
-- a NULL kind, which since 20261122_sms_channel_arbitration.sql had been
-- answering "this kind of update is not sent by text" for every account.

create or replace function public.sms_status()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $$
declare
  v_uid   uuid := auth.uid();
  v_phone text;
  v_c     record;
begin
  if v_uid is null then
    return jsonb_build_object('signed_in', false, 'opted_in', false);
  end if;

  select public.sms_e164(p.phone) into v_phone from public.profiles p where p.id = v_uid;
  select * into v_c from public.sms_consent c where c.user_id = v_uid;

  return jsonb_build_object(
    'signed_in',    true,
    'has_phone',    v_phone is not null,
    'phone',        v_phone,
    'opted_in',     v_c.opt_in_at is not null
                      and (v_c.opt_out_at is null or v_c.opt_out_at < v_c.opt_in_at),
    'opt_in_at',    v_c.opt_in_at,
    'stale_phone',  v_c.opt_in_at is not null and v_c.phone is distinct from v_phone,
    'line_type',    v_c.line_type,
    'blocked',      public.sms_account_blocked(v_uid)
  );
end;
$$;
