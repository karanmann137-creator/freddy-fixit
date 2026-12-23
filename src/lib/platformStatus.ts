import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

/**
 * Platform mode — is the marketplace taking new client job requests right now?
 *
 *   open      normal operation
 *   waitlist  new requests are captured but NOT dispatched to contractors
 *   paused    new requests are refused outright
 *
 * The authoritative gate is the DB trigger `enforce_platform_pause` on
 * client_requests, NOT this module. Everything here is presentation: it decides
 * what copy a visitor sees, never whether a write is allowed.
 *
 * That is why this fails OPEN. If `platform_status()` errors (network blip, a
 * cold start, an old cached bundle) we render the normal site rather than a
 * "we're closed" screen. The server still refuses or waitlists the write, so a
 * failure here costs a confusing moment, while failing closed would take the
 * whole business offline on a transient error. This is a deliberate exception
 * to the usual "a failed read is not an empty result" rule.
 */

export type PlatformMode = "open" | "paused" | "waitlist";

export type PlatformNotice = {
  headline: string;
  body: string;
  cta: string;
  /**
   * Long-form "why are you paused?" copy, shown when someone presses the
   * site-wide strip. Markdown, rendered by MdBody — the SAME `## ` / `- ` /
   * `**bold**` rules the newsletter and blog already use, so there is one set of
   * formatting rules on the platform rather than two.
   *
   * Lives in the notice jsonb rather than in code on purpose: `platform_status()`
   * reads `platform_settings.pause_notice` as a free-form blob, so this needed no
   * migration and the owner can reword it from the admin Platform tab without a
   * deploy. Empty string is a valid answer — the strip stops being pressable and
   * goes back to being a plain strip.
   */
  details: string;
};

export type PlatformStatus = {
  mode: PlatformMode;
  notice: PlatformNotice;
  /**
   * The oldest mobile app build the platform still accepts, as "MAJOR.MINOR.PATCH"
   * — or null for "no floor", which is both the default and every failure mode.
   *
   * ⚠️ NULL IS THE SAFE ANSWER AND THERE ARE FOUR WAYS TO REACH IT: the
   * `min_app_version` row is missing, its value is not a string, the string
   * does not parse, or the whole `platform_status()` read failed. All four mean
   * "do not block anybody", because a version floor is the one value here that
   * can lock a user out of an app they have already installed, with no route
   * forward on the device itself. Same direction as the fail-open note at the
   * top of this file, for a sharper reason: a wrong pause banner is a confusing
   * moment, a wrong update wall is an uninstall.
   *
   * The WEBSITE never reads this — a browser is always running the build it was
   * just served. It lives here rather than in the app because `src/lib/*` is
   * what syncs to the mobile repo, so there is one implementation of the
   * comparison rather than one per platform drifting apart.
   */
  minAppVersion: string | null;
  /**
   * Can the platform originate a masked phone call right now?
   *
   * ⚠️ A BOOLEAN, NEVER THE NUMBER. `platform_status()` is anon-readable, so
   * whatever it returns ends up readable by anyone — and a platform phone
   * number readable by anyone is a number strangers ring. The server computes
   * `length(trim(voice_from_number)) > 0` and publishes only the answer; the
   * number itself never leaves the service-role side.
   *
   * ⚠️ FALSE IS THE SAFE ANSWER, WHICH MAKES THIS THE ONE FIELD HERE THAT DOES
   * NOT FOLLOW THE FAIL-OPEN RULE AT THE TOP OF THIS FILE. The reasoning
   * inverts: the pause notice fails open because failing closed would take the
   * business offline on a transient error *while the server still refuses the
   * write*. There is no server-side second chance for a Call button — a `true`
   * here with no voice number behind it renders a control that always fails,
   * which is precisely what the three-states rule forbids. Hiding a working
   * Call button for one page load costs a refresh; showing a broken one costs
   * trust in the platform. `OPEN_STATUS` therefore carries `calling: false`.
   *
   * THE FROM-NUMBER IS THE SWITCH — there is deliberately no `calling_enabled`
   * flag that could also be true. See the migration's `voice_from_number`
   * section for why a second switch is a second thing that can lie.
   */
  calling: boolean;
};

export const DEFAULT_NOTICE: PlatformNotice = {
  headline: "We're rebuilding Freddy Fix It",
  body: "New job requests are paused for a short while as we make the site better. Leave your details and you'll be first to know the moment we reopen.",
  cta: "Join the waitlist",
  // Every claim below is one the platform can actually keep today. Note the
  // deliberate wording on vetting: ID is "verified" because Stripe had a
  // regulated third party check government photo ID, while insurance and WCB are
  // only ever "on file" — a statement about what we hold, not about whether the
  // document is current. Promoting an "on file" marker to "verified" is the one
  // change here that could push someone into an unsafe hire.
  details: [
    "## Why we're paused",
    "We'd rather fix things before you feel them. Freddy Fix It is being rebuilt around the parts that matter most — how you get quoted, how your money is handled, and who ends up at your door. Taking new jobs while that is half-finished would mean learning on somebody's kitchen.",
    "",
    "## What we're improving",
    "- **Your money, held safely.** Payment is held and only released to your pro once you confirm the work is actually done. If something goes wrong, you can raise it before anyone gets paid.",
    "- **Real checks on every pro.** Government photo ID verified through our payments provider, with insurance and WCB coverage on file before a contractor can take a dollar.",
    "- **A written agreement, every time.** A proper service agreement signed by both sides before work starts, emailed to you for your records.",
    "- **Quotes that come to you.** Local pros quote on your job, so you're not ringing round for callbacks that never come.",
    "",
    "## When we're back",
    "Soon — but we're not putting a date on it, because we'd rather be right than fast. Leave your details below and you'll be the first to know. We'll only email you about reopening, nothing else.",
  ].join("\n"),
};

