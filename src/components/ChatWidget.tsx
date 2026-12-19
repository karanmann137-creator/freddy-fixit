import { useState, useRef, useEffect } from "react";
import { useLocation } from "wouter";

const SUPABASE_URL = "https://kvypmjxbbaaknvddwwai.supabase.co";
const ANON_KEY     = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imt2eXBtanhiYmFha252ZGR3d2FpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk3MTM3MTIsImV4cCI6MjA5NTI4OTcxMn0.5VMp6SerPxUUnnjr-43N29pHbh6kpgJc71USvL_Ooj4";

type Msg = { role: "user" | "assistant"; content: string };

const INITIAL: Msg[] = [
  { role: "assistant", content: "Hi! I'm Freddy 👋 I'm an automated AI assistant. I can help you book a repair, answer questions about the platform, or get you connected with a contractor. For a real person, email hello@freddyfixit.ca anytime." },
];

export default function ChatWidget() {
  const [location] = useLocation();
  const hideOn = ["/client-dashboard", "/contractor-dashboard", "/admin-dashboard"];
  const [open,     setOpen]     = useState(false);
  const [messages, setMessages] = useState<Msg[]>(INITIAL);
  const [input,    setInput]    = useState("");
  const [loading,  setLoading]  = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef  = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const openChat = () => setOpen(true);
    window.addEventListener("ff:open-chat", openChat);
    return () => window.removeEventListener("ff:open-chat", openChat);
  }, []);

  useEffect(() => {
    if (open) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [open, messages]);

  // On the dashboards we hide the floating bubble to keep things uncluttered,
  // but still allow the panel to open via the ff:open-chat event (e.g. a
  // contractor's "Request help → Chat with Freddy" button).
  const hideBubble = hideOn.some(p => location === p || location.startsWith(p + "/"));

  const send = async () => {
    const text = input.trim();
    if (!text || loading) return;

    const newMsgs: Msg[] = [...messages, { role: "user", content: text }];
    setMessages(newMsgs);
    setInput("");
    setLoading(true);

    try {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": ANON_KEY,
          "Authorization": `Bearer ${ANON_KEY}`,
        },
        body: JSON.stringify({
          messages: newMsgs.map(m => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await res.json();
      setMessages(prev => [
        ...prev,
        { role: "assistant", content: data.reply || "Sorry, I couldn't get a response. Try hello@freddyfixit.ca." },
      ]);
    } catch {
      setMessages(prev => [
        ...prev,
        { role: "assistant", content: "Something went wrong. Please try again or reach us at hello@freddyfixit.ca." },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  };

  return (
    <>
      {/* Chat panel */}
      {open && (
        <div style={{
          // max() against env(), but a SUM of the two bars. --ff-fsb-h
          // (FinishSignupBanner) and --ff-botnav-h (the client dashboard's phone
          // nav) are measured heights that each ALREADY include the safe-area
          // inset in their own bottom padding — so adding env() on top would
          // count the home indicator twice and leave a 34px gap under the panel.
          // They stack on each other though, so they add: max() picks whichever
          // is taller between "every bar that is up" and the bare gesture strip,
          // and both vars default to 0px where neither is mounted.
          // ⚠️ position:"fixed" is LOAD-BEARING and was dropped by c12d446 (the
          // mobile-edge pass) when this line was split to add the comment below.
          // Without it bottom/right/zIndex are all inert, so the panel fell into
          // normal flow at the top of the document and PUSHED THE WHOLE PAGE
          // DOWN when opened. Nothing threw, nothing failed typecheck, and the
          // offset properties still read as if they were doing something — which
          // is why it shipped. Never split this declaration off from its offsets.
          position: "fixed",
          bottom: "calc(5.5rem + max(var(--ff-fsb-h, 0px) + var(--ff-botnav-h, 0px), env(safe-area-inset-bottom, 0px)))",
          left: "1.5rem",
          // 360px + the 1.5rem left offset overflowed a 360px-wide phone.
          width: "min(360px, calc(100vw - 3rem))", maxHeight: "min(520px, calc(100vh - 9rem))",
          background: "var(--ff-bg)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .12)",
          borderRadius: "16px", display: "flex", flexDirection: "column",
          boxShadow: "0 20px 60px rgba(0,0,0,.6)", zIndex: 9999,
          fontFamily: "'DM Sans', sans-serif",
          overflow: "hidden",
        }}>
          {/* Header */}
          <div style={{
            padding: "1rem 1.25rem", background: "rgba(var(--ff-accent-rgb), .12)",
            borderBottom: "var(--ff-hair-w) solid rgba(var(--ff-fg), .08)",
            display: "flex", alignItems: "center", justifyContent: "space-between",
          }}>
            <div style={{ display: "flex", alignItems: "center", gap: ".75rem" }}>
              <div style={{
                width: 36, height: 36, borderRadius: "50%",
                background: "rgba(var(--ff-accent-rgb), .2)", border: "1px solid rgba(var(--ff-accent-rgb), .4)",
                display: "flex", alignItems: "center", justifyContent: "center",
                fontSize: "1.1rem",
              }}>🔧</div>
              <div>
                <div style={{ fontSize: ".9rem", fontWeight: 600, color: "var(--ff-text)" }}>Freddy</div>
                <div style={{ fontSize: ".72rem", color: "var(--ff-c10)", display: "flex", alignItems: "center", gap: ".3rem" }}>
                  <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#22c55e", display: "inline-block" }} />
                  AI assistant · Online
                </div>
              </div>
            </div>
            <button onClick={() => setOpen(false)} style={{
              background: "none", border: "none", cursor: "pointer",
              color: "rgba(var(--ff-muted), .5)", fontSize: "1.2rem", lineHeight: 1, padding: 4,
            }}>✕</button>
          </div>

          {/* Messages */}
          <div style={{
            flex: 1, overflowY: "auto", padding: "1rem",
            display: "flex", flexDirection: "column", gap: ".75rem",
            scrollbarWidth: "thin", scrollbarColor: "rgba(var(--ff-fg), .1) transparent",
          }}>
            {messages.map((m, i) => (
              <div key={i} style={{
                display: "flex",
                justifyContent: m.role === "user" ? "flex-end" : "flex-start",
              }}>
                <div style={{
                  maxWidth: "80%", padding: ".6rem .9rem",
                  borderRadius: m.role === "user" ? "12px 12px 2px 12px" : "12px 12px 12px 2px",
                  background: m.role === "user"
                    ? "linear-gradient(135deg, var(--ff-c10), #f09020)"
                    : "rgba(var(--ff-fg), .06)",
                  color: "var(--ff-text)",
                  fontSize: ".88rem", lineHeight: 1.5,
                  border: m.role === "assistant" ? "var(--ff-hair-w) solid rgba(var(--ff-fg), .08)" : "none",
                  whiteSpace: "pre-wrap",
                }}>
                  {m.content}
                </div>
              </div>
            ))}
            {loading && (
              <div style={{ display: "flex", justifyContent: "flex-start" }}>
                <div style={{
                  padding: ".6rem .9rem", borderRadius: "12px 12px 12px 2px",
                  background: "rgba(var(--ff-fg), .06)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .08)",
                  display: "flex", gap: ".3rem", alignItems: "center",
                }}>
                  {[0,1,2].map(j => (
                    <span key={j} style={{
                      width: 6, height: 6, borderRadius: "50%",
                      background: "var(--ff-c10)", opacity: .6,
                      animation: `bounce 1.2s ease-in-out ${j * 0.2}s infinite`,
                    }} />
                  ))}
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Input */}
          <div style={{
            padding: ".75rem 1rem", borderTop: "var(--ff-hair-w) solid rgba(var(--ff-fg), .08)",
            display: "flex", gap: ".5rem", alignItems: "center",
          }}>
            <input
              ref={inputRef}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={onKey}
              placeholder="Ask Freddy anything…"
              style={{
                flex: 1, padding: ".6rem .9rem",
                background: "rgba(var(--ff-fg), .06)", border: "var(--ff-hair-w) solid rgba(var(--ff-fg), .1)",
                borderRadius: "8px", color: "var(--ff-text)", fontFamily: "inherit",
                fontSize: ".88rem", }}
            />
            <button
              onClick={send}
              disabled={!input.trim() || loading}
              style={{
                padding: ".6rem .9rem", borderRadius: "8px", border: "none",
                background: input.trim() && !loading ? "var(--ff-c10)" : "rgba(var(--ff-fg), .08)",
                color: input.trim() && !loading ? "#fff" : "rgba(var(--ff-muted), .3)",
                cursor: input.trim() && !loading ? "pointer" : "default",
                fontFamily: "inherit", fontSize: ".88rem", fontWeight: 600,
                transition: "background .2s var(--ff-ease-out), color .2s var(--ff-ease-out)",
              }}
            >
              ↑
            </button>
          </div>

          {/* AI disclosure */}
          <div style={{
            padding: "0 1rem .6rem", textAlign: "center",
            fontSize: ".66rem", color: "rgba(var(--ff-muted), .4)", lineHeight: 1.4,
          }}>
            Freddy is an automated AI assistant and can make mistakes.
          </div>

          <style>{`
            @keyframes bounce {
              0%, 80%, 100% { transform: scale(0.8); opacity: 0.4; }
              40% { transform: scale(1.1); opacity: 1; }
            }
          `}</style>
        </div>
      )}

      {/* Floating bubble — hidden on dashboards, but the panel above can still
          be opened programmatically via the ff:open-chat event. */}
      {!hideBubble && (
      <button
        onClick={() => setOpen(o => !o)}
        aria-label={open ? "Close chat" : "Open chat"}
        style={{
          // Same arithmetic as the panel above — the bars sum, env() is the
          // max() alternative, and neither bar's height may have env() added to
          // it because each already contains the inset.
          // ⚠️ Same dropped position:"fixed" as the panel above — see that
          // comment. Unfixed, the bubble landed inline at the top of the page,
          // overlapping the logo in the nav.
          position: "fixed",
          bottom: "calc(1.5rem + max(var(--ff-fsb-h, 0px) + var(--ff-botnav-h, 0px), env(safe-area-inset-bottom, 0px)))",
          left: "1.5rem",
          width: 56, height: 56, borderRadius: "50%", border: "none",
          background: open ? "rgba(var(--ff-fg), .1)" : "linear-gradient(135deg, var(--ff-c10), var(--ff-accent-400))",
          color: "#fff", fontSize: open ? "1.2rem" : "1.4rem",
          cursor: "pointer", zIndex: 9999,
          boxShadow: "0 4px 20px rgba(var(--ff-accent-rgb), .5)",
          display: "flex", alignItems: "center", justifyContent: "center",
          // Named properties, not `all`. fontSize flips 1.4rem → 1.2rem when
          // this toggles, and `all` animated THAT — the glyph grew and shrank
          // over a quarter second every time the bubble was pressed, which is
          // the "something moves that shouldn't" defect rather than a curve
          // problem. Transitioning background alone leaves the swap instant.
          transition: "background .25s var(--ff-ease-out), box-shadow .25s var(--ff-ease-out)",
        }}
      >
        {open ? "✕" : "💬"}
      </button>
      )}
    </>
  );
}
