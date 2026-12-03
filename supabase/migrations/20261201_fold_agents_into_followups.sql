-- 2026-12-01 — Fold the Agents tab into Follow-ups.
--
-- WHY. The Agents tab held two panels and a two-step-gated approval queue. In the
-- month it existed it took 14 proposals: 2 acted on, 1 rejected, and ELEVEN expired
-- without the owner touching them. The likeliest reason is mechanical rather than
-- indifference: `admin_review_agent_action` carries `admin_guard()`, so every single
-- "yes, I called this lead" demanded an emailed two-step code. A status stamp that
-- costs a code is a status stamp nobody applies, and the queue silently became a
-- list of things that rotted.
--
-- So the queue moves into the Leads tab (renamed Follow-ups) next to `quote_leads`,
-- and closing a finding there gets its own door with no second factor. The roster
-- panel is deleted outright and replaced by a health check, because the roster only
-- ever answered one question — "is the sweep still running?" — and that question
-- belongs in the daily report the owner already receives, not on a tab he has to
-- remember to open.
--
-- WHAT IS DELIBERATELY NOT DONE HERE:
--
--   * `admin_review_agent_action` keeps `admin_guard()` and is NOT touched. The new
--     RPC below refuses any kind that `agent_kind_needs_harness()` calls true, so
--     "I did this myself" and "release this to a bot" stay two different doors with
--     two different costs. Dropping the factor from the shared RPC would have taken
--     the factor off the second case too.
--
--   * The seven disabled `agent_registry` rows are NOT pruned, though they are now
--     invisible from every surface. `agent_propose_action` RAISES for an agent that
--     is not on the roster, and `social-bot` is one of those seven while
--     `social-bot-brain` is still deployed — so deleting its row would convert a
--     live function's proposals into a hard error with nothing watching. A dead row
--     costs nothing; the health check below only looks at `enabled = true`, so the
--     seven cannot make it red.

-- ---------------------------------------------------------------------------
-- 1. admin_close_followup — stamp a lead-response finding without a second factor.
-- ---------------------------------------------------------------------------

create or replace function public.admin_close_followup(
  p_action_id uuid,
  p_handled   boolean
) returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v public.agent_actions;
begin
  -- auth.uid() is tested FIRST and with `is null`, per the null-unsafe-guard rule:
  -- `v_x <> auth.uid()` is NULL for an anon caller and a NULL `if` does not fire.
  if auth.uid() is null then
    raise exception 'admin_close_followup requires a signed-in admin';
  end if;

  if not public.is_admin() then
    raise exception 'admin_close_followup requires an admin';
  end if;

  select * into v from public.agent_actions where id = p_action_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'That follow-up no longer exists.');
  end if;

  -- THE WHOLE POINT OF THIS FUNCTION. It may only stamp findings the OWNER acts on
  -- personally — the ones that terminate at 'sent' because a human already made the
  -- call or sent the email. Anything a harness would execute keeps the second
  -- factor, via admin_review_agent_action. `agent_kind_needs_harness` returns TRUE
  -- for an unknown kind, so a kind added later is refused here by default rather
  -- than quietly losing its factor.
  if public.agent_kind_needs_harness(v.kind) then
    return jsonb_build_object(
      'ok', false,
      'reason', 'This one is executed by an agent, not by you, so it still needs the '
             || 'two-step code. Approve it from the queue instead.');
  end if;

  if v.status not in ('pending', 'approved') then
    return jsonb_build_object('ok', false,
      'reason', 'That follow-up is already ' || v.status || '.');
  end if;

  update public.agent_actions
     set status      = case when p_handled then 'sent' else 'rejected' end,
         approved_by = auth.uid(),
         approved_at = now(),
         result      = coalesce(result, '{}'::jsonb)
                       || jsonb_build_object('closed_by_owner', true)
   where id = p_action_id
  returning * into v;

  -- Immediately after the guard, so "logged iff committed" comes free: an RPC is one
  -- transaction, so a refused or failed close rolls its own log row back.
  perform public.log_admin_action(
    'admin_close_followup', 'agent_actions', p_action_id::text,
    jsonb_build_object('kind', v.kind, 'agent', v.agent, 'handled', p_handled));

  return jsonb_build_object('ok', true, 'status', v.status);
end $$;

