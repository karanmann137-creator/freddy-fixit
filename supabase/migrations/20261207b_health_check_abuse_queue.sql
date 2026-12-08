-- 20261207b_health_check_abuse_queue.sql
--
-- platform_health_check() gains check (12) `abuse_queue_clear`, for the report/block
-- surface added in 20261207_message_reports_and_user_blocks.sql.
--
-- WHY A HEALTH CHECK AT ALL, when `report_message` already emails every admin the
-- moment a report lands. Because a 200 from the mailer proves HANDOFF, never that
-- anybody acted -- the same gap `no_stuck_signups` exists to cover for auth mail --
-- and App Store guideline 1.2 does not ask for a report button, it asks for a
-- report button and a TIMELY RESPONSE. Of the four monitoring layers this is the
-- only one that can see a report nobody picked up: the data layer reads rows, and
-- an unresolved report is a row.
--
-- WHY IT IS SELF-CLEARING, which is the membership rule for a new check: zero
-- reports ever is green, a report under 24h old is green because it is not late
-- yet, and resolving the last one turns it green again. A permanently-red check
-- teaches the owner to ignore the whole report, which would undo all four layers at
-- once.
--
-- It carries TWO conditions because they are one question -- "is there abuse work
-- waiting for a human" -- and the second has no other home: `block_user` never
-- refuses a block (being able to block IS the guideline), so a block between the
-- two parties of a live job shuts the thread while the work, the agreement and any
-- held money all carry on, and nothing else on the platform would ever mention it.
--
-- CREATE OR REPLACE, not DROP + CREATE: the RETURNS TABLE shape is unchanged -- a
-- row is being added, not a column -- so the ACL is preserved and no grant needs
-- re-issuing. Verified with has_function_privilege afterwards rather than assumed.
--
-- The body below is the deployed definition with the new block appended, built
-- programmatically from supabase/schema/functions.sql after confirming that copy was
-- byte-identical to live `pg_get_functiondef` (both 9128 chars, md5 of every 1000-char
-- prefix matching, differing only in the snapshot writer's trailing `;`). Checks 1-11
-- are untouched.
--
-- Guards touched: NONE of the four payout guards. This function is STABLE and reads
-- only; it cannot change funded_amount, payment_status or fully_funded.

CREATE OR REPLACE FUNCTION public.platform_health_check()
 RETURNS TABLE(check_name text, ok boolean, detail text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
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
  v_rep_open   int;
  v_rep_stale  int;
  v_blk_live   int;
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
  -- (12) The abuse queue. App Store guideline 1.2 asks for a report mechanism AND a
  -- timely response, and `report_message` already emails every admin the moment a
  -- report lands -- but a 200 from the mailer proves handoff, never that anybody
  -- acted, which is the same gap `no_stuck_signups` exists to cover for auth mail.
  -- This is the only layer that can see a report nobody picked up.
  --
  -- Self-clearing three ways, which is the membership rule for a new check: zero
  -- reports ever is green, a report less than 24h old is green (it is not late yet),
  -- and resolving the last one turns it green again. It can therefore never settle
  -- into the permanently-red state that teaches the owner to skip the whole report.
  select count(*) filter (where r.resolved_at is null),
         count(*) filter (where r.resolved_at is null
                            and r.created_at < now() - interval '24 hours')
    into v_rep_open, v_rep_stale
  from public.message_reports r;

  -- A block between two people with a job under way. `block_user` never refuses one
  -- -- being able to block is the guideline -- so this is the row that puts the
  -- consequence in front of a human: the thread is shut while the work, the
  -- agreement and any held money all carry on. Stage list kept in step with
  -- LIVE_JOB_STAGES in src/lib/jobStage.ts.
  select count(*) into v_blk_live
  from public.jobs j
  where j.status in ('assigned','scheduled','in_progress','pending_confirmation')
    and j.contractor_id is not null
    and exists (select 1 from public.user_blocks b
                 where (b.blocker_id = j.client_id     and b.blocked_id = j.contractor_id)
                    or (b.blocker_id = j.contractor_id and b.blocked_id = j.client_id));

  check_name := 'abuse_queue_clear';
  ok := (v_rep_stale = 0 and v_blk_live = 0);
  detail := case
              when v_rep_stale = 0 and v_blk_live = 0 and v_rep_open = 0
                then 'no reported messages waiting'
              when v_rep_stale = 0 and v_blk_live = 0
                then v_rep_open || ' reported message(s) open, none over 24h old'
              else trim(both ' ' from
                     case when v_rep_stale > 0 then v_rep_stale
                          || ' reported message(s) have been open over 24 hours. '
                          || 'Apple requires a timely response to a report, and the '
                          || 'person who sent it has been told we were notified. '
                          || 'Admin dashboard, Flagged tab. ' else '' end
                  || case when v_blk_live > 0 then v_blk_live
                          || ' live job(s) have a block between the client and the '
                          || 'pro, so they cannot message each other while the work '
                          || 'and the held money carry on. Someone has to call them.'
                     else '' end)
            end;
  return next;
end $function$;