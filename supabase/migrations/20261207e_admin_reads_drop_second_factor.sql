-- 2026-12-07 — admin READS stop demanding the second factor.
--
-- CLAUDE.md's rule is "irreversible admin writes carry the second factor; admin
-- READS do not", and the reason is specific: the factor rides our own Resend
-- mailer — the one whose silent failure locked three people out in Aug 2026 —
-- so a mailer outage must never blind the admin dashboard. `admin_dispatch_log`
-- and `admin_anon_reachable_guards` were built carrying `admin_guard()`, which
-- is `is_admin()` AND `mfa_ok()`. Both are pure reads (verified against
-- pg_proc, not against this file: no insert/update/delete in either body), so
-- the factor buys nothing there and costs the two surfaces most needed while
-- something is already broken.
--
-- `admin_anon_reachable_guards` is the worse of the two to gate this way. It is
-- the STANDING DETECTOR for the null-unsafe-guard family of twenty-six — the
-- sweep for anon-reachable `auth.uid()` comparisons with no null test. A
-- detector you cannot run without a working mailer is a detector that is
-- offline exactly when a mailer fault is the thing you are triaging.
--
-- WHAT DOES NOT CHANGE, and why this is not a widening:
--   * `is_admin()` is `select exists(...)`, so it CANNOT return NULL. That
--     matters because `if not public.is_admin()` would FALL THROUGH on a NULL
--     condition, per the null-guard rule — `exists` is what makes the plain
--     form safe here, and `where id = auth.uid()` is safe by construction.
--   * Neither function is executable by `anon` (confirmed with
--     has_function_privilege before this ran), and that is preserved because
--     `CREATE OR REPLACE` keeps the existing ACL. A `drop` + `create` would
--     RESET it to Supabase's defaults and hand `anon` execute back — which is
--     why neither is dropped here, and why the privileges are re-verified
--     after this migration rather than inferred from it.
--   * The thirteen destructive admin RPCs keep `admin_guard()`. So does
--     `admin_review_agent_action`. Nothing here touches a write path.
--
-- The guard text matches `admin_audit_tail`, the house pattern for an admin
-- read, so there is one shape to recognise rather than two.

create or replace function public.admin_dispatch_log(
  p_request_id uuid default null,
  p_limit integer default 200
)
returns table(request_id uuid, service text, contractor_id uuid, company text,
              ok boolean, status_code integer, error text, reserved boolean,
              sent_at text)
language plpgsql
stable security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
begin
  -- Was admin_guard(). A read does not owe a sign-in code; see the file header.
  if not public.is_admin() then
    raise exception 'Not authorized';
  end if;
  return query
  select d.request_id,
         cr.service_needed,
         d.contractor_id,
         c.company_name,
         d.ok,
         d.status_code,
         d.error,
         d.reserved,
         public.ff_local_ts(d.created_at)
  from public.dispatch_log d
  left join public.client_requests cr on cr.id = d.request_id
  left join public.contractors     c  on c.id  = d.contractor_id
  where p_request_id is null or d.request_id = p_request_id
  order by d.created_at desc
  limit greatest(coalesce(p_limit, 200), 1);
end $function$;

create or replace function public.admin_anon_reachable_guards()
returns table(fn text, args text, anon_execute boolean, public_grant boolean,
              guard_line text)
language plpgsql
stable security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
begin
  -- Was admin_guard(). This is the null-unsafe-guard sweep; it must stay
  -- runnable during a mailer fault. See the file header.
  if not public.is_admin() then
    raise exception 'Not authorized';
  end if;
  return query
  select p.proname::text,
         pg_catalog.pg_get_function_identity_arguments(p.oid),
         has_function_privilege('anon', p.oid, 'EXECUTE'),
         (p.proacl is null or (p.proacl)[1]::text like '=X/%'),
         -- The first line that compares against auth.uid(), for triage.
         (regexp_match(p.prosrc, '[^\n]*auth\.uid\(\)[^\n]*'))[1]
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.prosecdef                                   -- DEFINER removes RLS as the backstop
    and has_function_privilege('anon', p.oid, 'EXECUTE')
    and p.prosrc ~ 'auth\.uid\(\)'
    and p.prosrc !~ 'auth\.uid\(\)\s+is\s+(not\s+)?null'   -- no null test anywhere
    and p.prosrc ~ '(<>|!=|=)\s*auth\.uid\(\)|auth\.uid\(\)\s*(<>|!=|=)'
  order by p.proname;
end $function$;

-- No grant block on purpose. CREATE OR REPLACE preserves the ACL, and re-issuing
-- grants here would be the one way to accidentally widen them.
