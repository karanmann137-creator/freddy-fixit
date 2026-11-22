-- Which events may text, and what happens when the same person also has the app.
--
-- This answers two questions the gate half left open, and it answers both in
-- `sms_send_allowed` — the ONE function every send already passes through — so a
-- sender cannot forget to ask. `p_kind` has been a parameter of that function
-- since it was written and was never read; this is what it was reserved for.
--
-- ============================================================================
-- RULE 1. EMAIL IS NEVER SUPPRESSED BY EITHER CHANNEL.
-- ============================================================================
-- Push and SMS are both ADDITIONS to email, never replacements for it. That one
-- sentence is what makes the rest of this file safe to get wrong: if push is
-- dead and SMS is suppressed, the person still gets the email they have always
-- got. Nothing here can produce silence. Do not "optimise" this by gating email
-- on push — that converts a cosmetic duplicate into the absence class that every
-- real outage on this platform has belonged to.
--
-- ============================================================================
-- RULE 2. A KIND MUST BE ON THE LIST, AND THE LIST IS DEFAULT-DENY.
-- ============================================================================
-- `sms_kind_allowed()` is an explicit whitelist and an unknown kind returns
-- FALSE. That direction is deliberate: a text costs money, lands on a device the
-- person did not ask us to interrupt, and is the one channel a carrier can
-- penalise us for. The failure we want is a missing text, never a surprise one.
-- Contrast `agent_kind_needs_harness`, which returns TRUE for an unknown kind
-- because there the unsafe direction is invisible-unhandled. Same pattern, the
-- fail-safe direction is decided per case.
--
-- WHAT IS ON THE LIST: things that happen DURING a job, where being told an hour
-- later costs the person something real — somebody is coming to the house, a
-- time moved, money is owed, a signature is blocking the work, or estimates have
-- landed and the job cannot start until one is picked.
--
-- WHAT IS DELIBERATELY NOT ON IT, and why each matters more than it looks:
--   job_in_field   The new-job alert to contractors, and at 141 rows the single
--                  highest-volume type on the platform. It is LEAD FLOW, not a
--                  job in progress. Texting every matched pro on every new
--                  request would exhaust the 500/month cap in days, and the cap
--                  is shared — so the one type that is arguably marketing would
--                  starve the types that are genuinely urgent. It is also the
--                  shape a carrier reads as promotional.
--   bids_waiting, job_still_open, seasonal, proposal_waiting, vetting_reminder,
--   contractor_guide, outreach_gap
--                  Nudges and digests. A nudge is by definition not urgent, and
--                  nudging by text is what the Privacy Policy promises we will
--                  not do ("We do not send marketing or promotional text
--                  messages"). Adding one of these to the list contradicts a
--                  published legal term, not just a preference.
--   health_alert, sms_cap_alert, owner_digest, no_quotes_alert
--                  Admin-facing. The SMS cap alert reaching the owner BY TEXT
--                  when the cap is the problem is a loop; it goes by email.
--   balance_paid, review_received, bid_declined, photo_request, bid_message,
--   account_login_fixed, request_received, application_approved, job_reopened,
--   rehire_request
--                  Real events, but nothing is waiting on the person reading
--                  them in the next ten minutes. Email and the bell carry them.
--
-- ============================================================================
-- RULE 3. ONE EVENT REACHES A PERSON ON ONE INTERRUPTING CHANNEL.
-- ============================================================================
-- Push wins when it is available, because it is free, richer, and the person
-- installed the app on purpose. So: a live push token SUPPRESSES the text for
-- that event. Push is the default and SMS is the fallback for people without the
-- app — not a second copy for people with it.
--
-- `push_live()` is written now and is INERT until the mobile app's `push_tokens`
-- table exists: it checks `to_regclass` first and returns false when the table
-- is absent, so today every caller gets false and nothing changes. The mobile PR
-- creates the table and the suppression starts working with no change here. That
-- is the whole point of landing it now — the alternative is the mobile PR having
-- to remember to come back and edit a function in this repo, which is how the
-- `photo_rules_start()` three-copy problem happened.
--
-- ⚠️ THE CONTRACT THE MOBILE SIDE MUST HONOUR, AND IT IS LOAD-BEARING:
-- `push_tokens.disabled_at` MUST be stamped when Expo returns DeviceNotRegistered
-- (app deleted, notifications switched off at the OS, token rotated). A token row
-- that stays NULL after the device stopped accepting push makes `push_live()`
-- return true forever, which suppresses the text for a push that silently goes
-- nowhere. Email still arrives, so this is a degradation and not a blackout —
-- but it is exactly the "a registered thing is not a working thing" mistake, and
-- the receipt is the only place it can be caught.

-- --------------------------------------------------------------- push_live

create or replace function public.push_live(p_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_n int := 0;
begin
  if p_user_id is null then return false; end if;

  -- Inert until the mobile app ships its table. A static reference would make
  -- this function un-runnable today; EXECUTE keeps it dormant instead, and
  -- records no catalog dependency on a table another repo owns.
  if to_regclass('public.push_tokens') is null then return false; end if;

  execute 'select count(*) from public.push_tokens '
       || 'where user_id = $1 and disabled_at is null'
    into v_n using p_user_id;

  return coalesce(v_n, 0) > 0;
end;
$$;

-- Whether an arbitrary person has our app installed is not a browser's business.
-- Revoking from public and anon alone is two thirds of the sweep: Supabase
-- separately grants EXECUTE to `authenticated` on every new function in public.
-- sms_send_allowed() is SECURITY DEFINER, so it still calls this fine.
revoke all on function public.push_live(uuid) from public, anon, authenticated;
grant execute on function public.push_live(uuid) to service_role;

-- --------------------------------------------------------- sms_kind_allowed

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
    -- The job is live and something is waiting on this person.
    'bid_received',        -- estimates have landed; nothing proceeds until one is picked
    'bid_accepted',        -- the contractor has won the work
    'job_assigned',
    'job_confirmed',
    'contract_signature',  -- fail-closed gate: no money can move until this is signed
    'estimate_owed',       -- a balance is owed
    'completion_pending'   -- confirm, or the 3-day timer confirms for you
  );
$$;

revoke all on function public.sms_kind_allowed(text) from public, anon;
grant execute on function public.sms_kind_allowed(text) to authenticated, service_role;

-- -------------------------------------------- sms_send_allowed, two branches

-- `create or replace`, NOT drop + create: a drop resets the ACL to Supabase's
-- defaults (anon + authenticated), which is precisely the hole
-- 20261119_sms_revoke_authenticated.sql existed to close. Replace preserves it.
-- Verify afterwards by reading pg_proc.proacl, never by reading this file.
create or replace function public.sms_send_allowed(p_user_id uuid, p_kind text default null)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $$
declare
  v_enabled  boolean;
  v_eff      date;
  v_phone    text;
  v_c        record;
  v_usage    jsonb;
begin
  -- auth.uid() is null FIRST and alone: service_role and internal callers have
  -- no uid, and `auth.uid() <> p_user_id` is NULL for them, and a NULL IF does
  -- not fire. Twenty-six guards on this platform have had that bug.
  if auth.uid() is null then
    null;
  elsif auth.uid() <> p_user_id and not public.is_admin() then
    return 'You are not allowed to ask about this account.';
  end if;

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

  if public.outbound_paused() then
    return 'Outbound messages are paused while the site is under maintenance.';
  end if;

  -- Policy before people: a kind that never texts should not cause a single
  -- per-user lookup, and the refusal is not something this person can change.
  -- A NULL kind is refused too - an unnamed event cannot be shown to be urgent.
  if not public.sms_kind_allowed(p_kind) then
    return 'This kind of update is not sent by text'
        || coalesce(' (' || nullif(btrim(p_kind), '') || ')', '')
        || '. Email and the in-app bell carry it.';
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
