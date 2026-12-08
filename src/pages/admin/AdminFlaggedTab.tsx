// Extracted from src/pages/AdminDashboard.tsx on 2026-11-12 (mechanical move, no behaviour change).
// Props are exactly the parent-component values this tab reads.
//
// Reported messages were added here on 2026-12-07 (App Store guideline 1.2).
// ⚠️ THE TAB NOW HOLDS TWO LISTS THAT ARE NOT THE SAME KIND OF THING, and the
// layout exists to keep them apart:
//
//   Reports  — a PERSON asked for help. Apple expects a timely answer and
//              `platform_health_check()` check 12 `abuse_queue_clear` goes red
//              while one sits open. This half is a WORKLIST: it comes first and
//              every open row carries a control that files it.
//   Flags    — the chat guard's own catches. Nothing was delivered, there is
//              nothing to do, and an unread one costs nobody anything. This
//              half is a RECORD.
//
// They share one tab because both answer "what has gone wrong in a
// conversation", the owner looks in one place, and the two lists CANNOT
// overlap — a reported message was delivered, a flagged one never was.
//
// The 🎉 belongs to the flags and must never be allowed to speak for the
// reports: "Nothing has been blocked" over an unanswered report would be the
// congratulate-on-a-failed-read bug again, one list along.
import { DashCard, Pill, Button, ButtonRow } from "@/components/ui";
import { jobCode } from "@/lib/jobCode";

const when = (ts: string) =>
  new Date(ts).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" });

/** Quoted message body — the payload both lists exist to show. */
const quote: React.CSSProperties = {
  fontSize: ".85rem", lineHeight: 1.6, color: "var(--ff-text)", whiteSpace: "pre-wrap",
  background: "rgba(var(--ff-fg), .05)", borderLeft: "3px solid rgba(var(--ff-danger-rgb), .5)",
  borderRadius: 6, padding: "var(--ff-s2) var(--ff-s3)",
};

const pillRow: React.CSSProperties = {
  display: "flex", gap: "var(--ff-s1)", flexWrap: "wrap", margin: "var(--ff-s2) 0",
};

/** A name read off `profiles` can legitimately be NULL — never render "null". */
const nameOr = (n: string | null | undefined, fallback: string) => n?.trim() || fallback;

function RoleTag({ role }: { role?: string | null }) {
  return (
    <span style={{
      fontSize: ".72rem", fontWeight: 600, color: "rgba(var(--ff-muted), .55)",
      marginLeft: "var(--ff-s2)", textTransform: "capitalize" as const,
    }}>{role === "client" ? "homeowner" : (role || "user")}</span>
  );
}

