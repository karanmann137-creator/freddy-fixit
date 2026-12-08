-- stage_fee_preview(p_milestone_id) — ONE server answer to "what does this stage
-- cost?", for the website and the mobile app.
--
-- WHY. The app shows "plus the service fee" for a milestone stage rather than a
-- number, because the app computes no money itself. The website does show a
-- number, and it computes it in the browser: MilestonePanel.tsx renders
-- `feeOn(m.amount, feeRate)` off `platform_fee_rate()`. That was correct
-- arithmetic and still the wrong place for it, and it already disagreed with the
-- charge in one real case:
--
--   ⚠️ THE WEB PANEL QUOTES THE FULL 3% ON STAGE 1 EVEN WHEN THE CHARGE WAIVES IT.
--   `create-milestone-payment` waives the service fee on `seq = 1` when
--   `referral_waiver_eligible(client, job)` is true. The panel has never known
--   about that, so a referred client reads "Pay $5,000.00 + 3% service fee
--   ($150.00) = $5,150.00" above a button that charges $5,000.00. It errs in the
--   client's favour, which is exactly why nobody would ever report it — and a fee
--   line that is a prediction rather than a reading is the shape that eventually
--   errs the other way.
--
-- WHAT IT MIRRORS, LINE FOR LINE. The only thing this function is allowed to be
-- is a restatement of what `create-milestone-payment` will charge:
--   fee rate   = 0 when waived, else platform_fee_rate()
--   waived     = seq = 1 AND referral_waiver_eligible(client, job)   -- FIRST stage only
--   fee        = round(amount * rate, 2)
--   total      = amount + fee                     -- the SUM, never amount * (1+rate)
--   payout     = amount - round(amount * platform_commission_rate(), 2)
-- The edge function does that arithmetic in integer cents (`_shared/money.ts`)
-- precisely so it lands where Postgres's exact-decimal `round()` lands; a stage
-- amount is stored to 2dp, so `round(cents * rate)` and `round(amount * rate, 2)`
-- agree on every amount. The half-cent case the shared module was written for
-- ($450.50 at 3% → $13.52, not $13.51) is proven against this function in the
-- probe run with this migration.
--
-- ⚠️ A PENDING STAGE IS PREDICTED; ANY OTHER STATUS IS READ. `job_milestones`
-- stores `client_fee`, `platform_fee` and `contractor_payout` NOT NULL DEFAULT 0,
-- so "has this been charged" CANNOT be answered by a null test — `status` is the
-- only honest test. It matters in both directions:
--   * A funded/completed/released/refunded stage returns the figures actually
--     charged, so a rate change tomorrow cannot retro-quote a stage paid today.
--     `agreedRate`'s rule applies: the rate is recovered as
--     `round(client_fee / amount, 2)`, which is what adjust-payment,
--     price_preview and stripe-webhook all land on.
--   * A `pending` stage is recomputed even when `client_fee` is already non-zero,
--     because `create-milestone-payment` writes those three columns when it
--     CREATES the Checkout Session, before any charge succeeds. An abandoned
--     session therefore leaves a stored fee that the next session will recompute
--     from scratch. Reading the row for a pending stage would quote yesterday's
--     rate for a charge that will use today's. `charged` is returned so a caller
--     knows which of the two it got, and never has to branch on status itself.
--
-- SECURITY. Visible to the job's client, its contractor, or an admin. `auth.uid()
-- is null` is tested FIRST, per the null-unsafe-guard rule — `v_uid = client_id`
-- is NULL for an anonymous caller and a NULL `if` condition does not fire, so the
-- order is the guard. Not-found and not-yours raise the SAME message, so the
-- error cannot be used to probe whether a milestone id exists. It writes nothing
-- and is STABLE. `referral_waiver_eligible` is marked VOLATILE but is two SELECTs
-- (verified against pg_get_functiondef, not assumed) — `price_preview` already
-- calls it from a STABLE body in production.
--
-- ⚠️ IT SHIPS WITH ITS CALLER, DELIBERATELY. `price_preview`'s own file records
-- what happens otherwise: it sat in production for months with no source in the
-- repo and nothing calling it, and "a function nothing calls today is exactly the
-- shape of a function the frontend was about to call". So `MilestonePanel.tsx`
-- reads this in the same ship, for the one stage that is next to fund, and
-- `tools/check_mounts.py` needles that call — because the client-side fallback
-- beside it swallows a missing read exactly as quietly as a failed one.
--
-- MONEY: touches NONE of the four payout guards. It is a read: no INSERT, no
-- UPDATE, no `funded_amount`, no transfer, no Stripe call. It cannot fund a stage
-- and cannot authorise a release. A stage's money lives on `job_milestones` and
-- must never increment `jobs.funded_amount`, which is what keeps `fully_funded`
-- false for a milestone job by construction; nothing here goes near that column.

create or replace function public.stage_fee_preview(p_milestone_id uuid)
returns table(
  stage_amount numeric,
  fee_rate     numeric,
  fee          numeric,
  total        numeric,
  payout       numeric,
  waived       boolean,
  charged      boolean
)
language plpgsql
stable security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_uid     uuid := auth.uid();
  r         record;
  v_amount  numeric;
  v_rate    numeric;
  v_fee     numeric;
  v_payout  numeric;
  v_waived  boolean := false;
  v_charged boolean;
begin
  -- FIRST, before any comparison against auth.uid(). An anonymous caller must
  -- not reach the `v_uid = r.client_id` tests below, which are NULL and so do
  -- not fire.
  if v_uid is null then
    raise exception 'Sign in to see this stage price.';
  end if;

  select m.amount, m.seq, m.status, m.client_fee, m.contractor_payout,
         j.id as job_id, j.client_id, j.contractor_id
    into r
  from public.job_milestones m
  join public.jobs j on j.id = m.job_id
  where m.id = p_milestone_id;

  -- One message for "no such stage" and "not yours", deliberately: a different
  -- error for each would turn this into an existence oracle for milestone ids.
  if not found
     or not (coalesce(v_uid = r.client_id, false)
             or coalesce(v_uid = r.contractor_id, false)
             or coalesce(public.is_admin(), false)) then
    raise exception 'Not your stage.';
  end if;

  v_amount  := greatest(coalesce(r.amount, 0), 0);
  v_charged := r.status is distinct from 'pending';

  if v_charged then
    -- What was actually charged. Read, never recomputed.
    v_fee    := round(coalesce(r.client_fee, 0), 2);
    v_payout := round(coalesce(r.contractor_payout, 0), 2);
    v_rate   := case when v_amount > 0 then round(v_fee / v_amount, 2) else 0::numeric end;
    v_waived := v_amount > 0 and v_fee = 0;
  else
    -- What create-milestone-payment will charge.
    if r.seq = 1 then
      v_waived := coalesce(public.referral_waiver_eligible(r.client_id, r.job_id), false);
    end if;
    v_rate   := case when v_waived then 0::numeric else public.platform_fee_rate() end;
    v_fee    := round(v_amount * v_rate, 2);
    v_payout := round(v_amount - round(v_amount * public.platform_commission_rate(), 2), 2);
  end if;

  return query select
    round(v_amount, 2),
    v_rate,
    v_fee,
    round(v_amount + v_fee, 2),   -- the sum of the two lines the client reads
    v_payout,
    v_waived,
    v_charged;
end;
$function$;

-- BOTH HALVES OF THE REVOKE, because each is a no-op on its own in the opposite
-- direction: `from public` misses Supabase's per-role defaults (which are issued
-- as their own ACL entries, not as PUBLIC) and `from anon` misses the PUBLIC
-- default. `authenticated` is then granted back on purpose — the client in the
-- app and in the browser is the caller this function exists for, and its own
-- guard is what restricts it to that job's two parties plus an admin.
revoke execute on function public.stage_fee_preview(uuid) from public, anon, authenticated;
grant execute on function public.stage_fee_preview(uuid) to authenticated, service_role;

comment on function public.stage_fee_preview(uuid) is
  'Read-only. What one milestone stage costs: pending stages predict what create-milestone-payment will charge, funded or later stages report what it did charge (charged=true). Visible to the job client, its contractor, or an admin.';