-- `drop function` + `create` resets the ACL to Supabase's defaults; `create or
-- replace` preserves it. This is a fresh function either way, so issue the grants
-- explicitly and revoke the PUBLIC default (revoking from anon alone is a no-op).
revoke all on function public.admin_close_followup(uuid, boolean) from public;
revoke all on function public.admin_close_followup(uuid, boolean) from anon;
grant execute on function public.admin_close_followup(uuid, boolean) to authenticated;
grant execute on function public.admin_close_followup(uuid, boolean) to service_role;

comment on function public.admin_close_followup(uuid, boolean) is
  'Marks a lead-response finding handled or dismissed. Plain is_admin(), no second '
  'factor, because it only stamps findings the owner acts on himself — it refuses '
  'any kind agent_kind_needs_harness() calls true, and refuses unknown kinds.';

-- ---------------------------------------------------------------------------
-- 2. platform_health_check — check 11, lead_sweep_running.
-- ---------------------------------------------------------------------------
-- This is what replaces the roster panel, and it is the half of the fold that must
-- not be skipped. The `lead-response` sweep is the only standing watcher for
-- `stranded_request` — the defect that stranded five of the six requests that ever
-- got an accepted bid — and for `unreachable_trade`, a service mapped to a specialty
-- nobody holds, which reaches NOBODY with no error and no empty state. Both are
-- ABSENCES, and an agent that quietly stops running looks exactly like an agent with
-- nothing to report.
--
-- SELF-CLEARING in three directions, which is the membership rule for a new check:
--   * every roster agent disabled  -> green (nothing is expected to run)
--   * last run inside expected_every * 1.5 -> green
--   * one successful run turns it green again
-- A permanently-red check teaches the owner to ignore the whole report.

create or replace function public.platform_health_check()
 returns table(check_name text, ok boolean, detail text)
 language plpgsql
 stable security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_rate       numeric := platform_fee_rate();
  v_bad_fees   int;
  v_stuck      int;
  v_owing      int;
  v_short      int;
  v_signup     int;
  v_oldest_h   int;
  v_missing    text;
  v_lapsed     int;
  v_noadmin    int;
  v_blocked    int;
  v_pros       int;
  v_sms_on     boolean;
  v_sms_from   text;
  v_sms_sent   int;
  v_sms_deliv  int;
  v_ag_on      int;
  v_ag_stale   int;
  v_ag_err     int;
  v_ag_names   text;
begin
  check_name := 'fee_rate_sane';
  ok := (v_rate is not null and v_rate >= 0 and v_rate < 0.20);
  detail := 'platform_fee_rate() = ' || coalesce(v_rate::text,'NULL');
  return next;

  select count(*) into v_bad_fees
  from jobs
  where client_fee is not null
    and amount is not null
    and client_fee <> 0
    and abs(client_fee - round(amount * v_rate, 2)) > 0.01;
  check_name := 'charged_fees_consistent';
  ok := (v_bad_fees = 0);
  detail := v_bad_fees || ' charged job(s) whose fee != 0 and != amount*rate';
  return next;

  select string_agg(want, ', ') into v_missing
  from (values ('platform_fee_rate'),('get_job_fee'),('referral_waiver_eligible'),
               ('list_open_jobs'),('admin_rank_contractors'),('kick_reconcile_payouts'),
               ('admin_guard'),('admin_action_allowed'),('mfa_ok'),
               ('contract_ready'),('job_money_block'),
               ('mfa_request_code'),('mfa_verify'),('mfa_use_recovery'),('mfa_status')
       ) as t(want)
  where not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = t.want);
  check_name := 'critical_rpcs_present';
  ok := (v_missing is null);
  detail := coalesce('missing: ' || v_missing, 'all 15 present (6 money, 5 gates, 4 doors)');
  return next;

  select count(*) into v_stuck
  from jobs
  where status = 'completed'
    and payment_status = 'held'
    and coalesce(fully_funded, false)
    and client_confirmed_at is not null
    and disputed_at is null
    and client_confirmed_at < now() - interval '2 hours';
  check_name := 'no_stuck_payouts';
  ok := (v_stuck = 0);
  detail := v_stuck || ' confirmed job(s) held >2h without payout';
  return next;

  select count(*) into v_owing
  from jobs
  where payment_status = 'held'
    and not coalesce(fully_funded, false)
    and disputed_at is null
    and contractor_completed_at is not null
    and contractor_completed_at < now() - interval '3 days';
  check_name := 'no_unpaid_balances';
  ok := (v_owing = 0);
  detail := v_owing || ' finished job(s) with a balance unpaid for >3 days';
  return next;

  select count(*) into v_short
  from jobs
  where payment_status = 'released'
    and total_charged is not null
    and funded_amount < total_charged - 0.01;
  check_name := 'no_underfunded_payouts';
  ok := (v_short = 0);
  detail := v_short || ' released job(s) that were paid out while under-funded';
  return next;

  select count(*),
         coalesce(max(extract(epoch from (now() - u.created_at)) / 3600), 0)::int
    into v_signup, v_oldest_h
  from auth.users u
  where u.email_confirmed_at is null
    and u.last_sign_in_at is null
    and u.created_at < now() - interval '24 hours'
    and u.created_at > now() - interval '7 days';
  check_name := 'no_stuck_signups';
  ok := (v_signup = 0);
  detail := case
              when v_signup = 0 then 'every signup in the last 7 days got in'
              else v_signup || ' account(s) never confirmed and never signed in (oldest '
                   || v_oldest_h || 'h) - check the Supabase auth mailer'
            end;
  return next;

  select count(*) into v_lapsed
  from profiles p
  where p.role = 'admin'
    and not coalesce((public.admin_action_allowed(p.id)->>'ok')::boolean, true);

  select count(*) into v_noadmin from profiles where role = 'admin';

  check_name := 'admin_can_act';
  ok := (v_lapsed = 0 and v_noadmin > 0);
  detail := case
              when v_noadmin = 0 then 'NO account has role=admin - nobody can administer the platform'
              when v_lapsed = 0  then v_noadmin || ' admin(s), all currently able to act'
              else v_lapsed || ' of ' || v_noadmin || ' admin(s) blocked: two-step window lapsed, so every '
                   || 'guarded action is refused. Fix: sign in and enter the emailed code, or use a recovery code.'
            end;
  return next;

  select count(*), count(distinct j.contractor_id) into v_blocked, v_pros
  from jobs j
  join contractors c on c.id = j.contractor_id
  where j.payment_status = 'unpaid'
    and j.status not in ('cancelled','completed')
    and j.disputed_at is null
    and not coalesce(c.stripe_payouts_enabled, false);
  check_name := 'no_jobs_blocked_on_payout_onboarding';
  ok := (v_blocked = 0);
  detail := case
              when v_blocked = 0 then 'no live job is waiting on contractor payout onboarding'
              else v_blocked || ' live job(s) can never be paid: ' || v_pros
                   || ' contractor(s) have not finished Stripe payout onboarding, so '
                   || 'contract_ready() refuses and the client waits with no explanation'
            end;
  return next;

  v_sms_on   := coalesce((select (value #>> '{}')::boolean from public.platform_settings
                            where key = 'sms_enabled'), false);
  v_sms_from := coalesce((select nullif(btrim(value #>> '{}'), '') from public.platform_settings
                            where key = 'sms_from_number'), '');

  select count(*) filter (where l.status = 'sent'),
         count(*) filter (where l.status = 'sent' and l.delivery_status = 'delivered')
    into v_sms_sent, v_sms_deliv
  from public.sms_log l
  where l.created_at > now() - interval '48 hours'
    and l.created_at < now() - interval '1 hour';

  check_name := 'sms_delivering';
  ok := case
          when not v_sms_on   then true
          when v_sms_from = '' then false
          when v_sms_sent = 0 then true
          else v_sms_deliv > 0
        end;
  detail := case
              when not v_sms_on then 'SMS is off (platform_settings.sms_enabled = false) - nothing to check'
              when v_sms_from = '' then 'SMS is ON but platform_settings.sms_from_number is empty, so every '
                   || 'send refuses. Set the Twilio number or turn sms_enabled back off.'
              when v_sms_sent = 0 then 'SMS is on; nothing sent in the last 48h'
              else v_sms_deliv || ' of ' || v_sms_sent || ' message(s) in the last 48h confirmed delivered'
                   || case when v_sms_deliv = 0
                        then ' - NOTHING is landing. Either a Canadian carrier is filtering the number, '
                             || 'the Twilio account is suspended, or the status callback URL is wrong. '
                             || 'All three look identical from here.'
                        else '' end
            end;
  return next;

  -- (11) The roster panel, as a row. Only `enabled = true` agents count, so the
  -- seven never-run roster rows cannot make this red, and turning an agent off is
  -- a valid way to clear it. `expected_every` NULL means "no cadence declared",
  -- which is not a promise to run, so it is never stale.
  select count(*),
         count(*) filter (
           where r.expected_every is not null
             and coalesce(
                   (select max(x.started_at) from public.agent_runs x where x.agent = r.agent),
                   '-infinity'::timestamptz
                 ) < now() - (r.expected_every * 1.5)),
         string_agg(r.agent, ', ') filter (
           where r.expected_every is not null
             and coalesce(
                   (select max(x.started_at) from public.agent_runs x where x.agent = r.agent),
                   '-infinity'::timestamptz
                 ) < now() - (r.expected_every * 1.5))
    into v_ag_on, v_ag_stale, v_ag_names
  from public.agent_registry r
  where r.enabled;

  select count(*) into v_ag_err
  from public.agent_runs x
  join public.agent_registry r on r.agent = x.agent and r.enabled
  where x.status = 'error'
    and x.started_at > now() - interval '7 days';

  check_name := 'lead_sweep_running';
  ok := (v_ag_stale = 0 and v_ag_err = 0);
  detail := case
              when v_ag_on = 0 then 'no background sweep is enabled - nothing to check'
              when v_ag_stale > 0 then v_ag_names || ' has not run in over 1.5x its expected '
                   || 'interval. Nothing is watching for stranded requests or unreachable '
                   || 'trades, and a sweep that stopped looks identical to a sweep with '
                   || 'nothing to report. Check the pg_cron job.'
              when v_ag_err > 0 then v_ag_on || ' sweep(s) running, but ' || v_ag_err
                   || ' run(s) errored in the last 7 days - see agent_runs.error'
              else v_ag_on || ' sweep(s) running on schedule'
            end;
  return next;
end $function$;
