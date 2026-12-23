// Extracted from src/pages/ContractorDashboard.tsx on 2026-11-12 (mechanical move, no behaviour change).
// Props are exactly the parent-component values this tab reads.
import { DashCard, Group, Button, Sheet, Row, Pill, DeadEnd } from "@/components/ui";
import { Ic } from "@/components/Ic";
import { ffInp, historyIcon, historyRowTone, historyTone } from "./shared";
import { respShort } from "@/lib/respTime";
import { needsFor, pendingText, disabledText } from "@/lib/stripeRequirements";
import { money, cashoutBlockedNote, type PayoutStatus } from "@/lib/payoutAccount";

import type { JobExpense } from "@/components/JobExpenses";
export default function ContractorEarningsTab(props: {
  earn: any;
  s: { jobCard: { background: string; border: string; borderRadius: string; padding: string; marginBottom: string; cursor: string; }; btn: { minHeight: string; padding: string; background: string; border: string; borderRadius: string; color: string; fontFamily: string; fontSize: string; letterSpacing: string; cursor: string; }; primaryBtn: { minHeight: string; padding: string; background: string; color: string; border: string; borderRadius: string; boxShadow: string; fontFamily: string; fontSize: string; letterSpacing: string; cursor: string; }; earnCard: { background: string; border: string; borderRadius: string; padding: string; textAlign: "center"; }; chip: { padding: string; background: string; border: string; borderRadius: string; fontSize: string; color: string; display: string; margin: string; }; };
  // No `setRewindOpen` (2026-12-19) — the My Rewind button this tab owned is
  // gone, so the prop went with it rather than lingering as a setter nothing
  // calls. `noUnusedLocals` would not have caught an unused PROP; a prop whose
  // only consumer has been deleted is invisible to typecheck on both sides.
  goalInput: string;
  setGoalInput: import("react").Dispatch<import("react").SetStateAction<string>>;
  savingGoal: boolean;
  saveGoal: () => Promise<void>;
  totalEarned: number;
  contractor: any;
  myJobs: any[];
  streak: number;
  respMins: number | null;
  expensesFailed: boolean;
  expenses: JobExpense[];
  awaitingTotal: any;
  awaitingJobs: any[];
  stripeNeeds: { requirements: string[]; pending: string[]; disabled_reason: string | null; };
  busyStripe: boolean;
  setupPayouts: () => Promise<void>;
  // Cash out now. `payoutStatus === null` with `payoutFailed === false` is the
  // still-loading case and renders nothing; the two are deliberately separate
  // props because a failed read is not an empty balance.
  payoutStatus: PayoutStatus | null;
  payoutFailed: boolean;
  busyCashout: boolean;
  cashOut: () => Promise<void>;
  openPayoutDashboard: () => Promise<void>;
  reloadPayout: () => void;
  exportPayoutsCsv: () => void;
  netPayout: (job: any) => number | null;
  openPayoutStatement: (job: any) => void;
  openEarningsSummary: (year: number) => void;
  payoutYears: () => number[];
}) {
  const { earn, s, goalInput, setGoalInput, savingGoal, saveGoal, totalEarned, contractor, myJobs, streak, respMins, expensesFailed, expenses, awaitingTotal, awaitingJobs, stripeNeeds, busyStripe, setupPayouts, exportPayoutsCsv, netPayout, openPayoutStatement, openEarningsSummary, payoutYears, payoutStatus, payoutFailed, busyCashout, cashOut, openPayoutDashboard, reloadPayout } = props;
  return (
    (
          <div>
            {earn && (() => {
              const week = Number(earn.this_week || 0);
              const goal = Number(earn.weekly_goal || 0);
              const pct = goal > 0 ? Math.min(100, Math.round((week / goal) * 100)) : 0;
              const trend = Array.isArray(earn.trend) ? earn.trend : [];
              const peak = Math.max(1, ...trend.map((t: any) => Number(t.amount || 0)));
              return (
                <DashCard style={{ marginBottom:"1.5rem", background:"linear-gradient(135deg, rgba(var(--ff-accent-rgb), .10), rgba(var(--ff-fg),.03))", borderColor:"rgba(var(--ff-accent-rgb), .3)" }}>
                  {/* The "My Rewind" star button stood here, in the top-right of
                      this card, until 2026-12-19. It is gone from BOTH dashboards
                      now, by owner instruction, and the year-in-review becomes an
                      email with a share link instead — see docs/open-queued.md.

                      The wrapping flex row went with it: it existed only to push
                      the button to the far end of this header, so with one child
                      left it was `justify-content: space-between` over nothing.
                      **A layout container that exists to position a control is
                      part of that control** — leaving it behind is how a card ends
                      up with a shape nobody chose, and on a 380px phone a
                      `flex-wrap` row with one item still reserves its own line.
                      Delete the frame with the picture. */}
                  <div>
                    <div style={{ fontSize:".72rem", textTransform:"uppercase", letterSpacing:".1em", color:"rgba(var(--ff-muted), .5)" }}>This week</div>
                    <div style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"clamp(2rem,8vw,2.6rem)", letterSpacing:".02em", color:"var(--ff-c10)", lineHeight:1.05 }}>${week.toFixed(0)}</div>
                    <div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .6)" }}>{earn.jobs_this_week || 0} job{(earn.jobs_this_week===1)?"":"s"} paid out this week</div>
                  </div>

                  <div style={{ marginTop:"1.1rem" }}>
                    <div style={{ display:"flex", justifyContent:"space-between", fontSize:".74rem", color:"rgba(var(--ff-muted), .6)", marginBottom:".35rem" }}>
                      <span>Weekly goal</span>
                      <span>{goal > 0 ? `$${week.toFixed(0)} / $${goal.toFixed(0)} · ${pct}%` : "Set a goal to track your week"}</span>
                    </div>
                    {goal > 0 && (
                      <div style={{ height:"10px", borderRadius:"999px", background:"rgba(var(--ff-fg),.1)", overflow:"hidden" }}>
                        <div style={{ width:`${pct}%`, height:"100%", background: pct>=100 ? "var(--ff-success)" : "var(--ff-c10)", borderRadius:"999px", transition:"width .4s" }} />
                      </div>
                    )}
                    <div style={{ display:"flex", gap:".5rem", marginTop:".6rem", alignItems:"center" }}>
                      <input type="number" inputMode="numeric" placeholder="e.g. 1500" value={goalInput} onChange={e=>setGoalInput(e.target.value)} style={{ ...ffInp, maxWidth:"140px" }} />
                      <button style={{ ...s.btn }} disabled={savingGoal} onClick={saveGoal}>{savingGoal ? "Saving…" : (goal>0 ? "Update goal" : "Set goal")}</button>
                    </div>
                  </div>

                  {trend.length > 0 && (
                    <div style={{ marginTop:"1.3rem" }}>
                      <div style={{ fontSize:".72rem", textTransform:"uppercase", letterSpacing:".1em", color:"rgba(var(--ff-muted), .5)", marginBottom:".5rem" }}>Last 8 weeks</div>
                      <div style={{ display:"flex", alignItems:"flex-end", gap:".35rem", height:"70px" }}>
                        {trend.map((t: any, i: number) => {
                          const h = Math.round((Number(t.amount || 0) / peak) * 100);
                          const isNow = i === trend.length - 1;
                          return (
                            <div key={i} style={{ flex:1, display:"flex", flexDirection:"column", alignItems:"center", gap: "var(--ff-s1)" }} title={`${t.week}: $${Number(t.amount||0).toFixed(0)}`}>
                              <div style={{ width:"100%", height:`${Math.max(3,h)}%`, minHeight:"3px", background: isNow ? "var(--ff-c10)" : "rgba(var(--ff-accent-rgb), .4)", borderRadius:"4px 4px 0 0" }} />
                              <div style={{ fontSize:".58rem", color:"rgba(var(--ff-muted), .4)", whiteSpace:"nowrap" }}>{String(t.week).split(" ")[1]}</div>
                            </div>
                          );
                        })}
                      </div>
                      {(() => {
                        // Insight next to the chart — say what the numbers mean.
                        const nums = trend.map((t: any) => Number(t.amount || 0));
                        if (nums.length < 2) return null;
                        const cur = nums[nums.length - 1], prev = nums[nums.length - 2];
                        const best = Math.max(...nums);
                        if (best <= 0) return null;
                        let msg: string;
                        if (cur > 0 && cur >= best) msg = prev > 0 ? "Best week in 2 months — $" + cur.toFixed(0) + ", up " + Math.round(((cur - prev) / prev) * 100) + "% from last week." : "Best week in 2 months — $" + cur.toFixed(0) + ".";
                        else if (prev > 0 && cur > prev) msg = "Up " + Math.round(((cur - prev) / prev) * 100) + "% from last week — keep it rolling.";
                        else if (prev > 0 && cur < prev) msg = "$" + (prev - cur).toFixed(0) + " behind last week — one more job closes the gap.";
                        else msg = "Your best week was $" + best.toFixed(0) + " — that's the bar to beat.";
                        return (
                          <div style={{ marginTop:".65rem", display:"flex", alignItems:"center", gap:".4rem", fontSize:".8rem", color:"var(--ff-c10)", fontWeight:500 }}>
                            <Ic name="star" size={12} />{msg}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  <div style={{ display:"flex", gap:"1.5rem", marginTop:"1.3rem", flexWrap:"wrap" as const, fontSize:".82rem" }}>
                    <div><span style={{ color:"rgba(var(--ff-muted),.5)" }}>This month </span><strong style={{ color:"var(--ff-text)" }}>${Number(earn.this_month||0).toFixed(0)}</strong></div>
                    <div><span style={{ color:"rgba(var(--ff-muted),.5)" }}>Last month </span><strong style={{ color:"var(--ff-text)" }}>${Number(earn.last_month||0).toFixed(0)}</strong></div>
                    <div><span style={{ color:"rgba(var(--ff-muted),.5)" }}>This year </span><strong style={{ color:"var(--ff-text)" }}>${Number(earn.this_year||0).toFixed(0)}</strong></div>
                  </div>
                </DashCard>
              );
            })()}
            {(() => {
              /* ⚠️ A CARD THAT WOULD READ "—" IS NOT RENDERED (2026-12-20).
                 This grid was a fixed six, and three of them — Avg Rating,
                 Reliability Streak, Response Time — rendered an em dash until
                 the pro had finished jobs, been reviewed and bid on something.
                 So the FIRST thing a new contractor saw on the tab about their
                 money was half of it blank: three big orange dashes under three
                 labels, which reads as "we lost your numbers", not as "you
                 haven't earned any yet".

                 Hide-until-needed, same as every other control on this
                 dashboard. The first three cards always render, and that is the
                 distinction worth keeping: $0.00, 0 jobs and 0 active are
                 NUMBERS — they are the honest answer to the question the tab
                 asks — while "—" is an absence dressed up as an answer.

                 The grid is `auto-fit`, so three cards fill the row rather than
                 leaving holes where the other three were. It can never be
                 empty: the first three are unconditional.

                 The emoji went too (⭐ 🔥 ⚡ → <Ic>). They were inside the Bebas
                 value string, so they rendered in whatever the OS emoji face
                 is — a different typeface, a different weight and a colour that
                 ignores `--ff-c10` — in the one row of the page that is
                 supposed to be a set of matching numerals. There is no `flame`
                 glyph in Ic and a MISSING GLYPH RENDERS BLANK rather than
                 throwing, so the streak uses `check`, which is what the streak
                 counts anyway: jobs completed and confirmed in a row. */
              const cards: { v: any; l: string; tip?: string }[] = [
                { v: "$" + totalEarned.toFixed(2), l: "Total Earned" },
                { v: contractor?.total_jobs ?? 0, l: "Jobs Completed" },
                { v: myJobs.filter(j=>j.status==="assigned"||j.status==="in_progress").length, l: "Active Jobs" },
              ];
              // `n` is typed off Ic's own prop rather than `string`, so a glyph
              // that does not exist fails typecheck instead of rendering blank.
              const glyph = (n: React.ComponentProps<typeof Ic>["name"]) => <Ic name={n} size={15} color="var(--ff-c10)" style={{ marginRight:".25rem", verticalAlign:"baseline" }} />;
              if (contractor?.rating) cards.push({ v: <>{glyph("star")}{contractor.rating}</>, l: "Avg Rating" });
              if (streak > 0) cards.push({ v: <>{glyph("check")}{streak}</>, l: "Reliability Streak",
                tip: "Jobs in a row completed and confirmed with no claims — clients see pros they can count on." });
              if (respMins != null) cards.push({ v: <>{glyph("zap")}{respShort(respMins)}</>, l: "Response Time",
                tip: "Your typical time from a job being posted to your bid (last 120 days). Getting in early wins more jobs — most clients pick from the first estimates they see." });
              return (
                <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit,minmax(min(130px, 100%), 1fr))", gap:"1rem", marginBottom:"1.5rem" }}>
                  {cards.map(c => (
                    <div key={c.l} style={s.earnCard} title={c.tip}>
                      <div style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"clamp(1.4rem,5vw,1.7rem)", letterSpacing:".04em", lineHeight:1.1, color:"var(--ff-c10)", marginBottom: "var(--ff-s1)" }}>{c.v}</div>
                      <div style={{ fontSize:".72rem", textTransform:"uppercase", letterSpacing:".1em", color:"rgba(var(--ff-muted), .45)" }}>{c.l}</div>
                    </div>
                  ))}
                </div>
              );
            })()}
            {expensesFailed && (
              <div style={{ ...s.earnCard, marginBottom:"1.5rem", textAlign:"left" as const, borderColor:"rgba(var(--ff-danger-rgb), .3)" }}>
                <div style={{ fontSize:".85rem", color:"rgba(var(--ff-muted), .8)", lineHeight:1.5 }}>
                  We couldn't load your logged job costs just now, so your real-profit total isn't shown. Nothing has been lost — refresh the page to try again.
                </div>
              </div>
            )}
            {expenses.length > 0 && (() => {
              const totalCosts = expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
              const profit = totalEarned - totalCosts;
              const margin = totalEarned > 0 ? Math.round((profit / totalEarned) * 100) : null;
              return (
                <div style={{ ...s.earnCard, marginBottom:"1.5rem", textAlign:"left" as const }}>
                  <div style={{ fontSize:".72rem", textTransform:"uppercase" as const, letterSpacing:".1em", color:"rgba(var(--ff-muted), .45)", marginBottom:".4rem" }}>Real profit (after your job costs)</div>
                  <div style={{ display:"flex", gap:"1.4rem", flexWrap:"wrap" as const, fontSize:".85rem", color:"rgba(var(--ff-muted), .7)" }}>
                    <div>Earned <strong style={{ color:"var(--ff-text)" }}>{"$" + totalEarned.toFixed(2)}</strong></div>
                    <div>Job costs <strong style={{ color:"var(--ff-text)" }}>{"−$" + totalCosts.toFixed(2)}</strong></div>
                    <div>Est. profit <strong style={{ color: profit >= 0 ? "var(--ff-success)" : "var(--ff-danger)" }}>{"$" + profit.toFixed(2)}</strong>{margin != null && <span style={{ color:"rgba(var(--ff-muted), .5)" }}> ({margin}% margin)</span>}</div>
                  </div>
                  <div style={{ fontSize:".7rem", color:"rgba(var(--ff-muted), .4)", marginTop:".4rem" }}>Based on the costs you've logged on your jobs — private to you.</div>
                </div>
              );
            })()}
            {awaitingTotal > 0 && (
              <DashCard style={{ marginBottom:"1.5rem", borderColor:"rgba(var(--ff-accent-rgb), .35)", background:"rgba(var(--ff-accent-rgb), .06)" }}>
                <div style={{ display:"flex", alignItems:"center", gap:".6rem" }}>
                  <Ic name="key" size={16} color="var(--ff-c10)" />
                  <div>
                    <div style={{ fontSize:"1rem", fontWeight:600, color:"var(--ff-text)" }}>${awaitingTotal.toFixed(2)} coming your way</div>
                    {/* A job is collected in two charges now — a deposit to book you and
                        the balance when the work is done — so this total isn't all held
                        yet on every job. Say so plainly rather than promising "held". */}
                    <div style={{ fontSize:".8rem", color:"rgba(var(--ff-muted), .65)", lineHeight:1.45, marginTop:".1rem" }}>Your 93% payout across {awaitingJobs.length} active job{awaitingJobs.length === 1 ? "" : "s"}, after the 7% platform fee. Clients pay a deposit up front to book you and the balance once the work is done — every payment is held safely and released to you after the client confirms (or automatically after 3 days).</div>
                  </div>
                </div>
              </DashCard>
            )}
            <Group label="PAYOUTS">
              <DashCard style={{ marginBottom:0 }}>
              {contractor?.stripe_payouts_enabled ? (
                <div style={{ display:"flex", alignItems:"center", gap:".6rem", color:"var(--ff-success)", fontSize:".9rem" }}>
                  <Ic name="check" size={16} color="var(--ff-success)" />
                  <span>Connected — you're set up to receive payouts.</span>
                </div>
              ) : (
                <div>
                  <p style={{ color:"rgba(var(--ff-muted), .7)", fontSize:".88rem", marginBottom: "var(--ff-s4)", lineHeight:1.5 }}>
                    {contractor?.stripe_account_id
                      ? "Your payout account needs a few more details before you can be paid. Finish setup with Stripe below."
                      : "Connect a bank account through Stripe to get paid for completed jobs. Funds for each job are released to you after the client confirms the work is done."}
                  </p>
                  {needsFor(stripeNeeds.requirements).length > 0 && (
                    <div style={{ margin:"0 0 .9rem", padding:".75rem .85rem", borderRadius:"10px", background:"rgba(var(--ff-accent-rgb), .08)", border:"1px solid rgba(var(--ff-accent-rgb), .18)" }}>
                      <div style={{ fontSize:".78rem", fontWeight:600, color:"var(--ff-c10)", marginBottom: "var(--ff-s2)" }}>Stripe still needs:</div>
                      <ul style={{ margin:0, padding:0, listStyle:"none", display:"flex", flexDirection:"column" as const, gap: "var(--ff-s2)" }}>
                        {needsFor(stripeNeeds.requirements).map((n, i) => (
                          <li key={i}>
                            <span style={{ display:"block", fontSize:".82rem", fontWeight:600, color:"var(--ff-text)" }}>{n.label}</span>
                            <span style={{ display:"block", fontSize:".78rem", color:"rgba(var(--ff-muted), .75)", lineHeight:1.45 }}>{n.detail}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {pendingText(stripeNeeds.pending) && (
                    <p style={{ color:"rgba(var(--ff-muted), .7)", fontSize:".82rem", marginBottom: "var(--ff-s4)", lineHeight:1.5 }}>{pendingText(stripeNeeds.pending)}</p>
                  )}
                  {disabledText(stripeNeeds.disabled_reason) && (
                    <p style={{ color:"rgba(var(--ff-muted), .7)", fontSize:".82rem", marginBottom: "var(--ff-s4)", lineHeight:1.5 }}>{disabledText(stripeNeeds.disabled_reason)}</p>
                  )}
                  <button style={{ ...s.btn, background:"var(--ff-c10)", color:"#fff", border:"none" }} disabled={busyStripe} onClick={setupPayouts}>
                    {busyStripe ? "Opening Stripe…" : (contractor?.stripe_account_id ? "Finish payout setup" : "Set up payouts")}
                  </button>
                </div>
              )}
            </DashCard>
            </Group>
            {/* CASH OUT NOW — the Uber shape. Released payouts accrue in the
                contractor's own Stripe balance and Stripe's automatic schedule
                sweeps them to their bank for free in ~2 business days. This card
                is the optional "I want it now" on top, for 1% + $0.60 — exactly
                what Stripe charges us, no markup.

                MONEY: this card moves money that is ALREADY the contractor's. It
                touches none of the four payout guards — no transfer, no `jobs`
                row, and `funded_amount` / `fully_funded` are not reachable from
                here. See supabase/functions/payout-account/index.ts.

                THE THREE STATES, not two. Setup unfinished → render nothing: the
                PAYOUTS card directly above is already asking for exactly that,
                and two buttons for one problem is how someone presses the wrong
                one. Balance unreadable → DeadEnd, never "$0.00 available", which
                is the same sentence with the opposite meaning. Blocked for a
                reason we know → say it and render the control that clears it. */}
            {contractor?.stripe_payouts_enabled && (payoutFailed ? (
              <Group label="CASH OUT NOW">
                <DeadEnd
                  msg="We couldn't check your available balance just now."
                  onRetry={reloadPayout}
                />
              </Group>
            ) : payoutStatus ? (() => {
              const ps = payoutStatus;
              // Nothing to cash out, or setup is the real blocker — hide rather
              // than render a card whose only content is why it's useless.
              if (ps.reason === "below_minimum" || ps.reason === "setup_incomplete" || ps.reason === "no_account") return null;
              const note = cashoutBlockedNote(ps);
              return (
                <Group label="CASH OUT NOW">
                  <DashCard style={{ marginBottom:0, borderColor:"rgba(var(--ff-accent-rgb), .3)" }}>
                    <div style={{ display:"flex", alignItems:"flex-start", gap:"var(--ff-s2)", marginBottom:"var(--ff-s3)" }}>
                      <Ic name="zap" size={16} color="var(--ff-c10)" />
                      <div style={{ minWidth:0 }}>
                        <div style={{ fontFamily:"'Bebas Neue',sans-serif", fontSize:"clamp(1.6rem,6vw,2rem)", letterSpacing:".02em", color:"var(--ff-c10)", lineHeight:1.05 }}>
                          {money(ps.instant_net)}
                        </div>
                        <div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .65)", lineHeight:1.45 }}>
                          ready to cash out{ps.destination_label ? " to your " + ps.destination_label : ""}
                        </div>
                      </div>
                    </div>

                    {ps.instant_eligible ? (
                      <>
                        <button
                          style={{ ...s.primaryBtn, width:"100%" }}
                          disabled={busyCashout}
                          onClick={cashOut}
                        >
                          {busyCashout ? "Sending…" : "Cash out " + money(ps.instant_net) + " now"}
                        </button>
                        <div style={{ fontSize:".78rem", color:"rgba(var(--ff-muted), .65)", lineHeight:1.5, marginTop:"var(--ff-s3)" }}>
                          {/* The fee is whatever Stripe will actually take, read
                              back as gross − net, so this sentence cannot drift
                              from the charge. If platform pricing is unset the
                              fee is zero and we must not invent one. */}
                          {ps.instant_fee > 0
                            ? "Arrives in about 30 minutes. " + money(ps.instant_fee) + " fee — what our payment processor charges us, passed straight through. "
                            : "Arrives in about 30 minutes. "}
                          Or wait and it lands in your bank automatically in about 2 business days, free.
                        </div>
                        <div style={{ fontSize:".72rem", color:"rgba(var(--ff-muted), .45)", marginTop:"var(--ff-s1)" }}>
                          {ps.cashouts_left} of {ps.daily_cap} instant cash-outs left in any 24 hours.
                        </div>
                      </>
                    ) : (
                      <>
                        {note && (
                          <p style={{ color:"rgba(var(--ff-muted), .7)", fontSize:".85rem", margin:"0 0 var(--ff-s3)", lineHeight:1.5 }}>{note}</p>
                        )}
                        {/* The one control that clears "no debit card". Nothing
                            else in this app opens the Stripe dashboard, so
                            without this the reason above would be a dead end. */}
                        {ps.reason === "no_debit_card" && (
                          <button
                            style={{ ...s.btn, background:"var(--ff-c10)", color:"#fff", border:"none" }}
                            disabled={busyCashout}
                            onClick={openPayoutDashboard}
                          >
                            {busyCashout ? "Opening…" : "Add a debit card"}
                          </button>
                        )}
                      </>
                    )}
                  </DashCard>
                </Group>
              );
            })() : null)}
            {/* FOR YOUR BOOKKEEPING — the printable documents, gathered in one
                place rather than scattered through the tab. The year buttons come
                from payoutYears(), which lists only the calendar years that
                actually have a released payout in them, so there is no year
                picker that can be set to a year with nothing in it. */}
            <Group label="FOR YOUR BOOKKEEPING">
              <DashCard style={{ marginBottom:0 }}>
                <p style={{ color:"rgba(var(--ff-muted), .7)", fontSize:".88rem", margin:"0 0 .8rem", lineHeight:1.5 }}>
                  Printable records for your accountant. Each one opens in a new tab — press Print, then choose Save as PDF.
                </p>
                <div style={{ display:"flex", gap:".6rem", flexWrap:"wrap" as const }}>
                  {payoutYears().map(y => (
                    <button key={y} style={s.btn} onClick={() => openEarningsSummary(y)}>
                      <Ic name="download" size={13} style={{ marginRight:4 }} />{y} earnings summary
                    </button>
                  ))}
                </div>
                <p style={{ color:"rgba(var(--ff-muted), .5)", fontSize:".78rem", margin:".8rem 0 0", lineHeight:1.5 }}>
                  Gross job prices, platform commission and your net payout, with a line per job. A statement for a single job is on that job in your history below. Freddy Fix It doesn't collect or remit GST — add your GST/BN number on your Profile tab and it prints on both.
                </p>
              </DashCard>
            </Group>
            {/* JOB HISTORY — the caption moves OUT of the card.
                v1 put a 1.2rem orange Bebas title inside the card; a <Group>
                label sits above it at .78rem in muted ink, which is the same
                geometry every list on the client side now uses. The CSV button
                goes in Group's `action` slot rather than a bespoke flex header,
                so the caption row can't drift out of alignment with the others.

                ── Why the payout keeps its own ink ────────────────────────
                `netPayout` is the one number on this screen that is money the
                pro ALREADY HAS. It is passed as `amount`, which `<Row>` renders
                in the brighter `.ffu-amt` ink, and the estimate it was derived
                from drops into `sub` beside the date — v1 stacked three
                differently-sized lines in a right-aligned column, which read as
                three separate facts rather than one number with its provenance. */}
            <Group label="JOB HISTORY" action={myJobs.length > 0 ? (
              <Button variant="ghost" onClick={exportPayoutsCsv}>
                <Ic name="download" size={13} style={{ marginRight:".3rem" }} />CSV
              </Button>
            ) : undefined}>
              <Sheet>
                {myJobs.length === 0 ? (
                  <Row icon="clipboard-list" tone="neutral" title="NO JOBS YET" sub="Jobs you win show up here once they're underway." />
                ) : myJobs.map(job => {
                  const net = netPayout(job);
                  const detail = new Date(job.created_at).toLocaleDateString()
                    + (job.amount ? (net != null ? " · $" + job.amount + " estimate" : "") : " · price TBD");
                  return (
                    <Row
                      key={job.id}
                      icon={historyIcon(job.status)}
                      tone={historyRowTone(job.status)}
                      title={job.request?.service_needed ?? "Job"}
                      sub={detail}
                      amount={net != null ? "$" + net.toFixed(2) : (job.amount ? "$" + job.amount : undefined)}
                      right={
                        <div style={{ display:"flex", alignItems:"center", gap:".4rem" }}>
                          <Pill tone={historyTone(job.status)}>{job.status.replace("_"," ")}</Pill>
                          {/* Only offered where there is a trustworthy payout figure
                              to print — a wrong number on a tax record is worse than
                              no document. */}
                          {net != null && (
                            <Button
                              variant="ghost"
                              onClick={() => openPayoutStatement(job)}
                              title="Printable payout statement"
                              aria-label={"Payout statement for " + (job.request?.service_needed ?? "this job")}
                            >
                              <Ic name="download" size={13} />
                            </Button>
                          )}
                        </div>
                      }
                    />
                  );
                })}
              </Sheet>
            </Group>
          </div>
        )
  );
}
