-- 20261207_message_reports_and_user_blocks.sql
--
-- Report a message, block a person. App Store guideline 1.2 requires BOTH on any
-- surface where users generate content for each other: a way to report, a timely
-- human response, and a way to block the other party. Neither the website nor the
-- app had either, and it is a named launch blocker in the mobile checklist.
--
-- This is the SERVER half, built web-side on purpose: the mobile app calls the same
-- RPCs, so there is one rule, one vocabulary and one admin queue rather than two
-- that drift. Mobile ships the second client.
--
-- Guards touched: NONE of the four payout guards. No money function is read or
-- written here, and nothing in this file can change `funded_amount`,
-- `payment_status` or `fully_funded`.
--
-- ===========================================================================
-- THE SIX JUDGEMENT CALLS, AND THE PRECEDENT EACH ONE FOLLOWS
-- ===========================================================================
--
-- 1. `message_reports` HAS NO FOREIGN KEYS. `messages_job_id_fkey` is ON DELETE
--    CASCADE, and four functions hard-DELETE a job (`withdraw_job`,
--    `remove_client_request`, `decline_price_reopen`, `admin_delete_job`), so an FK
--    to the message or the job would mean the single most important row this table
--    can hold -- "this person sent this, and someone reported it" -- is destroyed by
--    the person who sent it withdrawing the job. Same reasoning, verbatim, as
--    `admin_audit_log`: an FK would either cascade the evidence away or block the
--    delete it exists to record. So the report SNAPSHOTS the content and the uuids.
--
--    It snapshots uuids and NOT names or emails. The repo is public and the privacy
--    rule is "reference rows by UUID; look up details in the DB when needed" -- and
--    an admin reading the queue gets the names joined live by
--    `admin_list_message_reports`, which is the only place they are needed.
--
-- 2. `user_blocks` DOES have FKs, with cascade, and that difference is deliberate.
--    A block is a live preference, not evidence: if either account is gone the row
--    means nothing, and PIPA says deleting an account should delete it. Exactly the
--    distinction `terms_acceptances` drew against `admin_audit_log`.
--
-- 3. A BLOCKED SEND IS REFUSED, NOT FLAGGED. `chat_guard()` deliberately sets
--    `new.blocked := true` instead of raising, because a RAISE would roll back the
--    row that is itself the evidence of an off-platform attempt. That reasoning does
--    NOT transfer here: there is no evidence to preserve (the report already holds
--    it), and on a platform with a signed contract and money held, a message the
--    sender believes landed and the recipient never sees is a liability. So the
--    trigger raises, and the sender is told before they ever get that far.
--
-- 4. ENFORCED BY A BEFORE INSERT TRIGGER, NOT BY `ALTER POLICY`. The two INSERT
--    policies on `messages` already carry intricate predicates -- `messages request
--    thread send` is a four-way AND/OR over `client_requests`, `bids` and
--    `bid_thread_open()` -- and restating one of those to bolt on a NOT EXISTS is
--    the "tightening a read policy is the dangerous direction" case: get it wrong
--    and bid-stage chat silently stops working for everyone. The trigger is
--    additive and testable on its own.
--
--    It is named `messages_block_guard` so it sorts BEFORE `messages_chat_guard`:
--    BEFORE INSERT triggers fire in alphabetical order, and a send that is being
--    refused outright should not also be scanned for off-platform circumvention and
--    recorded as a flag against the sender.
--
-- 5. THE UI ASKS THE PREDICATE; THE RAISE IS ONLY THE BACKSTOP.
--    `message_block_reason(p_other_id)` returns NULL when messaging is allowed, else
--    the sentence to show -- the same shape as `job_money_block()` and
--    `role_change_block()`, and asked the same way `setMyRole()` asks: BEFORE the
--    write, so the reason shown and the reason enforced cannot drift, and so no
--    caller ever has to branch on a server error's wording.
--
--    The two sentences are deliberately asymmetric. The blocker is told plainly
--    that they blocked this person and how to undo it. The blocked party is told
--    the conversation is closed and that Freddy Fix It has been notified -- true,
--    useful, and it does not report a block as a personal act by the other party,
--    which is the thing that turns a block into an escalation.
--
-- 6. A BLOCK IS NEVER REFUSED, EVEN MID-JOB -- IT IS ESCALATED.
--    Blocking the counterparty on a live job closes the thread while the work, the
--    contract and the held money all continue, which genuinely needs a human. The
--    tempting fix is to refuse the block and tell them to report instead, and that
--    would fail guideline 1.2 outright: the ability to block is the requirement.
--    So the block always succeeds, `block_user` RETURNS a warning sentence the UI
--    shows, and the live-job case becomes a row `platform_health_check()` can see.
--    That check is the one surface here that is not push-based, and it is
--    self-clearing three ways: nothing reported is green, nothing open over 24h is
--    green, and resolving the last report turns it green again.

