// ─────────────────────────────────────────────────────────────────────────────
// src/lib/bus.ts — the ONE way a src/lib module announces or hears an
// in-page event ("a chat changed", "a job was confirmed, say thanks").
//
// On the web it is a thin wrapper over window CustomEvents, so behaviour is
// exactly what it was when each module called window.dispatchEvent /
// addEventListener itself — the same event names on the same target, and a
// component that still listens on `window` directly (CompletionThanksModal)
// keeps hearing them unchanged.
//
// WHY IT EXISTS: the mobile app syncs src/lib verbatim, and React Native has no
// window events — a synced module that touched `window` would crash at
// runtime. The app ships its own bus.ts (an in-memory emitter) with the SAME
// exports and signatures, so a module written against this file runs on both.
// Keep the two in lockstep: change a signature here and the app's override
// must change with it.
//
// SSR-safe: with no `window`, emit is a no-op and on returns a no-op off.
// ─────────────────────────────────────────────────────────────────────────────

type Fn = (detail?: unknown) => void;

/** Announce `name` to every listener, with an optional `detail` payload. */
export function emit(name: string, detail?: unknown): void {
  if (typeof window === "undefined") return;
  try { window.dispatchEvent(new CustomEvent(name, { detail })); } catch { /* detached / no CustomEvent: nobody to tell */ }
}

/** Subscribe; returns the unsubscribe function (use it as a useEffect cleanup). */
export function on(name: string, fn: Fn): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (e: Event) => fn((e as CustomEvent).detail);
  window.addEventListener(name, handler);
  return () => window.removeEventListener(name, handler);
}
