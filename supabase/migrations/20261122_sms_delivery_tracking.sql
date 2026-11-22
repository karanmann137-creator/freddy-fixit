-- The sender half needs three things the gate half deliberately did not build:
-- somewhere to put the sending number, a way to record what the carrier did with
-- a message, and a check that notices when nothing is arriving.
--
-- WHY A SEPARATE delivery_status COLUMN AND NOT AN UPDATE TO status.
-- The obvious implementation of a Twilio status callback is `update sms_log set
-- status = 'delivered' where provider_sid = …`. That is wrong here, and it is
-- wrong in a way that is invisible until it costs money:
--
--   sms_log_dedupe_key_uniq is UNIQUE (dedupe_key) WHERE dedupe_key is not null
--                                                    AND status = 'sent'
--   sms_log_month_idx       is          (created_at DESC) WHERE status = 'sent'
--
-- Both are PARTIAL indexes predicated on status = 'sent'. Move a row off 'sent'
-- and it leaves both: the dedupe key is freed, so the same message can send a
-- second time, and the row stops counting toward the monthly cap, so the cap
-- silently stops capping. A delivery receipt arriving seconds later would have
-- undone the two protections the gate half exists to provide.
--
-- `status` therefore means WHAT WE DID (sent / blocked / error) and never
-- changes after insert. `delivery_status` means WHAT THE CARRIER DID, and only
-- the callback writes it. Two different questions, two columns.
--
-- WHY THE HEALTH CHECK IS SHAPED THE WAY IT IS. Canadian carriers filter
-- long-code A2P traffic silently: Twilio accepts the message, reports success,
-- and Bell/Rogers/Telus drop it. A provider suspension looks the same from the
-- inside. So does a mistyped status-callback URL. All three present as nothing
-- happening, which is precisely the ABSENCE class that `platform_health_check`
-- is otherwise blind to — the same reason it sat 7/7 green through the
-- 2026-11-04 lockout.
--
-- It is self-clearing by construction, which the monitoring rules require:
--   * sms_enabled = false        -> green (it is green today and every day until Dec 3)
--   * nothing sent in the window -> green (a quiet week is not a fault)
--   * sends, and at least one delivered -> green
-- It can only go red when we are actually sending and nothing is landing, and
-- it goes green again on the first delivery receipt. It ignores anything sent
-- in the last hour so a callback in flight is never read as a failure.

-- ---------------------------------------------------------------- settings

-- Empty on purpose. send-sms refuses with a named reason when this is blank
-- rather than falling back to a hardcoded number, because the number that gets
-- hardcoded is always the one that is wrong later. Holding it here is what makes
-- the long-code -> verified-toll-free move a settings change instead of a
-- redeploy: Canadian carriers filter long codes and Twilio's own Canada guidance
-- prefers toll-free, so that move is expected, not hypothetical.
insert into public.platform_settings (key, value)
values ('sms_from_number', '""'::jsonb)
on conflict (key) do nothing;

-- ------------------------------------------------------------ sms_log cols

alter table public.sms_log
  add column if not exists delivery_status text,
  add column if not exists delivery_at     timestamptz,
  add column if not exists delivery_reason text;

comment on column public.sms_log.status is
  'What WE did: sent | blocked | error. Never updated after insert - two partial '
  'indexes (dedupe and monthly cap) are predicated on status = ''sent''.';
comment on column public.sms_log.delivery_status is
  'What the CARRIER did, per Twilio status callback: queued | sending | sent | '
  'delivered | undelivered | failed. Written only by sms_record_delivery().';

-- The callback looks a row up by sid and nothing else ever does.
create index if not exists sms_log_provider_sid_idx
  on public.sms_log (provider_sid)
  where provider_sid is not null;

-- ------------------------------------------------------- record a delivery

create or replace function public.sms_record_delivery(
  p_provider_sid text,
  p_status       text,
  p_reason       text default null
) returns int
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_sid    text := nullif(btrim(coalesce(p_provider_sid, '')), '');
  v_status text := lower(nullif(btrim(coalesce(p_status, '')), ''));
  v_n      int  := 0;
