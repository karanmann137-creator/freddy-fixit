-- price_preview: SOURCE OF RECORD ONLY. This function has been live since
-- before 2026-11-12 and had no file in this repo, no entry in
-- supabase/schema/functions.sql, and no caller in src/, supabase/functions/ or
-- any other database function. Found 2026-11-29 by diffing live pg_proc names
-- against the snapshot: 261 live, 260 recorded, and this was the one.
--
-- ⚠️ NOTHING IS BEING APPLIED HERE. The body below is a byte-for-byte copy of
-- `pg_get_functiondef()` taken from production on 2026-11-29, so running it is
-- a no-op. The standing rule is "a DB change is not finished until its source
-- is in the repo in the same ship"; this closes an old violation rather than
-- making a new change, which is why there is no behaviour note to write.
--
-- ⚠️ IT IS ALSO AN ORPHAN, AND THAT IS A DECISION FOR THE OWNER, NOT A CLEANUP
-- TO DO QUIETLY. It is granted to `authenticated` (anon is correctly revoked,
-- and the `auth.uid() is null` raise is tested FIRST, so the null-guard family
-- does not apply), it reads only and writes nothing, and it raises 'Not your
-- job.' for anybody who is not the client, the contractor or an admin — so an
-- unused read-only RPC is not a hole. Dropping it is a separate ship: a
-- function nothing calls today is exactly the shape of a function the frontend
-- was about to call, and the repo has no record either way.
--
-- ⚠️ WHY RECORDING IT MATTERS RIGHT NOW: it contains the fee arithmetic
--      v_ntotal := round(v_new + round(v_new * v_rate, 2), 2);
-- which is the same two-step round-then-add that the integer-cent rounding
-- work has to change. While this function existed only in production, a
-- repo-wide grep for the rounding pattern could not see it, and the rounding
-- ship would have left one surface disagreeing with the other three by a cent
-- with nothing anywhere to say so. A function with no source is invisible to
-- every sweep we have.

create or replace function public.price_preview(p_job_id uuid, p_new_amount numeric default null::numeric)
returns table(old_price numeric, new_price numeric, delta numeric, fee_rate numeric, old_fee numeric, new_fee numeric, old_total numeric, new_total numeric, funded numeric, balance_owed numeric, is_held boolean, waived boolean, new_payout numeric, refund_amount numeric)
language plpgsql
stable security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_uid    uuid := auth.uid();
  j        public.jobs%rowtype;
  v_old    numeric;
  v_new    numeric;
  v_rate   numeric;
  v_waived boolean := false;
  v_funded numeric;
  v_ntotal numeric;
begin
  if v_uid is null then
    raise exception 'Sign in to see this price.';
  end if;

  select * into j from public.jobs where id = p_job_id;
  if not found
     or not (coalesce(v_uid = j.client_id, false)
             or coalesce(v_uid = j.contractor_id, false)
             or coalesce(public.is_admin(), false)) then
    raise exception 'Not your job.';
  end if;

  if p_new_amount is not null then
    if p_new_amount < 0 or p_new_amount > 1000000 then
      raise exception 'Enter a price between $0 and $1,000,000.';
    end if;
    v_old := coalesce(j.amount, 0);
    v_new := p_new_amount;
  elsif j.payment_status = 'held' then
    v_old := coalesce(j.amount, 0);
    v_new := coalesce((j.price_change_pending ->> 'amount')::numeric, j.amount, 0);
  else
    v_old := coalesce(j.price_hike_from, j.amount, 0);
    v_new := coalesce(j.amount, 0);
  end if;

  if j.client_fee is not null and coalesce(j.amount, 0) > 0 then
    -- Charged: the agreed rate is preserved, rounded as adjust-payment rounds it.
    v_rate   := round(j.client_fee / j.amount, 2);
    v_waived := j.client_fee = 0;
  else
    -- Not charged yet: get_job_fee's rule, which create-payment-intent charges.
    v_waived := j.payment_status is distinct from 'released'
                and coalesce(public.referral_waiver_eligible(j.client_id, j.id), false);
    v_rate   := case when v_waived then 0::numeric else public.platform_fee_rate() end;
  end if;

  v_funded := greatest(coalesce(j.funded_amount, 0), 0);
  v_ntotal := round(v_new + round(v_new * v_rate, 2), 2);

  return query select
    round(v_old, 2),
    round(v_new, 2),
    round(v_new - v_old, 2),
    v_rate,
    round(v_old * v_rate, 2),
    round(v_new * v_rate, 2),
    round(v_old + round(v_old * v_rate, 2), 2),
    v_ntotal,
    v_funded,
    greatest(round(v_ntotal - v_funded, 2), 0),
    j.payment_status = 'held',
    v_waived,
    round(v_new - round(v_new * public.platform_commission_rate(), 2), 2),
    greatest(round(v_funded - v_ntotal, 2), 0);
end;
$function$;

-- The live ACL, re-issued so a future `drop function` + `create` cannot
-- silently reset it to Supabase's default grant to anon AND authenticated.
-- Verified against pg_proc.proacl on 2026-11-29:
--   {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
revoke all on function public.price_preview(uuid, numeric) from public;
revoke all on function public.price_preview(uuid, numeric) from anon;
grant execute on function public.price_preview(uuid, numeric) to authenticated, service_role;
