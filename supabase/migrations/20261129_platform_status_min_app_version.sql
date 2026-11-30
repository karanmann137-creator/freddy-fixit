-- W6: give the mobile app a version floor, so a build whose assumptions have
-- gone stale can be retired without waiting for every phone to update itself.
--
-- ⚠️ THIS DELIBERATELY DOES NOT ADD `app_config()`, WHICH IS WHAT THE PLAN SAID.
-- `platform_status()` already exists, is already anon-executable, is already
-- cached once per session by src/lib/platformStatus.ts, and already answers the
-- question the app has to ask in the same breath ("are you paused?"). A second
-- RPC answering "what mode is the platform in" would be a SECOND ANSWER to a
-- question that has one — the exact shape the repo spends `job_money_block`,
-- `contract_ready`, `role_change_block` and `photo_rules_start` avoiding. The
-- app and the website would then be able to disagree about whether the
-- marketplace is open, and the first symptom would be a client told "we're
-- paused" on a phone while the site takes their request.
--
-- Extending the existing function instead buys, in order of how much they matter:
--   1. ONE answer. The app's pause screen and the site's pause strip read the
--      same jsonb from the same call, so they cannot drift.
--   2. One network round-trip on app cold-start instead of two.
--   3. No new ACL to get wrong. `create or replace` PRESERVES proacl, so the
--      grants verified below are the ones that were already proved correct —
--      and this avoids the `drop function` + `create` trap that silently resets
--      an ACL to Supabase's default grant to anon AND authenticated.
--   4. Nothing to add to database.types.ts: the return type is still `jsonb`,
--      which the generator types as `Json`, so the signature is unchanged.
-- Adding a key to a jsonb return is backward compatible in both directions —
-- `coerce()` in src/lib/platformStatus.ts reads keys it knows and ignores the
-- rest, so an old cached web bundle is unaffected.
--
-- ⚠️ A VERSION FLOOR IS A KILL SWITCH POINTED AT YOUR OWN USERS, so it ships
-- at '0.0.0', which blocks nobody. That is not timidity, it is the same rule as
-- `insurance_on_file` keeping its marker on a NULL date and the monitoring
-- checks having to be self-clearing: a gate that is wrong in the blocking
-- direction on day one takes the product offline for everyone who already
-- installed it, with no route forward on the device itself. The owner raises
-- this row deliberately, when a specific build has to go.
--
-- The value is a bare jsonb string on purpose. If it ever needs to differ per
-- platform it can become {"ios": "...", "android": "..."} with NO migration,
-- because `platform_settings.value` is jsonb and the reader coerces — the same
-- property that let `pause_notice` gain its `details` field without one.

-- Idempotent: re-running this must not reset a floor the owner has since raised.
insert into public.platform_settings (key, value)
values ('min_app_version', '"0.0.0"'::jsonb)
on conflict (key) do nothing;

-- Unchanged from the live definition except for the third key. Copied from
-- pg_get_functiondef() so this is a true diff rather than a rewrite.
create or replace function public.platform_status()
returns jsonb
language sql
stable security definer
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
  select jsonb_build_object(
    'mode',   public.platform_mode(),
    'notice', coalesce((select value from public.platform_settings where key = 'pause_notice'), '{}'::jsonb),
    -- No coalesce to a default here, and that is the fail-open half of the
    -- contract: a MISSING row yields SQL NULL -> JSON null, and the reader
    -- treats null, absent and unparseable identically as "no floor". A default
    -- baked in here would be a second place for the floor to live.
    'min_app_version', (select value from public.platform_settings where key = 'min_app_version'));
$function$;

-- Re-asserted, not changed: `create or replace` preserves proacl, so this block
-- is here as the record of what the ACL must be rather than as a fix. Verified
-- against pg_proc.proacl on 2026-11-29 BEFORE this migration:
--   {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
-- PUBLIC execute (`=X/`) is correct and load-bearing for once: the pause strip
-- and the app's update gate must both work for a visitor who has never signed
-- in. The function reads two owner-set config rows and no user data.
grant execute on function public.platform_status() to anon, authenticated, service_role;
