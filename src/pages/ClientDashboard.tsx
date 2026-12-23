import { Ic, type IconName } from "@/components/Ic";
// The redesign primitives. NOTHING in `src/components/ui/` hard-codes a colour,
// a radius or a height — they all resolve against the one token scale in
// main.tsx, which is what lets <Pass> re-theme from a single prop and what keeps
// a hairline from ever disagreeing with the icon column above it.
// (`ensureUiStyles` is deliberately NOT imported here — uiStyles.ts calls it at
// module scope, so importing any primitive injects the stylesheet.)
import {
  Pass,
  StateLine, type State,
  Hero, HeroSub, PassMeta, PassMetaItem,
  JobSwitcher,
  Group, Sheet, Row, type RowTone,
  // `Pill` left this import on 2026-12-19 with the Current Request card's status
  // chip. It published STATUS_META's vocabulary ("Awaiting estimates") while
  // <StateLine> published the same fact 300px above it in the dashboards' shared
  // vocabulary ("OUT TO PROS"), and two names for one state is the repeat that
  // makes a client wonder which is true. ClientHistoryTab still imports Pill on
  // its own, where a pill per row IS the only status on screen.
  Button,
  AttentionCard,
  DashShell, DashContent, DashCard,
} from "@/components/ui";
import { DashboardSkeleton, useEnterAnim } from "@/components/Skeleton";
import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { supabase } from "@/lib/supabase";
import { clearMyProfile, dashboardFor } from "@/lib/myProfile";
import { readAuthUser } from "@/lib/authRead";
import { ensureTermsAccepted } from "@/lib/terms";
// The standalone review ask is no longer fired from this page — the completion
// moment is the only one it had here, and that now goes through
// `requestCompletionThanks`, which asks for the review AND the referral in one
// modal. `requestReferralShare` stays for the separate `rehire` fallback below.
import { requestReferralShare } from "@/lib/referralPrompt";
import { requestCompletionThanks } from "@/lib/completionPrompt";
import RequestPhotoQuote, { PHOTO_ANCHOR } from "@/components/RequestPhotoQuote";
import JobDescription from "@/components/JobDescription";
import ProfileBar from "@/components/ProfileBar";
import JobChat from "@/components/JobChat";
import CallButton from "@/components/CallButton";
import ChatTimePrompt from "@/components/ChatTimePrompt";
import { formatWhen } from "@/lib/chatParse";
import JobTimeline from "@/components/JobTimeline";
import MilestonePanel from "@/components/MilestonePanel";
import ContractPanel, { CONTRACT_ANCHOR } from "@/components/ContractPanel";
import ConfirmAddress, { ADDRESS_ANCHOR, addressMissing } from "@/components/ConfirmAddress";
import JobTimer from "@/components/JobTimer";
import JobChecklist from "@/components/JobChecklist";
import JobPhotos from "@/components/JobPhotos";
import ReportProblem from "@/components/ReportProblem";
import FileClaimModal, { type ClaimJob } from "@/components/FileClaimModal";
import RequestHelpModal from "@/components/RequestHelpModal";
import { jobCode } from "@/lib/jobCode";
import { openDocument, money, docDate, type DocLine } from "@/lib/printDoc";
import { jobPhotoThumbs } from "@/lib/docPhotos";
import { jobFullyFunded, jobRefunded, jobBalanceDue } from "@/lib/jobFunding";
import { estimateJobTotal, estimateJobBalance, jobFunded, autopayNoteParts } from "@/lib/jobRules";
import { shareOf } from "@/lib/money";
import { priceChangeMath, pcMoney, pcRateLabel } from "@/lib/priceChange";
import { getDismissals, dismiss as dismissKey } from "@/lib/dismissals";
import { searchTokens, matchesSearch } from "@/lib/dashSearch";
import DashSearch from "@/components/DashSearch";
import DismissX from "@/components/DismissX";
import { peekReferralError } from "@/lib/referralCode";
import { sendContractCopy, CONTRACT_COPY_FAILED } from "@/lib/contractCopy";
import ConfirmDialog, { type ConfirmState } from "@/components/ConfirmDialog";
// NO PROFILE COMPLETION MODAL HERE ANY MORE (2026-12-20) — the client half of
// that modal listed exactly two items, phone and name, which is the same pair
// the inline "Complete your profile" banner below already lists with a button
// that works. The modal's own button called setLocation("/client-dashboard"),
// the path the client was already on, so wouter no-opped it: the modal closed
// and nothing happened. The banner is the surface that survives.
// NO FREDDY REWIND IMPORT HERE ANY MORE (2026-12-19) — the client's year-in-
// review was removed from this dashboard by owner instruction. See the Account
// tab below for the reasoning. The component file is GONE too, later the same
// day: the owner generalised the removal to every dashboard, which took the
// contractor mount with it, and an unreachable file is deleted rather than left
// for a doc to vouch for. The two RPCs it read survive — see docs/open-queued.md.
import { jobIsLive } from "@/lib/jobStage";
import { DASH_NAV_EVENT, readDashNavFromUrl, clearDashNavFromUrl, type DashNavDetail } from "@/lib/notificationRoutes";
import PriceGrade from "@/components/PriceGrade";
import VerifiedMarks, { type VerifyFlags } from "@/components/VerifiedMarks";
import BidChat from "@/components/BidChat";
import type { Grade } from "@/lib/servicePricing";
import DashboardSidebar, { type SidebarItem } from "@/components/DashboardSidebar";
import DashboardBottomBar, { type BottomNavItem } from "@/components/DashboardBottomBar";
import { useNarrow } from "@/lib/useNarrow";
import { SettingsPanel } from "@/components/SettingsModal";
import MessagesInbox, { partyName } from "@/components/MessagesInbox";
import { useConversations, chatReadOnly, chatClosedReason, CHAT_AS_CLIENT, type Conversation } from "@/lib/chatUnread";
// `canCall` is NOT imported here — `CallButton` asks it itself, so there is
// exactly one caller and the button can never be drawn by a surface that forgot
// to check. Same shape as `ContractPanel` owning `contract_signed`.
import { useBidThreads, bidToConversation } from "@/lib/bidThreads";
import FadeImg from "@/components/FadeImg";
import ClientProsTab from "./client/ClientProsTab";
import ClientRecurringTab from "./client/ClientRecurringTab";
import DeadEnd from "@/components/ui/DeadEnd";
// `STATUS_META` came out with the status pill above. It is still the right home
// for that label set — ClientHistoryTab reads it — it just has no second reader
// on this page any more.
import { reqSearchFields, canRemoveRequest, type ClientTab } from "./client/shared";
import ClientHistoryTab from "./client/ClientHistoryTab";


/**
 * CLIENT_NAV is the ROUTING truth and must stay complete.
 *
 * `applyDashNav` validates an incoming tab against this array, so deleting an
 * entry silently no-ops every notification that routes to it — `recurring_generated`
 * to "recurring", `job_confirmed` and `review_received` to "history". What the
 * client actually SEES is `visibleNav()` below, which is a filter over this list.
 * Never trim this array to tidy the sidebar; trim the filter instead.
 *
 * "settings" has no visible entry of its own — Account renders ProfileBar and
 * SettingsPanel together — but the key stays routable so an older deep link
 * still lands somewhere real.
 */
const CLIENT_NAV: SidebarItem[] = [
  { key: "requests",  label: "My Requests",    icon: "clipboard-list" },
  { key: "messages",  label: "Messages",       icon: "message-square" },
  { key: "pros",      label: "My Pros",        icon: "user-check" },
  { key: "recurring", label: "Recurring Plans", icon: "refresh" },
  { key: "history",   label: "History",        icon: "clock" },
  { key: "profile",   label: "Account",        icon: "user" },
  { key: "settings",  label: "Settings",       icon: "settings" },
];

/**
 * The sidebar a client actually gets.
 *
 * A first-time client had seven items, four of which opened an empty state —
 * My Pros, Recurring Plans and History are all things you EARN by using the
 * platform, and showing them on day one is just noise in front of the one thing
 * that matters, which is choosing a pro. Each one appears the moment it has
 * something in it.
 *
 * My Pros appears only past 3, because up to 3 are already fully rendered on the
 * home tab and the tab would be a duplicate of a strip they can already see.
 *
 * ⚠️ THREE STATES, AND THE THIRD ONE SHOWS (2026-12-19). `prosFailed` /
 * `plansFailed` mean the list read ERRORED, which is not the same fact as the
 * list being empty, and the difference decides whether a door exists. A count of
 * zero is "not earned yet → hide"; a failed read is "we could not tell → NEVER
 * hide", because the tab is the only surface where the client can be told, and
 * the only place a Refresh button can sit. The tab body renders <DeadEnd> in
 * that case — see the two tab mounts below.
 *
 * It is deliberately one filter, not a second opinion in the caller: the phone
 * bar is a view of this function, so a flag read here reaches both.
 */
type NavCounts = { pros: number; plans: number; past: number; prosFailed?: boolean; plansFailed?: boolean };

function visibleNav(opts: NavCounts): SidebarItem[] {
  const show = new Set<string>(["requests", "messages", "profile"]);
  if (opts.pros > 3 || opts.prosFailed)   show.add("pros");
  if (opts.plans > 0 || opts.plansFailed) show.add("recurring");
  if (opts.past > 0)  show.add("history");
  return CLIENT_NAV.filter(it => show.has(String(it.key)));
}

/**
 * The same nav, shaped for a phone's bottom bar (owner, 2026-12-19).
 *
 * The sidebar's flat list of up to six items does not survive being laid on its
 * side: six cells on a 380px screen is a 60px target with a two-line label, and
 * the owner's report was that the dashboard "seems very easy for users to get
 * confused". His instruction was to put the earned tabs inside Account —
 * "history can move inside account" — and to have the bar itself change when
 * you go in, with an arrow back.
 *
 * ⚠️ THIS IS A VIEW OF `visibleNav()`, NOT A SECOND OPINION ABOUT IT. The
 * hide-until-needed filtering happens once, upstream, and this function only
 * re-parents what survived. Deciding here which children to show would give the
 * phone and the desktop two different answers to "has this client earned a
 * History tab", and the one that is wrong would be the one nobody is looking at.
 *
 * Account's children are therefore whatever came through, which means a brand
 * new client reaches Account holding only itself — and `DashboardBottomBar`
 * refuses to morph for a single child, so that client taps Account and simply
 * lands on Account. There is no "1 item" menu and no empty drawer.
 */
function phoneNav(opts: NavCounts): BottomNavItem[] {
  const vis = visibleNav(opts);
  const has = (k: string) => vis.some(it => String(it.key) === k);
  const INSIDE_ACCOUNT = ["profile", "pros", "recurring", "history"];
  const pick = (k: string): BottomNavItem | null => {
    const it = CLIENT_NAV.find(n => String(n.key) === k);
    return it ? { key: String(it.key), label: String(it.label), icon: it.icon as IconName } : null;
  };
  const kids = INSIDE_ACCOUNT.filter(has).map(pick).filter(Boolean) as BottomNavItem[];
  const top: BottomNavItem[] = [];
  const req = pick("requests"); if (req) top.push({ ...req, label: "Requests" });
  if (has("messages")) { const m = pick("messages"); if (m) top.push(m); }
  top.push({ key: "profile", label: "Account", icon: "user", children: kids });
  return top;
}

