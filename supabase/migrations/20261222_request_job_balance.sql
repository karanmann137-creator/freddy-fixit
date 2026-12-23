-- 20261222_request_job_balance.sql
--
-- "Collect payment now" — the contractor-pressed half of getting the balance in.
--
-- WHY. A 40/60 job leaves a balance that the CLIENT has to pay before anyone
-- gets paid, and until now the only thing that ever asked for it was
-- `run_reminders()` step 8, on a 24h → 3d → 7d ladder. So the contractor who is
-- standing in the kitchen, tools packed, with the one person who can clear the
-- balance three feet away, had nothing to press. The job sat for a day before
-- the platform said a word. This is that button.
--
-- WHAT IT IS NOT. It does not take money, it does not touch Stripe, and it
-- cannot move a cent. It writes one `balance_owed` notification, which the
-- Database Webhook on `public.notifications` turns into an email because
-- `balance_owed` is deliberately absent from `EMAIL_HANDLED_ELSEWHERE` in
-- `send-notification`. The client still pays through the same
-- `create-balance-payment` path behind the same 428 contract gate as before.
--
-- ── THE FOUR PAYOUT GUARDS: NONE ARE TOUCHED ─────────────────────────────
--   1. confirm_job_completion()   — unchanged
--   2. auto_confirm_stale_jobs()  — unchanged
--   3. release-payment            — unchanged
--   4. reconcile-payouts          — unchanged
-- This function does not write `funded_amount`, `total_charged`,
-- `payment_status` or anything `fully_funded` is generated from. It reads them.
-- The only row it writes is a notification (and one `reminder_log` key).
--
-- ── THE THROTTLE IS run_reminders() STEP 8'S OWN LEDGER, ON PURPOSE ──────
-- ⚠️ The obvious throttle is a new column or a new `reminder_log` kind, and
-- either would let the contractor's ask and the automated ladder both fire
-- about the same balance within the hour — the duplicate-email shape this repo
-- has already apologised for twice. So this writes the EXACT key step 8
-- dedupes on, `'balance_owed:'||job||':'||stage`, computed with step 8's own
-- stage formula. Consequences, all of them intended:
--
--   * Pressing the button inside the first 24h logs stage 0, which the cron
--     never emits — so the 24h nudge still goes out on time. The contractor
--     asking early does not buy the client silence.
--   * Pressing it after 24h CLAIMS that rung: the cron finds the key and skips
--     it. The client gets one message about that stage, from whichever of the
--     two got there first.
--   * Pressing it twice in the same rung does nothing the second time, and
--     says so.
--
-- If step 8's stage boundaries ever change, change them here in the same ship
-- or the two will quietly start double-sending.
--
-- ── NO NEW RLS, NO NEW TABLE, NO NEW CRON ────────────────────────────────
-- `reminder_log` and `notifications` already exist and are already written by
-- `SECURITY DEFINER` functions. Nothing here widens a write surface.