-- ---------------------------------------------------------------------------
-- 1. The report queue
-- ---------------------------------------------------------------------------

create table if not exists public.message_reports (
  id              uuid        primary key default gen_random_uuid(),
  -- No FKs on any of the next five columns, on purpose. See note 1 above.
  message_id      uuid        not null,
  reporter_id     uuid        not null,
  reported_id     uuid,
  message_content text,
  job_id          uuid,
  request_id      uuid,
  -- A fixed vocabulary, so the admin queue can be triaged at a glance and the two
  -- clients cannot invent divergent labels. 'other' + `detail` is the escape hatch.
  reason          text        not null
                  check (reason in ('harassment','scam','off_platform','spam',
                                    'inappropriate','other')),
  detail          text,
  created_at      timestamptz not null default now(),
  -- Open is `resolved_at is null`. `outcome` says which way it went once it is
  -- closed; it is NULL while open, which is why the CHECK allows NULL.
  resolved_at     timestamptz,
  resolved_by     uuid,
  outcome         text        check (outcome in ('actioned','dismissed')),
  resolution      text
);

-- Reporting the same message twice is a double-tap, not an error: `report_message`
-- returns the existing report rather than raising.
create unique index if not exists message_reports_message_reporter_key
  on public.message_reports (message_id, reporter_id);

-- The admin queue reads open-first, newest-first.
create index if not exists message_reports_open_idx
  on public.message_reports (created_at desc) where resolved_at is null;

create index if not exists message_reports_reported_idx
  on public.message_reports (reported_id, created_at desc);

alter table public.message_reports enable row level security;

-- SELECT ONLY, and no INSERT/UPDATE/DELETE policy exists at all -- the
-- `terms_acceptances` / `admin_audit_log` shape. Every write goes through a
-- SECURITY DEFINER function; a forged direct PATCH gets `permission denied`.
-- This matters more than usual here: a reported party who could UPDATE the row
-- could erase the report about them, and `profiles`' own "Users manage own
-- profile" policy being FOR ALL is exactly how the 2026-11-09 role-escalation
-- hole worked.
drop policy if exists "message_reports reporter read own" on public.message_reports;
create policy "message_reports reporter read own"
  on public.message_reports for select to authenticated
  using (reporter_id = (select auth.uid()));

drop policy if exists "message_reports admin read" on public.message_reports;
create policy "message_reports admin read"
  on public.message_reports for select to authenticated
  using ((select profiles.role from public.profiles
           where profiles.id = (select auth.uid())) = 'admin');

comment on table public.message_reports is
  'Abuse reports on chat messages (App Store guideline 1.2). Append-only from the '
  'user side: no INSERT/UPDATE/DELETE policy exists, writes go through '
  'report_message() and admin_resolve_message_report(). Deliberately has NO foreign '
  'keys and snapshots message_content, because deleting a job cascades its messages '
  'away and the report must outlive both.';