function QuoteBreakdownView({ row, assumptionsKey = "assumptions" }: { row: any; assumptionsKey?: string }) {
  const items: [string, any][] = [["Labour", row?.labour_amount], ["Parts & materials", row?.parts_amount], ["Call-out", row?.callout_fee]];
  const present = items.filter(([, v]) => v != null);
  const assumptions = row?.[assumptionsKey];
  const hasRange = row?.price_low != null && row?.price_high != null;
  if (present.length === 0 && !assumptions && !row?.subject_to_inspection && !hasRange) return null;
  return (
    <div style={{ marginTop:".5rem", padding:".55rem .7rem", borderRadius:"8px", background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)" }}>
      {present.length > 0 && (
        <div style={{ fontSize:".68rem", textTransform:"uppercase" as const, letterSpacing:".08em", color:"rgba(var(--ff-muted), .45)", marginBottom:".3rem" }}>Price breakdown</div>
      )}
      {present.map(([l, v]) => (
        <div key={l} style={{ display:"flex", justifyContent:"space-between", fontSize:".8rem", color:"rgba(var(--ff-muted), .8)" }}>
          <span>{l}</span><span>${Number(v).toFixed(2)}</span>
        </div>
      ))}
      {hasRange && <div style={{ fontSize:".8rem", color:"var(--ff-text)", fontWeight:600, marginTop: present.length ? ".4rem" : 0 }}>Estimated range: ${Number(row.price_low).toFixed(0)}–${Number(row.price_high).toFixed(0)}</div>}
      {assumptions && <div style={{ fontSize:".76rem", color:"rgba(var(--ff-muted), .65)", marginTop: (present.length || hasRange) ? ".4rem" : 0, lineHeight:1.45 }}>{assumptions}</div>}
      {row?.subject_to_inspection && <div style={{ fontSize:".76rem", color:"var(--ff-warn)", marginTop:".4rem", lineHeight:1.4 }}>Heads up: the final price may change after the contractor inspects the job on-site.</div>}
    </div>
  );
}

// Scroll target for the open-request switcher, so changing request always
// lands in the same place. Module-level for the same reason CONTRACT_ANCHOR is:
// an id typed twice is an id that drifts, and a missed one scrolls to nothing.
const REQ_SWITCH_ANCHOR = "ffc-requests";

/**
 * Attention rows whose × means "never again". Everything else clears for the
 * SESSION only and comes back on the next load while its state is still true.
 *
 * ⚠️ THIS SET IS NOW THE SECOND QUESTION, NOT THE FIRST (2026-12-19). A row
 * carrying `turn: true` is not dismissible AT ALL — the filter in `attnRows`
 * checks the flag before it checks any key — so this set only ever governs the
 * FYI rows. `bids` left it, and that one membership is the whole of the bug the
 * owner reported: "it says out to pros when its me who needs to pick a pro."
 * One press of × on "3 pros have sent you an estimate", permanently, and the
 * state band fell through to its waiting branch over a screen full of estimates.
 *
 * The test, for what remains: can this key come back carrying NEW information?
 * If it can, a permanent mute hides that information with nothing on screen to
 * say so.
 *
 *  - `photo` is a pointer to something already on the page, scoped to one
 *    request, so muting it loses nothing. It is now the whole list.
 *  - `msg-*` regenerates from live unread state, so muting one job's row would
 *    silently hide every future message on it.
 *  - `repost` and `refcode` are offers, not obligations, and both clear
 *    themselves once taken — a permanent mute would outlive the thing it mutes.
 *
 * When in doubt leave a key OUT of this set. The cost is a banner the client
 * has to wave away twice; the cost of the other mistake is a hidden bill.
 */
const PERMANENT_ATTN = new Set(["photo"]);

export default function ClientDashboard() {
  const [, setLocation] = useLocation();
  const [profile, setProfile]       = useState<any>(null);
  const [requests, setRequests]     = useState<any[]>([]);
  const [contractor, setContractor] = useState<any>(null);
  const [activeJob, setActiveJob]   = useState<any>(null);
  // The job whose chat drawer is open. An object, not a boolean, because the
  // Messages tab can open a conversation on a job that isn't the active one.
  const [chatJob, setChatJob]       = useState<any>(null);
  // Jobs whose chat-suggested time this client tapped "Decide later" on. Only
  // hides the modal — the attention row stays so a time can never be lost.
  const [timeDismissed, setTimeDismissed] = useState<Set<string>>(new Set());
  const [reportOpen, setReportOpen] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState|null>(null);
  const [loading, setLoading]       = useState(true);
  const [editingId, setEditingId]   = useState<string|null>(null);
  const [editForm, setEditForm]     = useState({ service:"", schedule:"", location:"", description:"" });
  const [busyReq, setBusyReq]       = useState(false);
  const [hasReviewed, setHasReviewed] = useState(false);
  const [ratingForm, setRatingForm] = useState<{ price:number; experience:number; result:number; comment:string }>({ price:8, experience:8, result:8, comment:"" });
  const [clientBids, setClientBids] = useState<any[]>([]);
  const [bidNames, setBidNames] = useState<Record<string,string>>({});
  const [bidMatch, setBidMatch] = useState<Record<string,any>>({}); // contractor_id -> smart-match score + signals
  const [bidGrade, setBidGrade] = useState<Record<string,string>>({}); // contractor_id -> A+/A/A- price grade
  const [bidPhoto, setBidPhoto] = useState<Record<string,string>>({}); // contractor_id -> profile photo URL
  const [bidVerif, setBidVerif] = useState<Record<string,VerifyFlags>>({}); // contractor_id -> ID/insurance/WCB markers
  // Bid-stage chat: a private thread per (request, pro), open before any job exists.
  // Unread lives in the `useBidThreads` hook below, NOT in local state — the old
  // `bidUnread` map was keyed by contractor alone and scoped to whichever request
  // happened to be open, so it could never feed the sidebar badge or the inbox.
  const [bidChat, setBidChat] = useState<{ requestId:string; contractorId:string; name:string; title?:string|null } | null>(null);
  const [busyPick, setBusyPick] = useState<string|null>(null);
  const [busyDecline, setBusyDecline] = useState<string|null>(null); // bid id being passed on
  // job_repost_block() is the ONE answer to "can the client put this job back on
  // the board?". null = yes; a string = the plain-English reason. `undefined` is
  // the third state and it matters: it means we could not tell (read failed or
  // not loaded yet), and a failed read is not an empty result — the button stays
  // hidden rather than offering something the server would refuse.
  const [repostBlock, setRepostBlock] = useState<string|null|undefined>(undefined);
  const [busyPay, setBusyPay] = useState(false);
  // A failed read is not an empty result. Without this a flaky request looked
  // identical to "no job yet" and the ENTIRE payment surface vanished silently.
  const [jobLoadFailed, setJobLoadFailed] = useState(false);
  // Same rule, same reason, different read: the bid list. A failed read rendered
  // as "no estimates yet", and the Choose buttons are the client's only route
  // out of this screen, so a silent zero strands the entire pick flow.
  const [bidsFailed, setBidsFailed] = useState(false);
  // Set when Stripe redirects back here: "success" | "cancelled".
  const [payReturn, setPayReturn] = useState<string | null>(null);
  const [contractBlocked, setContractBlocked] = useState(false);      // agreement not signed yet → payment blocked
  const [contractCheckError, setContractCheckError] = useState(false); // couldn't verify → fail closed, ask to refresh
  const [contractStatus, setContractStatus] = useState<string|null>(null); // draft|sent|signed|void — drives the attention row wording only
  const [feeRate, setFeeRate] = useState(0.03); // base service-fee rate; loaded from platform_fee_rate() so it matches what Stripe charges
  const [depositRate, setDepositRate] = useState(0.40); // share of the quote taken up front; from platform_deposit_rate()
  const [busyBalance, setBusyBalance] = useState(false);
  const [busyAutopay, setBusyAutopay] = useState(false); // second charge (the 60% balance) is opening
  // A release that didn't go through, kept on screen after the toast has gone.
  // The client's own report of the first real job was that Stripe said the
  // payment failed and there was "no way to input new information to actually
  // pay on the website" -- because the only thing that ever said so was a toast
  // that vanished in six seconds.
  const [releaseNote, setReleaseNote] = useState<{ kind: "balance" | "payout" | "delayed"; text: string } | null>(null);
  const [waivedForJob, setWaivedForJob] = useState<string|null>(null); // job whose 3% fee a referral waives
  const [loadError, setLoadError] = useState(false);
  const [selectedReqId, setSelectedReqId] = useState<string|null>(null);
  const [histFilter, setHistFilter] = useState<"all"|"active"|"completed"|"cancelled">("all");
  const [histLimit, setHistLimit] = useState(5);
  const [pros, setPros]             = useState<any[]>([]);
  /**
   * ⚠️ A FAILED READ IS NOT AN EMPTY LIST, AND HERE THE DIFFERENCE IS A WHOLE
   * TAB (2026-12-19).
   *
   * `list_my_pros()` and `list_my_recurring_plans()` used to collapse to `[]` on
   * error, and `[]` is exactly what `visibleNav()` reads to decide the tab has
   * not been earned yet. So a dropped connection didn't show an error — it
   * REMOVED My Pros and Recurring Plans from the sidebar and from the phone's
   * Account drawer, leaving a client who has eight saved pros and a monthly
   * cleaning plan with no route to either and nothing on screen saying why.
   * That is the three-state rule's worst case reached by accident: the
   * unreachable feature and the silent failure at once.
   *
   * Hence two flags, not one, and hence they are read by `visibleNav` rather
   * than by the tab body: *we could not tell* must SHOW the tab, because the
   * tab is the only place the explanation can live.
   */
  const [prosFailed, setProsFailed]   = useState(false);
  const [plansFailed, setPlansFailed] = useState(false);
  const [referral, setReferral]     = useState<any>(null);
  // `rewindOpen` is gone (2026-12-19) — see the Account tab for why the client's
  // year-in-review came off this dashboard. The contractor dashboard keeps its
  // own copy of this state; this removal is client-side only.
  /**
   * Whether the read-only copy of the request (service/location/schedule grid,
   * job description, photo panel) is expanded.
   *
   * It is only ever COLLAPSED while estimates are on screen — see `showReqDetail`
   * below. Nothing in that block is editable from here, so once there are pros to
   * choose between it is 600px of recap standing between the client and the
   * decision. With no estimates yet it stays open, because then it is the only
   * thing on the page and folding it away would leave a near-empty screen.
   */
  const [reqDetailOpen, setReqDetailOpen] = useState(false);
  // A code refused at signup is stashed rather than shown. We only PEEK at it
  // here — the box that explains and retries it lives in ReferralCard, which
  // read-and-clears it on mount. Consuming it here would eat the message before
  // the box that fixes it ever rendered.
  const [refStashed, setRefStashed] = useState("");
  const [plans, setPlans]           = useState<any[]>([]);
  const [busyPlan, setBusyPlan]     = useState<string|null>(null);
  const [newVisitTime, setNewVisitTime] = useState<string>("");
  const [showChangeTime, setShowChangeTime] = useState(false);
  const [selAddons, setSelAddons]   = useState<number[]>([]); // optional add-on indexes ticked on the approval card
  const [toast, setToast]           = useState<{ kind:"err"|"ok"; text:string }|null>(null);
  const [activeTab, setActiveTab]   = useState<ClientTab>("requests");
  const tabAnim = useEnterAnim(activeTab); // replays a 220ms fade+rise on tab change; nothing remounts
  // Phone or not. One predicate, shared with the skeleton below, so the loading
  // shell reserves the same geometry the real render is about to use — a rail on
  // one and a bottom bar on the other would shunt the whole column 232px sideways
  // the moment data arrives, which is the exact jolt a skeleton exists to prevent.
  const narrow = useNarrow();
  const toastTimer = useRef<number | null>(null);
  const notify = (text: string, kind: "err" | "ok" = "err") => {
    setToast({ kind, text });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), kind === "ok" ? 3000 : 6000);
  };
  // The completion certificate downloads and shrinks the job photos before it can
  // open, so it is the one printable here that takes visible time. Without a busy
  // state the button looks dead for a few seconds and gets pressed repeatedly,
  // each press starting another download of the same two photos.
  const [certBusy, setCertBusy]     = useState(false);
  /**
   * Every job this client has ever been charged for, for the period statement —
   * the only surface here that needs more than the ONE job currently selected.
   *
   * ⚠️ `spendFailed` is not ceremony. A statement is a document someone hands to
   * an accountant, so "we couldn't read your jobs" and "you spent nothing" must
   * never render the same way: a failed read hides the card, because a statement
   * printing $0.00 for a year the client spent four thousand dollars in is worse
   * than no statement at all. Same rule as `expensesFailed` / `jobLoadFailed`.
   */
  const [spendJobs, setSpendJobs]   = useState<any[]>([]);
  const [spendFailed, setSpendFailed] = useState(false);
  const [showResched, setShowResched] = useState(false);
  const [reschedNote, setReschedNote] = useState("");
  const [claimOpen, setClaimOpen]   = useState(false);
  const [claimJobs, setClaimJobs]   = useState<ClaimJob[]>([]);
  const [bugOpen, setBugOpen]       = useState(false);
  const [search, setSearch]         = useState("");

  /**
   * Dismissals, in two stores on purpose.
   *
   * `dismissed` is the PERSISTED set from `ui_dismissals` — the profile banner
   * and every non-money attention row, gone for good on this account. It starts
   * EMPTY and stays empty when the read fails, because a failed read is not an
   * empty result and the safe direction here is to show a banner twice rather
   * than hide one that is telling somebody they still owe money.
   *
   * `hiddenNow` is session-only, for the money rows. A client can clear a
   * contract, balance, price-change, hike, confirm or release row off the
   * screen when they've read it, and it comes back on the next load for as
   * long as the underlying state is still true. Some of those rows are the only
   * place anyone is told a payment is outstanding, so "never show me this
   * again" is not an option we can honestly offer for them.
   */
  const [dismissed, setDismissed]   = useState<Set<string>>(new Set());
  const [hiddenNow, setHiddenNow]   = useState<Set<string>>(new Set());

  /**
   * Hide something the client has waved away.
   *
   * `forever` writes to `ui_dismissals`; the write is fire-and-forget, because
   * a failed write only means the banner comes back next time — which is
   * exactly the direction this whole module errs in. Local state updates first
   * either way, so the row leaves the screen on the tap rather than on a
   * round-trip.
   */
  const hide = (key: string, forever: boolean) => {
    if (forever) {
      setDismissed(prev => new Set(prev).add(key));
      dismissKey(profile?.id, key);
    } else {
      setHiddenNow(prev => new Set(prev).add(key));
    }
  };

  // One hook feeds the Messages tab, the sidebar badge and every unread pill —
  // so a badge can never disagree with the list it links to.
  const {
    conversations, totalUnread, unreadFor,
    loading: convLoading, error: convError,
    refresh: refreshConvs, markRead: markConvRead,
  } = useConversations(profile?.id);

  // The other half of the same inbox: pre-hire threads with pros who bid. Live,
  // for the same reason the job half is — a question asked while this tab is open
  // has to appear without a reload.
  const bid = useBidThreads(profile?.id);

  // ONE list behind the Messages tab. Only STARTED threads join it: the client
  // branch of `my_bid_threads()` returns a row per BIDDER so a thread can be
  // opened from a bid row, which would otherwise fill this inbox with seven
  // empty conversations nobody has written in. See `bidThreadStarted`.
  const inboxRows: Conversation[] = [
    ...conversations,
    ...bid.started.map(t => bidToConversation(t, profile?.id)),
  ].sort((a, b) => (b.last_message_at ?? "").localeCompare(a.last_message_at ?? ""));
  // The badge counts BOTH halves, or a pro's reply to a pre-hire question
  // produces no badge anywhere.
  const msgUnread = totalUnread + bid.totalUnread;
  // Two calls that fail independently: only claim "loading" while there is
  // nothing to show, and only show the error state when BOTH failed —
  // `MessagesInbox` renders its error branch INSTEAD of the list, so a working
  // half must never be hidden behind the other's failure.
  const inboxLoading = (convLoading || bid.loading) && inboxRows.length === 0;
  const inboxError   = convError && bid.error;

  // The inbox can name a job the Requests tab hasn't loaded (a finished job, or
  // one on an older request). Prefer the real row; otherwise a stub is enough —
  // the drawer reads its own messages, the stub only fills the context strip.
  const openConversation = (c: Conversation) => {
    // A bid row FIRST, before any job lookup. Its `job_id` is the synthetic
    // `bid:<request>:<pro>` key — not a uuid, matching no job — so falling
    // through would open JobChat on an id every query rejects. A client holds one
    // thread per bidder, so both halves of the key are required here.
    if (c.kind === "bid" && c.request_id && c.contractor_id) {
      setBidChat({
        requestId: c.request_id, contractorId: c.contractor_id,
        name: c.other_company || c.other_name || "Contractor", title: c.service_needed,
      });
      if (c.unread > 0) void bid.markRead(c.request_id, c.contractor_id);
      return;
    }
    setChatJob(activeJob?.id === c.job_id ? activeJob : {
      id: c.job_id, status: c.job_status, scheduled_at: c.scheduled_at, amount: c.amount,
      request: { service_needed: c.service_needed, location: c.location },
    });
    if (c.unread > 0) void markConvRead(c.job_id);
  };

  // "File a claim" (top-nav gear menu): load every job tied to this client's
  // requests so they can pick which one the claim is about, then hand off to
  // the existing ReportProblem flow inside FileClaimModal.
  const openClaim = async () => {
    setClaimOpen(true);
    try {
      const ids = requests.map(r => r.id);
      if (ids.length === 0) { setClaimJobs([]); return; }
      const { data, error } = await supabase.from("jobs").select("id, status, request_id").in("request_id", ids);
      if (error) throw error;
      const svc = new Map(requests.map(r => [r.id, r.service_needed as string | null]));
      // Cancelled jobs can't be claimed against — don't offer them.
      setClaimJobs((data ?? []).filter((j: any) => j.status !== "cancelled").map((j: any) => ({ id: j.id, status: j.status, service: svc.get(j.request_id) ?? null })));
    } catch (e) {
      console.error("openClaim failed", e);
      setClaimJobs([]);
      setClaimOpen(false);
      notify("Couldn't load your jobs just now — try again in a moment.");
    }
  };

  // Account actions now live in the TopNav gear, which cannot reach into this
  // page's state — so it dispatches and we listen, the same pattern as
  // `ff:open-settings`. Re-registered whenever `requests` changes because
  // openClaim closes over it; a stale closure here would offer an empty job
  // picker to a client who has jobs.
  useEffect(() => {
    const claim = () => { void openClaim(); };
    const bug = () => setBugOpen(true);
    window.addEventListener("ff:file-claim", claim);
    window.addEventListener("ff:report-bug", bug);
    return () => {
      window.removeEventListener("ff:file-claim", claim);
      window.removeEventListener("ff:report-bug", bug);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests]);

  const askConfirm = (o: Omit<ConfirmState, "resolve">) =>
    new Promise<boolean>(resolve => setConfirmState({ ...o, resolve }));

  useEffect(() => {
    // Only a CLEAN "no session" answer is a sign-out. `getSession()` resolves
    // with { data, error }, and on a failed read `data.session` is null too —
    // so the bare `!data.session` test here bounced a perfectly signed-in
    // client to /login over a network blip, where /login reads the same session,
    // finds it valid and sends them straight back. That is the endless loop.
    // ProtectedRoute already gates this route and now shows a Try again dead
    // end for the unreadable case, so falling through is correct here — not a
    // second guess at the same question. (2026-11-09)
    supabase.auth.getSession().then(({ data, error }) => {
      if (!error && !data.session) setLocation("/login");
    });
  }, []);

  // A code typed at signup that the DB refused. Neither signup surface can show
  // it — ClientOnboarding is mid-submit and AuthCallback is a redirect — so the
  // reason is stashed for the redeem box to explain. That box now lives in
  // Settings, and this is still the page the client actually lands on, so the
  // dashboard's job is to POINT them at it: peek at the stash to push an
  // attention row, and let ReferralCard consume and explain it there. Reading
  // it here would leave the client with an explanation and no way to retry.
  useEffect(() => { setRefStashed(peekReferralError()); }, []);

  useEffect(() => {
    const load = async () => {
      setLoadError(false);
      try {
        /*
         * THREE OUTCOMES, NOT TWO — see src/lib/authRead.ts. A signed-out
         * getUser() resolves WITH an error, so testing for one would tell a
         * signed-out visitor their requests are safe and offer them a refresh
         * that can never work; testing only `!user` sends a signed-in client
         * with live requests to the finish-setup screen, whose only button goes
         * back into onboarding. Neither is acceptable, hence the predicate.
         */
        const who = await readAuthUser();
        if (who.kind === "unknown") { setLoadError(true); return; }
        if (who.kind === "signedOut") { setLoading(false); return; }
        const user = { id: who.userId };

        // profile + requests have no inter-dependency — fetch them together.
        const [prof, reqs, myPros, ref, rate, planRows, dep] = await Promise.all([
          supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
          supabase.from("client_requests").select("*").eq("user_id", user.id).order("created_at", { ascending: false }),
          supabase.rpc("list_my_pros"),
          supabase.rpc("get_my_referral"),
          supabase.rpc("platform_fee_rate"),
          supabase.rpc("list_my_recurring_plans"),
          supabase.rpc("platform_deposit_rate"),
        ]);
        // Base fee rate comes from the DB (single source of truth) so the total
        // shown here is exactly what create-payment-intent will charge.
        if (typeof rate.data === "number" && rate.data >= 0 && rate.data < 0.2) setFeeRate(Number(rate.data));
        // Same idea for the deposit share — the amount due up front is worked out
        // from platform_deposit_rate() so the button matches the charge exactly.
        if (typeof dep.data === "number" && dep.data > 0 && dep.data <= 1) setDepositRate(Number(dep.data));
        // A failed profile/requests read must show an error+retry, not a false "no jobs" empty state.
        if (prof.error || reqs.error) { setLoadError(true); return; }
        // Half-finished signup (e.g. Google one-tap / email-only account): self-repair
        // the account so the dashboard loads and details can be completed from the
        // Profile tab, instead of blocking them out.
        let profData = prof.data;
        if (!profData) {
          try {
            const { data: role } = await supabase.rpc("ensure_profile", { p_role: "client" });
            clearMyProfile();  // a profile row now exists where it didn't
            if (role && role !== "client") {
              // dashboardFor(), not a local ternary. The two are identical
              // *because* of the guard one line up — but a ternary whose
              // correctness depends on a neighbouring condition is the shape
              // that drifts, and this one had already drifted into a mirror
              // image of ContractorDashboard's copy.
              setLocation(dashboardFor(role));
              return;
            }
            // The repair ran; if the re-read fails we do not know whether it
            // worked, and "finish setting up" would be a guess dressed as a fact.
            const { data: p2, error: e2 } = await supabase.from("profiles").select("*").eq("id", user.id).maybeSingle();
            if (e2) { setLoadError(true); return; }
            profData = p2;
          } catch { /* fall through to the finish-setup screen */ }
        }
        setProfile(profData);
        setRequests(reqs.data ?? []);
        // ⚠️ `.error` IS CHECKED HERE ON PURPOSE — see `prosFailed` above. These
        // two reads are the only ones in this load whose EMPTINESS removes a
        // navigation entry, so collapsing an error to `[]` is not a benign
        // "show nothing", it is "show nothing and delete the door". Neither
        // failure stops the dashboard: a client whose pros list is unreachable
        // can still pick a pro, sign, and pay, so this is a flag, never
        // `setLoadError`.
        setProsFailed(!!myPros.error);
        setPros(myPros.data ?? []);
        setReferral(ref.data ?? null);
        setPlansFailed(!!planRows.error);
        setPlans(planRows.data ?? []);
        // Which banners this account has already waved away. Fired here rather
        // than inside the Promise.all above because it must not be able to fail
        // the whole load: a dismissal read that errors resolves to "nothing
        // dismissed", so every banner simply shows, which is the safe direction.
        void getDismissals(user.id).then(d => { if (d.ok) setDismissed(new Set(d.keys)); });
        /*
         * Every job this client has been charged for, for the period statement.
         *
         * ⚠️ `.eq("client_id", user.id)` IS THE OWNERSHIP TEST, and leaving it to
         * RLS would be the 2026-11-09 PickPro bug again: `Admin full access to
         * jobs` is a `FOR ALL` policy, so an unfiltered read returns EVERY job on
         * the platform to the admin account — which also holds a real client
         * account here, and is the account most likely to be testing this. A
         * statement is not a surface where "may I see this row" may stand in for
         * "is this row mine".
         *
         * Fired outside the Promise.all above, like the dismissals read, because
         * it must not be able to fail the whole dashboard: nothing on screen
         * depends on it except one printable card. Narrow column list rather than
         * `select("*")` — jobs has 80 columns and this runs on every load.
         */
        void supabase
          .from("jobs")
          .select("id, request_id, status, payment_status, amount, total_charged, funded_amount, fully_funded, refunded_total, last_refund_at, client_fee, quote_items, scheduled_date, paid_at, deposit_paid_at, released_at, client_confirmed_at, created_at, service_address")
          .eq("client_id", user.id)
          .then(({ data, error }) => { if (error) setSpendFailed(true); else setSpendJobs(data ?? []); });
        // All clients pay the standard 3% service fee unless a referral waives it
        // for a specific first job (checked per-job in the active-job effect below).
      } catch {
        setLoadError(true);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  // Non-terminal requests the client can switch between. If the user picked one
  // explicitly use it; otherwise default to the first open request, else newest.
  const openReqs = requests.filter(r => r.status !== "completed" && r.status !== "cancelled");
  const activeReq =
    (selectedReqId && requests.find(r => r.id === selectedReqId)) ||
    openReqs[0] || requests[0];

  // Switching requests used to dump the client at whatever scroll offset they
  // happened to be at, against a page whose height had just changed by
  // hundreds of pixels — a request with five estimates and a request waiting
  // on its first bid are nothing like the same length, so the viewport landed
  // somewhere arbitrary and often below the end of the new content. Land them
  // on the switcher every time instead, and reset the two per-request
  // disclosure states so the new request opens in its own default shape
  // rather than inheriting the last one's.
  const selectRequest = (id: string) => {
    setSelectedReqId(id);
    setReqDetailOpen(false);
    setShowChangeTime(false);
    requestAnimationFrame(() => {
      document.getElementById(REQ_SWITCH_ANCHOR)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  // ── Notification deep links ─────────────────────────────────────────────────
  // Tapping a 🔔 lands here two ways: from another page it navigates with
  // ?tab=&job=, and from this page (where the bell lives) wouter treats the same
  // path as a no-op, so the bell fires ff:dash-nav instead.
  const applyDashNav = (d: DashNavDetail) => {
    if (d.tab && CLIENT_NAV.some(i => i.key === d.tab)) setActiveTab(d.tab as ClientTab);
    if (d.jobId) {
      // Notifications carry a job id; this page is organised by request, so look
      // up the job's request and select it. Failing is harmless — the tab still
      // changed, which is where the notification was pointing anyway.
      (async () => {
        try {
          const { data } = await supabase.from("jobs").select("request_id").eq("id", d.jobId!).maybeSingle();
          if (data?.request_id) setSelectedReqId(data.request_id as string);
        } catch { /* the tab switch already landed them close enough */ }
      })();
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  // ── Coming back from Stripe Checkout ───────────────────────────────────────
  // create-payment-intent / create-balance-payment / create-milestone-payment /
  // create-recurring-prepayment all send the client to
  //   /client-dashboard?payment=success|cancelled&job=<id>   (or &tab=recurring)
  // and until now NOTHING in src/ read those params. A client who had just paid
  // landed on a dashboard that still said "Pay now", with no confirmation of any
  // kind — the single most alarming moment to leave silent.
  //
  // Declared BEFORE the deep-link effect on purpose: that one calls
  // clearDashNavFromUrl(), which strips ?job=, and this needs to read it first.
  //
  // The webhook is what actually flips the job to 'held' and it can land a few
  // seconds after the redirect, so success re-reads the job a few times rather
  // than trusting the first paint.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const p = q.get("payment");
    const paidJobId = q.get("job");
    if (p !== "success" && p !== "cancelled") return;
    setPayReturn(p);
    // Strip it so a later refresh can't re-show a stale banner. Same
    // history.replaceState approach as clearDashNavFromUrl.
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete("payment");
      const qs = u.searchParams.toString();
      window.history.replaceState({}, "", u.pathname + (qs ? "?" + qs : "") + u.hash);
    } catch { /* the banner still shows; only the URL is untidy */ }
    if (p !== "success" || !paidJobId) return;
    let stop = false;
    (async () => {
      for (const ms of [2500, 4000, 7000]) {
        await new Promise(r => setTimeout(r, ms));
        if (stop) return;
        try {
          const { data, error } = await supabase.from("jobs").select("*").eq("id", paidJobId).maybeSingle();
          if (stop || error || !data) continue;
          // Never clobber a different job the client has since switched to.
          setActiveJob((j: any) => (j && j.id !== data.id) ? j : data);
          if (data.payment_status === "held" || data.payment_status === "released") return;
        } catch { /* keep trying — the next pass may land */ }
      }
    })();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const first = readDashNavFromUrl();
    if (first.tab || first.jobId) { applyDashNav(first); clearDashNavFromUrl(); }
    const onNav = (e: Event) => applyDashNav((e as CustomEvent<DashNavDetail>).detail ?? {});
    window.addEventListener(DASH_NAV_EVENT, onNav);
    return () => window.removeEventListener(DASH_NAV_EVENT, onNav);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load the assigned contractor + job whenever the active request changes
  // (mount, or the client switching between open requests).
  useEffect(() => {
    if (!activeReq) { setContractor(null); setActiveJob(null); return; }
    // Drop a job belonging to the PREVIOUSLY selected request before the new
    // read resolves. Leaving it is not merely a visual jump: for the length of
    // that round trip the pay, confirm and message buttons render under the new
    // request's header while still acting on the OTHER job. Only clear on a
    // genuine mismatch, so a re-render for any other reason doesn't flash the
    // payment surface off and on.
    setActiveJob((prev: any) => (prev && prev.request_id !== activeReq.id ? null : prev));
    let cancelled = false;
    (async () => {
      const [{ data: con }, { data: job, error: jobErr }] = await Promise.all([
        activeReq.assigned_contractor_id
          ? supabase.rpc("get_contractor_profile", { p_id: activeReq.assigned_contractor_id }).maybeSingle()
          : Promise.resolve({ data: null }),
        supabase.from("jobs").select("*").eq("request_id", activeReq.id).neq("status", "cancelled").order("created_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      if (cancelled) return;
      setContractor(con ?? null);
      // The job read's error used to be thrown away, so a network blip rendered
      // exactly like "this request has no job" — every payment control, the
      // confirm button and the contract panel all disappeared with no
      // explanation. Keep the last-known job on screen and say so instead.
      if (jobErr) {
        setJobLoadFailed(true);
        return;
      }
      setJobLoadFailed(false);
      setActiveJob(job ?? null);
      setSelAddons([]); // fresh add-on selection per job
      // Contract gate: every job needs a service agreement signed by both parties
      // before any payment. Fail CLOSED — if we can't confirm it's signed, stay
      // blocked and ask the client to refresh rather than let an unsigned job pay.
      // (The edge function enforces this too and returns 428; this just means the
      // client sees a clear reason instead of a rejected checkout.)
      if (job) {
        setContractBlocked(true); // assume blocked until we confirm otherwise
        setContractCheckError(false);
        supabase.rpc("contract_signed", { p_job_id: job.id }).then(({ data, error }) => {
          if (cancelled) return;
          if (error) { setContractBlocked(true); setContractCheckError(true); }
          else { setContractBlocked(data !== true); setContractCheckError(false); }
        }, () => { if (!cancelled) { setContractBlocked(true); setContractCheckError(true); } });
        // Status is only used to word the attention row ("sign it" vs "waiting on
        // your pro"). The gate above stays the source of truth for payment.
        supabase.from("job_contracts").select("status").eq("job_id", job.id).maybeSingle()
          .then(({ data: c }) => { if (!cancelled) setContractStatus((c as any)?.status ?? null); });
      } else if (!cancelled) { setContractBlocked(false); setContractCheckError(false); setContractStatus(null); }
      // Referral perk: the 3% service fee is waived on a referred client's first
      // job. Check the specific job so the displayed total matches what Stripe charges.
      if (job && job.payment_status !== "released" && job.total_charged == null) {
        supabase.rpc("referral_waiver_eligible", { p_client: activeReq.user_id, p_job_id: job.id })
          .then(({ data }) => { if (!cancelled) setWaivedForJob(data === true ? job.id : null); });
      } else if (!cancelled) {
        setWaivedForJob(null);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeReq?.id, activeReq?.assigned_contractor_id]);

  // Re-check the gate the moment the client signs, so the pay button unlocks
  // without a page refresh. Fails closed for the same reason as the load check.
  const refreshContractGate = async () => {
    if (!activeJob) return;
    const { data, error } = await supabase.rpc("contract_signed", { p_job_id: activeJob.id });
    if (error) { setContractBlocked(true); setContractCheckError(true); return; }
    setContractBlocked(data !== true);
    setContractCheckError(false);
    const { data: c } = await supabase.from("job_contracts").select("status").eq("job_id", activeJob.id).maybeSingle();
    setContractStatus((c as any)?.status ?? null);
  };

  // "Review & sign" used to only switch tabs, which on a long request page left
  // the agreement well below the fold — people tapped it and nothing visibly
  // happened. Jump to Requests, scroll the panel into view, and ring it for
  // ~4.5s so it's obvious what they were sent to.
  // Every "Needs your attention" row now uses this: jump to Requests, scroll the
  // relevant card into view, and ring it for ~4.5s. Rows that don't scroll
  // somewhere specific are the exception, not the rule.
  const [pulseAnchor, setPulseAnchor] = useState<string | null>(null);
  const pulseTimer = useRef<number | null>(null);
  const focusAnchor = (anchorId: string) => {
    setActiveTab("requests");
    setPulseAnchor(anchorId);
    if (pulseTimer.current) window.clearTimeout(pulseTimer.current);
    pulseTimer.current = window.setTimeout(() => setPulseAnchor(null), 4500);
    // Wait for the Requests tab to paint before measuring the target.
    requestAnimationFrame(() => window.setTimeout(() => {
      const el = document.getElementById(anchorId);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
      else window.scrollTo({ top: 0, behavior: "smooth" });
    }, 60));
  };
  const focusContract = () => focusAnchor(CONTRACT_ANCHOR);
  /**
   * The photo panel lives inside the request-detail block, which is COLLAPSED
   * whenever estimates are on screen — which is exactly when someone is most
   * likely to be told their request has no photo. Expanding first is what makes
   * the row's button land on something; focusAnchor would otherwise measure an
   * element that isn't in the DOM and fall back to scrolling to the top, which
   * reads as a button that does nothing.
   *
   * setReqDetailOpen and focusAnchor are batched into the same render, and
   * focusAnchor already waits a frame plus 60ms before measuring, so the panel
   * has painted by the time it looks for the id.
   */
  const focusPhoto = () => { setReqDetailOpen(true); focusAnchor(PHOTO_ANCHOR); };
  const focusAddress = () => focusAnchor(ADDRESS_ANCHOR);
  /**
   * Patch our copy of the job the moment the address saves, so the Pay button
   * unblocks on the tap rather than on the round trip. The realtime `jobs`
   * subscription above delivers the same value a beat later and would do this
   * on its own — this is what removes the beat.
   *
   * Both ConfirmAddress mounts share this ONE handler, the same rule as
   * `autopayNote`: two money surfaces that write their own patch are two places
   * to disagree about what just happened.
   */
  const patchJobAddress = (address: string) =>
    setActiveJob((j: any) => (j ? { ...j, service_address: address, service_address_at: new Date().toISOString() } : j));
  // Spreads an id + the pulse ring onto whichever card an attention row targets.
  // scrollMarginTop clears the fixed top nav so the card isn't tucked under it.
  const anchor = (id: string) => ({ id, className: pulseAnchor === id ? "ff-pulse" : undefined });
  const anchorPad = { scrollMarginTop: "5.5rem" } as const;
  useEffect(() => () => { if (pulseTimer.current) window.clearTimeout(pulseTimer.current); }, []);

  // Realtime: keep the active job's status/payment live as the contractor acts
  // (proposes a time, marks on-the-way, completes) without a manual refresh.
  useEffect(() => {
    if (!activeReq?.id) return;
    const channel = supabase.channel("clientjob:" + activeReq.id)
      .on("postgres_changes",
        { event: "*", schema: "public", table: "jobs", filter: `request_id=eq.${activeReq.id}` },
        payload => { const row = payload.new as any; if (row?.id) setActiveJob((j: any) => (j && j.id !== row.id) ? j : { ...(j ?? {}), ...row }); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeReq?.id]);


  const toggleFav = async (contractorId: string) => {
    // optimistic flip
    setPros(prev => prev.map(x => x.contractor_id === contractorId ? { ...x, is_favorite: !x.is_favorite } : x));
    const { data, error } = await supabase.rpc("toggle_favorite", { p_contractor_id: contractorId });
    if (error) { setPros(prev => prev.map(x => x.contractor_id === contractorId ? { ...x, is_favorite: !x.is_favorite } : x)); notify("Couldn't update your favourites — please try again."); return; }
    setPros(prev => prev.map(x => x.contractor_id === contractorId ? { ...x, is_favorite: data === true } : x));
  };

  const rehire = (pro: any) => {
    // Fallback moment for the referral-share ask: requestReferralShare no-ops
    // on its own if job-done already asked, the user opted out, or the code
    // is no longer 'active' (a friend already applied it since then).
    requestReferralShare("rehire", { code: referral?.code, codeStatus: referral?.code_status });
    const q = new URLSearchParams();
    q.set("pro", pro.contractor_id);
    if (pro.last_service) q.set("service", pro.last_service);
    // ClientOnboarding shows the short NewRequest form for signed-in users and
    // NewRequest reads ?pro= / ?service= (there is no /new-request route).
    setLocation("/client-onboarding?" + q.toString());
  };

  // `copyReferral` and `applyReferral` moved to ReferralCard with the card they
  // served. ReferralCard does its own `get_my_referral` read, so there is one
  // implementation rather than a dashboard copy and a Settings copy that drift.

  const startEdit = (r: any) => {
    setEditingId(r.id);
    setEditForm({ service: r.service_needed ?? "", schedule: r.preferred_schedule ?? "", location: r.location ?? "", description: r.job_description ?? "" });
  };
  const saveEdit = async (id: string) => {
    setBusyReq(true);
    const { error } = await supabase.rpc("update_client_request", {
      p_request_id: id, p_service: editForm.service, p_schedule: editForm.schedule,
      p_location: editForm.location, p_description: editForm.description,
    });
    setBusyReq(false);
    if (error) { notify("Couldn't save changes: " + error.message); return; }
    setRequests(prev => prev.map(r => r.id === id ? { ...r, service_needed: editForm.service, preferred_schedule: editForm.schedule, location: editForm.location, job_description: editForm.description } : r));
    setEditingId(null);
  };
  const removeRequest = async (r: any) => {
    const assigned = !!r.assigned_contractor_id;
    // A job you've already paid for can't be removed here — the money is being
    // held and needs a person to release or refund it, so say so up front
    // rather than letting the server refuse after the fact.
    if (!(await askConfirm({
      title: assigned ? "Cancel this request?" : "Delete this request?",
      message: assigned
        ? "A contractor is attached, so the request is cancelled and kept in your history. If you've already paid, this won't work — your money is being held safely; message your pro or email hello@freddyfixit.ca and we'll sort out the refund."
        : "This deletes the request permanently, along with any estimates on it. This can't be undone.",
      confirmLabel: assigned ? "Yes, cancel it" : "Yes, delete it",
      danger: true,
    }))) return;
    setBusyReq(true);
    const { data, error } = await supabase.rpc("remove_client_request", { p_request_id: r.id });
    setBusyReq(false);
    if (error) { notify("Couldn't remove request: " + error.message); return; }
    if (data === "deleted") setRequests(prev => prev.filter(x => x.id !== r.id));
    else setRequests(prev => prev.map(x => x.id === r.id ? { ...x, status: "cancelled" } : x));
  };

  const approveSchedule = async () => {
    if (!activeJob || busyReq) return;
    setBusyReq(true);
    try {
    const { error } = await supabase.rpc("approve_job_schedule", {
      p_job_id: activeJob.id,
      p_selected_items: selAddons.length ? selAddons : null,
    });
    if (error) { notify("Couldn't approve: " + error.message); return; }
    // Email the client a written contract copy (Alberta: starts the 10-day cancellation clock).
    // Retries internally; only speaks up if every attempt failed, and never blocks
    // the approval — which has already succeeded by this point.
    void sendContractCopy(activeJob.id).then(ok => { if (!ok) notify(CONTRACT_COPY_FAILED); });
    // If this job is covered by a prepaid recurring pool, draw down one occurrence
    // now (links the job to the held funds — no separate checkout needed).
    // (Stays inside the busy window so a double-tap can't race the draw-down.)
    let covered = false;
    try {
      const { data: used } = await supabase.rpc("consume_prepaid_occurrence", { p_job: activeJob.id });
      covered = used === true;
    } catch { /* no pool / not eligible — falls through to normal pay flow */ }
    // Mirror the server's idempotent add-on math: amount − previously-accepted + newly-selected.
    const qi = Array.isArray(activeJob.quote_items) ? activeJob.quote_items : null;
    let newAmount = activeJob.amount;
    let newItems = qi;
    if (qi) {
      const prevAccepted = qi.reduce((t: number, i: any) => t + (i.accepted ? Number(i.amount) || 0 : 0), 0);
      const newSelected = selAddons.reduce((t, idx) => t + (Number(qi[idx]?.amount) || 0), 0);
      newAmount = Math.round((Number(activeJob.amount) - prevAccepted + newSelected) * 100) / 100;
      newItems = qi.map((i: any, idx: number) => ({ ...i, accepted: selAddons.includes(idx) }));
    }
    setSelAddons([]);
    setActiveJob({ ...activeJob, status: "scheduled", client_approved_at: new Date().toISOString(),
      amount: newAmount, quote_items: newItems,
      ...(covered ? { payment_status: "held", paid_at: new Date().toISOString() } : {}) });
    } finally { setBusyReq(false); }
  };
  const requestReschedule = () => {
    if (!activeJob || !profile) return;
    setReschedNote("");
    setShowResched(true);
  };
  const submitReschedule = async () => {
    if (!activeJob || !profile) return;
    const trimmed = reschedNote.trim();
    if (!trimmed) return;
    setBusyReq(true);
    const { error } = await supabase.from("messages").insert({
      job_id: activeJob.id,
      sender_id: profile.id,
      content: "Reschedule request: " + trimmed,
    });
    setBusyReq(false);
    if (error) { notify("Couldn't send your request: " + error.message); return; }
    setShowResched(false);
    notify("Sent! Your contractor will see your suggested time and propose a new one.", "ok");
  };

  const confirmVisit = async () => {
    if (!activeJob) return;
    setBusyReq(true);
    const { error } = await supabase.rpc("confirm_visit", { p_job_id: activeJob.id });
    setBusyReq(false);
    if (error) { notify("Couldn't confirm: " + error.message); return; }
    setActiveJob({ ...activeJob, client_confirmed_visit_at: new Date().toISOString() });
  };

  // Mirrors the 24h guard now inside `client_reschedule_visit`, so the button can
  // explain itself BEFORE the tap instead of after a rejected RPC. The RPC stays
  // the authority — this only exists to avoid a dead-end click.
  //
  // `!contractBlocked` is the frontend's read of `contract_signed`, and gating on
  // it is what keeps this from colliding with `release_unconfirmed_visits`: that
  // sweep only ever releases a visit that is BOTH unsigned and unpaid, at
  // scheduled_at - 12h. Locking an UNSIGNED job at 24h would give the client a
  // wall and then take the slot anyway. Note contractBlocked is also true when the
  // check itself failed, so an unreadable gate leaves the button enabled and lets
  // the RPC answer — a failed read is not a signed agreement.
  const visitLocked = !!activeJob?.scheduled_at
    && !contractBlocked
    && new Date(activeJob.scheduled_at).getTime() - Date.now() < 24 * 3600 * 1000;

  const changeVisitTime = async () => {
    if (!activeJob || !newVisitTime) { notify("Pick a new date and time first."); return; }
    if (!(await askConfirm({
      title: "Change the time?",
      message: "Heads up: your pro already blocked off the current time. Changing it means they have to accept the new time — they may not be available and could decline. If they can't make it, they'll suggest another time for you to approve.",
      confirmLabel: "Yes, change the time",
      danger: false,
    }))) return;
    const iso = new Date(newVisitTime).toISOString();
    setBusyReq(true);
    const { error } = await supabase.rpc("client_reschedule_visit", { p_job_id: activeJob.id, p_scheduled_at: iso });
    setBusyReq(false);
    if (error) { notify("Couldn't change the time: " + error.message); return; }
    setShowChangeTime(false);
    setNewVisitTime("");
    setActiveJob({ ...activeJob, status: "assigned", scheduled_at: iso, schedule_proposed_at: new Date().toISOString(), client_approved_at: null, client_confirmed_visit_at: null, client_rescheduled_at: new Date().toISOString(), reschedule_accepted_at: null });
  };

  const togglePlan = async (plan: any) => {
    const next = plan.recurring_plan_status === "active" ? "paused" : "active";
    setBusyPlan(plan.request_id);
    const { error } = await supabase.rpc("set_recurring_plan_status", { p_request: plan.request_id, p_status: next });
    setBusyPlan(null);
    if (error) { notify("Couldn't update plan: " + error.message); return; }
    setPlans(prev => prev.map(p => p.request_id === plan.request_id ? { ...p, recurring_plan_status: next } : p));
  };
  const prepayPlan = async (plan: any, n: number) => {
    if (!(await askConfirm({
      title: `Prepay ${n} visit${n===1?"":"s"}?`,
      message: "You'll go to a secure checkout for the total. Each visit is held securely and released to your pro one at a time as it's completed. Unused visits are refundable.",
      confirmLabel: "Continue to checkout",
      danger: false,
    }))) return;
    setBusyPlan(plan.request_id);
    try {
      const { data, error } = await supabase.functions.invoke("create-recurring-prepayment", {
        body: { plan_request_id: plan.request_id, occurrences: n },
      });
      if (error) throw error;
      if (data?.url) { window.location.assign(data.url); return; }
      throw new Error(data?.error || "Could not start checkout");
    } catch (e: any) {
      let msg = e?.message || String(e);
      try { if (e?.context?.json) { const b = await e.context.json(); if (b?.error) msg = b.error; } } catch { /* error body was not JSON; keep the default message */ }
      notify("Prepay couldn't start: " + msg);
      setBusyPlan(null);
    }
  };

  // The client's bookkeeping document for a job: a real invoice/receipt, not the
  // four-row summary this used to be. Rendered through the ONE print shell in
  // src/lib/printDoc.ts so it, the payout statement, the earnings summary and the
  // signed agreement cannot drift apart. The old hand-rolled version carried
  // "border-top:2px solid var(--ff-bg)", which drew nothing at all — a standalone
  // document opened with document.write() has no :root and so no CSS variables.
  const downloadReceipt = (j: any) => {
    const amt = Number(j?.amount ?? 0);
    const total = jobTotal(j);
    const fee = r2(total - amt);
    // What we've actually collected — on an unpaid job that's nothing, and on a
    // deposit-only job it's the deposit, not the whole quote.
    const unpaid = j?.payment_status === "unpaid" || j?.payment_status === "failed" || j?.payment_status === "processing";
    // `jobFunded(j) || total` covers a job stamped before `funded_amount` existed,
    // where a 0 means "we don't track it here", not "nothing arrived". A REFUNDED
    // job is the one case where that zero is REAL — `refunded_total` is non-zero
    // only because money came back OUT of `funded_amount` — so the fallback must
    // not fire there, or a fully-refunded job prints the whole amount as received.
    const refunded = jobRefunded(j);
    const paid = unpaid ? 0 : refunded > 0 ? jobFunded(j) : Math.min(jobFunded(j) || total, total);
    // A refund SETTLES the job. Without this a dispute refund leaves
    // total_charged untouched and funded_amount at 0, so the arithmetic below
    // would print "Balance owing $X" to the one client who owes nothing.
    const settled = j?.payment_status === "refunded";
    const balance = settled ? 0 : Math.max(r2(total - paid), 0);
    const service = activeReq?.service_needed ?? "Home service";

    // Accepted add-ons are already inside jobs.amount, so the agreed price line is
    // the remainder once they're pulled out — otherwise the lines wouldn't add up.
    const addons: any[] = Array.isArray(j?.quote_items) ? j.quote_items.filter((i: any) => i?.accepted) : [];
    const addonSum = r2(addons.reduce((t: number, i: any) => t + (Number(i?.amount) || 0), 0));
    const base = r2(amt - addonSum);

    const charges: DocLine[] = [{ label: service, value: money(base), note: "Agreed price with your pro" }];
    for (const a of addons) charges.push({ label: "Add-on: " + String(a?.label ?? "Extra work"), value: money(a?.amount) });
    if (addons.length > 0) charges.push({ label: "Work subtotal", value: money(amt), kind: "sub" });
    charges.push({
      label: "Freddy Fix It service fee" + (fee > 0 ? " (" + (Math.round(feeRate * 1000) / 10) + "%)" : ""),
      value: money(fee),
      note: fee <= 0.005 ? "Waived on this job" : undefined,
    });
    charges.push({ label: "Total", value: money(total), kind: "total" });

    // What ARRIVED is what is still held PLUS whatever has since gone back out.
    // Both refund paths decrement funded_amount, so `paid` on its own silently
    // understates the charges — the client sees a smaller number than their card
    // statement with nothing on the page accounting for the difference.
    const gross = r2(paid + refunded);

    const payments: DocLine[] = [];
    if (j?.deposit_paid_at) payments.push({ label: "Deposit received", value: money(Math.min(gross, total)), note: docDate(j.deposit_paid_at) });
    if (j?.paid_at && balance <= 0.005 && refunded <= 0) payments.push({ label: "Paid in full", value: money(gross), note: docDate(j.paid_at) });
    if (payments.length === 0) payments.push({ label: "Received to date", value: money(gross) });
    if (refunded > 0) {
      payments.push({ label: "Refunded to you", value: "−" + money(refunded), note: j?.last_refund_at ? docDate(j.last_refund_at) : undefined });
      payments.push({ label: "Net received", value: money(paid), kind: "sub" });
    }
    payments.push({ label: balance > 0.005 ? "Balance owing" : "Amount owing", value: money(balance), kind: "total" });

    // PLAIN ENGLISH, NOT THE ENUM (2026-12-20). This line used to print the raw
    // `jobs.status` with the underscores swapped for spaces, so a client opening
    // their own invoice read "pending confirmation" — which reads as "we haven't
    // confirmed your payment yet" and is the single most alarming thing a
    // document with a dollar figure on it can say. It actually means the pro has
    // marked the work done and is waiting on the CLIENT. This is a document the
    // client may forward to an insurer or a landlord, so it gets sentences a
    // stranger can read, not column values.
    //
    // The fallback deliberately keeps the old de-underscored enum rather than
    // "—": a status added to the DB later should still print something true,
    // and a blank cell on an invoice looks like a bug in the invoice.
    const statusWords: Record<string, string> = {
      assigned: "Pro assigned",
      scheduled: "Scheduled",
      in_progress: "Work under way",
      pending_confirmation: "Waiting on your confirmation",
      completed: "Completed",
      cancelled: "Cancelled",
    };
    const rawStatus = String(j?.status ?? "");
    const details: DocLine[] = [
      { label: "Job number", value: jobCode(j?.id) },
      { label: "Service", value: service },
      { label: "Status", value: statusWords[rawStatus] ?? (rawStatus.replace(/_/g, " ") || "—") },
    ];
    if (j?.scheduled_date) details.push({ label: "Scheduled", value: docDate(j.scheduled_date) });
    if (j?.client_confirmed_at) details.push({ label: "Completed", value: docDate(j.client_confirmed_at) });
    if (j?.service_address) details.push({ label: "Service address", value: String(j.service_address) });
    else if (activeReq?.location) details.push({ label: "Service area", value: String(activeReq.location) });

    const proName = contractor
      ? (contractor.company_name || [contractor.first_name, contractor.last_name].filter(Boolean).join(" ") || "Your pro")
      : "Your pro";

    const ok = openDocument({
      docType: balance > 0.005 ? "INVOICE" : "RECEIPT",
      docNumber: jobCode(j?.id),
      issued: docDate(j?.paid_at ?? j?.deposit_paid_at),
      subtitle: service + (j?.scheduled_date ? " · " + docDate(j.scheduled_date) : ""),
      blocks: [
        {
          kind: "parties",
          items: [
            {
              title: "Billed to",
              lines: [
                [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Client",
                profile?.email ?? "",
                profile?.phone ?? "",
                j?.service_address ?? "",
              ],
            },
            {
              title: "Work carried out by",
              lines: [proName, "Booked through Freddy Fix It", "freddyfixit.ca"],
            },
          ],
        },
        { kind: "lines", title: "Job details", lines: details },
        { kind: "lines", title: "Charges", lines: charges },
        {
          kind: "lines",
          title: "Payments",
          lines: payments,
          note: refunded > 0
            ? "A refund of " + money(refunded) + " has been returned to the card you paid with. See the separate credit note for the reason and the date."
            : balance > 0.005
            ? "This job is part-paid. Your deposit is held securely and the balance is due once the work is finished. Nothing is released to your pro until you confirm the job is complete."
            : "Payment is held securely and released to your pro after you confirm the work is complete.",
        },
      ],
      footNotes: [
        "Freddy Fix It does not collect or remit GST on this transaction. Amounts shown are exactly as charged to your card.",
        "Keep this document for your records. Questions about a charge: hello@freddyfixit.ca, quoting " + jobCode(j?.id) + ".",
      ],
    });
    if (!ok) notify("Please allow pop-ups to view your receipt.");
  };

  // CREDIT NOTE — the document that says money went back, and why.
  //
  // Until 2026-11-17 a refund existed only at Stripe: both refund paths called
  // stripe.refunds.create and decremented funded_amount, and recorded the amount,
  // the date and the reason NOWHERE. So the client's own invoice kept showing the
  // full amount paid with no credit anywhere against it, and there was nothing a
  // credit note could be rendered from. `jobs.refunded_total` /
  // `last_refund_at` / `last_refund_reason` are that record, written by
  // adjust-payment (an approved price DECREASE below what we hold) and
  // resolve-dispute (a full or partial dispute refund) in the SAME update that
  // writes funded_amount down, so this document and the money can never end up
  // one failure apart.
  //
  // It carries its OWN number (…-C), because a credit note and the invoice it
  // credits are two documents and a bookkeeper matching them by number must not
  // find the same number on both.
  //
  // MONEY: reads only. `jobRefunded` is a RECORD, never a gate — none of the four
  // payout guards reads these columns and nothing here can move money.
  const openCreditNote = (j: any) => {
    const refunded = jobRefunded(j);
    // The button is gated on the same predicate, so this is the pop-up-blocked
    // sibling case: a stale card re-read between render and click.
    if (refunded <= 0) { notify("There's no refund recorded on this job yet."); return; }

    const total = jobTotal(j);
    const held = jobFunded(j);
    const service = activeReq?.service_needed ?? "Home service";
    // Full vs partial is a statement about the money, not about the status: a
    // price decrease leaves the job live and still holding the new total.
    const full = held <= 0.005;

    const credit: DocLine[] = [
      { label: "Originally charged", value: money(r2(held + refunded)) },
      { label: "Credited back to you", value: "−" + money(refunded) },
      { label: "Still held for this job", value: money(held), kind: "sub" },
      { label: "Total credit", value: money(refunded), kind: "total" },
    ];

    const details: DocLine[] = [
      { label: "Credit note", value: jobCode(j?.id) + "-C" },
      { label: "Against invoice", value: jobCode(j?.id) },
      { label: "Service", value: service },
      { label: "Current job total", value: money(total) },
    ];
    if (j?.last_refund_at) details.push({ label: "Refund issued", value: docDate(j.last_refund_at) });
    if (j?.service_address) details.push({ label: "Service address", value: String(j.service_address) });

    const reason = String(j?.last_refund_reason ?? "").trim();

    const proName = contractor
      ? (contractor.company_name || [contractor.first_name, contractor.last_name].filter(Boolean).join(" ") || "Your pro")
      : "Your pro";

    const ok = openDocument({
      docType: "CREDIT NOTE",
      docNumber: jobCode(j?.id) + "-C",
      issued: docDate(j?.last_refund_at),
      subtitle: service + " · credit against " + jobCode(j?.id),
      blocks: [
        {
          kind: "parties",
          items: [
            {
              title: "Credited to",
              lines: [
                [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Client",
                profile?.email ?? "",
                profile?.phone ?? "",
                j?.service_address ?? "",
              ],
            },
            {
              title: "Issued by",
              lines: ["Freddy Fix It", "Calgary, Alberta", "hello@freddyfixit.ca", "freddyfixit.ca"],
            },
          ],
        },
        { kind: "lines", title: "What this credits", lines: details },
        {
          kind: "lines",
          title: "Credit",
          lines: credit,
          note: full
            ? "Everything held for this job has been returned to you. Nothing further is owed."
            : "The remaining amount is still held securely against this job and is released to your pro only after you confirm the work is complete.",
        },
        {
          kind: "text",
          title: "Reason for this credit",
          // A refund with no stamped reason is only possible on a job refunded
          // before these columns existed, and those read refunded_total = 0 so
          // they never reach this document. Said plainly anyway rather than
          // printing an empty section.
          body: reason || "A refund was issued on this job. Contact us quoting " + jobCode(j?.id) + " and we'll confirm the details.",
        },
      ],
      footNotes: [
        "Refunds are returned to the original card. Your bank can take a further 5–10 business days to show it.",
        "No GST was collected on this job, so none is credited back here. The amount above is exactly what was returned to your card.",
        "Work carried out by " + proName + ", booked through Freddy Fix It. Questions about this credit: hello@freddyfixit.ca, quoting " + jobCode(j?.id) + ".",
      ],
    });
    if (!ok) notify("Please allow pop-ups to view your credit note.");
  };

  /**
   * COMPLETION CERTIFICATE — the document that says the work was done, by whom,
   * on what date, and what it looked like. This is the one printable here that is
   * not about money: it is what a client hands an insurer after a claim repair, a
   * buyer's lawyer during a sale, or a condo board that wants proof the roof was
   * actually replaced. The invoice proves a payment; nothing proved the WORK.
   *
   * ⚠️ IT IS SIGNED BY THE CLIENT'S OWN CONFIRMATION, WHICH IS WHY IT IS GATED ON
   * `client_confirmed_at` AND NOT ON `status === "completed"`. The two come apart:
   * `auto_confirm_stale_jobs()` closes a job the client never looked at, and a
   * certificate whose whole value is "the homeowner agreed this was finished"
   * must not be issuable for a job nobody agreed to. A job that auto-confirmed
   * still gets the document — the stamp is real — but the footnote says which of
   * the two it was, because an insurer reading it is entitled to know.
   *
   * ASYNC, unlike its three siblings: the photos have to be downloaded, shrunk
   * and base64'd first (see docPhotos.ts). So this one can fail slowly, and the
   * button carries a busy state — a 4-second silent button is a button people
   * press four times.
   *
   * MONEY: reads only. Touches none of the four payout guards.
   */
  const openCompletionCert = async (j: any) => {
    if (!j?.client_confirmed_at && j?.status !== "completed") {
      notify("A completion certificate is available once the job is confirmed complete.");
      return;
    }
    if (certBusy) return;
    setCertBusy(true);
    try {
      const service = activeReq?.service_needed ?? "Home service";
      const proName = contractor
        ? (contractor.company_name || [contractor.first_name, contractor.last_name].filter(Boolean).join(" ") || "Your pro")
        : "Your pro";
      // An auto-confirmed job has no client_confirmed_at. Fall back to the
      // completion stamp so the date on the page is never blank, and say below
      // which one the reader is looking at.
      const confirmedByClient = !!j?.client_confirmed_at;
      const doneOn = j?.client_confirmed_at || j?.completed_at || j?.released_at || null;

      const { photos, dropped } = await jobPhotoThumbs(j);

      const details: DocLine[] = [
        { label: "Certificate", value: jobCode(j?.id) + "-CC" },
        { label: "Job number", value: jobCode(j?.id) },
        { label: "Service", value: service },
      ];
      if (j?.scheduled_date) details.push({ label: "Work carried out", value: docDate(j.scheduled_date) });
      if (doneOn) details.push({ label: confirmedByClient ? "Confirmed complete by you" : "Recorded complete", value: docDate(doneOn) });
      if (j?.service_address) details.push({ label: "Service address", value: String(j.service_address) });
      else if (activeReq?.location) details.push({ label: "Service area", value: String(activeReq.location) });

      const scope = String(activeReq?.description ?? "").trim();

      const blocks: any[] = [
        {
          kind: "parties",
          items: [
            { title: "Issued to", lines: [
              [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Client",
              profile?.email ?? "", profile?.phone ?? "", j?.service_address ?? "",
            ] },
            { title: "Work carried out by", lines: [proName, "Booked through Freddy Fix It", "freddyfixit.ca"] },
          ],
        },
        { kind: "lines", title: "Certificate details", lines: details },
      ];
      if (scope) blocks.push({ kind: "text", title: "Work requested", body: scope });
      blocks.push({
        kind: "text",
        title: "Certification",
        body: confirmedByClient
          ? "The work described above was carried out by " + proName + " and confirmed complete by the homeowner on " +
            docDate(doneOn) + ". Payment for this job was released to the contractor on that confirmation."
          : "The work described above was recorded as complete by " + proName + " on " + docDate(doneOn) +
            ". The homeowner did not record a separate confirmation, so this certificate reflects the contractor's completion report and the release of payment against it.",
      });
      // The photo block goes last on purpose: it is the only block whose height
      // we cannot predict, and `page-break-inside:avoid` pushes an overflowing
      // block to the next sheet whole. Put it anywhere earlier and a tall pair
      // of portrait photos exiles the certification text to page two on its own.
      if (photos.length || dropped) {
        blocks.push({
          kind: "photos",
          title: photos.length > 1 ? "Photographic record" : "Photograph",
          items: photos,
          note: photos.length ? "Photographs taken by the contractor on site and stored by Freddy Fix It with the job record." : undefined,
        });
      }

      const ok = openDocument({
        docType: "COMPLETION CERTIFICATE",
        docNumber: jobCode(j?.id) + "-CC",
        issued: docDate(),
        subtitle: service + (doneOn ? " · completed " + docDate(doneOn) : ""),
        blocks,
        footNotes: [
          "This certificate records work booked and paid for through Freddy Fix It. It is not a warranty, an inspection report, or a permit.",
          "Freddy Fix It does not inspect completed work. Licensing, permits and any applicable warranty are the contractor's responsibility and are not certified here.",
          "Questions about this certificate: hello@freddyfixit.ca, quoting " + jobCode(j?.id) + ".",
        ],
      });
      if (!ok) notify("Please allow pop-ups to view your certificate.");
    } catch {
      notify("We couldn't build your certificate just now. Please try again.");
    } finally {
      setCertBusy(false);
    }
  };

  /**
   * Calendar years this client actually paid money in, newest first — so the
   * buttons offered are exactly the years there are records for and there is no
   * year picker that can be set to an empty year. Mirrors `payoutYears()` on the
   * contractor side deliberately; the two documents are the same shape of thing
   * seen from the two sides of the platform.
   *
   * The year of a CHARGE, not of a completion. A job paid in December and
   * finished in January belongs to the year the card was charged, because that
   * is the year it appears on the client's own statement — and the footnote on
   * the document says so, since it is the one thing about a period statement a
   * bookkeeper will want to know and cannot infer.
   */
  const spendDate = (j: any) => j?.deposit_paid_at || j?.paid_at || null;
  const spendYears = (): number[] => {
    const years = new Set<number>();
    for (const j of spendJobs) { const d = spendDate(j); if (d) years.add(new Date(d).getFullYear()); }
    return Array.from(years).sort((a, b) => b - a);
  };

  /**
   * CLIENT PERIOD STATEMENT — a year of spending on one page, one line per job.
   *
   * Why it exists: the invoice answers "what did this job cost", and nothing
   * answered "what did I spend with you last year". A client claiming a rental
   * property's maintenance, or a homeowner handing a year of repairs to an
   * accountant, had to open and print every job separately and add them up by
   * hand — which is the kind of arithmetic that gets done wrong once and then
   * trusted forever.
   *
   * ⚠️ IT REPORTS WHAT ARRIVED, NOT WHAT WAS AGREED, AND THE DIFFERENCE IS THE
   * WHOLE POINT ON A PART-PAID JOB. `jobTotal(j)` is the agreed total; a job
   * sitting at a 40% deposit has had only the deposit charged, so billing the
   * full total on a statement would overstate the client's spend by the balance
   * they have not been asked for yet. So each line is `funded + refunded` (what
   * the card was actually hit for) less the refund (what came back), which is
   * exactly the two numbers the invoice prints — one implementation of that
   * arithmetic, not two. A job with money still outstanding is counted at what
   * it has taken so far and flagged, rather than silently rounded up or left out.
   *
   * MONEY: reads only. Touches NONE of the four payout guards — it reads
   * `funded_amount` and `refunded_total` for display and cannot move either, and
   * `fully_funded` only to decide whether to print a note.
   */
  const openPeriodStatement = (year: number) => {
    const inYear = spendJobs
      .filter(j => { const d = spendDate(j); return d && new Date(d).getFullYear() === year; })
      .sort((a, b) => new Date(spendDate(a)).getTime() - new Date(spendDate(b)).getTime());

    let charged = 0, refunds = 0, fees = 0, outstanding = 0, partPaid = 0;
    const rows: string[][] = [];
    for (const j of inYear) {
      const refunded = jobRefunded(j);
      const total = jobTotal(j);
      // What the card was actually hit for = what we still hold + what has since
      // gone back out. Both refund paths decrement funded_amount, so the held
      // figure alone understates the charges with nothing accounting for the gap.
      const gross = r2(Math.min(Number(j?.funded_amount ?? 0), total) + refunded);
      const net = r2(gross - refunded);
      // The service fee rides on the deposit in full, so it is inside the first
      // charge rather than spread across the job. `client_fee` is what was
      // actually charged; jobTotal - amount is the fallback for a row stamped
      // before that column was populated.
      const fee = j?.client_fee != null ? Number(j.client_fee) : Math.max(r2(total - Number(j?.amount ?? 0)), 0);
      const owing = jobBalanceDue(j);

      // The fee is capped at what actually arrived: on a job charged only to its
      // deposit the fee is inside that deposit, so an uncapped sum could report
      // more in fees than the client was charged in total.
      charged += gross; refunds += refunded; fees += Math.min(fee, gross);
      if (owing > 0) { outstanding += owing; partPaid++; }

      const req = requests.find(r => r.id === j?.request_id);
      rows.push([
        docDate(spendDate(j)),
        jobCode(j?.id),
        req?.service_needed ?? "Home service",
        money(gross),
        refunded > 0 ? "-" + money(refunded) : "—",
        money(net),
      ]);
    }
    charged = r2(charged); refunds = r2(refunds); fees = r2(fees); outstanding = r2(outstanding);
    const netTotal = r2(charged - refunds);

    const totals: DocLine[] = [
      { label: "Jobs paid for", value: String(rows.length) },
      { label: "Charged to you", value: money(charged) },
    ];
    if (fees > 0) totals.push({ label: "Of which Freddy Fix It service fees", value: money(fees), note: "Already included in the figure above, not an extra charge" });
    if (refunds > 0) totals.push({ label: "Refunded to you", value: "-" + money(refunds) });
    totals.push({ label: "Net spend for " + year, value: money(netTotal), kind: "total" });

    const notes: string[] = [];
    if (partPaid > 0) {
      notes.push(
        partPaid === 1
          ? "One job is part-paid: " + money(outstanding) + " has not been charged yet and is not in these figures."
          : partPaid + " jobs are part-paid: " + money(outstanding) + " has not been charged yet and is not in these figures."
      );
    }

    const ok = openDocument({
      docType: "STATEMENT OF ACCOUNT",
      docNumber: String(year),
      subtitle: "Charges to your card between 1 January and 31 December " + year + ".",
      blocks: [
        {
          kind: "parties",
          items: [
            {
              title: "Statement for",
              lines: [
                [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Client",
                profile?.email ?? "",
                profile?.phone ?? "",
              ],
            },
            { title: "Issued by", lines: ["Freddy Fix It", "freddyfixit.ca", "hello@freddyfixit.ca"] },
          ],
        },
        { kind: "lines", title: "Totals for " + year, lines: totals, note: notes.join(" ") || undefined },
        rows.length > 0
          ? {
              kind: "table" as const,
              title: "Jobs in " + year,
              head: ["Date charged", "Job", "Service", "Charged", "Refunded", "Net"],
              rows,
              foot: ["", "", String(rows.length) + " job" + (rows.length === 1 ? "" : "s"), money(charged), refunds > 0 ? "-" + money(refunds) : "—", money(netTotal)],
              right: [3, 4, 5],
            }
          : { kind: "text" as const, title: "Jobs in " + year, body: "Nothing was charged to you in " + year + "." },
      ],
      footNotes: [
        "Freddy Fix It does not collect or remit GST on these transactions. Amounts shown are exactly as charged to your card.",
        "A job is shown in the year its first charge was taken. A job paid for in December and finished in January appears in the earlier year.",
        "Printed " + docDate() + ". Keep a copy with your records. Questions: hello@freddyfixit.ca.",
      ],
    });
    if (!ok) notify("Please allow pop-ups to open your statement.");
  };

  // Only ever used on a SUBTRACTION of two amounts that are already whole cents,
  // to clear float noise. Every multiplication by a rate goes through
  // src/lib/money.ts, which multiplies integer cents so this page, Postgres and
  // Stripe land on the same side of a half-cent.
  const r2 = (n: number) => Math.round(n * 100) / 100;
  // jobTotal / jobFunded / jobBalance moved to src/lib/jobRules.ts (shared with
  // the mobile app). The two that read this page's fee state stay as one-line
  // wrappers that pass `feeRate` and `waivedForJob` in; the arithmetic is unchanged.
  function jobTotal(j: any) { return estimateJobTotal(j, feeRate, waivedForJob); }
  // Human copy for the fee line — always matches what jobTotal() (and Stripe) charge.
  function feeText(j: any) {
    if (j?.id && waivedForJob === j.id) return "Your service fee is waived on this job (referral reward).";
    return "Total includes a " + (Math.round(feeRate * 1000) / 10) + "% service fee.";
  }

  // ---- Two-stage payment: a deposit at booking, the balance when work is done ----
  // The rate is stamped onto the job once a deposit is taken (jobs.deposit_rate),
  // so a later platform-wide change can never move the goalposts mid-job.
  function jobDepositRate(j: any) {
    const r = Number(j?.deposit_rate);
    return r > 0 && r <= 1 ? r : depositRate;
  }
  // Due at booking = the deposit share of the quote PLUS the whole service fee.
  // The fee is deliberately NOT split across the two charges: the receipt, the
  // price-change maths and the money-path health check all reconstruct the fee
  // rate from client_fee / amount, and a part-fee would break that ratio.
  function jobDueNow(j: any) {
    const total = jobTotal(j);
    const amt = Number(j?.amount ?? 0);
    const fee = r2(total - amt);
    return Math.min(r2(shareOf(amt, jobDepositRate(j)) + fee), total);
  }
  function jobBalance(j: any) { return estimateJobBalance(j, feeRate, waivedForJob); }
  // `jobFullyFunded` is imported from src/lib/jobFunding — it used to be defined
  // here, falling back to `jobBalance(j) <= 0.005` whenever `fully_funded` was
  // absent. That fallback leaned on `jobTotal()`, which SYNTHESISES a total as
  // `amount + feeOn(amount, feeRate)` when the job has not been charged, so an uncharged
  // job with no payments read as fully funded. The shared predicate mirrors the
  // generated column instead and answers FALSE when it cannot tell.
  //
  // The four functions ABOVE are the pre-checkout ESTIMATE — "due now / due when
  // the work is done" — which needs the live fee and deposit rates and is a
  // genuinely different question from "what is outstanding on a charged job".
  // Do not fold them into src/lib/jobFunding (jobTotal/jobBalance's arithmetic
  // lives in src/lib/jobRules.ts as estimateJobTotal/estimateJobBalance).
  // True when this job is actually split in two — a 100% deposit rate (or a job
  // stamped before the split existed) should read exactly as it always did.
  function depositSplit(j: any) { return jobTotal(j) - jobDueNow(j) > 0.005; }
  // Small "$X now / $Y when it's done" breakdown shown above the deposit button.
  const PaySplit = ({ job }: { job: any }) => (
    <div style={{ display:"grid", gap:".3rem", marginBottom:".6rem", padding:".65rem .75rem", borderRadius:"10px", background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .09)" }}>
      <div style={{ display:"flex", justifyContent:"space-between", gap:".75rem", fontSize:".82rem" }}>
        <span style={{ color:"rgba(var(--ff-muted), .8)" }}>Due now ({Math.round(jobDepositRate(job) * 100)}% deposit + service fee)</span>
        <strong>${jobDueNow(job).toFixed(2)}</strong>
      </div>
      <div style={{ display:"flex", justifyContent:"space-between", gap:".75rem", fontSize:".82rem" }}>
        <span style={{ color:"rgba(var(--ff-muted), .8)" }}>Due when the work is done</span>
        <strong>${r2(jobTotal(job) - jobDueNow(job)).toFixed(2)}</strong>
      </div>
      <div style={{ display:"flex", justifyContent:"space-between", gap:".75rem", fontSize:".82rem", paddingTop:".3rem", borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .09)" }}>
        <span style={{ color:"rgba(var(--ff-muted), .8)" }}>Total</span>
        <strong>${jobTotal(job).toFixed(2)}</strong>
      </div>
    </div>
  );
  const payForJob = async () => {
    if (!activeJob) return;
    // Fail closed — the edge function returns 428 for an unsigned agreement, so
    // stop here and say why rather than sending them to a checkout that rejects.
    if (contractBlocked) {
      notify(contractCheckError
        ? "We couldn't verify the service agreement. Please refresh the page and try again."
        : "Please sign the service agreement above before paying for this job.");
      return;
    }
    // Same predicate the button reads, so the two can never disagree — the
    // `photosMissing` / `canWithdraw` idiom. This one is OURS rather than the
    // server's: create-payment-intent has no address gate and deliberately
    // doesn't get one, because a fail-closed payment gate has taken every job
    // on the platform unpayable twice. The cost of a bypass here is a pro
    // asking in chat; the cost of a wrong fail-closed gate is nobody can pay.
    if (addressMissing(activeJob)) {
      notify("Please confirm the service address just above before paying — your pro needs it to show up.");
      focusAddress();
      return;
    }
    // Terms gate AFTER this action's own gates (contract, address) and BEFORE
    // the confirm, so nobody reads "Pay $X?" and then gets a second sheet on top
    // of it. Fails open — see src/lib/terms.ts. A false means they saw the sheet
    // and declined; abandon quietly, no notify().
    if (!(await ensureTermsAccepted("pay"))) return;
    const dueNow = jobDueNow(activeJob);
    const total = jobTotal(activeJob);
    const split = total - dueNow > 0.005;
    if (!(await askConfirm({
      title: "Pay " + "$" + dueNow.toFixed(2) + (split ? " deposit?" : "?"),
      message: split
        ? "You're paying a " + Math.round(jobDepositRate(activeJob) * 100) + "% deposit now to book your pro. The remaining $"
          + r2(total - dueNow).toFixed(2) + " is paid once the work is done. Both payments are held safely and only released to the contractor after you confirm the job is complete."
        : "You'll be taken to a secure checkout. Your payment is held safely and only released to the contractor after you confirm the work is done.",
      confirmLabel: "Continue to checkout",
      danger: false,
    }))) return;
    setBusyPay(true);
    try {
      const { data, error } = await supabase.functions.invoke("create-payment-intent", { body: { job_id: activeJob.id } });
      if (error) throw error;
      if (data?.url) { window.location.assign(data.url); return; }
      throw new Error(data?.error || "Could not start checkout");
    } catch (e: any) {
      let msg = e?.message || String(e);
      try { if (e?.context?.json) { const b = await e.context.json(); if (b?.error) msg = b.error; } } catch { /* error body was not JSON; keep the default message */ }
      notify("Payment couldn't start: " + msg);
      setBusyPay(false);
    }
  };

  // Second charge: whatever is still outstanding on a job whose deposit is held.
  // The amount is derived server-side (total_charged - funded_amount) — we only
  // display it here, so a stale row can never under- or over-charge.
  const payBalance = async () => {
    if (!activeJob) return;
    if (contractBlocked) {
      notify(contractCheckError
        ? "We couldn't verify the service agreement. Please refresh the page and try again."
        : "Please sign the service agreement above before paying for this job.");
      return;
    }
    if (activeJob.price_change_pending) {
      notify("Please approve or decline your pro's proposed price change first.");
      return;
    }
    const bal = jobBalance(activeJob);
    if (!(await askConfirm({
      title: "Pay the remaining $" + bal.toFixed(2) + "?",
      message: "This is the balance on your job. It's held safely alongside your deposit and only released to your contractor once you confirm the work is done.",
      confirmLabel: "Continue to checkout",
      danger: false,
    }))) return;
    setBusyBalance(true);
    try {
      const { data, error } = await supabase.functions.invoke("create-balance-payment", { body: { job_id: activeJob.id } });
      if (error) throw error;
      if (data?.url) { window.location.assign(data.url); return; }
      throw new Error(data?.error || "Could not start checkout");
    } catch (e: any) {
      let msg = e?.message || String(e);
      try { if (e?.context?.json) { const b = await e.context.json(); if (b?.error) msg = b.error; } } catch { /* error body was not JSON; keep the default message */ }
      notify("Payment couldn't start: " + msg);
      setBusyBalance(false);
    }
  };

  // The client's consent switch for card-on-file collection of the balance.
  // set_job_autopay is owner-only in the DB; turning it back ON also clears a
  // stale failure so the hourly sweep retries rather than staying stuck.
  const setAutopay = async (on: boolean) => {
    if (!activeJob) return;
    setBusyAutopay(true);
    try {
      const { error } = await supabase.rpc("set_job_autopay", { p_job_id: activeJob.id, p_on: on });
      if (error) throw error;
      setActiveJob((j: any) => (j && j.id === activeJob.id
        ? { ...j, autopay_balance: on, ...(on ? { autopay_last_error: null, autopay_attempts: 0 } : {}) }
        : j));
      notify(on
        ? "Automatic payment is back on — we'll charge your saved card."
        : "Automatic payment is off. You can pay the balance yourself below.", "ok");
    } catch (e: any) {
      notify("Couldn't change that: " + (e?.message || String(e)));
    }
    setBusyAutopay(false);
  };

  // ONE renderer, mounted in BOTH balance panels, so the "we'll charge your
  // card" promise and the manual Pay button can never disagree about what is
  // about to happen. Renders nothing when there is no saved card — most jobs.
  // The decision and the wording are `autopayNoteParts` in src/lib/jobRules.ts
  // (shared with the mobile app); this wrapper adds only the icon, colours and
  // the on/off button.
  const autopayNote = (j: any, whenText: string) => {
    const note = autopayNoteParts(j, whenText, jobBalance(j));
    if (!note) return null;
    const body = note.parts.map((p, i) => (typeof p === "string" ? p : <strong key={i}>{p.strong}</strong>));
    const line = { fontSize:".82rem", lineHeight:1.5, marginBottom:".55rem" };
    const link = {
      background:"none", border:"none", padding:".5rem 0", minHeight:44, cursor:"pointer",
      fontFamily:"'DM Sans',sans-serif", fontSize:".78rem", color:"rgba(var(--ff-muted), .8)",
      textDecoration:"underline", display:"inline-flex", alignItems:"center",
    } as const;
    if (note.kind === "failed") return (
      <div style={{ ...line, color:"var(--ff-warn)" }}>
        <Ic name="alert-triangle" size={13} style={{ marginRight:4 }} />
        {body}
      </div>
    );
    if (note.kind === "on") return (
      <div style={{ marginBottom:".55rem" }}>
        <div style={{ ...line, color:"rgba(var(--ff-muted), .8)", marginBottom:".15rem" }}>
          <Ic name="dollar" size={13} style={{ marginRight:4 }} />
          {body}
        </div>
        <button style={link} disabled={busyAutopay} onClick={() => setAutopay(false)}>Turn off automatic payment</button>
      </div>
    );
    return (
      <div style={{ marginBottom:".55rem" }}>
        <div style={{ ...line, color:"rgba(var(--ff-muted), .8)", marginBottom:".15rem" }}>{body}</div>
        <button style={link} disabled={busyAutopay} onClick={() => setAutopay(true)}>Turn it back on</button>
      </div>
    );
  };

  const confirmCompletion = async () => {
    if (!activeJob) return;
    const willRelease = activeJob.payment_status === "held";
    if (!(await askConfirm({
      title: willRelease ? "Confirm & release payment?" : "Confirm completion?",
      message: willRelease
        ? "This releases your held payment to the contractor and closes the job. Only do this once you're satisfied the work is done."
        : "This marks the job as done and closes it out. Only do this once you're satisfied the work is done.",
      confirmLabel: willRelease ? "Yes, release payment" : "Yes, confirm",
      danger: false,
    }))) return;
    setBusyReq(true);
    const { error } = await supabase.rpc("confirm_job_completion", { p_job_id: activeJob.id });
    setBusyReq(false);
    if (error) { notify("Couldn't confirm: " + error.message); return; }
    // A finished job is the peak-goodwill moment, and it now carries BOTH asks
    // in one modal — review first, then the referral code. This used to be an
    // either/or keyed on whether it was the client's first completion, on the
    // reasoning that stacking two "please help us" prompts on one click would
    // hurt both. That was right about two overlays and wrong about two asks:
    // one modal saying "Loved the service? Rate us on Google and give your
    // friends a discount" is a single sentence, and it means a repeat client
    // is no longer silently skipped for the referral half forever.
    //
    // `requestCompletionThanks` decides which halves are live (opt-outs,
    // cooldowns, and whether the code is still shareable at all) and shows
    // nothing if neither is.
    requestCompletionThanks({
      jobId: activeJob.id,
      code: referral?.code,
      codeStatus: referral?.code_status,
    });
    setActiveJob({ ...activeJob, status: "completed", client_confirmed_at: new Date().toISOString() });
    setRequests(prev => prev.map(r => r.id === activeJob.request_id ? { ...r, status: "completed" } : r));
    if (activeJob.payment_status === "held") {
      // Try to release right away. If it doesn't go through (network blip, Stripe
      // hiccup), the payout is NOT lost — the reconcile-payouts cron re-tries every
      // 15 min for any confirmed-but-held job. So we reassure rather than alarm.
      try {
        const releaseBody = activeJob.prepayment_id
          ? { prepayment_id: activeJob.prepayment_id, job_id: activeJob.id }
          : { job_id: activeJob.id };
        const { data, error } = await supabase.functions.invoke("release-payment", { body: releaseBody });
        // invoke() throws the response body away, so the 409's plain-English
        // reason is only reachable off error.context.
        let reason: string | null = (data && (data as any).error) || null;
        if (error) {
          reason = error.message;
          try { const b = await (error as any)?.context?.json?.(); if (b?.error) reason = b.error; } catch { /* keep the fallback */ }
        }
        if (reason) {
          // This used to report EVERY failure as green "being processed… nothing
          // more for you to do", which is flatly wrong for the two failures that
          // actually happen. An unpaid balance can ONLY be fixed by the client,
          // and unfinished payout setup is retried forever by reconcile-payouts
          // without ever succeeding. Telling someone to do nothing in either case
          // strands the money.
          // Branch on the JOB'S OWN funding state, never on substring-matching an
          // arbitrary server error. "Insufficient funds in Stripe account" is a
          // PLATFORM settlement message the client can do nothing about, and it
          // contains the word "fund" -- so the old test told a client who had paid
          // in full to go and pay a balance, while jobBalance() was 0 so there was
          // no button anywhere on the page. That is exactly what was reported on
          // the first real job.
          const r = reason.toLowerCase();
          if (!jobFullyFunded(activeJob)) {
            // The one branch the client can act on. notify() gives an err toast 6s
            // instead of 3s, and the note below keeps it on screen afterwards.
            const t = "The remaining $" + jobBalance(activeJob).toFixed(2) + " on this job still needs to be paid before the payment can be released. Nothing is lost — pay it below and it completes.";
            setReleaseNote({ kind: "balance", text: t });
            notify("Job confirmed — but " + t.charAt(0).toLowerCase() + t.slice(1));
            focusAnchor("ffc-confirm");
          } else if (r.includes("payout setup") || r.includes("connect") || r.includes("onboard")) {
            const t = "Your contractor hasn't finished their payout setup yet, so your payment stays held until they do — we've let them know. Nothing is lost and nothing more is owed by you.";
            setReleaseNote({ kind: "payout", text: t });
            notify("Job confirmed. " + t);
          } else {
            // Paid in full, nothing owed, release didn't land. Do NOT ask the
            // client for money or for an action -- there isn't one. Say plainly
            // that their side is finished and that we are watching it.
            const t = "Your payment is complete and nothing more is owed by you. Sending it on to your contractor is taking a little longer than usual — that happens automatically, and we're watching it.";
            setReleaseNote({ kind: "delayed", text: t });
            notify("Job confirmed. " + t, "ok");
          }
        } else {
          setReleaseNote(null);
          setActiveJob((j: any) => j ? { ...j, payment_status: "released" } : j);
        }
      } catch {
        notify("Job confirmed. The payment is being processed and will complete automatically — nothing more for you to do.", "ok");
      }
    }
  };

  // Client responds to a contractor's proposed price change (any live stage, pre-payout).
  const approvePriceChange = async () => {
    if (!activeJob) return;
    setBusyReq(true);
    try {
      const { data, error } = await supabase.functions.invoke("adjust-payment", { body: { job_id: activeJob.id } });
      // invoke() throws the body away, so a 428 ("sign the agreement first") or a
      // 409 reads as a bare "non-2xx status code". Dig the real reason out.
      let errMsg: string | null = error ? error.message : ((data && (data as any).error) || null);
      if (error) {
        try { const b = await (error as any)?.context?.json?.(); if (b?.error) errMsg = b.error; } catch { /* keep the fallback */ }
      }
      if (errMsg) { setBusyReq(false); notify("Couldn't apply the price change: " + errMsg); return; }
      if (data && (data as any).mode === "topup" && (data as any).url) {
        // Increase — pay the extra via Stripe Checkout; the webhook applies the new price.
        window.location.href = (data as any).url;
        return;
      }
      // Decrease or no-change — applied immediately (any refund is issued by adjust-payment).
      const pc = activeJob.price_change_pending;
      setActiveJob((j: any) => j ? { ...j, amount: pc?.amount ?? j.amount, price_change_pending: null } : j);
      setBusyReq(false);
    } catch (e: any) {
      setBusyReq(false);
      notify("Couldn't apply the price change: " + String(e?.message ?? e));
    }
  };

  const declinePriceChange = async () => {
    if (!activeJob) return;
    if (!(await askConfirm({
      title: "Decline the price change?",
      message: "Your pro's proposed new price won't be applied — the current agreed price stays in place.",
      confirmLabel: "Yes, decline", danger: false,
    }))) return;
    setBusyReq(true);
    const { error } = await supabase.rpc("decline_price_change", { p_job_id: activeJob.id });
    setBusyReq(false);
    if (error) { notify("Couldn't decline: " + error.message); return; }
    setActiveJob((j: any) => j ? { ...j, price_change_pending: null } : j);
  };

  // Pre-work price hike: the client declines the higher price and re-opens the
  // request to the other pros who bid, so they can re-pick without starting over.
  const declineReopen = async () => {
    if (!activeJob) return;
    if (!(await askConfirm({
      title: "Decline & re-open to other pros?",
      message: "This cancels this contractor's job and re-opens your request. You'll be able to choose from the other pros who bid. This can't be undone.",
      confirmLabel: "Decline & re-open", danger: true,
    }))) return;
    setBusyReq(true);
    const { error } = await supabase.rpc("decline_price_reopen", { p_job_id: activeJob.id });
    setBusyReq(false);
    if (error) { notify("Couldn't re-open the job: " + error.message); return; }
    notify("Re-opened. Choose from the other pros below.", "ok");
    setActiveJob(null);
    setContractor(null);
    if (activeReq) setRequests(prev => prev.map(r => r.id === activeReq.id ? { ...r, status: "pending", assigned_contractor_id: null, preferred_contractor_id: null } : r));
  };

  useEffect(() => {
    if (activeJob?.status === "completed") {
      supabase.from("reviews").select("id").eq("job_id", activeJob.id).maybeSingle()
        .then(({ data }) => setHasReviewed(!!data));
    } else { setHasReviewed(false); }
  }, [activeJob?.id, activeJob?.status]);

  useEffect(() => {
    const ar = activeReq;
    if (ar && ar.status === "pending") {
      supabase.from("bids").select("*").eq("request_id", ar.id).eq("status", "pending").order("amount", { ascending: true })
        .then(async ({ data, error }) => {
          // A failed read is not an empty result. `data ?? []` told the client
          // "no estimates yet" when the truth was "we couldn't tell", with no
          // error anywhere -- and since the Choose buttons are the only way
          // forward from this screen, that silent zero stalls the pick flow
          // completely. Keep the last-known bids on screen and say so, exactly
          // as jobLoadFailed does for the job read.
          if (error) { setBidsFailed(true); return; }
          setBidsFailed(false);
          setClientBids(data ?? []);
          const ids = Array.from(new Set((data ?? []).map((b: any) => b.contractor_id)));
          if (ids.length) {
            const { data: dir } = await supabase.rpc("get_contractor_directory").select("id, first_name, last_name, price_grade, photo_url, id_verified, insurance_on_file, wcb_on_file").in("id", ids);
            const m: Record<string,string> = {};
            const g: Record<string,string> = {};
            const ph: Record<string,string> = {};
            const vf: Record<string,VerifyFlags> = {};
            ((dir ?? []) as any[]).forEach((c: any) => {
              m[c.id] = ((c.first_name ?? "") + " " + (c.last_name ? c.last_name[0] + "." : "")).trim() || "Contractor";
              if (c.price_grade) g[c.id] = c.price_grade;
              if (c.photo_url) ph[c.id] = c.photo_url;
              vf[c.id] = { id_verified: c.id_verified, insurance_on_file: c.insurance_on_file, wcb_on_file: c.wcb_on_file };
            });
            setBidNames(m);
            setBidGrade(g);
            setBidPhoto(ph);
            setBidVerif(vf);
            // Smart match: score each bidding pro on rating, jobs done, speed and area fit.
            const { data: ms } = await supabase.rpc("get_match_scores", { p_request_id: ar.id });
            const mm: Record<string,any> = {};
            ((ms ?? []) as any[]).forEach((m: any) => { mm[m.contractor_id] = m; });
            setBidMatch(mm);
          }
        });
    } else { setBidsFailed(false); setClientBids([]); setBidMatch({}); setBidPhoto({}); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeReq?.id, activeReq?.status]);

  const pickBid = async (bidId: string) => {
    if (!(await askConfirm({
      title: "Choose this contractor?",
      message: "This assigns your job to this contractor and declines the other bids. They'll be notified and will propose a time and price.",
      confirmLabel: "Yes, choose them",
      danger: false,
    }))) return;
    setBusyPick(bidId);
    const { error } = await supabase.rpc("accept_bid", { p_bid_id: bidId });
    setBusyPick(null);
    if (error) { notify("Couldn't select: " + error.message); return; }
    const ar = activeReq;
    if (ar) {
      const { data: job, error: jobErr } = await supabase.from("jobs").select("*").eq("request_id", ar.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
      // A failed read is not an empty result. accept_bid has already succeeded,
      // so the pick is real — but the bids are cleared two lines below, and
      // without this NOTHING replaces them: no agreement panel, no pay button,
      // no banner. Same rule as the main job read in the load effect.
      setJobLoadFailed(!!jobErr);
      if (!jobErr) setActiveJob(job ?? null);
      // Also patch assigned_contractor_id so the contractor card + chat appear
      // immediately (the load effect reads it off the request) — not after a reload.
      setRequests(prev => prev.map(r => r.id === ar.id ? { ...r, status: "matched", assigned_contractor_id: job?.contractor_id ?? r.assigned_contractor_id } : r));
      setClientBids([]);
    }
  };

  // The client passes on one estimate. This is NOT the same as the automatic
  // "not chosen" decline that accept_bid writes on the losing bids — decline_bid
  // stamps declined_by_client_at so a later re-open can never resurrect a bid the
  // client deliberately turned down. The job only goes back on the board fresh
  // when no live bid is left; passing on one of four just removes that one.
  const declineBid = async (bidId: string) => {
    if (!(await askConfirm({
      title: "Pass on this estimate?",
      message: "This pro won't work on your job. They'll be told you went another way. If this is the last estimate you have, your request goes back out to other pros as a fresh post.",
      confirmLabel: "Yes, pass", danger: true,
    }))) return;
    setBusyDecline(bidId);
    const { data, error } = await supabase.rpc("decline_bid", { p_bid_id: bidId });
    setBusyDecline(null);
    if (error) { notify("Couldn't pass on this estimate: " + error.message); return; }
    setClientBids(prev => prev.filter((x: any) => x.id !== bidId));
    const d: any = data ?? {};
    if (d.reposted) {
      notify(d.refired
        ? "Passed. Your request is back out as a fresh post to " + Number(d.reach || 0) + " pros."
        : "Passed. Your request is back on the board as a fresh post.", "ok");
    } else {
      notify("Passed on that estimate.", "ok");
    }
  };

  // The 7-day escape hatch: the client picked a pro and nothing happened — no
  // time, no price, no signed agreement. This cancels that job (never deletes
  // it) and puts the request back on the board as a fresh post. job_repost_block
  // is the server's single answer to whether it's allowed, and it refuses
  // outright on any job holding money.
  const repostJob = async () => {
    if (!activeJob) return;
    if (!(await askConfirm({
      title: "Put this job back on the board?",
      message: "This cancels the job with your current pro and re-posts your request as a fresh job other pros can bid on. Your pro will be told. This can't be undone.",
      confirmLabel: "Re-post my job", danger: true,
    }))) return;
    setBusyReq(true);
    const { data, error } = await supabase.rpc("repost_job", { p_job_id: activeJob.id });
    setBusyReq(false);
    if (error) { notify("Couldn't re-post the job: " + error.message); return; }
    const d: any = data ?? {};
    notify(d.refired
      ? "Re-posted. " + Number(d.reach || 0) + " pros have been notified."
      : "Re-posted. Your request is back on the board.", "ok");
    setActiveJob(null);
    setContractor(null);
    setRepostBlock(undefined);
    if (activeReq) setRequests(prev => prev.map(r => r.id === activeReq.id ? { ...r, status: "pending", assigned_contractor_id: null, preferred_contractor_id: null } : r));
  };

  // One predicate, loaded from the one server function. `undefined` means we
  // could not tell — a failed read is not an empty result, so the button stays
  // hidden rather than offering something the server would refuse.
  useEffect(() => {
    if (!activeJob?.id || activeJob.status !== "assigned") { setRepostBlock(undefined); return; }
    let live = true;
    supabase.rpc("job_repost_block", { p_job_id: activeJob.id }).then(({ data, error }) => {
      if (!live) return;
      setRepostBlock(error ? undefined : ((data as any) ?? null));
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeJob?.id, activeJob?.status, activeJob?.scheduled_date, activeJob?.scheduled_at, activeJob?.client_approved_at]);
  const canRepost = repostBlock === null;

  // Walkthrough-first: the contractor proposed a free site visit before pricing.
  const approveWalkthrough = async () => {
    if (!activeJob) return;
    setBusyReq(true);
    const { error } = await supabase.rpc("approve_walkthrough", { p_job_id: activeJob.id });
    setBusyReq(false);
    if (error) { notify("Couldn't confirm the walkthrough: " + error.message); return; }
    setActiveJob({ ...activeJob, walkthrough_approved_at: new Date().toISOString() });
    notify("Walkthrough confirmed — your pro will come take a look. It's free.", "ok");
  };
  const declineWalkthrough = async () => {
    if (!activeJob) return;
    if (!(await askConfirm({
      title: "Decline this walkthrough time?",
      message: "Your pro will be asked to propose another time or send an estimate without a visit.",
      confirmLabel: "Yes, decline the time",
      danger: false,
    }))) return;
    setBusyReq(true);
    const { error } = await supabase.rpc("decline_walkthrough", { p_job_id: activeJob.id, p_reason: null });
    setBusyReq(false);
    if (error) { notify("Couldn't decline: " + error.message); return; }
    setActiveJob({ ...activeJob, walkthrough_proposed_at: null, walkthrough_at: null, walkthrough_approved_at: null, walkthrough_note: null });
  };

  const submitReview = async () => {
    if (!activeJob) return;
    setBusyReq(true);
    const { error } = await supabase.rpc("submit_review", {
      p_job_id: activeJob.id,
      p_price: ratingForm.price,
      p_experience: ratingForm.experience,
      p_result: ratingForm.result,
      p_comment: ratingForm.comment || null,
    });
    setBusyReq(false);
    if (error) { notify("Couldn't submit rating: " + error.message); return; }
    setHasReviewed(true);
  };

  const s = {
    // ⚠️ `wrap`, `content`, `card`, `cardTitle`, `tabs`, `tab` and `activeTab`
    // are GONE (2026-11-08) — they are <DashShell>, <DashContent>, <DashCard>,
    // `.ffd-cardtitle` and `.ffd-tab` from src/components/ui/Dash.tsx now.
    //
    // They were not merely duplicated: the three dashboards had each decided
    // these values independently and all three disagreed, on a page whose whole
    // job is to look like one product. Dash.tsx adopted CLIENT's numbers, so
    // this page's appearance is unchanged by the move — what changed is that
    // there is now one place to change them, instead of the next person
    // discovering the drift the way this pass did.
    //
    // `header` and `logo` went on 2026-10-30. `header` styled the
    // "Welcome, <name>" bar the pass replaced; `logo` had already been dead for
    // some time (the global TopNav carries the wordmark). Neither had a single
    // reader left — grep before adding anything back here.
    //
    // ── Retargeted onto the token scale on 2026-10-30, as STYLE OBJECTS ─────
    // There are 34 call sites between `btn` and `primaryBtn`, six of them on the
    // contract-gated payment surface where the `disabled` expression carries
    // `contractBlocked`. Rewriting 34 JSX elements onto <Button> would touch
    // every one of those expressions; editing the four objects they already
    // share touches NONE of them and lands the same appearance. The structural
    // port is still worth doing — but as its own change, read against the gate,
    // not folded into a reskin. See `docs/overview-and-shipping.md`: the gate
    // fails closed, so a dropped `disabled` makes a job unpayable with no error.
    //
    // ⚠️ These are inline styles, so they cannot express :hover/:active/:disabled
    // and MUST NOT try. Those three live in uiStyles.ts as
    // `.ffdash button:not(.ffu-btn)` — brightness on hover, scale(0.97) on
    // press, .55 opacity disabled — and apply to every <button> inside
    // <DashShell>. An inline style beats the injected sheet, so adding
    // `opacity` here would override the disabled state.
    //
    // Bebas on buttons is the brand rule, not a preference — CLAUDE.md puts all
    // buttons, chips, labels and numerals on it. Tracking matters at this size:
    // Bebas without the .09em reads as a solid block.
    btn: { minHeight:"var(--ff-h-ctl)", padding:"0 var(--ff-s4)", background:"var(--ff-card-bg)", border:"var(--ff-hair-w) solid var(--ff-card-border)", borderRadius:"var(--ff-r2)", color:"var(--ff-text)", fontFamily:"'Bebas Neue',sans-serif", fontSize:".88rem", letterSpacing:".09em", cursor:"pointer" },
    primaryBtn: { minHeight:"var(--ff-h-ctl)", padding:"0 var(--ff-s5)", background:"var(--ff-accent-500)", color:"#fff", border:"none", borderRadius:"var(--ff-r2)", boxShadow:"var(--ff-lift-2)", fontFamily:"'Bebas Neue',sans-serif", fontSize:".95rem", letterSpacing:".09em", cursor:"pointer" },
  };

  // ── THE CONTRACT GATE HAS THREE STATES, NOT TWO (2026-12-20) ───────────────
  // `contractBlocked` is true for two situations whose correct UI is opposite,
  // and until this pass all four payment surfaces treated them the same: an
  // always-visible payment button, greyed out, above a line of explanation.
  //
  //   • A SETTLED REFUSAL — the agreement genuinely is not signed. Paying is
  //     not possible yet and no amount of pressing changes that, so the button
  //     is HIDDEN and the note names the thing that clears it. That is the
  //     owner's rule: a dead control is worse than no control, and the space a
  //     greyed-out "Pay $X" takes up reads as "the site is broken".
  //
  //   • `contractCheckError` — WE COULD NOT TELL. `contractBlocked` starts
  //     `true` and only clears on a positive `contract_signed`, so a failed
  //     check lands here too. This one must NEVER hide: hiding a control on a
  //     failed read is the unreachable feature, and on this surface it is the
  //     unreachable CHECKOUT. The button stays, disabled, and the note says to
  //     refresh — the one thing that can actually resolve it.
  //
  // ⚠️ `contractBlocked` stays in every `disabled` expression regardless. The
  // hide is a second, stricter layer on top of it, never a replacement — the
  // gate fails closed server-side (HTTP 428) and the browser must not be the
  // only thing standing between an unsigned agreement and a charge.
  const payBlockedByContract = contractBlocked && !contractCheckError;
  const contractGateNote = () => !contractBlocked ? null : (
    <div style={{ fontSize:".82rem", color:"var(--ff-warn)", marginBottom:".6rem", lineHeight:1.5 }}>
      <Ic name="alert-triangle" size={13} style={{ marginRight:4 }} />
      {contractCheckError
        ? "We couldn't verify the service agreement. Please refresh the page and try again."
        : "Please sign the service agreement above — the payment button appears once it's signed."}
    </div>
  );

  // ONE unread badge (2026-12-20). This existed twice — on the per-bid "Ask a
  // question" button and on the job's Message button — at minWidth 16/fontSize
  // .62rem and minWidth 18/fontSize .68rem, which is a difference nobody chose.
  // Each copy also called its `unreadFor(...)` THREE times (the >0 guard, the
  // >9 test and the render), so a count that changed mid-render could show a
  // badge whose number disagreed with the guard that drew it. Returning null at
  // n <= 0 absorbs the guard, so a call site is one expression and the two
  // badges cannot drift apart again.
  const unreadBadge = (n: number) => n <= 0 ? null : (
    <span style={{ position:"absolute", top:-6, right:-6, minWidth:18, height:18, padding:"0 .3rem", borderRadius:999, background:"var(--ff-c10)", color:"#fff", fontSize:".68rem", fontWeight:700, display:"flex", alignItems:"center", justifyContent:"center" }}>
      {n > 9 ? "9+" : n}
    </span>
  );

  // A time the CONTRACTOR named in the chat, waiting on this client to accept or
  // counter. `chat_time_by` is whoever typed it, so this never prompts the person
  // who suggested it. Realtime merges UPDATEs into activeJob, so an accepted time
  // clears the prompt on both sides without a reload.
  const chatTimeJob = (activeJob
    && activeJob.chat_time_at
    && !activeJob.chat_time_resolved_at
    && activeJob.chat_time_by
    && activeJob.chat_time_by !== profile?.id
    && activeJob.status !== "cancelled"
    && activeJob.status !== "completed"
    && new Date(activeJob.chat_time_at).getTime() > Date.now()) ? activeJob : null;
  const timePromptJob = (chatTimeJob && !timeDismissed.has(chatTimeJob.id)) ? chatTimeJob : null;

  // A layout-matched shell rather than a centred spinner: the sidebar, header
  // strip and content column land where the real ones are about to, so nothing
  // jumps when the data arrives. DashboardSkeleton renders NOTHING for its
  // first 120ms, so a warm load still looks instant.
  // `bottomNav` because this dashboard's phone chrome is the bar at the bottom,
  // not a rail — the shell must reserve 0px, or the content column slides 56px
  // left the instant the real render replaces it.
  if (loading) return (
    <DashShell>
      <DashboardSkeleton bottomNav />
    </DashShell>
  );

  // A read failure is distinct from "you have no jobs yet" — never show the empty
  // state when the data simply didn't load; offer a retry instead.
  if (loadError) return (
    <DashShell style={{ display:"flex", alignItems:"center", justifyContent:"center" }}>
      <div style={{ textAlign:"center", color:"rgba(var(--ff-muted), .7)", maxWidth:"320px", padding:"1.5rem" }}>
        <div style={{ marginBottom:".75rem", fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.5rem", letterSpacing:".04em" }}>Couldn't load your dashboard</div>
        <div style={{ fontSize:".9rem", marginBottom:"1.25rem" }}>You are still signed in and nothing has been lost — your requests and jobs are all safe. Refresh the page to try again.</div>
        <button style={s.primaryBtn} onClick={() => window.location.reload()}>Retry</button>
      </div>
    </DashShell>
  );

  // Signed in but signup was never finished (e.g. Google one-tap creates the login
  // instantly, before the profile exists). Point them back to finish, not a blank page.
  //
  // The per-page Google Fonts <link> that used to sit here is gone (2026-11-08).
  // All three faces load from the single <link> in index.html, and CLAUDE.md is
  // explicit that a face used site-wide belongs in that one — a per-page loader
  // is a subset of it that re-requests the same stylesheet on this branch only.
  if (!profile) return (
    <DashShell style={{ display:"flex", alignItems:"center", justifyContent:"center" }}>
      <div style={{ textAlign:"center", maxWidth:"380px", padding:"1.5rem" }}>
        <div style={{ width:56, height:56, borderRadius:"50%", margin:"0 auto 1rem", background:"linear-gradient(135deg,var(--ff-c10),#f59e42)", color:"#fff", display:"flex", alignItems:"center", justifyContent:"center", fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.9rem" }}>F</div>
        <div style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.7rem", letterSpacing:".04em", lineHeight:1.1, color:"var(--ff-text)", marginBottom:".5rem" }}>You're almost there</div>
        <div style={{ fontSize:".92rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.55, marginBottom:"1.25rem" }}>
          Your login is set up, but we need a couple more details before you can post a request and get estimates. It takes about two minutes.
        </div>
        <button style={s.primaryBtn} onClick={() => setLocation("/client-onboarding")}>Finish setting up →</button>
      </div>
    </DashShell>
  );

  // ── "Needs your attention", hoisted ────────────────────────────────────────
  //
  // This used to be built inside an IIFE in the middle of the JSX. It is hoisted
  // because THE PASS AND THE CARD MUST READ THE SAME ARRAY: the pass says "your
  // turn" exactly when this list is non-empty, and its hero is this list's top
  // item. Two independent derivations of "is anything on me?" is the shape of
  // bug CLAUDE.md's "one predicate, shared by every reader" rule exists to stop —
  // a pass reading "all caught up" above a card listing three things to do.
  //
  // It sits below the loading / loadError / !profile early returns on purpose,
  // so none of this runs while the data is still in flight.
  //
  // `onClick` is optional — rows without one just jump to Requests, which is
  // where every other action lives.
  // ownsScroll: the row's own handler scrolls somewhere specific, so the shared
  // button must NOT also fire its scroll-to-top (two smooth scrolls on the same
  // box fight, and the top one usually wins).
  // ORDER MATTERS: only the first three rows render, so everything that gates
  // money is pushed FIRST and the conversational rows (a time suggested in chat,
  // unread messages) go last. Two unread messages plus a chat time suggestion
  // used to fill all three slots and hide the agreement, the balance and the
  // confirm prompt entirely.
  //
  // `hero` is the SHORT headline the pass shows; `text` is the longer sentence
  // the card shows next to the button. They are deliberately different lengths
  // for the same fact — the pass is read at a glance from across the room, the
  // row is read with a thumb on the button.
  const attnRowKey = (k: string) => "attn:client:" + k + ":" + (activeReq?.id ?? "-");
  const attnRows = (() => {
    const attn: {
      key: string; text: string; hero: string; cta: string;
      icon: IconName; tone: RowTone;
      onClick?: () => void; ownsScroll?: boolean;
      /**
       * ⚠️ `turn` IS WHOSE COURT THE BALL IS IN, AND IT IS A FACT ABOUT THE JOB
       * (2026-12-19). Owner: "it says out to pros when its me who needs to pick
       * a pro."
       *
       * The state band used to read `attnRows.length > 0` — the DISMISSED list
       * — so pressing × on "3 pros have sent you an estimate" (which was in
       * PERMANENT_ATTN, so the × was forever) dropped the band through to its
       * last branch and published OUT TO PROS over a screen full of estimates
       * waiting to be picked. The client was told the platform was waiting on
       * somebody else while the platform was waiting on them. Nothing threw;
       * the estimates were right there; only the headline was wrong, and the
       * headline is the thing a person reads first.
       *
       * So: `turn` marks the rows that BLOCK — money owed, a signature, a
       * price to approve, a pro to pick. Rows that are offers or FYIs (add a
       * photo, a message arrived, your pro went quiet, a referral code
       * bounced) carry no flag and must never colour the band orange, or
       * "YOUR TURN" stops meaning anything.
       *
       * Two consequences, both deliberate and both load-bearing:
       *   — a turn row is NOT DISMISSIBLE. See the filter at the bottom of
       *     this block. You cannot wave away "the balance is due".
       *   — turn rows sort to the front, so the row the band hoists and the
       *     state the band names are always about the same thing.
       */
      turn?: boolean;
      /**
       * The one thing the hero cannot say in a line. Only the failed-release
       * family sets it: those sentences are written for a client staring at a
       * payment that didn't go through, they carry the amount and the "nothing
       * is lost" reassurance, and a real client's report of the first live job
       * was that nothing on the page told them any of it. Every other row's
       * hero is self-sufficient on purpose — that is what let the band drop its
       * second sentence everywhere else.
       */
      detail?: string;
    }[] = [];
    // No signed agreement means the client physically can't pay, which means
    // the pro is never dispatched — so this is pushed BEFORE the rest, since
    // only the first three rows are shown.
    if (activeJob && contractBlocked && !contractCheckError && jobIsLive(activeJob)
        && activeJob.payment_status !== "held" && activeJob.payment_status !== "released") {
      // Only the `sent` variant is the client's turn. The other one is literally
      // titled "Waiting on your pro" — flagging it would paint the band orange
      // for a thing the client cannot do anything about, which is the alarm
      // with no off switch.
      attn.push(contractStatus === "sent"
        ? { key: "contract", turn: true, icon: "file", tone: "accent", hero: "Your service agreement is ready to sign.", text: "Your pro sent the service agreement — sign it so you can pay and lock in your visit.", cta: "Review & sign", onClick: focusContract, ownsScroll: true }
        : { key: "contract", icon: "file", tone: "accent", hero: "Waiting on your pro's service agreement.", text: "Waiting on your pro to send the service agreement. You'll be able to pay and book once it's signed by both of you.", cta: "See job", onClick: focusContract, ownsScroll: true });
    }
    // The other hard pay-gate, and it sits beside the agreement for the
    // same reason: until it's done the deposit button is disabled, so the
    // pro is never dispatched. We only ever held a postal code while the
    // client was comparing estimates, so this is the first moment a street
    // address exists anywhere — and the client has no way to guess that
    // from a greyed-out button.
    //
    // Scoped to the DEPOSIT branches only (unpaid + quoted), exactly like
    // the button it mirrors. A job already 'held' or 'released' predates
    // this feature or has been through the gate; chasing an address there
    // would stall money that is already owed.
    if (activeJob && !activeJob.is_milestone && activeJob.amount
        && ["scheduled", "in_progress", "pending_confirmation"].includes(activeJob.status)
        && !["held", "released"].includes(activeJob.payment_status ?? "unpaid")
        && addressMissing(activeJob)) {
      attn.push({ key: "address", turn: true, icon: "map-pin", tone: "accent", hero: "We need your full service address.", text: "Confirm your full service address — it's the last step before your deposit, and your pro can't find you without it.", cta: "Confirm address", onClick: focusAddress, ownsScroll: true });
    }
    // A release that didn't complete outranks everything: it is the only
    // state in which money has been taken and not yet reached anybody. It
    // sits here rather than in the job card because confirming flips the
    // job to 'completed', which unmounts the surface the toast came from.
    if (releaseNote) {
      // `detail` as well as `text`: this is the one row whose explanation
      // cannot be compressed into the hero, and when it is row 0 the card below
      // never renders it (the card maps `.slice(1)`), so without `detail` the
      // long sentence would have nowhere to appear at all.
      attn.push(releaseNote.kind === "balance"
        ? { key: "release", turn: true, icon: "dollar", tone: "accent", hero: "A payment didn't go through.", text: releaseNote.text, detail: releaseNote.text, cta: "Pay now", onClick: () => focusAnchor("ffc-confirm"), ownsScroll: true }
        : { key: "release", turn: true, icon: "dollar", tone: "accent", hero: "A payment didn't go through.", text: releaseNote.text, detail: releaseNote.text, cta: "See job", onClick: () => focusAnchor("ffc-confirm"), ownsScroll: true });
    }
    // Work is finished and only the deposit is held: the balance is now the
    // thing standing between the pro and their money, so it outranks
    // everything except the agreement.
    if (activeJob?.status === "pending_confirmation" && !activeJob?.is_milestone
        && activeJob?.payment_status === "held" && !jobFullyFunded(activeJob)) {
      // ⚠️ THE FIGURE MOVED INTO `hero` (2026-12-19). The band now renders the
      // hero and nothing else, so a balance-due headline with the amount only
      // in `text` would have published "the balance is due" with no number
      // anywhere on the screen's loudest 100px. Money goes in the line that is
      // always rendered.
      // `text` deliberately does NOT repeat the figure: the hero carries it, the
      // two lines render together, and a number stated twice two lines apart is
      // the repetition the owner reported. This line carries what the hero
      // cannot — where the money sits until the client confirms.
      attn.push({ key: "balance", turn: true, icon: "dollar", tone: "accent", hero: "Your pro finished — $" + jobBalance(activeJob).toFixed(2) + " balance due.", text: "This is held with your deposit until you confirm the work — your pro isn't paid before that.", cta: "Pay balance", onClick: () => focusAnchor("ffc-confirm"), ownsScroll: true });
    }
    if (activeJob?.price_change_pending) attn.push({ key: "price", turn: true, icon: "dollar", tone: "accent", hero: "Your pro proposed a new price.", text: "Nothing is charged until you approve it — have a look at what changed first.", cta: "Review price", onClick: () => focusAnchor("ffc-price"), ownsScroll: true });
    if (activeJob?.status === "assigned" && activeJob?.price_hike_from != null && Number(activeJob.amount ?? 0) > Number(activeJob.price_hike_from) + 0.005) attn.push({ key: "hike", turn: true, icon: "alert-triangle", tone: "warn", hero: "Your pro raised the price after you picked them.", text: "You can accept the new price or re-open the job to other pros — you're not charged either way until you choose.", cta: "Review price", onClick: () => focusAnchor("ffc-hike"), ownsScroll: true });
    // Only chase the confirmation once the job is paid in full — on a part-paid
    // job the confirm button is disabled (confirm_job_completion raises), and
    // the "balance" row above is already asking for the right thing.
    else if (activeJob?.status === "pending_confirmation" && !activeJob?.is_milestone && jobFullyFunded(activeJob)) attn.push({ key: "confirm", turn: true, icon: "check-circle", tone: "accent", hero: "Your pro says the job is done.", text: "Check their finish photos first — confirming is what releases their payment, and it can't be undone.", cta: "Confirm now", onClick: () => focusAnchor("ffc-confirm"), ownsScroll: true });
    if (activeJob?.status === "assigned" && activeJob?.schedule_proposed_at && !activeJob?.client_approved_at && !(activeJob?.client_rescheduled_at && !activeJob?.reschedule_accepted_at)) attn.push({ key: "sched", turn: true, icon: "calendar", tone: "accent", hero: "Your pro proposed a time and price.", text: "Approving books it in — or suggest a different time if that date doesn't work for you.", cta: "Review proposal", onClick: () => focusAnchor("ffc-sched"), ownsScroll: true });
    if (activeJob?.status === "assigned" && activeJob?.walkthrough_proposed_at && !activeJob?.walkthrough_approved_at) attn.push({ key: "walkthrough", turn: true, icon: "calendar", tone: "accent", hero: "Your pro wants a free walkthrough first.", text: "They'll look at the work before quoting, so nothing is charged until you accept a price.", cta: "Review time", onClick: () => focusAnchor("ffc-walkthrough"), ownsScroll: true });
    // The match went quiet. canRepost is the SERVER's answer (job_repost_block),
    // so this row can never offer something the button would be refused for —
    // and it sits above the conversational rows because a week of silence is the
    // one thing on this card the client can actually act on.
    if (canRepost) attn.push({ key: "repost", icon: "refresh", tone: "warn", hero: "Your pro has gone quiet.", text: "It's been over a week since you chose your pro with no time or price agreed — you can re-post your job to other pros.", cta: "Re-post my job", onClick: () => focusAnchor("ffc-repost"), ownsScroll: true });
    // ⚠️ `hero` AND `text` ARE RENDERED TOGETHER, TWO LINES APART — so `text`
    // must not restate `hero` (2026-12-19). This row used to read "3 pros have
    // sent you an estimate." over "3 pros have bid on your request — pick the
    // one you like.": the same count and the same fact, twice, in the loudest
    // 100px on the page. `text` now carries the thing the client does NOT
    // already know, which is that looking costs nothing — and that sentence
    // used to live a second time on the estimates block below, which has now
    // dropped it. The count stays in `hero` only.
    //
    // ⚠️ AND IT IS THE CLIENT'S TURN, WHICH IS THE WHOLE BUG OF 2026-12-19.
    // Picking a pro is the single most consequential thing a client does here
    // and nothing moves until they do it, so this row is `turn` and is NOT
    // dismissible. It used to be in PERMANENT_ATTN — one press of × and the
    // platform told the owner it was waiting on the pros forever.
    if (!activeJob && clientBids.length > 0) attn.push({ key: "bids", turn: true, icon: "user-check", tone: "accent", hero: clientBids.length + " pro" + (clientBids.length === 1 ? " has" : "s have") + " sent you an estimate.", text: "Nothing is charged until you approve a price and sign the agreement.", cta: "See bids", onClick: () => focusAnchor("ffc-bids"), ownsScroll: true });
    // A live request with no photo. This is the only row here that isn't
    // about something already owed — it's about the quality of the
    // estimates still to come, which is why it sits below every money row
    // and above the conversational ones. It is scoped to `pending`
    // deliberately: once a pro is picked the photo has done its job, and
    // asking for it then is noise.
    if (activeReq?.status === "pending" && !activeReq?.photo_path) {
      attn.push({ key: "photo", icon: "camera", tone: "warn", hero: "Add a photo and you'll get firmer prices.", text: "Your request has no photo — adding one usually turns a rough ballpark into a firm price.", cta: "Add a photo", onClick: focusPhoto, ownsScroll: true });
    }
    // A referral code the DB refused during signup. Neither signup surface
    // can show it — ClientOnboarding is mid-submit, AuthCallback is a
    // redirect — so the reason is stashed, and the box that explains and
    // retries it now lives in Settings. This row is the pointer: it carries
    // the explanation to the page the client actually lands on, and its
    // button opens the box that can fix it. `peekReferralError` deliberately
    // does NOT consume the stash — ReferralCard read-and-clears it as it
    // renders the message, so the explanation and the second chance still
    // arrive together. It is left OUT of PERMANENT_ATTN because it clears
    // itself the moment that card mounts; a permanent dismissal would be a
    // promise about a row that cannot come back anyway.
    if (refStashed) attn.push({
      key: "refcode",
      icon: "sparkles",
      tone: "neutral",
      hero: "Your referral code didn't apply.",
      text: refStashed + " You can enter another code in Settings.",
      cta: "Open Settings",
      onClick: () => setActiveTab("settings"),
    });
    // ── Conversational rows last (see the ordering note above) ──────────
    // A time to accept or change IS the client's turn — and the hero now names
    // the time, because the band renders the hero and nothing else.
    if (chatTimeJob) attn.push({
      key: "chattime",
      turn: true,
      icon: "clock",
      tone: "neutral",
      hero: (contractor?.first_name || "Your pro") + " suggested " + formatWhen(chatTimeJob.chat_time_at) + ".",
      text: (contractor?.first_name || "Your pro") + " suggested " + formatWhen(chatTimeJob.chat_time_at) + " in the chat.",
      cta: "Accept or change",
      // Un-dismiss so "Decide later" can never lose a suggested time.
      onClick: () => setTimeDismissed(prev => { const n = new Set(prev); n.delete(chatTimeJob.id); return n; }),
    });
    // Unread messages, capped at 2 so they can't bury the rows that gate money.
    // The row's button jumps to Requests first, so onClick corrects the tab.
    for (const c of conversations.filter(c => c.unread > 0).slice(0, 2)) {
      attn.push({
        key: "msg-" + c.job_id,
        icon: "message-square",
        tone: "neutral",
        hero: partyName(c) + " sent you a message.",
        text: partyName(c) + " sent you " + (c.unread === 1 ? "a message" : c.unread + " messages") + " about “" + (c.service_needed ?? "your job") + "”.",
        cta: "Read it",
        onClick: () => { setActiveTab("messages"); openConversation(c); },
      });
    }
    // ── Dismissal ──────────────────────────────────────────────────────
    //
    // THE FILTER MUST RUN BEFORE THE SLICE. Only the first three rows ever
    // render, so filtering after the slice would make an × remove a row and
    // reveal nothing — the fourth row would stay invisible and the client
    // would be left with a shorter list for no reason. The slice now happens
    // inside <AttentionCard max={3}>, which is downstream of this return.
    //
    // The key is scoped to the request it is about, so waving away "no
    // photo" on one request says nothing about the next one. `msg-<job>`
    // rows already carry their own job id; scoping them again is harmless
    // and keeps one rule instead of two.
    // ⚠️ A TURN ROW SURVIVES EVERY DISMISSAL, INCLUDING ONES ALREADY STORED
    // (2026-12-19). `a.turn` is checked before the key is, so a `bids`
    // dismissal written while that key was still in PERMANENT_ATTN — the owner
    // has at least one — stops biting the moment this ships, with no migration
    // and nothing to clear. The × is hidden for these rows too (see the band
    // and the card), so there is no dead control left behind: the rule is
    // "you cannot wave away the thing the platform is waiting on you for", and
    // it is enforced here rather than by remembering to keep a key out of a
    // set, which is exactly the remembering that failed.
    const live = attn.filter(a => {
      if (a.turn) return true;
      const k = attnRowKey(a.key);
      return !dismissed.has(k) && !hiddenNow.has(k);
    });
    // Turn rows to the front, order preserved within each group. The band
    // hoists row 0 and names the state; if a "your pro went quiet" FYI could
    // sit above "pick your pro", the headline and the button beneath it would
    // be about different things. A stable partition, not a sort comparator —
    // the push order inside each group is itself a priority (money first).
    return [...live.filter(a => a.turn), ...live.filter(a => !a.turn)];
  })();
  // The one answer to "is the ball in the client's court", read by the band and
  // by both copies of the request switcher. Derived from the SAME list the rows
  // come from, so a chip can never read "turn" over a card with nothing on it.
  const clientTurn = attnRows.some(a => a.turn);

  // ── The pass ───────────────────────────────────────────────────────────────
  //
  // One answer to "is this on me or on them", derived ONCE and read by the
  // navy block at the top of the page. It reads `attnRows` rather than
  // re-deriving anything, so the pass cannot say "all caught up" above a card
  // listing three things to do — that is the whole reason attnRows is hoisted.
  //
  // ⚠️ THE ORANGE RULE. `state:"turn"` is the only branch that paints orange,
  // and there is exactly one of those. Every waiting branch below is "wait",
  // which is deliberately NEUTRAL, not a softer orange. A screen where the
  // client is waiting on a pro has NO orange on it anywhere, and that absence
  // is what makes the orange legible as a call to action on the screens that
  // do have it. If you want a second orange thing here, the answer is "wait".
  //
  // `hero` is a SENTENCE, `label` is a four-word all-caps state. Don't swap
  // them: the label is Bebas (a label is exactly Bebas's job) and the hero is
  // DM Sans (Bebas is unreadable as a sentence — see Hero.tsx).
  //
  // ⚠️ THE LABEL ANSWERS ONE QUESTION AND THE BAND IS TWO LINES (2026-12-19).
  // Owner: "that box at the top doesnt need that much text it can just be
  // 'Your Turn' or 'Waiting on the Pros'."
  //
  // So every label is now one of three shapes and the client learns the whole
  // vocabulary in a glance:
  //      YOUR TURN            — something is on them. The only orange.
  //      WAITING ON <who>     — it is on somebody else, and we name who.
  //      ALL DONE / NOTHING OPEN — settled; nobody is waiting on anybody.
  // The old set said BOOKED IN, WITH YOUR PRO and OUT TO PROS for three
  // different flavours of "waiting", which made the reader work out whose
  // court the ball was in from the phrasing of each one.
  //
  // And `sub` is gone from every branch below. The band is now label + ONE
  // line, which is why several of the attention rows' heroes were rewritten in
  // the same edit to carry their own figure or time — the hero is the only
  // sentence that renders, so anything load-bearing has to be in it. `sub`
  // survives for exactly one case: a failed release, whose explanation cannot
  // be a line and which has nowhere else to appear when it is row 0.
  //
  // Nothing below reads a money column to decide whether the client owes
  // anything. That question is answered by the attention rows, which use the
  // shared predicates; a pass that re-derived it from `payment_status` alone
  // would be a second, looser money predicate on a money surface.
  const pass: {
    state: State; label: string; hero: string; sub?: string;
    meta: { label: string; value: string; accent?: boolean }[];
  } = (() => {
    const proName = contractor?.first_name || "Your pro";
    const money = (v: any) => "$" + Number(v ?? 0).toLocaleString("en-CA", { maximumFractionDigits: 0 });

    // 1. Something is on the client. The pass now OWNS the top attention row
    //    outright — hero, sentence and button — and the card below renders
    //    `attnRows.slice(1)`.
    //
    //    ⚠️ It used to render `attnRows[0].hero` here AND the same row again as
    //    the first <Row> of the attention card, with `title={a.hero}` — the
    //    identical string, twice, about 200px apart, which is the "a lot of
    //    repeating information" the owner reported on 2026-12-19. The old
    //    arrangement also left the pass stating a problem with the button to
    //    fix it somewhere further down the page.
    //
    //    ⚠️ THE LABEL IS `clientTurn`, NOT `attnRows.length > 0` (2026-12-19).
    //    A row existing says there is something worth hoisting; it does NOT say
    //    whose court the ball is in. "Waiting on your pro's service agreement"
    //    and "your pro went quiet" are both rows, and neither is the client's
    //    turn. Branch 1 used to hardcode YOUR TURN for all of them, which is the
    //    other half of the 2026-12-19 report — the band was wrong in both
    //    directions at once, saying OUT TO PROS over a pile of estimates and
    //    YOUR TURN over a thing only the pro could act on.
    //
    //    `sub` takes the row's `detail`, which only the failed-release family
    //    sets. Every other row's `hero` is self-sufficient by construction (the
    //    balance figure and the suggested time were moved INTO their heroes in
    //    this same edit), so the band is label + one line everywhere except the
    //    one case whose explanation genuinely cannot compress.
    if (attnRows.length > 0) {
      const meta: { label: string; value: string; accent?: boolean }[] = [];
      // YOUR PRO only when the label is YOUR TURN (2026-12-20). On the waiting
      // half of this branch the label is already "WAITING ON <PRO>", so the
      // strip would be printing the same name a second time 40px below it.
      if (contractor && clientTurn) meta.push({ label: "YOUR PRO", value: proName });
      if (activeJob?.amount) meta.push({ label: "JOB TOTAL", value: money(activeJob.amount), accent: true });
      return {
        state: clientTurn ? ("turn" as State) : ("wait" as State),
        label: clientTurn ? "YOUR TURN" : (contractor ? "WAITING ON " + proName.toUpperCase() : "WAITING ON PROS"),
        hero: attnRows[0].hero,
        sub: attnRows[0].detail,
        meta,
      };
    }

    // 2. No request at all. This is a brand-new client, so the pass carries the
    //    only instruction on the screen and no meta strip — three empty
    //    label/value pairs reads as broken, not as calm.
    //
    //    The instruction FOLDED INTO the hero rather than being deleted with the
    //    other `sub` lines: this is the one branch where the band is the only
    //    thing on the page that says what to do next, so losing it would leave a
    //    new client with an empty screen and a full stop.
    if (!activeReq) {
      return {
        state: "ok" as State,
        label: "NOTHING OPEN",
        hero: "Post a request and pros in your area will send you estimates.",
        meta: [],
      };
    }

    // 3. Settled. `released` is checked as well as `completed` because the
    //    money moving is the last thing that happens, and a job sitting at
    //    released is done from the client's point of view whatever the status
    //    column says.
    if (activeJob && (activeJob.status === "completed" || activeJob.payment_status === "released")) {
      const meta: { label: string; value: string; accent?: boolean }[] = [];
      if (contractor) meta.push({ label: "YOUR PRO", value: proName });
      if (activeJob.amount) meta.push({ label: "PAID", value: money(activeJob.amount) });
      return {
        state: "ok" as State,
        label: "ALL DONE",
        hero: "This one's wrapped up — nothing outstanding.",
        meta,
      };
    }

    // 4. Booked. `scheduled_at` is the field name (NOT `visit_at`), and
    //    `formatWhen` degrades to "the agreed time" rather than throwing or
    //    printing "Invalid Date" at a client.
    if (activeJob && activeJob.scheduled_at) {
      // ⚠️ YOUR PRO AND ARRIVING ARE BOTH GONE (2026-12-20), and the comment
      // below is what gave it away: it already admitted "the meta strip repeats
      // the time under ARRIVING" and left it there. On this branch the label
      // reads WAITING ON <PRO> and the hero reads "<Pro> is coming <when>." —
      // so a strip carrying YOUR PRO: <Pro> and ARRIVING: <when> was the pro's
      // name three times and the time twice, inside 150px. What it keeps is the
      // one fact neither line states, which is the figure.
      const meta: { label: string; value: string; accent?: boolean }[] = [];
      if (activeJob.amount) meta.push({ label: "AGREED", value: money(activeJob.amount) });
      // BOOKED IN was a fourth word for "waiting", and the client had to work
      // out from the phrasing that it meant nothing was on them. The hero
      // already names the pro and the time, so the label's only remaining job
      // is whose court the ball is in.
      return {
        state: "wait" as State,
        label: "WAITING ON " + proName.toUpperCase(),
        hero: proName + " is coming " + formatWhen(activeJob.scheduled_at) + ".",
        meta,
      };
    }

    // 5. A pro is picked but nothing is scheduled — the ball is in their court.
    //    YOUR PRO dropped here for the same reason as branch 4: the label says
    //    WAITING ON <PRO> and the hero opens with the same name.
    if (activeJob) {
      const meta: { label: string; value: string; accent?: boolean }[] = [];
      if (activeJob.amount) meta.push({ label: "QUOTED", value: money(activeJob.amount) });
      return {
        state: "wait" as State,
        label: "WAITING ON " + proName.toUpperCase(),
        hero: proName + " is sorting out the details — we'll tell you when there's something for you to do.",
        meta,
      };
    }

    // 6. Out to pros, no estimates in yet. (With estimates in, the `bids`
    //    attention row fires and branch 1 has already returned.)
    const meta: { label: string; value: string; accent?: boolean }[] = [
      { label: "POSTED", value: activeReq.service_needed ?? "Request" },
    ];
    if (clientBids.length > 0) meta.push({ label: "ESTIMATES", value: String(clientBids.length) });
    // OUT TO PROS is the exact label the owner quoted back on 2026-12-19, and the
    // complaint was that it appeared when it was HIS turn — fixed by branch 1
    // reading `clientTurn`. It goes anyway, because "out to pros" describes what
    // the platform did rather than who is holding things up; WAITING ON PROS is
    // the same fact in the vocabulary the other five branches now share.
    return {
      state: "wait" as State,
      label: "WAITING ON PROS",
      hero: "Your request is out to local pros — estimates usually land within a day.",
      meta,
    };
  })();

  // ⚠️ The page's own `<style>{".ffdash button{…}"}</style>` block is GONE
  // (2026-11-08), and deleting it FIXED a live defect rather than just removing
  // a duplicate. uiStyles.ts carries the same four button rules scoped as
  // `.ffdash button:not(.ffu-btn)`; this page's copy was unscoped, and
  // `.ffdash button` (0,0,1,1) outranks `.ffu-btn` (0,0,1,0) — so every button
  // already ported onto the <Button> primitive was having its
  // `--ff-ease-spring` release overridden back to `.16s var(--ff-ease-out)` by
  // the page it was mounted on. The @keyframes and the .ff-pulse rule were
  // straight duplicates (an @keyframes is document-global). Do not copy any of
  // it back: the press lives in ONE place now, which is what makes
  // "byte-identical across the three dashboards" structural instead of an
  // obligation someone has to keep remembering.

  // The earned-tab counts, resolved ONCE. Both navs read them, so the phone and
  // the desktop cannot disagree about whether this client has a History tab.
  // The two failure flags ride along so the count and the "we couldn't tell"
  // answer are resolved in the same object — a separate test at the call site is
  // how the phone and the desktop would start disagreeing.
  const navCounts: NavCounts = {
    pros: pros.length,
    plans: plans.length,
    past: requests.filter(r => r.status === "completed" || r.status === "cancelled").length,
    prosFailed,
    plansFailed,
  };
  const navItems = visibleNav(navCounts);

  // ONE handler for an attention row's button. The pass renders row 0 and the
  // card renders the rest, so without this there would be two copies of "what
  // does pressing an attention row do" — and the pass's copy would be the one
  // nobody remembers to update, because it looks like part of the header.
  const runAttn = (a: (typeof attnRows)[number]) => {
    setActiveTab("requests");
    if (!a.ownsScroll) window.scrollTo({ top: 0, behavior: "smooth" });
    a.onClick?.();
  };
  return (
    <DashShell>
      {toast && (
        <div onClick={() => setToast(null)} className="ff-toast-in" style={{ position:"fixed", left:"50%", bottom:"calc(1.5rem + max(var(--ff-fsb-h, 0px) + var(--ff-botnav-h, 0px), env(safe-area-inset-bottom, 0px)))", transform:"translateX(-50%)", zIndex:9999, maxWidth:"90vw", padding:".8rem 1.1rem", borderRadius:"12px", cursor:"pointer", fontFamily:"'DM Sans',sans-serif", fontSize:".9rem", lineHeight:1.45, color:"#fff", background: toast.kind==="ok" ? "#1c6b39" : "#8a2020", border:"1px solid " + (toast.kind==="ok" ? "rgba(var(--ff-success-rgb), .55)" : "rgba(var(--ff-danger-rgb), .55)"), boxShadow:"0 10px 34px rgba(0,0,0,.4)" }}>{toast.text}</div>
      )}

      {/* Clears the fixed TopNav. The height is MEASURED and published by
          TopNav on :root; the hardcoded 3.75rem that used to be here was one
          of three disagreeing constants and went stale the moment the nav's
          breakpoint or the user's text size moved it. */}
      <div style={{ height: "var(--ff-topnav-h)" }} />
      <div style={{ display:"flex", alignItems:"flex-start" as const }}>
        {/* ⚠️ On a phone the sidebar is NOT rendered at all — the bottom bar at
            the end of this shell replaces it, and with it the ☰ menu button the
            owner asked to be rid of. The sidebar itself is untouched because
            the contractor and admin dashboards share it; changing its narrow
            behaviour would have moved their chrome too, in a ship that names
            only the client. */}
        {!narrow && (
          <DashboardSidebar
            items={navItems.map(it => (it.key === "messages" && msgUnread > 0 ? { ...it, badge: msgUnread } : it))}
            active={activeTab}
            onSelect={(k) => setActiveTab(k as ClientTab)}
            title="Dashboard"
          />
        )}
        <div style={{ flex:1, minWidth:0 }}>

      {/* THE PASS. This replaced a "Welcome, <name> / Here's what's happening
          with your requests" header that answered nothing — a client with a
          balance due and a client with nothing to do read the identical
          sentence. The pass answers "is this on me or on them" before anything
          scrolls, and everything inside it is STATE, not navigation; the sheets
          below carry the actions.

          It is navy in BOTH themes (Pass's `forceNavy` default, via
          .ff-on-dark .ff-anchor). If the owner decides it should follow light
          mode, that is `forceNavy={false}` and nothing else — every colour
          inside resolves through tokens. Don't hard-code a hex in here and take
          that switch away.

          The inner wrapper exists only to carry the outer radius + lift and to
          clip the pass's own corners; it holds no colour of its own.

          ── Why there are TWO wrappers (2026-12-19) ─────────────────────────
          The outer one matches `.ffd-col` — same `max-width: 45.5rem`, same
          `margin: 0 auto`, same `clamp(1rem, 4vw, 1.5rem)` side padding. It
          used to be a flat `margin: 0 var(--ff-s4)`, so on a desktop the pass
          ran nearly edge-to-edge while every sheet under it sat in a centred
          45.5rem column: two different page widths stacked, which is half of
          what the owner reported as "cluttered on desktop". If `.ffd-col`'s
          width in uiStyles.ts ever moves, THIS HAS TO MOVE WITH IT — the two
          numbers are a pair and nothing checks them against each other.

          ⚠️ It also carries NO bottom margin, deliberately. It used to end in
          `var(--ff-s5)`, which stacked on top of `.ffd-col`'s own top padding
          for 36–44px of dead air between the pass and the first request — the
          "too much space between seeing the jobs they posted and the top".
          The column's padding is the whole gap now; don't re-add a margin
          here, add it there if it is ever genuinely too tight. */}
      {/* ⚠️ THE REQUESTS TAB ONLY — `=== "requests"`, NOT `!== "messages"`
          (2026-12-19). The pass IS the Requests tab's header: a state line about
          the active request, a hero sentence about it, the job switcher between
          requests, and the "+ NEW" chip. Every one of those four is a statement
          about the request list, so on any tab that is not the request list it
          is a header belonging to somewhere else.

          It was first gated away from Messages alone, on the reasoning that a
          native inbox is the list and nothing else. That was the right call and
          the wrong SHAPE of condition: a blacklist of one left the band on
          Account, My Pros, Recurring and History too, and the owner caught it on
          Account — "the account tab still holds the top box that we recently
          changed, that should stay in the requests tab." Someone who opened
          Account to change their phone number was being told YOUR TURN about a
          job, above a switcher for requests that tab does not show. **Gate
          chrome to where it belongs, never away from where it obviously
          doesn't** — the second form silently adopts every tab added later.

          This hides CHROME on other tabs, which is not the thing the hide-until-
          needed rule forbids: it forbids hiding a TAB, or a control, when a read
          failed. Nothing here is unreachable — Requests is one tap away in the
          bottom bar and still carries every one of these controls. The JSX stays
          mounted in the tree either way, so the `check_mounts.py` needles on
          <Pass> and <JobSwitcher> still match. */}
      {activeTab === "requests" && (
      <div style={{ maxWidth:"45.5rem", margin:"0 auto", padding:"0 clamp(1rem, 4vw, 1.5rem)", boxSizing:"border-box" as const }}>
      <div id={REQ_SWITCH_ANCHOR} style={{ borderRadius:"var(--ff-r4)", overflow:"hidden", boxShadow:"var(--ff-lift-3)", scrollMarginTop:"5.5rem" }}>
        <Pass>
          {/* ⚠️ THERE IS NO <PassTop> HERE ANY MORE (2026-12-19), and its two
              occupants went in opposite directions.

              The greeting ("HI, KARAN") was the top row of the band and bought
              nothing: the TopNav above it already carries the account, so the
              name was the third piece of repeated chrome in 60px of screen,
              and the row cost a whole `var(--ff-s5)` of margin above the one
              thing the client came to see — their list of requests.

              The Rewind star came off this row by owner instruction, moved to
              the Account tab, and was then removed from the client dashboard
              altogether a few hours later. It is a year-in-review of finished
              jobs — the most occasional control there was — and it was sitting
              in the most valuable row of the screen. See the Account tab below
              for the write-up; there is no `rewindOpen` state on this page any
              more, no mount for it, and as of the same day no component either.

              If a future standalone/mobile pass needs a header row back, the
              component is still there — import PassTop and give it a `lead`. */}

          {/* The owner reported this hole directly: "there is no way to access
              other jobs if a client has posted more than one job." The page
              rendered one request and offered no route to the rest.

              `alwaysShow` is MANDATORY here, not a preference — JobSwitcher
              returns null below two jobs, and the "+ NEW" chip is now the only
              "+ New Request" affordance on the screen. Drop it and a client
              with one request cannot post a second.

              Only the ACTIVE chip can honestly read "turn": attnRows is derived
              for the active request alone, and client_requests carries no
              bid-count column, so there is nothing to read for the others. A
              false "turn" dot would teach the client to ignore the dot, which
              costs more than the missing one.

              ⚠️ AND IT READS `clientTurn`, NOT `attnRows.length` (2026-12-19).
              A row existing is not the client's turn — "waiting on your pro's
              agreement" is a row. Both copies of this chip and the band share
              the one predicate, so a dot can never read "turn" over a band that
              says WAITING ON. */}
          <JobSwitcher
            alwaysShow
            jobs={openReqs.map(r => ({
              id: r.id,
              label: r.service_needed ?? "Request",
              state: (r.id === activeReq?.id && clientTurn) ? "turn" as const : "wait" as const,
            }))}
            activeId={activeReq?.id}
            onSelect={selectRequest}
            onNew={() => setLocation("/client-onboarding")}
          />

          {/* `pulse` is reserved for "turn". A pulsing dot on a state the client
              cannot act on is an alarm with no off switch. main.tsx flattens it
              under prefers-reduced-motion, so there's no per-component rule. */}
          <StateLine state={pass.state} pulse={pass.state === "turn"}>{pass.label}</StateLine>
          <Hero>{pass.hero}</Hero>
          {pass.sub && <HeroSub>{pass.sub}</HeroSub>}

          {/* THE TOP ATTENTION ROW'S BUTTON, hoisted out of the card below.
              The pass used to state the problem and leave the control for it
              somewhere further down the page; the rule in CLAUDE.md is that an
              attention button lands on the control it names, and the shortest
              version of that is the button sitting with the sentence.

              `runAttn` is shared with the card — do not inline the handler.

              The dismiss stays for an FYI row: row 0 is the one a client is
              most likely to want gone, and if the only X lived in the card then
              hoisting the row here would have made it permanent by accident.

              ⚠️ IT IS GONE FOR A `turn` ROW (2026-12-19), because `attnRows`
              now ignores a turn row's dismissal outright — rendering the X
              would be a control that visibly does nothing, which is worse than
              no control. You cannot wave away "the balance is due".

              Yes, the "turn" StateLine above is also orange. They are a label
              and a control, separated by the hero and the sentence, and the
              alternative — dropping StateLine on this one branch — would break
              the state grammar the three dashboards share. Revisit if the band
              reads loud, but revisit it in StateLine, for all three. */}
          {attnRows.length > 0 && (
            <div style={{ display:"flex", alignItems:"center", gap:"var(--ff-s2)", flexWrap:"wrap" as const, marginTop:"var(--ff-s4)" }}>
              <Button variant="primary" onClick={() => runAttn(attnRows[0])}>{attnRows[0].cta}</Button>
              {!attnRows[0].turn && (
                <DismissX
                  onClick={() => hide(attnRowKey(attnRows[0].key), PERMANENT_ATTN.has(attnRows[0].key))}
                  label={PERMANENT_ATTN.has(attnRows[0].key) ? "Don't show this again" : "Hide for now"}
                  title={PERMANENT_ATTN.has(attnRows[0].key) ? "Don't show this again" : "Hide for now"}
                />
              )}
              {attnRows.length > 1 && (
                <span style={{ fontFamily:"'DM Sans',sans-serif", fontSize:".82rem", color:"rgba(var(--ff-muted), .75)" }}>
                  {(attnRows.length - 1) + " more below"}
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
      </div>
      )}

      <DashContent className={tabAnim}>
        {(() => {
          // GATED TO THE REQUESTS TAB (2026-12-20). This banner used to render
          // above every tab, including the Account tab it points AT — so a
          // client who followed it arrived at the profile form with the same
          // banner still sitting over it telling them to go there. It also
          // appeared over Messages and History, which cannot fix a phone
          // number. Same reasoning as the state band: a prompt about getting
          // started belongs on the tab you start from.
          //
          // Spelled as a positive test, per the gate rule — a `!==` gate adopts
          // every tab added later into showing the banner.
          const onRequestsTab = activeTab === "requests";
          if (!onRequestsTab) return null;
          // Keys, not sentences: the dismissal is stored against WHAT is missing,
          // so it survives a copy change and — more importantly — returns on its
          // own if the gaps later change. Same idiom as the contractor's
          // `profile_nudge:<sorted gap keys>`.
          const gaps: string[] = [];
          const missing: string[] = [];
          if (!profile?.first_name || !profile?.last_name) { gaps.push("name"); missing.push("your name"); }
          if (!profile?.phone) { gaps.push("phone"); missing.push("phone number"); }
          if (missing.length === 0) return null;
          const key = "profile_banner:client:" + gaps.slice().sort().join(",");
          if (dismissed.has(key)) return null;
          return (
            <div style={{ margin:"0 0 1.25rem", padding:"1rem 1.1rem", borderRadius:"12px", background:"rgba(var(--ff-accent-rgb), .1)", border:"1px solid rgba(var(--ff-accent-rgb), .45)", display:"flex", flexWrap:"wrap" as const, alignItems:"center", gap:".75rem", justifyContent:"space-between" }}>
              <div style={{ flex:"1 1 260px" }}>
                <div style={{ display:"flex", alignItems:"center", gap:".4rem", fontSize:".85rem", fontWeight:600, color:"var(--ff-c10)", marginBottom:".3rem" }}>
                  <Ic name="alert-triangle" size={14} />Complete your profile
                </div>
                <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.5 }}>
                  Add {missing.join(" and ")} so your pros can reach you.
                </div>
              </div>
              <div style={{ display:"flex", alignItems:"center", gap:".5rem", flexShrink:0 }}>
                <button style={{ ...s.primaryBtn, whiteSpace:"nowrap" as const }} onClick={() => { setActiveTab("profile"); window.scrollTo({ top:0, behavior:"smooth" }); }}>
                  Complete profile
                </button>
                <DismissX onClick={() => hide(key, true)} label="Don't show this again" title="Don't show this again" />
              </div>
            </div>
          );
        })()}

        {/* Stripe sends the client straight back here. Until this existed the four
            checkout functions redirected to `/client`, which is not a route, so
            every paying client landed on the marketing homepage with no
            confirmation that their money had arrived. */}
        {payReturn === "success" && (
          <div style={{ margin:"0 0 1.25rem", padding:"1rem 1.1rem", borderRadius:"12px", background:"rgba(var(--ff-success-rgb), .1)", border:"1px solid rgba(var(--ff-success-rgb), .45)", display:"flex", alignItems:"flex-start", gap:".6rem" }}>
            <Ic name="check" size={16} color="var(--ff-success)" style={{ marginTop:2, flexShrink:0 }} />
            <div style={{ flex:"1 1 auto", minWidth:0 }}>
              <div style={{ fontSize:".88rem", fontWeight:700, color:"var(--ff-success)", marginBottom: "var(--ff-s1)" }}>Payment received</div>
              <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.5 }}>
                Your money is <strong>held safely</strong> and only released to your contractor once you confirm the work is done. It can take a few seconds to show below.
              </div>
            </div>
            <button onClick={() => setPayReturn(null)} aria-label="Dismiss" style={{ background:"none", border:"none", color:"rgb(var(--ff-muted))", fontSize:"1.2rem", lineHeight:1, cursor:"pointer", padding:"0 .2rem" }}>&times;</button>
          </div>
        )}
        {payReturn === "cancelled" && (
          <div style={{ margin:"0 0 1.25rem", padding:"1rem 1.1rem", borderRadius:"12px", background:"rgba(var(--ff-accent-rgb), .1)", border:"1px solid rgba(var(--ff-accent-rgb), .45)", display:"flex", alignItems:"flex-start", gap:".6rem" }}>
            <Ic name="alert-triangle" size={16} color="var(--ff-c10)" style={{ marginTop:2, flexShrink:0 }} />
            <div style={{ flex:"1 1 auto", minWidth:0 }}>
              <div style={{ fontSize:".88rem", fontWeight:700, color:"var(--ff-c10)", marginBottom: "var(--ff-s1)" }}>Payment not completed</div>
              <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.5 }}>
                You weren't charged. Your job is still here — use the payment button on it whenever you're ready.
              </div>
            </div>
            <button onClick={() => setPayReturn(null)} aria-label="Dismiss" style={{ background:"none", border:"none", color:"rgb(var(--ff-muted))", fontSize:"1.2rem", lineHeight:1, cursor:"pointer", padding:"0 .2rem" }}>&times;</button>
          </div>
        )}

        {/* A failed read is not an empty result. The last-known job stays on
            screen behind this rather than the whole payment surface vanishing. */}
        {jobLoadFailed && (
          <div style={{ margin:"0 0 1.25rem", padding:"1rem 1.1rem", borderRadius:"12px", background:"rgba(var(--ff-danger-rgb), .08)", border:"1px solid rgba(var(--ff-danger-rgb), .4)", display:"flex", alignItems:"flex-start", gap:".6rem" }}>
            <Ic name="alert-triangle" size={16} color="var(--ff-danger)" style={{ marginTop:2, flexShrink:0 }} />
            <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .85)", lineHeight:1.5 }}>
              <strong style={{ color:"var(--ff-text)" }}>We couldn't load the latest on this job.</strong> What you see below may be out of date — please refresh. Nothing has changed with your job or your money.
            </div>
          </div>
        )}

        {/* Same rule as above, for the bid read. Without this a flaky read of
            the estimates was indistinguishable from "nobody has bid yet", and
            the client had no reason to refresh and no way to pick. */}
        {bidsFailed && (
          <div style={{ margin:"0 0 1.25rem", padding:"1rem 1.1rem", borderRadius:"12px", background:"rgba(var(--ff-danger-rgb), .08)", border:"1px solid rgba(var(--ff-danger-rgb), .4)", display:"flex", alignItems:"flex-start", gap:".6rem" }}>
            <Ic name="alert-triangle" size={16} color="var(--ff-danger)" style={{ marginTop:2, flexShrink:0 }} />
            <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .85)", lineHeight:1.5 }}>
              <strong style={{ color:"var(--ff-text)" }}>We couldn't load your estimates just now.</strong> This isn't the same as having none — please refresh. If any pros have quoted your request, they'll appear here.
            </div>
          </div>
        )}

        {/* Needs your attention. The LIST is built above the return (`attnRows`)
            so this card and the pass can never disagree about whether anything
            is on the client. <AttentionCard> caps the render at `max` and
            returns null when the list is empty, so there is no length check
            here.

            Each row is DELIBERATELY not interactive as a whole. A <button>
            cannot contain a <button>, and two things in the trailing slot have
            to stay: the worded CTA and the dismiss ×. The wording is
            load-bearing on a money surface — "Pay balance" and "Review & sign"
            say what is about to happen, which a bare chevron does not.

            ⚠️ `.slice(1)` — ROW 0 IS RENDERED BY THE PASS, not here (2026-12-19).
            This used to map the whole list while the pass published
            `attnRows[0].hero` as its own headline, so the top row appeared
            twice, word for word, a couple of hundred pixels apart. `max` came
            down from 3 to 2 at the same time so the client still sees three
            things in total — the pass's one plus two here — rather than four.
            If you ever un-hoist the pass's button, both numbers change back
            together or the count silently shifts.

            ⚠️ AND THE REQUESTS TAB ONLY, for the same reason the pass is
            (2026-12-19) — KEEP THE TWO CONDITIONS IDENTICAL. These rows are
            `attnRows` and so is the pass's headline; row 0 is up there and rows
            1–2 are here, so a tab that shows one without the other publishes a
            decapitated list. On Messages the top of a native inbox is the first
            conversation, and one of these rows is literally "you have unread
            messages", which above the list of them is a sentence arguing with
            itself. On Account, My Pros, Recurring and History it is job state on
            a screen about something else. Nothing is lost — the Requests tab is
            one tap away in the bottom bar, and the unread count still rides the
            Messages tab itself. The <AttentionCard> element stays in the tree,
            so its needle in tools/check_mounts.py still matches. */}
        {activeTab === "requests" && (
        <AttentionCard max={2}>
          {attnRows.slice(1).map(a => {
            const forever = PERMANENT_ATTN.has(a.key);
            return (
              <Row
                key={a.key}
                icon={a.icon}
                tone={a.tone}
                title={a.hero}
                sub={a.text}
                right={
                  <>
                    <Button variant="primary" onClick={() => runAttn(a)}>
                      {a.cta}
                    </Button>
                    {/* No X on a `turn` row — attnRows ignores their dismissal,
                        so the control would do visibly nothing. Same rule as the
                        band above; keep the two in step. */}
                    {!a.turn && (
                      <DismissX
                        onClick={() => hide(attnRowKey(a.key), forever)}
                        label={forever ? "Don't show this again" : "Hide for now"}
                        title={forever ? "Don't show this again" : "Hide until next time you open the dashboard"}
                      />
                    )}
                  </>
                }
              />
            );
          })}
        </AttentionCard>
        )}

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

        {/* Account = the old Profile and Settings tabs in one place. They were two
            sidebar entries rendering 5 and 3 lines of JSX respectively, which is
            two decisions asked of someone who just wants to change their phone
            number. Both keys still resolve here so existing deep links work. */}
        {(activeTab === "profile" || activeTab === "settings") && (
          <>
            <ProfileBar role="client" />

            {/* ⚠️ MY REWIND IS GONE FROM THE CLIENT DASHBOARD (2026-12-19), and
                the reason is worth keeping because the thing that killed it was
                a MOUNTING bug that a redesign would have papered over.

                It moved here off the pass earlier the same day. The owner then
                reported: "my rewind just fades out most of the page and u have
                to scroll all the way down to see the rewind, it should pop to
                that area, honestly might as well remove it and save it for a
                year end review we send out near new years."

                That first sentence is a real defect — the overlay was full-bleed
                with its own scrim, and opening it from a row
                part-way down a long Account tab left the page scrolled where it
                was, so the scrim dimmed everything and the content sat below the
                fold. Fixing it would have been a scroll-lock and a scroll-to-
                top. We are not fixing it, because the owner's second sentence
                answers a better question: a year-in-review is a once-a-year
                thing, and a once-a-year thing does not earn a permanent row on
                a dashboard somebody opens to deal with a leaking tap. **It
                becomes an email near New Year's instead** — a channel that
                arrives when it is relevant and costs nothing the other 51 weeks.
                That is the hide-until-needed rule taken to its conclusion: the
                most honest form of "only when they need it" is sometimes not a
                hidden control but no control.

                ⚠️ This paragraph said the component SURVIVED because the
                contractor dashboard still mounted it. That was true for a few
                hours. The owner then said: "take the rewind off of all
                dashboards and only keep it as a email and share token when
                someone has passed a certain threshold of jobs." That removed the
                last mount, and the component was deleted in the same ship —
                unreachable from src/main.tsx is the test, not whether a comment
                vouches for it. **What the email build inherits is the two RPCs,
                not the component**: `get_client_rewind` / `get_contractor_rewind`
                are live with no UI reader at all now, and the 1080×1350 canvas
                share card is recoverable from git history. The threshold, the
                send trigger and whether the share link is public are three
                decisions the owner still owes — see docs/open-queued.md. */}

            <SettingsPanel role="client" />
          </>
        )}

        {/* ⚠️ THE TAB IS SHOWN WHEN THE READ FAILED, AND THIS IS WHY (2026-12-19).
            `visibleNav` keeps My Pros in the nav on `prosFailed`, so the tab
            exists; without the branch below it would open onto the empty state,
            which tells a client with eight saved pros that they have none. A
            wrong fact stated confidently is worse than the hidden tab it
            replaced. <DeadEnd> keeps its default retry, because a dropped read
            is exactly the case a refresh clears. */}
        {activeTab === "pros" && (prosFailed
          ? <DeadEnd msg="We couldn't load your saved pros just now." />
          : <ClientProsTab pros={pros} toggleFav={toggleFav} rehire={rehire} />)}

        {/* The referral card used to live here. It moved to Settings on
            2026-09-01 (`src/components/ReferralCard.tsx`), because this tab is
            where a client acts on a job already in flight — pick a pro, sign,
            pay, confirm — and a permanent promotion was competing with rows
            that gate money. The ask now happens in two places instead of one
            constant one: Settings, where somebody has come looking for their
            code, and the completion prompt after a finished job, where the
            favour is asked immediately after one was delivered.

            `referral` state stays in this file — `requestReferralShare` needs
            the code and its status to decide whether that prompt may fire at
            all, and a retired code must never be offered for sharing. */}

        {/* Same shape as My Pros above, and the stakes are higher here: a
            recurring plan is money on a schedule, so "you have no plans" said
            wrongly is a client who stops expecting a charge they are still
            going to get. */}
        {activeTab === "recurring" && (plansFailed
          ? <DeadEnd msg="We couldn't load your recurring plans just now." />
          : <ClientRecurringTab plans={plans} busyPlan={busyPlan} prepayPlan={prepayPlan} togglePlan={togglePlan} />)}

        {activeTab === "requests" && (
        <>
            {/* "Your open requests" now sits at the TOP of the tab, above the
                estimates block, because it is the control that decides what
                everything below it is about. It used to sit under the estimates
                and the rebook strip, so a client with three live requests had to
                scroll past one request's bids to discover they could switch to
                another — and the Current Request card underneath would then be
                describing a request they hadn't chosen.

                ⚠️ GATED AT >3, NOT >1, SINCE THE PASS LANDED. The pass carries a
                <JobSwitcher> rail over every open request, so between two and
                three requests this card is a SECOND chip rail saying the same
                thing 400px further down — which is the "page reads as a pile"
                problem the redesign exists to fix. What this card still has that
                the rail does not is SEARCH, and search only earns its space past
                three requests (it already gated itself at >3 internally). So the
                card now appears exactly when its one unique affordance does.

                Don't relax this back to >1 without deleting the rail, and don't
                move REQ_SWITCH_ANCHOR back onto it: `selectRequest` scrolls to
                that id, the id now lives on the pass, and the pass renders on
                every branch this card does not. */}
            {openReqs.length > 3 && (() => {
              const tokens = searchTokens(search);
              const hits = openReqs.filter(r => matchesSearch(tokens, reqSearchFields(r)));
              return (
                /* The chips are the SAME <JobSwitcher> the pass renders, just
                   fed the search hits instead of every open request. That is
                   deliberate: two rails that look different imply they do
                   different things, and these do exactly one thing — switch
                   the active request. Reusing the component also retires the
                   last `STATUS_META[...].color` read on the page; the chip
                   used to paint a 12px status glyph in a literal hex, which
                   was both a brand-token violation and, at 12px, a smudge.

                   `onNew` is omitted on purpose. The pass's rail carries the
                   only "+ NEW" on the page, and a second one 400px down is
                   how you end up with two routes into onboarding that drift.

                   Only the ACTIVE chip can honestly read "turn": `attnRows`
                   is derived for the active request alone, so a dot on any
                   other chip would be a guess, and a dot that lies teaches
                   the client to stop reading dots. */
                <Group label={"Your open requests"} action={<span style={{ opacity:.7 }}>{openReqs.length}</span>} style={{ ...anchorPad }}>
                  {openReqs.length > 3 && (
                    <DashSearch
                      value={search}
                      onChange={setSearch}
                      placeholder="Search your requests"
                      resultText={hits.length + " of " + openReqs.length + " shown"}
                    />
                  )}
                  {hits.length === 0 ? (
                    <Sheet style={{ padding:"var(--ff-s4)" }}>
                      <p style={{ fontSize:".85rem", color:"rgba(var(--ff-muted), .55)", margin:0 }}>No open request matches that.</p>
                    </Sheet>
                  ) : (
                    <JobSwitcher
                      alwaysShow
                      jobs={hits.map(r => ({
                        id: r.id,
                        label: r.service_needed ?? "Request",
                        // Same `clientTurn` predicate as the rail copy above and
                        // the band. Two copies of this chip exist; both read the
                        // one answer, never a fresh inline test.
                        state: (r.id === activeReq?.id && clientTurn) ? "turn" as const : "wait" as const,
                      }))}
                      activeId={activeReq?.id}
                      onSelect={selectRequest}
                    />
                  )}
                </Group>
              );
            })()}

            {/* THE point of this page. Hoisted out of the Current Request card on
                2026-08-28 — it used to sit BELOW the metadata grid, the job
                description, the photo panel and a status badge, so a client who
                had just been emailed "you have 3 estimates" landed on a screen
                whose first 600px was a read-only copy of the form they had already
                filled in. Choosing a pro is the only thing on this page that moves
                the job forward, so it goes first.

                Keeps {...anchor("ffc-bids")} and anchorPad: the "See bids"
                attention row still calls focusAnchor("ffc-bids"), and so does the
                deep link from the bid email. */}
            {activeReq && activeReq.status === "pending" && clientBids.length > 0 && (
              <div {...anchor("ffc-bids")} style={{ ...anchorPad, marginBottom:"1.25rem", padding:"1.25rem", borderRadius:"12px", background:"rgba(var(--ff-accent-rgb), .06)", border:"1px solid rgba(var(--ff-accent-rgb), .2)" }}>
                {/* ⚠️ A HEADING AND NOTHING ELSE (2026-12-19). Three things came
                    off this block, and all three were still on the screen a
                    few hundred pixels above it:

                    — the "N estimates" count chip. The pass's hero IS the
                      count ("3 pros have sent you an estimate."), so this was
                      the same number twice, and the cards below are literally
                      countable. The old note here explained why it was a bare
                      count rather than "N of 5"; that reasoning now has
                      nothing to apply to, which is the point.
                    — "For <service>." The card below is now titled with the
                      service name, and the switcher rail above is a chip of
                      it. Three namings of one job.
                    — "nothing is charged until you approve their price and
                      sign the agreement." MOVED, not deleted — it is the
                      bids attention row's `text` now, so it is said once, at
                      the top, where the client is actually looking.

                    The heading itself stays: bid cards need a section label,
                    and "Your estimates" is the only thing on this block that
                    isn't said anywhere else. */}
                <div style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.35rem", letterSpacing:".03em", lineHeight:1.1, color:"var(--ff-text)", marginBottom:"var(--ff-s2)" }}>Your estimates</div>
                {Object.keys(bidMatch).length > 0 && (
                  <div style={{ fontSize:".72rem", color:"rgba(var(--ff-muted), .55)", marginBottom:".6rem", display:"flex", alignItems:"center", gap:".35rem" }}>
                    <Ic name="sparkles" size={12} color="var(--ff-c10)" />Ranked by match quality — rating, jobs done, response speed and area fit.
                  </div>
                )}
                {[...clientBids].sort((a, b) => (Number(bidMatch[b.contractor_id]?.score ?? -1)) - (Number(bidMatch[a.contractor_id]?.score ?? -1)) || (Number(a.amount ?? Infinity)) - (Number(b.amount ?? Infinity))).map((b, bi) => (
                  <div key={b.id} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", gap:".5rem", padding:".6rem .7rem", marginBottom:".5rem", background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", borderRadius:"8px", flexWrap:"wrap" as const }}>
                    {/* Who you'd be letting into your home. Falls back to initials
                        rather than a broken image when the pro hasn't added a photo. */}
                    <div style={{ width:44, height:44, borderRadius:"50%", overflow:"hidden", flex:"0 0 auto", alignSelf:"flex-start",
                      background:"rgba(var(--ff-accent-rgb), .14)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .1)",
                      display:"flex", alignItems:"center", justifyContent:"center" }}>
                      {bidPhoto[b.contractor_id]
                        ? <FadeImg src={bidPhoto[b.contractor_id]} alt="" style={{ width:"100%", height:"100%", objectFit:"cover" as const }} />
                        : <span style={{ fontSize:".85rem", fontWeight:700, color:"var(--ff-c10)" }}>
                            {(bidNames[b.contractor_id] ?? "Contractor").split(/\s+/).map((w: string) => w[0] ?? "").join("").slice(0,2).toUpperCase()}
                          </span>}
                    </div>
                    <div style={{ flex:"1 1 160px", minWidth:0 }}>
                      <div style={{ fontSize:".88rem", color:"var(--ff-text)", display:"flex", alignItems:"center", gap: "var(--ff-s2)", flexWrap:"wrap" as const }}>
                        {/* A walkthrough bid has no b.amount, so without the range fallback the
                            headline showed a name and no number at all — nothing to compare. */}
                        {bidNames[b.contractor_id] ?? "Contractor"}{b.amount != null
                          ? " — $" + b.amount
                          : (b.price_low != null && b.price_high != null ? " — $" + b.price_low + "–$" + b.price_high : "")}
                        {bi === 0 && clientBids.length > 1 && bidMatch[b.contractor_id] != null && (
                          <span style={{ padding:".14rem .5rem", borderRadius:"999px", fontSize:".66rem", fontWeight:700, background:"rgba(var(--ff-accent-rgb), .14)", border:"1px solid rgba(var(--ff-accent-rgb), .4)", color:"var(--ff-c10)" }}>Best match</span>
                        )}
                        {/* How this pro's prices sit against the category average. Price only — quality is the star rating. */}
                        <PriceGrade grade={bidGrade[b.contractor_id] as Grade} kind="pro" size="sm" />
                      </div>
                      {(() => { const m = bidMatch[b.contractor_id]; if (!m) return null;
                        const bits: string[] = [];
                        if (m.rating != null && Number(m.rating_count) > 0) bits.push("\u2b50 " + Number(m.rating).toFixed(1) + "/10 (" + m.rating_count + ")");
                        if (Number(m.total_jobs) > 0) bits.push(m.total_jobs + " job" + (Number(m.total_jobs) === 1 ? "" : "s") + " done");
                        if (m.area_match) bits.push("works your area");
                        if (!bits.length) return null;
                        return <div style={{ fontSize:".72rem", color:"rgba(var(--ff-muted), .6)", marginTop: "var(--ff-s1)" }}>{bits.join(" \u00b7 ")}</div>;
                      })()}
                      {/* ⚠️ THE "USUALLY RESPONDS IN …" BADGE IS GONE (2026-12-19,
                          owner instruction). It was a fourth line of small print
                          on a card that already carries a price grade, a match
                          line and the verified marks, and it answered a question
                          nobody asked at the moment of picking.

                          Its whole data path went with it: the `bidResp` state
                          and the `contractor_response_stats` RPC round-trip in
                          the bid-load effect, which is one fewer network call
                          per request opened. RANKING IS UNAFFECTED —
                          `get_match_scores` already factors response speed
                          server-side, so "Ranked by match quality — rating, jobs
                          done, response speed and area fit" is still true.

                          ⚠️ `ContractorEarningsTab.tsx` still tells contractors
                          "clients see a 'usually responds in' badge on your
                          bids". That wording is now stale and needs a pass on
                          the contractor side — it was left alone here because
                          this ship names the client dashboard only. */}
                      <VerifiedMarks flags={bidVerif[b.contractor_id]} size="sm" style={{ marginTop:".3rem" }} />
                      {b.walkthrough_requested && (
                        <div style={{ display:"inline-flex", alignItems:"center", gap:".35rem", padding:".22rem .55rem", borderRadius:"99px", background:"rgba(var(--ff-accent-rgb), .14)", color:"var(--ff-c10)", fontSize:".72rem", fontWeight:700, marginTop:".3rem" }}>
                          <Ic name="search" size={11} />Wants a free walkthrough first
                        </div>
                      )}
                      {b.walkthrough_requested && (
                        <div style={{ fontSize:".76rem", color:"rgba(var(--ff-muted), .65)", marginTop: "var(--ff-s1)", lineHeight:1.45 }}>
                          This pro prefers to see the space before giving a firm price{b.price_low != null && b.price_high != null ? " — ballpark $" + b.price_low + "–$" + b.price_high : ""}. If you choose them, they'll propose a quick free visit, then send your estimate.
                        </div>
                      )}
                      {b.message && <div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .65)", marginTop:".15rem" }}>{b.message}</div>}
                      {!b.walkthrough_requested && <QuoteBreakdownView row={b} assumptionsKey="assumptions" />}
                    </div>
                    {/* Ask before you commit. Every pro on this list can be
                        messaged privately — they can only reply, never cold-call.

                        ── Why this is one full-width ROW and not a column ─────
                        It was `flexDirection: "column"` in a `flex: 0 0 auto`
                        track, so the three buttons stacked at three different
                        intrinsic widths ("Choose" / "Ask a question" / "Pass"),
                        inside a column only as wide as the longest of them,
                        beside a text block that had already wrapped. The result
                        is the ragged dead space the owner reported on
                        2026-12-19: a tall empty gutter on the right on a phone
                        and a short stubby one on a desktop.

                        `flex: 1 1 100%` makes it wrap onto its OWN line of the
                        card's existing `flexWrap`, where "Choose" can grow into
                        the width instead of leaving it empty. Reading order
                        ends on the right, so the destructive action is last.

                        Every label is `nowrap` on purpose: at 380px the three
                        of them plus the gaps come to roughly 290px, which fits,
                        but a shrink-to-fit "Ask a question" would break mid-word
                        and reflow the row while the client is reading it. */}
                    <div style={{ display:"flex", alignItems:"center", gap:"var(--ff-s2)", flex:"1 1 100%", marginTop:"var(--ff-s1)" }}>
                      <button
                        style={{ ...s.primaryBtn, background:"var(--ff-success)", color:"var(--ff-bg)", padding:".55rem 1rem", flex:"1 1 auto", whiteSpace:"nowrap" as const }}
                        disabled={busyPick === b.id}
                        onClick={() => pickBid(b.id)}
                      >
                        {busyPick === b.id ? "…" : "Choose"}
                      </button>
                      <button
                        style={{ ...s.btn, padding:".55rem .85rem", fontSize:".78rem", position:"relative" as const, flex:"0 1 auto", whiteSpace:"nowrap" as const }}
                        onClick={() => setBidChat({ requestId: activeReq.id, contractorId: b.contractor_id, name: bidNames[b.contractor_id] ?? "Contractor", title: activeReq.service_needed })}
                      >
                        <Ic name="message-square" size={12} style={{ marginRight:4 }} />Ask a question
                        {unreadBadge(bid.unreadFor(activeReq.id, b.contractor_id))}
                      </button>
                      {/* Passing is final for this pro and is remembered — a later
                          re-open never brings a passed-on estimate back. Owner
                          instruction 2026-12-19: the word reads RED, because it
                          is the one irreversible button on the card and it was
                          previously the quietest thing on it. The red is the ink
                          only — a filled danger button here would outweigh
                          "Choose", which is the action we actually want. */}
                      <button
                        style={{ ...s.btn, padding:".55rem .85rem", fontSize:".78rem", color:"var(--ff-danger)", flex:"0 0 auto", whiteSpace:"nowrap" as const }}
                        disabled={busyDecline === b.id}
                        onClick={() => declineBid(b.id)}
                      >
                        {busyDecline === b.id ? "…" : "Pass"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* The "Book a pro you've used before" strip used to live here. It
                moved to NewRequest on 2026-09-01: this tab is where a client
                comes to act on a job already in flight — pick a pro, sign, pay,
                confirm — and a promo to start ANOTHER job was competing with
                those. The rebook offer belongs at the moment somebody is
                actually starting a new request, which is exactly where it now
                sits. The full list, favourites and last-service detail were and
                still are on the My Pros tab, so nothing is unreachable. */}
            {requests.length === 0 ? (
              <div style={{ textAlign:"center", padding:"3rem 2rem" }}>
                <div style={{ marginBottom:"1rem" }}><Ic name="home" size={44} color="var(--ff-c10)" /></div>
                <h2 style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.5rem", letterSpacing:".03em", lineHeight:1.1, marginBottom:".5rem" }}>What needs fixing?</h2>
                <p style={{ color:"rgba(var(--ff-muted), .5)", marginBottom:"1.25rem", maxWidth:"380px", marginLeft:"auto", marginRight:"auto", lineHeight:1.55 }}>Describe the job, get free estimates from vetted Calgary pros, and pick the one you like. Your payment is held securely until the work is done.</p>
                <button style={s.primaryBtn} onClick={() => setLocation("/client-onboarding")}>Post your first request →</button>
                <div style={{ marginTop:"1rem", fontSize:".78rem", color:"rgba(var(--ff-muted), .45)" }}>Popular: handyman visits · plumbing · electrical · furnace tune-ups</div>
              </div>
            ) : (
              <>
                {activeReq && (() => {
                  /* Collapsed ONLY while there are estimates to choose between. When
                     the request is still waiting on bids this is the whole page, so
                     it stays open and the toggle never appears. */
                  const bidsOnScreen = activeReq.status === "pending" && clientBids.length > 0;
                  const showReqDetail = reqDetailOpen || !bidsOnScreen;
                  return (
                  <DashCard>
                    <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", gap:".75rem", flexWrap:"wrap" as const, marginBottom: showReqDetail ? undefined : ".25rem" }}>
                      <div style={{ display:"flex", alignItems:"center", gap:".6rem", flexWrap:"wrap" as const, minWidth:0 }}>
                        {/* ⚠️ THIS CARD IS TITLED WITH THE JOB, NOT WITH THE WORDS
                            "CURRENT REQUEST" (2026-12-19).
                            Owner: "there shouldnt be any repeat information".

                            "Current Request" told the client nothing — the whole
                            tab is about the current request, and the switcher
                            rail at the top of the page already marks which one
                            is active. Meanwhile the service name was printed
                            FOUR times on one screen: the rail chip, the
                            estimates block's "For <service>", this card's
                            collapsed recap line, and the Service cell of the
                            metadata grid. Titling the card with the service
                            retires three of those four at once — the recap line
                            and the grid cell below have both dropped it, and
                            the estimates block has dropped its copy too.

                            ⚠️ THE STATUS PILL IS GONE WITH IT, and that was the
                            worse repeat of the two. It rendered
                            STATUS_META[status].label — "Awaiting estimates",
                            "Matched" — while the pass band at the top of the
                            same page renders <StateLine> for the same fact in
                            a different vocabulary ("YOUR TURN", "OUT TO PROS",
                            "BOOKED IN"). Two names for one state, 300px apart,
                            is not redundancy the client reads past; it is the
                            thing that makes them wonder which one is true.
                            StateLine is the survivor because it is written as a
                            state, it carries the pulse for "your turn", and it
                            is the grammar all three dashboards share.

                            `STATUS_META` and `Pill` left this file's imports in
                            the same edit — noUnusedLocals makes that mandatory.
                            ClientHistoryTab still uses both, where a Pill per
                            row IS the only status on screen.

                            Still `.ffd-cardtitle` applied directly rather than
                            DashCard's `title` prop: the prop renders the caption
                            as the card's own first block, and this has to sit
                            inside the flex row that holds the Message chip. The
                            class's margin-bottom is wrong for a flex child, so
                            that one declaration is overridden inline and the
                            other four still come from the shared rule. */}
                        <div className="ffd-cardtitle" style={{ marginBottom: 0, minWidth: 0, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" as const }}>
                          {activeReq.service_needed ?? "Your request"}
                        </div>
                      </div>
                      <div style={{ display:"flex", alignItems:"center", gap:".75rem", flexShrink:0 }}>
                        {/* ── THE MESSAGE ENTRY FOR THIS REQUEST (2026-12-19) ──
                            Owner: "remove messages button and keep it along side
                            each request."

                            It used to exist ONLY at the bottom of the Your
                            Contractor card, which on a phone sits below the
                            timeline, the contract panel, the payment block and
                            the photo grid — so reaching your own pro meant
                            scrolling past every financial control on the screen.
                            That copy is GONE; this is the one copy, and it sits
                            in the request header because the header is the one
                            part of the card that is on screen when the card is.

                            It reads `unreadFor` / `markConvRead` / `chatReadOnly`
                            — the same three the old button read — so moving it
                            changed the position and nothing else. `viewer:
                            "client"` stays explicit: the contractor-only payout
                            lock must never leak to this side, because a client is
                            never punished for their pro's Stripe setup.

                            Bid stage has no entry here ON PURPOSE. A client holds
                            one thread PER BIDDER, so there is no single "the
                            conversation" to open until somebody is hired — those
                            live on the bid cards, one per pro, next to the number
                            they are about. */}
                        {activeJob && contractor && (
                          <button
                            onClick={() => { setChatJob(activeJob); if (unreadFor(activeJob.id) > 0) void markConvRead(activeJob.id); }}
                            aria-label={chatReadOnly(activeJob, CHAT_AS_CLIENT) ? "View chat" : "Message " + (contractor.first_name ?? "your pro")}
                            style={{ ...s.btn, position:"relative" as const, padding:".4rem .7rem", fontSize:".78rem", color:"var(--ff-text)", borderColor:"rgba(var(--ff-accent-rgb), .35)", background:"rgba(var(--ff-accent-rgb), .12)", display:"inline-flex", alignItems:"center", gap:"var(--ff-s1)", whiteSpace:"nowrap" as const }}
                          >
                            <Ic name="message-square" size={13} />
                            {chatReadOnly(activeJob, CHAT_AS_CLIENT) ? "Chat" : "Message"}
                            {unreadBadge(unreadFor(activeJob.id))}
                          </button>
                        )}
                        {activeJob?.id && <div style={{ fontSize:".72rem", fontFamily:"monospace", color:"var(--ff-c10)" }} title="Quote this Job ID when filing a claim">{jobCode(activeJob.id)}</div>}
                        {bidsOnScreen && (
                          <button
                            onClick={() => setReqDetailOpen(v => !v)}
                            aria-expanded={reqDetailOpen}
                            style={{ background:"none", border:"none", color:"var(--ff-c10)", fontFamily:"inherit", fontSize:".8rem", fontWeight:600, cursor:"pointer", padding:0, display:"inline-flex", alignItems:"center", gap:".3rem" }}
                          >
                            {reqDetailOpen ? "Hide details" : "Details"}
                            <Ic name={reqDetailOpen ? "chevron-up" : "chevron-down"} size={13} color="var(--ff-c10)" />
                          </button>
                        )}
                      </div>
                    </div>
                    {/* One-line recap so the collapsed card still says WHICH request
                        this is — the sidebar chips only appear past one open request.
                        ⚠️ THE SERVICE NAME CAME OFF THIS LINE (2026-12-19): the card
                        title directly above now IS the service name, so printing it
                        again here put the same two words twice in 40 vertical pixels.
                        What's left is the part the title can't carry — where and when
                        — and the whole line hides when neither is known rather than
                        rendering a bare separator. */}
                    {!showReqDetail && Boolean(activeReq.location || activeReq.preferred_schedule) && (
                      <div style={{ fontSize:".84rem", color:"rgba(var(--ff-muted), .6)", lineHeight:1.5, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" as const }}>
                        {[activeReq.location, activeReq.preferred_schedule].filter(Boolean).join(" · ")}
                      </div>
                    )}
                    {showReqDetail && (<>
                    {/* No Service cell. It was the fourth printing of the service
                        name on one screen (rail chip, estimates block, recap line,
                        here); the card title is the one that survives, because it
                        is the one the client is already reading to tell two open
                        requests apart. Three cells in a two-column grid is a
                        deliberate ragged last row, not an oversight. */}
                    <div style={{ display:"grid", gridTemplateColumns:"repeat(2, minmax(0, 1fr))", gap:".75rem 1.5rem", margin:"1rem 0 1.25rem" }}>
                      {[["Location", activeReq.location], ["Schedule", activeReq.preferred_schedule], ["Submitted", new Date(activeReq.created_at).toLocaleDateString()]].map(([l,v]) => (
                        <div key={l}>
                          <div style={{ fontSize:".7rem", textTransform:"uppercase" as const, letterSpacing:".1em", color:"rgba(var(--ff-muted), .4)" }}>{l}</div>
                          <div style={{ fontSize:".9rem", color:"var(--ff-text)", marginTop:".1rem", wordBreak:"break-word" as const }}>{v}</div>
                        </div>
                      ))}
                    </div>
                    <div style={{ background:"rgba(var(--ff-fg), .03)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .06)", borderRadius:"8px", padding:"1rem", marginBottom:"1rem" }}>
                      <div style={{ fontSize:".7rem", textTransform:"uppercase" as const, letterSpacing:".1em", color:"rgba(var(--ff-muted), .4)", marginBottom:".4rem" }}>Job Description</div>
                      {/* Same tidy + clamp the contractor sees on the feed, so
                          the client is reading exactly what the pros price off. */}
                      <JobDescription text={activeReq.job_description} size=".88rem" color="rgba(var(--ff-muted), .75)" lines={5} />
                    </div>
                    <RequestPhotoQuote requestId={activeReq.id} photoPath={activeReq.photo_path} estimatedQuote={activeReq.estimated_quote} quoteNotes={activeReq.quote_notes} canUpload highlight={pulseAnchor === PHOTO_ANCHOR} />
                    </>)}

                    {activeJob && (activeJob.client_approved_at || activeJob.status === "scheduled" || activeJob.status === "in_progress" || activeJob.status === "pending_confirmation" || activeJob.status === "completed") && (
                      /* The caption and the panel moved INTO JobTimeline on
                         2026-10-30. They were duplicated here and in
                         ContractorDashboard byte-for-byte, which is two copies
                         of a thing that has to look the same on both sides of
                         the same job. Don't re-wrap this. */
                      <JobTimeline job={activeJob} />
                    )}

                    {/* Every job needs a service agreement signed by both sides before
                        any money moves, so this sits above the payment block. */}
                    {activeJob && (
                      <ContractPanel role="client" job={activeJob} onUpdated={refreshContractGate} highlight={pulseAnchor === CONTRACT_ANCHOR} />
                    )}

                    {activeJob && activeJob.is_milestone && (
                      <MilestonePanel role="client" job={activeJob} contractBlocked={contractBlocked} />
                    )}

                    {activeJob && activeJob.payment_status === "disputed" && (
                      <div style={{ marginTop:"1rem", padding:"1rem", borderRadius:"12px", background:"rgba(251,191,36,.08)", border:"1px solid rgba(251,191,36,.35)" }}>
                        <div style={{ fontSize:".9rem", fontWeight:600, color:"var(--ff-warn)", marginBottom:".4rem" }}><Ic name="alert-triangle" size={14} style={{ marginRight:5 }} />Claim filed — under review</div>
                        <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.55 }}>Your payment is <strong>frozen and protected</strong> while our team reviews your claim. The contractor has a few days to respond, then we'll decide. Nothing has been released to them in the meantime. We'll email you as soon as it's resolved.</div>
                      </div>
                    )}

                    {activeJob && activeJob.payment_status !== "disputed" && (
                      <div style={{ marginTop:"1rem", padding:"1rem", borderRadius:"12px", background:"rgba(var(--ff-accent-rgb), .06)", border:"1px solid rgba(var(--ff-accent-rgb), .2)" }}>
                        {/* THE PENDING PRICE CHANGE. Rebuilt 2026-11-07. The old version
                            compressed the whole thing into one line -- "Current: $X ->
                            New: $Y" plus a parenthetical delta -- and showed NO
                            recalculated service fee, NO new total and NO new balance
                            owed. So the client was asked to approve a charge whose size
                            the screen never stated. Every number here now comes from
                            `priceChangeMath`, which is the SAME module the `price_change`
                            email renders from, so the inbox and the dashboard cannot
                            disagree about what approving costs.

                            The "what this means" box has FOUR branches because
                            `adjust-payment` genuinely behaves four ways, and guessing
                            wrong about which one applies is the dispute this panel exists
                            to prevent:
                              - increase on a FULLY funded job -> Stripe Checkout for the
                                difference, NOW (the `mode:"topup"` redirect);
                              - increase on a part-funded (deposit-paid) job -> nothing is
                                collected now, the END balance rises instead;
                              - reduction -> the excess is refunded across the charges;
                              - no change -> a re-itemisation at the same total. */}
                        {activeJob.price_change_pending && (() => {
                          const pc = priceChangeMath(activeJob, feeRate, waivedForJob === activeJob.id);
                          const pcReason = activeJob.price_change_pending.reason;
                          if (!pc) return null;
                          const paidInFull = jobFullyFunded(activeJob);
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
                          return (
                            <div {...anchor("ffc-price")} style={{ ...anchorPad, marginBottom:"1.25rem", padding:"1.15rem 1.15rem 1.25rem", borderRadius:"14px", background:"rgba(251,191,36,.07)", border:"1px solid rgba(251,191,36,.35)" }}>
                              <div style={{ display:"flex", alignItems:"flex-start", gap:".6rem" }}>
                                <Ic name="alert-triangle" size={16} color="var(--ff-warn)" style={{ marginTop:3, flexShrink:0 }} />
                                <div>
                                  <div style={{ fontSize:"1rem", fontWeight:700, color:"var(--ff-text)", lineHeight:1.3 }}>
                                    {pc.isIncrease ? "Your pro proposed a higher price" : pc.isReduction ? "Your pro proposed a lower price" : "Your pro updated the price breakdown"}
                                  </div>
                                  <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .7)", lineHeight:1.55, marginTop: "var(--ff-s1)" }}>
                                    Nothing is charged at the new price until you approve it.
                                  </div>
                                </div>
                              </div>

                              {pcReason && (
                                <div style={{ margin:"1.1rem 0 0", padding:".8rem .9rem", borderRadius:"10px", background:"rgba(var(--ff-accent-rgb), .06)", borderLeft:"3px solid var(--ff-c10)" }}>
                                  <div style={{ fontSize:".7rem", textTransform:"uppercase" as const, letterSpacing:".09em", fontWeight:700, color:"rgba(var(--ff-muted), .55)", marginBottom:".4rem" }}>Their reason</div>
                                  <div style={{ fontSize:".86rem", color:"var(--ff-text)", lineHeight:1.6 }}>{"\u201c" + pcReason + "\u201d"}</div>
                                </div>
                              )}

                              <div style={{ marginTop:"1.1rem", padding:".4rem .95rem .65rem", borderRadius:"12px", background:"rgba(var(--ff-fg), .035)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .09)" }}>
                                {pcRow("Price you agreed to", pcMoney(pc.oldPrice))}
                                {(pc.isIncrease || pc.isReduction) && pcRow(
                                  pc.isIncrease ? "Increase" : "Reduction",
                                  (pc.isIncrease ? "+" : "\u2212") + pcMoney(Math.abs(pc.delta)),
                                  { color: pc.isIncrease ? "var(--ff-c10)" : "var(--ff-success)" },
                                )}
                                {pcRow("New job price", pcMoney(pc.newPrice))}
                                {pc.rate > 0
                                  ? pcRow("Service fee (" + pcRateLabel(pc.rate) + " of the job price)", pcMoney(pc.newFee))
                                  : pcRow("Service fee", "Waived", { color:"var(--ff-success)" })}
                                {pcRow("New total", pcMoney(pc.newTotal), { strong:true, color:"var(--ff-c10)", top:true })}
                              </div>

                              <div style={{ marginTop:"1.1rem", padding:".9rem 1rem", borderRadius:"12px", background:"rgba(var(--ff-fg), .035)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .09)" }}>
                                <div style={{ fontSize:".72rem", textTransform:"uppercase" as const, letterSpacing:".09em", fontWeight:700, color:"rgba(var(--ff-muted), .55)", marginBottom:".55rem" }}>
                                  <Ic name="dollar" size={13} style={{ marginRight:5 }} />What this means for your payment
                                </div>
                                <div style={{ fontSize:".86rem", color:"rgba(var(--ff-muted), .85)", lineHeight:1.7 }}>
                                  {pc.isIncrease && paidInFull && (<>
                                    You have paid <strong style={{ color:"var(--ff-text)" }}>{pcMoney(pc.funded)}</strong>, which covers this job in full.
                                    Approving takes you to a secure checkout for the <strong style={{ color:"var(--ff-text)" }}>{pcMoney(pc.balanceOwed)}</strong> difference.
                                    What you have already paid is not re-collected and not recalculated.
                                  </>)}
                                  {pc.isIncrease && !paidInFull && (<>
                                    You have paid <strong style={{ color:"var(--ff-text)" }}>{pcMoney(pc.funded)}</strong> so far, and that is not
                                    re-collected or recalculated. <strong style={{ color:"var(--ff-text)" }}>Nothing is charged right now.</strong>{" "}
                                    Approving raises what is due once the work is finished to <strong style={{ color:"var(--ff-text)" }}>{pcMoney(pc.balanceOwed)}</strong>.
                                  </>)}
                                  {pc.isReduction && (<>
                                    You have paid <strong style={{ color:"var(--ff-text)" }}>{pcMoney(pc.funded)}</strong>.{" "}
                                    {pc.funded - pc.newTotal > 0.005
                                      ? <>Approving refunds <strong style={{ color:"var(--ff-success)" }}>{pcMoney(pc.funded - pc.newTotal)}</strong> to the card you paid with, usually within 5&ndash;10 business days.</>
                                      : <>Approving lowers what is due once the work is finished to <strong style={{ color:"var(--ff-text)" }}>{pcMoney(pc.balanceOwed)}</strong>.</>}
                                  </>)}
                                  {!pc.isIncrease && !pc.isReduction && (<>
                                    The total does not change &mdash; your pro has only re-itemised how the price breaks down.
                                    You have paid <strong style={{ color:"var(--ff-text)" }}>{pcMoney(pc.funded)}</strong>, leaving <strong style={{ color:"var(--ff-text)" }}>{pcMoney(pc.balanceOwed)}</strong> due at the end.
                                  </>)}
                                </div>
                                {activeJob.price_change_pending.subject === true && (
                                  <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .7)", lineHeight:1.6, marginTop: "var(--ff-s3)", paddingTop: "var(--ff-s3)", borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .09)" }}>
                                    Your pro marked this as subject to a closer look on site, so it could still move once they are into the work.
                                  </div>
                                )}
                              </div>

                              <div style={{ display:"flex", gap:".65rem", flexWrap:"wrap" as const, marginTop:"1.2rem" }}>
                                <button style={s.primaryBtn} disabled={busyReq} onClick={approvePriceChange}>
                                  {busyReq ? "\u2026" : (pc.isIncrease && paidInFull ? "Approve & pay " + pcMoney(pc.balanceOwed) : pc.isIncrease ? "Approve the new price" : pc.isReduction ? "Approve the lower price" : "Approve the update")}
                                </button>
                                <button style={s.btn} disabled={busyReq} onClick={declinePriceChange}>Decline</button>
                              </div>
                              <div style={{ fontSize:".79rem", color:"rgba(var(--ff-muted), .6)", lineHeight:1.65, marginTop:".85rem" }}>
                                You do not have to accept it. Declining keeps the price you agreed to at <strong style={{ color:"rgba(var(--ff-muted), .85)" }}>{pcMoney(pc.oldPrice)}</strong>{" "}
                                &mdash; talk it through in the messages on this job first, so what you agree stays on the record.
                              </div>
                            </div>
                          );
                        })()}
                        {activeJob.status === "assigned" && activeJob.client_rescheduled_at && !activeJob.reschedule_accepted_at && (
                          <div>
                            <div style={{ fontSize:".9rem", fontWeight:600, marginBottom:".4rem" }}><Ic name="clock" size={14} style={{ marginRight:4 }} />Waiting for your pro to accept the new time</div>
                            <div style={{ fontSize:".85rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.5 }}>You asked to move this to {activeJob.scheduled_at ? new Date(activeJob.scheduled_at).toLocaleString() : "a new time"}. Your contractor will accept it or suggest another time for you to approve.</div>
                          </div>
                        )}
                        {activeJob.status === "assigned" && activeJob.schedule_proposed_at && !activeJob.client_approved_at && !(activeJob.client_rescheduled_at && !activeJob.reschedule_accepted_at) && (
                          <div {...anchor("ffc-sched")} style={anchorPad}>
                            {/* PRE-WORK PRICE HIKE. This is the OTHER branch of
                                `propose_price_change()`: on an unpaid job the new price is
                                applied immediately and `client_approved_at` is cleared, so
                                the old price survives only in `price_hike_from`. Same
                                `priceChangeMath` module as the held-job panel above -- the
                                two branches read different columns and that mapping lives
                                in ONE place, not here. Nothing has been charged at this
                                stage, so `funded` is 0 and there is no balance language.

                                It gained the same fee/total breakdown as the held panel on
                                2026-11-07 because it had the same hole: it stated the two
                                prices and the delta, and never the service fee the client
                                would actually be charged on top of the new price. */}
                            {activeJob.price_hike_from != null && Number(activeJob.amount ?? 0) > Number(activeJob.price_hike_from) + 0.005 && (() => {
                              const hk = priceChangeMath(activeJob, feeRate, waivedForJob === activeJob.id);
                              if (!hk) return null;
                              const hkRow = (labelText: string, value: string, opts?: { strong?: boolean; color?: string; top?: boolean }) => (
                                <div style={{
                                  display:"flex", justifyContent:"space-between", alignItems:"baseline", gap:"1rem",
                                  padding:".45rem 0",
                                  ...(opts?.top ? { marginTop:".3rem", paddingTop:".65rem", borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .14)" } : null),
                                }}>
                                  <span style={{ fontSize:".83rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.45 }}>{labelText}</span>
                                  <span style={{ fontSize: opts?.strong ? ".96rem" : ".87rem", fontWeight: opts?.strong ? 700 : 600, color: opts?.color ?? "var(--ff-text)", whiteSpace:"nowrap" as const }}>{value}</span>
                                </div>
                              );
                              return (
                                <div {...anchor("ffc-hike")} style={{ ...anchorPad, marginBottom:"1.5rem", padding:"1.15rem 1.15rem 1.25rem", borderRadius:"14px", background:"rgba(var(--ff-danger-rgb), .08)", border:"1px solid rgba(var(--ff-danger-rgb), .4)" }}>
                                  <div style={{ display:"flex", alignItems:"flex-start", gap:".6rem" }}>
                                    <Ic name="alert-triangle" size={16} color="var(--ff-danger)" style={{ marginTop:3, flexShrink:0 }} />
                                    <div>
                                      <div style={{ fontSize:"1rem", fontWeight:700, color:"var(--ff-danger)", lineHeight:1.3 }}>Your pro raised the price</div>
                                      <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.55, marginTop: "var(--ff-s1)" }}>
                                        This is more than the estimate you picked them on. Nothing has been charged.
                                      </div>
                                    </div>
                                  </div>

                                  {activeJob.price_hike_reason && (
                                    <div style={{ margin:"1.1rem 0 0", padding:".8rem .9rem", borderRadius:"10px", background:"rgba(var(--ff-danger-rgb), .07)", borderLeft:"3px solid var(--ff-danger)" }}>
                                      <div style={{ fontSize:".7rem", textTransform:"uppercase" as const, letterSpacing:".09em", fontWeight:700, color:"rgba(var(--ff-muted), .55)", marginBottom:".4rem" }}>Their reason</div>
                                      <div style={{ fontSize:".86rem", color:"var(--ff-text)", lineHeight:1.6 }}>{"“" + activeJob.price_hike_reason + "”"}</div>
                                    </div>
                                  )}

                                  <div style={{ marginTop:"1.1rem", padding:".4rem .95rem .65rem", borderRadius:"12px", background:"rgba(var(--ff-fg), .035)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .09)" }}>
                                    {hkRow("The estimate you picked", pcMoney(hk.oldPrice))}
                                    {hkRow("Increase", "+" + pcMoney(hk.delta), { color:"var(--ff-danger)" })}
                                    {hkRow("New job price", pcMoney(hk.newPrice))}
                                    {hk.rate > 0
                                      ? hkRow("Service fee (" + pcRateLabel(hk.rate) + " of the job price)", pcMoney(hk.newFee))
                                      : hkRow("Service fee", "Waived", { color:"var(--ff-success)" })}
                                    {hkRow("New total", pcMoney(hk.newTotal), { strong:true, color:"var(--ff-danger)", top:true })}
                                  </div>

                                  <div style={{ fontSize:".84rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.7, marginTop:"1.1rem" }}>
                                    You do not have to accept it. Approve the time and the new price below, or decline and let the other pros who bid
                                    win your job instead &mdash; you keep your request and their estimates, and you do not start over.
                                  </div>
                                  <div style={{ marginTop:"1.1rem" }}>
                                    <button style={{ ...s.primaryBtn, background:"var(--ff-danger)", color:"var(--ff-bg)" }} disabled={busyReq} onClick={declineReopen}>{busyReq ? "…" : "Decline & re-open to other pros"}</button>
                                  </div>
                                </div>
                              );
                            })()}
                            <div style={{ fontSize:".9rem", fontWeight:600, marginBottom:".4rem" }}>Your contractor proposed a time &amp; price</div>
                            <div style={{ fontSize:".85rem", color:"rgba(var(--ff-muted), .8)", marginBottom:".5rem" }}><Ic name="calendar" size={13} style={{ marginRight:4 }} />{activeJob.scheduled_at ? new Date(activeJob.scheduled_at).toLocaleString() : "—"}{activeJob.amount ? " · $" + activeJob.amount : ""}</div>
                            <QuoteBreakdownView row={activeJob} assumptionsKey="quote_assumptions" />
                            {Array.isArray(activeJob.quote_items) && activeJob.quote_items.length > 0 && (() => {
                              const baseAmt = Number(activeJob.amount ?? 0) - activeJob.quote_items.reduce((t: number, i: any) => t + (i.accepted ? Number(i.amount) || 0 : 0), 0);
                              const addonSum = selAddons.reduce((t, idx) => t + (Number(activeJob.quote_items[idx]?.amount) || 0), 0);
                              return (
                                <div style={{ margin:".6rem 0 .25rem", padding:".7rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-accent-rgb), .05)", border:"1px dashed rgba(var(--ff-accent-rgb), .35)" }}>
                                  <div style={{ fontSize:".72rem", textTransform:"uppercase" as const, letterSpacing:".08em", color:"rgba(var(--ff-muted), .55)", fontWeight:700, marginBottom: "var(--ff-s2)" }}>
                                    <Ic name="sparkles" size={12} color="var(--ff-c10)" style={{ marginRight:4 }} />Optional add-ons
                                  </div>
                                  <div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .65)", lineHeight:1.45, marginBottom:".5rem" }}>Your pro offered these extras. Tick any you'd like — they're added to the price. Totally optional.</div>
                                  {activeJob.quote_items.map((it: any, idx: number) => (
                                    <label key={idx} style={{ display:"flex", alignItems:"flex-start", gap:".55rem", padding:".35rem 0", cursor:"pointer" }}>
                                      <input type="checkbox" checked={selAddons.includes(idx)} onChange={() => setSelAddons(prev => prev.includes(idx) ? prev.filter(i => i !== idx) : [...prev, idx])} style={{ marginTop:"2px", cursor:"pointer", accentColor:"var(--ff-c10)" }} />
                                      <span style={{ flex:1, fontSize:".84rem", lineHeight:1.45, color:"var(--ff-text)" }}>{it.label}</span>
                                      <span style={{ fontSize:".84rem", fontWeight:600, color: selAddons.includes(idx) ? "var(--ff-c10)" : "rgba(var(--ff-muted), .7)" }}>{"+$" + Number(it.amount).toFixed(2)}</span>
                                    </label>
                                  ))}
                                  <div style={{ marginTop:".5rem", paddingTop:".5rem", borderTop:"1px solid rgba(var(--ff-accent-rgb), .2)", display:"flex", justifyContent:"space-between", fontSize:".88rem", fontWeight:700 }}>
                                    <span>Total if approved</span>
                                    <span style={{ color:"var(--ff-c10)" }}>{"$" + (Math.round((baseAmt + addonSum) * 100) / 100).toFixed(2)}</span>
                                  </div>
                                </div>
                              );
                            })()}
                            {activeJob.notes && /Price update:/.test(activeJob.notes) && (
                              <div style={{ fontSize:".8rem", color:"var(--ff-warn)", margin:".5rem 0 .75rem", lineHeight:1.45 }}>{activeJob.notes.split("\n").filter((l: string) => l.startsWith("Price update:")).pop()}</div>
                            )}
                            <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                              <button style={s.primaryBtn} disabled={busyReq} onClick={approveSchedule}>{busyReq ? "…" : "Approve & schedule"}</button>
                              <button style={s.btn} disabled={busyReq} onClick={requestReschedule}><Ic name="calendar" size={13} style={{ marginRight:4 }} />Request a different time</button>
                            </div>
                            {showResched && (
                              <div style={{ marginTop: "var(--ff-s3)", padding:".8rem .85rem", borderRadius:"10px", background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .1)" }}>
                                <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.5, marginBottom:".5rem" }}>Suggest a different day/time. Your contractor gets it as a message and proposes a new time.</div>
                                <textarea value={reschedNote} onChange={e => setReschedNote(e.target.value)} rows={3} placeholder="e.g. Any weekday after 4pm, or this Saturday morning" style={{ width:"100%", padding:".55rem .7rem", background:"rgba(var(--ff-fg), .06)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", borderRadius:"8px", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".85rem", boxSizing:"border-box" as const, resize:"vertical" as const, marginBottom:".55rem" }} />
                                <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                                  <button style={s.primaryBtn} disabled={busyReq || !reschedNote.trim()} onClick={submitReschedule}>{busyReq ? "…" : "Send suggestion"}</button>
                                  <button style={s.btn} disabled={busyReq} onClick={() => setShowResched(false)}>Cancel</button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                        {activeJob.status === "assigned" && activeJob.walkthrough_proposed_at && !activeJob.walkthrough_approved_at && (
                          <div {...anchor("ffc-walkthrough")} style={{ ...anchorPad, marginBottom: activeJob.schedule_proposed_at ? "1rem" : 0 }}>
                            <div style={{ fontSize:".9rem", fontWeight:600, marginBottom:".4rem" }}><Ic name="search" size={14} style={{ marginRight:5 }} />Your pro wants to do a quick walkthrough first</div>
                            <div style={{ fontSize:".85rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.5, marginBottom:".5rem" }}>
                              They'd like to see the space before giving you a firm price. Proposed visit: <strong style={{ color:"var(--ff-text)" }}>{activeJob.walkthrough_at ? new Date(activeJob.walkthrough_at).toLocaleString() : "—"}</strong>. The visit is free — nothing is charged. After it, they'll send your estimate to approve.
                            </div>
                            {activeJob.walkthrough_note && <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .7)", fontStyle:"italic" as const, marginBottom:".55rem" }}>&ldquo;{activeJob.walkthrough_note}&rdquo;</div>}
                            <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                              <button style={s.primaryBtn} disabled={busyReq} onClick={approveWalkthrough}>{busyReq ? "…" : "Confirm the visit"}</button>
                              <button style={s.btn} disabled={busyReq} onClick={declineWalkthrough}>That time doesn't work</button>
                            </div>
                          </div>
                        )}
                        {activeJob.status === "assigned" && activeJob.walkthrough_approved_at && !activeJob.walkthrough_done_at && (
                          <div style={{ fontSize:".85rem", color:"var(--ff-success)", lineHeight:1.5, marginBottom: activeJob.schedule_proposed_at ? "1rem" : 0 }}>
                            <Ic name="calendar" size={13} style={{ marginRight:4 }} />Walkthrough booked for {activeJob.walkthrough_at ? new Date(activeJob.walkthrough_at).toLocaleString() : "the agreed time"} — free visit, nothing charged. Your estimate comes after.
                          </div>
                        )}
                        {activeJob.status === "assigned" && activeJob.walkthrough_done_at && !activeJob.schedule_proposed_at && (
                          <div style={{ fontSize:".85rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.5 }}>
                            <Ic name="check-circle" size={14} style={{ marginRight:4 }} />Walkthrough done — your pro is putting your estimate together. You'll get a notification when it lands.
                          </div>
                        )}
                        {/* The slot was freed because the agreement wasn't signed and paid
                            before the visit. Nothing was cancelled — say so plainly, or a
                            client reads "waiting for a time" as their job falling apart. */}
                        {activeJob.status === "assigned" && activeJob.slot_released_at && !activeJob.schedule_proposed_at && (
                          <div style={{ marginBottom:".75rem", padding:".8rem .85rem", borderRadius:"10px", background:"rgba(251,191,36,.08)", border:"1px solid rgba(251,191,36,.35)" }}>
                            <div style={{ fontSize:".82rem", color:"var(--ff-text)", lineHeight:1.55 }}>
                              <Ic name="clock" size={13} color="var(--ff-warn)" style={{ marginRight:5 }} />
                              <strong>Your booked time was released.</strong>{activeJob.slot_released_from ? " " + new Date(activeJob.slot_released_from).toLocaleString() + " arrived without the service agreement being signed and paid, so we freed the slot rather than have your pro hold it." : " The service agreement wasn't signed and paid in time, so we freed the slot rather than have your pro hold it."} <strong>Nothing was cancelled</strong> — you still have the same contractor and the same price. They'll propose a new time, and you can approve it as usual. You haven't been charged anything.
                            </div>
                          </div>
                        )}
                        {activeJob.status === "assigned" && !activeJob.schedule_proposed_at && !activeJob.walkthrough_proposed_at && !activeJob.slot_released_at && (
                          <div id="ffc-repost" style={{ scrollMarginTop:"5.5rem" }}>
                            <div style={{ fontSize:".85rem", color:"rgba(var(--ff-muted), .75)" }}><Ic name="check-circle" size={14} style={{ marginRight:4 }} />Matched! Waiting for your contractor to propose a time and price.</div>
                            {/* Seven days with no time and no price means the match
                                didn't take. canRepost is the server's own answer
                                (job_repost_block); the "not yet" line below is computed
                                from the job's own date rather than by reading the
                                server's wording back, so the two can't disagree. */}
                            {canRepost ? (
                              <div style={{ marginTop: "var(--ff-s3)", padding:".8rem .85rem", borderRadius:"10px", background:"rgba(var(--ff-accent-rgb), .07)", border:"1px solid rgba(var(--ff-accent-rgb), .3)" }}>
                                <div style={{ fontSize:".82rem", color:"var(--ff-text)", lineHeight:1.55 }}>
                                  <strong>Heard nothing from your pro?</strong> It's been over a week since you chose them and there's still no time or price agreed. You can put your job back on the board as a fresh post and let other pros bid. Nothing has been charged.
                                </div>
                                <button style={{ ...s.btn, marginTop:".6rem", fontSize:".8rem", padding:".45rem .9rem" }} disabled={busyReq} onClick={repostJob}>
                                  <Ic name="refresh" size={13} style={{ marginRight:5 }} />{busyReq ? "Re-posting…" : "Re-post my job"}
                                </button>
                              </div>
                            ) : (activeJob.created_at && (Date.now() - new Date(activeJob.created_at).getTime()) < 7 * 86400000) ? (
                              <div style={{ marginTop:".5rem", fontSize:".76rem", color:"rgba(var(--ff-muted), .6)" }}>
                                If you still have no time or price by {new Date(new Date(activeJob.created_at).getTime() + 7 * 86400000).toLocaleDateString()}, you'll be able to re-post your job to other pros from here.
                              </div>
                            ) : null}
                          </div>
                        )}
                        {/* in_progress is the same screen as scheduled — the client still
                            needs the payment block, the photos and the timer. Without it
                            the card went blank the moment the pro tapped "Start work". */}
                        {(activeJob.status === "scheduled" || activeJob.status === "in_progress") && !activeJob.is_milestone && (
                          <>
                            {activeJob.status === "in_progress" ? (
                              <div style={{ fontSize:".85rem", color:"var(--ff-success)", marginBottom: (activeJob.payment_status === "held" || activeJob.payment_status === "released") ? 0 : ".75rem" }}><Ic name="check-circle" size={13} style={{ marginRight:4 }} />Your pro has started the work{activeJob.amount ? " · $" + activeJob.amount : ""}. You'll be asked to confirm once they're finished.</div>
                            ) : (
                              <div style={{ fontSize:".85rem", color:"var(--ff-success)", marginBottom: (activeJob.payment_status === "held" || activeJob.payment_status === "released") ? 0 : ".75rem" }}><Ic name="calendar" size={13} style={{ marginRight:4 }} />Scheduled for {activeJob.scheduled_at ? new Date(activeJob.scheduled_at).toLocaleString() : "the agreed time"}{activeJob.amount ? " · $" + activeJob.amount : ""}.</div>
                            )}
                            {activeJob.status === "scheduled" && (
                            <div style={{ margin:".25rem 0 .9rem", padding:".8rem .85rem", borderRadius:"10px", background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .1)" }}>
                              {/* Inside 24h on a signed job the time is fixed here — the pro
                                  has set the day aside. It is a lock, not a dead end: chat
                                  stays open and `chat_agree_time` still writes a new time
                                  when BOTH sides agree in the thread, so the notice points
                                  there rather than just refusing. */}
                              {visitLocked ? (
                                <div style={{ fontSize:".82rem", color:"var(--ff-text)", lineHeight:1.55 }}>
                                  <Ic name="clock" size={13} color="var(--ff-c10)" style={{ marginRight:4 }} />
                                  <strong>Your visit is less than 24 hours away.</strong> The time is locked in now — your pro has set the day aside for you. If something has come up, message them in the job chat and agree a new time together; it updates automatically once you both do.
                                </div>
                              ) : activeJob.client_confirmed_visit_at ? (
                                <div style={{ fontSize:".82rem", color:"var(--ff-success)", lineHeight:1.5 }}><Ic name="check-circle" size={13} style={{ marginRight:4 }} />You confirmed this visit. Need to change it? <button onClick={() => setShowChangeTime(v => !v)} style={{ background:"none", border:"none", color:"var(--ff-c10)", fontFamily:"inherit", fontSize:".82rem", cursor:"pointer", padding:0, textDecoration:"underline" }}>Change the time</button></div>
                              ) : (
                                <>
                                  <div style={{ fontSize:".82rem", color:"var(--ff-text)", lineHeight:1.5, marginBottom:".6rem" }}>Is this time still good? Confirm it, or pick a new day/time. Changes close 24 hours before the visit.</div>
                                  <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                                    <button style={{ ...s.btn, color:"var(--ff-success)", borderColor:"rgba(var(--ff-success-rgb), .4)", background:"rgba(var(--ff-success-rgb), .1)" }} disabled={busyReq} onClick={confirmVisit}>{busyReq ? "…" : "✓ Confirm this time"}</button>
                                    <button style={s.btn} disabled={busyReq} onClick={() => setShowChangeTime(v => !v)}><Ic name="calendar" size={13} style={{ marginRight:4 }} />Change the time</button>
                                  </div>
                                </>
                              )}
                              {/* `!visitLocked` as well, because the panel can be left open
                                  while the clock runs into the 24h window — without it the
                                  client keeps a Send button that the RPC will now refuse. */}
                              {showChangeTime && !visitLocked && (
                                <div style={{ marginTop: "var(--ff-s3)" }}>
                                  <div style={{ fontSize:".78rem", color:"var(--ff-warn)", lineHeight:1.5, marginBottom:".5rem" }}><Ic name="alert-triangle" size={12} style={{ marginRight:4 }} />Your pro already blocked off the current time. If you change it, they have to accept the new time and may decline if they're not free — they'll then suggest another time.</div>
                                  <input type="datetime-local" value={newVisitTime} onChange={e => setNewVisitTime(e.target.value)} style={{ width:"100%", padding:".55rem .7rem", background:"rgba(var(--ff-fg), .06)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", borderRadius:"8px", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".85rem", boxSizing:"border-box" as const, marginBottom:".55rem" }} />
                                  <button style={{ ...s.primaryBtn }} disabled={busyReq || !newVisitTime} onClick={changeVisitTime}>{busyReq ? "…" : "Send new time to my pro"}</button>
                                </div>
                              )}
                            </div>
                            )}
                            {Array.isArray(activeJob.quote_items) && activeJob.quote_items.some((i: any) => i.accepted) && (
                              <div style={{ margin:".25rem 0 .9rem", padding:".6rem .8rem", borderRadius:"10px", background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .1)", fontSize:".8rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.5 }}>
                                <Ic name="sparkles" size={12} color="var(--ff-c10)" style={{ marginRight:4 }} />Add-ons included: {activeJob.quote_items.filter((i: any) => i.accepted).map((i: any) => i.label + " (+$" + Number(i.amount).toFixed(2) + ")").join(", ")}
                              </div>
                            )}
                            <div style={{ display:"grid", gap:".6rem", margin:".25rem 0 .9rem" }}>
                              <JobTimer job={activeJob} role="client" />
                              <JobChecklist job={activeJob} role="client" />
                              <JobPhotos job={activeJob} role="client" />
                            </div>
                            {(activeJob.payment_status === "held" || activeJob.payment_status === "released") ? (
                              <>
                                {activeJob.payment_status === "held" && !jobFullyFunded(activeJob) ? (
                                  <div style={{ marginBottom: "var(--ff-s3)", padding:".8rem .85rem", borderRadius:"10px", background:"rgba(var(--ff-accent-rgb), .08)", border:"1px solid rgba(var(--ff-accent-rgb), .18)" }}>
                                    <div style={{ fontSize:".82rem", color:"var(--ff-success)", marginBottom:".4rem", lineHeight:1.5 }}><Ic name="check-circle" size={13} style={{ marginRight:4 }} />Deposit of ${jobFunded(activeJob).toFixed(2)} paid — your pro is booked in.</div>
                                    <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .8)", marginBottom:".6rem", lineHeight:1.5 }}>The remaining <strong>${jobBalance(activeJob).toFixed(2)}</strong> is due once the work is finished — you can pay it now or wait until then. It's <strong>held safely</strong> with your deposit, and everything is released to your contractor only after you confirm the job is done.</div>
                                    {autopayNote(activeJob, "once your pro marks the job complete")}
                                    {contractGateNote()}
                                    {!payBlockedByContract && (
                                      <button style={s.primaryBtn} disabled={busyBalance || contractBlocked || !!activeJob.price_change_pending} onClick={payBalance}>{busyBalance ? "Opening checkout…" : "Pay remaining $" + jobBalance(activeJob).toFixed(2)}</button>
                                    )}
                                  </div>
                                ) : (
                                  <div style={{ fontSize:".82rem", color:"var(--ff-success)", marginBottom:".6rem" }}><Ic name="check-circle" size={13} style={{ marginRight:4 }} />Payment secured — we'll release it to your contractor once you confirm the work is done.</div>
                                )}
                                <div style={{ display:"flex", gap:"var(--ff-s3)", flexWrap:"wrap" as const }}>
                                  <button style={s.btn} onClick={() => downloadReceipt(activeJob)}><Ic name="download" size={13} style={{ marginRight:4 }} />Invoice / receipt</button>
                                  {jobRefunded(activeJob) > 0 && (
                                    <button style={s.btn} onClick={() => openCreditNote(activeJob)}><Ic name="download" size={13} style={{ marginRight:4 }} />Credit note</button>
                                  )}
                                  {/* Gated on the CONFIRMATION, not on the payment state: a job
                                      can sit at payment_status 'released' the moment the client
                                      confirms, and this document's whole claim is that someone
                                      agreed the work was finished. `status === "completed"` is the
                                      second test because auto_confirm_stale_jobs() closes a job
                                      without stamping client_confirmed_at. */}
                                  {(activeJob.client_confirmed_at || activeJob.status === "completed") && (
                                    <button style={s.btn} disabled={certBusy} onClick={() => openCompletionCert(activeJob)}>
                                      <Ic name="check-circle" size={13} style={{ marginRight:4 }} />{certBusy ? "Preparing…" : "Completion certificate"}
                                    </button>
                                  )}
                                </div>
                              </>
                            ) : activeJob.payment_status === "refunded" ? (
                              /* A REFUNDED job used to fall straight through this
                                 test into the `activeJob.amount` branch below and
                                 render "Pay $X (held until you confirm)" — telling
                                 a client who had just been refunded to pay for the
                                 job again, with the invoice button unreachable from
                                 the one screen where they most need it. Nothing in
                                 this file read `payment_status === "refunded"` at
                                 all before 2026-11-17. */
                              <>
                                <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .8)", marginBottom:"var(--ff-s3)", lineHeight:1.5 }}>
                                  <Ic name="check-circle" size={13} style={{ marginRight:4 }} />{jobRefunded(activeJob) > 0
                                    ? "A refund of $" + jobRefunded(activeJob).toFixed(2) + " has been returned to the card you paid with. Nothing further is owed on this job — your bank can take another 5–10 business days to show it."
                                    : "This job has been refunded. Nothing further is owed. Your bank can take 5–10 business days to show it."}
                                </div>
                                <div style={{ display:"flex", gap:"var(--ff-s3)", flexWrap:"wrap" as const }}>
                                  <button style={s.btn} onClick={() => downloadReceipt(activeJob)}><Ic name="download" size={13} style={{ marginRight:4 }} />Invoice / receipt</button>
                                  {jobRefunded(activeJob) > 0 && (
                                    <button style={s.btn} onClick={() => openCreditNote(activeJob)}><Ic name="download" size={13} style={{ marginRight:4 }} />Credit note</button>
                                  )}
                                </div>
                              </>
                            ) : activeJob.amount ? (
                              <>
                                {activeJob.payment_status === "failed" && (
                                  <div style={{ fontSize:".82rem", color:"var(--ff-danger)", marginBottom:".6rem", lineHeight:1.5 }}><Ic name="alert-triangle" size={13} style={{ marginRight:4 }} />Your last payment didn't go through. No charge was made — please try again below.</div>
                                )}
                                {/* The button is deliberately NOT disabled while processing — a
                                    client who closed the Stripe tab would otherwise be stranded
                                    for two hours with no way to pay. */}
                                {activeJob.payment_status === "processing" && (
                                  <div style={{ fontSize:".82rem", color:"var(--ff-warn)", marginBottom:".6rem", lineHeight:1.5 }}><Ic name="alert-triangle" size={13} style={{ marginRight:4 }} />You have a checkout already open. If you've just paid, give it a moment and refresh. If you closed it without paying, start a new one below — <strong>don't pay in both</strong>.</div>
                                )}
                                {depositSplit(activeJob) ? (
                                  <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .75)", marginBottom:".6rem", lineHeight:1.5 }}>You only pay a <strong>{Math.round(jobDepositRate(activeJob) * 100)}% deposit</strong> now to book your pro — the rest is paid once the work is done. Both payments are <strong>held safely</strong> and only released to the contractor after you confirm. {feeText(activeJob)}</div>
                                ) : (
                                  <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .75)", marginBottom:".6rem", lineHeight:1.5 }}>Pay now to secure the job. Your money is <strong>held safely</strong> and only released to the contractor after you confirm the work is done. {feeText(activeJob)}</div>
                                )}
                                {depositSplit(activeJob) && <PaySplit job={activeJob} />}
                                <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .75)", marginBottom:".6rem", lineHeight:1.5, padding:".6rem .75rem", borderRadius:"10px", background:"rgba(var(--ff-fg), .04)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .09)" }}>
                                  <Ic name="info" size={13} color="var(--ff-c10)" style={{ marginRight:5 }} /><strong>Your pro isn't dispatched until the deposit is paid.</strong> Paying is what books them in and sends them the job — until then the visit isn't locked. Nothing to worry about: we <strong>hold your money</strong> the whole time and only release it to the contractor once you've confirmed the work is done.
                                </div>
                                {contractGateNote()}
                                <ConfirmAddress job={activeJob} highlight={pulseAnchor === ADDRESS_ANCHOR} onConfirmed={patchJobAddress} />
                                {!payBlockedByContract && (
                                  <button style={s.primaryBtn} disabled={busyPay || contractBlocked || addressMissing(activeJob)} onClick={payForJob}>{busyPay ? "Opening checkout…" : activeJob.payment_status === "processing" ? "Start a new payment" : depositSplit(activeJob) ? "Pay $" + jobDueNow(activeJob).toFixed(2) + " deposit" : "Pay $" + jobTotal(activeJob).toFixed(2) + " (held until you confirm)"}</button>
                                )}
                              </>
                            ) : null}
                          </>
                        )}
                        {activeJob.status === "pending_confirmation" && !activeJob.is_milestone && (
                          <div {...anchor("ffc-confirm")} style={anchorPad}>
                            <div style={{ fontSize:".9rem", fontWeight:600, marginBottom:".4rem" }}>Your contractor marked this complete</div>
                            <div style={{ display:"grid", gap:".6rem", margin:".25rem 0 .75rem" }}>
                              <JobPhotos job={activeJob} role="client" />
                              <JobTimer job={activeJob} role="client" />
                              <JobChecklist job={activeJob} role="client" />
                            </div>
                            {(activeJob.payment_status === "held" || activeJob.payment_status === "released") ? (
                              <>
                                {/* The work is done, so the balance is genuinely due now. Paying it
                                    and confirming stay two separate actions: confirming is a
                                    statement about the WORK, and confirm_job_completion raises when
                                    the job isn't fully funded — so the button is disabled to match. */}
                                {activeJob.payment_status === "held" && !jobFullyFunded(activeJob) ? (
                                  <div style={{ marginBottom:".75rem", padding:".8rem .85rem", borderRadius:"10px", background:"rgba(var(--ff-accent-rgb), .08)", border:"1px solid rgba(var(--ff-accent-rgb), .18)" }}>
                                    <div style={{ fontSize:".82rem", color:"var(--ff-success)", marginBottom:".4rem", lineHeight:1.5 }}><Ic name="check-circle" size={13} style={{ marginRight:4 }} />Deposit of ${jobFunded(activeJob).toFixed(2)} already paid.</div>
                                    <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .8)", marginBottom:".6rem", lineHeight:1.5 }}>Your pro has finished, so the remaining <strong>${jobBalance(activeJob).toFixed(2)}</strong> is now due. It's <strong>held safely</strong> alongside your deposit — nothing reaches your contractor until you confirm the work below.</div>
                                    {autopayNote(activeJob, "shortly")}
                                    {contractGateNote()}
                                    {!payBlockedByContract && (
                                      <button style={s.primaryBtn} disabled={busyBalance || contractBlocked || !!activeJob.price_change_pending} onClick={payBalance}>{busyBalance ? "Opening checkout…" : "Pay remaining $" + jobBalance(activeJob).toFixed(2)}</button>
                                    )}
                                  </div>
                                ) : (
                                  <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .7)", marginBottom:".75rem" }}>Confirm the work is done and we'll release your held payment to the contractor. If you don't, it auto-confirms in a few days.</div>
                                )}
                                <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                                  <button style={{ ...s.primaryBtn, background:"var(--ff-success)", color:"var(--ff-bg)" }} disabled={busyReq || !!activeJob.price_change_pending || (activeJob.payment_status === "held" && !jobFullyFunded(activeJob))} onClick={confirmCompletion}>{busyReq ? "…" : "✓ Confirm & release payment"}</button>
                                  <button style={s.btn} onClick={() => downloadReceipt(activeJob)}><Ic name="download" size={13} style={{ marginRight:4 }} />Invoice / receipt</button>
                                  {jobRefunded(activeJob) > 0 && (
                                    <button style={s.btn} onClick={() => openCreditNote(activeJob)}><Ic name="download" size={13} style={{ marginRight:4 }} />Credit note</button>
                                  )}
                                </div>
                                {/* Demoted from a third equal-weight button to a
                                    quiet link, NOT removed. This is the client's
                                    remedy and this is the one screen where they
                                    are deciding whether to use it — the gear menu
                                    carries the same action for every other moment,
                                    but sending someone hunting for a menu at the
                                    point of dispute is not a simplification. */}
                                <button
                                  onClick={() => setReportOpen(true)}
                                  disabled={busyReq}
                                  style={{
                                    background:"none", border:"none", padding:".55rem 0", marginTop:".15rem",
                                    minHeight:44, cursor:"pointer", fontFamily:"'DM Sans',sans-serif",
                                    fontSize:".8rem", color:"var(--ff-warn)", textDecoration:"underline",
                                    display:"inline-flex", alignItems:"center", gap:".3rem",
                                  }}
                                >
                                  <Ic name="alert-triangle" size={13} />Something wrong? File a claim
                                </button>
                                {activeJob.payment_status === "held" && !jobFullyFunded(activeJob) && (
                                  <div style={{ fontSize:".76rem", color:"rgba(var(--ff-muted), .65)", marginTop:".5rem", lineHeight:1.5 }}>Pay the balance above to unlock confirming. If something isn't right with the work, file a claim instead — that freezes everything while we look into it.</div>
                                )}
                              </>
                            ) : activeJob.amount ? (
                              <>
                                {/* Unpaid but already worked: the deposit still comes first, because
                                    that's the charge create-payment-intent opens. The balance button
                                    appears immediately afterwards, so nothing is left uncollected. */}
                                <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .7)", marginBottom:".6rem", lineHeight:1.5 }}>{depositSplit(activeJob) ? <>Pay your ${jobDueNow(activeJob).toFixed(2)} deposit, then the ${r2(jobTotal(activeJob) - jobDueNow(activeJob)).toFixed(2)} balance, and confirm. Everything is held and only released to the contractor once you confirm. </> : <>Pay for the job, then confirm. Your payment is held and only released to the contractor once you confirm. </>}{feeText(activeJob)}</div>
                                {depositSplit(activeJob) && <PaySplit job={activeJob} />}
                                {/* This branch never had a failed/processing notice, so a client
                                    whose card was declined after the work was done saw a plain pay
                                    button and no reason it hadn't worked. */}
                                {activeJob.payment_status === "failed" && (
                                  <div style={{ fontSize:".82rem", color:"var(--ff-danger)", marginBottom:".6rem", lineHeight:1.5 }}><Ic name="alert-triangle" size={13} style={{ marginRight:4 }} />Your last payment didn't go through. No charge was made — please try again below.</div>
                                )}
                                {activeJob.payment_status === "processing" && (
                                  <div style={{ fontSize:".82rem", color:"var(--ff-warn)", marginBottom:".6rem", lineHeight:1.5 }}><Ic name="alert-triangle" size={13} style={{ marginRight:4 }} />You have a checkout already open. If you've just paid, give it a moment and refresh. If you closed it without paying, start a new one below — <strong>don't pay in both</strong>.</div>
                                )}
                                {contractGateNote()}
                                <ConfirmAddress job={activeJob} highlight={pulseAnchor === ADDRESS_ANCHOR} onConfirmed={patchJobAddress} />
                                {!payBlockedByContract && (
                                  <button style={s.primaryBtn} disabled={busyPay || contractBlocked || addressMissing(activeJob)} onClick={payForJob}>{busyPay ? "Opening checkout…" : activeJob.payment_status === "processing" ? "Start a new payment" : depositSplit(activeJob) ? "Pay $" + jobDueNow(activeJob).toFixed(2) + " deposit" : "Pay $" + jobTotal(activeJob).toFixed(2) + " now"}</button>
                                )}
                              </>
                            ) : (
                              <>
                                <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .7)", marginBottom:".75rem" }}>Please confirm the work is done. If you don't, it auto-confirms in a few days.</div>
                                <button style={{ ...s.primaryBtn, background:"var(--ff-success)", color:"var(--ff-bg)" }} disabled={busyReq || !!activeJob.price_change_pending} onClick={confirmCompletion}>{busyReq ? "…" : "✓ Confirm completion"}</button>
                              </>
                            )}
                          </div>
                        )}
                        {activeJob.status === "completed" && (
                          hasReviewed ? (
                            <div style={{ fontSize:".85rem", color:"var(--ff-success)" }}><Ic name="check-circle" size={14} style={{ marginRight:4 }} />Completed — thanks for rating your contractor!</div>
                          ) : (
                            <div>
                              <div style={{ fontSize:".9rem", fontWeight:600, marginBottom:".5rem" }}>Rate your contractor (out of 10)</div>
                              {(["price","experience","result"] as const).map(k => (
                                <div key={k} style={{ marginBottom:".55rem" }}>
                                  <div style={{ display:"flex", justifyContent:"space-between", fontSize:".8rem", color:"rgba(var(--ff-muted), .8)", marginBottom: "var(--ff-s1)" }}>
                                    <span style={{ textTransform:"capitalize" as const }}>{k === "result" ? "End result" : k}</span>
                                    <span style={{ color:"var(--ff-c10)", fontWeight:600 }}>{ratingForm[k]}/10</span>
                                  </div>
                                  <input type="range" min={1} max={10} value={ratingForm[k]} onChange={e => setRatingForm(f => ({ ...f, [k]: Number(e.target.value) }))} style={{ width:"100%", accentColor:"var(--ff-c10)" }} />
                                </div>
                              ))}
                              <textarea value={ratingForm.comment} rows={2} placeholder="Optional comment" onChange={e => setRatingForm(f => ({ ...f, comment: e.target.value }))} style={{ width:"100%", padding:".55rem .7rem", background:"rgba(var(--ff-fg), .06)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", borderRadius:"8px", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".85rem", boxSizing:"border-box" as const, resize:"vertical" as const, margin:".25rem 0 .6rem" }} />
                              <button style={s.primaryBtn} disabled={busyReq} onClick={submitReview}>{busyReq ? "…" : "Submit rating"}</button>
                            </div>
                          )
                        )}
                      </div>
                    )}

                    {editingId === activeReq.id ? (
                      <div style={{ marginTop:"1rem", borderTop:"var(--ff-hair-w) solid rgba(var(--ff-fg), .07)", paddingTop:"1rem", display:"flex", flexDirection:"column", gap:".6rem" }}>
                        {([["Service","service"],["Schedule","schedule"],["Location","location"]] as const).map(([label,key]) => (
                          <div key={key}>
                            <div style={{ fontSize:".7rem", textTransform:"uppercase" as const, letterSpacing:".1em", color:"rgba(var(--ff-muted), .4)", marginBottom: "var(--ff-s1)" }}>{label}</div>
                            <input value={(editForm as any)[key]} onChange={e => setEditForm(f => ({ ...f, [key]: e.target.value }))}
                              style={{ width:"100%", padding:".6rem .8rem", background:"rgba(var(--ff-fg), .06)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", borderRadius:"8px", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".88rem", boxSizing:"border-box" as const }} />
                          </div>
                        ))}
                        <div>
                          <div style={{ fontSize:".7rem", textTransform:"uppercase" as const, letterSpacing:".1em", color:"rgba(var(--ff-muted), .4)", marginBottom: "var(--ff-s1)" }}>Job Description</div>
                          <textarea value={editForm.description} rows={3} onChange={e => setEditForm(f => ({ ...f, description: e.target.value }))}
                            style={{ width:"100%", padding:".6rem .8rem", background:"rgba(var(--ff-fg), .06)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", borderRadius:"8px", color:"var(--ff-text)", fontFamily:"inherit", fontSize:".88rem", boxSizing:"border-box" as const, resize:"vertical" as const }} />
                        </div>
                        <div style={{ display:"flex", gap:".6rem" }}>
                          <button style={s.primaryBtn} disabled={busyReq} onClick={() => saveEdit(activeReq.id)}>{busyReq ? "Saving…" : "Save changes"}</button>
                          <button style={s.btn} disabled={busyReq} onClick={() => setEditingId(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div style={{ display:"flex", gap:".6rem", marginTop:"1rem" }}>
                        <button style={s.btn} onClick={() => startEdit(activeReq)}><Ic name="pencil" size={13} style={{ marginRight:4 }} />Edit</button>
                        {canRemoveRequest(activeReq, activeJob) && <button style={{ ...s.btn, color:"var(--ff-danger)", borderColor:"rgba(var(--ff-danger-rgb), .3)", background:"rgba(var(--ff-danger-rgb), .08)" }} disabled={busyReq} onClick={() => removeRequest(activeReq)}><Ic name="trash" size={13} style={{ marginRight:4 }} />Delete</button>}
                      </div>
                    )}
                  </DashCard>
                  );
                })()}

                {contractor && (
                  <DashCard title="Your Contractor">
                    <div style={{ display:"flex", alignItems:"center", gap:"1rem", flexWrap:"wrap" as const }}>
                      <div style={{ width:"48px", height:"48px", borderRadius:"50%", background:"rgba(var(--ff-accent-rgb), .2)", border:"2px solid rgba(var(--ff-accent-rgb), .4)", display:"flex", alignItems:"center", justifyContent:"center", fontFamily:"'Bebas Neue',sans-serif", fontSize:"1.1rem", color:"var(--ff-c10)", flexShrink:0 }}>
                        {contractor.first_name?.[0]}{contractor.last_name?.[0]}
                      </div>
                      <div>
                        <div style={{ fontSize:"1rem", fontWeight:500 }}>{contractor.first_name} {contractor.last_name}</div>
                        <div style={{ fontSize:".82rem", color:"rgba(var(--ff-muted), .5)" }}>{contractor.specialties?.[0] ?? "Your contractor"}</div>
                      </div>
                      {/* ⚠️ THE MESSAGE BUTTON IS NOT HERE ANY MORE (2026-12-19).
                          It moved to the request card's header — see the long
                          note there. Do not add a second one back: two controls
                          opening the same thread on one screen is the clutter the
                          owner asked us to clear, and the header copy is the one
                          that is reachable without scrolling past the payment
                          block on a phone. This card is now identity only: who
                          your pro is, and what they do. */}
                    </div>
                    {/* ── THE CALL ENTRY (2026-12-22) ─────────────────────────
                        ⚠️ THIS IS NOT THE SECOND MESSAGE BUTTON THE NOTE ABOVE
                        BANS. That ban is about two controls opening the SAME
                        thread; a masked call is a different channel with a
                        different job — it is the sanctioned answer to the thing
                        `chat_guard()` blocks, which is somebody needing to be
                        reached right now rather than read later.

                        It sits in this card rather than in the request header
                        for two reasons. The header row is a tight flex strip of
                        chips and the call control has state to report under it
                        ("your phone is ringing now", or a refusal sentence),
                        which that row has nowhere to put. And the urgency this
                        exists for runs the other way: it is the PRO at a locked
                        gate who needs the client immediately, so the contractor
                        side is where the button earns its position. A client
                        ringing their pro is rarely an emergency, and this card
                        is where their pro's name already is.

                        `CHAT_AS_CLIENT` is explicit for the same reason it is on
                        the message button: the contractor-only payout lock must
                        never reach this side. `canCall` hides the whole thing
                        when there is nothing to ring, so there is no branch here
                        and no disabled state. */}
                    {/* No spacer wrapper on purpose: `CallButton` carries its own
                        top margin, because a wrapping div with `marginTop` would
                        leave that margin behind as DEAD SPACE on every render
                        where the button hides itself — and it hides on three of
                        its four states. A margin that outlives the thing it was
                        spacing is the invisible kind of layout bug. */}
                    <CallButton job={activeJob} ctx={CHAT_AS_CLIENT} label="Call your pro" />
                  </DashCard>
                )}
              </>
            )}
        </>
        )}

        {activeTab === "history" && <ClientHistoryTab requests={requests} histFilter={histFilter} search={search} histLimit={histLimit} setHistFilter={setHistFilter} setHistLimit={setHistLimit} setSearch={setSearch} setSelectedReqId={setSelectedReqId} setActiveTab={setActiveTab} busyReq={busyReq} removeRequest={removeRequest} stmtYears={spendFailed ? [] : spendYears()} openPeriodStatement={openPeriodStatement} />}
      </DashContent>
        {/* Clears the fixed bottom bar. Measured, not assumed: the morphed state
            is taller, and the coarse-pointer font floor can wrap a label. A
            hardcoded rem here is the same stale-constant bug the top nav had. */}
        {narrow && <div aria-hidden="true" style={{ height: "calc(var(--ff-botnav-h, 0px) + 1rem)" }} />}
        </div>
      </div>

      {/* The phone nav. `primary` is the one job this whole surface exists for —
          posting a request — and it is the only accent-filled control in the
          top-level state, which is why JobSwitcher's "+ NEW" chip is not a
          duplicate to be removed: it posts from inside the request strip, where
          a client comparing two jobs already is. */}
      {narrow && (
        <DashboardBottomBar
          items={phoneNav(navCounts).map(it => (it.key === "messages" && msgUnread > 0 ? { ...it, badge: msgUnread } : it))}
          active={activeTab}
          onSelect={(k) => setActiveTab(k as ClientTab)}
          primary={{ label: "New", icon: "plus", onPress: () => setLocation("/client-onboarding") }}
        />
      )}

      {bidChat && profile && (
        <BidChat
          requestId={bidChat.requestId}
          contractorId={bidChat.contractorId}
          meId={profile.id}
          role="client"
          title={bidChat.title}
          otherName={bidChat.name}
          onRead={() => void bid.markRead(bidChat.requestId, bidChat.contractorId)}
          onClose={() => { setBidChat(null); void bid.refresh(); }}
        />
      )}

      {timePromptJob && profile && !chatJob && (
        <ChatTimePrompt
          job={timePromptJob}
          title={requests.find((r: any) => r.id === timePromptJob.request_id)?.service_needed ?? "This job"}
          onClose={() => setTimeDismissed(prev => new Set(prev).add(timePromptJob.id))}
          onSuggest={() => setChatJob(timePromptJob)}
          onResolved={(outcome) => {
            const now = new Date().toISOString();
            setActiveJob((j: any) => j && j.id === timePromptJob.id ? {
              ...j,
              chat_time_resolved_at: now,
              ...(outcome === "scheduled" || outcome === "penciled" || outcome === "proposal_updated"
                ? { scheduled_at: timePromptJob.chat_time_at } : {}),
              ...(outcome === "scheduled" ? { status: "scheduled" } : {}),
            } : j);
            if (outcome === "declined") setTimeDismissed(prev => new Set(prev).add(timePromptJob.id));
            else notify(outcome === "ignored" ? "Nothing to update on that job." : "Time saved — your pro has been told.", outcome === "ignored" ? "err" : "ok");
          }}
        />
      )}

      {chatJob && profile && (
        <JobChat
          jobId={chatJob.id}
          meId={profile.id}
          title={"Chat with " + (chatJob.id === activeJob?.id ? (contractor?.first_name ?? "your contractor") : "your contractor")}
          job={chatJob}
          role="client"
          readOnly={chatReadOnly(chatJob, CHAT_AS_CLIENT)}
          closedReason={chatClosedReason(chatJob, CHAT_AS_CLIENT)}
          // Only offer the jump when the drawer is on the request we're showing —
          // otherwise "Open the job" would land them on someone else's card.
          onJump={chatJob.id === activeJob?.id ? () => { setActiveTab("requests"); setChatJob(null); window.scrollTo({ top: 0, behavior: "smooth" }); } : undefined}
          onJobPatch={(patch) => {
            setChatJob((j: any) => (j ? { ...j, ...patch } : j));
            setActiveJob((j: any) => (j && j.id === chatJob.id ? { ...j, ...patch } : j));
          }}
          onClose={() => { setChatJob(null); void refreshConvs(); }}
        />
      )}
      {reportOpen && activeJob && profile && (
        <ReportProblem
          jobId={activeJob.id}
          userId={profile.id}
          onClose={() => setReportOpen(false)}
          onSubmitted={() => {
            setReportOpen(false);
            setActiveJob((j: any) => j ? { ...j, payment_status: "disputed", disputed_at: new Date().toISOString() } : j);
          }}
        />
      )}
      {claimOpen && profile && (
        <FileClaimModal
          jobs={claimJobs}
          userId={profile.id}
          onClose={() => setClaimOpen(false)}
          onSubmitted={() => notify("Claim submitted — we'll review it.", "ok")}
        />
      )}
      {bugOpen && profile && (
        <RequestHelpModal userId={profile.id} role="client" mode="bug" onClose={() => setBugOpen(false)} />
      )}
      <ConfirmDialog state={confirmState} onClose={(ok) => { confirmState?.resolve(ok); setConfirmState(null); }} />
    </DashShell>
  );
}