export default function AdminFlaggedTab(props: {
  tabNote: (key: string, text: string) => import("react/jsx-runtime").JSX.Element | null;
  chatFlagsFailed: boolean;
  loadAll: () => Promise<void>;
  chatFlags: any[];
  /** Reported messages, unresolved first (the RPC orders them). */
  reports: any[];
  reportsFailed: boolean;
  /** Report id whose resolve write is in flight. */
  busyReport: string | null;
  resolveReport: (r: any, outcome: "actioned" | "dismissed") => void;
  s: { title: { fontSize: string; fontWeight: number; color: string; marginBottom: string; }; meta: { fontSize: string; color: string; marginBottom: string; }; };
}) {
  const { tabNote, chatFlagsFailed, loadAll, chatFlags, reports, reportsFailed, busyReport, resolveReport, s } = props;
  const open = reports.filter(r => !r?.resolved_at);
  return (
    <div>
            {tabNote("flagged", "Two lists. Messages a person reported come first — somebody asked for help, so each one needs filing even if there's nothing in it. Below that are messages the chat guard stopped before they reached anyone: the sender saw a note and could rewrite it, nothing was delivered, and that half is just the record.")}

            {/* ── Reported messages ─────────────────────────────────────────── */}
            <div style={{ ...s.title, marginTop: "var(--ff-s2)" }}>
              Reported messages{open.length > 0 ? " · " + open.length + " open" : ""}
            </div>

            {/* A failed read is not an empty queue. Said out loud here because
                the only thing worse than an unanswered report is a dashboard
                that implies there are none. */}
            {reportsFailed && (
              <p style={{ color:"var(--ff-warn)", fontSize:".9rem" }}>
                Couldn&rsquo;t load reported messages, so this list may be missing some &mdash; don&rsquo;t read it as an empty queue. <Button onClick={() => loadAll()}>Retry</Button>
              </p>
            )}
            {!reportsFailed && reports.length === 0 && (
              <p style={{ color:"rgba(var(--ff-muted), .45)" }}>No one has reported a message.</p>
            )}

            {reports.map(r => {
              const filed = !!r.resolved_at;
              return (
                /* `borderColor` is a LONGHAND on purpose — see the flags list
                   below. An open report gets the red edge; a filed one steps
                   back to the card's own hairline colour so the worklist reads
                   as the short list it should be. */
                <DashCard key={r.id} style={{ borderColor: filed ? "rgba(var(--ff-fg), .12)" : "rgba(var(--ff-danger-rgb), .3)" }}>
                  <div style={{ display:"flex", justifyContent:"space-between", gap:"var(--ff-s3)", flexWrap:"wrap", alignItems:"baseline" }}>
                    <div style={{ fontWeight:600, color:"var(--ff-text)" }}>
                      {nameOr(r.reporter_name, "Someone")}<RoleTag role={r.reporter_role} />
                      <span style={{ color:"rgba(var(--ff-muted), .55)", fontWeight:400 }}> reported </span>
                      {nameOr(r.reported_name, "someone")}<RoleTag role={r.reported_role} />
                    </div>
                    <div style={{ ...s.meta, color:"rgba(var(--ff-muted), .45)" }}>{when(r.created_at)}</div>
                  </div>

                  <div style={pillRow}>
                    <Pill tone={filed ? "neutral" : "danger"}>{String(r.reason || "other").replace(/_/g, " ")}</Pill>
                    {/* Context the owner needs BEFORE deciding, not after.
                        A block is the reporter's own act and is theirs to undo
                        in Settings — it is shown here so the owner knows the
                        conversation is already closed, never as something to
                        reverse from this screen. */}
                    {r.blocked_either_way && <Pill tone="warn">messages closed</Pill>}
                    {r.live_jobs > 0 && (
                      <Pill tone="warn">{r.live_jobs} job{r.live_jobs === 1 ? "" : "s"} under way</Pill>
                    )}
                  </div>

                  {/* What the reporter said in their own words, which is often
                      the only thing that explains the reason they picked. */}
                  {!!r.detail?.trim() && (
                    <div style={{ fontSize:".85rem", lineHeight:1.6, color:"rgba(var(--ff-muted), .8)", marginBottom:"var(--ff-s2)" }}>
                      &ldquo;{r.detail.trim()}&rdquo;
                    </div>
                  )}

                  <div style={quote}>{r.message_content}</div>

                  <div style={{ ...s.meta, marginTop:"var(--ff-s2)" }}>
                    {r.service || "Message"}
                    {r.job_id ? " · " + jobCode(r.job_id) : ""}
                    {!r.job_id && r.request_id ? " · bid-stage chat" : ""}
                  </div>

                  {filed ? (
                    <div style={{ ...s.meta, marginTop:"var(--ff-s2)", marginBottom:0 }}>
                      {r.outcome === "actioned" ? "Dealt with" : "Dismissed"} {when(r.resolved_at)}
                      {r.resolution?.trim() ? " — " + r.resolution.trim() : ""}
                    </div>
                  ) : (
                    <div style={{ marginTop:"var(--ff-s3)" }}>
                      <ButtonRow>
                        <Button
                          variant="primary"
                          disabled={busyReport === r.id}
                          onClick={() => resolveReport(r, "actioned")}
                        >Dealt with it</Button>
                        <Button
                          disabled={busyReport === r.id}
                          onClick={() => resolveReport(r, "dismissed")}
                        >Nothing in it</Button>
                      </ButtonRow>
                    </div>
                  )}
                </DashCard>
              );
            })}

            {/* ── Blocked by the chat guard ─────────────────────────────────── */}
            <div style={{ ...s.title, marginTop: "var(--ff-s6)" }}>Blocked by the chat guard</div>
            {/* The 🎉 below is why this one needed the flag most: on a failed
                read it congratulated the owner for a clean record the dashboard
                had never actually looked at. */}
            {chatFlagsFailed && (
              <p style={{ color:"var(--ff-warn)", fontSize:".9rem" }}>
                Couldn&rsquo;t load the blocked messages, so this list may be missing some. <Button onClick={() => loadAll()}>Retry</Button>
              </p>
            )}
            {!chatFlagsFailed && chatFlags.length === 0 && (
              <p style={{ color:"rgba(var(--ff-muted), .45)" }}>Nothing has been blocked. 🎉</p>
            )}
            {chatFlags.map(f => (
              /* A <DashCard> and NOT a <Row>: the payload is a quoted block of
                 the blocked message, which is the whole reason this record
                 exists. A Row has nowhere to put a pre-wrapped paragraph. The
                 only surviving style override is the red `borderColor` — a
                 LONGHAND, so `.ffd-card`'s own `var(--ff-hair-w)` width and
                 `solid` style survive it. Writing the `border` shorthand here
                 would silently take the edge back to 1px. */
              <DashCard key={f.message_id} style={{ borderColor:"rgba(var(--ff-danger-rgb), .3)" }}>
                <div style={{ display:"flex", justifyContent:"space-between", gap:".75rem", flexWrap:"wrap", alignItems:"baseline" }}>
                  <div style={{ fontWeight:600, color:"var(--ff-text)" }}>
                    {f.sender_name || "Someone"}
                    <span style={{ fontSize:".72rem", fontWeight:600, color:"rgba(var(--ff-muted), .55)", marginLeft: "var(--ff-s2)", textTransform:"capitalize" as const }}>
                      {f.sender_role || "user"}
                    </span>
                  </div>
                  <div style={{ ...s.meta, color:"rgba(var(--ff-muted), .45)" }}>
                    {new Date(f.created_at).toLocaleString("en-CA", { dateStyle:"medium", timeStyle:"short" })}
                  </div>
                </div>
                <div style={{ display:"flex", gap:".35rem", flexWrap:"wrap", margin:".5rem 0" }}>
                  {(f.flag_reasons ?? []).map((r: string) => (
                    <Pill key={r} tone="danger">{String(r).replace(/_/g, " ")}</Pill>
                  ))}
                </div>
                <div style={{
                  fontSize:".85rem", lineHeight:1.6, color:"var(--ff-text)", whiteSpace:"pre-wrap",
                  background:"rgba(var(--ff-fg), .05)", borderLeft:"3px solid rgba(var(--ff-danger-rgb), .5)",
                  borderRadius:6, padding:".6rem .75rem",
                }}>{f.content}</div>
                <div style={{ ...s.meta, marginTop:".55rem" }}>
                  {f.service || "Job"}
                  {f.client_name ? " · client " + f.client_name : ""}
                  {f.contractor_name ? " · pro " + f.contractor_name : ""}
                  {f.job_id ? " · " + jobCode(f.job_id) : ""}
                </div>
              </DashCard>
            ))}
          </div>
  );
}