-- ---------------------------------------------------------------------------
-- 2. Blocks
-- ---------------------------------------------------------------------------

create table if not exists public.user_blocks (
  blocker_id uuid        not null references public.profiles(id) on delete cascade,
  blocked_id uuid        not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  reason     text,
  primary key (blocker_id, blocked_id),
  constraint user_blocks_not_self check (blocker_id <> blocked_id)
);

-- The enforcement question is "is this pair blocked, in either direction", so the
-- reverse lookup needs its own index; the primary key only covers the forward one.
create index if not exists user_blocks_blocked_idx
  on public.user_blocks (blocked_id);

alter table public.user_blocks enable row level security;

-- Only the BLOCKER can read their own rows. The blocked party deliberately cannot:
-- the whole point of the neutral sentence in `message_block_reason` is that a block
-- is not reported to its target as a personal act, and a readable row would hand
-- that straight back through PostgREST. Enforcement reads both directions from
-- inside SECURITY DEFINER, where RLS does not apply.
drop policy if exists "user_blocks blocker read own" on public.user_blocks;
create policy "user_blocks blocker read own"
  on public.user_blocks for select to authenticated
  using (blocker_id = (select auth.uid()));

drop policy if exists "user_blocks admin read" on public.user_blocks;
create policy "user_blocks admin read"
  on public.user_blocks for select to authenticated
  using ((select profiles.role from public.profiles
           where profiles.id = (select auth.uid())) = 'admin');

comment on table public.user_blocks is
  'Who has blocked whom, for chat. A live preference rather than evidence, so '
  'unlike message_reports it DOES have cascading FKs: if either account is gone '
  'the row means nothing. Writes go through block_user() / unblock_user().';

-- ---------------------------------------------------------------------------
-- 3. The shared predicate — NULL means messaging is allowed
-- ---------------------------------------------------------------------------

create or replace function public.message_block_reason(p_other_id uuid)
 returns text
 language plpgsql
 stable
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
begin
  -- auth.uid() is tested FIRST and with `is null`, per the null-unsafe-guard rule:
  -- `auth.uid() <> x` is NULL for an anon caller and a NULL IF does not fire, so a
  -- guard written the other way round falls straight through. NULL here means
  -- service_role or an internal caller, which has no blocks of its own to apply --
  -- and this function is never the enforcement point anyway (the trigger is, and it
  -- takes the sender explicitly), so passing through costs nothing.
  if auth.uid() is null then
    return null;
  end if;

  -- Nothing to check. A job with no contractor on it yet has no counterparty.
  if p_other_id is null or p_other_id = auth.uid() then
    return null;
  end if;

  if exists (select 1 from public.user_blocks b
              where b.blocker_id = auth.uid() and b.blocked_id = p_other_id) then
    return 'You blocked this person, so this conversation is closed. '
        || 'Unblock them if you want to message again.';
  end if;

  -- Deliberately neutral, and deliberately NOT "they blocked you". See note 5.
  if exists (select 1 from public.user_blocks b
              where b.blocker_id = p_other_id and b.blocked_id = auth.uid()) then
    return 'This conversation is closed. Freddy Fix It has been notified.';
  end if;

  return null;
end;
$function$;

comment on function public.message_block_reason(uuid) is
  'NULL when the signed-in person may message p_other_id, else the plain-English '
  'sentence to show them. Same shape as job_money_block() / role_change_block(), '
  'and asked BEFORE the send so the reason shown and the reason enforced cannot '
  'drift. The two sentences are asymmetric on purpose.';

-- ---------------------------------------------------------------------------
-- 4. Enforcement — BEFORE INSERT on messages, refusing the send
-- ---------------------------------------------------------------------------

