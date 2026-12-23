-- ============================================================================
-- Turn SMS on, and build the thing that makes the switch mean something.
--
-- ⚠️ `sms_enabled = true` ON ITS OWN IS VERY NEARLY INERT, AND THAT IS WHY THIS
-- MIGRATION IS NOT JUST A ONE-ROW UPDATE. Before today the only two callers of
-- `send-sms` anywhere in the platform were `sms_kick_verify` and
-- `sms_set_opt_in` — both of which exist to establish whether a number can
-- receive texts at all. `notify_user` does not mention sms, and the only
-- trigger on `public.notifications` is the Database Webhook that sends the
-- email. So flipping the switch would have made the line-type check live and
-- nothing else: not one `balance_owed`, `on_my_way` or `bid_received` would
-- ever have reached a phone, and the thirty-three kinds on
-- `sms_kind_allowed`'s list would have stayed a statement of intent.
--
-- THE BRIDGE IS ONE TRIGGER ON `public.notifications`, DELIBERATELY, for the
-- same reason the email webhook is one trigger: every notification on this
-- platform is a row in that table, so a bridge mounted there covers every
-- emitter that exists and every emitter anyone writes later, including ones
-- that reach the table without going through `notify_user`. The alternative —
-- a `perform sms_kick_*` added next to each `insert into notifications` — is
-- the duplicate-emitter shape this repo has already been bitten by, and
-- `CLAUDE.md` is explicit that a duplicate emitter can only be found by
-- reading the emitting function, never by reading the type list.
--
-- WHAT THIS DOES NOT ADD IS A SECOND OPINION ABOUT WHO MAY BE TEXTED. The
-- gate below is `sms_send_allowed` minus exactly two things, and both
-- omissions are forced:
--   * the identity guard, because the trigger runs in the ACTOR's session and
--     the recipient is usually someone else. A contractor pressing "Collect
--     payment now" inserts a notification for the CLIENT, so `auth.uid()` is
--     the contractor and `sms_send_allowed`'s first branch would answer "You
--     are not allowed to ask about this account." — a refusal about the
--     wrong question. `sms_account_blocked` carries no authz of its own for
--     precisely this reason and is the right entry point from a trigger.
--   * the `sms_verify` branch, which is about a kind no notification has.
-- Everything else — the global switch, the effective date, push arbitration,
-- the phone, consent, opt-out, the changed-number case, the proven line type
-- and the monthly cap — is read from the one authority, so the reason a text
-- is refused here and the reason `send-sms` refuses it cannot drift.
--
-- `send-sms` ASKS AGAIN ANYWAY, and that is not redundancy to tidy up: this
-- gate exists to avoid a pointless network round trip and a `status='blocked'`
-- row for every one of the notification types we have already decided never to
-- text (`job_in_field` alone is 141 rows and growing). The decision still
-- belongs to `send-sms`, which holds the Twilio credential.
--
-- MONEY: this migration touches NONE of the four payout guards. It inserts no
-- row, writes no column, and reads nothing under `jobs` except via
-- `notifications.job_id`, which it passes through untouched. `funded_amount`,
-- `payment_status`, `fully_funded` and `total_charged` are not named anywhere
-- in it.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The kicker.
-- ---------------------------------------------------------------------------
create or replace function public.sms_kick_notification(
  p_user_id         uuid,
  p_type            text,
  p_title           text,
  p_body            text,
  p_job_id          uuid,
  p_notification_id uuid
) returns void
language plpgsql
security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_role   text;
  v_link   text;
  v_msg    text;
  v_max    int;
  v_prefix constant text := 'Freddy Fix It: ';
