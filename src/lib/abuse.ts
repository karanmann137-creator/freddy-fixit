import { supabase } from "@/lib/supabase";

// THE ONE WAY A MESSAGE IS REPORTED AND A PERSON IS BLOCKED FROM THE BROWSER.
//
// App Store guideline 1.2 asks for two things on any surface where strangers
// message each other: a way to REPORT content, and a way to BLOCK the person.
// Until 2026-12-07 neither the website nor the app had either, which is the
// launch blocker this module closes on the web side. The mobile app calls the
// same four RPCs, so the rules live here and in Postgres — never in a screen.
//
// Shape follows `roleWrite.ts` deliberately, for the same three reasons:
//
// (1) A supabase call RESOLVES with { data, error }; it does not throw. A
//     discarded `error` is not the absence of one.
// (2) A FAILED READ IS NOT AN EMPTY RESULT. `messageBlockReason` returns a
//     three-way answer — allowed / blocked / couldn't-tell — because a chat
//     that silently opens its composer on an unreadable predicate is a chat
//     that lets someone type a paragraph into a RAISE.
// (3) WE ASK THE PREDICATE BEFORE THE WRITE. `message_block_reason()` is the
//     same question `messages_block_guard` asks on INSERT, so the reason shown
//     and the reason enforced cannot drift, and no caller ever has to branch on
//     a server error's wording.
//
// The BEFORE INSERT trigger remains the gate. This file is the explanation.

const RETRY = "Refresh the page to try again.";

/**
 * The reasons, in the order they are offered. The values are the exact strings
 * the `message_reports.reason` CHECK constraint accepts — `report_message()`
 * normalises anything it does not recognise to 'other' rather than refusing, so
 * a stale client can never lose a report, but keeping this list in step with the
 * constraint is what makes the admin queue readable.
 *
 * `off_platform` is here and not in the generic bucket because it is the one
 * reason that is about the platform rather than about the person: being asked to
 * pay cash outside Freddy Fix It is how a client loses the held-money protection
 * and the agreement, and it is the complaint most likely to arrive as a shrug.
 */
export const REPORT_REASONS: Array<{ value: string; label: string; hint: string }> = [
  { value: "harassment",    label: "Harassment or abuse",       hint: "Threats, insults, or repeated unwanted contact." },
  { value: "scam",          label: "Scam or fraud",             hint: "Asking for money or details that feel wrong." },
  { value: "off_platform",  label: "Taking the job off Freddy",  hint: "Asked to pay cash or deal outside the platform." },
  { value: "spam",          label: "Spam or advertising",       hint: "Unrelated selling, links, or bulk messages." },
  { value: "inappropriate", label: "Inappropriate content",     hint: "Sexual, violent, or otherwise unacceptable." },
  { value: "other",         label: "Something else",            hint: "Tell us below and a person will read it." },
];

export type ReportResult =
  | { ok: true; already: boolean }
  | { ok: false; reason: string };

/**
 * Report one message. Takes only the message id: `report_message()` is
 * SECURITY DEFINER and resolves the sender, the job or request, and the text to
 * snapshot on the server, so no screen has to be trusted about who said what.
 *
 * Idempotent per (message, reporter) — a second press returns the first report's
 * id with `already: true`, which the UI reports as "already with us" rather than
 * as an error. A person pressing twice is anxious, not wrong.
 */
export async function reportMessage(
  messageId: string,
  reason: string,
  detail?: string | null,
): Promise<ReportResult> {
  if (!messageId) return { ok: false, reason: `We couldn't tell which message that was. ${RETRY}` };
  const { data, error } = await supabase.rpc("report_message", {
    p_message_id: messageId,
    p_reason: reason,
    p_detail: detail?.trim() ? detail.trim() : null,
  });
  if (error) {
    return { ok: false, reason: `We couldn't send that report just now. ${RETRY}` };
  }
  const row = (data ?? {}) as { ok?: boolean; already?: boolean };
  if (!row.ok) return { ok: false, reason: `We couldn't send that report just now. ${RETRY}` };
  return { ok: true, already: !!row.already };
}

export type BlockResult =
  | { ok: true; liveJobs: number; warning: string | null }
  | { ok: false; reason: string };

/**
 * Block someone. `block_user()` never refuses — the ability to block IS the
 * guideline, so it is not conditional on the state of a job — but it counts the
 * live jobs between the two people and hands back a plain-English `warning`
 * when there are any. Show that warning BEFORE the block, in the confirm, not
 * after it as a consolation.
 *
 * Blocking closes messages in both directions. It does not cancel the job, move
 * the money, or void the agreement, and saying so is the whole point of the
 * warning: the worst outcome here is someone blocking their way out of a
 * conversation they still need, and then having nowhere to ask about it.
 */
