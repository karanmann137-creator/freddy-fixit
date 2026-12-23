import { Ic, type IconName } from "@/components/Ic";
import VoiceDictate from "@/components/VoiceDictate";
import PasswordField from "@/components/PasswordField";
import PhotoPicker from "@/components/PhotoPicker";
import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { supabase } from "@/lib/supabase";
import { readAuthUser } from "@/lib/authRead";
import { DeadEnd } from "@/components/ui";
import OnboardingProgress from "@/components/OnboardingProgress";
import OnboardingVideo from "@/components/OnboardingVideo";
import TrustNumbers from "@/components/TrustNumbers";
import { trackEvent } from "@/lib/analytics";
import { requestGoogleReview } from "@/lib/reviewPrompt";
import { useServicePricing, floorFor } from "@/lib/servicePricing";
import { isPerKmService, freqLabel, SLIDER_STOPS, SLIDER_SHORT } from "@/lib/recurrence";
import NewRequest from "@/components/NewRequest";
import OAuthButtons from "@/components/OAuthButtons";
import { AREAS, areaToken, areasFromPostal, formatApproxLocation, fsaOf, isPostalCode, normalizePostal } from "@/lib/calgaryAreas";
import ServicePicker from "@/components/ServicePicker";
import BudgetPicker from "@/components/BudgetPicker";
import { validateEmail, validatePhone, fmtPhone, namesFromEmail } from "@/lib/emailValidation";
import { stashReferralCode, stashedReferralCode, applyReferralAtSignup } from "@/lib/referralCode";
import { stashTermsConsent, redeemStashedTermsConsent } from "@/lib/terms";
import WaitlistForm from "@/components/WaitlistForm";
import { usePlatformStatus, acceptingRequests } from "@/lib/platformStatus";
import { detectFromText } from "@/lib/serviceTags";
import { questionsFor, answerSummary, type JobAnswers } from "@/lib/jobQuestions";
import { useStoredDraft, useDraftAutosave, clearDraft, ONBOARDING_DRAFT_KEY, dStr, dArr, dNum, dBool } from "@/lib/requestDraft";
import { compressImage } from "@/lib/imageCompress";
import { scanImage, shouldBlock, rejectMessage } from "@/lib/imageSafety";
import { detectJobSplit, type SplitPart } from "@/lib/jobSplit";
import { todayLocalISO } from "@/lib/jobRules";
import SplitJobDialog from "@/components/SplitJobDialog";

export const SERVICES = [
  { iconName: "wrench", label: "General Handyman" },
  { iconName: "pipe", label: "Plumbing Repair" },
  { iconName: "zap", label: "Electrical Work" },
  { iconName: "thermometer", label: "HVAC Maintenance" },
  { iconName: "hammer", label: "Carpentry" },
  { iconName: "paint-roller", label: "Painting" },
  { iconName: "layers", label: "Drywall / Flooring" },
  { iconName: "car", label: "Oil Change" },
  { iconName: "circle-dashed", label: "Tire Swap / Rotation" },
  { iconName: "battery", label: "Battery / Brakes" },
  { iconName: "car", label: "Vehicle Maintenance" },
  { iconName: "tree", label: "Landscaping" },
  { iconName: "snowflake", label: "Snow Removal" },
  { iconName: "cloud-rain", label: "Gutters" },
  { iconName: "door", label: "Windows & Doors" },
  { iconName: "building", label: "Siding & Roofing" },
  { iconName: "garage-door", label: "Garage" },
  { iconName: "wind", label: "Air Conditioning" },
  { iconName: "sparkles", label: "Cleaning Services" },
  { iconName: "trowel", label: "Concrete / Masonry" },
  { iconName: "key", label: "Locksmith" },
  { iconName: "refrigerator", label: "Appliance Repair / Install" },
  { iconName: "sun", label: "Solar" },
  { iconName: "package", label: "Moving & Storage" },
  { iconName: "trash", label: "Junk Removal" },
  { iconName: "sparkles", label: "Pest Control" },
  { iconName: "wind", label: "Duct Cleaning" },
  { iconName: "toolbox", label: "Fencing" },
  { iconName: "hammer", label: "Decks & Patios" },
  { iconName: "sparkles", label: "Window Cleaning" },
  { iconName: "home", label: "Home Renovations" },
  { iconName: "layers", label: "Insulation" },
  { iconName: "cloud-rain", label: "Eavestrough Cleaning" },
  { iconName: "droplet", label: "Basement / Waterproofing" },
  { iconName: "droplet", label: "Pressure Washing" },
  { iconName: "package", label: "Other" },
];

export const SCHEDULES = [
  { iconName: "zap", label: "Urgent / ASAP",  sub: "Within 24 hours" },
  { iconName: "calendar", label: "This Week",       sub: "Next 2–5 days" },
  { iconName: "calendar", label: "Flexible",        sub: "I'm not in a rush" },
  { iconName: "refresh", label: "Recurring",       sub: "Regular maintenance" },
];

/**
 * The step IDs, and why they are IDs rather than positions.
 *
 * `confirm` is skipped whenever the keyword map already read a trade out of the
 * description, so the visible path is either four screens or five. Renumbering
 * the remaining screens when one is skipped would mean `step === 3` no longer
 * names one screen, and every step-keyed site in validate() would have to know
 * which path it was on. So `step` is a stable ID and `visiblePath` below is what
 * the progress bar and the Back button walk.
 *
 * ⚠️ `S_PHOTO` is 5 even though the photo screen sits SECOND on the visible
 * path, and that is deliberate. The ids are append-only: renumbering `details`
 * and `account` to make the numbers run in screen order would silently change
 * what an already-saved draft means (a restored `step: 3` would land on the
 * photo screen instead of the details screen it was written for), and it would
 * re-point every historical `step` value in the PostHog funnel at a different
 * screen. Order lives in FULL_PATH / SHORT_PATH; the ids only have to be unique.
 */
const S_DESCRIBE = 1, S_CONFIRM = 2, S_DETAILS = 3, S_ACCOUNT = 4, S_PHOTO = 5;
const FULL_PATH = [S_DESCRIBE, S_CONFIRM, S_PHOTO, S_DETAILS, S_ACCOUNT];
const SHORT_PATH = [S_DESCRIBE, S_PHOTO, S_DETAILS, S_ACCOUNT];

// One short, plain-language line per step — replaces both the old
// STEP_TITLES/STEP_SUBS pair and the Freddy speech-bubble reframe
// (see OnboardingProgress for the numbered bar that carries the step count).
//
// ⚠️ BOTH arrays below are indexed by `step - 1`, i.e. by ID, NOT by position on
// the visible path. So the fifth entry is the photo screen even though the photo
// screen is shown second. Add a step id and you must append here, in id order.
const STEP_TITLES = ["Describe your problem", "Confirm what we found", "A few quick details", "Create your free account", "Add a photo"];
// Stable machine names for the drop-off funnel in PostHog (do not rename — insights
// key off these). "details" and "account" are deliberately unchanged so the existing
// funnel keeps working; "service" is gone because that screen no longer exists, and
// "questions" went the same way — the per-trade follow-ups now sit at the top of the
// "details" screen rather than on a screen of their own. "photo" is APPENDED rather
// than inserted, for the same reason the id is: an inserted name would re-point the
// existing "details" and "account" steps at different screens mid-funnel.
const STEP_NAMES  = ["describe", "confirm", "details", "account", "photo"];

/**
 * The clamp a restored draft's `step` is put through — ONE copy, because it is
 * needed twice (the `step` state and the `confirmShown` belt-and-braces below)
 * and a bound that drifts between the two is exactly how `step` ends up off
 * `visiblePath`. The upper bound is derived from FULL_PATH rather than written
 * out, so adding a step id can't leave a stale maximum behind that silently
 * clamps the new screen away.
 */
const MAX_STEP_ID = Math.max(...FULL_PATH);
const draftStep = (d: any) => dNum(d, "step", S_DESCRIBE, S_DESCRIBE, MAX_STEP_ID);

const HOME_TO_SERVICE: Record<string,string> = {
  "General Repairs": "General Handyman",
  "Plumbing": "Plumbing Repair",
  "Electrical": "Electrical Work",
  "HVAC": "HVAC Maintenance",
  "Drywall & Flooring": "Drywall / Flooring",
};


// A referral code can arrive two ways: in the ?ref= link, or typed in by hand
// because the friend was told it in person. App.tsx stashes the link version to
// localStorage, but it does that in an effect, so on a cold load of
// /client-onboarding?ref=CODE it may not have run yet — read the URL directly
// too rather than depending on which effect fires first.
function stashedRefCode(): string {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("ref");
    if (fromUrl) return fromUrl.trim().toUpperCase();
    return stashedReferralCode();
  } catch { return ""; }
}

// `namesFromEmail` is imported from `@/lib/emailValidation`. This file held the
// better of the two copies that existed — it is the one that moved, unchanged —
// and it now serves the contractor form too, which had been missing the
// single-word fallback.

/**
 * "What happens next" — ONE renderer, mounted on BOTH terminal screens.
 *
 * There are two of those screens and only one of them is the common path.
 * `verifyEmail` is what almost everybody sees (signup with email confirmation
 * on returns no session, so submit() returns early there); `success` is the
 * session-exists path. They looked like one screen to whoever wrote them and
 * have drifted ever since, which is exactly the shape `autopayNote` was made
 * to stop — a promise rendered twice is a promise that ends up made twice,
 * differently. So the steps live here and the caller passes only what differs.
 *
 * ⚠️ THE SPAM FOOTNOTE IS LOAD-BEARING AND IS NOT PADDING — it is the Aug 2026
 * lockout, written down. The full note sits on the element itself at the bottom
 * of this component, where whoever next shortens this screen will read it
 * before deleting it.
 */
function NextSteps({ email, signedIn }: { email: string; signedIn: boolean }) {
  // THREE TILES, NOT THREE PARAGRAPHS (owner, 2026-12-22). This used to be a
  // numbered list of four-line paragraphs, and the complaint about it was the
  // right one: a client who has just finished a six-screen form does not read
  // a wall of text, so the one instruction that actually blocks them (click the
  // link) was buried in the same weight of prose as everything else. An icon, a
  // three-word heading and ONE short line each is the same information in a
  // shape someone skims. The spam line is the exception and moves to a footnote
  // below rather than a tile — see the warning below for why it stays at all.
  const tile: React.CSSProperties = {
    background: "rgba(var(--ff-fg), .04)",
    border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .1)",
    borderRadius: "14px", padding: "1.1rem .9rem", textAlign: "center",
    display: "flex", flexDirection: "column", alignItems: "center", gap: "var(--ff-s2)",
  };
  const badge: React.CSSProperties = {
    width: "46px", height: "46px", borderRadius: "50%",
    background: "rgba(var(--ff-accent-rgb), .14)",
    border: "1px solid rgba(var(--ff-accent-rgb), .35)",
    color: "var(--ff-c10)",
    display: "flex", alignItems: "center", justifyContent: "center",
  };
  const stepNo: React.CSSProperties = {
    fontFamily: "'Bebas Neue',sans-serif", fontSize: ".85rem", letterSpacing: ".12em",
    color: "rgba(var(--ff-accent-rgb), .85)",
  };
  const head: React.CSSProperties = {
    fontFamily: "'Bebas Neue',sans-serif", fontSize: "1.15rem", letterSpacing: ".04em",
    color: "var(--ff-text)", lineHeight: 1.1,
  };
  const body: React.CSSProperties = { fontSize: ".88rem", lineHeight: 1.5, color: "rgba(var(--ff-muted), .75)" };

  // The order is the order things actually happen to them. A signed-in client
  // can open the dashboard right now, so that goes first; someone still waiting
  // on a confirmation link cannot, so for them the email comes first and the
  // dashboard second. Listing a step they can't do yet at the top reads as an
  // instruction that doesn't work.
  const steps: { icon: IconName; t: string; b: React.ReactNode }[] = signedIn
    ? [
        { icon: "clipboard-list", t: "Open your dashboard", b: "Estimates land there as pros send them." },
        { icon: "bell", t: "Watch your email", b: "We'll ping you the moment one arrives." },
        { icon: "user-check", t: "Pick your pro", b: "Compare, message, then choose." },
      ]
    : [
        { icon: "mail", t: "Open your inbox", b: <>We sent a link to <strong style={{ color: "var(--ff-text)" }}>{email}</strong>.</> },
        { icon: "check-circle", t: "Click the link", b: "That switches your account on — nothing else can happen first." },
        { icon: "dollar", t: "See your quotes", b: "Your job is already live with Calgary pros." },
      ];

  return (
    <div style={{ marginBottom: "var(--ff-s6)" }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(180px, 100%), 1fr))", gap: "var(--ff-s3)" }}>
        {steps.map((st, i) => (
          <div key={st.t} style={tile}>
            <div style={badge}><Ic name={st.icon} size={22} color="currentColor" /></div>
            <div style={stepNo}>Step {i + 1}</div>
            <div style={head}>{st.t}</div>
            <div style={body}>{st.b}</div>
          </div>
        ))}
      </div>
      {/* ⚠️ THE SPAM LINE IS THE LOAD-BEARING ONE, and it is not padding.
          In Aug 2026 the GoTrue confirmation mail stopped arriving and three
          accounts were silently locked out — we found out because one of them
          phoned. Signup confirmation still travels a different TRANSPORT from
          everything else we send (SMTP via GoTrue, not the Resend API), and it
          is the one path nothing in our code can retry into. So it names the
          sending address, says where to look, and gives a human to write to.
          It is a FOOTNOTE now rather than a numbered step of its own: the thing
          it answers ("it hasn't arrived") is not a step in the happy path, and
          giving it equal weight is what made this screen a wall in the first
          place. The wording deliberately agrees with `client-welcome`, which
          already says the same things — a client who reads both should not find
          them contradicting each other about which email is which. */}
      <div style={{ ...body, textAlign: "center", marginTop: "var(--ff-s3)" }}>
        Nothing yet? It comes from <strong style={{ color: "var(--ff-text)" }}>noreply@freddyfixit.ca</strong> and can take a couple of minutes — check your spam folder, or write to <strong style={{ color: "var(--ff-text)" }}>hello@freddyfixit.ca</strong> and we'll sort it out.
      </div>
    </div>
  );
}

