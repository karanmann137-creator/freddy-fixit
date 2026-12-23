import { Ic, type IconName } from "@/components/Ic";
import { DashboardSkeleton, useEnterAnim } from "@/components/Skeleton";
import { useState, useEffect, useRef, useCallback } from "react";
import { useLocation } from "wouter";
import { supabase } from "@/lib/supabase";
import { clearMyProfile, dashboardFor } from "@/lib/myProfile";
import { readAuthUser } from "@/lib/authRead";
import { ensureTermsAccepted } from "@/lib/terms";
import { getCommissionRate, getFeeRate } from "@/lib/platformRates";
// `money` is aliased: printDoc already exports one, and the two take DIFFERENT
// UNITS — printDoc's formats dollars, this one formats cents, because that is
// what Stripe returns. Two same-named formatters that disagree about units is a
// receipt off by 100x, so the names must differ at every call site.
import { readPayoutStatus, cashOutNow, payoutDashboardLink, money as centsMoney, type PayoutStatus } from "@/lib/payoutAccount";
import { compressImage } from "@/lib/imageCompress";
import RequestPhotoQuote from "@/components/RequestPhotoQuote";
import ScheduleField from "@/components/ScheduleField";
import JobChat from "@/components/JobChat";
import ChatTimePrompt from "@/components/ChatTimePrompt";
import MessagesInbox, { partyName } from "@/components/MessagesInbox";
import { useConversations, conversationKey, chatReadOnly, chatClosedReason, type Conversation } from "@/lib/chatUnread";
import { useBidThreads, bidToConversation } from "@/lib/bidThreads";
import { formatWhen } from "@/lib/chatParse";
import JobTimeline from "@/components/JobTimeline";
import { readAvailability } from "@/lib/availability";
import RespondToClaim from "@/components/RespondToClaim";
import ConfirmDialog, { type ConfirmState } from "@/components/ConfirmDialog";
import ProfileCompletionModal from "@/components/ProfileCompletionModal";
import ProfileCompleteCelebration from "@/components/ProfileCompleteCelebration";
import DashboardSidebar, { type SidebarItem } from "@/components/DashboardSidebar";
import DashboardBottomBar, { type BottomNavItem } from "@/components/DashboardBottomBar";
import { useNarrow } from "@/lib/useNarrow";
import RequestHelpModal from "@/components/RequestHelpModal";
import { jobCode } from "@/lib/jobCode";
import { openDocument, money, docDate, type DocLine, type DocBlock } from "@/lib/printDoc";
import { jobBalanceDue, jobAwaitingBalance, jobFullyFunded } from "@/lib/jobFunding";
import { priceChangeMath, pcMoney, pcRateLabel } from "@/lib/priceChange";
import JobsCalendar from "@/components/JobsCalendar";
import JobTimer from "@/components/JobTimer";
import CollectPayment from "@/components/CollectPayment";
// `canCall` is deliberately NOT imported alongside it — `CallButton` asks the
// predicate itself, so there is exactly one caller and no surface can draw the
// button having forgotten to check. Same shape as `ContractPanel` owning
// `contract_signed`.
import CallButton from "@/components/CallButton";
import JobChecklist from "@/components/JobChecklist";
import JobPhotos, { photosMissing } from "@/components/JobPhotos";
import { canWithdraw } from "@/lib/jobRules";
import JobExpenses, { type JobExpense } from "@/components/JobExpenses";
import ContractPanel, { CONTRACT_ANCHOR } from "@/components/ContractPanel";
import BidChat from "@/components/BidChat";
import DismissX from "@/components/DismissX";
import DashSearch from "@/components/DashSearch";
import { searchTokens, matchesSearch } from "@/lib/dashSearch";
import { Pass, StateLine, Hero, HeroSub, PassMeta, PassMetaItem, JobSwitcher, AttentionCard, Row, Button, DashShell, DashContent, DashCard, type State, type RowTone } from "@/components/ui";

/**
 * Every tab this page can route to. This array is the ROUTING table, not the
 * sidebar — what a contractor actually sees is `visibleNav()` below, which is a
 * filter over it. Never trim this array to tidy the sidebar; trim the filter
 * instead, or a live deep link starts landing on nothing.
 */
const CONTRACTOR_NAV: SidebarItem[] = [
  { key: "jobs",      label: "My Jobs",        icon: "briefcase" },
  { key: "available", label: "Available Jobs", icon: "search" },
  { key: "messages",  label: "Messages",       icon: "message-square" },
  { key: "calendar",  label: "Calendar",       icon: "calendar" },
  { key: "earnings",  label: "Earnings",       icon: "dollar" },
  { key: "reviews",   label: "Reviews",        icon: "star" },
  { key: "profile",   label: "Profile",        icon: "user" },
];

/**
 * The sidebar a contractor actually gets.
 *
 * ⚠️ This page had NO filter at all — all seven items showed from minute one,
 * and for a pro who had never been awarded a job, four of the seven opened an
 * empty state: Calendar drew an empty month, Earnings showed $0 against a goal
 * bar with nothing in it, Reviews said "No Reviews Yet", and only My Jobs,
 * Available Jobs, Messages and Profile did anything. Client and Admin had both
 * already solved this; Contractor was the outlier, which is the same shape as
 * every other divergence this pass closed — nobody decided it.
 *
 * Hick's law is the reason this matters rather than being tidiness: the cost of
 * a choice is the number of options, so four dead options make the three live
 * ones measurably slower to find. Each one appears the moment it has something
 * in it, and `CONTRACTOR_NAV` stays whole so the key is still routable if an
 * older link or a `ff:dash-nav` event aims at it.
 *
 * Calendar keys on a job with a `scheduled_at`, not on having any job at all —
 * JobsCalendar buckets by that field, so a pro with assigned-but-unscheduled
 * work would still get an empty grid.
 */
type NavCounts = { scheduled: number; earned: number; reviews: number };

function visibleNav(opts: NavCounts): SidebarItem[] {
  const show = new Set<string>(["jobs", "available", "messages", "profile"]);
  if (opts.scheduled > 0) show.add("calendar");
  if (opts.earned > 0)    show.add("earnings");
  if (opts.reviews > 0)   show.add("reviews");
  return CONTRACTOR_NAV.filter(it => show.has(String(it.key)));
}

/**
 * The same nav, shaped for a phone's bottom bar (owner, 2026-12-19).
 *
 * Asked which two tabs sit beside Account, the owner picked **My Jobs and
 * Available Jobs** — "work they're paid for stays one tap away" — so Messages
 * re-parents under Account here, where on the client side it stayed top-level.
 * That asymmetry is deliberate and is the one thing to not quietly "fix": a
 * client opens this dashboard to watch one request they already posted, and a
 * contractor opens it to find the next job. Available Jobs IS the contractor's
 * reason to be here.
 *
 * ⚠️ THIS IS A VIEW OF `visibleNav()`, NOT A SECOND OPINION ABOUT IT — the same
 * rule as the client side. Hide-until-needed filtering happens once, upstream;
 * this function only re-parents what survived. Deciding here which children to
 * show would give the phone and the desktop two different answers to "has this
 * pro earned an Earnings tab", and the wrong one would be the one nobody is
 * looking at.
 *
 * Account therefore holds between two and five children: Messages and Profile
 * always, plus Calendar, Earnings and Reviews as the pro earns them. **Five
 * children plus Back is the most crowded this bar gets anywhere on the platform**
 * (the client's Account tops out at four) — 72px of fixed Back leaves ~62px a
 * cell on a 380px screen, which the cell's `textOverflow:ellipsis` survives but
 * does not flatter. It is shipped at five rather than pre-emptively re-grouped
 * because only a pro with scheduled work, earnings AND reviews ever sees it, and
 * on this platform that is nobody yet; check it on a real phone before adding a
 * sixth, and if it needs splitting, split by MEANING (money vs. account) rather
 * than by count.
 *
 * Messages' unread count rides up to the Account parent, which is why the badge
 * is applied at the mount site rather than here. A count that only appears once
 * you are already inside the drawer answers a question nobody asked.
 */
function phoneNav(opts: NavCounts): BottomNavItem[] {
  const vis = visibleNav(opts);
  const has = (k: string) => vis.some(it => String(it.key) === k);
  const INSIDE_ACCOUNT = ["messages", "calendar", "earnings", "reviews", "profile"];
  const pick = (k: string): BottomNavItem | null => {
    const it = CONTRACTOR_NAV.find(n => String(n.key) === k);
    return it ? { key: String(it.key), label: String(it.label), icon: it.icon as IconName } : null;
  };
  const kids = INSIDE_ACCOUNT.filter(has).map(pick).filter(Boolean) as BottomNavItem[];
  const top: BottomNavItem[] = [];
  const jobs = pick("jobs"); if (jobs) top.push({ ...jobs, label: "My Jobs" });
  const avail = pick("available"); if (avail) top.push({ ...avail, label: "Available" });
  top.push({ key: "profile", label: "Account", icon: "user", children: kids });
  return top;
}

// Pipeline-stage matchers — single source shared by the workflow strip counters
// and the My Jobs stage filter, so a stage's count always equals what its click shows.
const STAGE_MATCH: Record<string, (j: any) => boolean> = {
  propose:   j => j.status === "assigned" && !j.schedule_proposed_at,
  awaiting:  j => j.status === "assigned" && !!j.schedule_proposed_at,
  scheduled: j => j.status === "scheduled",
  working:   j => j.status === "in_progress",
  payment:   j => j.status === "pending_confirmation" || (j.status === "completed" && j.payment_status === "held"),
};
/**
 * STAGE_LABEL / jobStatusLabel — ONE name per state, shared by the pipeline
 * strip and the status pill on every job card (2026-12-20).
 *
 * The pill used to render `job.status.replace("_"," ")`, i.e. the raw enum off
 * the database, so the same job was called "pending confirmation" on its card
 * and "Awaiting payment" by the strip filtering for it — two names for one
 * state, about 300px apart, and the one on the card was the one that did not
 * say what the pro has to do about it. Worse, "assigned" was a single word for
 * the two stages the strip correctly splits: a job awaiting the pro's estimate
 * and a job awaiting the client's answer to a time the pro already proposed.
 * Those are opposite turns and the card said the same thing for both.
 *
 * So the pill asks STAGE_MATCH, which is the matcher the strip chips already
 * use — not a parallel table that can drift from it. Add a stage and the pill
 * learns its name for free; rename one here and both surfaces change together.
 *
 * The fallback is a humanised status rather than a stage name, because a state
 * with no stage (`pending`, `matched`, a settled `completed`, `cancelled`) is a
 * state the strip deliberately does not chip — inventing a stage label for it
 * would be asserting a stage that does not exist.
 */
const STAGE_LABEL: Record<string, string> = {
  propose:   "Needs your estimate",
  awaiting:  "Awaiting client",
  scheduled: "Scheduled",
  working:   "In progress",
  payment:   "Awaiting payment",
};
const STATUS_LABEL: Record<string, string> = {
  pending:   "Pending",
  matched:   "Matched",
  completed: "Completed",
  cancelled: "Cancelled",
};
function jobStatusLabel(j: any): string {
  for (const k of ["propose","awaiting","scheduled","working","payment"]) {
    if (STAGE_MATCH[k]?.(j)) return STAGE_LABEL[k];
  }
  return STATUS_LABEL[j?.status] ?? String(j?.status ?? "").replace(/_/g, " ");
}
// `canWithdraw(j)` — mirrors the server guard `job_money_block()`, deliberately
// stricter — is imported from src/lib/jobRules.ts (pure, so the mobile app
// shares it). The full reasoning moved with it.

/**
 * Where this pro is actually going, and whether it is the real address.
 *
 * Since the approximate-location change, `client_requests.location` is a postal
 * code and a quadrant ("T3A 1B2 · NW Calgary") — deliberately, because that row
 * is readable by all seven pros a job is dispatched to. The street address is
 * collected once, at deposit time, into `jobs.service_address`, which only the
 * two job parties can read.
 *
 * So a job card has TWO possible destinations and they mean different things:
 * navigating to a postal centroid drops a pro somewhere on the right block and
 * nowhere near the right door. This is the ONE place that decides between them,
 * shared by the card list and the directions tile, so a pro can never be shown
 * an exact address in one and sent to the centroid by the other.
 *
 * `exact` is what the callers key their wording on. Never label an approximate
 * area as an address: a pro who believes they have the address will not ask.
 */
const jobDestination = (j: any): { text: string; exact: boolean } => {
  const exact = String(j?.service_address || "").trim();
  if (exact) return { text: exact, exact: true };
  return { text: String(j?.request?.location || "").trim(), exact: false };
};

// ⚠️ A SECOND `STAGE_LABEL` USED TO LIVE HERE AND IT IS GONE (2026-12-20).
// It held lowercase sentence fragments ("needs your estimate", "awaiting client
// approval") for the filter caption and the empty state, which made THREE names
// for each state on one page — this table, the strip chips' inline strings, and
// the raw enum on the job pill. The canonical table is now the one above, and
// the two mid-sentence call sites lowercase it at the point of use, so a rename
// reaches every surface. The one wording that changed is "awaiting client
// approval" → "awaiting client", which is the chip's wording.
//
// The contractor can dismiss the profile nudge if they believe they're done.
// The token records WHICH gaps were dismissed, so if the set later changes
// (e.g. insurance lapses) the nudge comes back rather than staying silent.
const nudgeToken = (gaps: ProfileGap[]) => "profile_nudge:" + gaps.map(g => g.key).sort().join(",");

/**
 * What a search query is matched against — one definition per list, so the
 * box and the rows can't disagree about what "searchable" means.
 *
 * The job code is included because it is the identifier a client quotes on the
 * phone, and it is the only thing on the card that is unique. Nothing private
 * to the other party goes in here: matching is done on text already rendered.
 */
const jobSearchFields = (j: any): (string | number | null | undefined)[] => [
  j?.request?.service_needed, jobDestination(j).text, j?.client?.first_name,
  j?.status?.replace("_", " "), j?.amount, jobCode(j?.id ?? ""),
  j?.scheduled_at ? new Date(j.scheduled_at).toLocaleDateString() : null,
];
// NO FREDDY REWIND IMPORT (2026-12-19) — and the component file is GONE, not
// merely unmounted. The client entry came off earlier the same day; the owner
// then said to take it off every dashboard and make the year-in-review an email
// with a share link, sent once somebody has passed a job threshold. That left
// this as the last mount, and an import-graph walk from src/main.tsx is the
// authority on reachability — so the component under src/components/ was deleted
// in the same ship rather than left as a file a doc vouches for. The two RPCs it
// read (`get_contractor_rewind` / `get_client_rewind`) SURVIVE and are the data
// source the email build calls; the 1080×1350 canvas share card is recoverable
// from git history. See docs/open-queued.md for why the email is not built yet.
//
// ⚠️ The component's NAME is deliberately not spelled in CamelCase anywhere
// under src/ any more, here or in the three sibling comments on the client side.
// That is not squeamishness: `tools/ship.py`'s deletion gate greps SEARCH_ROOTS
// for the import spelling and has no idea what a comment is, so an honest
// write-up of a removal REFUSES the removal it documents. The searchable record
// lives in docs/ (ux-laws, contractors, open-queued), which the gate does not
// read, and in git history. **Generalise it: when you delete a file, the prose
// explaining why cannot carry the needle the gate looks for.**
import MilestonePanel from "@/components/MilestonePanel";
import { useServicePricing, type ServicePrice } from "@/lib/servicePricing";
import { freqLabel } from "@/lib/recurrence";
import { jobIsLive } from "@/lib/jobStage";
import { DASH_NAV_EVENT, readDashNavFromUrl, clearDashNavFromUrl, type DashNavDetail } from "@/lib/notificationRoutes";
import { needsFor, pendingText, disabledText } from "@/lib/stripeRequirements";
import FadeImg from "@/components/FadeImg";
import { ffInp, QuoteBreakdown, ItemisedTotalNote, hasBreakdown, breakdownSum, contractorMissing, contractorGaps, type ProfileGap } from "./contractor/shared";
import ContractorAvailableTab from "./contractor/ContractorAvailableTab";
import ContractorProfileTab from "./contractor/ContractorProfileTab";
import ContractorEarningsTab from "./contractor/ContractorEarningsTab";
import ContractorReviewsTab from "./contractor/ContractorReviewsTab";

// Section anchors inside the EXPANDED job card, so a "Needs your attention"
// button can land on the control it names rather than on the card header.
//
// These are deliberately bare ids, NOT keyed per job: exactly one job card is
// expanded at a time (`activeJobId === job.id`), so each id is unique in the
// document — the same reasoning that lets ContractPanel ship a single
// CONTRACT_ANCHOR. Keying them per job would break the pulse, which compares
// `pulseAnchor` to the id by string.
const A_CLAIM    = "ffp-claim";
const A_RESCHED  = "ffp-resched";
const A_WALK     = "ffp-walkthrough";
const A_PROPOSE  = "ffp-propose";
const A_PHOTOS   = "ffp-photos";
const A_ONWAY    = "ffp-onway";
const A_BALANCE  = "ffp-balance";

// The breakdown wins over the typed total — see `hasBreakdown` in
// contractor/shared.tsx for why that predicate is shared rather than repeated
// here. The three forms that feed this function now DISABLE their typed-total
// input while a breakdown line is filled, so the number a pro can see is
// always the number this returns.
function quoteTotal(f: any): number | null {
  if (hasBreakdown(f)) return breakdownSum(f);
  return f?.amount ? Number(f.amount) : null;
}

