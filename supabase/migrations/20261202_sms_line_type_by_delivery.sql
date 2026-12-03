-- 20261202_sms_line_type_by_delivery.sql
--
-- ============================================================================
-- WHY: TWILIO CANNOT TELL US WHETHER A CANADIAN NUMBER IS A MOBILE.
-- ============================================================================
-- `sms_account_blocked` refuses any number whose `line_type` is not
-- 'mobile'/'voip', and the ONLY writer of that column was a Twilio Lookup call
-- inside `send-sms`. On 2026-12-02 that lookup was run against a real Alberta
-- mobile and came back:
--
--   HTTP 200, valid=true,
--   line_type_intelligence = {"carrier_name":null,"error_code":60601,
--                             "mobile_country_code":null,
--                             "mobile_network_code":null,"type":null}
--
-- Twilio error 60601 is "Authorization required for Canada lookups": carrier
-- data on Canadian numbers is gated behind a paid non-member contract with the
-- CLNPC (Canadian Local Number Portability Consortium), which this account does
-- not hold. Every customer of a Calgary marketplace has a Canadian number.
--
-- So the gate was waiting on a fact that NOTHING on the platform was able to
-- establish. The symptom on Dec 3 would have been: SMS switched on, zero texts
-- sent, every `sms_log` row 'blocked', and all ten health checks green --
-- because a fact that cannot be obtained is an ABSENCE, and this platform's
-- entire monitoring section exists on the back of that failure class.
--
-- Note the shape of how it was found: the lookup returned **200 with the
-- failure inside the body**, so `!res.ok` never fired and no log line existed
-- anywhere. The reason it is now readable at all is the `console.warn` added to
-- `lookupLineType` the same day. GENERALISE IT: when a provider answers 200,
-- read the payload before believing the envelope.
--
-- ============================================================================
-- WHAT REPLACES IT: PROVE IT BY SENDING (owner's decision, 2026-12-02)
-- ============================================================================
-- Stop asking a third party to guess, and read the carrier's own receipt. We
-- send exactly ONE text to a number we know nothing about -- the consent
-- confirmation we would want to send anyway -- and the status callback tells us
-- what the number is:
--
--   delivered                  -> line_type = 'mobile'
--   undelivered/failed, 21614  -> line_type = 'landline'   ("not a valid mobile")
--   undelivered/failed, 30006  -> line_type = 'landline'   ("landline or unreachable")
--   anything else              -> line_type stays NULL, and we DO NOT retry
--
-- A delivery receipt is strictly better evidence than Twilio's guess: it is the
-- carrier saying it handed the message to a handset. It costs one segment per
-- customer, once, and it needs no contract with anybody.
--
-- ⚠️ THE "ANYTHING ELSE" LINE IS THE DELIBERATE CHOICE, AND IT IS THE
-- CONSERVATIVE DIRECTION. A carrier filter (30007) or an unreachable handset
-- (30003) is NOT evidence of a landline -- recording it as one would
-- permanently block a real mobile, by hand, with no way for the person to fix
-- it from their own settings screen. So those leave the number unknown and
-- un-texted, which is a visible nothing rather than a silent wrong answer. The
-- escape hatch for a lost receipt is `sms_record_line_type(phone, 'mobile')`,
-- service_role only.
--
-- ⚠️ ONE VERIFY TEXT PER NUMBER, EVER -- keyed on the PHONE, not the account.
-- Keyed on the account it would never re-run after someone changes their
-- number, and `sms_set_opt_in` already nulls `line_type` on a phone change
-- precisely so the new number gets checked. Keyed on the phone, both cases are
-- right and one rule covers them.
--
-- ============================================================================
-- WHAT THIS MIGRATION DOES NOT DO
-- ============================================================================
-- It does not touch `sms_enabled` (still false) or `sms_effective_date` (still
-- 2026-12-03). Before that date the verification text is refused like anything
-- else, which is correct -- the 14-day notice under UA §12 / Privacy §14 has to
-- run before we text anyone for any reason, consent confirmation included.
-- Nothing re-kicks those refusals on a timer; instead `send-sms` kicks a verify
-- the next time a real notification is refused for want of a line type, so the
-- platform heals on demand rather than on a sweep.
--
-- Guards touched: NONE of the four payout guards. No money path is involved.

-- ---------------------------------------------------------------------------
-- 1. `sms_verify` becomes an allowed kind.
-- ---------------------------------------------------------------------------
-- It is NOT a notification and nothing in the product generates it. It exists
-- so the one message that establishes a line type goes through the same single
-- gate and the same single sender as everything else, rather than earning a
-- side door around consent, the cap and the effective date.
create or replace function public.sms_kind_allowed(p_kind text)
 returns boolean
 language sql
 immutable
as $function$
  select lower(btrim(coalesce(p_kind, ''))) in (
    -- The one-off that establishes whether a number can receive texts at all.
    -- See 20261202_sms_line_type_by_delivery.sql for why this is the only way
    -- to learn that about a Canadian number.
    'sms_verify',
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
$function$;

-- ---------------------------------------------------------------------------
-- 2. `sms_account_blocked` gains an explicit line-type bypass.
-- ---------------------------------------------------------------------------
-- DROP first, then CREATE: adding a parameter with a DEFAULT on top of the old
-- one-argument signature leaves both in the catalog and PostgREST resolves the
-- call ambiguously. The grants are re-issued below BECAUSE drop+create resets
-- the ACL to the defaults (create-or-replace would have preserved it), which
-- is the trap CLAUDE.md records from 2026-11-04.
--
-- The bypass is a BOOLEAN PARAMETER and not a string match on the refusal this
-- function returns. `sms_send_allowed` is the only caller that passes true, and
-- it must not branch on wording where the state can answer -- the rule that
-- cost this platform a "you owe a balance" message for a platform settlement
-- delay.
--
-- ⚠️ A KNOWN LANDLINE IS STILL REFUSED, bypass or not. The bypass exists to
-- establish an UNKNOWN line type; re-texting a number we have already proved
-- cannot receive texts is money spent to be told the same thing twice.
drop function if exists public.sms_account_blocked(uuid);

create function public.sms_account_blocked(
  p_user_id uuid,
  p_ignore_line_type boolean default false
)
 returns text
 language plpgsql
 stable security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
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
    -- Proved unable to receive texts. No bypass: we already know the answer.
    if v_c.line_type = 'landline' then
      return 'That number is a landline, so it cannot receive texts.';
    end if;
    -- Not yet known. The verification text is the ONE message allowed through
    -- here, because it is the only thing that can turn this into a known answer.
    if not p_ignore_line_type then
      return 'We have not yet checked whether that number can receive texts.';
    end if;
  end if;

  v_usage := public.sms_month_usage();
  if (v_usage ->> 'at_cap')::boolean then
    return 'This month''s text-message limit (' || (v_usage ->> 'cap')
        || ') has been reached. Email is still going out as normal.';
  end if;

  return null;
end;
$function$;

revoke all on function public.sms_account_blocked(uuid, boolean) from public;
grant execute on function public.sms_account_blocked(uuid, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 3. `sms_send_allowed` handles the verification kind.
-- ---------------------------------------------------------------------------
create or replace function public.sms_send_allowed(p_user_id uuid, p_kind text default null::text)
 returns text
 language plpgsql
 stable security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_phone text;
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

  -- ---- The verification text. Every other rule still applies to it: it is
  -- ---- refused before the effective date, without consent, after an opt-out,
  -- ---- when push is live and at the monthly cap. The ONLY thing it is allowed
  -- ---- past is the unknown line type that it exists to resolve.
  if lower(btrim(coalesce(p_kind, ''))) = 'sms_verify' then
    select public.sms_e164(p.phone) into v_phone
      from public.profiles p where p.id = p_user_id;
    if v_phone is null then
      return 'There is no mobile number on this account.';
    end if;

    -- Nothing to establish.
    if exists (select 1 from public.sms_consent c
                where c.user_id = p_user_id
                  and c.line_type in ('mobile', 'voip', 'landline')) then
      return 'We already know whether that number can receive texts.';
    end if;

    -- ONE PER NUMBER, EVER. Keyed on the phone and on status='sent', so a
    -- refusal (which logs 'blocked') does not burn the single attempt, and a
    -- new number on the same account gets its own check.
    if exists (select 1 from public.sms_log l
                where l.phone = v_phone
                  and l.kind = 'sms_verify'
                  and l.status = 'sent') then
      return 'A check text has already been sent to that number.';
    end if;

    return public.sms_account_blocked(p_user_id, true);
  end if;

  return public.sms_account_blocked(p_user_id);
end;
$function$;

revoke all on function public.sms_send_allowed(uuid, text) from public;
grant execute on function public.sms_send_allowed(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. The carrier's receipt writes the line type.
-- ---------------------------------------------------------------------------
-- This is the whole mechanism, and it lives here rather than in `sms-webhook`
-- so there is ONE copy of the rule and the webhook needed no redeploy. It still
-- NEVER touches `sms_log.status` -- `sms_log_dedupe_key_uniq` and
-- `sms_log_month_idx` are both PARTIAL on status='sent', so mutating it would
-- free the dedupe key for a second send and drop the row out of the cap count.
create or replace function public.sms_record_delivery(p_provider_sid text, p_status text, p_reason text default null::text)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_sid    text := nullif(btrim(coalesce(p_provider_sid, '')), '');
  v_status text := lower(nullif(btrim(coalesce(p_status, '')), ''));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_n      int  := 0;
  v_kind   text;
  v_phone  text;
  v_type   text;
begin
  if v_sid is null or v_status is null then return 0; end if;

  if v_status not in ('accepted','queued','scheduled','sending','sent',
                      'delivered','undelivered','failed','canceled','cancelled') then
    v_status := 'unknown';
  end if;

  update public.sms_log l
     set delivery_status = v_status,
         delivery_at     = now(),
         delivery_reason = v_reason
   where l.provider_sid = v_sid
     and coalesce(l.delivery_status, '') not in ('delivered','undelivered','failed')
  returning l.kind, l.phone into v_kind, v_phone;

  get diagnostics v_n = row_count;

  -- ---- Learn the line type from the receipt, on the verification text only.
  -- Guarded on v_n > 0, so only the FIRST final receipt for a message teaches
  -- us anything -- the update above refuses to overwrite a settled verdict, and
  -- this must not draw a conclusion from a callback it just ignored.
  if v_n > 0 and v_kind = 'sms_verify' and v_phone is not null then
    v_type := case
      -- The carrier handed it to a handset. That is a mobile, by definition.
      when v_status = 'delivered' then 'mobile'
      -- 21614 "not a valid mobile number", 30006 "landline or unreachable
      -- carrier". Matched on a digit boundary so 306006 or 121614 inside a
      -- message SID or a free-text reason cannot trigger it.
      when v_status in ('undelivered','failed')
           and coalesce(v_reason, '') ~ '(^|[^0-9])(21614|30006)([^0-9]|$)'
        then 'landline'
      -- ⚠️ EVERYTHING ELSE LEAVES IT UNKNOWN ON PURPOSE. 30007 is a carrier
      -- filter and 30003 an unreachable handset; both happen to real mobiles,
      -- and recording either as a landline would permanently block a number
      -- the person cannot unblock from their own settings screen.
      else null
    end;

    if v_type is not null then
      -- Cosmetic relative to the receipt itself, so it gets its own guard: a
      -- failure here must not lose the delivery row, which is the evidence.
      begin
        perform public.sms_record_line_type(v_phone, v_type);
      exception when others then
        raise warning 'sms_record_delivery: line type write failed for %: %', v_sid, sqlerrm;
      end;
    end if;
  end if;

  return v_n;
end;
$function$;

revoke all on function public.sms_record_delivery(text, text, text) from public;
grant execute on function public.sms_record_delivery(text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. The kicker that sends the verification text.
-- ---------------------------------------------------------------------------
-- NOT a pause bypass despite holding a `net.http_post`: it posts to `send-sms`,
-- which asks `sms_send_allowed` -> `notify_suppressed` on every single send, so
-- the pause is enforced at the destination rather than duplicated here. There
-- is deliberately no `dedupe_key` -- the "one per number, ever" rule in
-- `sms_send_allowed` is keyed on the phone, and a second rule keyed on the
-- account would quietly disagree with it the day someone changes their number.
create or replace function public.sms_kick_verify(p_user_id uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
begin
  if p_user_id is null then return; end if;

  perform net.http_post(
    url := 'https://kvypmjxbbaaknvddwwai.supabase.co/functions/v1/send-sms',
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'Authorization','Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imt2eXBtanhiYmFha252ZGR3d2FpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk3MTM3MTIsImV4cCI6MjA5NTI4OTcxMn0.5VMp6SerPxUUnnjr-43N29pHbh6kpgJc71USvL_Ooj4',
      'x-ff-internal', coalesce(public.issue_internal_token('edge-internal'), '')),
    body := jsonb_build_object(
      'user_id', p_user_id::text,
      'kind',    'sms_verify',
      -- The first text we ever send a person, so `send-sms` appends
      -- " Reply STOP to opt out." to it. That makes this message both the
      -- line-type check and the compliance confirmation, which is why it says
      -- what we will and will not use the channel for.
      'body',    'Freddy Fix It: job texts are on. We''ll only text about your own '
                 || 'jobs - visits, estimates and payments. No marketing.'),
    -- pg_net defaults to 5s and send-sms makes two round trips to Twilio.
    timeout_milliseconds := 20000
  );
exception when others then
  -- A failed kick must never be allowed to cost someone their consent row,
  -- which is the only durable half of this.
  raise warning 'sms_kick_verify failed for %: %', p_user_id, sqlerrm;
end;
$function$;

revoke all on function public.sms_kick_verify(uuid) from public;
grant execute on function public.sms_kick_verify(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Opting in kicks the check.
-- ---------------------------------------------------------------------------
-- SIGNATURE UNCHANGED, deliberately: `sms_set_opt_in(boolean, text)` is frozen
-- because the opt-in UI is written against it. Only the behaviour grows.
create or replace function public.sms_set_opt_in(p_opt_in boolean, p_surface text default 'settings'::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_uid   uuid := auth.uid();
  v_phone text;
begin
  if v_uid is null then
    raise exception 'Sign in to change your text message settings.';
  end if;

  select public.sms_e164(p.phone) into v_phone from public.profiles p where p.id = v_uid;

  if p_opt_in and v_phone is null then
    raise exception 'Add a mobile number to your profile first.';
  end if;

  if p_opt_in then
    insert into public.sms_consent (user_id, phone, opt_in_at, opt_in_surface, updated_at)
    values (v_uid, v_phone, now(), coalesce(nullif(btrim(p_surface), ''), 'unknown'), now())
    on conflict (user_id) do update set
      opt_in_at      = now(),
      opt_in_surface = excluded.opt_in_surface,
      line_type      = case when sms_consent.phone is distinct from excluded.phone
                            then null else sms_consent.line_type end,
      line_type_at   = case when sms_consent.phone is distinct from excluded.phone
                            then null else sms_consent.line_type_at end,
      phone          = excluded.phone,
      updated_at     = now();
  else
    insert into public.sms_consent (user_id, phone, opt_out_at, opt_out_source, updated_at)
    values (v_uid, coalesce(v_phone, 'unknown'), now(),
            coalesce(nullif(btrim(p_surface), ''), 'settings'), now())
    on conflict (user_id) do update set
      opt_out_at     = now(),
      opt_out_source = excluded.opt_out_source,
      updated_at     = now();
  end if;

  -- ---- Establish whether that number can actually receive a text, the only
  -- ---- way available to us in Canada: send one and read the receipt.
  -- Its own exception block, for the same reason a welcome email gets one -- a
  -- failed kick is never worth the consent row it would roll back. Skipped when
  -- the answer is already on file, so changing an unrelated setting does not
  -- re-send anything. Before the effective date this is refused by the gate and
  -- logs 'blocked', which costs nothing and burns no attempt; `send-sms` kicks
  -- it again the next time a real notification is refused for want of a type.
  if p_opt_in then
    begin
      if not exists (select 1 from public.sms_consent c
                      where c.user_id = v_uid
                        and c.line_type in ('mobile', 'voip', 'landline')) then
        perform public.sms_kick_verify(v_uid);
      end if;
    exception when others then
      raise warning 'sms_set_opt_in: verify kick failed for %: %', v_uid, sqlerrm;
    end;
  end if;

  return public.sms_status();
end;
$function$;

revoke all on function public.sms_set_opt_in(boolean, text) from public;
grant execute on function public.sms_set_opt_in(boolean, text) to authenticated, service_role;