export default function ClientOnboarding() {
  const [, setLocation] = useLocation();
  // A signed-in user starting a new request gets the streamlined returning-user
  // flow (no re-signup); only logged-out visitors get the account-creation form.
  // "stalled" is the THIRD outcome of the auth read and it has to be a real
  // mode, because the other two ways out are both wrong. `getUser()` resolves
  // WITH an error for a signed-out visitor, so the old `user ? "new" : "signup"`
  // sent a signed-in person whose network blipped into the account-creation
  // form — which then refuses their own email as already registered, with no
  // way forward. And staying in "loading" is the endless spinner. So: say so,
  // and offer the refresh.
  const [mode, setMode] = useState<"loading"|"signup"|"new"|"stalled">("loading");
  useEffect(() => {
    (async () => {
      const who = await readAuthUser();
      setMode(who.kind === "user" ? "new" : who.kind === "signedOut" ? "signup" : "stalled");
    })();
  }, []);

  // Is the marketplace taking new job requests right now? Read unconditionally
  // (hooks rule) — the gate itself lives further down, past the early returns.
  const { status: platform, ready: platformReady } = usePlatformStatus();

  /**
   * A half-finished request, remembered for the length of the browsing session.
   *
   * Read ONCE here, above every piece of state that seeds from it, because the
   * autosave effect below runs on mount too — a later read would see the
   * freshly-written empty form and hand back nothing. See src/lib/requestDraft.ts
   * for why this is sessionStorage and why the password and photo are excluded.
   */
  const { draft, restored, startOver } = useStoredDraft(ONBOARDING_DRAFT_KEY);

  const [step, setStep] = useState(() => draftStep(draft));
  /**
   * Was the confirm screen shown on this run?
   *
   * It has to be REMEMBERED, not recomputed. Recomputing "did detection find a
   * trade?" at Back time reads the state AFTER the client has confirmed on
   * screen 2 — at which point services are always non-empty, so Back from the
   * details screen would skip over the screen they just filled in and land on
   * the description. Persisted in the draft so a restore lands on the same path.
   *
   * The `|| step === S_CONFIRM` half is the belt to that braces. `step` and
   * `confirmShown` are saved together and should always agree, but if a draft
   * ever arrives holding S_CONFIRM with the flag false, `visiblePath` would be
   * SHORT_PATH — which does not CONTAIN S_CONFIRM, so `indexOf` returns -1 and
   * Next walks to `SHORT_PATH[0]`, i.e. the button moves the client BACKWARDS
   * with no way forward. Deriving the flag from the step instead guarantees the
   * invariant every path walk assumes: `step` is always on `visiblePath`.
   */
  const [confirmShown, setConfirmShown] = useState(() =>
    dBool(draft, "confirmShown") || draftStep(draft) === S_CONFIRM);
  const visiblePath = confirmShown ? FULL_PATH : SHORT_PATH;
  // What the keyword map pulled out of the description, and the exact text it was
  // read from. Storing the text lets us re-run detection only when the description
  // actually changed, so a client who edits their chips then steps back and forward
  // doesn't have their edits silently overwritten.
  const [tags, setTags]                   = useState<string[]>(() => dArr(draft, "tags"));
  const [answers, setAnswers]             = useState<JobAnswers>(() => {
    // Answers are a free-form id->answer map, so there's no fixed key list to
    // validate against. JobAnswers is `Record<string, string | string[]>` — the
    // ARRAY case is a `multi: true` question (jobQuestions.ts), and this restore
    // used to keep only `typeof v === "string"`, so every multi-select answer a
    // client had given was silently dropped the moment their draft came back.
    // Saving was never the problem: JSON.stringify preserves arrays fine.
    // Keep strings and string arrays; drop anything else.
    const raw = draft?.answers;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: JobAnswers = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
      else if (Array.isArray(v) && v.every(x => typeof x === "string")) out[k] = v as string[];
    }
    return out;
  });
  const [detectedFor, setDetectedFor]     = useState(() => dStr(draft, "detectedFor"));
  const [showAllServices, setShowAllServices] = useState(() => dBool(draft, "showAllServices"));
  // The PASSWORD is deliberately absent from the restore — it is never written to
  // storage in the first place (requestDraft.ts), and retyping a password you just
  // chose is trivial next to retyping a job description.
  const [form, setForm] = useState(() => ({
    email:             dStr(draft, "email"),
    phone:             dStr(draft, "phone"),
    password:          "",
    preferredSchedule: dStr(draft, "preferredSchedule"),
    // APPROXIMATE LOCATION ONLY — a postal code and a quadrant, never a street
    // address. Nobody needs the address until a pro has been chosen, and the
    // client confirms it once, on the dashboard, immediately before the deposit
    // (see `confirm_job_address`). src/lib/calgaryAreas.ts turns these two into
    // the one string `client_requests.location` stores.
    postalCode:        dStr(draft, "postalCode"),
    area:              dStr(draft, "area"),
    jobDescription:    dStr(draft, "jobDescription"),
    businessName:      dStr(draft, "businessName"),
    businessType:      dStr(draft, "businessType"),
    locations:         dStr(draft, "locations"),
    billingPreference: dStr(draft, "billingPreference"),
    // A code captured from a ?ref= link still wins over a stale draft value of "",
    // so fall back to the stash rather than letting an empty saved field erase it.
    referralCode:      dStr(draft, "referralCode") || stashedRefCode(),
  }));
  /**
   * THE AREA IS DERIVED FROM THE POSTAL CODE, NOT ASKED FOR.
   *
   * `form.area` is still the stored answer — `formatApproxLocation` needs it and
   * the server reads the token out of the raw string — but the client no longer
   * answers a second "which part of town?" question to produce it. One address
   * question, one answer. This flag is the ESCAPE HATCH, true only when the
   * chips are the real control: either the client asked to correct the guess, or
   * we don't recognise the FSA and have nothing to guess with.
   *
   * It restores from the draft by COMPARISON rather than by storing a flag of
   * its own — if the saved area isn't the one the saved postal code produces,
   * then it was a manual pick and the chips belong back on screen. That covers
   * the unmapped-FSA case for free and adds no field to `requestDraft.ts`.
   */
  const [areaOverride, setAreaOverride] = useState(() => {
    const a = dStr(draft, "area");
    return !!a && a !== (areasFromPostal(dStr(draft, "postalCode"))[0] || "");
  });
  // What the postal code says, and whether the chips have to be on screen.
  // `fsaOf` reads the first three characters, so the tag resolves the moment
  // "T3A" is typed rather than waiting for the full six — and an FSA we don't
  // recognise reveals the chips immediately, at the point the client is still
  // looking at the field, instead of failing validation two taps later.
  const derivedArea  = areasFromPostal(form.postalCode)[0] || "";
  const showAreaChips = areaOverride || (!!fsaOf(form.postalCode) && !derivedArea);
  // True only when Have I Been Pwned definitively matched the typed password.
  // An unreachable HIBP reports false, so a flaky network can never block a signup.
  const [pwBreached, setPwBreached] = useState(false);
  const [clientType, setClientType] = useState<"individual"|"business">(() => dStr(draft, "clientType") === "business" ? "business" : "individual");
  const [recurring, setRecurring] = useState(() => dBool(draft, "recurring"));
  const [recurringFrequency, setRecurringFrequency] = useState<string>(() => dStr(draft, "recurringFrequency"));
  const [sliderIdx, setSliderIdx]                   = useState(() => dNum(draft, "sliderIdx", 3, 0, SLIDER_STOPS.length - 1)); // default "monthly"
  const [recurringDates, setRecurringDates]         = useState<string[]>(() => dArr(draft, "recurringDates"));
  const [newDate, setNewDate]                       = useState("");
  const [recurringKm, setRecurringKm]               = useState(() => dStr(draft, "recurringKm"));
  // Only 0 / 2 / 3 are offerable below; clamping a range would let a stale 7
  // restore as a value with no chip selected, which reads as "nothing chosen"
  // while still being submitted. Anything off the list falls back to 0.
  const [prepayPref, setPrepayPref]                 = useState(() => { const n = dNum(draft, "prepayPref", 0, 0, 3); return n === 2 || n === 3 ? n : 0; });
  const [recurringStartDate, setRecurringStartDate] = useState(() => dStr(draft, "recurringStartDate"));
  const [recurringEndDate, setRecurringEndDate]     = useState(() => dStr(draft, "recurringEndDate"));

  const SEASON_PRESETS = [
    { label: "Spring", start: "-04-01", end: "-06-30" },
    { label: "Summer", start: "-07-01", end: "-09-30" },
    { label: "Fall",   start: "-10-01", end: "-11-30" },
    { label: "Winter", start: "-12-01", end: "-03-31" },
  ];
  const applySeason = (s: typeof SEASON_PRESETS[0]) => {
    const yr = new Date().getFullYear();
    const startYr = s.label === "Winter" && new Date().getMonth() >= 11 ? yr + 1 : yr;
    const endYr   = s.label === "Winter" ? startYr + 1 : startYr;
    setRecurringStartDate(startYr + s.start);
    setRecurringEndDate(endYr + s.end);
  };

  // Slider drives the time cadence (1 wk -> 3 mo). Seasonal / per_km override it.
  const pickSlider = (i: number) => {
    const idx = Math.max(0, Math.min(SLIDER_STOPS.length - 1, i));
    setSliderIdx(idx);
    setRecurringFrequency(SLIDER_STOPS[idx]);
  };
  // Calgary's today, not UTC's. toISOString() rolls the date over at 17:00
  // (18:00 in winter) local, which greyed today out of the picker below with
  // nothing on screen to explain it. See todayLocalISO() in lib/jobRules.
  const todayStr = todayLocalISO();
  const addDate = () => {
    if (!newDate) return;
    setRecurringDates(prev => prev.includes(newDate) ? prev : [...prev, newDate].sort());
    setNewDate("");
  };
  const removeDate = (d: string) => setRecurringDates(prev => prev.filter(x => x !== d));

  // When the client switches to Recurring, seed a sensible cadence (monthly).
  useEffect(() => {
    if (form.preferredSchedule === "Recurring" && !recurringFrequency) {
      setRecurringFrequency(SLIDER_STOPS[sliderIdx]);
    }
  }, [form.preferredSchedule]); // eslint-disable-line react-hooks/exhaustive-deps

  // Onboarding drop-off funnel: fire a step-view event each time a logged-out
  // visitor lands on / advances through a signup step. Lets PostHog pinpoint
  // exactly which internal step people abandon (steps live on one URL, so
  // $pageview alone can't see them). `step` is a stable ID, so STEP_NAMES stays
  // aligned whether or not the confirm screen was shown — a run that skipped it
  // simply reports no "confirm" view, which is exactly what the funnel should see.
  useEffect(() => {
    if (mode !== "signup") return;
    trackEvent("onboarding_step_view", { flow: "client", step, step_name: STEP_NAMES[step-1] || String(step) });
  }, [step, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * The services picked so far — seeded from the restored draft AND from a
   * ?service= handoff off the home page's service tiles.
   *
   * ⚠️ The ?service= read used to be a mount effect, and it is an INITIALISER
   * now for two reasons. The small one is eslint: as an effect it wrote a
   * setter declared below it (react-hooks/immutability) and then, once moved
   * down here, tripped set-state-in-effect instead — a URL param available on
   * the very first render has no business being read a commit late either way.
   * The real one is that an effect painted the empty list first and the tile's
   * service a frame later, which on a slow phone is a visible flicker on the
   * first screen somebody sees.
   *
   * ADD, never replace. On a fresh visit the draft list is empty so this is
   * identical to the old `[mapped]`, but now that a draft can be restored,
   * someone who picked three services and then tapped a service tile on the
   * home page would otherwise come back to find the other two silently deleted.
   */
  const [selectedServices, setSelectedServices] = useState<string[]>(() => {
    const picked = dArr(draft, "selectedServices").filter(l => SERVICES.some(sv => sv.label === l));
    const raw = new URLSearchParams(window.location.search).get("service");
    const mapped = raw ? (HOME_TO_SERVICE[raw] ?? raw) : null;
    if (mapped && SERVICES.some(sv => sv.label === mapped) && !picked.includes(mapped)) picked.push(mapped);
    return picked;
  });

  /**
   * Pre-fill the description if the home page hero linked here with ?desc=…
   *
   * The hero box is a real field now, so somebody can arrive having already
   * written their problem. Asking them to type it a second time is exactly
   * what makes a box feel decorative, so it lands here and they carry on with
   * the email and postal code — which live on this same first screen, so the
   * screen is not skipped; the TYPING is.
   *
   * Three rules, each mirroring one that already exists in this file:
   *
   * - ADD, never replace, same as ?service= directly above. It writes only
   *   into an EMPTY description, so a restored draft — somebody who wrote
   *   three paragraphs, wandered off and came back via the home page — is
   *   never overwritten by a sentence typed in a hero box.
   * - Strip the param afterwards with replaceState, the same idiom
   *   clearDashNavFromUrl uses. A refresh must not re-apply it over an edit
   *   the client has since made, and their own words should not sit in the
   *   address bar to be pasted into a screenshot or a support email.
   * - Capped and trimmed here as well as at the sending end, because a URL
   *   is user input wherever it came from.
   *
   * ⚠️ IT MUST WAIT FOR `mode`, AND THAT IS THE BUG THIS ONCE SHIPPED WITH.
   * `mode` starts at "loading" and only becomes "signup" or "new" once the
   * async getUser() resolves, so on the FIRST commit this component renders a
   * spinner and <NewRequest/> does not exist yet. With `[]` deps this effect
   * therefore ran a whole commit BEFORE NewRequest mounted: it wrote the
   * description into a form a signed-in client never sees, and then stripped
   * ?desc= from the URL, so NewRequest's identical effect found nothing a
   * moment later. The hero handoff worked logged-out and silently did nothing
   * for returning clients — the half we most wanted it for — with no error
   * anywhere to say so.
   *
   * Gating on "signup" fixes both halves at once, because the guard stops the
   * STRIP as well as the prefill, so the param survives untouched into the one
   * component that is actually going to read it. Exactly one branch consumes
   * it, and neither branch can consume the other's.
   *
   * The child-effects-run-before-parent-effects rule does NOT rescue this and
   * must not be relied on here: it only holds for children that exist in the
   * same commit, and this one does not.
   */
  useEffect(() => {
    // Not ours to read — or to strip — until we know this is the signup path.
    if (mode !== "signup") return;
    const raw = new URLSearchParams(window.location.search).get("desc");
    const d = (raw || "").trim().slice(0, 400);
    if (d) setForm(f => (f.jobDescription.trim() ? f : { ...f, jobDescription: d }));
    if (raw !== null) {
      try {
        const u = new URL(window.location.href);
        u.searchParams.delete("desc");
        window.history.replaceState({}, "", u.pathname + u.search + u.hash);
      } catch { /* a URL we can't rewrite is cosmetic — the prefill already happened */ }
    }
  }, [mode]);

  const pricing = useServicePricing();
  /**
   * The platform's starting price for whatever is currently selected. Derived,
   * never typed — as of 2026-09-11 the client names no number at all (see
   * BudgetPicker for why the max field was removed).
   *
   * It is still computed and still written into `client_requests.budget_min`,
   * because it describes the WORK rather than a preference of theirs, and it is
   * what stops the contractor-side `targetBid()` suggesting a price below the
   * cheapest honest version of the job. Null while `pricing` is still loading or
   * when nothing selected is in the price book, in which case budget_min is left
   * empty rather than guessed.
   */
  const budgetFloor = floorFor(selectedServices.join(", "), pricing);
  const [errors, setErrors] = useState<Record<string,string>>({});
  const [loading, setLoading] = useState(false);
  const [submitError, setSubmitError] = useState("");
  /**
   * A description that reads as two or more unrelated trades, held while the
   * dialog asks the client whether to post them separately. State rather than
   * the `askConfirm` promise pattern because the answer is a list of edited
   * parts, not a boolean. Null = nothing to ask.
   */
  const [splitSuggestion, setSplitSuggestion] = useState<SplitPart[] | null>(null);
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [newsletterOptIn, setNewsletterOptIn] = useState(false);
  const [success, setSuccess] = useState(false);
  const [verifyEmail, setVerifyEmail] = useState(false);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoWarn, setPhotoWarn] = useState(false); // photo failed to upload at submit
  const [photoReject, setPhotoReject] = useState("");
  /**
   * The photo nudge. A photo is OPTIONAL and stays optional — this is the one
   * pressed "Next" with nothing attached, which shows the advisory and pulses
   * the field. Pressing Next again moves on regardless.
   *
   * It is a `useRef`, not state, because it must NOT re-render: the whole point
   * is that the second press proceeds, and a state update between the two
   * presses is a race with the click handler that reads it.
   */
  const photoNudged = useRef(false);
  const [photoPulse, setPhotoPulse] = useState(false);
  const [referral, setReferral] = useState<{ code:string } | null>(null);
  const [refCopied, setRefCopied] = useState(false);

  /**
   * Autosave, debounced.
   *
   * The snapshot is FLAT on purpose — `draftWorthOffering` looks for
   * `jobDescription` and `selectedServices` at the top level, and a flat shape is
   * also what the `dStr`/`dArr`/`dNum` accessors above read back.
   *
   * Four things are left out, each for its own reason:
   *   - `form.password` — never in storage, ever (see requestDraft.ts).
   *   - `photoFile` — a `File` doesn't survive JSON; a stringified one restores as
   *     `{}`, and the UI would then claim a photo is attached with no bytes to send.
   *   - `errors` / `loading` / `submitError` — they describe a moment, not an
   *     intention.
   *   - `agreedToTerms` / `newsletterOptIn` — consent. Restoring a ticked box means
   *     the record says they agreed on this visit when they agreed on the last one,
   *     and the CASL opt-in specifically must be an express act every time.
   *
   * `enabled` goes false the instant the account is created, so the pending timer
   * can't be raced into resurrecting a request that now exists in the database.
   */
  useDraftAutosave(ONBOARDING_DRAFT_KEY, {
    step, confirmShown, tags, answers, detectedFor, showAllServices,
    email: form.email, phone: form.phone, preferredSchedule: form.preferredSchedule,
    postalCode: form.postalCode, area: form.area, jobDescription: form.jobDescription,
    businessName: form.businessName, businessType: form.businessType,
    locations: form.locations, billingPreference: form.billingPreference,
    referralCode: form.referralCode,
    clientType, recurring, recurringFrequency, sliderIdx, recurringDates,
    recurringKm, prepayPref, recurringStartDate, recurringEndDate,
    selectedServices,
  }, mode === "signup" && !success && !verifyEmail);

  const set = (key: string, val: string) => { setForm(f => ({ ...f, [key]: val })); setErrors(e => ({ ...e, [key]: "" })); };

  const toggleService = (label: string) => {
    setSelectedServices(prev => prev.includes(label) ? prev.filter(s => s !== label) : [...prev, label]);
    setErrors(e => ({ ...e, serviceNeeded: "" }));
  };

  const removeTag = (t: string) => setTags(prev => prev.filter(x => x !== t));

  // The questions shown are driven by the FIRST selected service, so if that
  // changes the recorded answers belong to a different question set and must go.
  // Keeping them would attach (say) a plumbing answer to an electrical job.
  const primaryService = selectedServices[0] || "";
  // The FIRST run is skipped, and that skip is what makes draft restore work at
  // all: this effect fires on mount like any other, so without the ref it would
  // wipe the answers we just restored before the client ever saw them. Tracking
  // the last-seen service (rather than a bare "have I run once" flag) also means
  // a restored service that is still the primary one is correctly a no-op.
  const answersFor = useRef(primaryService);
  useEffect(() => {
    if (answersFor.current === primaryService) return;
    answersFor.current = primaryService;
    setAnswers({});
  }, [primaryService]);
  const activeQuestions = questionsFor(primaryService);

  const setAnswer = (q: { id: string; multi?: boolean }, option: string) => {
    setAnswers(prev => {
      if (!q.multi) {
        // Tapping the chosen answer again clears it — every question is skippable.
        return prev[q.id] === option ? { ...prev, [q.id]: "" } : { ...prev, [q.id]: option };
      }
      const cur = Array.isArray(prev[q.id]) ? (prev[q.id] as string[]) : [];
      const nextVals = cur.includes(option) ? cur.filter(v => v !== option) : [...cur, option];
      return { ...prev, [q.id]: nextVals };
    });
  };
  const isAnswered = (q: { id: string; multi?: boolean }, option: string) => {
    const v = answers[q.id];
    return Array.isArray(v) ? v.includes(option) : v === option;
  };
  const answeredCount = activeQuestions.filter(q => {
    const v = answers[q.id];
    return Array.isArray(v) ? v.length > 0 : !!v;
  }).length;

  /**
   * Read the description and pre-fill services + descriptive tags. Runs when the
   * client leaves the description screen, never on every keystroke — and never
   * overwrites services they picked themselves (or a ?service= deep link).
   *
   * It RETURNS what it found, and the caller must use the returned value rather
   * than reading `tags` / `selectedServices` straight after calling it. Those are
   * React state setters: they don't apply until the next render, so `next()`
   * reading them inline would decide whether to show the confirm screen from the
   * PREVIOUS description every time. On the no-op path (empty text, or text we've
   * already read) it hands back the current values, which is what makes stepping
   * back to the description and forward again land on the same screen.
   */
  const runDetect = (): { tags: string[]; services: string[] } => {
    const text = form.jobDescription.trim();
    if (!text || text === detectedFor) return { tags, services: selectedServices };
    const d = detectFromText(text);
    setDetectedFor(text);
    setTags(d.tags);
    const services = selectedServices.length ? selectedServices : d.services;
    if (d.services.length) setSelectedServices(prev => prev.length ? prev : d.services);
    return { tags: d.tags, services };
  };

  // What the contractor actually reads. The answers and tags are folded into the
  // description text itself so pros see them today without a schema change; the
  // structured copies also ride along in signup metadata for later use.
  /**
   * One request's description text. `withExtras` decides whether the answer
   * summary and the tag list ride along — on a split they belong to exactly ONE
   * part, because they were answered about the primary service and repeating
   * them on a masonry job that never asked them would be noise a contractor
   * prices against.
   */
  const composedPart = (text: string, withExtras: boolean) => {
    const parts = [text.trim()];
    if (withExtras) {
      const sum = answerSummary(primaryService, answers);
      if (sum) parts.push(sum);
      if (tags.length) parts.push("Details: " + tags.join(", "));
    }
    return parts.join("\n\n");
  };

  const composedDescription = () => composedPart(form.jobDescription, true);

  const validate = () => {
    const errs: Record<string,string> = {};
    // The step-keyed gates below name STABLE IDS, not positions — S_CONFIRM is
    // skipped whenever the keyword map already read a trade, and renumbering on
    // that path would mean each of these blocks no longer names one screen.
    // The per-trade follow-ups have nothing required (every one is skippable),
    // so they carry no gate of their own; they now sit at the top of S_DETAILS.
    if (step === S_DESCRIBE) {
      if (form.jobDescription.trim().length < 10) errs.jobDescription = "Tell us a little more — at least 10 characters";
      // Email is checked on BOTH this screen and S_ACCOUNT, deliberately.
      // Asking for it here is what makes the rest of the form recoverable, but
      // the field stays editable at the end — a password manager fills it, and
      // it is the last chance to fix a typo — so the later gate is what
      // actually stands between a typed address and signUp(). Dropping the
      // S_ACCOUNT check because "it was already validated" would let an address
      // edited to nonsense on the final screen through. Same rule as the payout
      // guards: a second check may be stricter, never looser.
      { const ev = validateEmail(form.email); if (!ev.ok) errs.email = ev.error!; }
      // APPROXIMATE LOCATION ONLY, and it is asked FIRST — with the description —
      // because it is what decides which pros ever see the job at all. Everything
      // after this screen is refinement; a request with no readable area is
      // dispatched to nobody in particular no matter how good the rest of it is.
      //
      // The street address is not asked for here and is not needed until a pro
      // has been chosen — the client confirms it once, on the dashboard,
      // immediately before the deposit. Both parts are required because
      // `mask_location()` needs a postal code AND a zone token, and
      // `list_open_jobs()` reads the zone token out of the raw location to rank
      // in-zone jobs. A missing zone throws no error and shows no empty state;
      // it just quietly makes every new request out-of-zone for everyone.
      if (!form.postalCode.trim()) errs.location = "Enter your postal code";
      else if (!isPostalCode(form.postalCode)) errs.location = "Enter a valid postal code (e.g. T2P 1J9)";
      else if (!form.area.trim()) errs.location = "Pick the area you're in";
    }
    if (step === S_CONFIRM) {
      if (selectedServices.length === 0) errs.serviceNeeded = "Please select at least one service";
    }
    // S_PHOTO carries no gate. The photo is optional by policy — it is nudged
    // once in next() and never blocked — so a validate() branch for it would
    // have nothing to say.
    if (step === S_DETAILS) {
      if (!form.preferredSchedule) errs.preferredSchedule = "Please select a schedule";
      // No budget branch: as of 2026-09-11 the client types no money figure on
      // this form, so there is nothing here that can be wrong. BudgetPicker is
      // read-only.
    }
    if (step === S_ACCOUNT) {
      { const ev = validateEmail(form.email); if (!ev.ok) errs.email = ev.error!; }
      { const pv = validatePhone(form.phone, true); if (!pv.ok) errs.phone = pv.error!; }
      if (form.password.length < 8) errs.password = "Minimum 8 characters";
      else if (pwBreached) errs.password = "This password has appeared in public data breaches. Please choose a different one.";
    }
    setErrors(errs);
    // On a long step the errored field can sit below the fold — scroll it into view.
    // Order follows what's ON SCREEN, not the shape of the form object: email
    // now renders directly under the description on S_DESCRIBE. (Cross-step
    // ordering is moot — only one step's errors ever exist at a time — but a
    // reader shouldn't have to work that out to trust the array.)
    const order = ["jobDescription","email","serviceNeeded","location","preferredSchedule","phone","password"];
    const first = order.find(k => errs[k]);
    if (first) setTimeout(() => { document.getElementById("co-err-" + first)?.scrollIntoView({ behavior: "smooth", block: "center" }); }, 60);
    return Object.keys(errs).length === 0;
  };

  const next = () => {
    if (!validate()) return;

    /**
     * The photo nudge — a nudge, NOT a gate.
     *
     * A photo is the single biggest difference between an estimate a pro can
     * stand behind and a guess they'll want to revise on site, so leaving
     * without one is worth interrupting once. It is interrupted exactly once:
     * the flag is set on the first press and the second press goes through, so
     * someone who genuinely can't photograph the problem — it's in a crawlspace,
     * it's intermittent, they're posting from a desk at work — is never stuck.
     *
     * It runs AFTER validate() on purpose. A real error is always the one that
     * matters and should never compete with an advisory for the same scroll
     * position — that ordering has to hold even though S_PHOTO currently has
     * nothing to validate, because the next person to add a field here will not
     * think to re-check it.
     *
     * ⚠️ It is keyed to S_PHOTO, the screen the uploader is ON. It used to be
     * keyed to S_DESCRIBE, where the uploader used to live. A nudge keyed to the
     * wrong screen doesn't error — it pulses an element that isn't in the DOM
     * and swallows one press of Next, which reads as a button that did nothing.
     */
    if (step === S_PHOTO && !photoFile && !photoNudged.current) {
      photoNudged.current = true;
      setPhotoPulse(true);
      setTimeout(() => {
        document.getElementById("co-photo")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 60);
      // Matches the 1.5s x 3 animation, so the outline clears itself rather than
      // sitting on the field for the rest of the session.
      setTimeout(() => setPhotoPulse(false), 4500);
      return;
    }

    /**
     * The confirm screen is CONDITIONAL, and this is where that is decided.
     *
     * Reading the description is the only thing that can answer "do we already
     * know what trade this is?", so the answer is only available on the way out
     * of the description screen. When the keyword map found both a trade and
     * some descriptive tags there is nothing left to confirm, and showing a
     * screen whose entire content is "yes, that's right" is a step that only
     * ever collects a tap. When it found nothing, that screen is the one place
     * the client can say what the job actually is, so it is not optional.
     *
     * The decision is RECORDED in `confirmShown` rather than recomputed, because
     * by the time Back is pressed the client has picked a service on screen 2 —
     * at which point re-asking "did detection find a trade?" answers yes for
     * everyone, and Back would skip the screen they just filled in.
     *
     * `runDetect()` is used by its RETURN value, never by reading `tags` /
     * `selectedServices` straight afterwards: those are React state setters and
     * do not apply until the next render, so reading them here would decide the
     * path from the PREVIOUS description every time.
     */
    if (step === S_DESCRIBE) {
      const d = runDetect();
      const needConfirm = d.services.length === 0 || d.tags.length === 0;
      setConfirmShown(needConfirm);
      // The skip target is the screen that FOLLOWS S_CONFIRM on the visible
      // path, which is S_PHOTO — not S_DETAILS. Written as a literal because
      // this branch is the one place the path is jumped rather than walked.
      setStep(needConfirm ? S_CONFIRM : S_PHOTO);
      window.scrollTo(0,0);
      return;
    }

    const i = visiblePath.indexOf(step);
    setStep(visiblePath[Math.min(visiblePath.length - 1, i + 1)]);
    window.scrollTo(0,0);
  };
  /** Walks the SAME derived path forward and back, so a skipped screen stays skipped in both directions. */
  const back = () => {
    const i = visiblePath.indexOf(step);
    if (i <= 0) { setLocation("/"); return; }
    setStep(visiblePath[i - 1]);
    window.scrollTo(0,0);
  };

  /**
   * `split` is how the dialog answers:
   *   undefined   — first press, so run the detector and maybe ask
   *   "one"       — asked and answered "keep it as one job"
   *   SplitPart[] — asked and answered "post these separately"
   *
   * ⚠️ The call site MUST be `onClick={() => handleSubmit()}`. React passes the
   * click event as the first argument to a bare `onClick={handleSubmit}`, which
   * arrives here as a truthy non-array `split` and silently skips the detector
   * on every press, with nothing thrown.
   */
  const handleSubmit = async (split?: SplitPart[] | "one") => {
    if (!validate()) return;
    if (!agreedToTerms) { setSubmitError("Please agree to the User Agreement and Privacy Policy to continue."); window.scrollTo(0,0); return; }
    setLoading(true); setSubmitError("");
    setSplitSuggestion(null);
    // Name isn't collected any more — derive it from the email address.
    const derivedName = namesFromEmail(form.email);
    try {
      /**
       * Does this one description actually describe two or more unrelated
       * trades? Ask before anything is created, because a request is DISPATCHED
       * ON INSERT and `dispatched_to` is a permanent "already told them" list —
       * so the wrong pros cannot be un-told afterwards. On the signup path the
       * insert happens inside `handle_new_user()`, which is why an accepted
       * split travels as `split_jobs` in the signup metadata rather than as a
       * second insert from here: a follow-up insert that fails (offline, tab
       * closed, or the email-confirm path where there is no session at all)
       * would lose the client's second job silently.
       *
       * Placed BEFORE signUp() for the same reason NewRequest places it before
       * the photo upload: this branch round-trips through the dialog and
       * re-enters handleSubmit, and everything above it must be idempotent.
       * Creating the auth user twice is not.
       *
       * WHY `form.jobDescription` AND NOT composedDescription(): the composed
       * text has the answer summary and tag list appended, which are OUR
       * generated prose. Segmenting that would cut on our own formatting rather
       * than on the client's own list markers.
       *
       * FAILS OPEN, like the detector itself — detectJobSplit() never throws and
       * returns null for every ambiguous case, and null means post unsplit.
       */
      if (split === undefined) {
        const suggestion = await detectJobSplit(form.jobDescription);
        if (suggestion && suggestion.length >= 2) {
          setSplitSuggestion(suggestion);
          setLoading(false);
          return;
        }
      }
      const splitParts = Array.isArray(split) ? split : null;
      // Pass the whole request as signup metadata so a DB trigger creates the
      // profile + client_request even when email confirmation is on (no session
      // is returned until the email is verified).
      const metadata: Record<string, any> = {
        role: "client",
        first_name: derivedName.first, last_name: derivedName.last, phone: form.phone,
        service_needed: selectedServices.join(", "),
        // The client states no budget at all any more (see BudgetPicker).
        //
        // Both of these are sent as the explicit "they said nothing" shape
        // rather than omitted, so the DB trigger keeps writing the columns it
        // has always written. `budget_flexible` is FALSE on purpose: `true`
        // renders to a contractor as "the client told us they're flexible",
        // which they never did — telling a pro something the client didn't say
        // is the quiet misinformation that gets priced into a bid.
        budget_flexible: false,
        // budget_min is OURS — the platform starting price for the chosen
        // services. It describes the work rather than a preference of theirs,
        // and it is the floor `targetBid()` refuses to suggest beneath.
        budget_min: budgetFloor == null ? "" : String(budgetFloor),
        budget_max: "",
        preferred_schedule: form.preferredSchedule,
        // `client_requests.location` now holds an APPROXIMATE location — the
        // shape "T3A 1B2 · NW Calgary", which is precisely what mask_location()
        // maps to itself, and which still carries the zone token list_open_jobs()
        // reads to rank in-zone jobs. The street address is collected later, on
        // the dashboard, once a pro has actually been chosen.
        location: formatApproxLocation(form.postalCode, form.area),
        postal_code: normalizePostal(form.postalCode),
        // The description a pro reads already has the answers + tags folded in, so
        // this works today with no schema change. The structured copies ride along
        // separately for a later migration that wants them as real columns.
        job_description: composedDescription(),
        job_tags: tags,
        job_answers: answers,
        client_type: clientType,
        business_name: clientType === "business" ? form.businessName : "",
        business_type: clientType === "business" ? form.businessType : "",
        locations: clientType === "business" ? form.locations : "",
        recurring: recurring || form.preferredSchedule === "Recurring",
        recurring_frequency: recurringFrequency,
        recurring_interval_km: recurringFrequency === "per_km" && recurringKm ? String(parseInt(recurringKm, 10) || "") : "",
        recurring_prepay_pref: String(prepayPref || 0),
        recurring_start_date: recurringStartDate,
        recurring_end_date: recurringEndDate,
        recurring_dates: recurringDates,
        billing_preference: clientType === "business" ? form.billingPreference : "",
      };
      /**
       * An accepted split. `handle_new_user()` writes ONE `client_requests` row
       * per element instead of its usual single row, in one statement, so all N
       * land atomically.
       *
       * The trigger validates this before trusting it (2–4 parts, every part
       * must name a service and carry words, `budget_min` regex-checked because
       * signup metadata is user-controlled and a bad ::numeric cast inside the
       * signup transaction is an unauthenticated way to break signup) and falls
       * back to the single combined row on ANY problem. So the keys above are
       * still sent in full and still describe the whole job — they are what the
       * client gets if the split is refused, which must never be nothing.
       *
       * The answer summary and tag list ride on EXACTLY ONE part: they were
       * answered about the primary service, and repeating them on a masonry job
       * that never asked them is noise a pro prices against. That part is the
       * one that DETECTED `primaryService`, not part 1 — this used to be
       * `i === 0`, so a client whose answers were about the second part had them
       * folded onto the first part's description and the pro pricing the trade
       * they belong to never saw them. NewRequest.tsx had the right version;
       * this is the same `extrasOn` computation.
       *
       * `budget_min` is per-part, from the price book for that part's own trade
       * — a shared floor would quote the TV job's starting price on the pathway.
       */
      if (splitParts && splitParts.length >= 2) {
        // findIndex returns -1 when no part detected the service the client
        // picked by hand; the answers then ride on part 1 rather than vanish.
        const extrasOn = Math.max(0, splitParts.findIndex(p => p.service === primaryService));
        metadata.split_jobs = splitParts.map((p, i) => {
          const floor = floorFor(p.service, pricing);
          return {
            service_needed: p.service,
            job_description: composedPart(p.description, i === extrasOn),
            budget_min: floor == null ? "" : String(floor),
          };
        });
      }
      // Block duplicate accounts: an email or phone already in use can't sign up again
      // (client or contractor). Pre-flight check; DB triggers are the hard backstop.
      try {
        const { data: avail } = await supabase.rpc("check_signup_availability", { p_email: form.email, p_phone: form.phone });
        if ((avail as any)?.email_taken) { setSubmitError("An account with this email already exists. Please sign in instead."); window.scrollTo(0,0); setLoading(false); return; }
        if ((avail as any)?.phone_taken) { setSubmitError("An account with this phone number already exists. Please sign in, or use a different number."); window.scrollTo(0,0); setLoading(false); return; }
      } catch (e) { console.warn("[ff] check_signup_availability failed", e); }
      const { data: authData, error: authErr } = await supabase.auth.signUp({
        email: form.email,
        password: form.password,
        options: { data: metadata, emailRedirectTo: `${window.location.origin}/auth/callback?role=client` },
      });
      if (authErr) throw authErr;
      if (!authData.user) throw new Error("Account creation failed.");
      // Email-confirmation mode returns a fake "success" (no identities) when the
      // email already exists. Treat that as a duplicate instead of a new signup.
      if (((authData.user.identities?.length) ?? 0) === 0) { setSubmitError("An account with this email already exists. Please sign in instead."); window.scrollTo(0,0); setLoading(false); return; }
      // Weekly-tips opt-in (CASL express consent — checkbox is never pre-checked).
      if (newsletterOptIn) {
        try { await supabase.rpc("newsletter_subscribe", { p_email: form.email, p_audience: "client", p_name: derivedName.first, p_source: "signup_checkbox" }); } catch (e) { console.warn("[ff] newsletter_subscribe failed", e); }
      }
      const userId = authData.user.id;
      // A TYPED code has to survive the email-confirmation detour. There is no
      // session yet, so apply_referral_code (keyed on auth.uid()) can't run — and
      // AuthCallback, which runs it after they click the link, only ever reads
      // localStorage. Without this line a code entered by hand is silently lost
      // for exactly the people who take the long way round.
      stashReferralCode(form.referralCode);
      // Same detour, same problem: `agreedToTerms` was validated above and would
      // otherwise be thrown away, and `accept_terms()` needs a session that may
      // not exist for another few minutes. Stash it either way — the session
      // branch below redeems it immediately, AuthCallback redeems it after the
      // email link. See src/lib/terms.ts.
      stashTermsConsent("signup-client");
      // No session => email confirmation required. The trigger saved their
      // request already; show the verify screen.
      // The request row exists now (the signup trigger wrote it), so the draft is
      // no longer a half-finished request — it's a duplicate waiting to happen.
      // Cleared at BOTH terminal points, and only after the state flag that
      // disables autosave, so a pending debounce timer can't write it back.
      if (!authData.session) { trackEvent("sign_up", { method: "client" }); trackEvent("post_job"); requestGoogleReview("signup"); requestGoogleReview("job_posted"); setVerifyEmail(true); clearDraft(ONBOARDING_DRAFT_KEY); window.scrollTo(0,0); setLoading(false); return; }

      // Session exists, so the acceptance can be recorded right now. Fire and
      // forget: a welcome-email-shaped rule applies — this must never be worth
      // an account, and if it fails they meet the blocking gate at their first
      // consequential action. `redeem` clears the stash only on success.
      redeemStashedTermsConsent().catch(() => { /* retried by AuthCallback / covered by the gate */ });

      // Session exists: attach the optional photo to the request the trigger made.
      //
      // This was the ONE image upload on the platform that never went through
      // compressImage — every other call site did. A request photo off a modern
      // phone is several megabytes, and it is the first thing a contractor loads
      // when deciding whether to quote.
      //
      // The extension comes off the RETURNED file, not the picked one, and the
      // returned type is passed as contentType: compressImage outputs WebP, so
      // reading the original name here would write a `.jpg` path holding WebP
      // bytes. Every failure path inside compressImage returns the ORIGINAL
      // file, so this can't lose a photo — at worst it uploads the big one.
      if (photoFile) {
        const small = await compressImage(photoFile, "photo");
        const ext = (small.name.split(".").pop() || "jpg").toLowerCase();
        const path = userId + "/" + crypto.randomUUID() + "." + ext;
        const up = await supabase.storage.from("problem-photos").upload(path, small, { upsert: false, contentType: small.type || undefined });
        if (!up.error) {
          // Safety scan. It runs AFTER the upload because the scanner reads the
          // object out of storage, and it fails open — anything other than a
          // real "reject" attaches the photo as normal. A rejected photo is
          // simply never linked to the request, so no contractor is shown it;
          // the object itself stays where only its uploader and an admin can
          // reach it, because deleting it needs the Storage API from a
          // service-role function and a moderation call is not worth a second
          // network hop on the signup path.
          const scan = await scanImage("problem-photos", path);
          if (shouldBlock(scan)) {
            setPhotoReject(rejectMessage(scan));
          } else {
            // ⚠️ Attaches to EVERY request this brand-new account has, not "the
            // newest one". A split writes N rows in a single statement, so they
            // share a `created_at` and `order(created_at).limit(1)` picks one of
            // them arbitrarily — the photo would land on whichever row Postgres
            // happened to return first. This account was created seconds ago and
            // has no other requests, so "all of them" is exactly "the ones just
            // made", and it is byte-equivalent to the old behaviour for the
            // single-row case. The `is null` filter keeps it idempotent.
            //
            // The same photo on both parts is the right answer anyway: the
            // client took one picture of one problem, and the pro reading the
            // masonry half has as much use for it as the pro reading the TV
            // half. NewRequest reaches the same place from the other direction —
            // `photo_path` sits in the shared `base` object there.
            await supabase.from("client_requests").update({ photo_path: path }).eq("user_id", userId).is("photo_path", null);
          }
        } else {
          setPhotoWarn(true); // surface on the success screen instead of failing silently
        }
      }
      // Apply the referral code now that the client has an active session. The
      // TYPED code wins over the stashed one: if they arrived on a ?ref= link but
      // then deliberately typed a different code, the one they typed is the one
      // they meant. A bad code must never block a signup — applyReferralAtSignup
      // cannot throw, and a refusal is now STASHED rather than discarded, so the
      // dashboard prints it directly above the box that retries it.
      await applyReferralAtSignup(form.referralCode || stashedReferralCode());
      trackEvent("sign_up", { method: "client" }); trackEvent("post_job"); requestGoogleReview("signup"); requestGoogleReview("job_posted");
      try { const { data: refData } = await supabase.rpc("get_my_referral"); const rc = Array.isArray(refData) ? (refData as { code?: string }[])[0]?.code : (refData as { code?: string } | null)?.code; if (rc) setReferral({ code: rc }); } catch (e) { console.warn("[ff] get_my_referral failed", e); }
      setSuccess(true); clearDraft(ONBOARDING_DRAFT_KEY); window.scrollTo(0,0);
    } catch (err: any) {
      setSubmitError(err.message?.includes("already registered") ? "An account with this email already exists. Please sign in instead." : err.message ?? "Something went wrong.");
    } finally { setLoading(false); }
  };

  const copyReferral = async () => {
    const code = referral?.code;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(`Get your first Freddy Fix It service fee waived with my code ${code}: https://freddyfixit.ca/?ref=${code}`);
      setRefCopied(true); setTimeout(() => setRefCopied(false), 2000);
    } catch { /* clipboard blocked by the browser; nothing to undo */ }
  };

  const inp = { width:"100%", padding:".75rem 1rem", background:"rgba(var(--ff-fg), .06)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .1)", borderRadius:"8px", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".95rem", boxSizing:"border-box" as const };
  const s = {
    wrap: { minHeight:"100vh", background:"var(--ff-bg)", backgroundImage:"linear-gradient(rgba(var(--ff-bg-rgb), 0.90), rgba(var(--ff-bg-rgb), 0.95)), radial-gradient(ellipse 50% 32% at 18% -4%, rgba(var(--ff-accent-rgb), 0.30) 0%, transparent 68%), radial-gradient(ellipse 55% 36% at 84% -8%, rgba(var(--ff-accent-rgb), 0.18) 0%, transparent 70%), repeating-linear-gradient(45deg, transparent 0 26px, rgba(var(--ff-fg), 0.022) 26px, rgba(var(--ff-fg), 0.022) 27px), repeating-linear-gradient(-45deg, transparent 0 26px, rgba(var(--ff-fg), 0.018) 26px, rgba(var(--ff-fg), 0.018) 27px), url(\"https://images.unsplash.com/photo-1750128973550-750f796f431b?auto=format&fit=crop&w=1600&q=65\")", backgroundSize:"auto, auto, auto, auto, auto, cover", backgroundPosition:"center, center, center, center, center, center", backgroundAttachment:"fixed", padding:"3rem 1rem 4rem", fontFamily:"'DM Sans',sans-serif", color:"var(--ff-text)" },
    inner: { maxWidth:"580px", margin:"0 auto" },
    card: { background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", borderRadius:"14px", padding:"2rem" },
    label: { display:"block", fontSize:".78rem", textTransform:"uppercase" as const, letterSpacing:".1em", color:"rgba(var(--ff-muted), .6)", marginBottom:".6rem" },
    err: { fontSize:".78rem", color:"var(--ff-danger)", marginTop:".35rem" },
    svcBtn: { display:"flex", alignItems:"center", gap:".65rem", padding:".9rem 1rem", background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", borderRadius:"10px", color:"rgba(var(--ff-muted), .8)", fontFamily:"inherit", fontSize:".88rem", cursor:"pointer", textAlign:"left" as const, width:"100%" },
    svcBtnSel: { background:"rgba(var(--ff-accent-rgb), .12)", borderColor:"rgba(var(--ff-accent-rgb), .5)", color:"var(--ff-text)" },
    schedBtn: { display:"flex", alignItems:"center", gap:"1rem", padding:"1rem 1.2rem", background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", borderRadius:"10px", color:"rgba(var(--ff-muted), .8)", fontFamily:"inherit", cursor:"pointer", textAlign:"left" as const, width:"100%", marginBottom:".75rem" },
    schedBtnSel: { background:"rgba(var(--ff-accent-rgb), .12)", borderColor:"rgba(var(--ff-accent-rgb), .5)", color:"var(--ff-text)" },
    navBtn: { flex:1, padding:".85rem 1.5rem", borderRadius:"8px", fontFamily:"inherit", fontSize:".9rem", fontWeight:500, cursor:"pointer", border:"none", display:"flex", alignItems:"center", justifyContent:"center", gap:".4rem" },
  };

  if (mode === "loading") return (
    <>
      <style>{`@keyframes ff-spin{to{transform:rotate(360deg)}}`}</style>
      <div style={{ minHeight:"100vh", background:"var(--ff-bg)", display:"flex", alignItems:"center", justifyContent:"center" }}>
        <Ic name="refresh" size={40} color="var(--ff-c10)" style={{ animation:"ff-spin .8s linear infinite" }} />
      </div>
    </>
  );
  if (mode === "stalled") return (
    <DeadEnd msg="We couldn't check whether you're signed in. Nothing is wrong with your account — refresh the page and you can carry on." />
  );
  if (mode === "new") return <NewRequest />;

  if (verifyEmail) return (
    <div style={s.wrap}>
      <link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:wght@300;400;500&display=swap" rel="stylesheet" />
      <div style={{ ...s.inner, textAlign:"center", paddingTop:"4rem" }}>
        <div style={{ width:"72px", height:"72px", background:"rgba(var(--ff-accent-rgb), .15)", border:"2px solid rgba(var(--ff-accent-rgb), .4)", borderRadius:"50%", display:"flex", alignItems:"center", justifyContent:"center", margin:"0 auto 2rem" }}>
          <Ic name="mail" size={32} color="var(--ff-c10)" />
        </div>
        {/* The headline names the BLOCKER, not the mailbox (owner, 2026-12-22).
            "Check Your Email" describes an errand; it does not say that nothing
            else works until it is done, and the two paragraphs under it buried
            that in prose. "Almost done" is the reassurance and the one sentence
            under it is the whole instruction. The detail those paragraphs
            carried — which address we sent to, that the request is already
            posted — is now a tile each in NextSteps rather than a second and
            third block of text. */}
        <h1 style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"2.8rem", letterSpacing:".06em", marginBottom:".5rem" }}>Almost <span style={{ color:"var(--ff-c10)" }}>Done!</span></h1>
        <p style={{ color:"rgba(var(--ff-muted), .7)", marginBottom:"var(--ff-s6)", lineHeight:1.6 }}>Confirm your email before you can access your quotes.{photoFile ? " Once you have, you can add your photo from your dashboard." : ""}</p>
        <NextSteps email={form.email} signedIn={false} />
        <button style={{ ...s.navBtn, background:"var(--ff-c10)", color:"#fff", maxWidth:"260px", margin:"0 auto" }} onClick={() => setLocation("/login")}>Go to Sign In →</button>
      </div>
    </div>
  );

  if (success) return (
    <div style={s.wrap}>
      <link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:wght@300;400;500&display=swap" rel="stylesheet" />
      <div style={{ ...s.inner, textAlign:"center", paddingTop:"4rem" }}>
        {/* `color` on the WRAPPER, currentColor through the attribute — the pattern
            CLAUDE.md names. The ring's two rgba()s were already tokens, so the tick
            inside it was the only part of this badge still painting the dark-mode
            orange on the light-mode ground. */}
        <div style={{ width:"72px", height:"72px", background:"rgba(var(--ff-accent-rgb), .15)", border:"2px solid rgba(var(--ff-accent-rgb), .4)", borderRadius:"50%", display:"flex", alignItems:"center", justifyContent:"center", margin:"0 auto 2rem", color:"var(--ff-c10)" }}>
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </div>
        <h1 style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"3rem", letterSpacing:".06em", marginBottom:".5rem" }}>Request <span style={{ color:"var(--ff-c10)" }}>Received!</span></h1>
        <p style={{ color:"rgba(var(--ff-muted), .65)", marginBottom:"2rem" }}>We'll be in touch within a few hours.</p>
        {photoWarn && (
          <p style={{ background:"rgba(var(--ff-accent-rgb), .1)", border:"1px solid rgba(var(--ff-accent-rgb), .45)", borderRadius:"10px", padding:".85rem 1rem", color:"var(--ff-text)", fontSize:".88rem", lineHeight:1.55, marginBottom:"2rem", textAlign:"left" }}>
            Heads up — your photo didn't upload. Your request went through fine; you can add the photo again from your dashboard.
          </p>
        )}
        {/* The request itself always goes through. A rejected photo is a photo
            problem, not a posting problem, and saying so is what keeps someone
            from assuming the whole thing failed. */}
        {photoReject && (
          <p style={{ background:"rgba(239,68,68,.1)", border:"1px solid rgba(239,68,68,.35)", borderRadius:"10px", padding:".85rem 1rem", color:"var(--ff-text)", fontSize:".88rem", lineHeight:1.55, marginBottom:"2rem", textAlign:"left" }}>
            {photoReject} Your request was posted without it — you can add a different photo from your dashboard.
          </p>
        )}
        {/* Sits AFTER the two photo notices and BEFORE the referral card on
            purpose. A photo that didn't upload is something that just went
            wrong and has to be read first; the referral card is an ask, and an
            ask never goes above the instructions. */}
        <NextSteps email={form.email} signedIn={true} />
        {referral?.code && (
          <div style={{ background:"linear-gradient(135deg, rgba(var(--ff-accent-rgb), .10), rgba(var(--ff-fg),.03))", border:"1px solid rgba(var(--ff-accent-rgb), .28)", borderRadius:"12px", padding:"1.25rem", marginBottom:"2rem", textAlign:"left" }}>
            <div style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.3rem", letterSpacing:".04em", marginBottom:".35rem" }}>Invite a friend, they save</div>
            <div style={{ fontSize:".84rem", color:"rgba(var(--ff-muted), .7)", lineHeight:1.5, marginBottom: "var(--ff-s4)" }}>Friends who join with your code get the <strong>3% service fee waived on their first job</strong>.</div>
            <div style={{ display:"flex", gap:".6rem", alignItems:"center", flexWrap:"wrap" as const }}>
              <div style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.6rem", letterSpacing:".12em", color:"var(--ff-c10)", border:"1px dashed rgba(var(--ff-accent-rgb), .5)", borderRadius:"10px", padding:".3rem .85rem" }}>{referral.code}</div>
              <button style={{ ...s.navBtn, fontSize:".82rem", padding:".55rem 1rem", ...(refCopied ? { color:"#22c55e", borderColor:"rgba(34,197,94,.4)", background:"rgba(34,197,94,.1)" } : { background:"rgba(var(--ff-fg), .06)", color:"var(--ff-text)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)" }) }} onClick={copyReferral}>{refCopied ? "Copied ✓" : "Copy invite link"}</button>
            </div>
          </div>
        )}
        <div style={{ display:"flex", gap:".75rem", justifyContent:"center" }}>
          <button style={{ ...s.navBtn, background:"rgba(var(--ff-fg), .06)", color:"rgba(var(--ff-muted), .8)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .1)" }} onClick={() => setLocation("/")}>← Home</button>
          <button style={{ ...s.navBtn, background:"var(--ff-c10)", color:"#fff" }} onClick={() => setLocation("/client-dashboard")}>My Dashboard →</button>
        </div>
      </div>
    </div>
  );

  // Waitlist / paused mode — capture interest instead of creating an account and
  // a job request no contractor is allowed to act on yet. The DB trigger
  // `enforce_platform_pause` is the real gate; this is the humane version of it.
  // Anything the visitor already typed is carried into the waitlist form so they
  // don't start over. Placed AFTER the verifyEmail/success returns so someone who
  // signed up moments before the owner flipped the switch still sees their
  // confirmation screen.
  if (platformReady && !acceptingRequests(platform.mode)) return (
    <div style={s.wrap}>
      <link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:wght@300;400;500&display=swap" rel="stylesheet" />
      <div style={{ ...s.inner, paddingTop:"2.5rem" }}>
        <button onClick={() => setLocation("/")} style={{ background:"none", border:"none", cursor:"pointer", color:"rgba(var(--ff-muted), .5)", fontFamily:"inherit", fontSize:".82rem", textTransform:"uppercase", letterSpacing:".08em", padding:0, marginBottom:"1.5rem", display:"block" }}>
          ← Home
        </button>
        <WaitlistForm
          initialService={selectedServices[0] || ""}
          initialDescription={form.jobDescription}
          initialEmail={form.email}
          source="client_onboarding"
        />
        <p style={{ textAlign:"center", fontSize:".82rem", color:"rgba(var(--ff-muted), .6)", lineHeight:1.6, margin:"1.5rem auto 0", maxWidth:"460px" }}>
          Are you a contractor? We're still onboarding pros while we rebuild —{" "}
          <a href="/contractor-onboarding" style={{ color:"var(--ff-c10)", textDecoration:"none", fontWeight:600 }}>join Freddy's team →</a>
        </p>
      </div>
    </div>
  );

  return (
    <div style={s.wrap}>
      <link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=DM+Sans:wght@300;400;500&display=swap" rel="stylesheet" />
      {/* .ff-pulse exists in both dashboards, but scoped to `.ffdash` — this page
          is outside it, so it carries its own copy. Same 1.5s x 3 timing and the
          same static tint under prefers-reduced-motion, so the highlight means
          the same thing wherever a person meets it. */}
      <style>{"@keyframes ff-co-pulse{0%{box-shadow:0 0 0 0 rgba(var(--ff-accent-rgb), .55)}70%{box-shadow:0 0 0 12px rgba(var(--ff-accent-rgb), 0)}100%{box-shadow:0 0 0 0 rgba(var(--ff-accent-rgb), 0)}}"
        + " .ff-photo-pulse{outline:2px solid rgba(var(--ff-accent-rgb), .75); outline-offset:6px; border-radius:12px; animation:ff-co-pulse 1.5s ease-out 3}"
        + " @media (prefers-reduced-motion: reduce){.ff-photo-pulse{animation:none; background:rgba(var(--ff-accent-rgb), .12)}}"}</style>
      <div style={s.inner}>
        <button onClick={back} style={{ background:"none", border:"none", cursor:"pointer", color:"rgba(var(--ff-muted), .5)", fontFamily:"inherit", fontSize:".82rem", textTransform:"uppercase", letterSpacing:".08em", padding:0, marginBottom:"2rem", display:"block" }}>
          {step === S_DESCRIBE ? "← Home" : "← Back"}
        </button>
        {/* OnboardingProgress counts POSITIONS — it fills circles 1..step and
            announces "Step N of M" — so it must be handed where we are on the
            path actually being walked, not the stable id. Passing the id with a
            fixed total would leave a visible hole in the bar and announce a
            count the client can't reach on a run that skipped the confirm screen. */}
        <OnboardingProgress step={Math.max(1, visiblePath.indexOf(step) + 1)} total={visiblePath.length} />
        {/* The form has already filled itself in by the time this renders — it says
            so rather than asking. A "we found a draft, restore it?" prompt is a
            decision about something you can't see yet, put to someone who has just
            come back to finish a job. Same shape as the contractor onboarding
            banner on purpose; two recovery idioms on two signup forms is a thing
            only the person who built them would find consistent. */}
        {restored && (
          <div style={{ display:"flex", alignItems:"center", gap:".75rem", flexWrap:"wrap" as const, padding:".8rem 1rem", marginBottom:"1.25rem", borderRadius:"10px", background:"rgba(34,197,94,.1)", border:"1px solid rgba(34,197,94,.3)" }}>
            <Ic name="check" size={16} color="#22c55e" style={{ flexShrink:0 }} />
            <span style={{ fontSize:".88rem", color:"var(--ff-text)", flex:"1 1 auto", minWidth:0 }}>We saved your progress.</span>
            {/* Clear the stored copy, THEN reload. Resetting ~25 pieces of state by
                hand would be a second copy of the initial values that has to be kept
                in step with the first one forever, and the first thing anybody would
                forget is the newest field — leaving one stale answer on a form the
                client was told is blank. The draft is already gone by the time the
                page comes back, so the reload genuinely starts from nothing. */}
            <button type="button" onClick={() => { startOver(); window.location.reload(); }} style={{ background:"none", border:"none", padding:0, cursor:"pointer", fontFamily:"inherit", fontSize:".82rem", color:"rgba(var(--ff-muted), .75)", textDecoration:"underline", flexShrink:0 }}>
              Start over
            </button>
          </div>
        )}
        <h1 style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"2.8rem", letterSpacing:".06em", marginBottom:"2rem" }}>{STEP_TITLES[step-1]}</h1>

        {/* Live traction, first screen only — keyed on S_DESCRIBE for exactly
            the reason the video below is: `visiblePath` can be either of two
            paths, and a literal 1 would be the wrong screen on one of them.
            It sits above the video because the reassurance it offers is read in
            a glance where a 25-second video is a decision, and it renders
            nothing at all if the read fails — never zeros. See TrustNumbers.tsx
            for why that silence is the whole design. */}
        {step === S_DESCRIBE && <TrustNumbers side="client" />}

        {/* The walkthrough, on the first screen only. Someone who has already
            answered two screens' worth of questions has worked out how this
            goes; the video is for the moment before that, when the page is new
            and nothing has been committed to yet. It is keyed on the step ID
            rather than a position because `visiblePath` can be either of two
            paths and S_DESCRIBE is the first entry on both. */}
        {step === S_DESCRIBE && (
          <OnboardingVideo
            src="/onboarding-videos/freddy-client-onboarding.mp4"
            title="See how it works"
            seconds={25}
          />
        )}

        <div style={s.card}>
          {/* ── S_ACCOUNT · Account ─────────────────────────────────────── */}
          {/* NOTE: these blocks are NOT in step order — account renders first,
              then describe, confirm, details. Key off these banners, not position. */}
          {step === S_ACCOUNT && (
            <div>
              <OAuthButtons role="client" label="sign up in one tap with" />
              <p style={{ textAlign:"center", fontSize:".78rem", color:"rgba(var(--ff-muted), .4)", margin:"1.25rem 0" }}>or create your account with email</p>
              {/* Asked on step 1 and shown again HERE, still as a real,
                  editable input — deliberately not a read-only "confirm" row
                  with a Change link. A browser only offers to save a login when
                  it can see a visible username field beside the password field,
                  so hiding this one costs every client their saved credential.
                  It is prefilled, so for most people it is a glance, not a
                  retype; the helper line below says which of the two it is. */}
              <div style={{ marginBottom:"1.2rem" }}>
                <label style={s.label}>Email</label>
                <input autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} style={{ ...inp, borderColor: errors.email ? "rgba(239,68,68,.6)" : "rgba(var(--ff-fg), .1)" }} type="email" placeholder="alex@email.com" value={form.email} onChange={e => set("email",e.target.value)} />
                <p style={{ fontSize:".72rem", color:"rgba(var(--ff-muted), .55)", margin:".3rem 0 0", lineHeight:1.4 }}>
                  {form.email.trim()
                    ? "This is the address you gave us at the start — change it here if it’s wrong."
                    : "Your estimates and your sign-in confirmation both go here."}
                </p>
                {errors.email && <p id="co-err-email" style={s.err}>{errors.email}</p>}
              </div>
              <div style={{ marginBottom:"1.2rem" }}>
                <label style={s.label}>Phone <span style={{ opacity:.5, fontWeight:400 }}>(so we can text you when estimates arrive)</span></label>
                <input autoComplete="tel" style={{ ...inp, borderColor: errors.phone ? "rgba(239,68,68,.6)" : "rgba(var(--ff-fg), .1)" }} type="tel" placeholder="403-555-0100" value={form.phone} onChange={e => set("phone",fmtPhone(e.target.value))} />
                {errors.phone && <p id="co-err-phone" style={s.err}>{errors.phone}</p>}
              </div>
              <div style={{ marginBottom:"1.2rem" }}>
                <label style={s.label}>Password (for your account)</label>
                <PasswordField meter autoComplete="new-password" style={{ ...inp, borderColor: errors.password ? "rgba(239,68,68,.6)" : "rgba(var(--ff-fg), .1)" }} placeholder="Min 8 characters" value={form.password} onChange={v => set("password",v)} onBreachChange={setPwBreached} />
                <p style={{ fontSize:".72rem", color:"rgba(var(--ff-muted), .55)", margin:".3rem 0 0", lineHeight:1.4 }}>At least 8 characters. Length beats symbols &mdash; four random words is stronger than one word with punctuation.</p>
                {errors.password && <p id="co-err-password" style={s.err}>{errors.password}</p>}
              </div>
              <div style={{ marginBottom:"1.2rem" }}>
                <label style={s.label}>Referral code <span style={{ opacity:.5, fontWeight:400 }}>(optional)</span></label>
                <input
                  style={{ ...inp, letterSpacing:".08em" }}
                  type="text" placeholder="A friend's code"
                  autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={24}
                  value={form.referralCode}
                  onChange={e => set("referralCode", e.target.value.toUpperCase())}
                />
                <p style={{ fontSize:".72rem", color:"rgba(var(--ff-muted), .55)", margin:".3rem 0 0", lineHeight:1.4 }}>
                  Referred by someone? Enter their code and we&rsquo;ll waive the 3% service fee on your first job. Prefilled automatically if you arrived from an invite link.
                </p>
              </div>
              <div style={{ display:"flex", alignItems:"flex-start", gap:".75rem", margin:"1.5rem 0 .5rem", padding:"1rem", background:"rgba(var(--ff-fg), .03)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", borderRadius:"8px" }}>
                <input
                  type="checkbox"
                  id="agreeTerms"
                  checked={agreedToTerms}
                  onChange={e => { setAgreedToTerms(e.target.checked); if (e.target.checked) setSubmitError(""); }}
                  style={{ marginTop:"2px", accentColor:"var(--ff-c10)", width:"16px", height:"16px", flexShrink:0, cursor:"pointer" }}
                />
                <label htmlFor="agreeTerms" style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .7)", lineHeight:1.6, cursor:"pointer", fontWeight:300 }}>
                  I am 18 or older and I agree to Freddy Fix It&rsquo;s{" "}
                  <a href="/user-agreement" target="_blank" rel="noopener noreferrer" style={{ color:"var(--ff-c10)", textDecoration:"none" }}>User Agreement</a>
                  {" "}and{" "}
                  <a href="/privacy-policy" target="_blank" rel="noopener noreferrer" style={{ color:"var(--ff-c10)", textDecoration:"none" }}>Privacy Policy</a>.
                </label>
              </div>
              <div style={{ display:"flex", alignItems:"flex-start", gap:".75rem", margin:".5rem 0", padding:".85rem 1rem", background:"rgba(var(--ff-fg), .03)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", borderRadius:"8px" }}>
                <input
                  type="checkbox"
                  id="newsTips"
                  checked={newsletterOptIn}
                  onChange={e => setNewsletterOptIn(e.target.checked)}
                  style={{ marginTop:"2px", accentColor:"var(--ff-c10)", width:"16px", height:"16px", flexShrink:0, cursor:"pointer" }}
                />
                <label htmlFor="newsTips" style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .7)", lineHeight:1.6, cursor:"pointer", fontWeight:300 }}>
                  Email me practical Calgary home &amp; vehicle tips (about once a week — unsubscribe anytime).
                </label>
              </div>
              {submitError && <div style={{ background:"rgba(239,68,68,.1)", border:"1px solid rgba(239,68,68,.25)", borderRadius:"8px", padding:".75rem 1rem", fontSize:".83rem", color:"var(--ff-danger)", marginTop:"1rem" }}>{submitError}</div>}
            </div>
          )}

          {/* ── S_DESCRIBE · Describe ───────────────────────────────────── */}
          {step === S_DESCRIBE && (
            <div>
              <div style={{ marginBottom:"1.2rem" }}>
                <label style={s.label}>What needs fixing?</label>
                <textarea
                  style={{ ...inp, resize:"vertical", minHeight:"140px", borderColor: errors.jobDescription ? "rgba(239,68,68,.6)" : "rgba(var(--ff-fg), .1)" }}
                  placeholder="e.g. My kitchen tap has been dripping for a week and the cupboard underneath is damp."
                  value={form.jobDescription}
                  onChange={e => set("jobDescription", e.target.value)}
                />
                <VoiceDictate onAppend={(t) => set("jobDescription", (form.jobDescription.trim() ? form.jobDescription.trim() + " " : "") + t)} />
                <p style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .55)", marginTop:".4rem" }}>
                  No need to know the trade name — plain English is perfect. We'll work out who to send.
                </p>
                {errors.jobDescription && <p id="co-err-jobDescription" style={s.err}>{errors.jobDescription}</p>}
              </div>
              {/* EMAIL IS ASKED HERE, NOT ONLY AT THE END.
                  It is the one answer that makes everything after this screen
                  recoverable. Someone who describes their problem and then walks
                  away at the password field has told us what they need and given
                  us no way to say anything back — and this form has four screens
                  after this one, so that is a real share of the people who start.

                  It is still ASKED here rather than merely repeated at the end:
                  the field on S_ACCOUNT stays editable (the address a
                  password manager fills, and the last chance to fix a typo), so
                  validate() gates on email on BOTH screens. Stricter on the
                  later one, never looser — an address edited to nonsense on the
                  final screen must not sail into signUp because it passed here.

                  Two `co-err-email` nodes therefore exist in this file. That is
                  safe for the same reason the contractor job anchors are bare
                  ids: the two steps are mutually exclusive, so only one is ever
                  mounted.

                  ⚠️ Nothing is persisted server-side by typing here. An
                  abandoned form still leaves no trace anywhere — capturing
                  partial leads would be a schema change with CASL and
                  privacy-policy consequences, and it is not what this does.
                  Google one-tap on the final screen takes the address from
                  Google, so on that path what is typed here is simply unused. */}
              <div style={{ marginBottom:"1.2rem" }}>
                <label style={s.label}>Your email</label>
                <input
                  autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  style={{ ...inp, borderColor: errors.email ? "rgba(239,68,68,.6)" : "rgba(var(--ff-fg), .1)" }}
                  type="email" placeholder="alex@email.com"
                  value={form.email}
                  onChange={e => set("email", e.target.value)}
                />
                <p style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .55)", marginTop:".4rem", lineHeight:1.5 }}>
                  This is where your estimates land. You'll pick a password at the end &mdash; nothing is sent until then.
                </p>
                {errors.email && <p id="co-err-email" style={s.err}>{errors.email}</p>}
              </div>
              {/* WHEREABOUTS, NOT AN ADDRESS.
                  A street address is what a pro needs to turn up, and nobody is
                  turning up yet — the request goes out to several strangers, any
                  of whom might never be hired. So this screen asks only what the
                  matcher genuinely uses: a postal code and a quadrant. The full
                  address is confirmed once, on the dashboard, right before the
                  deposit, by which point exactly one pro is going to see it.

                  It sits on the FIRST screen, with the description, because
                  between them they are the whole of what dispatch needs: what
                  the job is and where it is. Everything after this point is
                  refinement, and a request that reaches the right pros with a
                  vague schedule beats a perfectly-specified one that reaches
                  nobody.

                  ONE QUESTION, NOT TWO. Both parts are load-bearing on the
                  server — mask_location() builds the pro-facing string from a
                  postal code AND a zone, and list_open_jobs() reads the zone out
                  of the raw text to rank in-zone jobs — but only one of them has
                  to be ASKED. The postal code carries the zone, so the area is
                  derived and shown back as a tag the client can correct, rather
                  than standing as a second question underneath a field that has
                  already answered it.

                  The chips did not go away; they demoted to a fallback. They
                  appear when the client taps "change", and automatically when we
                  don't recognise the FSA — because an unrecognised code suggests
                  nothing rather than guessing wrong, and a postal-code-only
                  string is exactly the silent out-of-zone failure calgaryAreas.ts
                  warns about. The area is never dropped, only derived. */}
              <div style={{ marginBottom:"1.2rem" }}>
                <label style={s.label}>Where's the job? <span style={{ color:"rgba(var(--ff-muted), .4)", textTransform:"none", letterSpacing:0 }}>(postal code &mdash; we'll ask for the address once you've picked a pro)</span></label>
                <input
                  autoComplete="postal-code" inputMode="text" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={7}
                  style={{ ...inp, borderColor: errors.location ? "rgba(239,68,68,.6)" : "rgba(var(--ff-fg), .1)", letterSpacing:".06em" }}
                  placeholder="e.g. T2P 1J9"
                  value={form.postalCode}
                  onChange={e => {
                    const v = e.target.value.toUpperCase();
                    set("postalCode", v);
                    // The postal code OWNS the area while the chips are hidden,
                    // including clearing it — retyping T2P over T3A has to move
                    // the tag with it, or the client is silently dispatched to
                    // the quadrant they just corrected away from. Once they've
                    // taken the chips over, their pick stands and typing stops
                    // touching it.
                    if (!areaOverride) set("area", areasFromPostal(v)[0] || "");
                  }}
                />
                {/* The derived tag. It prints the TOKEN that actually gets stored
                    ("NW Calgary", "Downtown"), not the chip label, so what the
                    client reads here is what the pro will read on the job. */}
                {!showAreaChips && derivedArea && (
                  <div style={{ display:"flex", alignItems:"center", gap:".6rem", flexWrap:"wrap" as const, marginTop:".6rem" }}>
                    <span style={{ display:"inline-flex", alignItems:"center", gap:".35rem", padding:".4rem .75rem", borderRadius:"999px", fontSize:".82rem", fontWeight:500,
                      background:"rgba(var(--ff-accent-rgb), .13)", border:"1px solid rgba(var(--ff-accent-rgb), .45)", color:"var(--ff-text)" }}>
                      {areaToken(derivedArea) || derivedArea}
                    </span>
                    <button type="button" onClick={() => setAreaOverride(true)}
                      style={{ background:"none", border:"none", padding:0, fontFamily:"inherit", fontSize:".8rem", cursor:"pointer", textDecoration:"underline", color:"rgba(var(--ff-muted), .7)" }}>
                      Not right? Pick the area
                    </button>
                  </div>
                )}
                {showAreaChips && (
                  <>
                    <p style={{ ...s.label, marginTop:"1rem", marginBottom:".5rem" }}>Which part of town?</p>
                    {!derivedArea && (
                      <p style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .6)", marginTop:"-.25rem", marginBottom:".55rem", lineHeight:1.5 }}>
                        We don't recognise that postal code, so pick the closest area — it's what decides which pros see your job.
                      </p>
                    )}
                    <div style={{ display:"flex", gap:".5rem", flexWrap:"wrap" as const }}>
                      {AREAS.map(a => {
                        const on = form.area === a;
                        return (
                          <button key={a} type="button" onClick={() => set("area", on ? "" : a)}
                            style={{ padding:".55rem .9rem", borderRadius:"999px", fontFamily:"inherit", fontSize:".85rem", fontWeight: on ? 500 : 400, cursor:"pointer",
                              background: on ? "rgba(var(--ff-accent-rgb), .15)" : "rgba(var(--ff-fg), .04)",
                              border: on ? "1px solid var(--ff-c10)" : "1px solid rgba(var(--ff-fg), .12)",
                              color: on ? "var(--ff-text)" : "rgba(var(--ff-muted), .8)" }}>
                            {a}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
                <p style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .55)", marginTop:".55rem", lineHeight:1.5 }}>
                  Pros bidding on your job see the area and postal code only. Your full address goes to the one pro you choose, and not before.
                </p>
                {errors.location && <p id="co-err-location" style={s.err}>{errors.location}</p>}
              </div>
            </div>
          )}

          {/* ── S_PHOTO · Photo ─────────────────────────────────────────
              Its own screen, second on the visible path. It used to be the
              bottom half of the describe screen, where it competed with the
              description for attention and was routinely scrolled past — and
              the nudge that exists to catch exactly that then had to fire on a
              screen the client thought they had already finished.

              ⚠️ It carries its own `submitError` render. The 10MB guard on the
              file input writes to `submitError`, and that state is rendered in
              only the branches that spell it out — leave it off and an
              oversized photo is rejected with the picker silently cleared and
              nothing anywhere saying why. */}
          {step === S_PHOTO && (
            <div>
              <div id="co-photo" className={photoPulse ? "ff-photo-pulse" : undefined} style={{ marginBottom:"1.2rem", scrollMarginTop:"5.5rem" }}>
                <label style={s.label}>
                  Photo of the Problem{" "}
                  {/* The asterisk appears only once they've been nudged. Marking a
                      genuinely optional field on first sight would be a lie about
                      what's required, and people learn very quickly to ignore an
                      asterisk that turns out not to mean anything. */}
                  {photoNudged.current && !photoFile
                    ? <span aria-hidden="true" style={{ color:"var(--ff-c10)", fontWeight:600 }}>*</span>
                    : <span style={{ opacity:.5, fontWeight:400 }}>(optional)</span>}
                </label>
                {/* One shared control — see PhotoPicker.tsx. It owns the size
                    guard, the cancelled-picker rule and the reject reset; this
                    screen owns the pulse wrapper, the asterisk and the advisory
                    below, because those are what differ between the two forms.
                    The picker already names the file it's holding, so the old
                    separate "Attached: …" line went with the old input. */}
                <PhotoPicker
                  id="co-photo-upload"
                  file={photoFile}
                  onPick={f => { setSubmitError(""); setPhotoFile(f); setPhotoPulse(false); }}
                  onError={setSubmitError}
                />
                <p style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .55)", marginTop:".5rem", textAlign:"center" }}>We shrink it for you before it's sent, so a photo straight off your phone is fine.</p>
                {/* The advisory. It stays on screen after the pulse ends — the
                    animation is what draws the eye, the words are what answer
                    "why does it matter?", and those are not the same job. */}
                {photoNudged.current && !photoFile && (
                  <div style={{ background:"rgba(var(--ff-accent-rgb), .08)", border:"1px solid rgba(var(--ff-accent-rgb), .28)", borderRadius:"8px", padding:".8rem 1rem", marginTop:".6rem", fontSize:".82rem", lineHeight:1.6, color:"rgba(var(--ff-muted), .85)" }}>
                    <strong style={{ color:"var(--ff-text)" }}>A photo gets you a real number, faster.</strong>{" "}
                    Pros price what they can see. With a photo you'll usually get firm estimates the same day; without one you're more likely to get a wide ballpark, questions before anyone will quote, or a pro who wants to come out and look first.
                    <div style={{ marginTop: "var(--ff-s2)", opacity:.8 }}>It's still optional — press Next again to carry on without one, and you can add a photo from your dashboard any time after you post.</div>
                  </div>
                )}
              </div>
              {submitError && <div style={{ background:"rgba(239,68,68,.1)", border:"1px solid rgba(239,68,68,.25)", borderRadius:"8px", padding:".75rem 1rem", fontSize:".83rem", color:"var(--ff-danger)", marginTop:"1rem" }}>{submitError}</div>}
            </div>
          )}

          {/* ── S_CONFIRM · Confirm ─────────────────────────────────────
              What we read out of the description, shown as chips the client can
              tap off. They always get the last word — nothing here is locked in.

              CONDITIONAL: only reached when the keyword map came up short (see
              next()). When it did find a trade there is nothing here to correct,
              so the screen is skipped rather than shown as a formality. The
              empty-detection copy below is therefore the COMMON case on this
              screen now, not the edge case it used to be. */}
          {step === S_CONFIRM && (
            <div>
              <p style={s.label}>The service we picked</p>
              {selectedServices.length > 0 ? (
                <div style={{ display:"flex", gap:".5rem", flexWrap:"wrap" as const, marginBottom:".75rem" }}>
                  {selectedServices.map(sv => (
                    <button key={sv} type="button" onClick={() => toggleService(sv)}
                      style={{ display:"inline-flex", alignItems:"center", gap:".5rem", padding:".55rem .9rem", borderRadius:"999px", fontFamily:"inherit", fontSize:".88rem", fontWeight:500, cursor:"pointer", background:"rgba(var(--ff-accent-rgb), .15)", border:"1px solid var(--ff-c10)", color:"var(--ff-text)" }}>
                      {sv}
                      <span aria-hidden style={{ color:"var(--ff-c10)", fontSize:"1.05rem", lineHeight:1 }}>×</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p style={{ fontSize:".88rem", color:"rgba(var(--ff-muted), .7)", lineHeight:1.55, marginBottom:".75rem" }}>
                  We couldn't tell which trade this needs — pick one below and we'll take it from there.
                </p>
              )}
              {selectedServices.length > 0 && (
                <p style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .55)", marginBottom:"1.25rem" }}>
                  Tap one to remove it. Wrong trade? Add the right one below.
                </p>
              )}
              {errors.serviceNeeded && <p id="co-err-serviceNeeded" style={s.err}>{errors.serviceNeeded}</p>}

              {tags.length > 0 && (
                <div style={{ marginBottom:"1.25rem" }}>
                  <p style={s.label}>Details we spotted</p>
                  <div style={{ display:"flex", gap:".5rem", flexWrap:"wrap" as const }}>
                    {tags.map(t => (
                      <button key={t} type="button" onClick={() => removeTag(t)}
                        style={{ display:"inline-flex", alignItems:"center", gap: "var(--ff-s2)", padding:".4rem .75rem", borderRadius:"999px", fontFamily:"inherit", fontSize:".82rem", cursor:"pointer", background:"rgba(var(--ff-fg), .06)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .14)", color:"rgba(var(--ff-muted), .85)" }}>
                        {t}
                        <span aria-hidden style={{ fontSize:"1rem", lineHeight:1, opacity:.7 }}>×</span>
                      </button>
                    ))}
                  </div>
                  <p style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .55)", marginTop:".5rem" }}>
                    These ride along to your pro. Tap any that don't apply.
                  </p>
                </div>
              )}

              {showAllServices || selectedServices.length === 0 ? (
                <div style={{ marginBottom:".5rem" }}>
                  <p style={s.label}>All services <span style={{ color:"rgba(var(--ff-muted), .4)", textTransform:"none", letterSpacing:0 }}>(select all that apply)</span></p>
                  <ServicePicker items={SERVICES} selected={selectedServices} onToggle={toggleService} pricing={pricing} />
                </div>
              ) : (
                <button type="button" onClick={() => setShowAllServices(true)}
                  style={{ width:"100%", padding:".8rem 1rem", borderRadius:"10px", fontFamily:"inherit", fontSize:".88rem", cursor:"pointer", background:"rgba(var(--ff-fg), .04)", border:"1px dashed rgba(var(--ff-fg), .2)", color:"rgba(var(--ff-muted), .8)" }}>
                  + Add or change the service
                </button>
              )}
            </div>
          )}

          {/* ── S_DETAILS · Details ─────────────────────────────────────
              The per-trade follow-ups AND the details that used to be a screen
              of their own. Merging them dropped a SCREEN, not a single question:
              every field below is byte-identical to the one it replaced, minus
              the street-address input (see the location block). Same call the
              contractor flow made going 8 steps to 5.

              The follow-ups are tap-only and every one is skippable — the answers
              are folded into the description a contractor reads, so a skipped
              question costs detail but never blocks the request. They lead
              because they are the cheapest thing on the screen to answer.

              Because schedule and budget always render here, this screen can
              never be empty, which is why there is no "skip when there are no
              questions" branch to get wrong. */}
          {step === S_DETAILS && (
            <div>
              {activeQuestions.length > 0 && (
                <p style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .6)", marginBottom:"1.5rem" }}>
                  {answeredCount} of {activeQuestions.length} answered · every one is optional
                </p>
              )}
              {activeQuestions.map(q => (
                <div key={q.id} style={{ marginBottom:"1.75rem" }}>
                  <p style={{ fontSize:".95rem", fontWeight:500, color:"var(--ff-text)", marginBottom: "var(--ff-s3)", lineHeight:1.45 }}>
                    {q.prompt}
                    {q.multi && <span style={{ fontWeight:400, color:"rgba(var(--ff-muted), .55)", fontSize:".82rem" }}> · pick any that apply</span>}
                  </p>
                  <div style={{ display:"flex", gap:".5rem", flexWrap:"wrap" as const }}>
                    {q.options.map(opt => {
                      const on = isAnswered(q, opt);
                      return (
                        <button key={opt} type="button" onClick={() => setAnswer(q, opt)}
                          style={{ padding:".6rem 1rem", borderRadius:"10px", fontFamily:"inherit", fontSize:".88rem", fontWeight: on ? 500 : 400, cursor:"pointer",
                            background: on ? "rgba(var(--ff-accent-rgb), .15)" : "rgba(var(--ff-fg), .04)",
                            border: on ? "1px solid var(--ff-c10)" : "1px solid rgba(var(--ff-fg), .12)",
                            color: on ? "var(--ff-text)" : "rgba(var(--ff-muted), .8)" }}>
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              {activeQuestions.length > 0 && (
                <div style={{ height:1, background:"rgba(var(--ff-fg), .08)", margin:"0 0 1.75rem" }} />
              )}
              <div style={{ marginBottom:"1.5rem" }}>
                <label style={s.label}>I am requesting as</label>
                <div style={{ display:"flex", gap:".6rem", marginTop:".4rem" }}>
                  {([["individual","Just me / household"],["business","A small business"]] as const).map(([val,lbl]) => (
                    <button key={val} type="button" onClick={() => setClientType(val)}
                      style={{ flex:1, padding:".7rem .5rem", borderRadius:"10px", cursor:"pointer", fontFamily:"inherit", fontSize:".85rem", fontWeight:500,
                        background: clientType===val ? "rgba(var(--ff-accent-rgb), .15)" : "rgba(var(--ff-fg), .04)",
                        border: clientType===val ? "1px solid var(--ff-c10)" : "1px solid rgba(var(--ff-fg), .12)",
                        color: clientType===val ? "var(--ff-text)" : "rgba(var(--ff-muted), .7)" }}>{lbl}</button>
                  ))}
                </div>
              </div>
              {clientType === "business" && (
                <div style={{ marginBottom:"1.75rem", paddingBottom:"1.25rem", borderBottom:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)" }}>
                  <div style={{ fontSize:".75rem", textTransform:"uppercase", letterSpacing:".12em", color:"var(--ff-c10)", marginBottom: "var(--ff-s4)" }}>Business details</div>
                  <div style={{ display:"grid", gridTemplateColumns:"repeat(2, minmax(0, 1fr))", gap:"1rem" }}>
                    <div style={{ marginBottom:"1.2rem" }}>
                      <label style={s.label}>Business name</label>
                      <input style={inp} placeholder="Acme Property Mgmt" value={form.businessName} onChange={e => set("businessName", e.target.value)} />
                    </div>
                    <div style={{ marginBottom:"1.2rem" }}>
                      <label style={s.label}>Business type</label>
                      <input style={inp} placeholder="e.g. Property mgmt, Cafe" value={form.businessType} onChange={e => set("businessType", e.target.value)} />
                    </div>
                  </div>
                  <div style={{ marginBottom:"1.2rem" }}>
                    <label style={s.label}>Locations / sites <span style={{ opacity:.5, fontWeight:400 }}>(if more than one)</span></label>
                    <textarea style={{ ...inp, resize:"vertical", minHeight:"70px" }} placeholder="List the addresses or number of sites we would be servicing." value={form.locations} onChange={e => set("locations", e.target.value)} />
                  </div>
                  <div style={{ marginBottom:"1.2rem" }}>
                    <label style={s.label}>Billing preference</label>
                    <input style={inp} placeholder="e.g. Net-30 invoicing, PO required" value={form.billingPreference} onChange={e => set("billingPreference", e.target.value)} />
                  </div>
                  <label style={{ display:"flex", alignItems:"center", gap:".5rem", cursor:"pointer", fontSize:".88rem", color:"rgba(var(--ff-fg), .85)" }}>
                    <input type="checkbox" checked={recurring} onChange={e => setRecurring(e.target.checked)} style={{ width:"16px", height:"16px", accentColor:"var(--ff-c10)" }} />
                    This is recurring / scheduled maintenance
                  </label>
                </div>
              )}
              {/* The location block used to sit here. It is on S_DESCRIBE now —
                  it is the answer that decides which pros ever see the job, so
                  it belongs with the description rather than three screens
                  later, behind a photo step someone may bounce off. */}
              <p style={{ ...s.label, marginTop:"1.5rem" }}>When Do You Need It?</p>
              {SCHEDULES.map(sc => (
                <button key={sc.label} style={{ ...s.schedBtn, ...(form.preferredSchedule===sc.label ? s.schedBtnSel : {}) }} onClick={() => set("preferredSchedule",sc.label)}>
                  <span style={{ fontSize:"1.5rem" }}><Ic name={sc.iconName as any} size={20} color="var(--ff-c10)" style={{ marginRight:8, flexShrink:0 }} /></span>
                  <div><div style={{ fontSize:".95rem", fontWeight:500 }}>{sc.label}</div><div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .5)" }}>{sc.sub}</div></div>
                </button>
              ))}
              {errors.preferredSchedule && <p id="co-err-preferredSchedule" style={s.err}>{errors.preferredSchedule}</p>}

              {form.preferredSchedule === "Recurring" && (
                <div style={{ marginTop:"1rem", padding:"1rem", background:"rgba(var(--ff-accent-rgb), .06)", border:"1px solid rgba(var(--ff-accent-rgb), .2)", borderRadius:"10px", display:"flex", flexDirection:"column" as const, gap:"1rem" }}>
                  <div>
                    <p style={{ ...s.label, marginBottom:".6rem" }}>How often?</p>
                    {recurringFrequency !== "seasonal" && recurringFrequency !== "per_km" && (
                      <div style={{ marginBottom:".8rem" }}>
                        <input type="range" min={0} max={SLIDER_STOPS.length - 1} step={1}
                          value={sliderIdx} onChange={e => pickSlider(parseInt(e.target.value, 10))}
                          aria-label="How often"
                          style={{ width:"100%", accentColor:"var(--ff-c10)", cursor:"pointer" }} />
                        <div style={{ display:"flex", justifyContent:"space-between", marginTop: "var(--ff-s1)" }}>
                          {SLIDER_STOPS.map((stop, i) => (
                            <span key={stop} onClick={() => pickSlider(i)}
                              style={{ fontSize:".68rem", cursor:"pointer", textAlign:"center" as const, flex:1,
                                color: i === sliderIdx ? "var(--ff-c10)" : "rgba(var(--ff-muted), .5)",
                                fontWeight: i === sliderIdx ? 600 : 400 }}>
                              {SLIDER_SHORT[stop]}
                            </span>
                          ))}
                        </div>
                        <p style={{ fontSize:".85rem", color:"var(--ff-text)", marginTop: "var(--ff-s2)", fontWeight:500 }}>
                          {freqLabel(SLIDER_STOPS[sliderIdx])}
                        </p>
                      </div>
                    )}
                    <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                      <button type="button" onClick={() => setRecurringFrequency("seasonal")}
                        style={{ padding:".55rem 1.05rem", borderRadius:"8px", fontFamily:"inherit", fontSize:".85rem", cursor:"pointer", border:"1px solid",
                          background: recurringFrequency==="seasonal" ? "rgba(var(--ff-accent-rgb), .2)" : "rgba(var(--ff-fg), .04)",
                          borderColor: recurringFrequency==="seasonal" ? "var(--ff-c10)" : "rgba(var(--ff-fg), .12)",
                          color: recurringFrequency==="seasonal" ? "var(--ff-text)" : "rgba(var(--ff-muted), .7)" }}>
                        Seasonal
                      </button>
                      {selectedServices.some(isPerKmService) && (
                        <button type="button" onClick={() => setRecurringFrequency("per_km")}
                          style={{ padding:".55rem 1.05rem", borderRadius:"8px", fontFamily:"inherit", fontSize:".85rem", cursor:"pointer", border:"1px solid",
                            background: recurringFrequency==="per_km" ? "rgba(var(--ff-accent-rgb), .2)" : "rgba(var(--ff-fg), .04)",
                            borderColor: recurringFrequency==="per_km" ? "var(--ff-c10)" : "rgba(var(--ff-fg), .12)",
                            color: recurringFrequency==="per_km" ? "var(--ff-text)" : "rgba(var(--ff-muted), .7)" }}>
                          Per distance (km)
                        </button>
                      )}
                      {(recurringFrequency==="seasonal" || recurringFrequency==="per_km") && (
                        <button type="button" onClick={() => pickSlider(sliderIdx)}
                          style={{ padding:".55rem 1.05rem", borderRadius:"8px", fontFamily:"inherit", fontSize:".85rem", cursor:"pointer", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", background:"rgba(var(--ff-fg), .04)", color:"rgba(var(--ff-muted), .7)" }}>
                          Use slider instead
                        </button>
                      )}
                    </div>
                  </div>
                  {recurringFrequency === "per_km" && (
                    <div>
                      <label style={{ ...s.label, marginBottom:".35rem" }}>Service every… (km)</label>
                      <input type="number" min={1000} step={500} inputMode="numeric" placeholder="e.g. 5000"
                        value={recurringKm} onChange={e => setRecurringKm(e.target.value)}
                        style={{ ...inp, padding:".6rem .8rem", fontSize:".88rem", maxWidth:"180px" }} />
                      <p style={{ fontSize:".76rem", color:"rgba(var(--ff-muted), .55)", marginTop:".4rem" }}>
                        We can't read your odometer, so we'll send an estimated reminder based on typical driving.
                      </p>
                    </div>
                  )}
                  <div>
                    <p style={{ ...s.label, marginBottom:".6rem" }}>Pay ahead? <span style={{ opacity:.5, fontWeight:400 }}>(optional)</span></p>
                    <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                      {[0,2,3].map(n => (
                        <button key={n} type="button"
                          onClick={() => setPrepayPref(n)}
                          style={{ padding:".6rem 1.1rem", borderRadius:"8px", fontFamily:"inherit", fontSize:".85rem", cursor:"pointer", border:"1px solid",
                            background: prepayPref===n ? "rgba(var(--ff-accent-rgb), .2)" : "rgba(var(--ff-fg), .04)",
                            borderColor: prepayPref===n ? "var(--ff-c10)" : "rgba(var(--ff-fg), .12)",
                            color: prepayPref===n ? "var(--ff-text)" : "rgba(var(--ff-muted), .7)" }}>
                          {n === 0 ? "Pay each visit" : `Prepay ${n} visits`}
                        </button>
                      ))}
                    </div>
                    <p style={{ fontSize:".76rem", color:"rgba(var(--ff-muted), .55)", marginTop:".4rem" }}>
                      Prepaid visits are held securely and released to your pro one visit at a time. You can set this up after your first estimate is approved — unused visits are refundable.
                    </p>
                  </div>
                  {recurringFrequency === "seasonal" && (
                    <div>
                      <p style={{ ...s.label, marginBottom:".6rem" }}>Quick season presets</p>
                      <div style={{ display:"flex", gap:".5rem", flexWrap:"wrap" as const }}>
                        {SEASON_PRESETS.map(sp => (
                          <button key={sp.label} type="button" onClick={() => applySeason(sp)}
                            style={{ padding:".5rem .9rem", borderRadius:"8px", fontFamily:"inherit", fontSize:".82rem", cursor:"pointer", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .15)", background:"rgba(var(--ff-fg), .05)", color:"rgba(var(--ff-muted), .8)" }}>
                            {sp.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div style={{ display:"flex", gap:".75rem", flexWrap:"wrap" as const }}>
                    <div style={{ flex:"1 1 140px", minWidth:0 }}>
                      <label style={{ ...s.label, marginBottom:".35rem" }}>Start date <span style={{ opacity:.5, fontWeight:400 }}>(optional)</span></label>
                      <input type="date" value={recurringStartDate} onChange={e => setRecurringStartDate(e.target.value)}
                        style={{ ...inp, padding:".6rem .8rem", fontSize:".88rem", minWidth:0 }} />
                    </div>
                    <div style={{ flex:"1 1 140px", minWidth:0 }}>
                      <label style={{ ...s.label, marginBottom:".35rem" }}>End date <span style={{ opacity:.5, fontWeight:400 }}>(optional)</span></label>
                      <input type="date" value={recurringEndDate} onChange={e => setRecurringEndDate(e.target.value)}
                        style={{ ...inp, padding:".6rem .8rem", fontSize:".88rem", minWidth:0 }} />
                    </div>
                  </div>
                  <div>
                    <p style={{ ...s.label, marginBottom:".4rem" }}>Add specific visit dates <span style={{ opacity:.5, fontWeight:400 }}>(optional)</span></p>
                    <p style={{ fontSize:".76rem", color:"rgba(var(--ff-muted), .55)", marginBottom:".5rem" }}>
                      Pick exact dates you also want a visit — each becomes a scheduled booking on top of your regular cadence.
                    </p>
                    <div style={{ display:"flex", gap:".5rem", flexWrap:"wrap" as const, alignItems:"center" }}>
                      <input type="date" min={todayStr} value={newDate} onChange={e => setNewDate(e.target.value)}
                        style={{ ...inp, padding:".6rem .8rem", fontSize:".88rem", maxWidth:"180px", minWidth:0 }} />
                      <button type="button" onClick={addDate} disabled={!newDate}
                        style={{ padding:".55rem 1rem", borderRadius:"8px", fontFamily:"inherit", fontSize:".85rem", cursor: newDate ? "pointer" : "default", border:"1px solid var(--ff-c10)", background:"rgba(var(--ff-accent-rgb), .15)", color:"var(--ff-text)", opacity: newDate ? 1 : .5 }}>
                        + Add date
                      </button>
                    </div>
                    {recurringDates.length > 0 && (
                      <div style={{ display:"flex", gap:".4rem", flexWrap:"wrap" as const, marginTop:".6rem" }}>
                        {recurringDates.map(d => (
                          <span key={d} style={{ display:"inline-flex", alignItems:"center", gap:".4rem", padding:".35rem .6rem", borderRadius:"999px", fontSize:".8rem", background:"rgba(var(--ff-accent-rgb), .12)", border:"1px solid rgba(var(--ff-accent-rgb), .3)", color:"var(--ff-text)" }}>
                            {new Date(d + "T00:00:00").toLocaleDateString(undefined, { month:"short", day:"numeric", year:"numeric" })}
                            <button type="button" onClick={() => removeDate(d)} aria-label="Remove date"
                              style={{ border:"none", background:"none", color:"var(--ff-c10)", cursor:"pointer", fontSize:"1rem", lineHeight:1, padding:0 }}>×</button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* What this usually costs — read-only. The client names no number. */}
              <BudgetPicker services={selectedServices} pricing={pricing} />
            </div>
          )}
        </div>

        <div style={{ display:"flex", gap:".75rem", marginTop:"2rem" }}>
          <button style={{ ...s.navBtn, background:"rgba(var(--ff-fg), .06)", color:"rgba(var(--ff-muted), .8)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .1)" }} onClick={back}>{step===S_DESCRIBE ? "← Home" : "← Back"}</button>
          {/* Keyed on the ACCOUNT screen's stable id, never on a path length:
              SHORT_PATH and FULL_PATH both END on S_ACCOUNT but are different
              lengths, so `step < path.length` would show Submit one screen early
              on the run that skipped the confirm screen. */}
          {step !== S_ACCOUNT
            ? <button style={{ ...s.navBtn, background:"var(--ff-c10)", color:"#fff" }} onClick={next}>Next →</button>
            : <button style={{ ...s.navBtn, background:"linear-gradient(135deg,var(--ff-c10),#f09020)", color:"#fff", opacity: loading ? .6 : 1 }} onClick={() => handleSubmit()} disabled={loading}>
                {loading ? <><span className="ff-btn-spin" aria-hidden="true" />Submitting…</> : "Submit Request →"}
              </button>
          }
        </div>
        <p style={{ textAlign:"center", marginTop:"1.25rem", fontSize:".82rem", color:"rgba(var(--ff-muted), .4)" }}>
          Already have an account? <button onClick={() => setLocation("/login")} style={{ background:"none", border:"none", cursor:"pointer", color:"var(--ff-c10)", fontFamily:"inherit", fontSize:".82rem", padding:0 }}>Sign in</button>
        </p>
      </div>

      {/* The multi-trade split prompt. Both answers re-enter handleSubmit with
          an explicit verdict, so the detector cannot run a second time and the
          dialog cannot re-open on the same press. */}
      <SplitJobDialog
        parts={splitSuggestion}
        onKeepOne={() => { setSplitSuggestion(null); handleSubmit("one"); }}
        onSplit={parts => { setSplitSuggestion(null); handleSubmit(parts); }}
      />
    </div>
  );
}
