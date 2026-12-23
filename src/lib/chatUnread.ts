// Conversation list + unread state, shared by both dashboards, the Messages
// inbox and the chat drawer.
//
// ONE payload drives everything. `my_conversations()` returns the inbox rows,
// the per-job unread counts and the sidebar total in a single call, so a badge
// can never disagree with the list it links to. (Same lesson as the contractor
// pipeline strip, where the counters and the filter had to share a matcher.)
//
// Deliberately NOT here: any new notification row or email. A message already
// sends a throttled email from `notify_new_message()`; writing a 🔔 row too
// would double it via the send-notification webhook. Unread state is a read of
// existing data, nothing more.

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { jobIsLive } from "@/lib/jobStage";
import { emit, on } from "@/lib/bus";

/**
 * One row of `public.my_conversations()` — OR, since bid-stage chat got a home
 * in the same inbox, one adapted row of `public.my_bid_threads()`.
 *
 * The two optional fields below are the whole of that extension. `my_conversations()`
 * sets neither, so an absent `kind` means "job" and every existing call site keeps
 * its current meaning. See `src/lib/bidThreads.ts` for the adapter.
 */
export type Conversation = {
  /** "job" = a real job thread. "bid" = a pre-hire question on a request. */
  kind?: "job" | "bid";
  /** Only on a bid row: whose thread this is. A job row never sets it. */
  contractor_id?: string | null;
  job_id: string;
  request_id: string | null;
  service_needed: string | null;
  location: string | null;
  job_status: string;
  scheduled_at: string | null;
  amount: number | null;
  i_am: "client" | "contractor";
  other_id: string | null;
  other_name: string | null;
  other_company: string | null;
  last_message_at: string | null;
  last_snippet: string | null;
  last_sender_id: string | null;
  last_has_attachment: boolean | null;
  unread: number;
};

/**
 * The React key / identity of an inbox row, in ONE place.
 *
 * A job row is unique by job_id; a bid row is unique by (request, pro) — a client
 * holds one thread per bidder on the same request, so keying a bid row on
 * request_id alone collides and React reuses one pro's conversation state for
 * another's. Both halves of the merged inbox go through here so the two row
 * shapes are told apart exactly once.
 */
export function conversationKey(c: Conversation): string {
  return c.kind === "bid"
    ? "bid:" + c.request_id + ":" + c.contractor_id
    : "job:" + c.job_id;
}

/** Fired after we send or read a message so any other mounted view refreshes. */
export const CHAT_CHANGED_EVENT = "ff:chat-changed";
// Through @/lib/bus (window events on the web, an in-memory emitter in the app);
// bus.emit carries the old SSR / detached guard.
export const announceChatChange = () => {
  emit(CHAT_CHANGED_EVENT);
};

export async function loadConversations(): Promise<Conversation[]> {
  const { data, error } = await supabase.rpc("my_conversations");
  if (error) throw error;
  return (data as Conversation[]) ?? [];
}

/**
 * Mark a whole conversation read up to now. The RPC ignores anyone who isn't a
 * party to the job, so an admin reading a chat can never clear the real
 * recipient's badge.
 */
export async function markJobRead(jobId: string): Promise<void> {
  await supabase.rpc("mark_job_read", { p_job_id: jobId });
}

/* ── Dashboard hook ──────────────────────────────────────────────────── */

/**
 * Live conversation list for the signed-in user.
 *
 * The realtime subscription is dashboard-wide, not per-drawer: previously the
 * only channel lived inside the open chat, so a message arriving while the
 * drawer was closed showed up nowhere until a reload.
 *
 * On any insert we re-run the RPC rather than counting in the browser — the
 * server already knows what's visible (a blocked message is hidden from its
 * recipient by RLS) and what's been read, so re-asking is the only way the
 * badge stays correct. Refreshes are debounced so a burst of messages costs
 * one round trip.
 */
