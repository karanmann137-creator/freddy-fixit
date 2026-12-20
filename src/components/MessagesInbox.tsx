// The Messages tab on both dashboards — every conversation in one list.
//
// Deliberately a DUMB component. It renders whatever `my_conversations()`
// returned and hands a row back on tap; it never queries, never counts and
// never decides what "unread" means. The dashboard owns the `useConversations`
// hook, so the sidebar badge and this list are literally the same array and
// can't disagree.
//
// Rows are keyed through `conversationKey()` — job rows by job_id (what the chat
// drawer opens and what `mark_job_read` clears), bid rows by (request, pro),
// since a client holds one thread per bidder on the same request.
//
// It renders BOTH halves of the inbox now: job threads from `my_conversations()`
// and pre-hire bid threads from `my_bid_threads()`, already adapted to this same
// row shape by `src/lib/bidThreads.ts`. This component still doesn't know the
// difference beyond one chip — the dashboard merges the lists and decides which
// drawer a tap opens.

// No `Ic` import any more — the only glyph on a row was the map pin beside the
// location, and the location came off the row on 2026-12-19. `noUnusedLocals` in
// tsconfig.check.json makes that removal mandatory rather than tidy.
import { SkRow } from "@/components/Skeleton";
import { conversationKey, inboxTime, type Conversation } from "@/lib/chatUnread";

/** "Sam R." / a company name / a sensible fallback — never a blank row. */
export function partyName(c: Conversation): string {
  if (c.other_company || c.other_name) return (c.other_company || c.other_name) as string;
  // Nobody is hired at bid stage, so "Your contractor" would be a small lie on a
  // row whose whole point is that the client is still choosing.
  if (c.kind === "bid") return c.i_am === "client" ? "A contractor who bid" : "A client";
  return c.i_am === "client" ? "Your contractor" : "Your client";
}

/**
 * THE HEADLINE OF A ROW IS THE JOB, NOT THE PERSON (2026-12-19).
 *
 * It used to be the person, with the service name demoted to a grey chip on the
 * third line beside the location. The owner's words were: "so they know which
 * job the messages are coming from". A client holds one thread per bidder on the
 * same request, so at bid stage the person is the LEAST distinguishing thing on
 * the row — five rows reading "A contractor who bid" over the same snippet is a
 * list you cannot navigate. The job is what tells them apart.
 *
 * Fallback is never blank and never a uuid: a bid thread with no service text
 * is still honestly "a job you're getting estimates on".
 */