begin
  if p_user_id is null then return; end if;

  -- Policy before people, the same order `sms_send_allowed` uses: a kind that
  -- never texts must not cause a single per-user lookup.
  if not public.sms_kind_allowed(p_type) then return; end if;

  -- The pause, asked the shared way. No kind on the allow list is a broadcast
  -- today, so this cannot fire yet — it is here so that the day a broadcast
  -- kind is added to that list, the pause covers it through this path too.
  -- Without it, this trigger would be exactly the "a new net.http_post in a
  -- function body is a pause bypass" case CLAUDE.md names.
  if public.notify_suppressed(p_type) then return; end if;

  -- The one authority on whether this person can be texted at all.
  if public.sms_account_blocked(p_user_id) is not null then return; end if;

  -- ---- The message.
  -- A text has no subject line and no link preview, so the title and the body
  -- are joined into one sentence rather than stacked. The content is passed
  -- through unchanged: a notification body is written for a human already and
  -- rewriting it here would create a second voice for the same event.
  v_msg := btrim(coalesce(p_title, ''));
  if btrim(coalesce(p_body, '')) <> '' then
    v_msg := case when v_msg = '' then '' else v_msg || ': ' end || btrim(p_body);
  end if;
  if v_msg = '' then return; end if;   -- nothing to say; say nothing

  select p.role into v_role from public.profiles p where p.id = p_user_id;
  v_link := 'https://freddyfixit.ca/'
         || case when v_role = 'contractor' then 'contractor-dashboard'
                 else 'client-dashboard' end;

  -- `send-sms` enforces BODY_MAX = 300 and appends " Reply STOP to opt out."
  -- (23 characters) to the first text a number ever receives. An over-long
  -- body is refused there, which would show up as silence rather than as a
  -- truncated text, so the trimming happens HERE where the budget is known.
  -- 270 leaves the footer its room on every send, not just the first.
  --
  -- The ellipsis is three ASCII periods on purpose. A single "…" is outside
  -- GSM-7, which would push the whole message into UCS-2 and halve the
  -- per-segment character count — a cosmetic character silently doubling the
  -- cost and the filtering risk of every truncated text we send.
  v_max := 270 - length(v_prefix) - length(v_link) - 1;
  if length(v_msg) > v_max then
    v_msg := btrim(left(v_msg, v_max - 3)) || '...';
  end if;

  perform net.http_post(
    url := 'https://kvypmjxbbaaknvddwwai.supabase.co/functions/v1/send-sms',
    headers := jsonb_build_object(
      'Content-Type','application/json',
      'Authorization','Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imt2eXBtanhiYmFha252ZGR3d2FpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk3MTM3MTIsImV4cCI6MjA5NTI4OTcxMn0.5VMp6SerPxUUnnjr-43N29pHbh6kpgJc71USvL_Ooj4',
      'x-ff-internal', coalesce(public.issue_internal_token('edge-internal'), '')),
    body := jsonb_build_object(
      'user_id',    p_user_id::text,
      'kind',       lower(btrim(p_type)),
      'body',       v_prefix || v_msg || ' ' || v_link,
      'job_id',     p_job_id,
      -- ⚠️ THIS IS A RETRY GUARD, NOT A THROTTLE, AND THE DIFFERENCE IS THE
      -- WHOLE DESIGN. `sms_log_dedupe_key_uniq` is UNIQUE on `dedupe_key`
      -- WHERE `status = 'sent'`, so keying on the notification id means one
      -- text per notification row and no more. It deliberately does NOT key
      -- on (type, user, job): every emitter upstream already carries its own
      -- throttle — `message_email_log` holds ~15 minutes per (job, recipient),
      -- `reminder_log` holds the 24h/3d/7d balance ladder one rung at a time,
      -- `owner_alert_is_new` holds 7 days — and a second throttle layered on
      -- top would swallow the later rungs of exactly the ladders those
      -- throttles were built to pace. Inherit the throttle; do not invent one.
      'dedupe_key', 'notif:' || p_notification_id::text),
    -- pg_net defaults to 5s and send-sms makes two round trips to Twilio.
    timeout_milliseconds := 20000
  );
exception when others then
  -- A failed kick must never cost the notification row or the email that goes
  -- with it. Those are the durable half; the text is the nice-to-have.
  raise warning 'sms_kick_notification failed for %: %', p_notification_id, sqlerrm;
end;
$function$;

revoke execute on function public.sms_kick_notification(uuid, text, text, text, uuid, uuid)
  from public, anon, authenticated;
grant  execute on function public.sms_kick_notification(uuid, text, text, text, uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. The trigger.
-- ---------------------------------------------------------------------------
create or replace function public.sms_on_notification()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
begin
  -- A second exception block around a function that already has one. It is not
  -- belt-and-braces about the same failure: the kicker's handler cannot catch
  -- the kicker being ABSENT, which is the state a half-applied migration
  -- leaves behind. Without this, that state would turn every notification
  -- insert on the platform into an error — the bell, the email and the job
  -- event all lost to a text message.
  begin
    perform public.sms_kick_notification(
      new.user_id, new.type, new.title, new.body, new.job_id, new.id);
  exception when others then
    raise warning 'sms_on_notification failed for %: %', new.id, sqlerrm;
  end;
  return new;
end;
$function$;

revoke execute on function public.sms_on_notification() from public, anon, authenticated;

drop trigger if exists sms_on_notification_insert on public.notifications;
create trigger sms_on_notification_insert
  after insert on public.notifications
  for each row execute function public.sms_on_notification();

-- ---------------------------------------------------------------------------
-- 3. `sms_status()` gains a structured `enabled`.
--
-- The Settings panel needs to tell "the whole feature is off platform-wide"
-- (hide the row — nobody needs a control for something that does not run yet)
-- apart from "this account has not asked for texts" (show the control; that is
-- the thing it changes). Both arrive today as prose in `blocked`, and
-- CLAUDE.md forbids branching on a server message's wording where the state
-- itself can answer. So the state answers.
--
-- `create or replace`, never `drop` + `create`: a recreate RESETS the ACL to
-- Supabase's defaults and would hand `anon` execute back on a function that
-- reads a phone number.
-- ---------------------------------------------------------------------------
create or replace function public.sms_status()
returns jsonb
language plpgsql
stable security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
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
    'enabled',      coalesce((select (value #>> '{}')::boolean from public.platform_settings
                               where key = 'sms_enabled'), false),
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
$function$;

-- ---------------------------------------------------------------------------
-- 4. The switch.
--
-- `sms_effective_date` already defaults to 2026-12-03, which is in the past,
-- so this is the last gate standing. Scope of the blast radius, stated plainly
-- because "turn it on" deserves a number: 32 accounts have a phone on file and
-- exactly ONE has ever consented, so the first texts this sends go to one
-- number. Everyone else stays on email until they opt in through the Settings
-- panel shipped alongside this — which, until today, did not exist either.
-- ---------------------------------------------------------------------------
insert into public.platform_settings (key, value)
values ('sms_enabled', 'true'::jsonb)
on conflict (key) do update set value = excluded.value, updated_at = now();