export function useConversations(meId?: string | null) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    if (!meId) return;
    try {
      const rows = await loadConversations();
      if (!alive.current) return;
      setConversations(rows);
      setError(false);
    } catch {
      if (alive.current) setError(true);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [meId]);

  const debouncedRefresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void refresh(); }, 400);
  }, [refresh]);

  useEffect(() => {
    alive.current = true;
    if (!meId) { setLoading(false); return; }
    void refresh();

    // No `filter` — RLS on public.messages already scopes the stream to jobs
    // this user is a party to, and there's no way to filter on a list of ids.
    const channel = supabase
      .channel("chat-inbox:" + meId)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, debouncedRefresh)
      .subscribe();

    const offChatChanged = on(CHAT_CHANGED_EVENT, debouncedRefresh);

    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      offChatChanged();
      supabase.removeChannel(channel);
    };
  }, [meId, refresh, debouncedRefresh]);

  /** Optimistically clear a badge, then tell the server. */
  const markRead = useCallback(async (jobId: string) => {
    setConversations(prev => prev.map(c => (c.job_id === jobId ? { ...c, unread: 0 } : c)));
    try { await markJobRead(jobId); } catch { /* the next refresh will correct it */ }
  }, []);

  const byJob: Record<string, Conversation> = {};
  conversations.forEach(c => { byJob[c.job_id] = c; });

  const totalUnread = conversations.reduce((n, c) => n + (c.unread || 0), 0);

  return {
    conversations,
    byJob,
    totalUnread,
    loading,
    error,
    refresh,
    markRead,
    unreadFor: (jobId?: string | null) => (jobId ? byJob[jobId]?.unread ?? 0 : 0),
  };
}

/* ── Display helpers ─────────────────────────────────────────────────── */

const DAY_MS = 24 * 60 * 60 * 1000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "2:14 PM" — the timestamp under a chat bubble. */
export function messageTime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** "Today" / "Yesterday" / "Mon, Aug 4" — the separator between chat days. */
export function daySeparator(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const diff = startOfDay(new Date()) - startOfDay(d);
  if (diff === 0) return "Today";
  if (diff === DAY_MS) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    weekday: "short", month: "short", day: "numeric",
    year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}

/** True when two messages fall on different calendar days. */
export function isNewDay(iso: string, prevIso?: string | null): boolean {
  if (!prevIso) return true;
  const a = new Date(iso), b = new Date(prevIso);
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return false;
  return startOfDay(a) !== startOfDay(b);
}

