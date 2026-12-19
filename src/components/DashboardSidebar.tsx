import React, { useState } from "react";
import { Ic, type IconName } from "@/components/Ic";
// cx and the .ffd-navsec rule both live in the ui/ sheet. Importing from
// uiStyles also injects it, which is what guarantees the caption is styled on
// a dashboard that happens to mount no other primitive.
import { cx } from "@/components/ui/uiStyles";
import { useNarrow } from "@/lib/useNarrow";

/**
 * `section` is the optional caption this item groups under. Items with no
 * section render as a plain column, exactly as before — Client and Contractor
 * have few enough items that captioning them would add structure where there
 * is none to communicate.
 *
 * It exists for Admin, which had TWELVE flat items: a 12-way decision every
 * time the owner opens the page, which is Hick's Law stated as a complaint
 * rather than a law. Four captioned groups make it four smaller decisions.
 * Grouping was chosen over shortening because an admin item is not optional —
 * Disputes still has to be reachable on the day there are no disputes.
 *
 * ⚠️ ORDER COMES FROM THE ARRAY, NOT FROM THE SECTION NAMES. Items are grouped
 * by first appearance, so an item placed out of order lands in whichever group
 * already opened, and does not start a second group with the same caption.
 * Keep each section's items contiguous in the array.
 */
export type SidebarItem = { key: string; label: string; icon: IconName; badge?: number; section?: string };

const COLLAPSE_KEY = "ff_sidebar_collapsed";