begin
  if v_sid is null or v_status is null then return 0; end if;

  -- Whitelist rather than store whatever arrives: this value is read by a health
  -- check, and an unrecognised string would quietly never equal 'delivered'.
  if v_status not in ('accepted','queued','scheduled','sending','sent',
                      'delivered','undelivered','failed','canceled','cancelled') then
    v_status := 'unknown';
  end if;

  update public.sms_log l
     set delivery_status = v_status,
         delivery_at     = now(),
         delivery_reason = nullif(btrim(coalesce(p_reason, '')), '')
   where l.provider_sid = v_sid
     -- Twilio callbacks can arrive out of order. Never overwrite a terminal
     -- state with an earlier one; a 'delivered' that gets stomped by a late
     -- 'sent' would turn the health check red on a working platform.
     and coalesce(l.delivery_status, '') not in ('delivered','undelivered','failed');

  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Browser callers have no business here: a forged 'delivered' would paper over
-- exactly the outage this column exists to reveal. Revoking from public and anon
-- alone is two thirds of the sweep - Supabase separately grants EXECUTE to
-- `authenticated` on every new function in `public`, which is the hole
-- 20261119_sms_revoke_authenticated.sql had to come back and close on the other
-- five. Verify with pg_proc.proacl, never by reading this file.
revoke all on function public.sms_record_delivery(text, text, text) from public, anon, authenticated;
grant execute on function public.sms_record_delivery(text, text, text) to service_role;

-- ------------------------------------------------- health check 10 of 10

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

  -- Widened 2026-11-04 from 6 names to 15: the original six were money-path
  -- only; the additions are the GATES and the DOORS. A gate that disappears
  -- does not raise, and a door that disappears is the 2026-11-04 lockout.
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

  -- 8) CAN THE ADMIN ACTUALLY ACT?  (added 2026-11-04, the day it bit)
  -- Asks admin_action_allowed(id) rather than re-deriving the 12-hour rule, so
  -- this check and the live gate can never disagree. Self-clearing.
  select count(*) into v_lapsed
  from profiles p
  where p.role = 'admin'
    and not coalesce((public.admin_action_allowed(p.id)->>'ok')::boolean, true);

  -- No admin at all would otherwise read as a clean pass on an empty set.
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

  -- 9) contract_ready()'s fifth reason requires stripe_payouts_enabled, so a job
  -- assigned to a contractor who has not onboarded parks the client on
  -- ContractPanel's waiting branch indefinitely with no explanation. Named in
  -- PAYMENT-AUDIT-2026-08-18.md and never enforced until now.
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

  -- 10) IS SMS ACTUALLY ARRIVING?  (added 2026-11-22)
  -- Every other check reads a value that exists. This one reads an absence, and
  -- it is the only layer that can see a Canadian carrier filtering long-code A2P
  -- traffic: Twilio returns success, we record 'sent', and the handset never
  -- rings. A provider suspension and a mistyped status-callback URL look exactly
  -- the same. Nothing else on the platform would ever report it.
  -- Read the settings the same way sms_send_allowed() does (value #>> '{}'),
  -- so the check and the gate can never disagree about what "on" means.
  v_sms_on   := coalesce((select (value #>> '{}')::boolean from public.platform_settings
                            where key = 'sms_enabled'), false);
  v_sms_from := coalesce((select nullif(btrim(value #>> '{}'), '') from public.platform_settings
                            where key = 'sms_from_number'), '');

  select count(*) filter (where l.status = 'sent'),
         count(*) filter (where l.status = 'sent' and l.delivery_status = 'delivered')
    into v_sms_sent, v_sms_deliv
  from public.sms_log l
  where l.created_at > now() - interval '48 hours'
    -- A callback in flight is not a failure.
    and l.created_at < now() - interval '1 hour';

  check_name := 'sms_delivering';
  ok := case
          when not v_sms_on   then true          -- off is not broken
          when v_sms_from = '' then false
          when v_sms_sent = 0 then true          -- a quiet window is not broken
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
end $function$;
