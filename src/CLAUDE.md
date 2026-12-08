# src/ — Frontend (CLAUDE.md)

React 19 + TS + Vite + Wouter + Framer Motion. Import alias `@/` → `src/`. Styles are inline style objects (no CSS framework). See root `CLAUDE.md` for the deploy/installer model.

## Routes (App.tsx)
Public: `/` (Home), `/login`, `/update-password`, `/client-onboarding`, `/contractor-onboarding`, `/contractors` (Browse), `/client-success`, `/contractor-success`.
Protected via `ProtectedRoute` (role-gated): `/client-dashboard`, `/contractor-dashboard`, `/admin-dashboard`.
Internal: `/ui-lab` — every `components/ui/` primitive against the real tokens, with a live dark/light flip. **Unlinked and noindexed** (sets `robots` on mount and **removes it on unmount** — `upsertMeta` mutates in place, so a stale robots tag would silently noindex the next page). Delete `pages/UiLab.tsx` and its route together once all three dashboards are ported.

## `components/ui/` — the shared dashboard primitives (added 2026-10-30)
**Mount these rather than re-deriving a row/button/pill in a page.** Three dashboards previously shared nothing but a copy-pasted `.ffdash` style block, so "how a row looks" was three edits in three ~200KB files and the copies had drifted. `Pass`/`PassTop`/`IconButton`, `StateLine`, `Hero`/`HeroSub`/`PassMeta`, `JobSwitcher`, `Group`/`Sheet`/`Row`, `Stepper`, `Pill`, `Button`/`ButtonRow`/`Stack`, `AttentionCard`/`TrustLine`, `Mark`. Import from `@/components/ui`.
- **A primitive carries no business logic.** One that knows what `fully_funded` means is not a primitive — that belongs in the page.
- **No Framer Motion here**, ever. Only `Home`, `ClientSuccess`, `ContractorSuccess` import it and that must stay true; the motion is CSS transitions plus `@keyframes ffu-pls`.
- **Classes are all prefixed `ffu-`** in one injected sheet (`uiStyles.ts`, idempotent, injected on import). The names this design wants — `row`, `btn`, `pill`, `sheet`, `step` — are far too generic for a document-wide stylesheet; unprefixed, `.row` alone would reach unrelated markup and break it silently.
- **Nothing is hard-coded**; every value resolves through `--ff-*` in `main.tsx`. That is what lets `Pass` re-theme from one prop.
- **`<Pass forceNavy>` (default true) applies `ff-on-dark ff-anchor`** — the dormant modifier `main.tsx` kept "in case a future band genuinely needs a forced-navy exception". This is that band. `forceNavy={false}` is the whole change if the pass should follow light mode instead, so **don't hard-code `#111827` inside and take that switch away**.
- **`StateLine` is the palette gate: orange appears exactly once per screen, and only when the answer is "you".** A waiting screen has no orange on it anywhere — that is what makes orange legible as a call to action elsewhere. Wanting a second orange thing means you want `wait` or a neutral `Pill`.
- **One `--ff-gut`** is shared by a `Row`'s icon column and its separator inset, so a hairline can never disagree with the column above it. `.ffu-ri-wrap` renders even with no icon for the same reason.
- `Row` renders a `<button>` only when given `onClick` (a non-interactive row as a button is announced pressable and Tab-reachable for nothing), and `AttentionCard` caps at `max` rows (3 client / 4 contractor) and returns **null** when empty.

