import { supabase } from "@/lib/supabase";

// THE ONE WAY THE BROWSER TALKS TO `payout-account`.
//
// Three reasons this is a module and not three inline invokes:
//
// (1) `supabase.functions.invoke` THROWS AWAY THE RESPONSE BODY. Every reason the
//     edge function returns — "add a debit card", "you've used all 3 today" — is
//     in `error.context`, and a caller that forgets the unwrap shows "Edge
//     Function returned a non-2xx status code" to a contractor trying to get
//     paid. Unwrapped once, here.
//
// (2) A FAILED READ IS NOT AN EMPTY RESULT. `readPayoutStatus` returns a
//     discriminated ok/failed, never a zeroed status object — a balance that
//     couldn't be read must render ui/DeadEnd, not "$0.00 available", which is
//     the same sentence with the opposite meaning.
//
// (3) The `reason` codes are a closed set the server resolves ONCE, so the gate
//     on the button and the sentence under it read the same field. Mapping them
//     to English lives here so the copy can change without touching the function.

export type PayoutReason =
  | "no_account"
  | "setup_incomplete"
  | "no_debit_card"
  | "daily_cap"
  | "below_minimum";

export type PayoutStatus = {
  payouts_enabled: boolean;
  instant_eligible: boolean;
  reason: PayoutReason | null;
  destination: string | null;
  destination_label: string | null;
  instant_net: number;
  instant_gross: number;
  instant_fee: number;
  standard_available: number;
  pending: number;
  cashouts_used: number;
  cashouts_left: number;
  daily_cap: number;
  min_cents: number;
  max_cents: number;
};

export type CashoutResult = {
  ok: true;
  payout_id: string;
  amount: number;
  arrival: number | null;
  destination_label: string | null;
  cashouts_left: number;
};

export type Read<T> = { ok: true; value: T } | { ok: false; reason: string };

// Pull the real message off the thrown error's response body. Stripe's own
// refusals come through here, and they are the useful ones.
async function unwrap(e: any): Promise<string> {
  let msg = e?.message || String(e);
  try {
    const b = await e?.context?.json?.();
    if (b?.error) msg = String(b.error);
  } catch { /* body was not JSON — keep the default message */ }
  return msg;
}

async function call<T>(action: string): Promise<Read<T>> {
  try {
    const { data, error } = await supabase.functions.invoke("payout-account", { body: { action } });
    if (error) throw error;
    if (data?.error) return { ok: false, reason: String(data.error) };
    return { ok: true, value: data as T };
  } catch (e: any) {
    return { ok: false, reason: await unwrap(e) };
  }
}

export function readPayoutStatus(): Promise<Read<PayoutStatus>> {
  return call<PayoutStatus>("status");
}

export function cashOutNow(): Promise<Read<CashoutResult>> {
  return call<CashoutResult>("cashout");
}

export function payoutDashboardLink(): Promise<Read<{ url: string }>> {
  return call<{ url: string }>("dashboard");
}

export function money(cents: number): string {
  return "$" + (Math.max(0, cents) / 100).toFixed(2);
}

// What to say when the button is NOT shown. Per the owner's three-states rule:
// *not needed yet* → hide; *blocked and we know why* → say it in plain English
// and offer the thing that clears it. These are the second case — every one of
// them names the next action.
export function cashoutBlockedNote(s: PayoutStatus): string | null {
  switch (s.reason) {
    case "no_debit_card":
      return "Add a debit card to cash out in minutes. Your bank account still gets paid automatically every couple of days.";
    case "daily_cap":
      return "You've used all " + s.daily_cap + " instant cash-outs for now. The limit resets 24 hours after your first one today.";
    case "below_minimum":
      // Not "blocked" so much as "nothing to do" — there is no action that
      // clears it except finishing a job, so it reads as information.
      return null;
    case "setup_incomplete":
    case "no_account":
      // The PAYOUTS card already handles setup, immediately above this one.
      // A second copy of "finish setup" would be two buttons for one problem.
      return null;
    default:
      return null;
  }
}
