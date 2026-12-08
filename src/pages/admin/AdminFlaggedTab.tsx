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
import FadeImg from "@/components/FadeImg";
import { Sk } from "@/components/Skeleton";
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

/**
 * The reported attachment, or an honest sentence about why it is not here.
 *
 * ⚠️ THE THREE OUTCOMES MUST LOOK DIFFERENT, WHICH IS THE WHOLE REASON THIS IS
 * A COMPONENT AND NOT AN `<img>`. Signed → the picture. Asked and refused →
 * "the picture is no longer available", because a bid-thread object stops being
 * readable the moment its request is deleted (`bid_media_select` keys off the
 * message row and has no admin branch) and the admin needs to know that the
 * report is thin rather than that the photo was innocent. Not asked yet → a
 * skeleton. Rendering nothing for the middle case is how this surface failed in
 * the first place: a report about a photo that showed no photo and said nothing
 * about why reads as a report about nothing.
 *
 * The PATH is still shown when there is no picture — it is what makes a support
 * conversation about a specific object possible, and it is not a secret: an
 * object path is not a signature.
 */
function ReportedMedia({ path, type, url }: {
  path: string;
  type?: string | null;
  /** undefined = not asked yet. null = asked, no URL. string = signed. */
  url: string | null | undefined;
}) {
  if (url === undefined) {
    return (
      <div aria-busy="true" style={{ marginBottom: "var(--ff-s2)" }}>
        <span className="ff-sr-only">Loading the reported attachment</span>
        <Sk w={200} h={140} r={6} />
      </div>
    );
  }
  if (url === null) {
    return (
      <div style={{
        fontSize: ".8rem", lineHeight: 1.55, color: "var(--ff-warn)",
        marginBottom: "var(--ff-s2)",
      }}>
        A {type === "video" ? "video" : "photo"} was reported, but it can no longer be
        opened from here.{" "}
        <span style={{ color: "rgba(var(--ff-muted), .5)", wordBreak: "break-all" }}>{path}</span>
      </div>
    );
  }
  return (
    <div style={{ marginBottom: "var(--ff-s2)" }}>
      {type === "video" ? (
        <video src={url} controls playsInline
          style={{ maxWidth: "100%", maxHeight: 320, borderRadius: 6, display: "block" }} />
      ) : (
        <a href={url} target="_blank" rel="noreferrer">
          <FadeImg src={url} alt="The reported attachment"
            style={{ maxWidth: "100%", maxHeight: 320, borderRadius: 6, display: "block" }} />
        </a>
      )}
    </div>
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
  /**
   * Signed URLs for reported attachments, keyed by the snapshotted path.
   * A string is signed, **null** is "asked and could not get it", and a MISSING
   * key is "not asked yet". Those last two must read differently on screen.
   */
  reportMedia: Record<string, string | null>;
  /** Report id whose resolve write is in flight. */
  busyReport: string | null;
  resolveReport: (r: any, outcome: "actioned" | "dismissed") => void;
  s: { title: { fontSize: string; fontWeight: number; color: string; marginBottom: string; }; meta: { fontSize: string; color: string; marginBottom: string; }; };
}) {
  const { tabNote, chatFlagsFailed, loadAll, chatFlags, reports, reportsFailed, reportMedia, busyReport, resolveReport, s } = props;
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

                  {/* What was actually sent. ⚠️ THIS BLOCK USED TO BE A BARE
                      `{r.message_content}` AND A REPORTED PHOTO RENDERED AS AN
                      EMPTY RED-EDGED BOX — chat media is a `messages` row with
                      an `attachment_path`, and a photo sent on its own carries
                      `content = ''`. Everything upstream reported success and
                      the one fact the queue exists to carry was missing. The
                      writer now normalises that empty string to NULL, so the
                      "no text" line below is a null test and not a `|| ""`. */}
                  <div style={quote}>
                    {!!r.attachment_path && (
                      <ReportedMedia
                        path={r.attachment_path}
                        type={r.attachment_type}
                        url={reportMedia[r.attachment_path]}
                      />
                    )}
                    {r.message_content?.trim()
                      ? r.message_content
                      : <span style={{ color:"rgba(var(--ff-muted), .5)", fontStyle:"italic" }}>
                          {r.attachment_path
                            ? "No message with it."
                            : "The message had no text in it."}
                        </span>}
                  </div>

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