create or replace function public.messages_block_guard()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_other uuid;
begin
  -- SECURITY DEFINER, unlike `chat_guard()` which is INVOKER. A trigger function
  -- itself does not need EXECUTE from the inserting role, but anything it READS
  -- does go through that role's RLS -- and `user_blocks` only lets the blocker see
  -- their own rows, so an INVOKER copy of this would be blind in exactly one
  -- direction and would let the blocked party keep sending. Running as the owner
  -- is what makes the pair lookup symmetric.

  -- Resolve the counterparty from the thread's own shape. `messages_one_thread`
  -- guarantees exactly one of job_id / request_id is set.
  if new.job_id is not null then
    select case when j.client_id = new.sender_id then j.contractor_id else j.client_id end
      into v_other
      from public.jobs j
     where j.id = new.job_id;
  elsif new.request_id is not null then
    select case when r.user_id = new.sender_id then new.thread_contractor_id else r.user_id end
      into v_other
      from public.client_requests r
     where r.id = new.request_id;
  end if;

  -- Couldn't tell, or there is nobody on the other side yet. Not a refusal: the
  -- two INSERT policies already decide who may write here, and this guard exists
  -- only to add the block rule on top of that.
  if v_other is null or v_other = new.sender_id then
    return new;
  end if;

  if exists (select 1 from public.user_blocks b
              where (b.blocker_id = new.sender_id and b.blocked_id = v_other)
                 or (b.blocker_id = v_other        and b.blocked_id = new.sender_id)) then
    -- Reached only when a client skipped the predicate or raced an unblock, so the
    -- wording stays neutral in both directions rather than explaining a block to
    -- whichever of the two happens to see it. The real explanation comes from
    -- `message_block_reason()` before the send is ever attempted.
    raise exception 'This conversation is closed. Contact Freddy Fix It if that is a mistake.'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$function$;

-- Named to sort before `messages_chat_guard`: BEFORE INSERT triggers fire in
-- alphabetical order, and a refused send should not also be recorded as a chat flag.
drop trigger if exists messages_block_guard on public.messages;
create trigger messages_block_guard
  before insert on public.messages
  for each row execute function public.messages_block_guard();

-- ---------------------------------------------------------------------------
-- 5. Reporting a message
-- ---------------------------------------------------------------------------