create or replace function public.request_job_balance(p_job_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_job     record;
  v_service text;
  v_owed    numeric;
  v_stage   int;
  v_kind    text;
begin
  -- ⚠️ `auth.uid() is null` IS TESTED FIRST, and that ordering is the rule, not
  -- a style. `v_contractor <> auth.uid()` is NULL for an anon caller, and a
  -- NULL `if` condition DOES NOT FIRE — so the reversed order falls straight
  -- through to the body. That exact shape is the null-unsafe-guard family of
  -- twenty-six in CLAUDE.md.
  if auth.uid() is null then
    raise exception 'Not authorized';
  end if;

  select j.id, j.client_id, j.contractor_id, j.status, j.payment_status,
         j.is_milestone, j.prepayment_id, j.price_change_pending,
         j.total_charged, j.funded_amount, j.contractor_completed_at,
         cr.service_needed
    into v_job
    from public.jobs j
    left join public.client_requests cr on cr.id = j.request_id
   where j.id = p_job_id;

  -- Caller resolved BEFORE the "does this job exist" answer leaves the
  -- function, so a 'Not authorized' and a 'Job not found' cannot be used to
  -- probe whether an id is real.
  if v_job.id is null or v_job.contractor_id is distinct from auth.uid() then
    raise exception 'Not authorized';
  end if;

  if v_job.client_id is null then
    return jsonb_build_object('ok', false, 'reason',
      'This job has no client account attached, so there is nobody to send it to.');
  end if;

  -- The server re-derives the balance. The browser is never asked how much is
  -- owed — `jobBalanceDue()` exists to DISPLAY a number, not to assert one.
  v_owed := round(coalesce(v_job.total_charged, 0) - coalesce(v_job.funded_amount, 0), 2);

  -- This mirrors `jobAwaitingBalance()` and step 8's WHERE clause together. A
  -- null `total_charged` means the job has not been charged yet, so there is no
  -- balance to chase — not a zero balance. Those are different answers.
  if v_job.total_charged is null then
    return jsonb_build_object('ok', false, 'reason',
      'This job has not been charged yet, so there is no balance to ask for.');
  end if;
  if v_job.payment_status <> 'held' then
    return jsonb_build_object('ok', false, 'reason',
      'This job''s payment is not being held right now, so no balance is outstanding.');
  end if;
  if coalesce(v_job.is_milestone, false) or v_job.prepayment_id is not null then
    return jsonb_build_object('ok', false, 'reason',
      'This job is paid in stages, so there is no single balance to collect.');
  end if;
  if v_job.price_change_pending is not null then
    return jsonb_build_object('ok', false, 'reason',
      'The client is still approving a price change. Asking for a balance now would quote the old amount.');
  end if;
  if v_owed <= 0.005 then
    return jsonb_build_object('ok', false, 'reason',
      'This job is paid in full — nothing is outstanding.');
  end if;

  -- ⚠️ THE LAST ROW OF STEP 8'S `WHERE`, AND THE ONE THE FIRST DRAFT MISSED.
  -- `jobAwaitingBalance()` has no status test — that is correct for a DISPLAY
  -- predicate, and the dashboard supplies the status by mounting the card only
  -- inside `job.status === "pending_confirmation"`. A server function cannot
  -- borrow a gate from the JSX that happens to call it, so without this an
  -- in-progress 40/60 job (held, deposit in, balance outstanding — the normal
  -- state of every job from the moment it is booked) could be used to dun the
  -- client for the balance before the work was done.
  --
  -- Spelled as the completion stamp rather than as `status <> 'pending_confirmation'`
  -- because it is the thing the refusal can NAME and the contractor can act on.
  -- Same row set either way: the `payment_status = 'held'` test above already
  -- excludes a confirmed job, which moves to 'released'.
  if v_job.contractor_completed_at is null then
    return jsonb_build_object('ok', false, 'reason',
      'Mark the job complete first — then you can ask for the balance.');
  end if;

  -- Step 8's stage formula, verbatim. Stage 0 is "less than 24h since you
  -- marked it complete", which the cron never emits. The null arm is dead by
  -- the guard above and kept deliberately: if that guard is ever relaxed, this
  -- returns 0 rather than NULL, and a NULL stage would build the key
  -- 'balance_owed:<job>:' — which dedupes against nothing step 8 ever writes.
  v_stage := case
    when v_job.contractor_completed_at is null then 0
    when now() >= v_job.contractor_completed_at + interval '7 days'   then 3
    when now() >= v_job.contractor_completed_at + interval '3 days'   then 2
    when now() >= v_job.contractor_completed_at + interval '24 hours' then 1
    else 0 end;
  v_kind := 'balance_owed:' || p_job_id || ':' || v_stage;

  if exists (select 1 from public.reminder_log
              where user_id = v_job.client_id and kind = v_kind) then
    return jsonb_build_object('ok', false, 'already', true, 'owed', v_owed, 'reason',
      'We already asked them for this. They''ll get another reminder on their own if it stays unpaid.');
  end if;

  v_service := coalesce(v_job.service_needed, 'job');

  perform public.notify_user(v_job.client_id, 'balance_owed',
    'Your pro is asking for the balance on your ' || v_service,
    'Your pro has finished your ' || v_service || ' and there''s $'
      || to_char(v_owed, 'FM999999990.00') || ' left to pay — you paid a deposit up front, '
      || 'and this is the rest. Pay the balance from your dashboard, then confirm the work '
      || 'so your pro gets paid.',
    'https://freddyfixit.ca/client-dashboard?job=' || p_job_id, 'Pay the balance');

  insert into public.reminder_log(user_id, kind)
  values (v_job.client_id, v_kind)
  on conflict do nothing;

  return jsonb_build_object('ok', true, 'owed', v_owed);
end; $function$;

-- BOTH HALVES OF THE REVOKE, then the one role that needs it. `revoke … from
-- public` alone strips nothing here: a fresh function carries Supabase's
-- per-role defaults (anon=X, authenticated=X) as their own ACL entries, so the
-- PUBLIC revoke reports success and changes nothing. The contractor presses
-- this from the browser, so `authenticated` is granted back deliberately —
-- `auth.uid()` is what makes that safe, and it is tested first.
revoke execute on function public.request_job_balance(uuid) from public, anon, authenticated;
grant  execute on function public.request_job_balance(uuid) to authenticated, service_role;

comment on function public.request_job_balance(uuid) is
  'Contractor-pressed "Collect payment now": emits one balance_owed notification for the job''s client. Touches none of the four payout guards. Throttled on run_reminders() step 8''s own reminder_log key so the two cannot double-send — see 20261222_request_job_balance.sql.';