export default function ContractorDashboard() {
  const [, setLocation] = useLocation();
  const pricing = useServicePricing();
  const priceFor = (svc?: string | null): ServicePrice | null => pricing[(svc || "").split(",")[0].trim()] ?? null;
  const [profile, setProfile]         = useState<any>(null);
  const [contractor, setContractor]   = useState<any>(null);
  const [myJobs, setMyJobs]           = useState<any[]>([]);
  const [availableJobs, setAvailableJobs] = useState<any[]>([]);
  // job_id -> service-agreement status. The client can't pay until this is
  // "signed", so it drives the "send your agreement" attention row.
  const [contracts, setContracts]     = useState<Record<string, string>>({});
  // True when the job_contracts read failed, so "needs a signed agreement" stays
  // silent instead of firing off an empty map (see loadContracts).
  const [contractsFailed, setContractsFailed] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string|null>(null);
  const [chatJob, setChatJob]         = useState<any|null>(null);
  const [timeDismissed, setTimeDismissed] = useState<Set<string>>(new Set());
  const [confirmState, setConfirmState] = useState<ConfirmState|null>(null);
  const [loading, setLoading]         = useState(true);
  const [activeTab, setActiveTab]     = useState<"jobs"|"available"|"messages"|"calendar"|"profile"|"earnings"|"reviews">("jobs");
  const tabAnim = useEnterAnim(activeTab); // replays a 220ms fade+rise on tab change; nothing remounts
  const [jobFilter, setJobFilter]     = useState<string|null>(null); // pipeline-strip stage filter for the My Jobs list
  const [search, setSearch]           = useState(""); // client-side filter over already-loaded rows; no query, no new RLS surface
  /**
   * Attention rows the contractor has hidden — SESSION ONLY, deliberately.
   *
   * Nothing in this list is safe to dismiss forever. `claim-`, `bal-`,
   * `contract-` and `photo-` are money and payout gates; `resched-`, `wt-`,
   * `wtdone-`, `slot-`, `propose-` and `soon-` are action-required state that
   * changes underneath the row; `reserved` and `msg-` carry NEW information on
   * every load, so a permanent dismissal of "3 unread" would silence every
   * future message. Note the contractor `photo-` row is the opposite of the
   * client's "photo" row — theirs is an optional advisory, this one is what
   * stops them marking the job complete and getting paid.
   *
   * So there is no `ui_dismissals` write here. The banner above it persists its
   * dismissal, because "my profile is complete" is a fact that stays true.
   */
  const [hiddenNow, setHiddenNow]     = useState<Set<string>>(new Set());
  const [pendingJobId, setPendingJobId] = useState<string|null>(null); // job a notification pointed at, waiting for the list to load
  const [bidsCount, setBidsCount]     = useState(0); // lifetime bids — drives the "place your first bid" setup step
  const [showProfileCongrats, setShowProfileCongrats] = useState(false);
  // Contractor guide card — shown until they open it or dismiss it. Local only;
  // it's a nudge, not something worth a database column.
  const [guideSeen, setGuideSeen] = useState<boolean>(() => {
    try { return localStorage.getItem("ff_seen_contractor_guide") === "1"; } catch { return false; }
  });
  const dismissGuide = () => {
    try { localStorage.setItem("ff_seen_contractor_guide", "1"); } catch { /* storage can be unavailable (private mode); best effort */ }
    setGuideSeen(true);
  };
  // One payload behind the Messages tab, the sidebar badge and every per-job
  // unread dot — they read the same array, so a badge can't outlive its list.
  const {
    conversations, totalUnread, unreadFor,
    loading: convLoading, error: convError,
    refresh: refreshConvs, markRead: markConvRead,
  } = useConversations(profile?.id);
  // The OTHER half of the same inbox. `my_conversations()` is job-scoped and
  // `my_bid_threads()` is request-scoped, so two RPCs feed what the pro
  // experiences as one Messages tab. Merged below into `inboxRows`.
  //
  // For a contractor the RPC returns only threads the CLIENT has already opened
  // — the pro replies, never initiates — so an empty list genuinely means
  // nobody has written. The hook keeps it live; before it existed a question
  // arriving while the dashboard was open showed up nowhere until a reload.
  const bid = useBidThreads(profile?.id);
  // ONE list behind the Messages tab. Only STARTED bid threads join it — see
  // `bidThreadStarted` — and the merge sorts by last message so the newest
  // conversation is at the top regardless of which RPC it came from.
  const inboxRows: Conversation[] = [
    ...conversations,
    ...bid.started.map(t => bidToConversation(t, profile?.id)),
  ].sort((a, b) => (b.last_message_at ?? "").localeCompare(a.last_message_at ?? ""));
  // The badge counts BOTH halves, or a client's pre-hire question produces no
  // badge anywhere — which is most of what "no way of replying" was.
  const msgUnread = totalUnread + bid.totalUnread;
  // Rendering rules for a list fed by two calls that can fail independently:
  // only claim "loading" while we have nothing to show, and only show the error
  // state when BOTH halves failed — a working half must never be hidden behind
  // the other's failure.
  const inboxLoading = (convLoading || bid.loading) && inboxRows.length === 0;
  const inboxError   = convError && bid.error;
  const [showCustomAvail, setShowCustomAvail] = useState(false);
  const [proposeForm, setProposeForm] = useState<{ when:string; amount:string; notes:string; labour:string; parts:string; callout:string; subject:boolean; price_low:string; price_high:string; used_base_price:boolean; items:{label:string;amount:string}[] }>({ when:"", amount:"", notes:"", labour:"", parts:"", callout:"", subject:false, price_low:"", price_high:"", used_base_price:false, items:[] });
  const [busyJobId, setBusyJobId]     = useState<string | null>(null); // per-job busy flag — only the job being acted on shows a spinner/disables
  const [portfolio, setPortfolio]     = useState<any[]>([]);
  const [pfForm, setPfForm]           = useState<{ title:string; description:string; file:File|null }>({ title:"", description:"", file:null });
  const [googleUrl, setGoogleUrl]     = useState("");
  const [busyPf, setBusyPf]           = useState(false);
  const [bidForm, setBidForm]         = useState<Record<string,{amount:string;message:string;labour?:string;parts?:string;callout?:string;assumptions?:string;subject?:boolean;price_low?:string;price_high?:string;used_base_price?:boolean;walkthrough?:boolean}>>({});
  const [requoteOpen, setRequoteOpen] = useState<Record<string,boolean>>({});
  const [requoteForm, setRequoteForm] = useState<Record<string,{amount:string;reason:string;labour:string;parts:string;callout:string;subject:boolean;price_low?:string;price_high?:string;used_base_price?:boolean}>>({});
  const [pricingForm, setPricingForm] = useState({ hourly:"", callout:"", gst:"" });
  const [busyPricing, setBusyPricing] = useState(false);
  const [hiding, setHiding]           = useState<string|null>(null);
  const [busyBid, setBusyBid]         = useState<string|null>(null);
  const [bidOpen, setBidOpen]         = useState<Record<string,boolean>>({});
  const [bidChat, setBidChat]         = useState<{ requestId:string; name:string; title?:string|null } | null>(null);
  const [busyStripe, setBusyStripe]   = useState(false);
  // What Stripe is still waiting on, straight from refresh-connect-status (v11).
  // Empty until that call returns; the banner falls back to generic copy.
  const [stripeNeeds, setStripeNeeds] = useState<{ requirements: string[]; pending: string[]; disabled_reason: string | null }>(
    { requirements: [], pending: [], disabled_reason: null },
  );
  // Cash out now. `payoutStatus` stays null while loading AND when the read
  // fails — `payoutFailed` is what tells those two apart, because a balance we
  // could not read must never render as a balance of zero.
  const [payoutStatus, setPayoutStatus] = useState<PayoutStatus | null>(null);
  const [payoutFailed, setPayoutFailed] = useState(false);
  const [busyCashout, setBusyCashout]   = useState(false);
  const [myReviews, setMyReviews]     = useState<any[]>([]);
  const [disputes, setDisputes]       = useState<Record<string, any>>({});
  const [claimPhotos, setClaimPhotos] = useState<Record<string, string>>({});
  const [claimToAnswer, setClaimToAnswer] = useState<any|null>(null);
  const [earn, setEarn]               = useState<any>(null);
  const [respMins, setRespMins]       = useState<number|null>(null); // own median first-response time (speed-to-lead)
  const [expenses, setExpenses]       = useState<JobExpense[]>([]);  // job costing — contractor-private (RLS scopes to own rows)
  const [expensesFailed, setExpensesFailed] = useState(false);       // read failed ≠ no costs logged
  const [goalInput, setGoalInput]     = useState("");
  const [savingGoal, setSavingGoal]   = useState(false);
  // `rewindOpen` is gone (2026-12-19) — see the missing Freddy Rewind import at
  // the top of this file. Neither dashboard holds this state any more.
  const [loadError, setLoadError]     = useState(false);
  // The ONE chrome breakpoint (src/lib/useNarrow.ts) — decides sidebar vs.
  // bottom bar, and nothing else. Layout inside a card belongs in a clamp().
  const narrow = useNarrow();
  const [toast, setToast]             = useState<{ kind:"err"|"ok"; text:string }|null>(null);
  const toastTimer = useRef<number | null>(null);
  const notify = (text: string, kind: "err" | "ok" = "err") => {
    setToast({ kind, text });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), kind === "ok" ? 3000 : 6000);
  };

  const askConfirm = (o: Omit<ConfirmState, "resolve">) =>
    new Promise<boolean>(resolve => setConfirmState({ ...o, resolve }));

  // Every "Needs your attention" button lands on the CONTROL it names, not on
  // the top of the job card.
  //
  // The card is long — agreement, milestones, timeline, walkthrough, the whole
  // propose form, timer, checklist, expenses, photos — so "Add photos" scrolling
  // to the card header left the pro looking at a heading and hunting downward
  // for the thing they'd just been sent to. On a phone the control was often
  // several screens down. A button that lands near-but-not-on its target reads
  // as a button that did nothing.
  //
  // `ringAnchor` is the one implementation of "scroll there and ring it", shared
  // by the profile-gap chips, the agreement button and every job row. It was
  // pasted twice before this and had already drifted (60ms vs 80ms).
  const [pulseAnchor, setPulseAnchor] = useState<string | null>(null);
  const pulseTimer = useRef<number | null>(null);
  const ringAnchor = (anchorId: string, delay = 80) => {
    setPulseAnchor(anchorId);
    if (pulseTimer.current) window.clearTimeout(pulseTimer.current);
    pulseTimer.current = window.setTimeout(() => setPulseAnchor(null), 4500);
    // Wait for the tab (and, for a job anchor, the expanded card) to paint
    // before measuring. Falling back to the top of the page is deliberate: a
    // section that isn't on screen for this job's state has no anchor, and
    // scrolling somewhere beats scrolling nowhere.
    requestAnimationFrame(() => window.setTimeout(() => {
      const el = document.getElementById(anchorId);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
      else window.scrollTo({ top: 0, behavior: "smooth" });
    }, delay));
  };
  // Point the contractor at the exact section of their profile that's still
  // missing: jump to the Profile tab, scroll it into view, and ring it.
  const focusProfileGap = (anchor: string) => { setActiveTab("profile"); ringAnchor(anchor, 60); };
  useEffect(() => () => { if (pulseTimer.current) window.clearTimeout(pulseTimer.current); }, []);

  /**
   * Open a job on the Jobs tab and land on one of its sections.
   *
   * Section anchors are only rendered by the EXPANDED card, and exactly one job
   * is expanded at a time, so a bare id like `ffp-photos` is unique in the
   * document — the same reasoning that lets ContractPanel use a single
   * CONTRACT_ANCHOR. Do not key these per job id; the pulse compares by string.
   *
   * `setJobFilter(null)` first, or a stage filter can hide the very job being
   * opened and the scroll finds nothing.
   */
  const focusJobAnchor = (job: any, anchorId: string) => {
    setActiveTab("jobs");
    setJobFilter(null);
    if (activeJobId !== job.id) openJob(job);
    ringAnchor(anchorId);
  };
  const focusContractJob = (job: any) => focusJobAnchor(job, CONTRACT_ANCHOR);
  // Spreads an id + the ring onto whichever section an attention row targets.
  // scrollMarginTop clears the fixed top nav so the section isn't tucked under it.
  const jobAnchor = (id: string, style: React.CSSProperties = {}) => ({
    id,
    className: pulseAnchor === id ? "ff-pulse" : undefined,
    // scrollMarginTop clears the fixed top nav so the section isn't scrolled
    // to a position that tucks it underneath the bar.
    style: { scrollMarginTop: "5.5rem", ...style },
  });

  // Export the job/payout history as a CSV the contractor can open in Excel
  // (handy at tax time). Built entirely in-browser — no server round-trip.
  const exportPayoutsCsv = () => {
    const esc = (v: any) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
    const header = ["Service", "Date", "Status", "Estimate", "Your payout"].map(esc).join(",");
    const lines = myJobs.map((j: any) => [
      j.request?.service_needed ?? "Job",
      new Date(j.created_at).toLocaleDateString(),
      j.status.replace("_", " "),
      j.amount != null ? j.amount : "",
      j.amount != null ? (netPayout(j)?.toFixed(2) ?? "") : "",
    ].map(esc).join(","));
    const csv = [header, ...lines].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "freddy-fixit-payouts-" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    // Only a CLEAN "no session" answer is a sign-out — see the twin comment in
    // ClientDashboard. A failed read also yields `data.session === null`, so the
    // bare test bounced a signed-in pro to /login, which read the same valid
    // session and sent them back. ProtectedRoute owns the unreadable case and
    // now shows a Try again dead end for it. (2026-11-09)
    supabase.auth.getSession().then(({ data, error }) => {
      if (!error && !data.session) setLocation("/login");
    });
  }, []);

  // One search box, two lists — so the query is cleared on every tab change.
  // Carrying "kitchen" from My Jobs over to Available Jobs would present an
  // empty tab as if there were no work, which is the worst possible lie to
  // tell a contractor looking for leads.
  useEffect(() => { setSearch(""); }, [activeTab]);

  // Pull the service-agreement status for a set of jobs. Called on load for every
  // job, and again after ContractPanel signs so the attention row clears without
  // a refresh.
  //
  // A failed read used to return silently, leaving `contracts[job.id]` undefined —
  // which the attention row below reads as "no agreement has ever been sent" and
  // tells the pro to send one they may already have signed. Record the failure so
  // that row can stay quiet rather than assert something we don't know.
  const loadContracts = async (jobIds: string[]) => {
    if (!jobIds.length) return;
    const { data, error } = await supabase.from("job_contracts").select("job_id, status").in("job_id", jobIds);
    if (error || !data) { setContractsFailed(true); return; }
    setContractsFailed(false);
    setContracts(prev => {
      const next = { ...prev };
      for (const id of jobIds) delete next[id]; // a job with no row is "not started"
      for (const c of data as any[]) next[c.job_id] = c.status;
      return next;
    });
  };

  useEffect(() => {
    const load = async () => {
      setLoadError(false);
      try {
      /*
       * ⚠️ EVERY READ IN THIS LOAD DISCARDED ITS `error`, WHICH MADE THE
       * `loadError` SCREEN BELOW UNREACHABLE (2026-11-09).
       *
       * `supabase.from(...)` and `.rpc(...)` RESOLVE with `{ data, error }` —
       * they do not throw — so the `catch` at the bottom of this effect, the
       * only thing that ever called `setLoadError(true)`, could not fire for a
       * failed query. Every failure therefore arrived as `data: null`, and
       * `prof2`/`con2` ending up null falls through to the "You're almost
       * there" screen 900 lines down, whose only button goes to
       * /contractor-onboarding. So a verified contractor with jobs and money in
       * flight was told to go and sign up again, on a transient network error.
       * That is the endless loop the owner reported, reached from the data side
       * rather than the routing side.
       *
       * WHICH ERRORS ARE FATAL IS A JUDGEMENT AND IT IS WRITTEN DOWN HERE.
       * Fatal = the read decides which SCREEN you see, or hides money:
       * `profiles`/`contractors` (identity — their absence routes to
       * onboarding), `jobs` (the work and the balances), `disputes` (a claim
       * against this pro's money), `list_open_jobs` (an empty Find Work tab is
       * indistinguishable from no work available, which costs them income).
       * Not fatal = portfolio, reviews, the bid count and the earnings rollup:
       * each already has a `?? []` / `?? 0` fallback and none of them changes
       * what the page claims about money. A flaky cosmetic read must not blank
       * a dashboard someone is trying to get paid from.
       */
      /*
       * THREE OUTCOMES, NOT TWO — `readAuthUser()` separates "signed out" from
       * "couldn't tell"; a signed-out getUser() resolves WITH an error, so
       * testing for one would tell a signed-out visitor their jobs are safe and
       * offer a refresh that can never work. See src/lib/authRead.ts.
       *
       * Signed out falls through as before (ProtectedRoute and the getSession
       * effect above both own that case). An unreadable session shows the
       * error+Retry screen rather than the finish-setup screen, whose only
       * button goes to /contractor-onboarding — which is what used to greet an
       * established pro with jobs in flight after one bad network moment.
       */
      const who = await readAuthUser();
      if (who.kind === "unknown") { setLoadError(true); setLoading(false); return; }
      if (who.kind === "signedOut") { setLoading(false); return; }
      const user = { id: who.userId };
      // All six reads key only off user.id, so fire them in parallel instead of
      // waiting on each round-trip in sequence.
      const [
        { data: prof, error: eProf },
        { data: con, error: eCon },
        { data: pf },
        { data: jobs, error: eJobs },
        { data: open, error: eOpen },
        { data: revs },
        { data: disp, error: eDisp },
        { data: earnStats },
        { count: bidsCnt },
      ] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
        supabase.from("contractors").select("*").eq("id", user.id).maybeSingle(),
        supabase.from("portfolio_items").select("*").eq("contractor_id", user.id).order("created_at", { ascending: false }),
        supabase.from("jobs")
          .select("*, request:client_requests!jobs_request_id_fkey(service_needed, job_description, preferred_schedule, location, photo_path, estimated_quote, quote_notes, vehicle_details, recurring, recurring_frequency, budget_min, budget_max, budget_flexible), client:profiles!jobs_client_id_fkey(first_name)")
          .eq("contractor_id", user.id).order("created_at", { ascending: false }),
        supabase.rpc("list_open_jobs"),
        supabase.from("reviews")
          .select("*, client:profiles!reviews_client_id_fkey(first_name)")
          .eq("contractor_id", user.id)
          .order("created_at", { ascending: false }),
        supabase.from("disputes")
          .select("*")
          .eq("contractor_id", user.id)
          .order("created_at", { ascending: false }),
        supabase.rpc("get_contractor_earnings_stats"),
        supabase.from("bids").select("id", { count: "exact", head: true }).eq("contractor_id", user.id),
      ]);

      // The five load-bearing reads, checked BEFORE the self-repair below —
      // ensure_profile() repairs an account that is genuinely incomplete, and
      // running it because a query timed out would be acting on a wrong answer.
      if (eProf || eCon || eJobs || eDisp || eOpen) { setLoadError(true); setLoading(false); return; }

      // Half-finished signup (e.g. Google one-tap / email-only account): self-repair
      // the account so the dashboard loads and the rest can be completed from the
      // Profile tab, instead of blocking them out. Reaching here now means the
      // rows are genuinely ABSENT, not unreadable.
      let prof2 = prof, con2 = con;
      if (!prof2 || !con2) {
        try {
          const { data: role } = await supabase.rpc("ensure_profile", { p_role: "contractor" });
          clearMyProfile();  // a profile row now exists where it didn't
          if (role && role !== "contractor") {
            // dashboardFor(), not a local ternary — see the twin comment in
            // ClientDashboard. These two had drifted into mirror images of each
            // other, each correct only because of the guard above it.
            setLocation(dashboardFor(role));
            return;
          }
          const [{ data: p2, error: e2 }, { data: c2, error: e3 }] = await Promise.all([
            supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
            supabase.from("contractors").select("*").eq("id", user.id).maybeSingle(),
          ]);
          // The repair ran; if the re-read fails we do not know whether it
          // worked, and "finish setting up" would be a guess. Say so instead.
          if (e2 || e3) { setLoadError(true); setLoading(false); return; }
          prof2 = p2; con2 = c2;
        } catch { /* fall through to the finish-setup screen */ }
      }
      setProfile(prof2);
      setContractor(con2);
      setBidsCount(bidsCnt ?? 0);
      setEarn(earnStats ?? null);
      // Bid threads are NOT loaded here any more — `useBidThreads` owns that list,
      // keeps it live and reloads it itself. A manual fetch here would race the
      // hook and go stale again the moment a message arrived.
      // Speed-to-lead: own median first-response time (fire-and-forget; null = not enough bids yet)
      supabase.rpc("contractor_response_stats")
        .then(({ data }: any) => { const r = (data ?? [])[0]; setRespMins(r ? Number(r.median_minutes) : null); });
      // Job costing: own expense rows (fire-and-forget; RLS scopes to this contractor).
      // A failed read used to be indistinguishable from "no costs logged", which
      // hides the real-profit rollup and invites the pro to re-enter costs they
      // already have. Flag it so the earnings tab can say so instead.
      supabase.from("job_expenses").select("*").order("created_at", { ascending: false })
        .then(({ data, error }: any) => {
          if (error) { setExpensesFailed(true); return; }
          setExpensesFailed(false);
          setExpenses((data ?? []) as JobExpense[]);
        });
      { const wg = (earnStats as { weekly_goal?: number | null } | null)?.weekly_goal; setGoalInput(wg ? String(wg) : ""); }
      setGoogleUrl(con2?.google_reviews_url ?? "");
      // Sync live Stripe payout status (no account.updated webhook needed) and
      // capture what Stripe is still waiting on, so the banner can name the
      // actual missing step instead of a vague "setup isn't finished".
      if (con2?.stripe_account_id && !con2?.stripe_payouts_enabled) {
        supabase.functions.invoke("refresh-connect-status", { body: {} })
          .then(({ data }: any) => {
            if (data && (data.payouts_enabled != null)) {
              setContractor((c: any) => c ? { ...c, stripe_charges_enabled: !!data.charges_enabled, stripe_payouts_enabled: !!data.payouts_enabled } : c);
              setStripeNeeds({
                requirements: Array.isArray(data.requirements) ? data.requirements : [],
                pending: Array.isArray(data.pending_verification) ? data.pending_verification : [],
                disabled_reason: data.disabled_reason ?? null,
              });
            }
          })
          .catch(() => {});
      }
      setPortfolio(pf ?? []);
      const enriched = jobs ?? [];
      setMyJobs(enriched);
      loadContracts(enriched.map((j: any) => j.id));
      if (enriched.length > 0) setActiveJobId(enriched[0].id);
      setAvailableJobs(open ?? []);
      setMyReviews(revs ?? []);
      const dmap: Record<string, any> = {};
      for (const d of (disp ?? [])) { if (!dmap[d.job_id]) dmap[d.job_id] = d; }
      setDisputes(dmap);
      // Sign the client's claim photos so the contractor can see the evidence.
      const allPaths = (disp ?? []).flatMap((d: any) => d.photo_paths ?? []);
      if (allPaths.length > 0) {
        const signed: Record<string, string> = {};
        for (const p of allPaths) {
          const { data: u } = await supabase.storage.from("problem-photos").createSignedUrl(p, 3600);
          if (u?.signedUrl) signed[p] = u.signedUrl;
        }
        setClaimPhotos(signed);
      }
      } catch {
        setLoadError(true);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  useEffect(() => {
    if (contractor) setPricingForm({
      hourly: contractor.hourly_rate != null ? String(contractor.hourly_rate) : "",
      callout: contractor.min_callout != null ? String(contractor.min_callout) : "",
      gst: contractor.gst_number ?? "",
    });
  }, [contractor?.id]);

  const [helpOpen, setHelpOpen] = useState(false);
  const [bugOpen, setBugOpen] = useState(false);
  // Account actions moved to the TopNav gear, which can't reach this page's
  // state — it dispatches, we listen (same pattern as `ff:open-settings`).
  useEffect(() => {
    const help = () => setHelpOpen(true);
    const bug = () => setBugOpen(true);
    window.addEventListener("ff:request-help", help);
    window.addEventListener("ff:report-bug", bug);
    return () => {
      window.removeEventListener("ff:request-help", help);
      window.removeEventListener("ff:report-bug", bug);
    };
  }, []);
  // Walkthrough-first flow: free site visit before the priced estimate.
  const [wtForm, setWtForm] = useState({ when:"", note:"" });
  const [wtOpen, setWtOpen] = useState(false);

  // Format a timestamp as LOCAL "YYYY-MM-DDTHH:mm" for datetime inputs.
  // (toISOString() is UTC — it used to prefill Calgary times 6–7h late.)
  const toLocalInput = (iso: string) => {
    const t = new Date(iso);
    if (isNaN(t.getTime())) return "";
    t.setMinutes(t.getMinutes() - t.getTimezoneOffset());
    return t.toISOString().slice(0, 16);
  };

  const openJob = (job: any) => {
    if (activeJobId === job.id) { setActiveJobId(null); return; }
    setActiveJobId(job.id);
    setProposeForm({
      when: job.scheduled_at ? toLocalInput(job.scheduled_at) : "",
      amount: job.amount != null ? String(job.amount) : "",
      notes: job.notes ?? "",
      labour: job.labour_amount != null ? String(job.labour_amount) : "",
      parts: job.parts_amount != null ? String(job.parts_amount) : "",
      callout: job.callout_fee != null ? String(job.callout_fee) : "",
      subject: !!job.subject_to_inspection,
      price_low: job.price_low != null ? String(job.price_low) : "",
      price_high: job.price_high != null ? String(job.price_high) : "",
      used_base_price: !!job.used_base_price,
      items: Array.isArray(job.quote_items) ? job.quote_items.map((i: any) => ({ label: String(i.label ?? ""), amount: i.amount != null ? String(i.amount) : "" })) : [],
    });
    setWtForm({ when: job.walkthrough_at ? toLocalInput(job.walkthrough_at) : "", note: job.walkthrough_note ?? "" });
    setWtOpen(false);
  };

  /**
   * Open a conversation from the inbox. The real job row is preferred so the
   * chat's context strip and quick actions have everything, but the inbox can
   * legitimately list a job this tab hasn't loaded (a finished one, say) — in
   * that case a stub built from the conversation row is enough for the drawer,
   * which reads its own messages regardless.
   */
  const openConversation = (c: Conversation) => {
    // A bid row FIRST, before any job lookup. Its `job_id` is the synthetic
    // `bid:<request>:<pro>` key, which matches no job and is not a uuid — falling
    // through would open JobChat on an id every query would reject.
    if (c.kind === "bid" && c.request_id && profile) {
      setBidChat({
        requestId: c.request_id,
        name: c.other_name ?? c.other_company ?? "Client",
        title: c.service_needed,
      });
      if (c.unread > 0) void bid.markRead(c.request_id, profile.id);
      return;
    }
    const real = myJobs.find(j => j.id === c.job_id);
    setChatJob(real ?? {
      id: c.job_id,
      status: c.job_status,
      scheduled_at: c.scheduled_at,
      amount: c.amount,
      client: { first_name: c.other_name?.split(" ")[0] ?? null },
      request: { service_needed: c.service_needed, location: c.location },
    });
    // Optimistic — the badge clears now, the server catches up.
    if (c.unread > 0) void markConvRead(c.job_id);
  };

  // ── Notification deep links ─────────────────────────────────────────────────
  // Tapping a 🔔 lands here two ways: from another page it navigates with
  // ?tab=&job=, and from this page (where the bell usually lives) wouter would
  // treat the same path as a no-op, so the bell fires ff:dash-nav instead.
  const applyDashNav = (d: DashNavDetail) => {
    if (d.tab && CONTRACTOR_NAV.some(i => i.key === d.tab)) {
      setActiveTab(d.tab as any);
      setJobFilter(null); // a stage filter could otherwise hide the job we're opening
    }
    if (d.jobId) setPendingJobId(d.jobId);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  useEffect(() => {
    const first = readDashNavFromUrl();
    if (first.tab || first.jobId) { applyDashNav(first); clearDashNavFromUrl(); }
    const onNav = (e: Event) => applyDashNav((e as CustomEvent<DashNavDetail>).detail ?? {});
    window.addEventListener(DASH_NAV_EVENT, onNav);
    return () => window.removeEventListener(DASH_NAV_EVENT, onNav);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Once the jobs are in, expand the one the notification named and scroll to it.
  useEffect(() => {
    if (!pendingJobId || !myJobs.length) return;
    const job = myJobs.find(j => j.id === pendingJobId);
    setPendingJobId(null);
    if (!job) return; // not one of theirs (or already gone) — the tab switch stands
    if (activeJobId !== job.id) openJob(job);
    setTimeout(() => {
      document.getElementById("job-" + job.id)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingJobId, myJobs]);
  const proposeWalkthrough = async (job: any) => {
    if (!wtForm.when) { notify("Pick a date and time for the walkthrough."); return; }
    setBusyJobId(job.id);
    const iso = new Date(wtForm.when).toISOString();
    const { error } = await supabase.rpc("propose_walkthrough", { p_job_id: job.id, p_at: iso, p_note: wtForm.note || null });
    setBusyJobId(null);
    if (error) { notify("Couldn't propose the walkthrough: " + error.message); return; }
    setMyJobs(prev => prev.map(j => j.id === job.id ? { ...j, walkthrough_proposed_at: new Date().toISOString(), walkthrough_at: iso, walkthrough_note: wtForm.note || null, walkthrough_approved_at: null, walkthrough_done_at: null } : j));
    setWtOpen(false);
    notify("Walkthrough proposed — the client will confirm the time.", "ok");
  };
  const completeWalkthrough = async (job: any) => {
    setBusyJobId(job.id);
    const { error } = await supabase.rpc("complete_walkthrough", { p_job_id: job.id });
    setBusyJobId(null);
    if (error) { notify("Couldn't mark the walkthrough done: " + error.message); return; }
    setMyJobs(prev => prev.map(j => j.id === job.id ? { ...j, walkthrough_done_at: new Date().toISOString() } : j));
    notify("Walkthrough done — now send your estimate below.", "ok");
  };
  const proposeSchedule = async (job: any) => {
    if (!proposeForm.when) { notify("Pick a date and time first."); return; }
    const cleanItems = (proposeForm.items || []).filter(i => i.label.trim() && i.amount !== "" && !isNaN(Number(i.amount)));
    if ((proposeForm.items || []).some(i => i.label.trim() && (i.amount === "" || isNaN(Number(i.amount))))) { notify("Give every optional add-on a price (or remove it)."); return; }
    setBusyJobId(job.id);
    const whenIso = new Date(proposeForm.when).toISOString();
    const ptotal = quoteTotal(proposeForm);
    const quoteItems = cleanItems.length ? cleanItems.map(i => ({ label: i.label.trim(), amount: Number(i.amount) })) : null;
    const { error } = await supabase.rpc("propose_job_schedule", {
      p_job_id: job.id,
      p_scheduled_at: whenIso,
      p_amount: ptotal,
      p_notes: proposeForm.notes || null,
      p_labour: proposeForm.labour ? Number(proposeForm.labour) : null,
      p_parts: proposeForm.parts ? Number(proposeForm.parts) : null,
      p_callout: proposeForm.callout ? Number(proposeForm.callout) : null,
      p_subject_to_inspection: !!proposeForm.subject,
      p_price_low: proposeForm.price_low ? Number(proposeForm.price_low) : null,
      p_price_high: proposeForm.price_high ? Number(proposeForm.price_high) : null,
      p_used_base_price: !!proposeForm.used_base_price,
      p_quote_items: quoteItems,
    });
    setBusyJobId(null);
    if (error) { notify("Couldn't send proposal: " + error.message); return; }
    setMyJobs(prev => prev.map(j => j.id === job.id ? { ...j, scheduled_at: whenIso, amount: ptotal != null ? ptotal : j.amount, labour_amount: proposeForm.labour ? Number(proposeForm.labour) : null, parts_amount: proposeForm.parts ? Number(proposeForm.parts) : null, callout_fee: proposeForm.callout ? Number(proposeForm.callout) : null, subject_to_inspection: !!proposeForm.subject, quote_items: quoteItems ? quoteItems.map(i => ({ ...i, optional: true, accepted: null })) : null, schedule_proposed_at: new Date().toISOString(), client_approved_at: null } : j));
  };
  // Tap-to-navigate: opens the job address in Google Maps (app on mobile, web on desktop).
  const mapsUrl = (addr: string) =>
    "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(addr);

  const onMyWay = async (job: any) => {
    setBusyJobId(job.id);
    const { error } = await supabase.rpc("contractor_on_my_way", { p_job_id: job.id });
    setBusyJobId(null);
    if (error) { notify("Couldn't update: " + error.message); return; }
    setMyJobs(prev => prev.map(j => j.id === job.id ? { ...j, on_my_way_at: new Date().toISOString() } : j));
    notify("We let the client know you're on your way.", "ok");
  };
  const acceptReschedule = async (job: any) => {
    setBusyJobId(job.id);
    const { error } = await supabase.rpc("contractor_accept_reschedule", { p_job_id: job.id });
    setBusyJobId(null);
    if (error) { notify("Couldn't accept the new time: " + error.message); return; }
    setMyJobs(prev => prev.map(j => j.id === job.id ? { ...j, status: "scheduled", client_approved_at: new Date().toISOString(), reschedule_accepted_at: new Date().toISOString(), client_rescheduled_at: null } : j));
    notify("New time accepted — the client's been notified.", "ok");
  };
  // JobPhotos writes to the DB itself; mirror it locally so the "still needs a
  // photo" prompts clear immediately instead of waiting for a reload.
  const patchJobPhoto = (jobId: string, kind: "before" | "after", path: string) => {
    const col = kind === "before" ? "before_photo_path" : "completion_photo_path";
    setMyJobs(prev => prev.map(j => j.id === jobId ? { ...j, [col]: path } : j));
  };
  const markComplete = async (job: any) => {
    // Photos are saved as they're taken, so by here they're already on the job.
    // Check first for a friendly nudge — mark_job_complete enforces it anyway.
    const miss = photosMissing(job);
    if (miss.length) {
      notify("Add " + miss.join(" and ") + " first — the client can't confirm and release your payment without it.");
      return;
    }
    if (!(await askConfirm({
      title: "Mark job complete?",
      message: "The client will be asked to confirm the work and release your payment. Make sure the job is fully done before marking it complete.",
      confirmLabel: "Yes, mark complete",
      danger: false,
    }))) return;
    setBusyJobId(job.id);
    try {
      const { error } = await supabase.rpc("mark_job_complete", { p_job_id: job.id, p_photo_path: null });
      if (error) throw error;
      setMyJobs(prev => prev.map(j => j.id === job.id ? { ...j, status: "pending_confirmation", contractor_completed_at: new Date().toISOString() } : j));
    } catch (e: any) {
      notify("Couldn't mark complete: " + (e.message || e));
    } finally {
      setBusyJobId(null);
    }
  };
  const withdrawJob = async (job: any) => {
    if (!(await askConfirm({
      title: "Withdraw from this job?",
      message: "The job goes back to the open pool. Everything attached to it is permanently removed — your chat history, the service agreement, any photos, logged costs and tracked time. If the client has already paid, you can't withdraw: message them to sort it out, or email hello@freddyfixit.ca.",
      confirmLabel: "Yes, withdraw",
      danger: true,
    }))) return;
    setBusyJobId(job.id);
    const { error } = await supabase.rpc("withdraw_job", { p_job_id: job.id });
    setBusyJobId(null);
    if (error) { notify("Couldn't withdraw: " + error.message); return; }
    setMyJobs(prev => prev.filter(j => j.id !== job.id));
    setActiveJobId(null);
  };
  const saveGoogleUrl = async () => {
    setBusyPf(true);
    const { error } = await supabase.from("contractors").update({ google_reviews_url: googleUrl || null }).eq("id", profile.id);
    setBusyPf(false);
    if (error) { notify("Couldn't save link: " + error.message); return; }
    setContractor((c: any) => ({ ...c, google_reviews_url: googleUrl || null }));
  };
  const pfUrl = (path: string) => supabase.storage.from("portfolio-photos").getPublicUrl(path).data.publicUrl;
  const addPortfolioItem = async () => {
    if (!pfForm.file) { notify("Choose a photo first."); return; }
    setBusyPf(true);
    try {
      const small = await compressImage(pfForm.file, "photo");
      const ext = (small.name.split(".").pop() || "jpg").toLowerCase();
      const path = profile.id + "/" + crypto.randomUUID() + "." + ext;
      const { error: upErr } = await supabase.storage.from("portfolio-photos").upload(path, small, { contentType: small.type || undefined });
      if (upErr) throw upErr;
      const { data: row, error } = await supabase.from("portfolio_items")
        .insert({ contractor_id: profile.id, title: pfForm.title || null, description: pfForm.description || null, photo_path: path })
        .select().single();
      if (error) throw error;
      setPortfolio(prev => [row, ...prev]);
      setPfForm({ title:"", description:"", file:null });
    } catch (e: any) { notify("Couldn't add: " + (e.message || e)); }
    finally { setBusyPf(false); }
  };
  // Opt in/out of jobs outside the pro's listed trades (the "Other" specialty).
  const setOpenToOther = async (on: boolean) => {
    const prev: string[] = contractor?.specialties ?? [];
    const next = on ? Array.from(new Set([...prev, "Other"])) : prev.filter(sp => sp !== "Other");
    setContractor((c: any) => ({ ...c, specialties: next })); // optimistic
    const { error } = await supabase.from("contractors").update({ specialties: next }).eq("id", profile.id);
    if (error) {
      setContractor((c: any) => ({ ...c, specialties: prev })); // roll back on failure
      notify("Couldn't save that — please try again.");
    }
  };
  const deletePortfolioItem = async (item: any) => {
    if (!window.confirm("Remove this portfolio item?")) return;
    const { error } = await supabase.from("portfolio_items").delete().eq("id", item.id);
    if (error) { notify("Couldn't remove: " + error.message); return; }
    if (item.photo_path) supabase.storage.from("portfolio-photos").remove([item.photo_path]);
    setPortfolio(prev => prev.filter(p => p.id !== item.id));
  };
  const placeBid = async (r: any) => {
    const f = bidForm[r.id] || { amount:"", message:"" };
    const wt = !!f.walkthrough;
    let total = wt ? null : quoteTotal(f);
    if (!wt && total == null && r.my_amount != null) total = Number(r.my_amount);
    if (!wt && total == null) { notify("Enter your bid amount or an itemised breakdown."); return; }
    // `place_bid` only rejects a NULL price, so an all-zero breakdown would be
    // accepted as a $0 bid server-side. Browser-side money predicates are
    // deliberately stricter than the server — and this is the one case the
    // typed-total field no longer covers, since it's hidden while a breakdown
    // line is filled. The note in its place says how to get back to typing one.
    if (!wt && !(Number(total) > 0)) { notify("Your bid needs to be more than $0 — fill in the labour, parts or call-out amounts, or clear them and type one price."); return; }
    // A walkthrough-first bid carries no firm price, so the ballpark range IS the
    // number the client compares. place_bid enforces all three of these server-side
    // too; checking here means the pro sees our wording, not a raw Postgres error.
    const lo = f.price_low !== undefined && f.price_low !== "" ? Number(f.price_low) : null;
    const hi = f.price_high !== undefined && f.price_high !== "" ? Number(f.price_high) : null;
    if (wt) {
      if (lo == null || hi == null || !isFinite(lo) || !isFinite(hi)) {
        notify("A walkthrough bid still needs a ballpark range — the client has nothing to compare without one."); return;
      }
      if (lo <= 0 || hi <= 0) { notify("Your ballpark range needs to be more than zero."); return; }
      if (hi < lo) { notify("Your ballpark high can't be below the low."); return; }
    } else if (lo != null && hi != null && hi < lo) {
      notify("Your estimated range high can't be below the low."); return;
    }
    // Terms gate LAST, after every piece of this form's own validation, so a pro
    // who is about to be told "enter your bid amount" isn't handed a terms sheet
    // first. Fails open — see src/lib/terms.ts. A false here means they saw the
    // sheet and declined; abandon quietly, no notify().
    if (!(await ensureTermsAccepted("bid"))) return;
    setBusyBid(r.id);
    const msg = f.message !== undefined ? f.message : (r.my_message ?? "");
    const { error } = await supabase.rpc("place_bid", {
      p_request_id: r.id,
      p_amount: total,
      p_message: msg || null,
      p_labour: wt ? null : (f.labour ? Number(f.labour) : null),
      p_parts: wt ? null : (f.parts ? Number(f.parts) : null),
      p_callout: wt ? null : (f.callout ? Number(f.callout) : null),
      p_assumptions: f.assumptions || null,
      p_subject_to_inspection: !!f.subject,
      p_price_low: lo,
      p_price_high: hi,
      p_used_base_price: wt ? false : !!f.used_base_price,
      p_walkthrough: wt,
    });
    setBusyBid(null);
    if (error) { notify("Couldn't place bid: " + error.message); return; }
    const hadBid = r.my_amount != null || r.my_walkthrough;
    setAvailableJobs(prev => prev.map(x => x.id === r.id
      ? { ...x, my_amount: total, my_message: msg || null, my_walkthrough: wt, my_price_low: lo, my_price_high: hi, bid_count: hadBid ? x.bid_count : (x.bid_count ?? 0) + 1 }
      : x));
    setBidOpen(prev => ({ ...prev, [r.id]: false }));
    notify(hadBid ? "Your bid has been updated." : "Your bid has been placed.", "ok");
  };

  const setBid = (id: string, patch: any) => setBidForm(p => ({ ...p, [id]: { ...{ amount:"", message:"" }, ...(p[id] ?? {}), ...patch } }));

  // ── "Edit bid" reads the BID ROW, and that is the whole fix ─────────────────
  // `place_bid` is a full-overwrite upsert with no coalesce, so whatever this
  // form holds is what the bid becomes. The form used to open seeded from the
  // open-jobs row, and `list_open_jobs` carries only `my_amount`, `my_message`
  // and the range — NOT the labour/parts/call-out split, the assumptions, or
  // `subject_to_inspection`. So a pro who pressed "Edit bid" to reword their
  // message and pressed "Update bid" silently erased their itemisation and
  // their assumptions. No error, and the only surface that would have shown
  // them the loss is the printable quote.
  //
  // Fixing it server-side with a coalesce was the wrong direction: it would
  // make CLEARING a field impossible, which is a second silent failure aimed
  // the other way. The form has to hold the truth before it can overwrite it.
  //
  // This deliberately reuses the select shape and the failed-read-vs-no-row
  // split from `openQuote` below — same question, same two sentences, because
  // "we couldn't tell" and "there is no bid" are not fixed by the same action.
  // A failed read opens NOTHING: opening an empty form on an existing bid is
  // precisely the data loss this exists to stop.
  const [editBidBusy, setEditBidBusy] = useState<string | null>(null);
  const editBid = async (r: any) => {
    const me = contractor?.id;
    if (!me) { notify("We couldn't tell which account you're signed in as — refresh the page and try again."); return; }
    setEditBidBusy(r.id);
    try {
      const { data: b, error } = await supabase.from("bids")
        .select("amount, labour_amount, parts_amount, callout_fee, assumptions, message, price_low, price_high, subject_to_inspection, walkthrough_requested")
        .eq("request_id", r.id).eq("contractor_id", me).maybeSingle();
      if (error) { notify("We couldn't load your bid just now — refresh the page and try again."); return; }
      if (!b) { notify("We couldn't find your bid on this job. If you just placed it, refresh the page."); return; }
      const str = (x: any) => (x == null ? "" : String(x));
      setBidForm(p => ({ ...p, [r.id]: {
        amount: str(b.amount),
        message: b.message ?? "",
        labour: str(b.labour_amount),
        parts: str(b.parts_amount),
        callout: str(b.callout_fee),
        assumptions: b.assumptions ?? "",
        subject: !!b.subject_to_inspection,
        price_low: str(b.price_low),
        price_high: str(b.price_high),
        // Not read back from the row: the pro re-states it if they want it,
        // and `place_bid` records it as false otherwise. Carrying a stale
        // "used the base price" claim through an edit that changed the price
        // would be a false statement on the bid.
        used_base_price: false,
        walkthrough: !!b.walkthrough_requested,
      } }));
      setBidOpen(prev => ({ ...prev, [r.id]: true }));
    } finally {
      setEditBidBusy(null);
    }
  };

  // Contractor proposes a price change at any live stage, up until payout.
  // On an unpaid job the client just re-approves the schedule; on a held job the
  // change is queued for the client to approve (and pay any top-up) before release.
  const requestRequote = async (job: any) => {
    const f = requoteForm[job.id] || { amount:"", reason:"", labour:"", parts:"", callout:"", subject:false };
    if (!f.reason || !f.reason.trim()) { notify("Add a short reason so the client understands the change."); return; }
    const total = quoteTotal(f);
    if (total == null) { notify("Enter the new price or an itemised breakdown."); return; }
    setBusyJobId(job.id);
    const { data, error } = await supabase.rpc("propose_price_change", {
      p_job_id: job.id,
      p_amount: total,
      p_reason: f.reason,
      p_labour: f.labour ? Number(f.labour) : null,
      p_parts: f.parts ? Number(f.parts) : null,
      p_callout: f.callout ? Number(f.callout) : null,
      p_subject_to_inspection: !!f.subject,
      p_price_low: f.price_low ? Number(f.price_low) : null,
      p_price_high: f.price_high ? Number(f.price_high) : null,
      p_used_base_price: !!f.used_base_price,
    });
    setBusyJobId(null);
    if (error) { notify("Couldn't send price change: " + error.message); return; }
    if (data === "pending_client_approval") {
      // Held job — queued for the client. Show the pending banner; price applies once they approve.
      const pending = {
        amount: total, reason: f.reason,
        labour: f.labour ? Number(f.labour) : null,
        parts: f.parts ? Number(f.parts) : null,
        callout: f.callout ? Number(f.callout) : null,
        subject: !!f.subject,
        price_low: f.price_low ? Number(f.price_low) : null,
        price_high: f.price_high ? Number(f.price_high) : null,
        used_base_price: !!f.used_base_price,
      };
      setMyJobs(prev => prev.map(j => j.id === job.id ? { ...j, price_change_pending: pending, price_change_proposed_at: new Date().toISOString() } : j));
    } else {
      // Unpaid job — back to the normal approve-the-schedule flow at the new price.
      setMyJobs(prev => prev.map(j => j.id === job.id ? { ...j, status: "assigned", amount: total, client_approved_at: null, schedule_proposed_at: new Date().toISOString() } : j));
    }
    setRequoteOpen(o => ({ ...o, [job.id]: false }));
  };

  // Withdraw a price change the pro proposed themselves. The optimistic update
  // clears both columns, matching exactly what the RPC writes, so the banner
  // collapses back to the "Request a change" link with no refetch.
  const withdrawPriceChange = async (job: any) => {
    if (!(await askConfirm({
      title: "Withdraw this price change?",
      message: "The client will be told it is withdrawn and the price you both agreed to stays in place. You can always send a new revised estimate afterwards.",
      confirmLabel: "Withdraw it",
      danger: false,
    }))) return;
    setBusyJobId(job.id);
    const { error } = await supabase.rpc("withdraw_price_change", { p_job_id: job.id });
    setBusyJobId(null);
    if (error) { notify("Couldn't withdraw it: " + error.message); return; }
    setMyJobs(prev => prev.map(j => j.id === job.id ? { ...j, price_change_pending: null, price_change_proposed_at: null } : j));
  };

  // The CLIENT's service-fee rate, needed so the pro can see the client's real
  // total on a price change. Only a fallback — `priceChangeMath` prefers the
  // rate the client actually agreed to (`client_fee / amount`) whenever the job
  // has been charged, because re-rating a live job at the current platform rate
  // would move the goalposts mid-job.
  const [feeRate, setFeeRate] = useState<number | null>(null);
  useEffect(() => { getFeeRate().then(r => { if (r.ok) setFeeRate(r.rate); }); }, []);

  // One money row, so the pending banner and the live preview punctuate alike.
  // Deliberately a local presentational helper rather than a shared component:
  // what MUST be shared between the two sides of a price change is the
  // arithmetic, and that lives in src/lib/priceChange.ts.
  const pcRow = (labelText: string, value: string, opts?: { strong?: boolean; color?: string; top?: boolean }) => (
    <div style={{
      display:"flex", justifyContent:"space-between", alignItems:"baseline", gap:"1rem",
      padding:".5rem 0",
      ...(opts?.top ? { marginTop:".35rem", paddingTop: "var(--ff-s3)", borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .14)" } : null),
    }}>
      <span style={{ fontSize:".84rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.45 }}>{labelText}</span>
      <span style={{
        fontSize: opts?.strong ? ".98rem" : ".88rem",
        fontWeight: opts?.strong ? 700 : 600,
        color: opts?.color ?? "var(--ff-text)",
        whiteSpace:"nowrap" as const,
      }}>{value}</span>
    </div>
  );

  // Reusable "adjust the price" block. Shown at every live stage (scheduled,
  // in_progress, pending_confirmation) until the money is released to the pro.
  const renderPriceChange = (job: any) => {
    if (job.payment_status === "released") return null;
    // Milestone jobs are priced per stage (MilestonePanel) — the whole-job price
    // change RPC rejects them, so don't offer a form that can only fail.
    if (job.is_milestone) return null;
    const rf = requoteForm[job.id] || { amount:"", reason:"", labour:"", parts:"", callout:"", subject:false };
    const setRf = (patch: any) => setRequoteForm(o => ({ ...o, [job.id]: { ...rf, ...patch } }));
    const pending = job.price_change_pending;
    return (
      <div style={{ borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .07)", paddingTop: "var(--ff-s3)" }}>
        {pending ? (() => {
          /* THE PRO'S HALF OF THE SAME ARITHMETIC (rebuilt 2026-11-07).
             This banner used to be one concatenated sentence carrying a raw
             unformatted `pending.amount` and nothing else — no service fee, no
             client total, no payout. So the pro proposing a change could not
             answer the first question the client asks them in chat ("what am I
             actually paying now?"), and the two sides were reading different
             numbers off different screens. Both sides now compute from
             src/lib/priceChange.ts, so they cannot disagree to the cent.

             MONEY GUARDS: none. Display only — no reads, no writes. */
          const pc = priceChangeMath({ ...job, payment_status: "held", price_change_pending: pending }, feeRate ?? 0.03);
          if (!pc) return null;
          const paidInFull = jobFullyFunded(job);
          const payout = commission == null ? null : Math.round(pc.newPrice * (1 - commission) * 100) / 100;
          return (
            <div style={{ borderRadius:"14px", border:"1px solid rgba(var(--ff-warn-rgb), .34)", background:"rgba(var(--ff-warn-rgb), .07)", padding:"1.1rem 1.1rem 1.2rem" }}>
              <div style={{ display:"flex", alignItems:"flex-start", gap:".6rem", marginBottom: "var(--ff-s4)" }}>
                <Ic name="clock" size={16} color="var(--ff-warn)" style={{ marginTop:2, flexShrink:0 }} />
                <div>
                  <div style={{ fontFamily:"var(--ff-font-head, inherit)", fontSize:"1rem", color:"var(--ff-text)", letterSpacing:".01em" }}>
                    Waiting on the client to approve {pcMoney(pc.newPrice)}
                  </div>
                  <div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .7)", lineHeight:1.5, marginTop: "var(--ff-s1)" }}>
                    The agreed price is still {pcMoney(pc.oldPrice)} until they do. Keep working to the original scope until you hear back.
                  </div>
                </div>
              </div>

              {pending.reason ? (
                <div style={{ borderLeft:"3px solid var(--ff-warn)", paddingLeft:".75rem", margin:"0 0 .95rem", fontSize:".82rem", color:"rgba(var(--ff-muted), .85)", lineHeight:1.6 }}>
                  {pending.reason}
                </div>
              ) : null}

              <div style={{ background:"rgba(var(--ff-fg), .035)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", borderRadius:"11px", padding:".75rem .85rem" }}>
                {pcRow("New job price", pcMoney(pc.newPrice))}
                {pcRow("Client service fee (" + pcRateLabel(pc.rate) + ")", pcMoney(pc.newFee))}
                {pcRow("What the client pays in total", pcMoney(pc.newTotal), { top:true })}
                {payout != null ? pcRow("Your payout after commission", pcMoney(payout), { top:true, strong:true }) : null}
              </div>

              <div style={{ fontSize:".79rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.6, marginTop: "var(--ff-s4)" }}>
                {paidInFull
                  ? "They have already paid this job in full, so when they approve they are taken straight to a checkout for the " + pcMoney(pc.balanceOwed) + " difference. Nothing reaches you until that clears."
                  : "They have paid " + pcMoney(pc.funded) + " so far. Nothing extra is charged today — the balance they settle at the end becomes " + pcMoney(pc.balanceOwed) + "."}
              </div>

              {/* THE INVERSE THE PRO NEVER HAD (2026-11-07). propose_price_change
                  had no undo for the person who called it, so a wrong figure — or
                  one the pro and client talked out of in chat — sat 'pending'
                  forever. run_reminders step 6 kept nudging the client about a
                  number the pro no longer wanted, and the only exits were the
                  client approving a price nobody intended or declining it, which
                  records the pro as declined when they actually withdrew.
                  `withdraw_price_change` is the contractor-side twin of
                  `decline_price_change`; it touches none of the four payout
                  guards. */}
              <div style={{ marginTop:"1rem", paddingTop: "var(--ff-s4)", borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .1)" }}>
                <button
                  disabled={busyJobId === job.id}
                  onClick={() => withdrawPriceChange(job)}
                  style={{ background:"none", border:"none", color:"rgba(var(--ff-muted), .8)", fontFamily:"inherit", fontSize:".8rem", fontWeight:600, cursor:"pointer", padding:0, textDecoration:"underline" }}
                >
                  {busyJobId === job.id ? "Withdrawing…" : "Withdraw this price change"}
                </button>
                <div style={{ fontSize:".76rem", color:"rgba(var(--ff-muted), .55)", lineHeight:1.55, marginTop:".35rem" }}>
                  Puts the price back to {pcMoney(pc.oldPrice)} and lets the client know. Use this if you sent the wrong figure, or if you have agreed in the messages to leave it alone.
                </div>
              </div>
            </div>
          );
        })() : !requoteOpen[job.id] ? (
          <button onClick={() => setRequoteOpen(o => ({ ...o, [job.id]: true }))} style={{ background:"none", border:"none", color:"var(--ff-c10)", fontFamily:"inherit", fontSize:".82rem", fontWeight:600, cursor:"pointer", padding:0 }}>
            <Ic name="pencil" size={13} style={{ marginRight:4 }} />Need to adjust the price? Request a change
          </button>
        ) : (
          <div style={{ display:"flex", flexDirection:"column", gap:".75rem" }}>
            <div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .6)", lineHeight:1.45 }}>Send the client a revised estimate. They'll re-approve (and cover any extra) before it takes effect — your chat history stays.</div>
            {/* Be straight with the pro about what a price rise risks. On an
                unpaid job decline_price_reopen genuinely releases them and puts
                the request back in front of the other bids, so the soft copy
                above on its own was misleading. Once money is held the job
                can't be handed away, so say that instead of implying it can. */}
            {(job.payment_status ?? "unpaid") === "unpaid" ? (
              <div style={{ display:"flex", alignItems:"flex-start", gap:".5rem", padding:".7rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-warn-rgb), .10)", border:"1px solid rgba(var(--ff-warn-rgb), .32)" }}>
                <Ic name="alert-triangle" size={14} color="var(--ff-warn)" style={{ marginTop:2, flexShrink:0 }} />
                <div style={{ fontSize:".78rem", color:"var(--ff-text)", lineHeight:1.55 }}>
                  <strong>Raising the price can cost you the job.</strong> Nothing has been paid yet, so the client can decline and re-open the request to the other pros who bid — in one tap, without talking to you first. Only raise it if the work genuinely changed, give the specific reason, and message them about it before you send this.
                </div>
              </div>
            ) : (
              <div style={{ display:"flex", alignItems:"flex-start", gap:".5rem", padding:".7rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .1)" }}>
                <Ic name="info" size={14} color="var(--ff-warn)" style={{ marginTop:2, flexShrink:0 }} />
                <div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.55 }}>
                  The client has already paid on this job, so they can't hand it to another pro. But they can decline the change — you'd finish at the agreed price. Give the specific reason and message them first.
                </div>
              </div>
            )}
            {/* Same honesty fix as the bid form: `quoteTotal(rf)` — which is
                what `requestRequote` sends and what the live preview below
                reads — returns the breakdown sum whenever a line is filled,
                so the typed total stops meaning anything at that moment. */}
            {hasBreakdown(rf)
              ? <ItemisedTotalNote v={rf} />
              : <input type="number" min="0" value={rf.amount} placeholder="New total price $" onChange={e => setRf({ amount: e.target.value })} style={ffInp} />}
            <QuoteBreakdown v={rf} on={setRf} calloutHint={contractor?.min_callout ?? null} price={priceFor(job.request?.service_needed)} />

            {/* LIVE PREVIEW of exactly what the client will be shown.
                The total comes from `quoteTotal(rf)` — the SAME function
                requestRequote sends to propose_price_change — so the preview
                and the proposal can never drift apart. The arithmetic comes
                from src/lib/priceChange.ts, the one module the client panel,
                this form, the price_change email and the e-signed clause all
                read, which is the whole reason it exists. */}
            {(() => {
              const t = quoteTotal(rf);
              if (t == null || !(t > 0)) return null;
              const pv = priceChangeMath({ ...job, payment_status: "held", price_change_pending: { amount: t } }, feeRate ?? 0.03);
              if (!pv) return null;
              const paidInFull = jobFullyFunded(job);
              const payout = commission == null ? null : Math.round(pv.newPrice * (1 - commission) * 100) / 100;
              return (
                <div style={{ borderRadius:"13px", border:"1px dashed rgba(var(--ff-accent-rgb), .4)", background:"rgba(var(--ff-accent-rgb), .05)", padding:"1rem 1rem 1.05rem" }}>
                  <div style={{ fontSize:".7rem", textTransform:"uppercase" as const, letterSpacing:".11em", fontWeight:700, color:"var(--ff-c10)", marginBottom: "var(--ff-s3)" }}>
                    What the client will see
                  </div>
                  <div style={{ background:"rgba(var(--ff-fg), .035)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", borderRadius:"11px", padding:".7rem .8rem" }}>
                    {pcRow("Price they agreed to", pcMoney(pv.oldPrice))}
                    {pv.isIncrease ? pcRow("Increase", "+" + pcMoney(pv.delta)) : pv.isReduction ? pcRow("Reduction", "−" + pcMoney(Math.abs(pv.delta))) : null}
                    {pcRow("New job price", pcMoney(pv.newPrice), { top:true })}
                    {pcRow("Service fee (" + pcRateLabel(pv.rate) + ")", pv.rate === 0 ? "Waived" : pcMoney(pv.newFee))}
                    {pcRow("Their new total", pcMoney(pv.newTotal), { top:true, strong:true })}
                  </div>
                  <div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.6, marginTop:".8rem" }}>
                    {pv.isReduction
                      ? (pv.funded - pv.newTotal > 0.005
                          ? "They have paid " + pcMoney(pv.funded) + ", so " + pcMoney(Math.round((pv.funded - pv.newTotal) * 100) / 100) + " goes back to their card."
                          : "The balance they settle at the end comes down to " + pcMoney(pv.balanceOwed) + ".")
                      : pv.isIncrease
                        ? (paidInFull
                            ? "This job is paid in full, so approving sends them to a checkout for the " + pcMoney(pv.balanceOwed) + " difference right away."
                            : "Nothing extra is charged today — the balance they settle at the end becomes " + pcMoney(pv.balanceOwed) + ".")
                      : "Same total as before — this just re-itemises the quote."}
                  </div>
                  {payout != null ? (
                    <div style={{ display:"flex", justifyContent:"space-between", alignItems:"baseline", gap:"1rem", marginTop:".85rem", paddingTop: "var(--ff-s3)", borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .1)" }}>
                      <span style={{ fontSize:".79rem", color:"rgba(var(--ff-muted), .7)" }}>Your payout after commission</span>
                      <strong style={{ fontSize:".95rem", color:"var(--ff-c10)" }}>{pcMoney(payout)}</strong>
                    </div>
                  ) : null}
                </div>
              );
            })()}

            <textarea value={rf.reason} rows={2} placeholder="Reason for the change (e.g. found a cracked pipe behind the wall)" onChange={e => setRf({ reason: e.target.value })} style={{ ...ffInp, resize:"vertical" as const }} />
            <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
              <button style={{ ...s.btn, background:"var(--ff-c10)", color:"#fff", border:"none" }} disabled={busyJobId === job.id} onClick={() => requestRequote(job)}>{busyJobId === job.id ?"Sending…" : "Send revised estimate"}</button>
              <button style={{ ...s.btn }} onClick={() => setRequoteOpen(o => ({ ...o, [job.id]: false }))}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const hideJob = async (r: any) => {
    if (!(await askConfirm({
      title: "Hide this job?",
      message: "It'll be removed from your Available Jobs list and you won't see this request again.",
      confirmLabel: "Hide it",
      danger: false,
    }))) return;
    setHiding(r.id);
    const { error } = await supabase.from("hidden_jobs").insert({ contractor_id: profile.id, request_id: r.id });
    setHiding(null);
    if (error) { notify("Couldn't hide this job: " + error.message); return; }
    setAvailableJobs(prev => prev.filter(x => x.id !== r.id));
  };

  const savePricing = async () => {
    setBusyPricing(true);
    // gst_number is free text and is PRINTED, never computed with, so it is trimmed and
    // nulled when blank but otherwise stored exactly as typed — see the migration comment.
    const gst = pricingForm.gst.trim();
    const { error } = await supabase.from("contractors").update({
      hourly_rate: pricingForm.hourly ? Number(pricingForm.hourly) : null,
      min_callout: pricingForm.callout ? Number(pricingForm.callout) : null,
      gst_number: gst || null,
    }).eq("id", profile.id);
    setBusyPricing(false);
    if (error) { notify("Couldn't save your details: " + error.message); return; }
    setContractor((c: any) => ({ ...c, hourly_rate: pricingForm.hourly ? Number(pricingForm.hourly) : null, min_callout: pricingForm.callout ? Number(pricingForm.callout) : null, gst_number: gst || null }));
  };

  // Availability is stored as { days: string[], start: "HH:MM", end: "HH:MM" }.
  const avail = readAvailability(contractor?.availability);
  const saveAvail = async (next: { days: string[]; start: string; end: string }) => {
    if (!profile) return;
    // Reject an invalid window (end at/before start) before writing anything.
    if (next.start && next.end && next.end <= next.start) {
      notify("Your end time needs to be after your start time.");
      return;
    }
    const prev = contractor?.availability;
    setContractor((c: any) => ({ ...c, availability: next })); // optimistic
    const { error } = await supabase.from("contractors").update({ availability: next }).eq("id", profile.id);
    if (error) {
      setContractor((c: any) => ({ ...c, availability: prev })); // roll back on failure
      notify("Couldn't save your availability — please try again.");
    }
  };
  // "I don't need this step" on the Get-set-up checklist — persisted so it stays
  // skipped across devices/sessions (contractors.setup_skipped, own-row RLS update).
  const skipSetupStep = async (key: string) => {
    if (!profile) return;
    const prev: string[] = contractor?.setup_skipped ?? [];
    const next = Array.from(new Set([...prev, key]));
    setContractor((c: any) => ({ ...c, setup_skipped: next })); // optimistic
    const { error } = await supabase.from("contractors").update({ setup_skipped: next }).eq("id", profile.id);
    if (error) {
      setContractor((c: any) => ({ ...c, setup_skipped: prev }));
      notify("Couldn't save that — please try again.");
    }
  };

  const setAvailDays  = (days: string[]) => saveAvail({ ...avail, days });
  const toggleDay     = (day: string) => saveAvail({ ...avail, days: avail.days.includes(day) ? avail.days.filter(d => d !== day) : [...avail.days, day] });
  const setAvailStart = (start: string) => saveAvail({ ...avail, start });
  const setAvailEnd   = (end: string) => saveAvail({ ...avail, end });
  const dayIsOn = (day: string) => avail.days.includes(day);

  async function setupPayouts() {
    setBusyStripe(true);
    try {
      const { data, error } = await supabase.functions.invoke("create-connect-account", { body: {} });
      if (error) throw error;
      if (data?.url) { window.location.assign(data.url); return; }
      throw new Error(data?.error || "Could not start payout setup");
    } catch (e: any) {
      let msg = e?.message || String(e);
      try { if (e?.context?.json) { const b = await e.context.json(); if (b?.error) msg = b.error; } } catch { /* error body was not JSON; keep the default message */ }
      notify("Payout setup failed: " + msg);
      setBusyStripe(false);
    }
  }

  // ---- Cash out now.
  //
  // MONEY: none of the four payout guards is reachable from here. These three
  // handlers only ever read, or move, money that is already in the contractor's
  // own Stripe balance — which it only got into by a `release-payment` that
  // already passed all four. No transfer, no `jobs` write.
  const loadPayout = useCallback(async () => {
    // Only ask once the account can actually receive payouts; before that the
    // PAYOUTS card owns the screen and the answer would always be "finish setup".
    if (!contractor?.stripe_payouts_enabled) { setPayoutStatus(null); setPayoutFailed(false); return; }
    const r = await readPayoutStatus();
    if (r.ok) { setPayoutStatus(r.value); setPayoutFailed(false); }
    else { setPayoutStatus(null); setPayoutFailed(true); }
  }, [contractor?.stripe_payouts_enabled]);

  useEffect(() => { void loadPayout(); }, [loadPayout]);

  async function cashOut() {
    setBusyCashout(true);
    const r = await cashOutNow();
    setBusyCashout(false);
    if (!r.ok) {
      // The server already resolved the reason into a sentence for this person —
      // show it rather than branching on its wording here.
      notify(r.reason);
      void loadPayout(); // the refusal may itself be news (cap hit, card dropped)
      return;
    }
    notify("Sent " + centsMoney(r.value.amount) + " to your " + (r.value.destination_label ?? "card") + " — it usually lands within 30 minutes.", "ok");
    void loadPayout();
  }

  async function openPayoutDashboard() {
    setBusyCashout(true);
    const r = await payoutDashboardLink();
    if (r.ok && r.value?.url) { window.location.assign(r.value.url); return; }
    setBusyCashout(false);
    notify(r.ok ? "Could not open your payout settings." : r.reason);
  }

  const totalEarned = Number(contractor?.total_earned ?? 0);

  /**
   * The counts the nav filters on, computed ONCE and read by both the sidebar
   * and the bottom bar.
   *
   * Spelled as a single value on purpose: `phoneNav()` is documented as a view
   * of `visibleNav()` rather than a second opinion about it, and that guarantee
   * is worth nothing if the two are handed different numbers. The client side
   * reached the same shape (`navCounts`) for the same reason.
   *
   * Calendar keys on a job with a `scheduled_at`, not on having any job at all —
   * JobsCalendar buckets by that field, so a pro with assigned-but-unscheduled
   * work would otherwise get an empty grid.
   */
  const navCounts: NavCounts = {
    scheduled: myJobs.filter((j: any) => j.scheduled_at && j.status !== "cancelled").length,
    earned: totalEarned,
    reviews: myReviews.length,
  };

  const saveGoal = async () => {
    setSavingGoal(true);
    const g = Number(goalInput) || 0;
    const { error } = await supabase.rpc("set_weekly_goal", { p_goal: g });
    setSavingGoal(false);
    if (error) { notify("Could not save your goal: " + error.message); return; }
    setEarn((e: any) => e ? { ...e, weekly_goal: g || null } : e);
  };

  // The contractor's share is 1 - platform_commission_rate(), read from the DB
  // rather than hardcoded here. The five hardcoded 0.07/0.93 literals on this
  // platform are all on the CHARGE path, where a network read would turn an
  // unreadable constant into a blocked checkout. A dashboard label is not the
  // charge path, so there is no sixth copy.
  const [commission, setCommission] = useState<number | null>(null);
  useEffect(() => { getCommissionRate().then(r => { if (r.ok) setCommission(r.rate); }); }, []);

  // What the contractor actually receives. The stored contractor_payout is
  // stamped at checkout and always wins — it is what will really be paid, even
  // if the platform rate changes later. The estimate below is only for a job
  // that has not been charged yet, and returns null rather than guessing when
  // the rate could not be read: a failed read is not an empty result, and a
  // wrong payout figure is worse to a contractor than a missing one.
  const netPayout = (job: any): number | null => {
    if (job?.contractor_payout != null) return Number(job.contractor_payout);
    if (commission == null) return null;
    return Math.round(Number(job?.amount ?? 0) * (1 - commission) * 100) / 100;
  };

  // ---- Bookkeeping documents ------------------------------------------------
  // Both go through the ONE print shell in src/lib/printDoc.ts, the same one the
  // client's invoice uses, so the four printable documents on this platform can't
  // drift into four different-looking pages.
  //
  // GST: the platform does not charge, collect or remit GST on anything, so the
  // pro's GST/BN appears ONLY on their own documents (this statement and the
  // earnings summary) and never on the client's invoice — printing it there would
  // imply GST was charged on the booking, which it was not.
  const proIdentity = () => [
    contractor?.company_name || [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Your business",
    contractor?.company_name ? [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") : "",
    profile?.email ?? "",
    contractor?.gst_number ? "GST / BN: " + contractor.gst_number : "",
  ];

  const openPayoutStatement = (job: any) => {
    const gross = Number(job?.amount ?? 0);
    const net = netPayout(job);
    // A failed rate read is not a zero. Without a trustworthy net figure this
    // document would be a wrong number on a tax record, so it isn't offered.
    if (net == null) { notify("We couldn't work out your payout for this job just now — refresh the page and try again."); return; }
    const fee = Math.round((gross - net) * 100) / 100;
    const transfers: string[] = Array.isArray(job?.stripe_transfer_ids) && job.stripe_transfer_ids.length > 0
      ? job.stripe_transfer_ids
      : (job?.stripe_transfer_id ? [job.stripe_transfer_id] : []);
    const released = !!job?.released_at;

    const details: DocLine[] = [
      { label: "Job number", value: jobCode(job?.id) },
      { label: "Service", value: job?.request?.service_needed ?? "Job" },
      { label: "Client", value: job?.client?.first_name ?? "Client" },
    ];
    if (job?.scheduled_date) details.push({ label: "Scheduled", value: docDate(job.scheduled_date) });
    if (job?.client_confirmed_at) details.push({ label: "Work confirmed", value: docDate(job.client_confirmed_at) });
    details.push({ label: "Payout date", value: released ? docDate(job.released_at) : "Not released yet" });
    if (transfers.length > 0) details.push({ label: transfers.length > 1 ? "Stripe transfers" : "Stripe transfer", value: transfers.join(", ") });

    const ok = openDocument({
      docType: "PAYOUT STATEMENT",
      docNumber: jobCode(job?.id),
      issued: docDate(job?.released_at),
      subtitle: released
        ? "Paid out " + docDate(job.released_at)
        : "Not yet released — this is what you will receive when the client confirms the work.",
      blocks: [
        {
          kind: "parties",
          items: [
            { title: "Paid to", lines: proIdentity() },
            { title: "Paid by", lines: ["Freddy Fix It", "On behalf of the client named below", "freddyfixit.ca", "hello@freddyfixit.ca"] },
          ],
        },
        { kind: "lines", title: "Job", lines: details },
        {
          kind: "lines",
          title: "Payout",
          lines: [
            { label: "Job price agreed with the client", value: money(gross) },
            { label: "Platform commission" + (gross > 0 ? " (" + (Math.round((fee / gross) * 1000) / 10) + "%)" : ""), value: "-" + money(fee) },
            { label: released ? "Paid to you" : "Payable to you", value: money(net), kind: "total" },
          ],
          note: "The client's own service fee is charged separately to them and is not part of this statement.",
        },
      ],
      footNotes: [
        "Freddy Fix It does not collect or remit GST. The job price above is the amount agreed with the client; whether GST applies to your work, and how you account for it, is between you and your accountant.",
        "This statement covers one job. For a full period, use the earnings summary on your Earnings tab.",
      ],
    });
    if (!ok) notify("Please allow pop-ups to open your statement.");
  };

  // Every calendar year that has a released payout in it, newest first — so the
  // buttons offered are exactly the years the pro actually has records for, and
  // there is no year picker to get wrong.
  const payoutYears = (): number[] => {
    const years = new Set<number>();
    for (const j of myJobs) if (j?.released_at) years.add(new Date(j.released_at).getFullYear());
    if (years.size === 0) years.add(new Date().getFullYear());
    return Array.from(years).sort((a, b) => b - a);
  };

  const openEarningsSummary = (year: number) => {
    const paid = myJobs
      .filter((j: any) => j?.released_at && new Date(j.released_at).getFullYear() === year)
      .sort((a: any, b: any) => new Date(a.released_at).getTime() - new Date(b.released_at).getTime());

    let gross = 0, net = 0, unknown = 0;
    const rows: string[][] = [];
    for (const j of paid) {
      const g = Number(j?.amount ?? 0);
      const n = netPayout(j);
      if (n == null) { unknown++; continue; }
      gross += g; net += n;
      rows.push([
        docDate(j.released_at),
        jobCode(j.id),
        j?.request?.service_needed ?? "Job",
        money(g),
        "-" + money(Math.round((g - n) * 100) / 100),
        money(n),
      ]);
    }
    gross = Math.round(gross * 100) / 100;
    net = Math.round(net * 100) / 100;
    const fees = Math.round((gross - net) * 100) / 100;

    // Logged job costs are the pro's own private records, so they go on their own
    // document and are labelled as self-reported — they are not platform figures.
    const costs = expensesFailed ? null : Math.round(expenses
      .filter(e => { const j = myJobs.find((x: any) => x.id === e.job_id); return !!j?.released_at && new Date(j.released_at).getFullYear() === year; })
      .reduce((t, e) => t + (Number(e.amount) || 0), 0) * 100) / 100;

    const totals: DocLine[] = [
      { label: "Jobs paid out", value: String(rows.length) },
      { label: "Gross job prices", value: money(gross) },
      { label: "Platform commission", value: "-" + money(fees) },
      { label: "Net paid to you", value: money(net), kind: "total" },
    ];
    if (costs != null && costs > 0) {
      totals.push({ label: "Your logged job costs", value: "-" + money(costs), note: "Self-reported on your jobs — not a platform figure" });
      totals.push({ label: "Net after your logged costs", value: money(Math.round((net - costs) * 100) / 100), kind: "sub" });
    }

    const ok = openDocument({
      docType: "EARNINGS SUMMARY",
      docNumber: String(year),
      subtitle: "Payouts released to you between 1 January and 31 December " + year + ".",
      blocks: [
        {
          kind: "parties",
          items: [
            { title: "Earnings of", lines: proIdentity() },
            { title: "Paid through", lines: ["Freddy Fix It", "freddyfixit.ca", "hello@freddyfixit.ca"] },
          ],
        },
        { kind: "lines", title: "Totals for " + year, lines: totals },
        rows.length > 0
          ? {
              kind: "table" as const,
              title: "Jobs paid out in " + year,
              head: ["Payout date", "Job", "Service", "Job price", "Commission", "Net to you"],
              rows,
              foot: ["", "", String(rows.length) + " job" + (rows.length === 1 ? "" : "s"), money(gross), "-" + money(fees), money(net)],
              right: [3, 4, 5],
              note: unknown > 0
                ? unknown + " job" + (unknown === 1 ? " is" : "s are") + " missing a payout figure and has been left out of these totals. Refresh and reprint to include it."
                : undefined,
            }
          : { kind: "text" as const, title: "Jobs paid out in " + year, body: "No payouts were released to you in " + year + "." },
      ],
      footNotes: [
        "Freddy Fix It does not collect or remit GST. The job prices above are the amounts agreed with your clients; whether GST applies to your work, and how you account for it, is between you and your accountant.",
        "Figures are taken from payouts released in the calendar year shown. A job completed in December but released in January appears in the later year.",
        "Printed " + docDate() + ". Keep a copy with your records.",
      ],
    });
    if (!ok) notify("Please allow pop-ups to open your summary.");
  };

  // PRINTABLE QUOTE for a bid the pro has already placed.
  //
  // Deliberately renders from the bid row that already exists — there is no quote
  // table, no quote form and no new permission. `bids` carries everything a quote
  // needs (amount, the labour/parts/call-out split, assumptions, a walkthrough
  // range, subject_to_inspection) and `bids contractor read own` is already
  // `contractor_id = auth.uid()`, so this is one extra read on click and nothing
  // else. The alternative — widening `list_open_jobs` — would be a DROP + CREATE
  // of a fixed TABLE return plus re-issuing its grants, for a document that is
  // printed rarely and read never by us.
  //
  // VALIDITY IS A STATED POLICY, NOT A COLUMN. `bids` has no `expires_at`, and
  // adding one to print a date on a page would put a number in the database that
  // nothing enforces. 30 days from the bid date is said on the page as the pro's
  // own term, which is what a quote's validity line actually is.
  //
  // The client is NOT named. At bid stage the platform masks client identity and
  // only the approximate location is known, so the quote is addressed to the
  // area. Printing a name we don't have would be the only dishonest line on it.
  const [quoteBusy, setQuoteBusy] = useState<string | null>(null);
  const openQuote = async (r: any) => {
    const me = contractor?.id;
    if (!me) { notify("We couldn't tell which account you're signed in as — refresh the page and try again."); return; }
    setQuoteBusy(r.id);
    try {
      const { data: b, error } = await supabase.from("bids")
        .select("id, amount, labour_amount, parts_amount, callout_fee, assumptions, message, price_low, price_high, subject_to_inspection, walkthrough_requested, created_at, status")
        .eq("request_id", r.id).eq("contractor_id", me).maybeSingle();
      // A failed read is not an empty result. "We couldn't tell" and "there is no
      // bid" are different sentences, and only one of them is fixed by refreshing.
      if (error) { notify("We couldn't load your bid just now — refresh the page and try again."); return; }
      if (!b) { notify("We couldn't find your bid on this job. If you just placed it, refresh the page."); return; }

      const wt = !!b.walkthrough_requested;
      const labour = b.labour_amount == null ? null : Number(b.labour_amount);
      const parts = b.parts_amount == null ? null : Number(b.parts_amount);
      const callout = b.callout_fee == null ? null : Number(b.callout_fee);
      const total = b.amount == null ? null : Number(b.amount);

      const valid = b.created_at ? new Date(new Date(b.created_at).getTime() + 30 * 24 * 60 * 60 * 1000) : null;

      const details: DocLine[] = [
        { label: "Work", value: r.service_needed ?? "Job" },
        { label: "Area", value: r.location || "Calgary" },
        { label: "Quote date", value: docDate(b.created_at) },
      ];
      if (valid) details.push({ label: "Valid until", value: docDate(valid.toISOString()) });
      if (r.preferred_schedule) details.push({ label: "Client's preferred timing", value: r.preferred_schedule });
      if (r.is_recurring && r.recurring_frequency) details.push({ label: "Recurring", value: freqLabel(r.recurring_frequency) });

      // A walkthrough bid has no firm price by design — printing one as if it were
      // firm is the one way this document could cost the pro money.
      const price: DocLine[] = [];
      if (wt) {
        price.push({ label: "Estimated range, pending a walkthrough", value: money(b.price_low) + " – " + money(b.price_high), kind: "total" });
      } else {
        const itemised = labour != null || parts != null || callout != null;
        if (itemised) {
          if (callout != null) price.push({ label: "Call-out", value: money(callout) });
          if (labour != null) price.push({ label: "Labour", value: money(labour) });
          if (parts != null) price.push({ label: "Materials and parts", value: money(parts) });
        }
        price.push({ label: "Total price for this work", value: money(total), kind: itemised ? "total" : "row" });
      }

      const blocks: DocBlock[] = [
        {
          kind: "parties",
          items: [
            { title: "Quote from", lines: proIdentity() },
            { title: "Prepared for", lines: ["Prospective client", r.location || "Calgary", "Posted " + docDate(r.created_at), "Through Freddy Fix It"] },
          ],
        },
        { kind: "lines", title: "The job", lines: details },
        {
          kind: "lines",
          title: "Price",
          lines: price,
          note: wt
            ? "A range, not a firm price. The exact figure is confirmed in writing after a free walkthrough."
            : (b.subject_to_inspection ? "Subject to inspection — if the work on site differs from what was described, a revised price is agreed with the client before anything starts." : undefined),
        },
      ];
      if (r.job_description) blocks.push({ kind: "text", title: "What the client asked for", body: r.job_description });
      if (b.assumptions) blocks.push({ kind: "text", title: "What this price assumes", body: b.assumptions });

      const ok = openDocument({
        docType: "QUOTE",
        docNumber: jobCode(b.id),
        issued: docDate(b.created_at),
        subtitle: b.status === "accepted"
          ? "Accepted by the client. This is the quote the job was booked on."
          : b.status === "pending"
            ? "Submitted through Freddy Fix It and awaiting the client's decision."
            : "Submitted through Freddy Fix It. Status: " + String(b.status).replace("_", " ") + ".",
        blocks,
        footNotes: [
          "This is a quote, not a contract. Work is booked through Freddy Fix It and the binding terms are the Service Agreement both sides e-sign before any money moves.",
          "Booked through Freddy Fix It, the client also pays a platform service fee on top of the price above. It is charged to the client, not deducted from this quote.",
          "Freddy Fix It does not collect or remit GST. Whether GST applies to your work, and how you account for it, is between you and your accountant.",
          "Printed " + docDate() + ".",
        ],
      });
      if (!ok) notify("Please allow pop-ups to open your quote.");
    } finally {
      setQuoteBusy(null);
    }
  };
  // Jobs are collected in two charges — a deposit that books the pro, and the
  // balance once the work is done — so a job sitting at payment_status='held'
  // is not necessarily paid in full. This is what stands between the pro and
  // their payout, so it has to be visible to them, not just to the client.
  //
  // Both of these now come from src/lib/jobFunding, which mirrors the generated
  // `jobs.fully_funded` column exactly. The local copies they replaced read a
  // NULL `total_charged` as zero, so an uncharged job computed a balance of 0
  // and `awaitingBalance` never fired on it. `awaitingBalance` also used to test
  // `jobBalanceDue(j) > 0.005` — a SECOND epsilon, a hair tighter than the
  // server's 0.01 — which could claim a sub-cent balance the server considers
  // settled. The shared version gates on the predicate and leaves the number to
  // the display, which is the rule in CLAUDE.md.
  const awaitingBalance = jobAwaitingBalance;
  const awaitingJobs = myJobs.filter(j => j.status === "pending_confirmation" || j.status === "scheduled" || j.status === "in_progress");
  // If the rate could not be read, no estimate is trustworthy, so the whole
  // "coming your way" card is withheld rather than shown short. Keeping this a
  // plain number means the two render sites below need no change: a 0 total
  // simply doesn't render.
  const awaitingUnknown = awaitingJobs.some(j => j.amount && netPayout(j) == null);
  const awaitingTotal = awaitingUnknown ? 0 : awaitingJobs.reduce((t,j) => t + (j.amount ? (netPayout(j) ?? 0) : 0), 0);
  // ⚠️ `scheduled` WAS `#8b5cf6` AND THAT WAS A LIGHT-MODE BUG (2026-12-20).
  // A raw literal renders its dark value on the off-white ground with nothing
  // thrown — the pipeline strip's own docblock above records the identical hex
  // being taken out of there on 2026-11-08, and this map was simply missed in
  // that pass. It is a token now.
  //
  // It became `--ff-info` rather than a new hue, for the reason the strip gives
  // for collapsing ITS two purples: the strip had one hex on two stages, so the
  // purple was already carrying no distinction. `matched`, `assigned` and
  // `scheduled` all say the same thing to a pro — the job is in motion and is
  // not waiting on a decision from them — and that is what info means here.
  // Warn is reserved for the states that ARE on them.
  const STATUS_COLORS: Record<string,string> = { pending:"var(--ff-warn)", matched:"var(--ff-info)", in_progress:"var(--ff-c10)", completed:"var(--ff-success)", cancelled:"var(--ff-danger)", assigned:"var(--ff-info)", scheduled:"var(--ff-info)", pending_confirmation:"var(--ff-warn)" };
  // "Reliability streak" — consecutive most-recent finished jobs that were completed & confirmed with no claim.
  const streak = (() => {
    const finished = [...myJobs]
      .filter(j => j.status === "completed" || j.status === "cancelled")
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    let n = 0;
    for (const j of finished) { if (j.status === "completed" && !disputes[j.id]) n++; else break; }
    return n;
  })();

  const s = {
    // `header` and `logo` were removed on 2026-10-30. `header` was the v1
    // greeting strip, which the <Pass> replaced; `logo` had already been dead
    // for some time (the global TopNav carries the wordmark). Both are deleted
    // rather than left in place because a style key that nothing reads still
    // looks like the live answer to "how is the top of this page styled".
    //
    // ── 2026-11-08: the page chrome moved to the shared primitives ─────────
    // ⚠️ `wrap`, `content`, `card` and `cardTitle` are GONE — they are
    // <DashShell>, <DashContent>, <DashCard> and `.ffd-cardtitle` from
    // src/components/ui/Dash.tsx now. Dash.tsx adopted CLIENT's numbers
    // because Client is the stated reference, so this page's column narrowed
    // 900 → 800px and its card padding tightened 1.75 → 1.5rem. Those are
    // real visual changes and they ARE the alignment; see the comments at the
    // <DashContent> and <DashCard> mounts.
    //
    // ⚠️ `tabsBar`, `tabsInner`, `tab`, `activeTab`, `slot` and `slotSel` are
    // also gone, and those six were DEAD — zero call sites, each one. The
    // underline tab bar they described had already been replaced by the
    // sidebar; only the keys survived, which is worse than either, because a
    // style key that nothing reads reads as the live answer. Anything that
    // needs a tab or a filter chip here takes `.ffd-tab` / `.ffd-tab.ffd-on`.
    //
    // ⚠️ Inline styles cannot express :hover/:active/:disabled and must not
    // try; the shared `.ffdash button:not(.ffu-btn)` rule carries all three.
    // Setting `opacity` here would beat the injected sheet and freeze every
    // button's disabled state.
    //
    // `btn`/`primaryBtn`/`jobCard`/`earnCard`/`chip` stay as objects for now:
    // `btn` alone has 28 call sites, several on the contract-gated payment
    // surface where the `disabled` expression carries `contractBlocked`. The
    // structural port onto <Button>/<Sheet> is its own change, to be read
    // against the fail-closed gate, not a line item inside a reskin.
    jobCard: { background:"var(--ff-card-bg)", border:"var(--ff-hair-w) solid var(--ff-card-border)", borderRadius:"var(--ff-r2)", padding:"clamp(.9rem, 3.5vw, 1.5rem)", marginBottom:"var(--ff-s4)", cursor:"pointer" },
    btn: { minHeight:"var(--ff-h-ctl)", padding:"0 var(--ff-s4)", background:"var(--ff-card-bg)", border:"var(--ff-hair-w) solid var(--ff-card-border)", borderRadius:"var(--ff-r2)", color:"var(--ff-text)", fontFamily:"'Bebas Neue',sans-serif", fontSize:".88rem", letterSpacing:".09em", cursor:"pointer" },
    // Byte-identical to ClientDashboard's `primaryBtn`. It is NEW here: this
    // page had no primary-button key at all, so its two primary actions (the
    // load-error Retry and the finish-setup CTA) were hand-rolled with their
    // own padding, radius, font and weight — two more undecided divergences.
    primaryBtn: { minHeight:"var(--ff-h-ctl)", padding:"0 var(--ff-s5)", background:"var(--ff-accent-500)", color:"#fff", border:"none", borderRadius:"var(--ff-r2)", boxShadow:"var(--ff-lift-2)", fontFamily:"'Bebas Neue',sans-serif", fontSize:".95rem", letterSpacing:".09em", cursor:"pointer" },
    earnCard: { background:"var(--ff-card-bg)", border:"var(--ff-hair-w) solid var(--ff-card-border)", borderRadius:"var(--ff-r2)", padding:"var(--ff-s5)", textAlign:"center" as const },
    chip: { padding:".3rem .75rem", background:"rgba(var(--ff-accent-rgb), .08)", border:"var(--ff-hair-w) solid rgba(var(--ff-accent-rgb), .18)", borderRadius:"99px", fontSize:".78rem", color:"rgba(var(--ff-muted), .8)", display:"inline-block", margin: "var(--ff-s1)" },
  };

  // A layout-matched shell rather than a centred spinner: the sidebar, header
  // strip and content column land where the real ones are about to, so nothing
  // jumps when the data arrives. DashboardSkeleton renders NOTHING for its
  // first 120ms, so a warm load still looks instant.
  //
  // `bottomNav` (2026-12-19) is not cosmetic: railWidth() reserves a 56px rail
  // on a phone WITHOUT it, and this page no longer renders one — the bottom bar
  // replaced it in the same ship. Omitting the prop would slide the content
  // column 56px sideways the instant real data arrived, which is the one jolt
  // this whole component exists to prevent. The client side has passed it since
  // its own bottom bar landed; the two are now in step.
  if (loading) return (
    <DashShell>
      <DashboardSkeleton bottomNav />
    </DashShell>
  );

  if (loadError) return (
    <DashShell style={{ display:"flex", alignItems:"center", justifyContent:"center" }}>
      <div style={{ textAlign:"center", color:"rgba(var(--ff-muted), .7)", maxWidth:"320px", padding:"1.5rem" }}>
        <div style={{ marginBottom:".75rem", fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.5rem", letterSpacing:".04em" }}>Couldn't load your dashboard</div>
        <div style={{ fontSize:".9rem", marginBottom:"1.25rem" }}>You are still signed in and nothing has been lost — your jobs, bids and earnings are all safe. Refresh the page to try again.</div>
        <button style={s.primaryBtn} onClick={() => window.location.reload()}>Retry</button>
      </div>
    </DashShell>
  );

  // Signed in but signup was never finished (e.g. Google one-tap creates the login
  // instantly, but the contractor record only exists after "Complete Registration").
  // Without this, the dashboard rendered as a blank page + footer.
  // A time the CLIENT named in the chat, waiting on this pro to accept or counter.
  // `chat_time_by` is whoever typed it, so this never prompts the person who
  // suggested it. Dismissing only hides the modal — the attention row stays.
  const chatTimeJobs = myJobs.filter((j: any) =>
    j.chat_time_at && !j.chat_time_resolved_at && j.chat_time_by && j.chat_time_by !== profile?.id
    && j.status !== "cancelled" && j.status !== "completed"
    && new Date(j.chat_time_at).getTime() > Date.now());
  const timePromptJob = chatTimeJobs.find((j: any) => !timeDismissed.has(j.id)) ?? null;

  // The per-page Google Fonts <link> that used to sit on this branch is gone
  // (2026-11-08). All three faces load from the single <link> in index.html,
  // and CLAUDE.md is explicit that a face used site-wide belongs in that one —
  // a per-page loader is a subset of it that re-requests the same stylesheet.
  if (!profile || !contractor) return (
    <DashShell style={{ display:"flex", alignItems:"center", justifyContent:"center" }}>
      <div style={{ textAlign:"center", maxWidth:"380px", padding:"1.5rem" }}>
        <div style={{ width:56, height:56, borderRadius:"50%", margin:"0 auto 1rem", background:"linear-gradient(135deg,var(--ff-c10),#f59e42)", color:"#fff", display:"flex", alignItems:"center", justifyContent:"center", fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.9rem" }}>F</div>
        <div style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.7rem", letterSpacing:".04em", lineHeight:1.1, color:"var(--ff-text)", marginBottom:".5rem" }}>You're almost there</div>
        <div style={{ fontSize:".92rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.55, marginBottom:"1.25rem" }}>
          Your login is set up, but we still need a few details before you can see and bid on jobs. It takes about two minutes — and if you started earlier, we saved your progress.
        </div>
        <button style={s.primaryBtn} onClick={() => setLocation("/contractor-onboarding")}>Finish setting up →</button>
      </div>
    </DashShell>
  );

  // ── "Needs your attention", HOISTED out of the JSX on 2026-10-30 ──────────
  // This derivation used to live inside a `{(() => { … })()}` in the middle of
  // the return, which meant nothing ABOVE the return could read it — and the
  // Pass at the top of the page is exactly a thing above the return that has to
  // read it. The rows themselves are unchanged (same order, same text, same
  // onClick, same four-row cap); only the place they are computed moved. The
  // panel further down now renders `shownAttn` instead of rebuilding it.
  //
  // ORDER MATTERS: only the first four rows render, so money-gating rows
  // (claims, unsent agreements, missing photos, an unpaid balance) are pushed
  // FIRST and the conversational rows go last. A chat time suggestion plus
  // three unread threads used to fill every slot and hide the fact that a claim
  // was open or an agreement had never been sent.
  //
  // `hero` is new and is the ONLY added field: the Pass needs a headline short
  // enough to set in Bebas at display size, and `text` is a full sentence. The
  // two are deliberately not derived from each other — `hero` names the move,
  // `text` explains it, and a truncated sentence would do neither.
  // ⚠️ `turn` AND `who` ARE WHAT MAKE THE BAND HONEST (2026-12-19). Mirrors the
  // client side, which got this the same day after the owner read "OUT TO PROS"
  // on a screen whose only move was his own. The contractor had the identical
  // bug pointing the other way: the Pass hardcoded "YOUR TURN" for ANY
  // attention row, so an outstanding client balance — the one row a pro cannot
  // act on — announced itself as the pro's move and sent them looking for a
  // button that does not exist.
  //
  // `turn` is "this is the PRO's move", and twelve of the fourteen rows are.
  // `bal-` is the single exception, and `who` names the person it is actually
  // waiting on, because "WAITING ON" with nobody named is worse than the wrong
  // name — it reads as the platform stalling.
  //
  // `turn` also makes a row UNDISMISSABLE (see `live` below): every turn row
  // here gates money, and an × that buries a money gate until the next page
  // load is a control whose only effect is to cost the pro a payout.
  //
  // `hero` is the ONLY field the Pass renders at display size, and it is
  // SENTENCE CASE as of this ship. It used to be ALL CAPS, which was wrong
  // twice over: `<Row title>` renders as a plain `<b>` and `.ffu-hero` is DM
  // Sans, so neither surface was ever setting it in Bebas — the caps were just
  // shouting, in two places, in a typeface that doesn't want them.
  const attn: { key: string; icon: IconName; tone: RowTone; hero: string; text: string; cta: string; onClick: () => void; danger?: boolean; turn?: boolean; who?: string }[] = [];

  // ── Won work with nowhere to be paid ─────────────────────────────────────
  // Bidding is deliberately open to pros who haven't connected Stripe — gating
  // it would leave clients with an empty bid list. The cost is that a pro can
  // WIN a job they cannot be paid for: `contract_ready()`'s fifth reason
  // requires `stripe_payouts_enabled`, so the client's card is refused (HTTP
  // 428) and the job cannot start. Nothing else on this page says that in those
  // terms — the checklist item reads as housekeeping, not as "this job is
  // frozen".
  //
  // ONE row, not one per job, pushed BEFORE the loop: the condition is about the
  // account, not the job, and only four rows render, so a per-job version would
  // evict everything else the moment a pro had two live jobs.
  //
  // `contractor` is non-null here (the guard above returns), so this reads a
  // loaded row rather than a pending one.
  // NOT the same set as `liveJobs` further down, which is "not cancelled and
  // not completed" and is used for counting. `jobIsLive` is the narrower
  // enumerated list — the stages where the contract and the payment gate
  // actually apply — and is the one the client dashboard's agreement row and
  // the chat lock also read. Keep the two names distinct; collapsing them
  // would quietly change what the Pass counts.
  const liveWonJobs = myJobs.filter(jobIsLive);
  const payoutLocked = !contractor.stripe_payouts_enabled && liveWonJobs.length > 0;
  // What the chat predicate is told. Spelled out once and shared, so the
  // attention row, the lock and the explanation in the chat can never disagree.
  const payoutLockCtx = { viewer: "contractor" as const, payoutsEnabled: !!contractor.stripe_payouts_enabled };
  if (payoutLocked) {
    attn.push({
      key: "payout-lock", icon: "alert-triangle" as const, tone: "warn" as const, danger: true, turn: true,
      hero: "Connect your payouts to continue",
      text: liveWonJobs.length === 1
        ? "You won “" + (liveWonJobs[0].request?.service_needed ?? "a job") + "”, but your client can't be charged and messaging is locked until you connect a bank account. It takes about two minutes."
        : "You've won " + liveWonJobs.length + " jobs, but your clients can't be charged and messaging is locked until you connect a bank account. It takes about two minutes.",
      cta: "Connect payouts",
      onClick: () => { void setupPayouts(); },
    });
  }

  for (const job of myJobs) {
    const d = disputes[job.id];
    const svc = job.request?.service_needed ?? "a job";
    if (d && d.status === "open" && !d.contractor_responded_at) {
      attn.push({ key: "claim-" + job.id, icon: "alert-triangle" as const, tone: "warn" as const, turn: true, hero: "A claim needs your reply", text: "A client filed a claim on “" + svc + "” — your payout is paused until you respond.", cta: "Respond now", onClick: () => focusJobAnchor(job, A_CLAIM), danger: true });
    // Gated on the live stages, exactly like the panel this row scrolls
    // to. Neither flag is ever cleared, so ungated the row — and its
    // dead "Review new time" button, since A_RESCHED only renders on
    // those stages — sat on completed and cancelled jobs forever,
    // burning one of only four attention slots.
    } else if (job.client_rescheduled_at && !job.reschedule_accepted_at
               && ["assigned","scheduled","in_progress"].includes(job.status)) {
      attn.push({ key: "resched-" + job.id, icon: "calendar" as const, tone: "accent" as const, turn: true, hero: "Your client moved the time", text: (job.client?.first_name || "Your client") + " changed the time on “" + svc + "”.", cta: "Review new time", onClick: () => focusJobAnchor(job, A_RESCHED) });
    } else if (job.status === "assigned" && job.walkthrough_approved_at && !job.walkthrough_done_at) {
      attn.push({ key: "wt-" + job.id, icon: "check-circle" as const, tone: "accent" as const, turn: true, hero: "Mark the walkthrough done", text: "Walkthrough confirmed for “" + svc + "”" + (job.walkthrough_at ? " — " + new Date(job.walkthrough_at).toLocaleString() : "") + ". After the visit, mark it done and send your estimate.", cta: "Mark walkthrough done", onClick: () => focusJobAnchor(job, A_WALK) });
    } else if (job.status === "assigned" && job.walkthrough_done_at && !job.schedule_proposed_at) {
      // The walkthrough block only says "done"; the thing they came to do
      // is the propose form, so send them there rather than to the notice.
      attn.push({ key: "wtdone-" + job.id, icon: "dollar" as const, tone: "accent" as const, turn: true, hero: "Send your estimate", text: "You finished the walkthrough on “" + svc + "” — the client is waiting for your estimate.", cta: "Send estimate", onClick: () => focusJobAnchor(job, A_PROPOSE) });
    } else if (job.status === "assigned" && job.slot_released_at && !job.schedule_proposed_at) {
      attn.push({ key: "slot-" + job.id, icon: "calendar" as const, tone: "warn" as const, turn: true, hero: "Propose a new time", text: "The booked time on “" + svc + "” was released — it wasn't signed and paid in time. You still have the job; propose a new time.", cta: "Propose new time", onClick: () => focusJobAnchor(job, A_PROPOSE) });
    } else if (job.status === "assigned" && !job.schedule_proposed_at && !job.walkthrough_proposed_at) {
      attn.push({ key: "propose-" + job.id, icon: "dollar" as const, tone: "accent" as const, turn: true, hero: "Send your time and price", text: "“" + svc + "” is waiting for your time and price.", cta: "Propose now", onClick: () => focusJobAnchor(job, A_PROPOSE) });
    } else if (job.status === "scheduled" && job.scheduled_at) {
      const dt = new Date(job.scheduled_at).getTime() - Date.now();
      // Booked within the day: the move is directions + "I'm on my way",
      // so land on that pair rather than the top of the card.
      if (dt > 0 && dt < 24 * 3600 * 1000) attn.push({ key: "soon-" + job.id, icon: "calendar" as const, tone: "accent" as const, turn: true, hero: "You're on site soon", text: "“" + svc + "” is booked for " + new Date(job.scheduled_at).toLocaleString() + ".", cta: "Get ready", onClick: () => focusJobAnchor(job, A_ONWAY) });
    }
    // Work is done and only the deposit is in: the outstanding balance is
    // the single thing blocking this pro's payout, and nothing else on
    // their dashboard would tell them so.
    // ⚠️ THE ONE ROW ON THIS PAGE THAT IS NOT THE PRO'S MOVE. Only the client
    // can pay the balance; there is no control anywhere on this dashboard that
    // clears it, which is exactly why it must not be labelled "YOUR TURN". It
    // still earns a row — nothing else would tell a pro why a finished job
    // hasn't paid out — so it carries `who` and the band names the client.
    if (job.status === "pending_confirmation" && awaitingBalance(job)) {
      attn.push({ key: "bal-" + job.id, icon: "dollar" as const, tone: "accent" as const, who: job.client?.first_name || "the client", hero: "The balance isn't in yet", text: "“" + svc + "” is finished but the client still owes $" + jobBalanceDue(job).toFixed(2) + " — your payout is released once they pay and confirm.", cta: "See what's owed", onClick: () => focusJobAnchor(job, A_BALANCE) });
    }
    // No signed agreement = the client physically cannot pay, so this
    // outranks everything else on a live job. Only prompt when it's the
    // contractor's move (nothing sent yet); once it's with the client the
    // panel on the job already says who we're waiting on.
    // `!payoutLocked` because sending the agreement cannot help while payouts
    // are off — the payment gate refuses the card either way, so this row would
    // be a control that can never succeed, burning a slot above the one row
    // that CAN clear the block.
    if (!contractsFailed && !payoutLocked && jobIsLive(job)
        && !["signed", "sent"].includes(contracts[job.id] ?? "")) {
      attn.push({ key: "contract-" + job.id, icon: "file" as const, tone: "accent" as const, turn: true, hero: "Send the agreement", text: "“" + svc + "” needs a signed service agreement — your client can't pay until you send it.", cta: "Send agreement", onClick: () => focusContractJob(job) });
    }
    // Photos are what unlock payment, so chase them once work is under way.
    if (job.status === "in_progress" || (job.status === "scheduled" && job.on_my_way_at)) {
      const miss = photosMissing(job);
      if (miss.length) attn.push({ key: "photo-" + job.id, icon: "camera" as const, tone: "warn" as const, turn: true, hero: "Add the required photos", text: "“" + svc + "” still needs " + miss.join(" and ") + " — you can't mark it complete without them.", cta: "Add photos", onClick: () => focusJobAnchor(job, A_PHOTOS) });
    }
  }
  const reserved = availableJobs.filter((r: any) => r.is_preferred);
  if (reserved.length > 0) {
    attn.push({ key: "reserved", icon: "user-check" as const, tone: "accent" as const, turn: true, hero: "A client asked for you", text: reserved.length === 1 ? "A client requested you — “" + reserved[0].service_needed + "” is reserved for you for 48h." : reserved.length + " clients requested you — jobs are reserved for you for 48h.", cta: "See jobs", onClick: () => { setActiveTab("available"); window.scrollTo({ top: 0, behavior: "smooth" }); } });
  }
  // ── Conversational rows last (see the ordering note above) ──────────
  for (const job of chatTimeJobs) {
    // Stays put after "Decide later" so a suggested time can't be lost.
    attn.push({
      key: "chattime-" + job.id, icon: "clock" as const, tone: "neutral" as const, turn: true,
      hero: "A time was suggested",
      text: (job.client?.first_name || "Your client") + " suggested " + formatWhen(job.chat_time_at) + " for “" + (job.request?.service_needed ?? "a job") + "”.",
      cta: "Accept or change",
      onClick: () => setTimeDismissed(prev => { const n = new Set(prev); n.delete(job.id); return n; }),
    });
  }
  // Unread messages. Capped at 3 so a chatty week can't bury the rows
  // that gate money (claims, agreements, photos).
  //
  // `inboxRows`, not `conversations` — a pre-hire question from a client
  // deciding who to hire is the MOST time-sensitive message a pro gets,
  // and it used to raise no row at all.
  for (const c of inboxRows.filter(c => c.unread > 0).slice(0, 3)) {
    attn.push({
      key: "msg-" + conversationKey(c), icon: "message-square" as const, tone: "neutral" as const, turn: true,
      hero: c.unread === 1 ? "You have an unread message" : "You have unread messages",
      text: partyName(c) + " sent you " + (c.unread === 1 ? "a message" : c.unread + " messages")
        + (c.kind === "bid"
            ? " about “" + (c.service_needed ?? "a job") + "” — they haven't picked anyone yet."
            : " about “" + (c.service_needed ?? "a job") + "”."),
      cta: "Read it",
      onClick: () => { setActiveTab("messages"); openConversation(c); window.scrollTo({ top: 0, behavior: "smooth" }); },
    });
  }
  // Filter BEFORE the slice, or an × would remove a row and reveal
  // nothing — only four ever surface (the band's one plus three in the card).
  //
  // ⚠️ A TURN ROW CANNOT BE HIDDEN, and that is a deliberate removal of a
  // control rather than an oversight (2026-12-19, mirroring the client side).
  // Every turn row on this page gates money — a claim, an unsent agreement,
  // missing photos, payouts not connected — so the × on one of them did nothing
  // except delay the pro's own payment until the next page load, with no record
  // anywhere that they had hidden it. The × therefore renders only on a
  // non-turn row, per "a control that can never usefully succeed is worse than
  // no control": today that is `bal-` alone, which is genuinely someone else's
  // move and so is genuinely fair to set aside.
  //
  // Turn rows are hoisted to the FRONT, order preserved within each group, so
  // the row the Pass promotes to the band is always one the pro can act on when
  // any such row exists. Without it a single outstanding balance would take the
  // band and push a live claim down the page.
  const attnRowKey = (k: string) => "attn:contractor:" + k;
  const shownAttn = (() => {
    const live = attn.filter(a => a.turn || !hiddenNow.has(attnRowKey(a.key)));
    return [...live.filter(a => a.turn), ...live.filter(a => !a.turn)];
  })();
  const proTurn = shownAttn.some(a => a.turn);

  // ── The Pass ──────────────────────────────────────────────────────────────
  // One sentence, at the top, answering "is this on me or on them?" before
  // anything scrolls. Mirrors ClientDashboard's `pass` exactly in shape so the
  // two dashboards can never drift into saying the same state two ways.
  //
  // ⚠️ THE LABEL ANSWERS ONE QUESTION AND THE BAND IS TWO LINES (2026-12-19).
  // Owner, of the client side the same day: "that box at the top doesnt need
  // that much text" — and before that, "it says out to pros when its me who
  // needs to pick a pro". Both applied here verbatim, so the labels are the
  // same three shapes and a pro learns the whole vocabulary in a glance:
  //      YOUR TURN            — something is on them. The only orange.
  //      WAITING ON <who>     — it is on somebody else, and we name who.
  //      NOTHING NEEDS YOU / NOTHING OPEN — settled; nobody is waiting.
  // The old set was seven strings — YOUR TURN, UNDER REVIEW, ACCOUNT INACTIVE,
  // ONE STEP LEFT, NEXT UP, ALL CAUGHT UP, NOTHING ON THE GO — of which four
  // were different flavours of "waiting" and one ("ONE STEP LEFT") was a turn
  // row wearing a different hat. The reader had to work out whose court the
  // ball was in from the phrasing of each one.
  //
  // `sub` now survives on the FIRST branch only, carrying the promoted row's
  // own sentence, and is gone from every branch below — those heroes absorbed
  // whatever their `sub` was load-bearing for. The band under this comment is
  // label + one line + the numbers, and nothing else.
  //
  // ⚠️ `label` NO LONGER HARDCODES "YOUR TURN" FOR AN ATTENTION ROW. It reads
  // `proTurn`, so an outstanding client balance — the one row a pro cannot act
  // on — now says WAITING ON <CLIENT> rather than sending them to hunt for a
  // button that does not exist.
  //
  // Branch order is severity, not chronology, and it is deliberate:
  //   1. an attention row — something is on this pro RIGHT NOW
  //   2. account not active — nothing else is actionable until it is
  //   3. payouts not connected — work can be done but cannot be PAID, and this
  //      is also the fifth reason `contract_ready()` refuses, so without it the
  //      client cannot be charged either. It outranks "next job" for that
  //      reason, not because it is urgent in itself.
  //   4. the next booked job
  //   5. live jobs but nothing booked / nothing on the go
  const nextBooked = myJobs
    .filter((j: any) => j.scheduled_at && new Date(j.scheduled_at).getTime() > Date.now()
                        && !["cancelled","completed"].includes(j.status))
    .sort((a: any, b: any) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime())[0] ?? null;
  const liveJobs = myJobs.filter((j: any) => !["cancelled","completed"].includes(j.status));
  const pass: {
    state: State; label: string; hero: string; sub?: string;
    meta: { label: string; value: string; accent?: boolean }[];
  } = (() => {
    // Meta is shared by every branch that has numbers worth showing. An empty
    // meta row is better than three blank label/value pairs, which read as a
    // broken component rather than as "nothing yet" — same call as the client
    // side's "NOTHING OPEN" branch.
    //
    // ⚠️ "OPEN NEAR YOU" IS GONE (2026-12-20) — it was the same integer as the
    // pipeline strip's "New leads" chip, `availableJobs.length`, rendered about
    // 100px below it on the same screen. Two copies of one number is worse than
    // one in both directions: the pro has to decide whether they disagree, and
    // the chip is the better copy because it is a CONTROL (it switches to
    // Available) while the meta cell was a dead figure.
    //
    // It also held the band's only `accent`, so the accent is now free for
    // whichever branch below actually needs it. Before adding a meta cell,
    // check the `stages` array — if a chip already carries the number, the cell
    // is a duplicate.
    const meta = [
      { label: "Active jobs", value: String(liveJobs.length) },
      { label: "This week", value: "$" + Number(earn?.this_week ?? 0).toFixed(0) },
    ];
    if (shownAttn.length > 0) {
      return {
        state: proTurn ? ("turn" as State) : ("wait" as State),
        label: proTurn ? "YOUR TURN" : "WAITING ON " + String(shownAttn[0].who ?? "the client").toUpperCase(),
        hero: shownAttn[0].hero,
        sub: shownAttn[0].text,
        meta,
      };
    }
    if (contractor.status === "pending") {
      return { state: "wait" as const, label: "WAITING ON US", hero: "We're checking your profile — we'll email you the moment you're approved.", meta: [] };
    }
    if (contractor.status !== "active") {
      return { state: "wait" as const, label: "WAITING ON US", hero: "Your account isn't active — get in touch and we'll sort it out.", meta: [] };
    }
    if (!contractor.stripe_payouts_enabled) {
      return { state: "turn" as const, label: "YOUR TURN", hero: "Connect your payouts — until a bank account is on file we can't pay you, and clients can't be charged for your jobs.", meta };
    }
    if (nextBooked) {
      return { state: "ok" as const, label: "NOTHING NEEDS YOU",
               hero: formatWhen(nextBooked.scheduled_at) + " — " + (nextBooked.request?.service_needed ?? "a job") + (nextBooked.client?.first_name ? " for " + nextBooked.client.first_name : ""),
               meta };
    }
    if (liveJobs.length > 0) {
      return { state: "ok" as const, label: "NOTHING NEEDS YOU", hero: "We'll tell you the moment one of your jobs needs a move.", meta };
    }
    return { state: "ok" as const, label: "NOTHING OPEN",
             hero: availableJobs.length > 0
               ? availableJobs.length + " job" + (availableJobs.length === 1 ? "" : "s") + " posted near you right now — take a look."
               : "We'll notify you the moment a job lands in your trades.",
             meta: [] };
  })();

  return (
    <DashShell>
      {/* ⚠️ The page's own `<style>{".ffdash button{…}"}</style>` block is GONE
          (2026-11-08), and deleting it FIXED a live defect rather than merely
          removing a duplicate. The shared sheet in ui/uiStyles.ts scopes the
          press as `.ffdash button:not(.ffu-btn)`; this page's copy was
          unscoped, and `.ffdash button` (0,0,1,1) outranks `.ffu-btn`
          (0,0,1,0) — so every button ported onto the <Button> primitive was
          having its release overridden back to `.16s var(--ff-ease-out)` by
          the page it was mounted on. The pulse ring came with it, and its
          radius was 10px here against Client's 12px; neither number was ever
          decided, so the shared one is Client's. Do not copy any of it back. */}
      {toast && (
        <div onClick={() => setToast(null)} className="ff-toast-in" style={{ position:"fixed", left:"50%", bottom:"calc(1.5rem + max(var(--ff-fsb-h, 0px), env(safe-area-inset-bottom, 0px)))", transform:"translateX(-50%)", zIndex:9999, maxWidth:"90vw", padding:".8rem 1.1rem", borderRadius:"12px", cursor:"pointer", fontFamily:"'DM Sans',sans-serif", fontSize:".9rem", lineHeight:1.45, color:"#fff", background: toast.kind==="ok" ? "#1c6b39" : "#8a2020", border:"1px solid " + (toast.kind==="ok" ? "rgba(var(--ff-success-rgb), .55)" : "rgba(var(--ff-danger-rgb), .55)"), boxShadow:"0 10px 34px rgba(0,0,0,.4)" }}>{toast.text}</div>
      )}
      {/* The per-page Google Fonts <link> that used to sit here is gone — it
          was a strict subset of the single <link> in index.html, which is
          where a face used site-wide belongs. */}
      {/* Clears the fixed TopNav. The height is MEASURED and published by
          TopNav on :root; the hardcoded 3.75rem that used to be here was one
          of three disagreeing constants and went stale the moment the nav's
          breakpoint or the user's text size moved it. */}
      <div style={{ height: "var(--ff-topnav-h)" }} />
      <div style={{ display:"flex", alignItems:"flex-start" as const }}>
        {/* ⚠️ On a phone the sidebar is NOT rendered at all — the bottom bar at
            the end of this shell replaces it, and with it the ☰ menu button the
            owner asked to be rid of. `DashboardSidebar` itself is untouched:
            Admin still shares it, and changing its narrow behaviour would move
            that dashboard's chrome in a ship that names only the contractor. */}
        {!narrow && (
        <DashboardSidebar
          items={visibleNav(navCounts).map(it => {
            if (it.key === "available" && contractor?.status === "active" && availableJobs.length > 0) return { ...it, badge: availableJobs.length };
            if (it.key === "messages" && msgUnread > 0) return { ...it, badge: msgUnread };
            return it;
          })}
          active={activeTab}
          onSelect={(k) => setActiveTab(k as any)}
          title="Dashboard"
        />
        )}
        <div style={{ flex:1, minWidth:0 }}>

      {/* ── The Pass ───────────────────────────────────────────────────────────
          Replaces the v1 `<div style={s.header}>` greeting, which was a Bebas
          "Welcome, <name>" over a one-word status and answered nothing: a pro
          with a claim open and a pro with an empty week read identically.
          Same component, same props and the same forceNavy default as the
          client side, so the two cannot drift.

          ⚠️ GATED TO MY JOBS (2026-12-20), matching the client side, which was
          gated the day before after the owner found this band still sitting on
          top of the Account tab. The contractor copy had the same bug and a
          wider blast radius: the band, the attention list and BOTH setup
          banners render outside the tab switch, so a pro who tapped Earnings to
          check a payout got ~400px of "here is what needs you" above the
          number they came for, on every single tab.

          Write the gate as `activeTab === "jobs"`, never `activeTab !== "x"` —
          the negated form silently adopts every tab added later, which is how
          this would come back.

          This hides CHROME on other tabs, which is NOT what the hide-until-
          needed rule forbids: it forbids hiding a tab, or a control, when a
          read failed. Nothing here becomes unreachable — My Jobs is the first
          item in the phone bottom bar and carries every one of these controls,
          and the money-gating rows additionally badge the bottom bar. The JSX
          stays mounted either way, so the `check_mounts.py` needles still
          match.

          ⚠️ AND THERE IS NO <PassTop> HERE ANY MORE. It held two things and
          both were already said elsewhere. The greeting ("HI, KARAN") was the
          top row of the band and bought nothing — the global TopNav above it
          already carries the account, so the name was the third piece of
          repeated chrome inside 60px, and the row cost a whole `var(--ff-s5)`
          above the one thing a pro opens this page for: their jobs. Its
          `lead` prop existed only to suppress the logo PassTop would otherwise
          have drawn under the TopNav's logo — a row whose only job was to
          cancel its own default.

          The unread IconButton went with it, and that is now a REMOVAL OF A
          FOURTH ROUTE, not of the route. Ship 2 put an unread chip on each
          collapsed job row, the bottom bar badges Account with `msgUnread`
          (line ~3164), and an unread message also raises its own attention
          row. The icon in the band was the one of the four that didn't say
          WHICH job the message was about, which is the thing the owner asked
          for by name on the client side.

          If a future standalone/mobile pass needs a header row back, the
          component is still exported — import PassTop and give it a `lead`. */}
      {activeTab === "jobs" && (
      <div style={{ margin:"0 var(--ff-s4) var(--ff-s5)", borderRadius:"var(--ff-r4)", overflow:"hidden", boxShadow:"var(--ff-lift-3)" }}>
        <Pass>
          {/* Live jobs only. No `alwaysShow` and no length guard here — the
              component itself returns null under two jobs, and re-deriving that
              condition at the call site is how two readers of the same rule end
              up disagreeing about it.

              No `onNew` either: a contractor doesn't create jobs, so a "+ NEW"
              chip would be a control that can never succeed.

              The dot is `turn` when one of the hoisted attention rows belongs to
              this job. Rows are keyed `"<kind>-" + job.id`, which is why the
              test is a suffix match — the conversational rows ("reserved",
              "msg-…") carry no job id and correctly match nothing. */}
          <JobSwitcher
            jobs={liveJobs.map((j: any) => ({
              id: j.id,
              label: j.request?.service_needed ?? "Job",
              state: shownAttn.some(a => a.key.endsWith("-" + j.id)) ? "turn" as const : "wait" as const,
            }))}
            activeId={activeJobId}
            onSelect={(id) => {
              const j = liveJobs.find((x: any) => x.id === id);
              if (!j) return;
              // Same four steps as every other jump into a job on this page
              // (see the DashboardSidebar onOpen handler): the stage filter has
              // to be cleared first or it can hide the job being opened.
              setActiveTab("jobs");
              setJobFilter(null);
              if (activeJobId !== j.id) openJob(j);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          />
          <StateLine state={pass.state} pulse={pass.state === "turn"}>{pass.label}</StateLine>
          <Hero>{pass.hero}</Hero>
          {pass.sub && <HeroSub>{pass.sub}</HeroSub>}
          {/* ⚠️ ROW 0 IS OWNED BY THE BAND, NOT BY THE CARD (2026-12-19).
              Before this, the Pass rendered `shownAttn[0].hero` and
              <AttentionCard> below rendered the SAME row again with
              `title={a.hero}` — the identical string twice, about 200px apart,
              with the only button on the lower copy. That is the "alot of
              repeating information" the owner named, and it also meant the
              headline at the top of the page was the one thing on it you
              couldn't act on.

              So the band carries the move and the card starts at row 1 (see
              `shownAttn.slice(1)`). The × appears only on a non-turn row, per
              the `shownAttn` docblock — a turn row cannot be hidden at all, so
              rendering its × would be a control with no effect. */}
          {shownAttn.length > 0 && (
            <div style={{ display:"flex", alignItems:"center", gap:"var(--ff-s2)", flexWrap:"wrap" as const, marginTop:"var(--ff-s4)" }}>
              <Button variant={shownAttn[0].danger ? "danger" : "primary"} onClick={shownAttn[0].onClick}>{shownAttn[0].cta}</Button>
              {!shownAttn[0].turn && (
                <DismissX
                  onClick={() => setHiddenNow(prev => new Set(prev).add(attnRowKey(shownAttn[0].key)))}
                  label="Hide for now"
                  title="Hide until next time you open the dashboard"
                />
              )}
              {shownAttn.length > 1 && (
                <span style={{ fontFamily:"'DM Sans',sans-serif", fontSize:".82rem", color:"rgba(var(--ff-muted), .75)" }}>
                  {(shownAttn.length - 1) + " more below"}
                </span>
              )}
            </div>
          )}
          {pass.meta.length > 0 && (
            <PassMeta>
              {pass.meta.map(m => <PassMetaItem key={m.label} label={m.label} value={m.value} accent={m.accent} />)}
            </PassMeta>
          )}
        </Pass>
      </div>
      )}

      {showProfileCongrats && (
        <ProfileCompleteCelebration
          onClose={() => setShowProfileCongrats(false)}
          onBrowse={() => { setShowProfileCongrats(false); setActiveTab("available"); }}
        />
      )}

      {/* ⚠️ This column was 900px wide with its own `clamp(1rem,4vw,2rem)
          clamp(.75rem,3vw,1.5rem)` padding; <DashContent> is Client's 800px
          and `clamp(1rem,4vw,1.5rem)`. That is a VISIBLE narrowing and it is
          the point of the change, not a side effect — the three dashboards had
          three different column widths and three different paddings, and
          Dash.tsx's docblock records that none of the three was ever decided.
          Client is the stated reference, so Client's numbers won. Do NOT reach
          for `wide` here: that opt-out exists for Admin's list tabs, which
          render wide tables. */}
      <DashContent className={tabAnim}>
        <ProfileCompletionModal role="contractor" contractor={contractor} onSetupPayouts={setupPayouts} />

        {/* ── The three setup banners, GATED TO MY JOBS (2026-12-20) ──────────
            Payout setup, profile gaps and the contractor guide are three
            full-width orange boxes with the same tint, the same `.45` border,
            the same warning/star glyph and the same layout, and they STACK: a
            brand-new pro met all three before seeing a single job, on every
            tab, because they sat outside the tab switch like the band did.

            Gated rather than merged. Each one still answers a different
            question ("we can't pay you", "your profile is thin", "here's how
            this works"), each is separately dismissible and the dismiss state
            is stored per banner, so folding them into one box would mean one ×
            hiding three unrelated facts. The volume problem was never that
            there are three — it was that there were three on Earnings too.

            Same gate spelling as the band above: `activeTab === "jobs"`, never
            a negation. */}
        {activeTab === "jobs" && (<>
        {contractor && !contractor.stripe_payouts_enabled && (() => {
          const steps   = needsFor(stripeNeeds.requirements);
          const waiting = pendingText(stripeNeeds.pending);
          const blocked = disabledText(stripeNeeds.disabled_reason);
          // Nothing outstanding and Stripe is reviewing => reassure, don't nag.
          const onlyWaiting = steps.length === 0 && !!waiting;
          // ⚠️ THE BAND ABOVE ALREADY SAYS THIS, so the banner renders only
          // when it has something the band CANNOT say (2026-12-20). A pro with
          // no bank account was told four times on one screen: the `payout-lock`
          // attention row, the band headline it is hoisted into, this banner,
          // and the Earnings tab. Gating the band to this tab fixed the fourth;
          // this fixes the third.
          //
          // What the band can't carry is Stripe's ITEMISED list — the specific
          // documents outstanding, the "we're reviewing it" note, and the
          // `disabled_reason`. When Stripe has given us none of those, this box
          // is a second copy of the sentence directly above it with a second
          // copy of the same button, so it does not render at all; the band's
          // own "Connect your payouts to continue" row keeps the headline and
          // the control. Never add a bare `else` branch here that re-renders a
          // generic version — that is the duplicate coming back.
          if (steps.length === 0 && !waiting && !blocked) return null;
          return (
          <div style={{ margin:"0 0 1.25rem", padding:"1rem 1.1rem", borderRadius:"12px", background:"rgba(var(--ff-accent-rgb), .1)", border:"1px solid rgba(var(--ff-accent-rgb), .45)", display:"flex", flexWrap:"wrap" as const, alignItems:"center", gap:".75rem", justifyContent:"space-between" }}>
            <div style={{ flex:"1 1 260px" }}>
              <div style={{ display:"flex", alignItems:"center", gap:".4rem", fontSize:".85rem", fontWeight:600, color:"var(--ff-c10)", marginBottom:".3rem" }}>
                <Ic name="alert-triangle" size={14} />{onlyWaiting ? "Payout setup is being reviewed" : "Finish payout setup to get paid"}
              </div>
              <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.5 }}>
                {onlyWaiting
                  ? waiting
                  : (contractor.stripe_account_id
                      ? (steps.length > 0
                          ? "You're almost there — Stripe still needs " + (steps.length === 1 ? "one thing" : steps.length + " things") + " before money for completed jobs can reach you:"
                          : "Your bank connection isn't finished yet. Until it is, money for completed jobs can't be sent to you.")
                      // Corrected 2026-11-03: this used to say "clients can
                      // still book and pay, but your payout stays on hold",
                      // which is wrong in the direction that costs the pro the
                      // job. `contract_ready()`'s fifth reason requires
                      // `stripe_payouts_enabled`, so the four payment-intent
                      // functions return 428 and the client is never charged at
                      // all. The old copy told a pro the one thing they could
                      // safely ignore was the one thing freezing their work.
                      : "You haven't connected a bank account. Until you do, your clients can't be charged for your jobs at all — so a job you win can't start, and messaging on it stays locked.")}
              </div>
              {!onlyWaiting && steps.length > 0 && (
                <ul style={{ margin:".55rem 0 0", padding:0, listStyle:"none", display:"flex", flexDirection:"column" as const, gap: "var(--ff-s2)" }}>
                  {steps.map((n, i) => (
                    <li key={i} style={{ display:"flex", gap: "var(--ff-s2)", alignItems:"flex-start" }}>
                      <span style={{ flex:"0 0 auto", marginTop:".15rem" }}><Ic name="alert-triangle" size={12} color="var(--ff-c10)" /></span>
                      <span>
                        <span style={{ display:"block", fontSize:".8rem", fontWeight:600, color:"var(--ff-text)" }}>{n.label}</span>
                        <span style={{ display:"block", fontSize:".76rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.45 }}>{n.detail}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {!onlyWaiting && waiting && (
                <div style={{ marginTop:".5rem", fontSize:".76rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.45 }}>{waiting}</div>
              )}
              {blocked && (
                <div style={{ marginTop:".5rem", fontSize:".76rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.45 }}>{blocked}</div>
              )}
            </div>
            {!onlyWaiting && (
              <button style={{ ...s.btn, background:"var(--ff-c10)", color:"#fff", border:"none", whiteSpace:"nowrap" as const }} disabled={busyStripe} onClick={setupPayouts}>
                {busyStripe ? "Opening Stripe…" : (contractor.stripe_account_id ? "Finish setup" : "Set up payouts")}
              </button>
            )}
          </div>
          );
        })()}

        {contractor && (() => {
          const gaps = contractorGaps(contractor);
          if (!gaps.length) return null;
          // Dismissed only for this exact set of gaps — if the set changes later
          // (e.g. insurance lapses) the reminder comes back on its own.
          if ((contractor.setup_skipped ?? []).includes(nudgeToken(gaps))) return null;
          return (
            <div style={{ margin:"0 0 1.25rem", padding:"1rem 1.1rem", borderRadius:"12px", background:"rgba(var(--ff-accent-rgb), .1)", border:"1px solid rgba(var(--ff-accent-rgb), .45)", display:"flex", flexWrap:"wrap" as const, alignItems:"center", gap:".75rem", justifyContent:"space-between" }}>
              <div style={{ flex:"1 1 260px" }}>
                <div style={{ display:"flex", alignItems:"center", gap:".4rem", fontSize:".85rem", fontWeight:600, color:"var(--ff-c10)", marginBottom:".3rem" }}>
                  <Ic name="alert-triangle" size={14} />Finish setting up your profile
                </div>
                <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.5, marginBottom:".55rem" }}>
                  Still missing from your profile — tap one to jump straight to it:
                </div>
                <div style={{ display:"flex", gap:".4rem", flexWrap:"wrap" as const }}>
                  {gaps.map(g => (
                    <button key={g.key} onClick={() => focusProfileGap(g.anchor)}
                      style={{ padding:".3rem .65rem", borderRadius:"99px", border:"1px solid rgba(var(--ff-accent-rgb), .45)", background:"rgba(var(--ff-accent-rgb), .12)", color:"var(--ff-c10)", fontFamily:"inherit", fontSize:".76rem", fontWeight:600, cursor:"pointer" }}>
                      {g.label} →
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ display:"flex", flexDirection:"column" as const, alignItems:"stretch", gap:".4rem" }}>
                <button style={{ ...s.btn, background:"var(--ff-c10)", color:"#fff", border:"none", whiteSpace:"nowrap" as const }} onClick={() => focusProfileGap(gaps[0].anchor)}>
                  Complete profile
                </button>
                <button onClick={() => skipSetupStep(nudgeToken(gaps))}
                  style={{ background:"none", border:"none", color:"rgba(var(--ff-muted), .65)", fontFamily:"inherit", fontSize:".74rem", cursor:"pointer", textDecoration:"underline", padding:0 }}>
                  Ignore — my profile is complete
                </button>
              </div>
              {/* Same call as the link beside it, deliberately. The × is the
                  faster affordance; giving it its OWN store for the same fact is
                  how two answers to one question start disagreeing. */}
              <DismissX onClick={() => skipSetupStep(nudgeToken(gaps))} label="Don't show this again" title="Don't show this again" />
            </div>
          );
        })()}

        {/* The contractor guide — how bidding and getting paid actually work.
            A plain link (not SPA navigation) so a full page loads cleanly, and
            dismissible so it doesn't nag a pro who has already read it. */}
        {!guideSeen && (
          <div style={{ margin:"0 0 1.25rem", padding:"1rem 1.1rem", borderRadius:"12px", background:"rgba(var(--ff-accent-rgb), .08)", border:"1px solid rgba(var(--ff-accent-rgb), .25)", display:"flex", flexWrap:"wrap" as const, alignItems:"center", gap:".75rem", justifyContent:"space-between" }}>
            <div style={{ flex:"1 1 260px" }}>
              <div style={{ display:"flex", alignItems:"center", gap:".4rem", fontSize:".85rem", fontWeight:600, color:"var(--ff-c10)", marginBottom:".3rem" }}>
                <Ic name="star" size={14} />Read this first — the contractor guide
              </div>
              <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.5 }}>
                How bidding works, how and when you get paid, and the one step that releases your money. About five minutes, and it saves a lot of guessing.
              </div>
            </div>
            <div style={{ display:"flex", flexDirection:"column" as const, alignItems:"stretch", gap:".4rem" }}>
              <a href="/contractor-guide" onClick={dismissGuide}
                style={{ ...s.btn, background:"var(--ff-c10)", color:"#fff", border:"none", whiteSpace:"nowrap" as const, textAlign:"center" as const, textDecoration:"none" }}>
                Read the guide
              </a>
              <button onClick={dismissGuide}
                style={{ background:"none", border:"none", color:"rgba(var(--ff-muted), .65)", fontFamily:"inherit", fontSize:".74rem", cursor:"pointer", textDecoration:"underline", padding:0 }}>
                Not now
              </button>
            </div>
            <DismissX onClick={dismissGuide} label="Hide this" title="Hide this" />
          </div>
        )}
        </>)}

        {(activeTab === "jobs" || activeTab === "available" || activeTab === "calendar") && (() => {
          // Jobber-style workflow pipeline strip: where every job sits, at a glance.
          // Clicking a stage jumps to the right tab (and filters My Jobs by stage).
          //
          // ── The stage colours are TOKENS as of 2026-11-08 ────────────────
          // They were `#3b82f6` / `#f59e0b` / `#8b5cf6` / `#8b5cf6` /
          // `var(--ff-c10)` / `#22c55e` — four raw hexes imported from the
          // Jobber strip this is modelled on, and every one of them was a
          // LIGHT-MODE BUG of exactly the kind CLAUDE.md describes: a literal
          // renders its dark-mode value on the off-white ground, with nothing
          // thrown. `--ff-success`/`--ff-warn`/`--ff-info` each carry a
          // separate light value, so the strip now follows the theme.
          //
          // ⚠️ The orange is GONE from `working`, and that is Von Restorff,
          // not tidying. The selected chip already spends accent — a `.1`
          // tint plus a `.5` border — so an orange top-rule on a *different*
          // chip put two orange things in one strip, and the one that means
          // "you pressed this" lost. "In progress" is a STATUS, and the
          // question orange answers is "is this the one action for you?", so
          // the answer for a status is a neutral or semantic colour.
          //
          // ⚠️ And the two purples were the SAME hex on two different stages,
          // which means the purple was already carrying no distinction. Five
          // hues for six stages was never a six-step ramp; this palette has no
          // such ramp and inventing one would be a palette change, which is
          // out of scope by decision. So the rule now answers the one question
          // a pro actually asks the strip — WHOSE TURN IS IT:
          //   info    → an opportunity that is not yours yet
          //   warn    → you owe an action
          //   muted   → waiting on someone else
          //   success → money is inbound
          // A new stage picks one of those four. If none fits, the stage is
          // probably two stages.
          const TURN_YOU   = "var(--ff-warn)";
          const TURN_THEM  = "rgba(var(--ff-muted), .3)";
          const TURN_NEW   = "var(--ff-info)";
          const TURN_MONEY = "var(--ff-success)";
          const stages: { key: string; label: string; count: number; color: string; onClick: () => void }[] = [
            { key: "leads", label: "New leads", count: availableJobs.length, color: TURN_NEW,
              onClick: () => { setActiveTab("available"); window.scrollTo({ top: 0, behavior: "smooth" }); } },
            // ⚠️ The labels come from STAGE_LABEL (module level) as of
            // 2026-12-20 — the job card's status pill reads the same table
            // through `jobStatusLabel()`, so the chip a pro taps and the pill
            // on the jobs it filters to CANNOT say different words for one
            // state. They used to: the pill rendered the raw enum. Rename a
            // stage in STAGE_LABEL, never here.
            { key: "propose", label: STAGE_LABEL.propose, count: myJobs.filter(STAGE_MATCH.propose).length, color: TURN_YOU,
              onClick: () => { setActiveTab("jobs"); setJobFilter(f => f === "propose" ? null : "propose"); } },
            { key: "awaiting", label: STAGE_LABEL.awaiting, count: myJobs.filter(STAGE_MATCH.awaiting).length, color: TURN_THEM,
              onClick: () => { setActiveTab("jobs"); setJobFilter(f => f === "awaiting" ? null : "awaiting"); } },
            { key: "scheduled", label: STAGE_LABEL.scheduled, count: myJobs.filter(STAGE_MATCH.scheduled).length, color: TURN_THEM,
              onClick: () => { setActiveTab("jobs"); setJobFilter(f => f === "scheduled" ? null : "scheduled"); } },
            { key: "working", label: STAGE_LABEL.working, count: myJobs.filter(STAGE_MATCH.working).length, color: TURN_YOU,
              onClick: () => { setActiveTab("jobs"); setJobFilter(f => f === "working" ? null : "working"); } },
            { key: "payment", label: STAGE_LABEL.payment, count: myJobs.filter(STAGE_MATCH.payment).length, color: TURN_MONEY,
              onClick: () => { setActiveTab("jobs"); setJobFilter(f => f === "payment" ? null : "payment"); } },
          ];

          // ── A STAGE WITH NOTHING IN IT DOES NOT RENDER (2026-12-20) ───────
          // Owner: "under the top banner there is a bunch of zeros, remove
          // those until they are needed, only show if they are needed." All
          // six chips rendered unconditionally, so a pro between jobs opened
          // his dashboard to a row of six noughts — and the count even dimmed
          // itself to `rgba(var(--ff-muted), .35)` when it was zero, which is
          // precisely the greyed-out tile the standing rule forbids. A chip
          // that filters to an empty list is a control that cannot succeed.
          //
          // ⚠️ This is the "not needed yet → hide" branch of the three-state
          // rule, and it is only legal because a zero here is a KNOWN zero.
          // `eJobs` (jobs) and `eOpen` (list_open_jobs) are both tested in the
          // loader's five-read check, which sets `loadError` and returns
          // before any of this renders — so "we could not tell" never reaches
          // this code dressed as a nought. If a count is ever sourced from a
          // read that is allowed to fail softly, it must NOT be hidden on
          // zero; it earns a DeadEnd instead.
          //
          // ⚠️ The active filter is kept visible even at zero, deliberately.
          // Finishing the last job in a stage you are filtered to would
          // otherwise delete the only control that clears the filter, leaving
          // an empty My Jobs list and no way out of it.
          const shown = stages.filter(st => st.count > 0 || (jobFilter === st.key && activeTab === "jobs"));
          if (!shown.length) return null;

          return (
            <div style={{ display:"flex", gap:".5rem", overflowX:"auto" as const, paddingBottom:".35rem", marginBottom:"1.25rem" }}>
              {shown.map(st => {
                const on = jobFilter === st.key && activeTab === "jobs";
                return (
                  <button
                    key={st.key}
                    onClick={st.onClick}
                    style={{
                      flex:"1 0 108px", minWidth:"108px", padding:".7rem .6rem", textAlign:"left" as const, cursor:"pointer", fontFamily:"inherit",
                      borderRadius:"12px", background: on ? "rgba(var(--ff-accent-rgb), .1)" : "rgba(var(--ff-fg), .045)",
                      border: on ? "1px solid rgba(var(--ff-accent-rgb), .5)" : "1px solid rgba(var(--ff-fg), .06)",
                      borderTop: "3px solid " + st.color,
                    }}
                  >
                    {/* No dimmed-zero branch any more: a zero only survives the
                        filter above when it IS the active filter, and dimming
                        the chip the pro is currently standing on would read as
                        "disabled" on the one chip that is doing something. */}
                    <div style={{ fontSize:"1.25rem", fontWeight:700, color:"var(--ff-text)", lineHeight:1.1 }}>{st.count}</div>
                    <div style={{ fontSize:".68rem", color:"rgba(var(--ff-muted), .6)", marginTop: "var(--ff-s1)", lineHeight:1.25 }}>{st.label}</div>
                  </button>
                );
              })}
            </div>
          );
        })()}

        {/* Needs your attention. The LIST is derived ABOVE the return
            (`shownAttn`) so this card and the Pass can never disagree about
            whether anything is on this pro — that is the whole reason for the
            hoist. <AttentionCard> caps the render and returns null on an empty
            list, so there is no length check here.

            ⚠️ `max={3}`, not the component's default — AND NOT THE 4 IT WAS.
            The contractor side has always surfaced four at once and the extra
            slot is load-bearing: a pro can legitimately have a claim, an unsent
            agreement, missing photos and an unpaid balance at the same moment,
            and all four gate money. That total is unchanged — the Pass now
            renders row 0 (see `.slice(1)` below and the band's own docblock),
            so it is the band's one plus three here. **If you ever un-hoist the
            band's button, `max` and the slice change back together or the count
            silently shifts.** Same pairing as the client side, which went 3 → 2
            on the same day for the same reason.

            Each row is DELIBERATELY not interactive as a whole, exactly as on
            the client side: a <button> cannot contain a <button>, and two
            things have to stay in the trailing slot — the worded CTA and the
            dismiss ×. The wording is load-bearing ("Send agreement" and "See
            what's owed" say what is about to happen; a chevron does not).

            `danger` keeps its own treatment rather than becoming a tone: the
            claim row's button is the only destructive-adjacent control in the
            card, and <Row>'s tones colour the ICON, not the button.

            ⚠️ GATED TO MY JOBS with the band (2026-12-20) — and it has to be
            the SAME gate, not merely a similar one. Row 0 is rendered by the
            band and rows 1+ by this card, so a tab that showed one without the
            other would either repeat row 0 or drop it. They move together. */}
        {activeTab === "jobs" && (
        <AttentionCard max={3}>
          {shownAttn.slice(1).map(a => (
            <Row
              key={a.key}
              icon={a.icon}
              tone={a.tone}
              title={a.hero}
              sub={a.text}
              right={
                <>
                  <Button variant={a.danger ? "danger" : "primary"} onClick={a.onClick}>{a.cta}</Button>
                  {/* Hide for now only — see the hiddenNow docblock. Every row
                      here is either a money gate or state that changes, so
                      nothing in this card is ever dismissed forever.
                      And only a NON-TURN row gets an × at all: `shownAttn`
                      ignores `hiddenNow` for turn rows, so rendering one here
                      would be a button whose press does nothing. */}
                  {!a.turn && (
                    <DismissX
                      onClick={() => setHiddenNow(prev => new Set(prev).add(attnRowKey(a.key)))}
                      label="Hide for now"
                      title="Hide until next time you open the dashboard"
                    />
                  )}
                </>
              }
            />
          ))}
        </AttentionCard>
        )}

        {activeTab === "jobs" && (() => {
          // Search COMPOSES with the pipeline-stage filter rather than replacing
          // it — a pro who clicked "Scheduled" and then typed an address means
          // both, and silently dropping either would show them a job the
          // controls on screen say is hidden.
          const staged = jobFilter && STAGE_MATCH[jobFilter] ? myJobs.filter(STAGE_MATCH[jobFilter]) : myJobs;
          const tokens = searchTokens(search);
          const shown = staged.filter(j => matchesSearch(tokens, jobSearchFields(j)));
          return (
          <div>
            {myJobs.length > 3 && (
              <DashSearch
                value={search}
                onChange={setSearch}
                placeholder="Search jobs — service, client, address or job code"
                resultText={shown.length + " of " + staged.length + " shown"}
              />
            )}
            {jobFilter && myJobs.length > 0 && (
              <div style={{ display:"flex", alignItems:"center", gap:".6rem", marginBottom:"1rem", flexWrap:"wrap" as const }}>
                <span style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .6)" }}>
                  {/* Lowercased at the point of use — one canonical STAGE_LABEL,
                      two sentence positions. See the note where the second copy
                      of this table was deleted. */}
                  Showing {shown.length} job{shown.length === 1 ? "" : "s"} — {(STAGE_LABEL[jobFilter] ?? jobFilter).toLowerCase()}
                </span>
                <button onClick={() => setJobFilter(null)} style={{ ...s.btn, padding:".3rem .75rem", borderRadius:"99px", fontSize:".75rem" }}>Show all ×</button>
              </div>
            )}
            {/* Two different nothings, said differently. "No jobs in this stage"
                is the truth about the pipeline; when a query is what emptied
                the list, saying that would be a lie the pro can't correct. */}
            {myJobs.length > 0 && shown.length === 0 && (
              <div style={{ textAlign:"center" as const, padding:"2.5rem 1.5rem", color:"rgba(var(--ff-muted), .5)", fontSize:".9rem" }}>
                {tokens.length > 0
                  ? <>No jobs match “{search}”. <button type="button" onClick={() => setSearch("")} style={{ background:"none", border:"none", color:"var(--ff-c10)", fontFamily:"inherit", fontSize:".9rem", fontWeight:600, cursor:"pointer", padding:0 }}>Clear search</button></>
                  : <>No jobs {jobFilter ? (STAGE_LABEL[jobFilter] ?? "in this stage").toLowerCase() : "here"} right now.</>}
              </div>
            )}
            {(() => {
              // Persistent "Get set up" checklist — shows until every step is done or
              // skipped ("I don't need this step"). Skips persist to the DB.
              if (!contractor) return null;
              const skipped: string[] = contractor.setup_skipped ?? [];
              const steps = [
                { key: "profile", label: "Complete your profile", done: contractorMissing(contractor).length === 0,
                  sub: contractorMissing(contractor).length > 0 ? "Missing: " + contractorMissing(contractor).join(", ") : "Done — clients can see your credentials.",
                  onClick: () => { const g = contractorGaps(contractor); if (g.length) focusProfileGap(g[0].anchor); else setActiveTab("profile"); }, skippable: false },
                { key: "payouts", label: "Set up payouts", done: !!contractor.stripe_payouts_enabled,
                  sub: contractor.stripe_payouts_enabled ? "Connected — you're ready to get paid." : "Connect a bank account so you can be paid.",
                  // Not skippable: without a payout account we cannot pay them at all.
                  onClick: setupPayouts, skippable: false },
                { key: "availability", label: "Set your working days & hours", done: avail.days.length > 0,
                  sub: avail.days.length > 0 ? "Done — clients see when you work." : "Tell clients when you're available to work.",
                  onClick: () => setActiveTab("profile"), skippable: true },
                { key: "first_bid", label: "Place your first bid", done: bidsCount > 0 || myJobs.length > 0,
                  sub: availableJobs.length > 0 ? availableJobs.length + " open job" + (availableJobs.length === 1 ? "" : "s") + " match your trades right now — fewer bids = easier to win." : "New jobs matching your trades show up in Available Jobs.",
                  onClick: () => setActiveTab("available"), skippable: true },
              ];
              // A skip only counts on a step that's allowed to be skipped, so a
              // historic "payouts" skip can't keep that step hidden any more.
              const remaining = steps.filter(st => !st.done && !(st.skippable && skipped.includes(st.key)));
              if (remaining.length === 0) return null;
              const settled = steps.length - remaining.length;
              return (
                <DashCard style={{ padding:"1.25rem 1.4rem" }}>
                  <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", gap:".6rem", flexWrap:"wrap" as const, marginBottom:".35rem" }}>
                    <h2 style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.35rem", letterSpacing:".03em", lineHeight:1.1, margin:0 }}>Get set up</h2>
                    <span style={{ fontSize:".76rem", color:"rgba(var(--ff-muted), .6)" }}>{settled} of {steps.length} done</span>
                  </div>
                  <div style={{ height:"6px", borderRadius:"99px", background:"rgba(var(--ff-fg), .07)", marginBottom:".6rem", overflow:"hidden" }}>
                    <div style={{ height:"100%", width:(settled / steps.length) * 100 + "%", background:"var(--ff-c10)", borderRadius:"99px", transition:"width .25s ease" }} />
                  </div>
                  {steps.map((step, i) => {
                    const isSkipped = step.skippable && skipped.includes(step.key);
                    return (
                      <div key={step.key} style={{ display:"flex", gap: "var(--ff-s3)", alignItems:"flex-start", padding:".7rem .1rem", borderTop: i === 0 ? "none" : "var(--ff-hair-w) solid rgba(var(--ff-fg), .06)", opacity: isSkipped && !step.done ? .55 : 1 }}>
                        <div style={{ width:"22px", height:"22px", borderRadius:"50%", flexShrink:0, display:"flex", alignItems:"center", justifyContent:"center", background: step.done ? "rgba(var(--ff-success-rgb), .15)" : "rgba(var(--ff-accent-rgb), .12)", border:"1px solid " + (step.done ? "rgba(var(--ff-success-rgb), .4)" : "rgba(var(--ff-accent-rgb), .35)"), color: step.done ? "var(--ff-success)" : "var(--ff-c10)", fontSize:".72rem", fontWeight:700 }}>{step.done ? <Ic name="check" size={12} color="var(--ff-success)" /> : i + 1}</div>
                        <div style={{ flex:1, minWidth:0 }}>
                          <div onClick={step.done || isSkipped ? undefined : step.onClick} style={{ fontSize:".88rem", fontWeight:500, color:"var(--ff-text)", cursor: step.done || isSkipped ? "default" : "pointer", textDecoration: isSkipped && !step.done ? "line-through" : "none" }}>{step.label}</div>
                          <div style={{ fontSize:".76rem", color:"rgba(var(--ff-muted), .55)", marginTop:".1rem" }}>{isSkipped && !step.done ? "Skipped — you can still do this any time from your Profile tab." : step.sub}</div>
                        </div>
                        {!step.done && !isSkipped && (
                          <div style={{ display:"flex", flexDirection:"column" as const, gap:".3rem", alignItems:"flex-end", flexShrink:0 }}>
                            <button onClick={step.onClick} style={{ ...s.btn, background:"var(--ff-c10)", color:"#fff", border:"none", padding:".35rem .8rem", fontSize:".76rem", whiteSpace:"nowrap" as const }}>Do it</button>
                            {step.skippable && (
                              <button onClick={() => skipSetupStep(step.key)} style={{ background:"none", border:"none", color:"rgba(var(--ff-muted), .45)", fontFamily:"inherit", fontSize:".7rem", cursor:"pointer", padding:0, whiteSpace:"nowrap" as const }}>I don't need this step</button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </DashCard>
              );
            })()}
            {/* ⚠️ THE ABSENCE OF AN UNREAD CHIP IS NOT "NO MESSAGES" IF THE READ
                FAILED (2026-12-19). `unreadFor` returns 0 for every job when
                `my_conversations()` errors, so without this line a dropped
                connection renders as a job list with no chips anywhere —
                indistinguishable from a quiet day, and quietly wrong in the one
                direction that costs a pro the job. This is the per-row answer to
                "a failed read is not an empty result": the chips themselves
                cannot each carry a dead end, so the uncertainty is stated ONCE,
                here, above the list the chips belong to.

                Only `convError` — not `inboxError` — because job threads come
                from `my_conversations()` alone. The bid half is request-scoped
                and never attaches to a job card, so folding its failure in here
                would raise an alarm about a surface this list does not show.

                Gated on `myJobs.length > 0`: with no jobs there are no chips to
                be missing, so there is nothing to correct. Refresh is an honest
                remedy here — this is a transient read, not a settled refusal. */}
            {myJobs.length > 0 && convError && (
              <div role="status" style={{ display:"flex", alignItems:"center", gap:".6rem", flexWrap:"wrap" as const, marginBottom:"var(--ff-s3)", padding:".65rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-warn-rgb), .1)", border:"var(--ff-hair-w) solid rgba(var(--ff-warn-rgb), .3)", fontSize:".82rem", color:"var(--ff-text)", lineHeight:1.5 }}>
                <Ic name="alert-triangle" size={14} color="var(--ff-warn)" />
                <span style={{ flex:"1 1 12rem", minWidth:0 }}>We couldn't check your messages just now, so these jobs won't show new-message counts. Nothing has been lost.</span>
                <button onClick={() => void refreshConvs()} style={{ padding:".35rem .8rem", minHeight:"32px", borderRadius:"8px", background:"rgba(var(--ff-accent-rgb), .14)", border:"1px solid rgba(var(--ff-accent-rgb), .4)", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".78rem", fontWeight:600, cursor:"pointer", whiteSpace:"nowrap" as const }}>Try again</button>
              </div>
            )}
            {myJobs.length === 0 ? (
              <div style={{ textAlign:"center" as const, padding:"2.5rem 1.5rem", color:"rgba(var(--ff-muted), .5)" }}>
                <div style={{ marginBottom:".75rem" }}><Ic name="clipboard-list" size={40} color="var(--ff-c10)" /></div>
                <div style={{ fontSize:".95rem", marginBottom:".3rem", color:"var(--ff-text)" }}>No jobs yet</div>
                <div style={{ fontSize:".85rem" }}>Jobs you win show up here. Check <button onClick={() => setActiveTab("available")} style={{ background:"none", border:"none", color:"var(--ff-c10)", fontFamily:"inherit", fontSize:".85rem", fontWeight:600, cursor:"pointer", padding:0 }}>Available Jobs</button> for open work matching your trades.</div>
              </div>
            ) : shown.map(job => (
              <div key={job.id} id={"job-" + job.id} style={{ ...s.jobCard, scrollMarginTop: "5.5rem" }} onClick={() => openJob(job)}>
                {/* The address is the longest thing on this card and it lived in
                    a flex child with no minWidth:0, so it could not shrink —
                    it pushed the status and the price column off the right of
                    a phone. minWidth:0 plus the underlined link's own
                    overflow handling keeps both columns on screen, and the
                    status/price column no longer shrinks to nothing. */}
                <div style={{ display:"flex", gap:".75rem", justifyContent:"space-between", marginBottom:".75rem" }}>
                  <div style={{ minWidth:0, flex:"1 1 auto" }}>
                    <div style={{ fontSize:"1rem", fontWeight:500, marginBottom: "var(--ff-s1)" }}>{job.request?.service_needed ?? "Job"}</div>
                    {/* The job code used to sit HERE, on every collapsed row, in
                        monospace orange — a reference number a pro needs exactly
                        twice (filing a claim, quoting us an email) printed on
                        every line of a list they scan to find today's work. It
                        moved into the expanded card below, which is where the
                        client side has always had it (ClientDashboard renders it
                        for `activeJob` only). Search is unaffected: `jobCode` is
                        still one of the searchable fields at the top of this
                        file, so typing a code still finds the job even though no
                        row displays one. */}
                    <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .6)", marginBottom: "var(--ff-s1)", display:"flex", alignItems:"center", gap:".4rem", flexWrap:"wrap" as const }}>
                      <span><Ic name="user" size={13} style={{ marginRight:4 }} />{job.client?.first_name || "Your client"}</span>
                      {/* ── The unread chip, ALONGSIDE the job (2026-12-19) ──────────
                          The owner's rule for the client side was "keep it along
                          side each request"; this is the same move for a queue of
                          jobs, and it matters MORE here. Before this, `unreadFor`
                          was read in exactly one place on this page — inside the
                          EXPANDED card — so a pro holding five collapsed jobs and
                          one unread message had to open all five to find it. A
                          client typically has one live request and would stumble on
                          it; a pro has a list, and a list hides things.

                          It also carries the whole weight on a phone now: ship 1
                          re-parented Messages under Account, so the inbox is two
                          taps deep. This chip is the ONE-tap route, and it goes
                          straight to the thread rather than merely expanding the
                          card — hence stopPropagation, since the row's own onClick
                          is `openJob`.

                          Hidden at zero, per the three-state rule: an unread count
                          of nothing is space spent on nothing. It reads the SAME
                          `unreadFor` as the in-card button and the bottom-bar
                          badge, so the three cannot disagree about what is unread.
                          The "we could not tell" case is NOT handled by hiding —
                          see the banner above this list. */}
                      {unreadFor(job.id) > 0 && (
                        <button
                          onClick={e => { e.stopPropagation(); if (activeJobId !== job.id) openJob(job); setChatJob(job); void markConvRead(job.id); }}
                          aria-label={unreadFor(job.id) + " unread message" + (unreadFor(job.id) === 1 ? "" : "s") + " about this job"}
                          style={{ display:"inline-flex", alignItems:"center", gap:".3rem", padding:".2rem .5rem", minHeight:"28px", borderRadius:"99px", background:"rgba(var(--ff-accent-rgb), .14)", border:"var(--ff-hair-w) solid rgba(var(--ff-accent-rgb), .4)", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".74rem", fontWeight:600, cursor:"pointer", whiteSpace:"nowrap" as const }}>
                          <Ic name="message-square" size={12} color="var(--ff-c10)" />
                          {unreadFor(job.id) > 9 ? "9+ new" : unreadFor(job.id) + " new"}
                        </button>
                      )}
                    </div>
                    {jobDestination(job).text && (
                      <a href={mapsUrl(jobDestination(job).text)} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
                        title={jobDestination(job).exact ? undefined : "Approximate area — the client confirms their full address when they pay the deposit."}
                        style={{ display:"inline-block", maxWidth:"100%", fontSize:".82rem", color:"rgba(var(--ff-muted), .65)", textDecoration:"underline", textUnderlineOffset:"3px" }}>
                        <Ic name="map-pin" size={13} color="var(--ff-c10)" style={{ marginRight:4 }} />{jobDestination(job).text}{jobDestination(job).exact ? "" : " (approx.)"}
                      </a>
                    )}
                  </div>
                  <div style={{ textAlign:"right" as const, flexShrink:0 }}>
                    {/* A pill rather than "● scheduled". At a glance on a card
                        list, a tinted chip is what separates one job's state
                        from the next; a coloured bullet in body text does not.

                        The ?? fallback is `rgb(var(--ff-muted))` and NOT one of
                        the four status hues on purpose: it fires only for a
                        status STATUS_COLORS has no entry for, and a colour that
                        claims a meaning for an unknown state is a lie. Muted
                        secondary text is the honest answer — the pill still
                        reads, it just doesn't assert. It was `#94a3b8`, which
                        was slate-400 in both themes and so sat at 2.6:1 on the
                        off-white ground; the token is 71,85,105 in light.

                        The TEXT is `jobStatusLabel(job)` as of 2026-12-20, not
                        `job.status.replace("_"," ")`. The raw enum made this
                        pill say "pending confirmation" about a job the strip
                        300px above called "Awaiting payment", and say
                        "assigned" for the two opposite turns the strip splits
                        into "Needs your estimate" and "Awaiting client". Both
                        now read one table. */}
                    <span style={{ display:"inline-block", padding:".22rem .55rem", borderRadius:"99px", fontSize:".7rem", fontWeight:700, letterSpacing:".03em", textTransform:"uppercase" as const, whiteSpace:"nowrap" as const, color: STATUS_COLORS[job.status] ?? "rgb(var(--ff-muted))", background:"rgba(var(--ff-fg), .07)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)" }}>{jobStatusLabel(job)}</span>
                    {job.amount && <div style={{ fontSize:"1rem", fontWeight:600, color:"var(--ff-success)", marginTop:".35rem" }}>${job.amount}</div>}
                  </div>
                </div>
                {activeJobId === job.id && (
                  <div onClick={e => e.stopPropagation()} style={{ marginTop:"1rem", borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .07)", paddingTop:"1rem" }}>
                    {/* Moved down from the collapsed row (2026-12-19) — one
                        code on the job you have open, not one on every row of
                        the list. Same placement and same title as the client
                        side's copy. */}
                    <div style={{ fontSize:".72rem", fontFamily:"monospace", color:"var(--ff-c10)", marginBottom:".75rem" }} title="Quote this Job ID when filing a claim or emailing us">{jobCode(job.id)}</div>
                    <RequestPhotoQuote requestId={job.request_id} photoPath={job.request?.photo_path} estimatedQuote={job.request?.estimated_quote} quoteNotes={job.request?.quote_notes} canQuote={["assigned","scheduled","in_progress"].includes(job.status)} />

                    {/* Every job needs a signed service agreement before the client can pay,
                        so this sits above the pricing/scheduling work — it's the first move. */}
                    <ContractPanel role="contractor" job={job} onUpdated={() => loadContracts([job.id])} highlight={pulseAnchor === CONTRACT_ANCHOR} />

                    {/* No outer price gate: MilestonePanel self-gates on
                        `total <= 2000 && !job.is_milestone`. Gating here on the
                        raw amount hid the panel from a job already ON a milestone
                        plan whose price later dropped to $2,000 or less — the pro
                        could then neither complete a stage nor get paid. */}
                    <MilestonePanel role="contractor" job={job} />

                    {(job.client_approved_at || job.status === "scheduled" || job.status === "pending_confirmation" || job.status === "completed") && (
                      /* The caption and the panel moved INTO JobTimeline on
                         2026-10-30 — they were duplicated here and in
                         ClientDashboard byte-for-byte. This is the first piece
                         of the redesign to reach the contractor dashboard; the
                         rest of this page is still v1 until it is ported, so
                         expect this one block to look newer than its
                         neighbours for now. Don't re-wrap it to match them. */
                      <JobTimeline job={job} />
                    )}

                    {disputes[job.id] && (() => {
                      const d = disputes[job.id];
                      const open = d.status === "open";
                      const responded = !!d.contractor_responded_at;
                      const deadline = d.response_deadline ? new Date(d.response_deadline) : null;
                      const overdue = deadline ? deadline.getTime() < Date.now() : false;
                      return (
                        <div {...jobAnchor(A_CLAIM, { margin:"0 0 1.25rem", padding:"1rem 1.1rem", borderRadius:"12px", background:"rgba(251,191,36,.07)", border:"1px solid rgba(251,191,36,.35)" })}>
                          <div style={{ display:"flex", alignItems:"center", gap:".4rem", fontSize:".82rem", fontWeight:600, color:"var(--ff-warn)", marginBottom:".6rem" }}>
                            <Ic name="alert-triangle" size={14} />{open ? "The client filed a claim on this job" : "Claim resolved"}
                          </div>
                          <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .85)", lineHeight:1.5, marginBottom:".5rem" }}>
                            Your payout is paused while our team reviews. <strong>{d.reason}</strong>
                          </div>
                          {d.description && <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.5, marginBottom:".5rem" }}>&ldquo;{d.description}&rdquo;</div>}
                          <div style={{ fontSize:".76rem", color:"rgba(var(--ff-muted), .6)", lineHeight:1.6, marginBottom:".6rem" }}>
                            {d.requested_remedy && <div>Requested outcome: {d.requested_remedy}</div>}
                            {d.service_date && <div>Date of service: {d.service_date}</div>}
                          </div>
                          {(d.photo_paths ?? []).length > 0 && (
                            <div style={{ display:"flex", flexWrap:"wrap" as const, gap:".4rem", marginBottom: "var(--ff-s3)" }}>
                              {(d.photo_paths ?? []).map((p: string) => claimPhotos[p] ? (
                                <a key={p} href={claimPhotos[p]} target="_blank" rel="noopener noreferrer">
                                  <FadeImg src={claimPhotos[p]} alt="Claim photo" style={{ width:"68px", height:"68px", objectFit:"cover" as const, borderRadius:"8px", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)" }} />
                                </a>
                              ) : null)}
                            </div>
                          )}
                          {open && !responded && (
                            <>
                              <div style={{ fontSize:".78rem", color: overdue ? "var(--ff-danger)" : "var(--ff-warn)", marginBottom:".6rem" }}>
                                <Ic name="clock" size={12} style={{ marginRight:4 }} />
                                {overdue ? "Your response window has passed — you can still respond until our team decides." : `Please respond by ${deadline ? deadline.toLocaleDateString() : "the deadline"}.`}
                              </div>
                              <button style={{ ...s.btn, background:"var(--ff-c10)", color:"#fff", border:"none" }} onClick={() => setClaimToAnswer(d)}>Respond to claim</button>
                            </>
                          )}
                          {responded && (
                            <div style={{ fontSize:".8rem", color:"var(--ff-success)", lineHeight:1.5 }}>
                              <Ic name="check-circle" size={13} style={{ marginRight:4 }} />Your response was submitted. Our team is reviewing both sides.
                              <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .75)", marginTop:".4rem" }}>&ldquo;{d.contractor_response}&rdquo;</div>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    <div style={{ display:"flex", flexDirection:"column", gap: "var(--ff-s3)", marginBottom:"1.25rem" }}>
                      {job.request?.recurring && (
                        <div style={{ display:"flex", gap:".55rem", alignItems:"flex-start", padding:".7rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-accent-rgb), .10)", border:"1px solid rgba(var(--ff-accent-rgb), .28)", marginBottom:".3rem" }}>
                          <Ic name="repeat" size={16} color="var(--ff-c10)" style={{ marginTop:1, flexShrink:0 }} />
                          <div style={{ fontSize:".8rem", color:"var(--ff-text)", lineHeight:1.5 }}>
                            <strong>Recurring job{job.request?.recurring_frequency ? " — " + freqLabel(job.request.recurring_frequency) : ""}.</strong> This client wants a regular pro. Taking it on means committing to show up at the agreed times each visit — reliable recurring work, but please only accept if you can keep the schedule.
                          </div>
                        </div>
                      )}
                      {/* Gated on the live stages. The two flags are never cleared, so
                          without this the "the client changed the time" prompt and its
                          Accept button sat on completed and cancelled jobs forever. */}
                      {job.client_rescheduled_at && !job.reschedule_accepted_at
                        && ["assigned","scheduled","in_progress"].includes(job.status) && (
                        <div {...jobAnchor(A_RESCHED, { padding:".7rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-info-rgb), .10)", border:"1px solid rgba(var(--ff-info-rgb), .30)", marginBottom:".3rem" })}>
                          <div style={{ fontSize:".8rem", color:"var(--ff-text)", lineHeight:1.5, marginBottom:".55rem" }}>
                            <Ic name="calendar" size={14} color="var(--ff-info)" style={{ marginRight:5 }} />
                            <strong>The client changed the time</strong> to {job.scheduled_at ? new Date(job.scheduled_at).toLocaleString() : "a new time"}. Accept it, or propose a different time below if you're not available.
                          </div>
                          <button style={{ ...s.btn, background:"var(--ff-info)", color:"var(--ff-bg)", border:"none" }} disabled={busyJobId === job.id} onClick={() => acceptReschedule(job)}>{busyJobId === job.id ?"…" : "Accept new time"}</button>
                        </div>
                      )}
                      {job.status === "assigned" && (
                        <>
                          {/* The booked time was released because the agreement wasn't
                              signed and paid in time. The job, the estimate and you are
                              all still on it — only the time slot went back. */}
                          {job.slot_released_at && !job.schedule_proposed_at && (
                            <div style={{ padding:".7rem .8rem", borderRadius:"10px", background:"rgba(251,191,36,.08)", border:"1px solid rgba(251,191,36,.35)" }}>
                              <div style={{ fontSize:".82rem", color:"var(--ff-text)", lineHeight:1.55 }}>
                                <Ic name="clock" size={13} color="var(--ff-warn)" style={{ marginRight:5 }} />
                                <strong>The booked time was released.</strong>{job.slot_released_from ? " " + new Date(job.slot_released_from).toLocaleString() + " came round without the agreement being signed and paid, so we freed the slot rather than hold it." : " The agreement wasn't signed and paid in time, so we freed the slot rather than hold it."} You still have this job — propose a new time below and your client can approve it as usual.
                              </div>
                            </div>
                          )}
                          {/* Walkthrough-first: a free site visit before the priced estimate. */}
                          {job.walkthrough_done_at ? (
                            <div style={{ fontSize:".82rem", color:"var(--ff-success)" }}><Ic name="check-circle" size={13} style={{ marginRight:4 }} />Walkthrough done — send your estimate below while it's fresh.</div>
                          ) : job.walkthrough_proposed_at && job.walkthrough_approved_at ? (
                            <div {...jobAnchor(A_WALK, { padding:".7rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-success-rgb), .08)", border:"1px solid rgba(var(--ff-success-rgb), .3)" })}>
                              <div style={{ fontSize:".82rem", color:"var(--ff-text)", lineHeight:1.5, marginBottom:".55rem" }}>
                                <Ic name="calendar" size={14} color="var(--ff-success)" style={{ marginRight:5 }} />
                                <strong>Walkthrough confirmed</strong> for {job.walkthrough_at ? new Date(job.walkthrough_at).toLocaleString() : "the agreed time"}. It's a free visit — after you've seen the space, mark it done and send your estimate.
                              </div>
                              <button style={{ ...s.btn, background:"var(--ff-success)", color:"var(--ff-bg)", border:"none", fontWeight:600 }} disabled={busyJobId === job.id} onClick={() => completeWalkthrough(job)}>{busyJobId === job.id ? "…" : "✓ Walkthrough done"}</button>
                            </div>
                          ) : job.walkthrough_proposed_at ? (
                            <div style={{ padding:".7rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-accent-rgb), .08)", border:"1px solid rgba(var(--ff-accent-rgb), .28)" }}>
                              <div style={{ fontSize:".82rem", color:"var(--ff-text)", lineHeight:1.5, marginBottom:".55rem" }}>
                                <Ic name="clock" size={13} color="var(--ff-c10)" style={{ marginRight:5 }} />
                                Waiting for the client to confirm your walkthrough on <strong>{job.walkthrough_at ? new Date(job.walkthrough_at).toLocaleString() : "the proposed time"}</strong>. Need to change it?
                              </div>
                              <div style={{ display:"flex", gap:".5rem", flexWrap:"wrap" as const, alignItems:"center" }}>
                                <input type="datetime-local" value={wtForm.when} onChange={e => setWtForm(f => ({ ...f, when: e.target.value }))} style={{ ...ffInp, width:"auto" }} />
                                <button style={s.btn} disabled={busyJobId === job.id} onClick={() => proposeWalkthrough(job)}>{busyJobId === job.id ? "…" : "Update time"}</button>
                              </div>
                            </div>
                          ) : !job.schedule_proposed_at && (
                            <div style={{ padding:".7rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-fg), .03)", border:"1px dashed rgba(var(--ff-fg), .14)" }}>
                              {!wtOpen ? (
                                <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .7)", lineHeight:1.5 }}>
                                  Hard to price without seeing it?{" "}
                                  <button type="button" onClick={() => setWtOpen(true)} style={{ background:"none", border:"none", color:"var(--ff-c10)", fontFamily:"inherit", fontSize:".8rem", fontWeight:600, cursor:"pointer", padding:0, textDecoration:"underline" }}>Propose a free walkthrough first</button>
                                  {" "}— see the space, then send your estimate on the spot.
                                </div>
                              ) : (
                                <>
                                  <div style={{ fontSize:".8rem", color:"var(--ff-text)", lineHeight:1.5, marginBottom:".55rem" }}><strong>Propose a walkthrough visit.</strong> The client approves the time — it's free, nothing is charged. After the visit, send your estimate below.</div>
                                  <div style={{ display:"flex", flexDirection:"column" as const, gap:".5rem" }}>
                                    <input type="datetime-local" value={wtForm.when} onChange={e => setWtForm(f => ({ ...f, when: e.target.value }))} style={{ ...ffInp, width:"auto", alignSelf:"flex-start" }} />
                                    <input placeholder="Note for the client (optional, e.g. takes about 20 minutes)" value={wtForm.note} onChange={e => setWtForm(f => ({ ...f, note: e.target.value }))} style={ffInp} />
                                    <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                                      <button style={{ ...s.btn, background:"var(--ff-c10)", color:"#fff", border:"none" }} disabled={busyJobId === job.id} onClick={() => proposeWalkthrough(job)}>{busyJobId === job.id ? "Sending…" : "Propose walkthrough"}</button>
                                      <button style={s.btn} disabled={busyJobId === job.id} onClick={() => setWtOpen(false)}>Cancel</button>
                                    </div>
                                  </div>
                                </>
                              )}
                            </div>
                          )}
                          {job.schedule_proposed_at && !job.client_approved_at && (
                            <div style={{ fontSize:".8rem", color:"var(--ff-warn)" }}><Ic name="clock" size={13} style={{ marginRight:4 }} />Waiting for the client to approve {job.scheduled_at ? new Date(job.scheduled_at).toLocaleString() : "your proposed time"}. You can update it below.</div>
                          )}
                          {/* The propose form is wrapped so "Propose now" / "Send estimate"
                              can ring the WHOLE form rather than a single field. The wrapper
                              re-declares the parent's flex column and gap, so it changes
                              nothing visually — these were siblings of the gapped column. */}
                          <div {...jobAnchor(A_PROPOSE, { display:"flex", flexDirection:"column" as const, gap: "var(--ff-s3)" })}>
                          <ScheduleField value={proposeForm.when} onChange={(v) => setProposeForm(f => ({ ...f, when: v }))} />
                          <div>
                            <div style={{ fontSize:".7rem", textTransform:"uppercase" as const, letterSpacing:".1em", color:"rgba(var(--ff-muted), .4)", marginBottom: "var(--ff-s1)" }}>Price ($)</div>
                            {/* Third and last typed total. `proposeEstimate`
                                sends `quoteTotal(proposeForm)` (line ~764), so
                                the breakdown wins here too. */}
                            {hasBreakdown(proposeForm)
                              ? <ItemisedTotalNote v={proposeForm} />
                              : <input type="number" min="0" value={proposeForm.amount} placeholder="e.g. 250" onChange={e => setProposeForm(f => ({ ...f, amount: e.target.value, used_base_price:false }))} style={{ width:"100%", padding:".55rem .7rem", background:"rgba(var(--ff-fg), .06)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", borderRadius:"8px", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".85rem", boxSizing:"border-box" as const }} />}
                          </div>
                          <textarea value={proposeForm.notes} rows={2} placeholder="Notes for the client (optional)" onChange={e => setProposeForm(f => ({ ...f, notes: e.target.value }))} style={{ width:"100%", padding:".55rem .7rem", background:"rgba(var(--ff-fg), .06)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", borderRadius:"8px", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".85rem", boxSizing:"border-box" as const, resize:"vertical" as const }} />
                          <QuoteBreakdown v={proposeForm} on={pp => setProposeForm(f => ({ ...f, ...pp }))} calloutHint={contractor?.min_callout ?? null} price={priceFor(job.request?.service_needed)} />
                          {/* Optional add-ons the client can tick when approving — great upsell for
                              "while I'm there" extras. Not part of the base price. */}
                          <div style={{ padding:".7rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-fg), .03)", border:"1px dashed rgba(var(--ff-fg), .14)" }}>
                            <div style={{ fontSize:".72rem", textTransform:"uppercase" as const, letterSpacing:".1em", color:"rgba(var(--ff-muted), .5)", fontWeight:700, marginBottom: "var(--ff-s1)" }}>Optional add-ons</div>
                            <div style={{ fontSize:".74rem", color:"rgba(var(--ff-muted), .55)", lineHeight:1.45, marginBottom: proposeForm.items.length ? ".55rem" : ".45rem" }}>
                              Offer extras the client can tick when approving (e.g. "Replace supply lines — $45"). They're added on top of your price only if the client picks them.
                            </div>
                            {proposeForm.items.map((it, idx) => (
                              <div key={idx} style={{ display:"flex", gap: "var(--ff-s2)", alignItems:"center", marginBottom:".4rem" }}>
                                <input value={it.label} placeholder="Add-on description" onChange={e => setProposeForm(f => ({ ...f, items: f.items.map((x,i) => i === idx ? { ...x, label: e.target.value } : x) }))} style={{ ...ffInp, flex:"1 1 140px" }} />
                                <input type="number" min="0" value={it.amount} placeholder="$" onChange={e => setProposeForm(f => ({ ...f, items: f.items.map((x,i) => i === idx ? { ...x, amount: e.target.value } : x) }))} style={{ ...ffInp, width:"86px", flex:"0 0 86px" }} />
                                <button type="button" aria-label="Remove add-on" onClick={() => setProposeForm(f => ({ ...f, items: f.items.filter((_,i) => i !== idx) }))} style={{ background:"none", border:"none", color:"rgba(var(--ff-muted), .45)", fontFamily:"inherit", fontSize:"1rem", cursor:"pointer", padding:"0 .15rem", flexShrink:0 }}>×</button>
                              </div>
                            ))}
                            {proposeForm.items.length < 15 && (
                              <button type="button" onClick={() => setProposeForm(f => ({ ...f, items: [...f.items, { label:"", amount:"" }] }))} style={{ background:"none", border:"none", color:"var(--ff-c10)", fontFamily:"inherit", fontSize:".8rem", fontWeight:600, cursor:"pointer", padding:0 }}>+ Add an optional item</button>
                            )}
                          </div>
                          <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                            <button style={{ ...s.btn, background:"var(--ff-c10)", color:"#fff", border:"none" }} disabled={busyJobId === job.id} onClick={() => proposeSchedule(job)}>{busyJobId === job.id ?"Sending…" : (job.schedule_proposed_at ? "Update proposal" : "Propose time & price")}</button>
                            {canWithdraw(job) && <button style={{ ...s.btn, color:"var(--ff-danger)", borderColor:"rgba(var(--ff-danger-rgb), .3)", background:"rgba(var(--ff-danger-rgb), .08)" }} disabled={busyJobId === job.id} onClick={() => withdrawJob(job)}>Withdraw</button>}
                          </div>
                          {/* A client can move the time on a job they've already paid for,
                              which flips it back to 'assigned' — so this branch can render
                              on a job holding money. Two things follow. Withdraw is hidden
                              above, and the price control the propose form offers would be
                              rejected, so the real one is mounted here. */}
                          {/* Keyed on money actually being held, NOT on !canWithdraw —
                              canWithdraw is deliberately stricter than the server and also
                              hides on a milestone job holding nothing yet, where this
                              wording would be a plain lie. There, the button is simply
                              absent and nothing is claimed. */}
                          {(job.payment_status ?? "unpaid") !== "unpaid" && (
                            <div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .6)", lineHeight:1.5 }}>
                              This job is paid for, so it can't be withdrawn here — message the client, or email hello@freddyfixit.ca if something's gone wrong.
                            </div>
                          )}
                          </div>
                          {(job.payment_status ?? "unpaid") !== "unpaid" && renderPriceChange(job)}
                        </>
                      )}
                      {(job.status === "scheduled" || job.status === "in_progress") && (
                        <>
                          <div style={{ fontSize:".85rem", color:"var(--ff-success)" }}><Ic name="calendar" size={13} style={{ marginRight:4 }} />Booked for {job.scheduled_at ? new Date(job.scheduled_at).toLocaleString() : "the agreed time"}{job.amount ? " · $" + job.amount : ""}.</div>
                          {Array.isArray(job.quote_items) && job.quote_items.some((i: any) => i.accepted) && (
                            <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .7)", lineHeight:1.5 }}>
                              <Ic name="check-circle" size={13} color="var(--ff-success)" style={{ marginRight:4 }} />
                              Add-ons the client picked: {job.quote_items.filter((i: any) => i.accepted).map((i: any) => i.label + " ($" + i.amount + ")").join(", ")} — included in the price above.
                            </div>
                          )}
                          <JobTimer job={job} role="contractor" hourlyRate={contractor?.hourly_rate ?? null} onError={m => notify(m)}
                            onBill={(_h, amt, reason) => {
                              setRequoteForm(o => ({ ...o, [job.id]: { ...(o[job.id] ?? { amount:"", reason:"", labour:"", parts:"", callout:"", subject:false }), amount: amt != null ? String(amt) : (o[job.id]?.amount ?? ""), labour:"", parts:"", callout:"", reason } }));
                              setRequoteOpen(o => ({ ...o, [job.id]: true }));
                            }} />
                          <JobChecklist job={job} role="contractor" onError={m => notify(m)} />
                          <JobExpenses jobId={job.id} items={expenses.filter(e => e.job_id === job.id)} payout={netPayout(job)}
                            onAdd={r => setExpenses(p => [r, ...p])} onDelete={id => setExpenses(p => p.filter(e => e.id !== id))} onError={m => notify(m)} />
                          {/* Heading out: tappable map + on-my-way, side by side */}
                          <div {...jobAnchor(A_ONWAY, { display:"flex", gap:".6rem", flexWrap:"wrap" as const, alignItems:"stretch" })}>
                            {/* The label is keyed on `exact`, not decoration. A pro
                                who reads "Job location" over a postal centroid drives
                                to the right block and the wrong door, and — because
                                the copy sounded definite — never thinks to ask. */}
                            {jobDestination(job).text && (
                              <a href={mapsUrl(jobDestination(job).text)} target="_blank" rel="noopener noreferrer"
                                style={{ flex:"1 1 230px", minWidth:0, display:"flex", alignItems:"center", gap:".65rem", padding:".75rem .9rem", borderRadius:"12px", background:"rgba(var(--ff-fg), .05)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", textDecoration:"none" }}>
                                <Ic name="map-pin" size={20} color="var(--ff-c10)" style={{ flexShrink:0 }} />
                                <div style={{ minWidth:0 }}>
                                  <div style={{ fontSize:".66rem", textTransform:"uppercase" as const, letterSpacing:".08em", color:"rgba(var(--ff-muted), .5)", marginBottom:".15rem" }}>{jobDestination(job).exact ? "Service address — tap for directions" : "Approximate area only — ask the client to confirm"}</div>
                                  <div style={{ fontSize:".86rem", fontWeight:600, color:"var(--ff-text)", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" as const }}>{jobDestination(job).text}</div>
                                </div>
                              </a>
                            )}
                            {job.on_my_way_at ? (
                              <div style={{ flex:"1 1 190px", display:"flex", alignItems:"center", justifyContent:"center", gap: "var(--ff-s2)", padding:".75rem .9rem", borderRadius:"12px", background:"rgba(var(--ff-success-rgb), .1)", border:"1px solid rgba(var(--ff-success-rgb), .35)", fontSize:".84rem", color:"var(--ff-success)", fontWeight:600, textAlign:"center" as const }}>
                                <Ic name="check-circle" size={16} color="var(--ff-success)" style={{ flexShrink:0 }} />Client knows you're on the way
                              </div>
                            ) : (
                              <button disabled={busyJobId === job.id} onClick={() => onMyWay(job)}
                                style={{ flex:"1 1 190px", padding:".75rem 1.1rem", borderRadius:"12px", border:"none", background:"var(--ff-c10)", color:"#fff", fontFamily:"inherit", fontSize:".95rem", fontWeight:700, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap: "var(--ff-s2)" }}>
                                <Ic name="map-pin" size={17} color="#fff" style={{ flexShrink:0 }} />{busyJobId === job.id ? "Sending…" : "I'm on my way"}
                              </button>
                            )}
                          </div>
                          {/* Anchored so the "still needs a before/after photo" attention row
                              lands on the uploader itself. Safe as a bare id: the sibling
                              <JobPhotos> below lives in the mutually exclusive
                              pending_confirmation branch, so the two never render together. */}
                          <div {...jobAnchor(A_PHOTOS)}>
                            <JobPhotos job={job} role="contractor" onError={m => notify(m)} onSaved={(kind, path) => patchJobPhoto(job.id, kind, path)} />
                          </div>
                          <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                            {/* ⚠️ HIDDEN WHILE PHOTOS ARE OUTSTANDING, NOT DIMMED
                                (2026-12-20). It used to render at `.55` with
                                `cursor:not-allowed`, `disabled`, a `title`
                                tooltip AND the sentence below — one fact said
                                four ways, with a dead control at the middle of
                                it. The owner's rule is the three states: not
                                needed yet → hide; blocked and we know why →
                                the plain-English reason and the thing that
                                clears it, never a dead control.

                                This is the MIDDLE state, so the reason has to
                                stay, and it does: the sentence below names the
                                exact photos and the <JobPhotos> uploader that
                                clears it is directly above. The tooltip went
                                with the button — a tooltip is hover-only, and
                                this is a phone-first screen, so it was telling
                                nobody anything on the device that matters.

                                Hiding on `photosMissing(job)` is hiding on the
                                SHARED predicate, which is what keeps this and
                                the sentence from ever disagreeing. Note the
                                safe direction: `photosMissing` returns [] when
                                it has nothing to go on, so an unknown shows
                                the button and the server guard refuses — never
                                the reverse. */}
                            {!job.is_milestone && photosMissing(job).length === 0 && <button style={{ ...s.btn, background:"var(--ff-success)", color:"var(--ff-bg)", border:"none", fontWeight:600 }} disabled={busyJobId === job.id} onClick={() => markComplete(job)}>{busyJobId === job.id ?"Working…" : "✓ Mark complete"}</button>}
                            {canWithdraw(job) && <button style={{ ...s.btn, color:"var(--ff-danger)", borderColor:"rgba(var(--ff-danger-rgb), .3)", background:"rgba(var(--ff-danger-rgb), .08)" }} disabled={busyJobId === job.id} onClick={() => withdrawJob(job)}>Withdraw</button>}
                          </div>
                          {!job.is_milestone && photosMissing(job).length > 0 && (
                            <div style={{ fontSize:".78rem", color:"var(--ff-c10)", display:"flex", alignItems:"center", gap:".35rem" }}>
                              <Ic name="camera" size={13} color="var(--ff-c10)" style={{ flexShrink:0 }} />
                              Add {photosMissing(job).join(" and ")} to mark this job complete.
                            </div>
                          )}
                          {renderPriceChange(job)}
                        </>
                      )}
                      {job.status === "pending_confirmation" && (
                        <>
                          <div style={{ fontSize:".85rem", color:"var(--ff-warn)" }}><Ic name="clock" size={13} style={{ marginRight:4 }} />You marked this complete — waiting for the client to confirm.</div>
                          {awaitingBalance(job) && (
                            <div {...jobAnchor(A_BALANCE, { background:"rgba(var(--ff-accent-rgb), .08)", border:"1px solid rgba(var(--ff-accent-rgb), .18)", borderRadius:"10px", padding:".7rem .8rem", fontSize:".82rem", color:"var(--ff-text)", lineHeight:1.5 })}>
                              <Ic name="dollar" size={13} color="var(--ff-c10)" style={{ marginRight:4 }} />
                              <strong>{"The client still owes $" + jobBalanceDue(job).toFixed(2) + "."}</strong> They paid a deposit to book you and pay the rest now the work is done. They can't confirm — and your payout can't be released — until that balance is in.
                              {/* ⚠️ This card used to end "a friendly message from you
                                  usually speeds it up" — advice, with no control attached
                                  to it, on the one screen where the contractor is often
                                  standing next to the person who can clear the balance.
                                  The control below is that button. It hides on the same
                                  `awaitingBalance(job)` predicate as the sentence above,
                                  so the ask and the explanation can never disagree.

                                  ⚠️ This comment deliberately does NOT spell the mounted
                                  tag. check_mounts.py does not strip comments, so the
                                  first draft of this note SATISFIED its own needle and
                                  the backwards test passed with the button deleted --
                                  the exact trap recorded at `clientTurn` in that file.
                                  A needle a comment can satisfy is not a needle. */}
                              <CollectPayment job={job} onError={m => notify(m)} />
                            </div>
                          )}
                          <JobPhotos job={job} role="contractor" onError={m => notify(m)} onSaved={(kind, path) => patchJobPhoto(job.id, kind, path)} />
                          <JobTimer job={job} role="contractor" hourlyRate={contractor?.hourly_rate ?? null} onError={m => notify(m)}
                            onBill={(_h, amt, reason) => {
                              setRequoteForm(o => ({ ...o, [job.id]: { ...(o[job.id] ?? { amount:"", reason:"", labour:"", parts:"", callout:"", subject:false }), amount: amt != null ? String(amt) : (o[job.id]?.amount ?? ""), labour:"", parts:"", callout:"", reason } }));
                              setRequoteOpen(o => ({ ...o, [job.id]: true }));
                            }} />
                          <JobChecklist job={job} role="contractor" onError={m => notify(m)} />
                          <JobExpenses jobId={job.id} items={expenses.filter(e => e.job_id === job.id)} payout={netPayout(job)}
                            onAdd={r => setExpenses(p => [r, ...p])} onDelete={id => setExpenses(p => p.filter(e => e.id !== id))} onError={m => notify(m)} />
                          {renderPriceChange(job)}
                        </>
                      )}
                      {job.status === "completed" && (
                        <div style={{ fontSize:".85rem", color:"var(--ff-success)" }}><Ic name="check-circle" size={13} style={{ marginRight:4 }} />Job completed and confirmed.</div>
                      )}
                    </div>

                    <button
                      onClick={() => { setChatJob(job); if (unreadFor(job.id) > 0) void markConvRead(job.id); }}
                      style={{ display:"flex", alignItems:"center", gap:".5rem", width:"100%", justifyContent:"center", padding:".7rem 1rem", background:"rgba(var(--ff-accent-rgb), .1)", border:"1px solid rgba(var(--ff-accent-rgb), .3)", borderRadius:"10px", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".88rem", fontWeight:500, cursor:"pointer" }}>
                      <Ic name="message-square" size={15} />
                      {job.status === "completed"
                        ? `View chat with ${job.client?.first_name || "your client"}`
                        : `Message ${job.client?.first_name || "your client"}`}
                      {unreadFor(job.id) > 0 && (
                        <span style={{ minWidth:18, height:18, padding:"0 .3rem", borderRadius:999, background:"var(--ff-c10)", color:"#fff", fontSize:".68rem", fontWeight:700, display:"flex", alignItems:"center", justifyContent:"center" }}>
                          {unreadFor(job.id) > 9 ? "9+" : unreadFor(job.id)}
                        </span>
                      )}
                    </button>

                    {/* ── THE CALL ENTRY (2026-12-22) ──────────────────────────
                        Directly under Message, because the two are one decision:
                        "reach my client now" or "reach them later". Separating
                        them would make the pro hunt for the urgent one.

                        ⚠️ THIS IS THE SURFACE THE FEATURE WAS BUILT FOR.
                        `chat_guard()` BLOCKS a phone number typed into chat, and
                        the person who feels that block is the pro standing at a
                        locked gate with a client who isn't reading messages. Up
                        to now their only two options were to break the rule or
                        give up on the job — which is circumvention pressure, not
                        a user-education problem. Deleting this button does not
                        remove a convenience, it restores that pressure.

                        `payoutLockCtx` is the SAME object the chat lock reads, so
                        a pro who can't message can't call either and the two can
                        never disagree about why. `canCall` and
                        `platform_status().calling` are both asked inside the
                        component — there is no branch here, and no disabled
                        state, because a Call button that cannot call is exactly
                        what the three-states rule forbids. */}
                    <CallButton job={job} ctx={payoutLockCtx} label={`Call ${job.client?.first_name || "your client"}`} />
                  </div>
                )}
              </div>
            ))}
          </div>
          );
        })()}

        {activeTab === "messages" && (
          <MessagesInbox
            conversations={inboxRows}
            loading={inboxLoading}
            error={inboxError}
            meId={profile?.id}
            onOpen={openConversation}
            onRetry={() => { void refreshConvs(); void bid.refresh(); }}
          />
        )}

        {activeTab === "calendar" && (
          <JobsCalendar
            jobs={myJobs}
            statusColors={STATUS_COLORS}
            onOpen={(job) => { setActiveTab("jobs"); setJobFilter(null); if (activeJobId !== job.id) openJob(job); window.scrollTo({ top: 0, behavior: "smooth" }); }}
          />
        )}

        {activeTab === "available" && <ContractorAvailableTab search={search} availableJobs={availableJobs} contractor={contractor} setActiveTab={setActiveTab} s={s} setSearch={setSearch} priceFor={priceFor} pricing={pricing} bidOpen={bidOpen} setBidOpen={setBidOpen} bid={bid} setBidChat={setBidChat} bidForm={bidForm} setBid={setBid} busyBid={busyBid} placeBid={placeBid} hideJob={hideJob} hiding={hiding} openQuote={openQuote} quoteBusy={quoteBusy} editBid={editBid} editBidBusy={editBidBusy} />}

        {activeTab === "profile" && <ContractorProfileTab contractor={contractor} profile={profile} pulseAnchor={pulseAnchor} setShowProfileCongrats={setShowProfileCongrats} setContractor={setContractor} setOpenToOther={setOpenToOther} pricingForm={pricingForm} setPricingForm={setPricingForm} s={s} busyPricing={busyPricing} savePricing={savePricing} googleUrl={googleUrl} setGoogleUrl={setGoogleUrl} busyPf={busyPf} saveGoogleUrl={saveGoogleUrl} portfolio={portfolio} pfUrl={pfUrl} deletePortfolioItem={deletePortfolioItem} pfForm={pfForm} setPfForm={setPfForm} addPortfolioItem={addPortfolioItem} avail={avail} showCustomAvail={showCustomAvail} setShowCustomAvail={setShowCustomAvail} setAvailDays={setAvailDays} dayIsOn={dayIsOn} toggleDay={toggleDay} setAvailStart={setAvailStart} setAvailEnd={setAvailEnd} />}

        {activeTab === "earnings" && <ContractorEarningsTab earn={earn} s={s} goalInput={goalInput} setGoalInput={setGoalInput} savingGoal={savingGoal} saveGoal={saveGoal} totalEarned={totalEarned} contractor={contractor} myJobs={myJobs} streak={streak} respMins={respMins} expensesFailed={expensesFailed} expenses={expenses} awaitingTotal={awaitingTotal} awaitingJobs={awaitingJobs} stripeNeeds={stripeNeeds} busyStripe={busyStripe} setupPayouts={setupPayouts} exportPayoutsCsv={exportPayoutsCsv} netPayout={netPayout} openPayoutStatement={openPayoutStatement} openEarningsSummary={openEarningsSummary} payoutYears={payoutYears} payoutStatus={payoutStatus} payoutFailed={payoutFailed} busyCashout={busyCashout} cashOut={cashOut} openPayoutDashboard={openPayoutDashboard} reloadPayout={() => { void loadPayout(); }} />}

        {activeTab === "reviews" && <ContractorReviewsTab myReviews={myReviews} s={s} />}

      </DashContent>
        {/* Clears the fixed bottom bar. Measured, not assumed: the morphed state
            is taller, and the coarse-pointer font floor can wrap a label. A
            hardcoded rem here is the same stale-constant bug the top nav had. */}
        {narrow && <div aria-hidden="true" style={{ height: "calc(var(--ff-botnav-h, 0px) + 1rem)" }} />}
        </div>
      </div>

      {/* The phone nav.
          No `primary` here, and the omission is a decision rather than a gap.
          The client bar's centre control posts a request — the one thing that
          whole surface exists for. A contractor has no global create action:
          the equivalent move is placing a bid, which belongs to a specific job
          and is already the primary control inside that job's card. Inventing a
          centre button to fill the slot would mean inventing a destination for
          it, and an accent-filled control that merely navigates is the "space
          spent on nothing" the owner asked us to stop spending. Consequence
          worth knowing: the top-level state has NO accent-filled control, so
          Back remains the only one on the whole bar — which is stronger Von
          Restorff than the client side gets, not weaker. */}
      {narrow && (
        <DashboardBottomBar
          items={phoneNav(navCounts).map(it => {
            if (it.key === "available" && contractor?.status === "active" && availableJobs.length > 0) return { ...it, badge: availableJobs.length };
            // Unread rides up to the Account parent because Messages lives
            // inside it on this side. A count you can only see once you are
            // already in the drawer answers a question nobody asked.
            if (it.key === "profile" && msgUnread > 0) return { ...it, badge: msgUnread };
            return it;
          })}
          active={activeTab}
          onSelect={(k) => setActiveTab(k as any)}
        />
      )}

      {bidChat && profile && (
        <BidChat
          requestId={bidChat.requestId}
          contractorId={profile.id}
          meId={profile.id}
          role="contractor"
          title={bidChat.title}
          otherName={bidChat.name}
          onRead={() => void bid.markRead(bidChat.requestId, profile.id)}
          onClose={() => { setBidChat(null); void bid.refresh(); }}
        />
      )}
      {timePromptJob && profile && !chatJob && (
        <ChatTimePrompt
          job={timePromptJob}
          title={timePromptJob.request?.service_needed ?? "This job"}
          onClose={() => setTimeDismissed(prev => new Set(prev).add(timePromptJob.id))}
          onSuggest={() => setChatJob(timePromptJob)}
          onResolved={(outcome) => {
            const now = new Date().toISOString();
            setMyJobs(prev => prev.map(j => j.id === timePromptJob.id
              ? { ...j, chat_time_resolved_at: now,
                  ...(outcome === "scheduled" || outcome === "penciled" || outcome === "proposal_updated"
                    ? { scheduled_at: timePromptJob.chat_time_at } : {}),
                  ...(outcome === "scheduled" ? { status: "scheduled" } : {}) }
              : j));
            if (outcome === "declined") setTimeDismissed(prev => new Set(prev).add(timePromptJob.id));
            else notify(outcome === "ignored" ? "Nothing to update on that job." : "Time saved — it's on your calendar.", outcome === "ignored" ? "err" : "ok");
          }}
        />
      )}
      {chatJob && profile && (
        <JobChat
          jobId={chatJob.id}
          meId={profile.id}
          title={`Chat with ${chatJob.client?.first_name || "your client"}`}
          job={chatJob}
          role="contractor"
          // Stays open right through the claim window — a client needs to reach
          // their pro while deciding, and for the 3 days they have to raise a
          // problem afterwards. chatReadOnly is the single rule for that.
          //
          // The viewer context adds exactly one lock: a pro who won a job but
          // hasn't finished payout setup can read but not write, because
          // contract_ready() means the client cannot be charged for that job at
          // all. `contractor` is null while loading or if the read failed, which
          // leaves payoutsEnabled undefined and the predicate open.
          readOnly={chatReadOnly(chatJob, payoutLockCtx)}
          closedReason={chatClosedReason(chatJob, payoutLockCtx)}
          // Only the payout lock is clearable from inside the drawer, and only
          // while it's actually the reason — a cancelled or paid-out job must
          // keep the quiet grey notice, not an orange alert offering Stripe.
          closedAction={!contractor.stripe_payouts_enabled && jobIsLive(chatJob)
            ? { label: "Connect payouts", onClick: () => { void setupPayouts(); } }
            : null}
          onJump={() => { setActiveTab("jobs"); setJobFilter(null); if (activeJobId !== chatJob.id) openJob(chatJob); window.scrollTo({ top: 0, behavior: "smooth" }); }}
          onJobPatch={(patch) => {
            setMyJobs(prev => prev.map(j => (j.id === chatJob.id ? { ...j, ...patch } : j)));
            setChatJob((j: any) => (j ? { ...j, ...patch } : j));
          }}
          onClose={() => { setChatJob(null); void refreshConvs(); }}
        />
      )}
      {claimToAnswer && profile && (
        <RespondToClaim
          disputeId={claimToAnswer.id}
          userId={profile.id}
          claim={claimToAnswer}
          onClose={() => setClaimToAnswer(null)}
          onSubmitted={(resp) => {
            const jid = claimToAnswer.job_id;
            setDisputes(prev => ({ ...prev, [jid]: { ...prev[jid], contractor_response: resp, contractor_responded_at: new Date().toISOString() } }));
            setClaimToAnswer(null);
          }}
        />
      )}
        {helpOpen && profile && (
          <RequestHelpModal userId={profile.id} onClose={() => setHelpOpen(false)} />
        )}
        {bugOpen && profile && (
          <RequestHelpModal userId={profile.id} role="contractor" mode="bug" onClose={() => setBugOpen(false)} />
        )}
        <ConfirmDialog state={confirmState} onClose={(ok) => { confirmState?.resolve(ok); setConfirmState(null); }} />
    </DashShell>
  );
}
