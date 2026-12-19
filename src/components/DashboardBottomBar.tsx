import React, { useEffect, useRef } from "react";
import { Ic, type IconName } from "@/components/Ic";

/**
 * A phone bottom bar for the dashboards, with a two-level ("morphing") mode.
 *
 * An item with `children` is a PLACE you go into: tapping it swaps the whole bar
 * for that item's children plus a Back control. Tapping Back swaps it home. The
 * owner asked for this directly (2026-12-19) over the iOS convention of a fixed
 * tab bar with a top-left back arrow, and asked that the changed state be
 * obvious and the Back control highlighted — both of which this leans on hard,
 * because a row under the thumb that changes meaning is the one thing bottom
 * bars are normally relied on NOT to do. The compensations are deliberate and
 * none of them is decoration:
 *
 *   - an accent rail appears along the top edge only in the morphed state
 *   - the bar's ground tints toward the accent
 *   - the children slide in from the right, so the change is seen, not found
 *   - the context is NAMED above the row ("Account"), so the state is readable
 *     and not merely felt
 *   - Back is the only accent-FILLED control on the bar, and it is first, which
 *     is both Fitts (thumb-nearest corner) and Von Restorff (the one escape is
 *     the one thing that does not look like its neighbours)
 *
 * Exactly one accent-filled control exists per state — the centre `primary`
 * action at the top level, Back in the morphed state — so the 10% accent rule
 * holds in both.
 *
 * ⚠️ A PARENT WITH FEWER THAN TWO CHILDREN DOES NOT MORPH. It selects, like any
 * other item. This is the owner's own hide-until-needed rule turned on the bar
 * itself: a morphed bar offering one destination plus Back is a state change
 * that asks a question with one answer, and the client nav reaches exactly that
 * shape for a new account, where My Pros, Recurring Plans and History have all
 * correctly filtered themselves out and Account is alone. Parents are expected
 * to arrive pre-filtered (see `visibleNav`), so this is the floor of that
 * filter, not a second opinion about it.
 */
export type BottomNavItem = {
  key: string;
  label: string;
  icon: IconName;
  badge?: number;
  /** Present and length >= 2 → tapping this morphs the bar. */
  children?: BottomNavItem[];
};

const BAR_ANIM =
  "@keyframes ffbn-in{from{opacity:0;transform:translateX(14px)}to{opacity:1;transform:translateX(0)}}" +
  "@keyframes ffbn-home{from{opacity:0;transform:translateX(-14px)}to{opacity:1;transform:translateX(0)}}" +
  ".ffbn-row{animation:ffbn-in .22s var(--ff-ease-out) both}" +
  ".ffbn-row.ffbn-back{animation-name:ffbn-home}" +
  /* Respecting the OS setting is not optional on a control strip: the bar is
     the primary navigation, and a vestibular trigger on every tap of it is a
     reason to stop using the app rather than a reason to turn animation off. */
  "@media (prefers-reduced-motion: reduce){.ffbn-row,.ffbn-row.ffbn-back{animation:none}}";

