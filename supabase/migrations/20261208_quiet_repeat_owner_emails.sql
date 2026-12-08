-- 20261208_quiet_repeat_owner_emails.sql
--
-- WHY: the owner got two emails a day with the byte-identical body for 14 days
-- straight (health_alert body hash c4e7fabf 2026-11-25..12-08; owner_digest
-- 9a417e08 for 13 of those 14). Both emitters deduped on "is there ANY row of
-- this type in the last 20 hours", which is content-blind, so a daily cron plus
-- an unchanging fault equals a daily email forever. He asked twice for it to stop.
--
-- Two causes, both fixed here, NEITHER by making an alert quieter in general:
--   1. The repetition: dedupe now compares the BODY, with a 7-day heartbeat, so
--      a changed report sends on the next run and an unchanged one resurfaces
--      weekly. Deliberately a heartbeat and not silence -- a throttle that goes
--      permanently quiet is worse than a duplicate.
--   2. The content: admin_can_act was the single failing check, and it was red
--      because admin_action_allowed() tests a 12-hour two-step window that is
--      closed between sign-ins by design. The owner can sign in; his user_mfa row
--      is enabled with 10 of 10 recovery codes unused. That branch is now excluded
--      from the EMAIL while "NO account has role=admin" -- the branch that is a
--      real catastrophe -- still sends. Filtered on state, not on detail wording.
--
-- NOT done here, on purpose: platform_health_check() itself is untouched, so the
-- admin dashboard tile still shows admin_can_act red. Making that check
-- self-clearing is a separate concern and a separate ship (one concern per ship).
--
-- owner_daily_digest(boolean) is NOT edited. Its p_send parameter already exists
-- for exactly this, so the dedupe goes in a thin cron wrapper instead of touching
-- 7.6 KB of working aggregation. Its only caller was the cron job (verified
-- against pg_proc.prosrc and cron.job, not against a doc).
--
-- APPLIED LIVE 2026-12-08 via the Supabase MCP from this exact file, then read
-- back: md5(pg_get_functiondef(run_platform_health_check)) = d90f1e83c6395e9d-
-- 754543835d7ee140, which is the md5 of this file's section-2 slice, so the
-- committed source and the live function are provably one text.
--
-- supabase/schema/functions.sql was patched SURGICALLY in this same ship (272 ->
-- 274 functions): the two new blocks and the rewritten run_platform_health_check
-- were taken from pg_get_functiondef over base64 with a server-side md5 asserted
-- after decoding, not retyped. The header date is deliberately NOT bumped -- the
-- other 272 blocks were last read on 2026-12-07 and ship.py's deletion gate is
-- only as fresh as this file, so inflating the date is the dangerous direction.
--
-- src/lib/database.types.ts is NOT regenerated. Both new functions are revoked
-- from anon and authenticated (verified with has_function_privilege, not by
-- reading this file), so no browser caller can exist for the typed client to
-- catch a wrong name on, and a full regen today would also pick up unrelated
-- in-flight DB work from another session.

-- ---------------------------------------------------------------------------
-- 1. The shared "is this actually new?" predicate.
-- ---------------------------------------------------------------------------
create or replace function public.owner_alert_is_new(
  p_user_id   uuid,
  p_type      text,
  p_body      text,
  p_heartbeat interval default interval '7 days'
) returns boolean
 language plpgsql
 stable
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
begin
  return not exists (
    select 1 from public.notifications
     where user_id = p_user_id
       and type    = p_type
       and created_at > now() - p_heartbeat
       and md5(coalesce(body, '')) = md5(coalesce(p_body, ''))
  );
exception when others then
  -- A THROTTLE FAILS OPEN. A throttle that silences an alert because of its own
  -- bug is worse than a duplicate email, so any error here means "send it".
  raise warning 'owner_alert_is_new failed, sending anyway: %', sqlerrm;
  return true;
end;
$function$;

-- create or replace on a NEW function leaves Supabase's default per-role grants
-- (anon=X, authenticated=X) as their own ACL entries, so revoking from public
-- alone would strip nothing. Both halves, then the one role that needs it.
revoke execute on function public.owner_alert_is_new(uuid, text, text, interval)
  from public, anon, authenticated;
grant execute on function public.owner_alert_is_new(uuid, text, text, interval)
  to service_role;

comment on function public.owner_alert_is_new(uuid, text, text, interval) is
  'True when this exact body has not been sent to this user as this type inside the heartbeat window. Fails OPEN: any error returns true.';

-- ---------------------------------------------------------------------------
-- 2. The health alert. Rebuilt from pg_get_functiondef (md5
--    17f409dc268c01e2ef65b2441d64de30) with three edits and nothing else.
--    CREATE OR REPLACE, never drop+create: a recreate resets the ACL.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.run_platform_health_check()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
declare
  v_fail  int;
  v_body  text;
  v_admin uuid;
  v_esc   text := 'skipped';
  v_has_admin boolean;
