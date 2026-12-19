import { useEffect, useState } from "react";

/**
 * The one phone/desktop breakpoint for dashboard CHROME.
 *
 * 780 is not a new number — it is the one `DashboardSidebar` has always used to
 * decide between a labelled column and an icon rail, and the one `Skeleton`'s
 * `railWidth()` copies so the loading shell lands on the same geometry the real
 * render is about to use. Those two agreeing by coincidence is exactly the
 * drift the one-predicate rule exists to stop: spelled as two literals they
 * stay equal only until someone moves one of them, and the symptom is the page
 * shunting sideways the moment real data arrives, which is the specific jolt a
 * skeleton exists to prevent.
 *
 * ⚠️ This is a CHROME breakpoint, not a content one. Layout inside a card
 * belongs in a CSS media query or a `clamp()`, where it costs no JavaScript and
 * no re-render. Reach for this only where a different COMPONENT has to mount —
 * a sidebar versus a bottom bar is a different component; a two-column grid
 * going to one column is not.
 */
export const NARROW_PX = 780;

/** Synchronous read, for first paint and for non-React callers. */
export function isNarrow(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth < NARROW_PX;
}

/**
 * Narrow-or-not, kept current across resize and orientation change.
 *
 * Seeded synchronously from `isNarrow()` rather than from `false` + an effect:
 * seeding false would mount the desktop sidebar for one frame on every phone
 * load and then tear it down, which reads as a flicker and, on the dashboards,
 * as the whole content column jumping 232px left.
 */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState<boolean>(isNarrow);
  useEffect(() => {
    const onResize = () => setNarrow(isNarrow());
    window.addEventListener("resize", onResize);
    // iOS Safari does not always fire `resize` on rotation, and the two differ
    // by a frame when it does — listening to both costs nothing and a missed
    // rotation strands a phone on the desktop sidebar.
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, []);
  return narrow;
}