export default function DashboardBottomBar({
  items, active, onSelect, primary,
}: {
  items: BottomNavItem[];
  active: string;
  onSelect: (key: string) => void;
  /** The one job the whole surface exists for. Rendered as the centre control. */
  primary?: { label: string; icon: IconName; onPress: () => void };
}) {
  const barRef = useRef<HTMLElement | null>(null);

  /**
   * Which level the bar is on is DERIVED from the active tab, not stored.
   *
   * The bar is morphed iff the tab you are on is a child of a parent that
   * qualifies to morph — so "going in" is `onSelect(firstChild)` and "coming
   * out" is `onSelect(items[0].key)`, and the bar follows the content rather
   * than tracking it. The first version held an `openKey` in state and needed
   * an effect to clear it when a parent stopped qualifying (its last recurring
   * plan cancelled, say), which eslint's react-hooks rule correctly refuses:
   * state that has to be corrected by an effect was derived state wearing a
   * disguise. It was also WRONG in a way the effect could not fix — a stale key
   * whose parent later re-qualified would spring the bar back into the morphed
   * state with nobody having touched it.
   *
   * Deriving it also means a bar that cannot disagree with the page: there is
   * no state to be out of step with `active`.
   */
  const parent = items.find(i => (i.children?.length ?? 0) >= 2 && i.children!.some(c => c.key === active)) ?? null;
  const kids = parent?.children ?? [];
  const morphed = !!parent;

  /**
   * Publish the bar's real height so other fixed-to-bottom UI can clear it.
   *
   * Same mechanism, and the same reason, as FinishSignupBanner's `--ff-fsb-h`:
   * ChatWidget's bubble and the dashboards' toast both pin to the bottom edge
   * and would otherwise sit ON this bar. Measured rather than assumed because
   * the morphed state is taller (it carries the context caption) and because
   * the font floor in the coarse-pointer block can reflow a label onto two
   * lines on a 320px screen.
   *
   * The height INCLUDES this bar's own safe-area padding, which is what lets
   * consumers compose with `max()` instead of double-counting the inset.
   */
  useEffect(() => {
    const setH = () => {
      document.documentElement.style.setProperty(
        "--ff-botnav-h", barRef.current ? barRef.current.offsetHeight + "px" : "0px"
      );
    };
    setH();
    window.addEventListener("resize", setH);
    return () => {
      window.removeEventListener("resize", setH);
      // Unmounting without clearing this strands every consumer with a phantom
      // bar's worth of bottom offset — on a resize past the breakpoint the
      // sidebar comes back and the chat bubble would float for no reason.
      document.documentElement.style.setProperty("--ff-botnav-h", "0px");
    };
  }, [morphed]);

  const press = (it: BottomNavItem) => {
    // Land on the first child so the content changes with the bar. A morph that
    // changed the bar and nothing else would read as a bug — and because the
    // level is derived from `active`, selecting the child IS the morph.
    if (it.children && it.children.length >= 2) { onSelect(it.children[0].key); return; }
    onSelect(it.key);
  };

  const cell = (on: boolean): React.CSSProperties => ({
    flex: "1 1 0",
    minWidth: 0,
    // 48px is the floor in CLAUDE.md; 54 gives the label a line of its own
    // without the glyph crowding the top edge.
    minHeight: "54px",
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    justifyContent: "center",
    gap: "var(--ff-s1)",
    padding: ".3rem .15rem",
    border: "none",
    background: "transparent",
    cursor: "pointer",
    borderRadius: "10px",
    fontFamily: "'Bebas Neue',sans-serif",
    letterSpacing: ".04em",
    fontSize: ".78rem",
    lineHeight: 1,
    color: on ? "var(--ff-c10)" : "rgba(var(--ff-muted), .78)",
    transition: "color .15s var(--ff-ease-out), background .15s var(--ff-ease-out)",
  });

  const itemBtn = (it: BottomNavItem) => {
    const on = it.key === active || (!!it.children && it.children.some(c => c.key === active));
    return (
      <button
        key={it.key}
        onClick={() => press(it)}
        aria-label={it.label}
        aria-current={on ? "page" : undefined}
        style={{ ...cell(on), position: "relative" as const }}
      >
        <span style={{ position: "relative" as const, display: "inline-flex" }}>
          <Ic name={it.icon} size={21} color={on ? "var(--ff-c10)" : "currentColor"} />
          {it.badge ? (
            <span
              aria-label={it.badge + " " + it.label}
              style={{
                position: "absolute" as const, top: "-5px", right: "-9px",
                minWidth: "16px", height: "16px", padding: "0 .22rem",
                boxSizing: "border-box" as const,
                display: "flex", alignItems: "center", justifyContent: "center",
                fontSize: ".62rem", fontWeight: 700, lineHeight: 1,
                fontFamily: "'Bebas Neue',sans-serif",
                borderRadius: "999px", background: "var(--ff-c10)", color: "#fff",
              }}
            >{Number(it.badge) > 9 ? "9+" : it.badge}</span>
          ) : null}
          {/* A parent reads as a door, not a destination, so it says so. */}
          {it.children && it.children.length >= 2 ? (
            <span
              aria-hidden="true"
              style={{
                position: "absolute" as const, bottom: "-3px", right: "-7px",
                opacity: .55, display: "inline-flex",
              }}
            ><Ic name="chevron-up" size={11} color="currentColor" /></span>
          ) : null}
        </span>
        <span style={{ whiteSpace: "nowrap" as const, overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%" }}>{it.label}</span>
      </button>
    );
  };

  const row = morphed ? kids : items;

  const cells: React.ReactNode[] = row.map(it => (
    <div key={it.key} className="ffbn-row" style={{ flex: "1 1 0", minWidth: 0, display: "flex" }}>
      {itemBtn(it)}
    </div>
  ));

  /**
   * The primary action goes in the MIDDLE of the top-level row, not on the end.
   *
   * Centre is the one spot on a phone that both thumbs reach without a regrip,
   * and this is the single thing the whole dashboard exists to let someone do
   * — a client who cannot find "post a request" has no use for the other tabs.
   * It is suppressed in the morphed state so there is never a second
   * accent-filled control competing with Back.
   */
  if (!morphed && primary) {
    cells.splice(Math.ceil(cells.length / 2), 0, (
      <button
        key="__primary"
        onClick={primary.onPress}
        aria-label={primary.label}
        style={{
          ...cell(false),
          flex: "0 0 auto",
          minWidth: "66px",
          background: "var(--ff-c10)",
          color: "#fff",
          fontWeight: 700,
        }}
      >
        <Ic name={primary.icon} size={22} color="#fff" />
        <span>{primary.label}</span>
      </button>
    ));
  }

  return (
    <>
      <style>{BAR_ANIM}</style>
      <nav
        ref={el => { barRef.current = el; }}
        aria-label={morphed ? parent!.label + " menu" : "Dashboard"}
        style={{
          // ⚠️ position:fixed is what makes every other value here mean
          // anything. ChatWidget lost exactly this line in a comment-only edit
          // and `bottom`/`left`/`zIndex` all stayed, reading as if they were
          // doing something on an element that was now in the document flow.
          position: "fixed",
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: 890,
          display: "flex",
          flexDirection: "column" as const,
          // env(safe-area-inset-bottom) is NOT optional: without it the last
          // row of controls sits under the iPhone home indicator, where a tap
          // is a system gesture and not a tap.
          padding: ".2rem .3rem calc(.2rem + env(safe-area-inset-bottom, 0px))",
          background: "var(--ff-surface)",
          borderTop: morphed
            ? "2px solid var(--ff-c10)"
            : "var(--ff-hair-w) solid rgba(var(--ff-fg), .1)",
          boxShadow: "0 -8px 24px rgba(0,0,0,.28)",
          transition: "border-top-color .2s var(--ff-ease-out), border-top-width .2s var(--ff-ease-out)",
        }}
      >
        {/* The morphed ground, as a fading overlay rather than a swapped
            background-color. Two reasons, both load-bearing: a background
            cannot transition between a flat colour and a tint without one of
            them being an overlay anyway, and `color-mix()` — the obvious way to
            write the tint — appears nowhere else in this codebase, so an older
            WebView that does not support it drops the declaration SILENTLY and
            the "clearly changed" state the owner asked for simply does not
            happen, with nothing to see in a diff or a checker. */}
        <div
          aria-hidden="true"
          style={{
            position: "absolute" as const, inset: 0, pointerEvents: "none" as const,
            background: "rgba(var(--ff-accent-rgb), .09)",
            opacity: morphed ? 1 : 0,
            transition: "opacity .2s var(--ff-ease-out)",
          }}
        />
        {/* Naming the context is what turns "the bar looks different" into "I am
            inside Account" — the difference between a state the user notices
            and a state the user can act on. */}
        {morphed && (
          <div
            className="ffbn-row"
            style={{
              position: "relative" as const,
              fontFamily: "'Bebas Neue',sans-serif",
              fontSize: ".72rem",
              letterSpacing: ".14em",
              textTransform: "uppercase" as const,
              color: "var(--ff-c10)",
              padding: ".25rem .2rem .1rem",
              textAlign: "center" as const,
            }}
          >{parent!.label}</div>
        )}

        <div style={{ position: "relative" as const, display: "flex", alignItems: "stretch", gap: "var(--ff-s1)" }}>
          {morphed && (
            <button
              className="ffbn-row ffbn-back"
              onClick={() => onSelect(items[0].key)}
              aria-label={"Back to " + items[0].label}
              style={{
                ...cell(false),
                flex: "0 0 auto",
                minWidth: "72px",
                // The one accent-FILLED control in this state. Filled rather
                // than merely coloured because it is the only way out of a bar
                // that has changed under the thumb, and a tinted outline reads
                // as "also an option" next to four siblings.
                background: "var(--ff-c10)",
                color: "#fff",
                fontWeight: 700,
              }}
            >
              <Ic name="chevron-left" size={21} color="#fff" />
              <span>Back</span>
            </button>
          )}
          {cells}
        </div>
      </nav>
    </>
  );
}