begin
  -- admin_can_act has two branches and only ONE of them is worth an email.
  -- "NO account has role=admin" is a catastrophe. "the two-step window lapsed" is
  -- the normal resting state between sign-ins -- it reopens the instant a code is
  -- entered -- so as an alert it is red by construction, and it emailed the owner
  -- the byte-identical alert every day from 2026-11-25 to 2026-12-08 while he could
  -- sign in perfectly well. A gate that cries wolf is a gate someone learns to skip.
  -- Decided on STATE (is there an admin account?), never on the wording of detail.
  -- The check itself still reports both branches; only the EMAIL is filtered.
  select exists(select 1 from profiles where role = 'admin') into v_has_admin;

  select count(*) filter (where not ok),
         string_agg(check_name || ': ' || detail, E'\n') filter (where not ok)
    into v_fail, v_body
  from platform_health_check()
  where not (check_name = 'admin_can_act' and v_has_admin);

  -- Dedupe is on the CONTENT now, not on "any health_alert row in the last 20
  -- hours", so the escalation's own health_alert rows can no longer mute this one
  -- -- their body differs. FIRST-ness is kept anyway: it costs nothing and the old
  -- reason for it was real. An unchanged report resurfaces weekly (the heartbeat);
  -- a changed report sends on the very next run.
  if coalesce(v_fail, 0) > 0 then
    for v_admin in select id from profiles where role = 'admin' loop
      if public.owner_alert_is_new(v_admin, 'health_alert', v_body, interval '7 days') then
        perform _notify(
          v_admin, 'health_alert',
          'Platform health: ' || v_fail || ' check(s) failing',
          v_body, null);
      end if;
    end loop;
  end if;

  -- Deliberately OUTSIDE the `v_fail = 0` early return. A job old enough to
  -- escalate is necessarily old enough to have already reddened check 5, so this
  -- is belt-and-braces today -- but if either predicate is ever edited, the
  -- escalation must not go quiet because of an assumption made here.
  --
  -- Its own exception block: a fault in the escalation must never take down the
  -- health alert it sits beside. (The catch-all covers exactly one thing.)
  begin
    v_esc := public.escalate_unpaid_balances();
  exception when others then
    v_esc := 'error:' || sqlerrm;
    raise warning 'escalate_unpaid_balances failed: %', sqlerrm;
  end;

  if coalesce(v_fail, 0) = 0 then
    return 'ok; balance_escalation=' || v_esc;
  end if;
  return 'alerted:' || v_fail || '; balance_escalation=' || v_esc;
end
$function$;

-- ---------------------------------------------------------------------------
-- 3. The owner digest. owner_daily_digest(boolean) is left byte-for-byte alone;
--    the cron job calls this wrapper instead, which computes the digest with
--    p_send => false and then applies the content dedupe itself.
-- ---------------------------------------------------------------------------
create or replace function public.owner_daily_digest_cron()
 returns text
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_text  text;
  v_title text;
  v_body  text;
  v_admin uuid;
begin
  -- p_send => false: compute and return the digest, send nothing. The sentinel
  -- strings are the function's own two non-digest returns.
  v_text := public.owner_daily_digest(false);

  if v_text is null
     or v_text like 'nothing needs the owner today%'
     or v_text like 'error:%' then
    return coalesce(v_text, 'null');
  end if;

  -- owner_daily_digest returns v_title || E'\n' || v_body, and the title is one
  -- of three literals with no newline in it, so the first line IS the title.
  v_title := split_part(v_text, E'\n', 1);
  v_body  := substr(v_text, length(v_title) + 2);

  for v_admin in select id from public.profiles where role = 'admin' loop
    if public.owner_alert_is_new(v_admin, 'owner_digest', v_body, interval '7 days') then
      perform public._notify(v_admin, 'owner_digest', v_title, v_body, null);
    end if;
  end loop;

  return v_text;
exception when others then
  -- Matches the digest's own posture: never break cron. The health alert is the
  -- backstop, and it has its own emitter.
  raise warning 'owner_daily_digest_cron failed: %', sqlerrm;
  return 'error: ' || sqlerrm;
end;
$function$;

revoke execute on function public.owner_daily_digest_cron()
  from public, anon, authenticated;
grant execute on function public.owner_daily_digest_cron() to service_role;

comment on function public.owner_daily_digest_cron() is
  'Cron entry point for the owner digest. Computes it with p_send => false, then sends only when the body is new (owner_alert_is_new, 7-day heartbeat).';

-- ---------------------------------------------------------------------------
-- 4. Point the cron job at the wrapper. cron.schedule on an existing jobname
--    replaces the command in place and keeps the schedule.
-- ---------------------------------------------------------------------------
select cron.schedule('owner-daily-digest', '12 14 * * *',
                     'select public.owner_daily_digest_cron();');