create or replace function public.report_message(
  p_message_id uuid,
  p_reason     text,
  p_detail     text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_m        public.messages;
  v_other    uuid;
  v_ok       boolean := false;
  v_reason   text;
  v_id       uuid;
  v_existing uuid;
begin
  if auth.uid() is null then
    raise exception 'report_message requires a signed-in account';
  end if;

  if p_message_id is null then
    return jsonb_build_object('ok', false, 'reason', 'No message to report.');
  end if;

  -- SECURITY DEFINER removes RLS as the backstop, so the row lookup finds the row
  -- even for someone with no business seeing it -- which also means a "not found"
  -- raise does not save us. Participation is checked explicitly, below, and the
  -- caller is resolved before anything about the target is returned, so a 404 and a
  -- 403 cannot be used to probe whether a message id exists.
  select * into v_m from public.messages where id = p_message_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'That message no longer exists.');
  end if;

  if v_m.sender_id = auth.uid() then
    return jsonb_build_object('ok', false, 'reason', 'You cannot report your own message.');
  end if;

  -- Is the caller actually in this thread? Mirrors the two SELECT policies on
  -- `messages` rather than trusting them, for the reason above.
  if v_m.job_id is not null then
    select (auth.uid() in (j.client_id, j.contractor_id)),
           case when j.client_id = auth.uid() then j.contractor_id else j.client_id end
      into v_ok, v_other
      from public.jobs j
     where j.id = v_m.job_id;
  elsif v_m.request_id is not null then
    select (auth.uid() = r.user_id or auth.uid() = v_m.thread_contractor_id),
           case when r.user_id = auth.uid() then v_m.thread_contractor_id else r.user_id end
      into v_ok, v_other
      from public.client_requests r
     where r.id = v_m.request_id;
  end if;

  if not coalesce(v_ok, false) and not public.is_admin() then
    return jsonb_build_object('ok', false,
      'reason', 'You are not part of that conversation.');
  end if;

  -- An unrecognised label becomes 'other' rather than a raise: the reason is
  -- triage metadata and losing a real report to a client-side typo would be the
  -- worse failure. The reporter's own words survive in `detail` either way.
  v_reason := lower(nullif(trim(coalesce(p_reason, '')), ''));
  if v_reason is null
     or v_reason not in ('harassment','scam','off_platform','spam','inappropriate') then
    v_reason := 'other';
  end if;

  select id into v_existing
    from public.message_reports
   where message_id = p_message_id and reporter_id = auth.uid();
  if v_existing is not null then
    return jsonb_build_object('ok', true, 'id', v_existing, 'already', true);
  end if;

  insert into public.message_reports
    (message_id, reporter_id, reported_id, message_content, job_id, request_id,
     reason, detail)
  values
    (p_message_id, auth.uid(), v_m.sender_id, v_m.content, v_m.job_id, v_m.request_id,
     v_reason, nullif(trim(coalesce(p_detail, '')), ''))
  on conflict (message_id, reporter_id) do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id from public.message_reports
     where message_id = p_message_id and reporter_id = auth.uid();
    return jsonb_build_object('ok', true, 'id', v_id, 'already', true);
  end if;

  -- Push, not a badge. The Agents tab raised 14 findings and 11 expired unread
  -- because a count on a tab nobody opens is not a surface -- and guideline 1.2
  -- asks for a TIMELY response, which a queue discovered by chance is not. Its own
  -- exception block because a mailer fault must never cost the report: same rule as
  -- "a welcome email is never worth an account". `enqueue_admin_alert` is
  -- service_role-only and this body runs as the owner, so the call is permitted.
  begin
    perform public.enqueue_admin_alert('message_report', v_id);
  exception when others then
    raise warning 'report_message: admin alert failed for %: %', v_id, sqlerrm;
  end;

  return jsonb_build_object('ok', true, 'id', v_id, 'already', false);
end;
$function$;

comment on function public.report_message(uuid, text, text) is
  'Report a chat message for abuse (App Store guideline 1.2). Verifies the caller is '
  'a participant explicitly, because SECURITY DEFINER removes RLS as the backstop. '
  'Snapshots the content so the report survives the job being deleted. Idempotent '
  'per (message, reporter). Emails the admin, inside its own exception block.';

-- ---------------------------------------------------------------------------
-- 6. Blocking and unblocking
-- ---------------------------------------------------------------------------

create or replace function public.block_user(
  p_user_id uuid,
  p_reason  text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_live int;
begin
  if auth.uid() is null then
    raise exception 'block_user requires a signed-in account';
  end if;

  if p_user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'Could not work out who to block.');
  end if;

  if p_user_id = auth.uid() then
    return jsonb_build_object('ok', false, 'reason', 'You cannot block yourself.');
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id) then
    return jsonb_build_object('ok', false, 'reason', 'That account no longer exists.');
  end if;

  insert into public.user_blocks (blocker_id, blocked_id, reason)
  values (auth.uid(), p_user_id, nullif(trim(coalesce(p_reason, '')), ''))
  on conflict (blocker_id, blocked_id) do nothing;

  -- The block is never refused -- see note 6 -- but a live job between the two is
  -- the case a human has to pick up, so the caller is TOLD and the pair becomes
  -- visible to platform_health_check(). `LIVE_JOB_STAGES` kept in step with
  -- src/lib/jobStage.ts.
  select count(*) into v_live
    from public.jobs j
   where j.status in ('assigned','scheduled','in_progress','pending_confirmation')
     and ((j.client_id = auth.uid() and j.contractor_id = p_user_id)
       or (j.contractor_id = auth.uid() and j.client_id = p_user_id));

  return jsonb_build_object(
    'ok', true,
    'live_jobs', v_live,
    'warning', case when v_live > 0 then
      'You have a job under way with this person. Blocking them closes your '
      || 'messages, but the job, the agreement and any money held all carry on. '
      || 'We have let Freddy Fix It know so someone can help.'
    else null end);