// `calling: false` is deliberate and is NOT "open" in the sense the rest of this
// object means it — see the field's docblock. This constant is what a failed read
// becomes, so every value in it must be safe to act on while knowing nothing.
export const OPEN_STATUS: PlatformStatus = { mode: "open", notice: DEFAULT_NOTICE, minAppVersion: null, calling: false };

// One fetch per session, shared by every component that asks. `inflight` means
// three components mounting at once still make a single request.
let cache: PlatformStatus | null = null;
let inflight: Promise<PlatformStatus> | null = null;

function coerce(raw: any): PlatformStatus {
  const mode = raw?.mode;
  const n = raw?.notice ?? {};
  return {
    mode: mode === "paused" || mode === "waitlist" ? mode : "open",
    notice: {
      headline: typeof n.headline === "string" && n.headline ? n.headline : DEFAULT_NOTICE.headline,
      body: typeof n.body === "string" && n.body ? n.body : DEFAULT_NOTICE.body,
      cta: typeof n.cta === "string" && n.cta ? n.cta : DEFAULT_NOTICE.cta,
      // Deliberately NOT the `&& n.details` test the other three use. Those
      // treat empty as "unset, use the default", which is right for a headline
      // that must always say something. Here an empty string is a real choice —
      // it's how the owner turns the detail panel off — so only a MISSING key
      // falls back. Without this distinction the panel could never be removed.
      details: typeof n.details === "string" ? n.details : DEFAULT_NOTICE.details,
    },
    // Anything that isn't a non-empty string is "no floor" — see the field's
    // docblock. Note this does NOT fall back to a default the way the notice
    // fields do: there is no sensible default version floor, and inventing one
    // here would put the floor in two places.
    minAppVersion: typeof raw?.min_app_version === "string" && raw.min_app_version ? raw.min_app_version : null,
    // `=== true` and not a truthy test: anything that is not literally the
    // server's boolean true — a missing key, a string, a number, an older
    // `platform_status()` that predates the field — is "we don't hold a voice
    // number", which is the only safe reading. Opposite direction to the notice
    // fields above, which fall back to a default rather than to off.
    calling: raw?.calling === true,
  };
}

/**
 * Parse "1.2.3" into comparable numbers, or null if it isn't a version.
 *
 * Tolerates a missing patch/minor ("2" -> 2.0.0) and a build suffix
 * ("1.4.0-beta.2" -> 1.4.0), because those are both shapes a real app.json
 * produces. Anything else is null, which every caller treats as "no floor".
 */
function parseVersion(v: unknown): [number, number, number] | null {
  if (typeof v !== "string") return null;
  const parts = v.trim().split(".", 3).map(p => {
    const m = /^(\d+)/.exec(p.trim());
    return m ? Number(m[1]) : NaN;
  });
  if (parts.length === 0 || !Number.isFinite(parts[0])) return null;
  const out: [number, number, number] = [parts[0], 0, 0];
  for (let i = 1; i < 3; i++) {
    if (i >= parts.length) continue; // "2" and "2.1" are fine; the rest stay 0
    if (!Number.isFinite(parts[i])) return null; // "1.x.0" is a typo, not a version
    out[i] = parts[i];
  }
  return out;
}

/**
 * Is this app build older than the floor the platform is advertising?
 *
 * TRUE means "show the update wall". It is deliberately hard to reach: a null,
 * absent, or unparseable floor OR an unparseable current version all return
 * FALSE. The only way to get a true is two versions that both parse, with the
 * current one genuinely lower.
 *
 * ONE implementation, called by the app's gate and by any test that asks the
 * same question, so the wall and the copy explaining it cannot disagree. The
 * website does not call it — see `minAppVersion`.
 */
export function appUpdateRequired(status: PlatformStatus, currentVersion: string | null | undefined): boolean {
  const floor = parseVersion(status.minAppVersion);
  const now = parseVersion(currentVersion);
  if (!floor || !now) return false;
  for (let i = 0; i < 3; i++) {
    if (now[i] !== floor[i]) return now[i] < floor[i];
  }
  return false; // equal — on the floor is allowed, not blocked
}

export async function getPlatformStatus(force = false): Promise<PlatformStatus> {
  if (!force && cache) return cache;
  if (!force && inflight) return inflight;

  inflight = (async () => {
    try {
      const { data, error } = await supabase.rpc("platform_status");
      if (error) throw error;
      cache = coerce(data);
    } catch {
      // Fail open — see the note at the top of this file.
      cache = OPEN_STATUS;
    } finally {
      inflight = null;
    }
    return cache as PlatformStatus;
  })();

  return inflight;
}

/** Drop the cached value so the next read hits the DB (used after an admin toggle). */
export function clearPlatformStatusCache() {
  cache = null;
  inflight = null;
}

/**
 * Read the platform status in a component.
 *
 * `ready` is false until the first read lands. Gate any "we're paused" UI on
 * `ready` so a normal open site never flashes a pause banner while loading.
 */
export function usePlatformStatus(): { status: PlatformStatus; ready: boolean; refresh: () => void } {
  const [status, setStatus] = useState<PlatformStatus>(cache ?? OPEN_STATUS);
  const [ready, setReady] = useState<boolean>(cache != null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    getPlatformStatus(tick > 0).then(s => {
      if (!alive) return;
      setStatus(s);
      setReady(true);
    });
    return () => { alive = false; };
  }, [tick]);

  return { status, ready, refresh: () => { clearPlatformStatusCache(); setTick(t => t + 1); } };
}

/** True when clients can post a job request normally. */
export function acceptingRequests(mode: PlatformMode): boolean {
  return mode === "open";
}