// Reusable Supabase-style left navigation for the dashboards.
// Desktop: a sticky column with icon + label rows (active row gets an orange
// left accent) that can be collapsed to a slim icon rail via a toggle at the
// bottom (remembered in localStorage). Narrow screens: collapses to a slim icon
// rail; tapping the ☰ menu button expands a labelled drawer that closes on
// selection.
//
// This is NAVIGATION ONLY, deliberately. It used to carry a footer of account
// actions plus the notification bell, and on a narrow screen the rail and the
// drawer render SIMULTANEOUSLY — so the bell mounted twice, opening two
// `supabase.channel("notif:"+userId)` subscriptions and two polls, with two
// independent `open` states. Account actions now live once, in the TopNav gear.
// Don't reintroduce a footer here.
export default function DashboardSidebar({
  items, active, onSelect, title,
}: {
  items: SidebarItem[];
  active: string;
  onSelect: (key: string) => void;
  title?: string;
}) {
  // The ONE chrome breakpoint (src/lib/useNarrow.ts). This used to be a local
  // `innerWidth < 780` plus a resize effect, duplicated verbatim in Skeleton's
  // railWidth() so the loading shell would land on the same geometry -- two
  // literals that stayed equal only until someone moved one of them.
  const narrow = useNarrow();
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(
    typeof window !== "undefined" && localStorage.getItem(COLLAPSE_KEY) === "1"
  );
  // Fixed-position label shown when hovering an icon in a collapsed/narrow rail
  // (rendered fixed so the rail's overflow can't clip it).
  const [tip, setTip] = useState<{ label: string; top: number; left: number } | null>(null);
  const showTip = (e: React.MouseEvent, label: string, labels: boolean) => {
    if (labels) return; // labels visible → no tooltip needed
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setTip({ label, top: r.top + r.height / 2, left: r.right + 8 });
  };
  const hideTip = () => setTip(null);

  const toggleCollapsed = () => setCollapsed(c => {
    const next = !c;
    try { localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0"); } catch { /* noop */ }
    return next;
  });


  const rowBase = (labels: boolean): React.CSSProperties => ({
    position:"relative" as const,
    display:"flex", alignItems:"center", gap: "var(--ff-s3)", width:"100%", textAlign:"left" as const,
    padding: labels ? ".62rem .8rem" : ".62rem 0", justifyContent: labels ? "flex-start" : "center",
    border:"none", cursor:"pointer", borderRadius:"10px",
    fontFamily:"'DM Sans',sans-serif", fontSize:".9rem",
    transition:"background .15s, color .15s",
  });

  const itemBtn = (it: SidebarItem, labels: boolean) => {
    const on = it.key === active;
    return (
      <button
        key={it.key}
        title={it.label}
        onClick={() => { onSelect(it.key); if (narrow) setExpanded(false); }}
        style={{
          ...rowBase(labels),
          background: on ? "rgba(var(--ff-accent-rgb), .13)" : "transparent",
          color: on ? "var(--ff-c10)" : "rgba(var(--ff-muted), .8)",
          fontWeight: on ? 600 : 500,
          boxShadow: on ? "inset 3px 0 0 var(--ff-c10)" : "none",
        }}
        onMouseEnter={e => { if (!on) e.currentTarget.style.background = "rgba(var(--ff-fg), .05)"; showTip(e, it.label, labels); }}
        onMouseLeave={e => { if (!on) e.currentTarget.style.background = "transparent"; hideTip(); }}
      >
        <Ic name={it.icon} size={18} color={on ? "var(--ff-c10)" : "currentColor"} />
        {labels && <span style={{ whiteSpace:"nowrap" as const, flex:1 }}>{it.label}</span>}
        {labels && it.badge ? (
          <span style={{ marginLeft:"auto", fontSize:".7rem", fontWeight:700, minWidth:"18px", textAlign:"center" as const, padding:".05rem .35rem", borderRadius:"999px", background: on ? "rgba(var(--ff-accent-rgb), .25)" : "rgba(var(--ff-fg), .1)", color: on ? "var(--ff-c10)" : "rgba(var(--ff-muted), .8)" }}>{it.badge}</span>
        ) : null}
        {/* Icon-only rail (mobile, and the collapsed desktop rail): there's no room
            for a label, but hiding the count entirely meant unread messages were
            invisible on a phone. Pin a small orange dot to the icon instead. */}
        {!labels && it.badge ? (
          <span
            aria-label={it.badge + " " + it.label}
            style={{
              position:"absolute" as const, top:".28rem", right:".5rem",
              minWidth:"16px", height:"16px", padding:"0 .22rem", boxSizing:"border-box" as const,
              display:"flex", alignItems:"center", justifyContent:"center",
              fontSize:".62rem", fontWeight:700, lineHeight:1,
              borderRadius:"999px", background:"var(--ff-c10)", color:"#fff",
            }}
          >{Number(it.badge) > 9 ? "9+" : it.badge}</span>
        ) : null}
      </button>
    );
  };

  const renderFooter = (labels: boolean) => {
    return (
      <div style={{ marginTop:"auto", display:"flex", flexDirection:"column" as const, gap: "var(--ff-s1)", paddingTop:".5rem" }}>
        {/* Desktop-only collapse / expand toggle */}
        {!narrow && (
          <button
            onClick={toggleCollapsed}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            style={{ ...rowBase(labels), background:"transparent", color:"rgba(var(--ff-muted), .55)", fontWeight:500 }}
            onMouseEnter={e => { e.currentTarget.style.background = "rgba(var(--ff-fg), .05)"; showTip(e, collapsed ? "Expand sidebar" : "Collapse sidebar", labels); }}
            onMouseLeave={e => { e.currentTarget.style.background = "transparent"; hideTip(); }}
          >
            <span style={{ fontSize:"1.15rem", lineHeight:1, display:"inline-flex", width:18, justifyContent:"center" }}>{collapsed ? "»" : "«"}</span>
            {labels && <span style={{ whiteSpace:"nowrap" as const, flex:1 }}>Collapse</span>}
          </button>
        )}
      </div>
    );
  };

  // Grouped by FIRST APPEARANCE, so the array's order is the screen's order and
  // a section name cannot open a second group further down. An unsectioned list
  // collapses to exactly one nameless group, which is why Client and Contractor
  // need no branch below.
  const groups = React.useMemo(() => {
    const out: Array<{ name?: string; items: SidebarItem[] }> = [];
    for (const it of items) {
      const last = out[out.length - 1];
      if (last && last.name === it.section) last.items.push(it);
      else out.push({ name: it.section, items: [it] });
    }
    return out;
  }, [items]);

  const renderNav = (labels: boolean) => (
    <div style={{ display:"flex", flexDirection:"column" as const, minHeight:"100%", gap: "var(--ff-s1)" }}>
      {narrow && (
        <button
          onClick={() => setExpanded(e => !e)} aria-label="Toggle menu" title="Menu"
          style={{ display:"flex", alignItems:"center", justifyContent: labels ? "flex-start" : "center", gap: "var(--ff-s3)", padding: labels ? ".55rem .8rem" : ".55rem 0", background:"transparent", border:"none", cursor:"pointer", marginBottom:".35rem", color:"rgba(var(--ff-muted), .85)" }}
        >
          <Ic name="menu" size={18} />
          {labels && <span style={{ fontWeight:600 }}>Menu</span>}
        </button>
      )}
      {title && labels && (
        <div style={{ fontSize:".68rem", textTransform:"uppercase" as const, letterSpacing:".12em", color:"rgba(var(--ff-muted), .45)", padding:"0 .8rem", margin:".2rem 0 .5rem" }}>{title}</div>
      )}
      <div style={{ display:"flex", flexDirection:"column" as const, gap: "var(--ff-s1)" }}>
        {groups.map((g, gi) => (
          <React.Fragment key={g.name ?? ("_" + gi)}>
            {g.name && (
              // Collapsed to the icon rail there is no room for the words, so
              // .ffd-rail turns the caption into the hairline it already
              // implies. Hiding it outright would merge the groups back into
              // one undifferentiated column of twelve icons, which is the
              // problem the sections exist to solve.
              <div
                className={cx("ffd-navsec", gi === 0 && "ffd-first", !labels && "ffd-rail")}
                aria-hidden={!labels || undefined}
              >{g.name}</div>
            )}
            {g.items.map(it => itemBtn(it, labels))}
          </React.Fragment>
        ))}
      </div>
      {renderFooter(labels)}
    </div>
  );

  const asideBase: React.CSSProperties = {
    position:"sticky", top:"3.75rem", alignSelf:"flex-start", height:"calc(100vh - 3.75rem)",
    overflowY:"auto" as const, borderRight:"var(--ff-hair-w) solid rgba(var(--ff-fg), .08)", background:"var(--ff-card-bg)",
    transition:"width .18s ease",
  };

  const tipEl = tip ? (
    <div style={{ position:"fixed", top:tip.top, left:tip.left, transform:"translateY(-50%)", zIndex:1000, background:"var(--ff-surface)", color:"var(--ff-text)", border:"var(--ff-hair-w) solid rgba(var(--ff-fg), .14)", borderRadius:"8px", padding:".3rem .6rem", fontSize:".78rem", fontWeight:500, fontFamily:"'DM Sans',sans-serif", whiteSpace:"nowrap" as const, boxShadow:"0 8px 24px rgba(0,0,0,.35)", pointerEvents:"none" as const }}>
      {tip.label}
    </div>
  ) : null;

  if (!narrow) {
    const w = collapsed ? "64px" : "232px";
    return <>{tipEl}<aside style={{ ...asideBase, width:w, flex:`0 0 ${w}`, padding: collapsed ? "1.1rem .4rem" : "1.1rem .7rem" }}>{renderNav(!collapsed)}</aside></>;
  }

  return (
    <>
      {tipEl}
      <aside style={{ ...asideBase, width:"56px", flex:"0 0 56px", padding:"1.1rem .4rem" }}>{renderNav(false)}</aside>
      {expanded && (
        <>
          <div onClick={() => setExpanded(false)} style={{ position:"fixed", inset:0, top:"3.75rem", background:"rgba(8,12,22,.5)", zIndex:900 }} />
          {/* bottom: 0 on a phone puts the LAST nav item under the home
              indicator, where a tap is a system gesture rather than a tap. The
              inset goes on this scroller's bottom padding, not on `bottom` —
              the drawer is a painted panel and lifting it would leave a
              transparent band at the foot of it. Same rule as
              FinishSignupBanner; the distinction is strip-vs-floater, and a
              full-height drawer is a strip. */}
          <div style={{ position:"fixed", top:"3.75rem", left:0, bottom:0, width:"min(216px, 80vw)", zIndex:901, background:"var(--ff-surface)", borderRight:"var(--ff-hair-w) solid rgba(var(--ff-fg), .12)", overflowY:"auto" as const, padding:"1.1rem .7rem calc(1.1rem + env(safe-area-inset-bottom, 0px))", boxShadow:"6px 0 28px rgba(0,0,0,.35)" }}>
            {renderNav(true)}
          </div>
        </>
      )}
    </>
  );
}