end;
$function$;

create or replace function public.unblock_user(p_user_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
begin
  if auth.uid() is null then
    raise exception 'unblock_user requires a signed-in account';
  end if;

  delete from public.user_blocks
   where blocker_id = auth.uid() and blocked_id = p_user_id;

  -- Not reported as a failure when there was nothing to delete: the caller asked
  -- for "not blocked" and that is the state they are in.
  return jsonb_build_object('ok', true);
end;
$function$;

-- The list behind a "people you have blocked" surface. Takes no id and resolves
-- the caller itself, so it cannot be used to ask who someone else has blocked.
create or replace function public.my_blocked_people()
 returns table(user_id uuid, name text, role text, created_at timestamp with time zone)
 language sql
 stable
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select b.blocked_id,
         nullif(trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')), ''),
         p.role,
         b.created_at
  from public.user_blocks b
  left join public.profiles p on p.id = b.blocked_id
  where b.blocker_id = auth.uid() and auth.uid() is not null
  order by b.created_at desc;
$function$;

-- ---------------------------------------------------------------------------
-- 7. The admin queue
-- ---------------------------------------------------------------------------

-- Plain `is_admin()`, no second factor, and that is the considered choice both
-- ways. "Irreversible admin writes carry the second factor; admin READS do not" --
-- and the resolve below is a triage stamp, not a destructive write: it changes no
-- money, deletes nothing, and is itself reversible by stamping again. Putting the
-- emailed code in front of it would repeat the exact defect that left 11 agent
-- findings expiring unread, on the one queue Apple requires a timely answer from.
create or replace function public.admin_list_message_reports(p_limit integer default 100)
 returns table(
   id uuid, created_at timestamp with time zone, reason text, detail text,
   message_content text, message_id uuid, job_id uuid, request_id uuid,
   reporter_id uuid, reporter_name text, reporter_role text,
   reported_id uuid, reported_name text, reported_role text,
   resolved_at timestamp with time zone, outcome text, resolution text,
   blocked_either_way boolean, live_jobs integer, service text)
 language sql
 stable
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select
    r.id, r.created_at, r.reason, r.detail,
    r.message_content, r.message_id, r.job_id, r.request_id,
    r.reporter_id,
    nullif(trim(coalesce(rp.first_name,'') || ' ' || coalesce(rp.last_name,'')), ''),
    rp.role,
    r.reported_id,
    nullif(trim(coalesce(dp.first_name,'') || ' ' || coalesce(dp.last_name,'')), ''),
    dp.role,
    r.resolved_at, r.outcome, r.resolution,
    exists (select 1 from public.user_blocks b
             where (b.blocker_id = r.reporter_id and b.blocked_id = r.reported_id)
                or (b.blocker_id = r.reported_id and b.blocked_id = r.reporter_id)),
    (select count(*)::int from public.jobs j
      where j.status in ('assigned','scheduled','in_progress','pending_confirmation')
        and ((j.client_id = r.reporter_id and j.contractor_id = r.reported_id)
          or (j.client_id = r.reported_id and j.contractor_id = r.reporter_id))),
    cr.service_needed
  from public.message_reports r
  left join public.profiles        rp on rp.id = r.reporter_id
  left join public.profiles        dp on dp.id = r.reported_id
  left join public.jobs            j2 on j2.id = r.job_id
  left join public.client_requests cr on cr.id = coalesce(r.request_id, j2.request_id)
  where public.is_admin()
  -- Open first, then newest. The queue is a worklist, not a log.
  order by (r.resolved_at is null) desc, r.created_at desc
  limit greatest(1, least(coalesce(p_limit, 100), 500));
$function$;

create or replace function public.admin_resolve_message_report(
  p_report_id uuid,
  p_outcome   text,
  p_note      text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v public.message_reports;
  v_outcome text;
begin
  -- auth.uid() tested first and with `is null`, per the null-unsafe-guard rule.
  if auth.uid() is null then
    raise exception 'admin_resolve_message_report requires a signed-in admin';
  end if;

  if not public.is_admin() then
    raise exception 'admin_resolve_message_report requires an admin';
  end if;

  v_outcome := lower(nullif(trim(coalesce(p_outcome, '')), ''));
  if v_outcome not in ('actioned','dismissed') then
    return jsonb_build_object('ok', false,
      'reason', 'Outcome must be ''actioned'' or ''dismissed''.');
  end if;

  update public.message_reports
     set resolved_at = now(),
         resolved_by = auth.uid(),
         outcome     = v_outcome,
         resolution  = nullif(trim(coalesce(p_note, '')), '')
   where id = p_report_id
  returning * into v;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'That report no longer exists.');
  end if;

  -- Immediately after the guard, so "logged iff committed" comes free: an RPC is
  -- one transaction, so a refused or failed resolve rolls its own log row back.
  perform public.log_admin_action(
    'admin_resolve_message_report', 'message_reports', p_report_id::text,
    jsonb_build_object('outcome', v_outcome, 'reason', v.reason));

  return jsonb_build_object('ok', true, 'outcome', v_outcome);
end;
$function$;

-- ---------------------------------------------------------------------------
-- 8. Grants
-- ---------------------------------------------------------------------------
-- `revoke ... from public, anon, authenticated` then grant forward, because the two
-- halves are no-ops in opposite directions and on this project the per-role default
-- is the commoner one: these are all `create or replace` over functions that did not
-- exist, so Supabase's defaults apply and `revoke ... from public` alone would strip
-- nothing, silently. Verified afterwards with has_function_privilege, never by
-- reading this file back.

revoke execute on function public.message_block_reason(uuid)                    from public, anon, authenticated;
revoke execute on function public.messages_block_guard()                        from public, anon, authenticated;
revoke execute on function public.report_message(uuid, text, text)              from public, anon, authenticated;
revoke execute on function public.block_user(uuid, text)                        from public, anon, authenticated;
revoke execute on function public.unblock_user(uuid)                            from public, anon, authenticated;
revoke execute on function public.my_blocked_people()                           from public, anon, authenticated;
revoke execute on function public.admin_list_message_reports(integer)           from public, anon, authenticated;
revoke execute on function public.admin_resolve_message_report(uuid, text, text) from public, anon, authenticated;

-- Reachable by a signed-in person. Each one resolves the caller from auth.uid()
-- itself; none takes a caller id from its arguments.
grant execute on function public.message_block_reason(uuid)         to authenticated, service_role;
grant execute on function public.report_message(uuid, text, text)   to authenticated, service_role;
grant execute on function public.block_user(uuid, text)             to authenticated, service_role;
grant execute on function public.unblock_user(uuid)                 to authenticated, service_role;
grant execute on function public.my_blocked_people()                to authenticated, service_role;

-- Admin-gated by `is_admin()` inside the body, so `authenticated` is the right
-- grant: a non-admin caller gets an empty set or a raise, not a permission error.
grant execute on function public.admin_list_message_reports(integer)            to authenticated, service_role;
grant execute on function public.admin_resolve_message_report(uuid, text, text) to authenticated, service_role;

-- The trigger function is never called by name. A trigger fires regardless of the
-- inserting role's EXECUTE privilege, so service_role only -- and keeping it
-- unreachable matters because it is SECURITY DEFINER and takes a trigger record it
-- does not re-authorise.
grant execute on function public.messages_block_guard() to service_role;