function threadTitle(c: Conversation): string {
  if (c.service_needed) return c.service_needed;
  return c.kind === "bid" ? "A job you're getting estimates on" : "Your job";
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export default function MessagesInbox({
  conversations, loading, error, onOpen, onRetry, meId,
}: {
  conversations: Conversation[];
  loading: boolean;
  error?: boolean;
  onOpen: (c: Conversation) => void;
  onRetry?: () => void;
  meId?: string | null;
}) {
  const card: React.CSSProperties = {
    background: "var(--ff-card-bg)",
    border: "var(--ff-hair-w) solid var(--ff-card-border)",
    borderRadius: "12px",
    padding: "clamp(1rem, 4vw, 1.5rem)",
  };

  if (loading) {
    return (
      <div style={card} aria-busy="true">
        <span className="ff-sr-only">Loading your messages</span>
        <SkRow /><SkRow /><SkRow />
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ ...card, borderColor: "rgba(239,68,68,.35)", background: "rgba(239,68,68,.08)" }}>
        <p style={{ color: "var(--ff-text)", fontSize: ".9rem", margin: 0 }}>
          We couldn't load your messages just now.
        </p>
        {onRetry && (
          <button
            onClick={onRetry}
            style={{
              marginTop: "var(--ff-s3)", padding: ".5rem .9rem", borderRadius: "8px", cursor: "pointer",
              background: "rgba(var(--ff-accent-rgb), .14)", border: "1px solid rgba(var(--ff-accent-rgb), .4)",
              color: "var(--ff-text)", fontFamily: "inherit", fontSize: ".85rem",
            }}
          >Try again</button>
        )}
      </div>
    );
  }

  if (!conversations.length) {
    return (
      <div style={{ ...card, textAlign: "center" }}>
        <div style={{ fontSize: "1.6rem", marginBottom: ".4rem" }}>💬</div>
        <h2 style={{
          fontFamily: "'Bebas Neue', sans-serif", fontSize: "1.5rem", lineHeight: 1.1,
          letterSpacing: ".01em", color: "var(--ff-text)", margin: "0 0 .35rem",
        }}>No conversations yet</h2>
        <p style={{ fontSize: ".88rem", color: "rgba(var(--ff-muted), .7)", margin: 0 }}>
          Questions before anyone is hired, and everything once a job is underway, all land
          here — messages, photos, running late.
        </p>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: ".55rem" }}>
      {conversations.map(c => {
        const name = partyName(c);
        const unread = c.unread > 0;
        // A snippet the reader sent reads oddly without a marker, and an
        // attachment-only message has no text at all.
        const mine = !!meId && c.last_sender_id === meId;
        const snippet = c.last_snippet
          ? (mine ? "You: " : "") + c.last_snippet
          : c.last_has_attachment ? (mine ? "You sent a photo" : "Sent a photo")
          : "No messages yet — say hello";

        return (
          <button
            key={conversationKey(c)}
            onClick={() => onOpen(c)}
            style={{
              display: "flex", alignItems: "flex-start", gap: ".75rem", width: "100%",
              textAlign: "left", cursor: "pointer", fontFamily: "inherit",
              padding: "clamp(.7rem, 3vw, .9rem)", borderRadius: "12px",
              background: unread ? "rgba(var(--ff-accent-rgb), .08)" : "var(--ff-card-bg)",
              border: unread ? "1px solid rgba(var(--ff-accent-rgb), .18)" : "1px solid var(--ff-card-border)",
            }}
          >
            <div style={{
              width: 40, height: 40, borderRadius: "50%", flexShrink: 0,
              background: "rgba(var(--ff-accent-rgb), .16)", border: "1px solid rgba(var(--ff-accent-rgb), .3)",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontFamily: "'Bebas Neue', sans-serif", fontSize: "1rem", letterSpacing: ".04em",
              color: "var(--ff-c10)",
            }}>{initials(name)}</div>

            <div style={{ flex: 1, minWidth: 0 }}>
              {/* Line 1 — WHICH JOB, plus the time. */}
              <div style={{ display: "flex", alignItems: "baseline", gap: ".5rem" }}>
                <span style={{
                  flex: 1, minWidth: 0, color: "var(--ff-text)", fontSize: ".92rem",
                  fontWeight: unread ? 600 : 500,
                  overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
                }}>{threadTitle(c)}</span>
                <span style={{ flexShrink: 0, fontSize: ".72rem", color: "rgba(var(--ff-muted), .5)" }}>
                  {inboxTime(c.last_message_at)}
                </span>
              </div>

              {/* Line 2 — WHO, and whether anyone is hired yet. The two belong on
                  one line: "Before hiring" is a fact about this person's standing
                  on this job, not a separate attribute of the row. */}
              <div style={{
                marginTop: ".1rem", display: "flex", alignItems: "center", gap: ".4rem",
                minWidth: 0, fontSize: ".78rem", color: "rgba(var(--ff-muted), .65)",
              }}>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
                {/* A bid row is a conversation about a job that doesn't exist yet, so
                    it carries no schedule, no payment and no agreement. Saying so on
                    the row is what stops it reading as a job the reader has lost. */}
                {c.kind === "bid" && (
                  <span style={{
                    padding: ".14rem .45rem", borderRadius: 999, flexShrink: 0, fontSize: ".7rem",
                    background: "rgba(var(--ff-accent-rgb), .12)", border: "1px solid rgba(var(--ff-accent-rgb), .28)",
                    color: "var(--ff-c10)", fontWeight: 600, whiteSpace: "nowrap",
                  }}>Before hiring</span>
                )}
              </div>

              {/* Line 3 — the preview. */}
              <div style={{
                marginTop: ".2rem", fontSize: ".82rem", lineHeight: 1.45,
                color: unread ? "var(--ff-text)" : "rgba(var(--ff-muted), .55)",
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
              }}>{snippet}</div>

              {/* The location was a fourth line on every row and answered a question
                  nobody asks of their own inbox — they know where their own house is,
                  and on a bid row the pro's area is on the bid card where it affects
                  the decision. Dropped 2026-12-19 with the three-state rule in mind:
                  this is "not needed yet → hide", not a failed read. */}
            </div>

            {unread && (
              <span style={{
                flexShrink: 0, minWidth: 20, height: 20, padding: "0 .35rem",
                borderRadius: 999, background: "var(--ff-c10)", color: "#fff",
                fontSize: ".7rem", fontWeight: 700,
                display: "flex", alignItems: "center", justifyContent: "center",
              }}>{c.unread > 9 ? "9+" : c.unread}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