/** "just now" / "14m" / "3h" / "Yesterday" / "Aug 4" — the inbox timestamp. */
export function inboxTime(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const mins = Math.floor((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return mins + "m";
  const dayDiff = (startOfDay(new Date()) - startOfDay(d)) / DAY_MS;
  if (dayDiff === 0) return Math.floor(mins / 60) + "h";
  if (dayDiff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/* ── Who can still write ─────────────────────────────────────────────── */

/**
 * Who is looking at the thread, and what we know about them.
 *
 * Both fields are optional and the predicate FAILS OPEN on either: a caller
 * that doesn't pass a viewer, or passes one whose payout status it couldn't
 * read, gets exactly today's behaviour. "A failed read is not an empty
 * result" — `payoutsEnabled` must be a literal `false` to lock anything, so a
 * failed `contractors` read (undefined / null) never silences a pro's chat.
 */
/**
 * The client side's context, as a constant. There is nothing dynamic about it —
 * no client-side condition locks a client out — so it lives here rather than
 * being re-spelled at each call site where a typo would silently change the
 * answer.
 */
export const CHAT_AS_CLIENT = { viewer: "client" as const };

export type ChatViewer = {
  viewer?: "client" | "contractor";
  /** `contractors.stripe_payouts_enabled`. `undefined`/`null` = we don't know. */
  payoutsEnabled?: boolean | null;
};

/**
 * Messaging stays open through the claim window — a client needs to be able to
 * reach their pro while deciding whether to confirm, and for the three days
 * they have to raise a problem afterwards. It only goes read-only once the job
 * is finished AND the money has moved (or the job was cancelled), which is the
 * same point the contractor side already closed at.
 *
 * ONE exception, contractor-side only (2026-11-03): a pro who won a live job
 * without finishing payout setup can read the thread but not write to it.
 * Bidding is deliberately open to pros with no Stripe account — the alternative
 * is an empty bid list — but `contract_ready()`'s fifth reason means the client
 * CANNOT BE CHARGED for that job at all, so the job is dead on arrival until
 * the pro finishes. Letting them chat as if the job were proceeding is the
 * worst outcome: both sides invest, nobody can pay. The lock is the one thing
 * they can't talk their way around, and it clears the instant Stripe reports
 * payouts enabled.
 *
 * The CLIENT side is never locked by this. They did nothing wrong and still
 * need to reach their pro — so `viewer: "client"` behaves exactly as before.
 *
 * `jobIsLive` rather than "not already closed": the lock is a nudge to unblock
 * work in flight, so it must not reach a stage where there is no work left to
 * unblock. Past `pending_confirmation` the only thing a pro might need the
 * thread for is answering a claim, and taking that away would cost them money
 * rather than prompt them to collect it.
 */
export function chatReadOnly(job: any, ctx?: ChatViewer): boolean {
  if (!job) return true;
  if (job.status === "cancelled") return true;
  if (job.status === "completed" && job.payment_status === "released") return true;
  return ctx?.viewer === "contractor" && ctx.payoutsEnabled === false && jobIsLive(job);
}

/**
 * Why the box is closed, in one sentence. Checked in the SAME ORDER as
 * `chatReadOnly` so the two can never name different reasons for one thread.
 *
 * The payout lock is tested last because it is the only reversible one: a
 * cancelled or paid-out job is permanently closed, and offering a pro a
 * "connect payouts" button on one of those would be a control that changes
 * nothing. Anything this function can't name falls through to the finished
 * wording, which is the only way a thread was ever closed before this.
 */
export function chatClosedReason(job: any, ctx?: ChatViewer): string {
  if (job?.status === "cancelled") return "This job was cancelled, so messaging is closed.";
  if (ctx?.viewer === "contractor" && ctx.payoutsEnabled === false && jobIsLive(job))
    return "Finish your payout setup to message this client. Until Stripe is connected your client can't be charged for this job, so it can't go ahead.";
  return "This job is finished and paid out, so messaging is closed.";
}

/**
 * Should a Call button be on this job card at all?
 *
 * ⚠️ IT LIVES BESIDE `chatReadOnly` ON PURPOSE AND SHARES ITS FIRST THREE TESTS.
 * Calling and messaging are two doors onto the same conversation, so a job where
 * one is closed and the other open is a contradiction the user sees before we
 * do. Keeping them in one file means the next person to add a lifecycle stage
 * has both in front of them — the `jobStage.ts` lesson, which existed because
 * the same four-element list was written out three times in two files.
 *
 * ⚠️ THIS IS A SUBSET OF `call_block_for`, NEVER A COPY OF IT, AND THE
 * DIFFERENCE IS DELIBERATE. The server gate has seventeen branches; this has
 * four. It hides the button for the things knowable from the job row already in
 * hand — cancelled, finished and paid out, nobody assigned, the contractor
 * payout lock — and leaves THREE refusals to the press: both phone-number
 * branches and the daily cap.
 *
 * Those three are left to the press on purpose, not from laziness:
 *   * They need a `profiles` read per counterparty and a `call_log` count per
 *     viewer. Hiding on them would mean a round trip per job card to decide
 *     whether to draw a button, on a dashboard that already loads a list.
 *   * All three return a sentence that NAMES ITS OWN REMEDY — "Add your mobile
 *     number in Settings first…", "Jordan hasn't added a phone number…", "Try
 *     again tomorrow, or send a message instead." That satisfies the
 *     blocked-and-we-know-why state; the only question was whether the sentence
 *     arrives before the press or on it, and one press is cheaper than a read
 *     on every card forever.
 *   * The cap in particular CANNOT be precomputed honestly — it is a rolling
 *     24-hour count that can tick over between render and press.
 * So the Call button is not a control that can never succeed: it is a control
 * that succeeds, and when it doesn't it says the one thing that fixes it.
 *
 * The FOUR tests here are each things the server also refuses, in the same
 * direction — this never shows a button the server would refuse for a reason it
 * could have seen, and never hides one the server would have allowed.
 *
 * `platform_status().calling` is checked by the BUTTON, not here, because it is
 * a property of the platform rather than of the job, and this predicate's whole
 * value is that it answers from a job row with no I/O.
 */
export function canCall(job: any, ctx?: ChatViewer): boolean {
  if (!job) return false;
  if (job.status === "cancelled") return false;
  if (job.status === "completed" && job.payment_status === "released") return false;
  // The counterparty. A job with nobody on the other end has nobody to ring —
  // the server says "Nobody is assigned to this job yet." and this is the one
  // branch where hiding is clearly better than explaining, because an unassigned
  // job's card is already covered in copy about finding a pro.
  const other = ctx?.viewer === "contractor" ? job.client_id : job.contractor_id;
  if (!other) return false;
  // Same payout lock as `chatReadOnly`, same direction, client side never
  // locked — see that function's docblock for why.
  if (ctx?.viewer === "contractor" && ctx.payoutsEnabled === false && jobIsLive(job)) return false;
  return true;
}
