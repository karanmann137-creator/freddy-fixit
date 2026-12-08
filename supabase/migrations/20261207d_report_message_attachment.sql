-- 20261207d_report_message_attachment.sql
--
-- A REPORTED PHOTO WAS AN EMPTY REPORT. Fixes a hole in 20261207 shipped hours
-- earlier the same day: chat media is not a separate kind of content on this
-- platform, it is a `messages` row carrying `attachment_path` + `attachment_type`,
-- so `report_message()` already accepted one and the Report button already sat on
-- the bubble. What it snapshotted was `messages.content`, which for a photo sent
-- on its own is the empty string. The admin received "inappropriate content",
-- nothing else, about a picture nobody could any longer see.
--
-- That is the worst shape a compliance surface can take, and it is the one this
-- repo keeps rediscovering: THE CONTROL WORKED. The sheet opened, the reason
-- saved, the row landed, the alert sent, `platform_health_check()` check 12 went
-- red until it was resolved. Every layer reported success at the only thing it
-- measures, and the single fact the whole apparatus exists to carry -- what was
-- actually sent -- was not in it. Nothing fails. A person who reports a photo is
-- told a human will read it, and a human then opens a row with no photo in it.
--
-- Why a snapshot rather than a join back to the message, which is the obvious
-- cheaper fix: the no-FK design in 20261207 note 1, unchanged. `messages_job_id_fkey`
-- is ON DELETE CASCADE and four functions hard-DELETE a job, so the message is
-- destroyed by the person who sent it withdrawing the job. A report that reads
-- the attachment through `message_id` is a report that empties itself the moment
-- it matters most. The path is snapshotted for exactly the reason the text was.
--
-- ⚠️ THE PATH IS SNAPSHOTTED, NEVER A SIGNED URL. `createSignedUrls` here is one
-- hour, and a report row is read by a human days later -- a stored URL would be a
-- column that works in testing and is expired by the time anybody needs it. The
-- object itself survives the message row: `storage.protect_delete()` means objects
-- cannot be deleted in SQL at all, so no cascade reaches them, and
-- `message-media` is not in `delete-account`'s three-bucket sweep. The admin's
-- read is already granted -- `message_media_select` carries an unconditional
-- `profiles.role = 'admin'` branch, so it does not depend on the job surviving.
--
-- Known limit, recorded rather than fixed: a BID-thread attachment is readable
-- through `bid_media_select`, whose predicate is `EXISTS (select 1 from messages
-- m where m.attachment_path = objects.name and m.request_id is not null)` -- it
-- has no admin branch and keys off the message row, so deleting the request makes
-- that object unreadable by everyone including the admin. The report still holds
-- the path, the reason and the reporter's own words, which is the part a human
-- acts on. Widening that policy is a storage-RLS change and belongs in its own
-- ship, not riding on a report fix.
--
-- No CHECK on `attachment_type`. It mirrors `messages.attachment_type`, which has
-- none either, and the vocabulary is only 'image' / 'video' today -- refusing a
-- report because a future client sent an unfamiliar label would repeat the mistake
-- `reason`'s normalise-to-'other' branch exists to avoid. Triage metadata must
-- never be able to cost the report.
--
-- Guards touched: NONE of the four payout guards. No money function is read or
-- written here.

-- ---------------------------------------------------------------------------
-- 1. The two snapshot columns
-- ---------------------------------------------------------------------------

alter table public.message_reports
  add column if not exists attachment_path text,
  add column if not exists attachment_type text;

comment on column public.message_reports.attachment_path is
  'The reported message''s object path in the `message-media` bucket, snapshotted '
  'for the same reason message_content is: the message cascade-deletes with its '
  'job and the report must outlive both. A PATH, never a signed URL -- signatures '
  'last an hour and this row is read days later.';

comment on column public.message_reports.attachment_type is
  '''image'' or ''video'', copied from messages.attachment_type. Deliberately '
  'un-CHECKed: an unfamiliar label must never be able to refuse a report.';

-- ---------------------------------------------------------------------------
-- 2. report_message() — snapshot the attachment alongside the text
-- ---------------------------------------------------------------------------
-- `create or replace`, so the ACL is PRESERVED and the grants at the foot of
-- 20261207 still hold. Re-issued below anyway, because reading a migration is
-- not evidence that its grants ran.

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

  -- `nullif(trim(...), '')` on the content, which is NEW here and is the whole
  -- point: a photo-only message stores content = '', and an empty string is not
  -- an absence -- every reader downstream has to write `content || "no text"`
  -- rather than a null test, and the admin row showed a blank quote block where a
  -- missing one would have been honest. Normalise it once, at the only writer.
  insert into public.message_reports
    (message_id, reporter_id, reported_id, message_content, job_id, request_id,
     attachment_path, attachment_type, reason, detail)
  values
    (p_message_id, auth.uid(), v_m.sender_id,
     nullif(trim(coalesce(v_m.content, '')), ''),
     v_m.job_id, v_m.request_id,
     v_m.attachment_path, v_m.attachment_type,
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
  'Snapshots the content AND the attachment path so the report survives the job '
  'being deleted. Idempotent per (message, reporter). Emails the admin, inside its '
  'own exception block.';

-- ---------------------------------------------------------------------------
-- 3. admin_list_message_reports() — hand the attachment to the queue
-- ---------------------------------------------------------------------------
-- DROP then CREATE, not `create or replace`: an RPC returning a fixed TABLE(...)
-- cannot gain a column any other way, and PostgREST would otherwise serve the old
-- shape. The drop RESETS the ACL to Supabase's defaults, which are issued as
-- their own per-role entries rather than as PUBLIC -- so the revoke at the foot of
-- this file names `public, anon, authenticated` explicitly, and the grant is
-- re-issued. Verified afterwards with has_function_privilege, never by reading
-- this file back.

drop function if exists public.admin_list_message_reports(integer);

create or replace function public.admin_list_message_reports(p_limit integer default 100)
 returns table(
   id uuid, created_at timestamp with time zone, reason text, detail text,
   message_content text, message_id uuid, job_id uuid, request_id uuid,
   attachment_path text, attachment_type text,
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
    r.attachment_path, r.attachment_type,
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

-- ---------------------------------------------------------------------------
-- 4. Grants
-- ---------------------------------------------------------------------------
-- Both functions, not just the dropped one: `create or replace` preserves an ACL
-- but a migration file is never evidence that the original grant ran, and the
-- two halves of the revoke are no-ops in opposite directions.

revoke execute on function public.report_message(uuid, text, text)    from public, anon, authenticated;
revoke execute on function public.admin_list_message_reports(integer) from public, anon, authenticated;

grant execute on function public.report_message(uuid, text, text)     to authenticated, service_role;

-- Admin-gated by `is_admin()` inside the body, so `authenticated` is the right
-- grant: a non-admin caller gets an empty set, not a permission error.
grant execute on function public.admin_list_message_reports(integer)  to authenticated, service_role;
