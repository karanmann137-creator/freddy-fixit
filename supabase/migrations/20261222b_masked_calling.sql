-- ─────────────────────────────────────────────────────────────────────────────
-- 20261222b — Masked calling: the client and the pro can talk without either
-- one learning the other's number.
--
-- WHY THIS EXISTS. `chat_guard()` BLOCKS a phone number typed into chat
-- (`chat_flag_reasons` → the `phone` token) because handing a number over is
-- how a job leaves the platform. That is the right call and it leaves a real
-- need unanswered: a pro standing outside a locked gate needs the client NOW,
-- and a chat message is not a doorbell. Until today the honest options were
-- "break the rule" or "don't reach them". This is the sanctioned third one.
--
-- ── HOW THE MASK WORKS, AND WHAT IT IS NOT ───────────────────────────────────
-- Two outbound legs from ONE platform number. The caller presses a button; we
-- ring THE CALLER first; when they pick up, Twilio dials the other party with
-- `callerId` set to the platform number. Neither handset is ever told the
-- other's digits, and neither number is ever sent to the browser.
--
-- It is NOT a number pool and NOT Twilio Proxy: there is no per-pair number to
-- allocate, no inbound routing table, and no second number to rent. The
-- consequence to remember is that **the caller needs a phone number too** —
-- we ring them first — which is surprising enough that `call_block_for` names
-- it in plain English rather than letting the press fail.
--
-- ── NO PUBLIC TwiML ENDPOINT, DELIBERATELY ───────────────────────────────────
-- The textbook build hosts a TwiML URL that Twilio fetches when the first leg
-- answers. We pass `Twiml` INLINE on the create-call request instead (the two
-- parameters are mutually exclusive in Twilio's API). That deletes an entire
-- internet-facing endpoint, its signature verification, and the token table it
-- would have needed to map a ringing call back to a job — three things that
-- can only ever be wrong. `<Dial>` needs no action callback, so the
-- absolute-URL rule for `<Gather>`/`<Record>`/`<Pay>` does not apply.
--
-- ── THE FOUR PAYOUT GUARDS: NONE ARE TOUCHED ─────────────────────────────────
--   1. confirm_job_completion()   — unchanged
--   2. auto_confirm_stale_jobs()  — unchanged
--   3. release-payment            — unchanged
--   4. reconcile-payouts          — unchanged
-- Nothing here reads or writes `funded_amount`, `fully_funded`, or any money
-- column. A phone call cannot move a cent.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── call_log ─────────────────────────────────────────────────────────────────
-- Holds user ids, never phone numbers. The numbers are resolved inside the edge
-- function at dial time and are not persisted anywhere by this feature, so a
-- leak of this table leaks who spoke to whom about which job — not a directory.
--
-- ⚠️ `job_id` is ON DELETE SET NULL, NOT CASCADE, and that is the point.
-- `withdraw_job()`, `remove_client_request()`, `decline_price_reopen()` and
-- `admin_delete_job()` all hard-DELETE and everything cascades. The row most
-- worth keeping here is "this person rang that person forty times", and a
-- cascade would destroy exactly that evidence at exactly the moment someone
-- withdrew the job to bury it. Same reasoning as `admin_audit_log` having no
-- foreign keys at all; this one keeps the convenience of the FK and drops only
-- the deletion.
create table if not exists public.call_log (
  id           uuid primary key default gen_random_uuid(),
  job_id       uuid references public.jobs(id) on delete set null,
  caller_id    uuid not null references auth.users(id) on delete cascade,
  callee_id    uuid not null references auth.users(id) on delete cascade,
  status       text not null check (status in ('placed', 'failed', 'blocked')),
  reason       text,
  provider_sid text,
  created_at   timestamptz not null default now()
);

-- Serves the daily cap in `call_block_for`, which is the only hot read.
create index if not exists call_log_caller_recent_idx
  on public.call_log (caller_id, created_at desc);

alter table public.call_log enable row level security;

-- Either party to the call can see it; nobody can write one. There is
-- deliberately NO insert/update/delete policy: every write goes through
-- `call_log_write`, which is service_role-only, so a forged direct insert from
-- the browser gets "permission denied" rather than a fabricated call record.
drop policy if exists "Parties read own calls" on public.call_log;
create policy "Parties read own calls" on public.call_log
  for select using (auth.uid() = caller_id or auth.uid() = callee_id);

drop policy if exists "Admin full access to call_log" on public.call_log;
create policy "Admin full access to call_log" on public.call_log
  for all using (public.is_admin()) with check (public.is_admin());

-- ── call_block_for(job, caller) ──────────────────────────────────────────────
-- NULL = this person may place this call. Anything else is the plain-English
-- reason, shown to the caller as written. Same shape as `job_money_block()`,
-- `contract_ready()` and `role_change_block()` — a *returned* reason rather
-- than a RAISE, so the edge function can turn it into an HTTP status and the
-- browser never has to branch on a server error's wording.
--
-- ⚠️ `p_user_id is null` IS TESTED FIRST, and that is the null-guard rule, not
-- a style choice. Every other test here compares against ids; in SQL a
-- comparison against NULL is NULL, and a NULL `if` condition DOES NOT FIRE — so
-- without this first branch an unauthenticated caller would fall straight
-- through every refusal below and reach the dial. This is the twenty-seventh
-- member of that family by construction rather than by accident.
create or replace function public.call_block_for(p_job_id uuid, p_user_id uuid)
returns text
language plpgsql
security definer
stable
set search_path = public, pg_temp
as $$
declare
  v_job     record;
  v_other   uuid;
  v_name    text;
  v_myph    text;
  v_otherph text;
  v_recent  int;
begin
  if p_user_id is null then
    return 'Sign in to call.';
  end if;

  select j.id, j.client_id, j.contractor_id, j.status, j.payment_status
    into v_job
    from public.jobs j
   where j.id = p_job_id;

  -- A missing job and a job belonging to strangers get the SAME sentence on
  -- purpose. Splitting them would let anyone holding a uuid learn whether a job
  -- exists by reading which refusal came back — the 404-vs-403 probe the
  -- security rules call out. The caller is resolved from `auth.uid()` upstream,
  -- never from a request body.
  if v_job.id is null
     or (p_user_id <> v_job.client_id and p_user_id <> v_job.contractor_id) then
    return 'Only the client and the pro on this job can call each other.';
  end if;

  -- Closed in the same order and at the same point as `chatReadOnly()`, so
  -- calling and messaging can never disagree about whether a job is still a
  -- going concern. Note `completed` ALONE does not close it: the 3-day dispute
  -- window is precisely when a client most needs to reach their pro, which is
  -- the lesson already paid for on the chat side.
  if v_job.status = 'cancelled' then
    return 'This job was cancelled, so calling is closed.';
  end if;
  if v_job.status = 'completed' and v_job.payment_status = 'released' then
    return 'This job is finished and paid out, so calling is closed.';
  end if;

  -- The contractor-side payout lock, mirrored from the chat rule. A pro who
  -- could ring the client while their payout setup is unfinished would route
  -- straight around the one lock that exists to get it finished — and that job
  -- cannot be charged at all until Stripe is connected, so the call would be
  -- two people investing in work nobody can pay for. The CLIENT side is never
  -- locked by this: they did nothing wrong and still need their pro.
  if p_user_id = v_job.contractor_id
     and v_job.status in ('assigned', 'scheduled', 'in_progress', 'pending_confirmation')
     and not coalesce((select c.stripe_payouts_enabled
                         from public.contractors c
                        where c.id = v_job.contractor_id), false) then
    return 'Finish your payout setup to call this client. Until Stripe is connected your client can''t be charged for this job, so it can''t go ahead.';
  end if;

  if p_user_id = v_job.client_id then
    v_other := v_job.contractor_id;
  else
    v_other := v_job.client_id;
  end if;

  if v_other is null then
    return 'Nobody is assigned to this job yet.';
  end if;

  -- The cap is harassment control, not cost control: two legs of a Calgary call
  -- are pennies, but a phone ringing twenty times is a weapon. Counted per
  -- CALLER across all jobs and only on calls that actually went out, so a run
  -- of refusals can never lock somebody out of the one call they need. It
  -- clears itself on a rolling 24h window — a permanently-red gate is one
  -- people learn to route around.
  select count(*) into v_recent
    from public.call_log l
   where l.caller_id = p_user_id
     and l.status = 'placed'
     and l.created_at > now() - interval '24 hours';
  if v_recent >= 10 then
    return 'You''ve placed a lot of calls today. Try again tomorrow, or send a message instead.';
  end if;

  -- ⚠️ THE NAME IS BOTH A SUBJECT AND AN OBJECT BELOW, so a single fallback
  -- string cannot serve both: 'They' reads correctly as "we ring you, then
  -- connect you to They"-adjacent phrasing never, and as a subject it takes
  -- "haven't" while a real name takes "hasn't". The probe caught exactly that —
  -- "They hasn't added a phone number" shipped to nobody because the sentence
  -- was assembled and read rather than assumed. So the verb travels WITH the
  -- name, and the no-name case gets its own object wording.
  --
  -- First letter is upper-cased by hand rather than with `initcap`, which would
  -- render McDonald as "Mcdonald"; only the first character is touched.
  select trim(coalesce(p.first_name, '')), nullif(trim(coalesce(p.phone, '')), '')
    into v_name, v_otherph
    from public.profiles p
   where p.id = v_other;
  v_name := nullif(v_name, '');
  if v_name is not null then
    v_name := upper(left(v_name, 1)) || right(v_name, -1);
  end if;

  select nullif(trim(coalesce(p.phone, '')), '')
    into v_myph
    from public.profiles p
   where p.id = p_user_id;

  -- The other party's missing number is named BEFORE the caller's own, even
  -- though the caller's is the one they can fix. If there is nothing to ring,
  -- adding your own number gets you to a second wall — so say the thing that is
  -- actually true about this call, and point at the channel that still works.
  if v_otherph is null then
    return case
             when v_name is null
               then 'They haven''t added a phone number, so there''s nothing to ring. Send a message instead.'
               else v_name || ' hasn''t added a phone number, so there''s nothing to ring. Send a message instead.'
           end;
  end if;
  if v_myph is null then
    return 'Add your mobile number in Settings first — we ring you, then connect you to '
           || coalesce(v_name, 'them')
           || '. Neither of you sees the other''s number.';
  end if;

  return null;
end;
$$;

comment on function public.call_block_for(uuid, uuid) is
  'NULL = this caller may ring the other party on this job; otherwise the plain-English reason. service_role only — the browser never asks, because the Call button hides on the shared canCall() predicate and the press carries the real answer.';

-- ── call_log_write ───────────────────────────────────────────────────────────
-- The one writer. Separate from the table's (absent) insert policy so the edge
-- function never needs a direct table grant.
create or replace function public.call_log_write(
  p_job_id       uuid,
  p_caller_id    uuid,
  p_callee_id    uuid,
  p_status       text,
  p_reason       text default null,
  p_provider_sid text default null
) returns uuid
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.call_log (job_id, caller_id, callee_id, status, reason, provider_sid)
  values (p_job_id, p_caller_id, p_callee_id, p_status, left(p_reason, 300), p_provider_sid)
  returning id;
$$;

-- ── Grants ───────────────────────────────────────────────────────────────────
-- BOTH HALVES OF THE REVOKE, because each is a no-op on its own in opposite
-- directions: `from public` misses the per-role defaults Supabase issues as
-- their own ACL entries (`anon=X/postgres`, `authenticated=X/postgres`), and
-- `from anon` alone misses the PUBLIC default. These are fresh CREATEs, so the
-- Supabase defaults are exactly what is in place right now and `from public`
-- alone would strip nothing, with no error and no warning — which is how
-- `sms_kick_verify` ended up callable with the browser's anon key.
-- Verify with has_function_privilege afterwards, never by reading this file.
revoke execute on function public.call_block_for(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.call_log_write(uuid, uuid, uuid, text, text, text) from public, anon, authenticated;
grant  execute on function public.call_block_for(uuid, uuid) to service_role;
grant  execute on function public.call_log_write(uuid, uuid, uuid, text, text, text) to service_role;

-- ── voice_from_number: THE FROM-NUMBER IS THE SWITCH ─────────────────────────
-- There is deliberately NO `calling_enabled` flag. A second switch would be a
-- second thing that can be on while the feature cannot work, and the SMS build
-- already taught that lesson from the other end: `sms_enabled` was true for
-- weeks while `sms_set_opt_in` had no caller, so the switch said yes and the
-- feature was unreachable. Here the only state that matters is whether we hold
-- a number that can originate a voice call, so that IS the state.
--
-- ⚠️ IT DOES NOT FALL BACK TO `sms_from_number`, AND THAT IS THE WHOLE POINT.
-- The SMS number is almost certainly voice-capable as well, and "almost
-- certainly" is how you ship a button that always fails. Twilio reports a
-- voice-incapable number by rejecting the call, which the caller experiences as
-- a Call button that does nothing — the exact failure the three-states rule
-- exists to prevent. So calling stays hidden until the owner sets this to a
-- number he has confirmed carries voice, and setting it is the one manual step.
insert into public.platform_settings (key, value)
values ('voice_from_number', '""'::jsonb)
on conflict (key) do nothing;

-- Additive only: a new `calling` key on the status blob every page already
-- reads once per session (`src/lib/platformStatus.ts` caches it), so the Call
-- button costs no extra round trip and no per-job read. It publishes a BOOLEAN,
-- never the number — `platform_status()` is reachable by anon, and a platform
-- phone number in the JS bundle is a number strangers ring.
create or replace function public.platform_status()
returns jsonb
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select jsonb_build_object(
    'mode',   public.platform_mode(),
    'notice', coalesce((select value from public.platform_settings where key = 'pause_notice'), '{}'::jsonb),
    -- No coalesce to a default here, and that is the fail-open half of the
    -- contract: a MISSING row yields SQL NULL -> JSON null, and the reader
    -- treats null, absent and unparseable identically as "no floor". A default
    -- baked in here would be a second place for the floor to live.
    'min_app_version', (select value from public.platform_settings where key = 'min_app_version'),
    'calling', coalesce((select length(trim(value #>> '{}')) > 0
                           from public.platform_settings
                          where key = 'voice_from_number'), false));
$$;
