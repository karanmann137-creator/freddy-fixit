-- 20261202b_sms_line_type_fix_default_grants.sql
--
-- ===========================================================================
-- `revoke ... from public` DID NOT REMOVE ANYTHING. THE HOLE WAS anon.
-- ===========================================================================
-- 20261202_sms_line_type_by_delivery.sql ended every section with
--   revoke all on function ... from public;
--   grant execute on function ... to service_role;
-- and that is the block CLAUDE.md tells you to write. Reading `pg_proc.proacl`
-- straight afterwards -- which CLAUDE.md ALSO tells you to do, and which is the
-- only reason this was caught -- showed:
--
--   sms_account_blocked  {postgres=X,anon=X,authenticated=X,service_role=X}
--   sms_kick_verify      {postgres=X,anon=X,authenticated=X,service_role=X}
--
-- The two rules compose badly and neither is wrong on its own:
--   1. `drop function` + `create` RESETS the ACL, and what it resets TO on this
--      project is Supabase's default grant to `anon` and `authenticated` --
--      issued as their own ACL entries, NOT as PUBLIC.
--   2. `revoke ... from public` only ever strips the PUBLIC entry. Against
--      `anon=X/postgres` it is a silent no-op: no error, no rows, no warning.
--
-- So the migration read as if it locked these down and did the opposite of
-- nothing. GENERALISE IT: `revoke from public` is the fix for the PUBLIC
-- default; on a Supabase project the commoner case is the per-role default, and
-- the only way to tell which you have is `has_function_privilege('anon', ...)`.
--
-- `sms_kick_verify` is the one that actually mattered. It has NO guard of its
-- own by design -- the justification written into its comment is "service_role
-- only" -- so anon-executable meant anyone holding the public anon key out of
-- the JS bundle could fire a verification text at any uuid they could guess.
-- Today the gate refuses it (sms_enabled=false), which is precisely the shape
-- this platform keeps getting hurt by: a hole that is harmless until the day
-- someone flips an unrelated switch, and that switch is scheduled for tomorrow.
--
-- `sms_account_blocked` is the smaller one: its own comment says granting it to
-- `authenticated` would let anyone ask whether an arbitrary uuid has a mobile
-- number on file, and that is exactly what shipped.
--
-- Checked before tightening (the dangerous direction): nothing under `src/`
-- calls any of the three -- the opt-in UI is not built yet and uses `sms_status`
-- and `sms_set_opt_in`, which keep `authenticated` here.
--
-- Guards touched: NONE of the four payout guards.

revoke execute on function public.sms_account_blocked(uuid, boolean) from anon, authenticated;
revoke execute on function public.sms_kick_verify(uuid)               from anon, authenticated;
revoke execute on function public.sms_send_allowed(uuid, text)        from anon, authenticated;

-- Kept for the opt-in UI, stated so a later reader can tell these apart from
-- the three above: `sms_status()` is the read it renders and
-- `sms_set_opt_in(boolean, text)` is the write behind the toggle. Both resolve
-- the caller from `auth.uid()` themselves and take no user id.
grant execute on function public.sms_status()                        to authenticated, service_role;
grant execute on function public.sms_set_opt_in(boolean, text)       to authenticated, service_role;