export async function blockUser(userId: string, reason?: string | null): Promise<BlockResult> {
  if (!userId) return { ok: false, reason: `We couldn't tell who to block. ${RETRY}` };
  const { data, error } = await supabase.rpc("block_user", {
    p_user_id: userId,
    p_reason: reason?.trim() ? reason.trim() : null,
  });
  if (error) return { ok: false, reason: `We couldn't block them just now. ${RETRY}` };
  const row = (data ?? {}) as { ok?: boolean; live_jobs?: number; warning?: string | null };
  if (!row.ok) return { ok: false, reason: `We couldn't block them just now. ${RETRY}` };
  return { ok: true, liveJobs: Number(row.live_jobs) || 0, warning: row.warning ?? null };
}

export async function unblockUser(userId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!userId) return { ok: false, reason: `We couldn't tell who to unblock. ${RETRY}` };
  const { error } = await supabase.rpc("unblock_user", { p_user_id: userId });
  if (error) return { ok: false, reason: `We couldn't unblock them just now. ${RETRY}` };
  return { ok: true };
}

/**
 * How many live jobs sit between me and this person — asked WITHOUT blocking
 * anybody, so the warning can be shown in a confirm dialog that the person is
 * still free to cancel.
 *
 * `block_user()` returns the same count, but only once the block is already
 * written; reading it from there would mean blocking first and warning second,
 * which is the shape of every "are you sure?" that arrives too late. This is a
 * plain RLS-filtered read: the only `jobs` rows a person can see are their own.
 *
 * Returns null for "we couldn't tell", which the caller must treat as unknown
 * rather than as zero — a missing warning is the failure mode that matters.
 */
export async function liveJobsWith(otherId: string): Promise<number | null> {
  if (!otherId) return null;
  const { data, error } = await supabase
    .from("jobs")
    .select("id, client_id, contractor_id, status")
    .in("status", ["assigned", "scheduled", "in_progress", "pending_confirmation"]);
  if (error || !data) return null;
  return (data as any[]).filter(
    j => j.client_id === otherId || j.contractor_id === otherId,
  ).length;
}

export type BlockState =
  // Allowed to message. `byMe` is never true here by construction.
  | { kind: "open" }
  // Settled: one side has blocked the other. `reason` is the sentence to show.
  // `byMe` is what separates "unblock them to message again" from a closure the
  // viewer cannot clear, and the server words those two cases differently on
  // purpose — the blocked party is never told it was a personal act.
  | { kind: "blocked"; reason: string; byMe: boolean }
  // Couldn't tell. NOT the same as open: the composer stays shut and offers a
  // refresh, because the alternative is letting someone type into a RAISE.
  | { kind: "unknown" };

/**
 * Is this conversation open? Asks `message_block_reason()`, the same predicate
 * the INSERT trigger asks.
 *
 * `byMe` is resolved with a second, narrow read of `user_blocks` rather than by
 * matching the server's wording — branching on a sentence is exactly what
 * CLAUDE.md forbids, and the two sentences are deliberately asymmetric so that
 * matching one would be matching a privacy decision. Only the blocker can read
 * their own row, so a `true` here is proof and a `false` is "not mine", which is
 * the safe direction: the worst case is offering no Unblock button to someone
 * who has one in Settings.
 */
export async function messageBlockState(otherId?: string | null): Promise<BlockState> {
  if (!otherId) return { kind: "open" };
  const { data, error } = await supabase.rpc("message_block_reason", { p_other_id: otherId });
  if (error) return { kind: "unknown" };
  if (!data) return { kind: "open" };
  const { data: mine } = await supabase
    .from("user_blocks")
    .select("blocked_id")
    .eq("blocked_id", otherId)
    .maybeSingle();
  return { kind: "blocked", reason: String(data), byMe: !!mine };
}

export type BlockedPerson = {
  user_id: string;
  name: string | null;
  role: string | null;
  created_at: string;
};

export type BlockedListResult =
  | { ok: true; people: BlockedPerson[] }
  | { ok: false; reason: string };

/**
 * Everyone I have blocked. `my_blocked_people()` takes no argument — it reads
 * `auth.uid()` — so there is no id a caller could get wrong and no way to ask
 * the question about somebody else.
 *
 * A failed read returns `ok:false` rather than an empty list, because an empty
 * list here renders as "You haven't blocked anyone", and congratulating someone
 * on a record we could not read is the same defect the Flagged tab's 🎉 had.
 */
export async function myBlockedPeople(): Promise<BlockedListResult> {
  const { data, error } = await supabase.rpc("my_blocked_people");
  if (error) return { ok: false, reason: `We couldn't load your blocked list. ${RETRY}` };
  return { ok: true, people: (data ?? []) as BlockedPerson[] };
}

/**
 * Who is the other party in a job conversation? One implementation, so a Report
 * button, a Block button and a composer lock can never disagree about who the
 * conversation is with.
 *
 * Returns null when the job row hasn't loaded, when the contractor hasn't been
 * assigned yet, or when the viewer is an admin looking in — all three are "no
 * counterparty for YOU", and null keeps the block controls off the screen
 * rather than pointing them at a guess.
 */
export function jobCounterparty(job: any, meId?: string | null): string | null {
  if (!job || !meId) return null;
  const client = job.client_id ?? null;
  const pro = job.contractor_id ?? null;
  if (meId === client) return pro;
  if (meId === pro) return client;
  return null; // an admin viewing, or a row that isn't ours
}
