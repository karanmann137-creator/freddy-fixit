-- 20261207c_admin_alert_timeout.sql
--
-- `enqueue_admin_alert` was the last net.http_post kicker with no
-- `timeout_milliseconds`, so it ran on pg_net's 5 s default.
--
-- WHY THIS SHIP AND NOT A SEPARATE ONE: it is the same concern as the report/block
-- work it rides with. `report_message()` calls this function to push a report at a
-- human, and the admin-alert branch added for `message_report` does five sequential
-- service-role reads (the report, two profile lookups with an auth fallback each, a
-- live-job scan and a service-name hop) before it ever reaches Resend. That is a
-- heavier branch than `new_contractor` or `new_job`, and 5 s is the exact budget the
-- 2026-11-11 reading showed `reconcile-payouts` (5.6 s) and `visit-reminder` (5.0 s)
-- blowing through -- where 29 of 69 responses were recorded as timeouts for calls
-- that had actually returned 200.
--
-- The failure this prevents is the quiet one in both directions: pg_net abandons the
-- response and records a timeout, so `net._http_response` says the alert failed while
-- the email may well have gone; or the function is cut off mid-flight and the one
-- notification guideline 1.2 depends on silently does not send. Neither shows up
-- anywhere a person looks, which is why health check 12 `abuse_queue_clear` exists as
-- the pull-side backstop -- but a backstop is not a reason to leave the push side on
-- a budget we know is too small.
--
-- CREATE OR REPLACE, so the ACL is preserved. Body is byte-identical to the deployed
-- definition read from pg_get_functiondef, plus the one named argument. The anon key
-- in the body is the publishable one that already ships in the JS bundle; it is not a
-- secret, and it is reproduced here rather than re-derived so this file is the exact
-- SQL that was applied.
--
-- Guards touched: NONE of the four payout guards. This function sends mail and
-- touches no money column.

CREATE OR REPLACE FUNCTION public.enqueue_admin_alert(p_event text, p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_url  text := coalesce(current_setting('app.supabase_url', true),
                          'https://kvypmjxbbaaknvddwwai.supabase.co')
                 || '/functions/v1/admin-alert';
  v_anon text := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imt2eXBtanhiYmFha252ZGR3d2FpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk3MTM3MTIsImV4cCI6MjA5NTI4OTcxMn0.5VMp6SerPxUUnnjr-43N29pHbh6kpgJc71USvL_Ooj4';
begin
  begin
    perform net.http_post(
      url     := v_url,
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || v_anon
      ),
      body    := jsonb_build_object('event', p_event, 'id', p_id),
      timeout_milliseconds := 15000
    );
  exception when others then
    raise warning 'admin-alert enqueue failed (%): %', p_event, sqlerrm;
  end;
end;
$function$;