## Key pages / components
- `pages/ClientOnboarding.tsx` — on mount checks the session and **branches**: logged-out → 3-step signup flow (calls `supabase.auth.signUp`, creates profile + first request); logged-in → renders `<NewRequest/>`. **Exports `SERVICES` and `SCHEDULES`** (consumed by NewRequest).
- `components/NewRequest.tsx` — returning-client new-request form. Reuses session + saved profile/last-request details, asks "same address as last time?", inserts a `client_requests` row (no signup), redirects to dashboard. Imports `{ SERVICES, SCHEDULES }` from ClientOnboarding (circular import is fine — only used at render time).
- `pages/ClientDashboard.tsx` — loads profile+requests in parallel, then contractor+job (job query embeds `messages(*)`). Realtime 🔔. "+ New Request" → `/client-onboarding`.
- `pages/ContractorDashboard.tsx` — embedded select avoids N+1; earnings stats read DB-maintained `contractor.total_earned` / `total_jobs` (single source of truth, not recomputed).
- `pages/AdminDashboard.tsx` — requests/contractors/jobs tabs with **range-based pagination** (20/page; reloads on page change). Approve/Deactivate call `admin_set_contractor_status` RPC. Shows a **re-signup warning** on contractor cards (hashes the contractor's email/phone/name and matches `deleted_account_flags` where `was_poor`; hashing helpers must stay byte-identical to the `delete-account` edge fn).
- `components/DeleteAccount.tsx` — danger-zone card + typed-"DELETE" modal → `supabase.functions.invoke("delete-account")` → signOut + redirect. Surfaces the function's JSON `error` body (e.g. active-job block).
- `components/RequestPhotoQuote.tsx` — photo/quote widget for an existing request (not a new-request entry point).
- `components/TopNav.tsx` — nav + realtime notifications bell. Wrapped in `.ff-on-dark` so it stays navy in light mode; paints its background only once scrolled (`ff-nav-lifted`).
- `components/PasswordField.tsx` — **the one password input on the platform** (all four password-taking pages). Reveal eye + strength meter + HIBP breach check. See root CLAUDE.md → Account security.
- `components/TwoStepPanel.tsx` — enrol/disable two-step sign-in from Settings; pairs with the code gate on `Login.tsx`.

## Shared lib modules worth knowing before you add one
These exist specifically so a second copy doesn't drift. Check here before writing a helper.
- `lib/myProfile.ts` — `getMyProfile(userId)`: the one cached answer to "who is signed in and what role are they?". Caches the in-flight promise, never caches absence. Call `clearMyProfile()` after any write to `profiles.role`.
- `lib/mfa.ts` — `MfaStatus` + `mfaReason()`, the single reason→English map for the `mfa_*` RPCs.
- `lib/bus.ts` — `emit(name, detail)` / `on(name, fn) → off` over window CustomEvents. A `src/lib` module announces or hears an in-page event through this, never `window` directly: the mobile app syncs `src/lib` and overrides `bus.ts` with an in-memory emitter of the same signatures.
- `lib/passwordStrength.ts` — `scorePassword()`, `checkPwned()` (k-anonymity; the password never leaves the browser), `formatBreachCount()`.
- `lib/seo.ts` — `upsertMeta()`. **One copy.** It was pasted into six SEO routes and drifted silently.
- `lib/referralCode.ts` — `applyReferralAtSignup()`; cannot throw, and a network error is not a bad code.
- `lib/notificationRoutes.ts` — `noteTarget(type, jobId, dashboardPath)`; unknown types fall back to the dashboard root.
- `lib/imageCompress.ts` — `compressImage(file, profile)`; **every failure path returns the ORIGINAL file**.
- `lib/platformStatus.ts`, `lib/servicePricing.ts` — already session-cached with the same module-level `cache` + `inflight` pattern as `myProfile`.
- `lib/contractorTrades.ts` — `WORK_TYPES` (+ `workType`, `licenceRequired`, `insuranceRequired`) and `SPECIALTIES` / `SPECIALTY_LABELS`: the contractor-side trade vocabulary and the one answer to which credentials a work type demands. React-free and supabase-free so the mobile app imports it unchanged. See *Service categories* and *Work types* below before editing a label.
- `lib/calgaryAreas.ts` — `AREAS` (the eight zones) + the postal helpers. Both sides of the match derive zones from here, or a job quietly never reaches a pro.
- `lib/emailValidation.ts` — `validateEmail` (typo'd-domain suggestions), `validatePhone`, `fmtPhone`, and `namesFromEmail`, which is a **guess** used only to pre-fill an editable box and must never be written straight to `profiles`.
- `lib/jobRules.ts` — the pure job predicates (`photosMissing`, `addressMissing`, `canRemoveRequest`, `canWithdraw`, `autopayNoteText`, the client's fee-inclusive total/balance). Pure on purpose: the mobile app syncs it. Old component files re-export them.
- Also: `chatParse.ts`, `chatUnread.ts`, `jobCode.ts`, `recurrence.ts`, `checklistTemplates.ts`, `stripeRequirements.ts`, `contractCopy.ts`, `contractorGuide.ts`, `blogDb.tsx`, `analytics.ts`, `respTime.ts`, `reviewPrompt.ts`.

## Service categories — keep these in sync
**Canonical contractor-side list = `lib/contractorTrades.ts` `SPECIALTIES`** — ONE copy, imported by every screen a pro picks a trade on. It used to be declared in `ContractorOnboarding.tsx`, and this section used to say "edit all four", naming `BrowseContractors.tsx` `CATEGORIES` as one of them. **That file no longer exists** and `CATEGORIES` exists nowhere in `src/` — a dead file a stale doc vouches for is worse than either alone, which is why the line is gone rather than softened.

⚠️ **The labels are a STORED vocabulary, not a menu.** They are written verbatim into `contractors.specialties` and resolved by the `service_specialty_map` **table** in Postgres, which is the single source of truth for all three matchers. So renaming one is a **DATA migration**, never an edit to the module alone: existing rows keep the old string, and a specialty that maps to nothing reaches **NOBODY**, with no error and no empty state. Check `public.trade_reach(service)` first and add the `service_specialty_map` row in the same ship.

`Home.tsx` `SERVICES`, `ClientOnboarding.tsx` `SERVICES` and `ServiceLanding.tsx` are the **client-facing** vocabulary and are deliberately separate: they carry reworded SEO copy, a slug-keyed `Record`, and extras like "Other". They are not a fourth copy of this list and must not be merged into it.

Current set: General Repairs, Plumbing, Electrical, HVAC, Carpentry, Painting, Drywall, Flooring / Tile, Tire Swap / Rotation, Oil Change, Battery / Brakes, Vehicle Maintenance, Landscaping, Snow Removal, Gutters, Windows & Doors, Siding & Roofing, Garage, Concrete / Masonry, Air Conditioning, Cleaning Services, Locksmith, Appliance Repair / Install, Solar.

## Work types — one copy, and it decides what we demand
`lib/contractorTrades.ts` `WORK_TYPES` carries `licence` and `insurance` per row, so it is **the answer to "which credentials does this work actually require?"**, not just a label list. It was declared three times (`ContractorOnboarding`, `ProfileBar`, `ContractorProfileCompletion`) and the three had drifted: only the onboarding copy had the credential fields, so the profile-completion screen collected licence and insurance answers while holding no idea which were mandatory. Use `licenceRequired(id)` / `insuranceRequired(id)` — both answer **TRUE for an unknown id**, the strict direction. `workType(id)` returns `undefined` rather than defaulting, because a stored `work_type` we don't recognise means the vocabulary changed under existing rows and silently reading it as "handyman" would relax the rules for the row we understand least.

## Conventions
- Privileged writes go through RPCs / edge functions, not direct table writes (e.g. status changes, bids, deletion). Reads use `supabase.from(...)`.
- Photos upload to Storage under a `${userId}/` prefix (buckets: `problem-photos`, `completion-photos`, `portfolio-photos`).
- JSX/$ gotcha: write money as `{"$" + n.toFixed(2)}`; embed CSS via `<style>{"..."}</style>`; avoid backtick template literals in generator scripts.
- No typecheck on build — esbuild does no typecheck, so `npm run typecheck` (tsconfig.check.json, baseline **0 errors**) is the only thing that catches a broken module. `vite build` runs on the owner's machine only.
- **Never call a supabase query inside `onAuthStateChange`** — it deadlocks. Do it on route change instead. A synchronous cache-clear in that callback is fine.
- **Use `.maybeSingle()`, never `.single()`** for profile/role lookups.
- **A failed read is not an empty result** — surface "couldn't load" rather than rendering a confident zero.
- `supabase.functions.invoke` throws away the response body; dig a 409/428 reason off `error.context`.
