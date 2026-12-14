import { useEffect, useState } from "react";
import { IconActivity, IconAlertTriangle, IconArrowRight, IconPlug, IconRefresh, IconX } from "@tabler/icons-react";
import { api, ago, type CallRow, type Sources as S } from "../lib/api";
import { Spinner } from "../components/bits";
import { OneLink } from "./Setup";

import { appLogo } from "../components/AppsDialog";
const TITLE: Record<string, string> = { exa: "Exa", firecrawl: "Firecrawl", apollo: "Apollo", hunter: "Hunter", "zero-bounce": "ZeroBounce" };

export function Sources() {
  const [s, setS] = useState<S | null>(null);
  const load = () => api<S>("/sources").then(setS);
  useEffect(() => { void load(); }, []);
  return (
    <>
      <div className="topbar">
        <div className="topbar-title"><IconPlug size={16} /><span>Sources</span></div>
        <span className="spacer" />
        <button className="btn" onClick={load}><IconRefresh size={14} />Refresh</button>
        <OneLink className="btn primary" href="/api/one/authorize">Change apps in One</OneLink>
      </div>
      <div style={{ flex: 1, overflowY: "auto" }}>
        {!s ? <div className="empty"><Spinner size={18} /></div> : (
          <div style={{ maxWidth: 920, margin: "0 auto", padding: "36px 24px 64px", display: "flex", flexDirection: "column", gap: 28 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <h1 className="serif" style={{ fontWeight: 400, fontSize: 28, letterSpacing: "-0.02em", margin: 0 }}>Your apps, through One</h1>
              <p className="muted" style={{ margin: 0, lineHeight: 1.5, maxWidth: 620 }}>Each step uses the first connected app that can do it. If one runs out of credits or has no API access, Scout moves to the next. Every call runs on your own account, read only.</p>
            </div>
            <div className="card" style={{ overflow: "hidden" }}>
              {s.jobs.map((j, i) => {
                const app = j.app;
                return (
                  <div key={j.job} style={{ display: "flex", alignItems: "center", gap: 16, padding: "14px 16px", borderTop: i ? "1px solid var(--border-light)" : 0 }}>
                    <span className="faint tabular mono" style={{ width: 18 }}>{i + 1}</span>
                    <span style={{ width: 200, fontWeight: 500 }}>{j.label}</span>
                    <IconArrowRight size={14} style={{ color: "var(--font-light)" }} />
                    {app ? <span className="status" style={{ fontWeight: 500 }}><img src={appLogo(app)} alt="" width={18} height={18} />{TITLE[app] ?? app}</span>
                      : <span className="status" style={{ color: "var(--amber)" }}><IconAlertTriangle size={15} />No app for this yet</span>}
                    <span className="spacer" />
                    <span className="faint hide-sm" style={{ fontSize: 12 }}>Can use: {j.options.join(", ")}</span>
                  </div>
                );
              })}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 12 }}>
              {s.apps.map((a, i) => (
                <div key={`${a.platform}-${i}`} className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10, borderColor: a.paused ? "color-mix(in srgb, var(--amber) 40%, var(--border-medium))" : undefined }}>
                  <div className="status"><img src={appLogo(a.platform)} alt="" width={22} height={22} /><span style={{ fontWeight: 600, fontSize: 14 }}>{a.title}</span><span className="spacer" /><span className="dot" style={{ background: a.paused ? "var(--amber)" : "var(--accent)" }} /></div>
                  <div className="muted">{a.jobs.join(" · ") || "Not used by Scout"}</div>
                  <div className="status" style={{ gap: 6 }}><span className={`tag ${a.access === "Read only" ? "green" : "amber"}`}>{a.access}</span>{a.account && <span className="faint ellipsis" style={{ fontSize: 12 }}>{a.account}</span>}</div>
                  <div className="faint" style={{ fontSize: 12 }}>{a.paused ? <span style={{ color: "var(--amber)" }}>Set aside: {a.paused}</span> : a.calls ? `${a.calls} ${a.calls === 1 ? "call" : "calls"} · last ${ago(a.lastUsed)}` : "Read only · not used yet"}</div>
                </div>
              ))}
              {s.asked.filter((m) => !m.connected).map((m) => (
                <div key={m.platform} className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10, borderStyle: "dashed" }}>
                  <div className="status"><img src={appLogo(m.platform)} alt="" width={22} height={22} style={{ filter: "grayscale(1)", opacity: 0.7 }} /><span style={{ fontWeight: 600, fontSize: 14 }}>{m.title}</span></div>
                  <div className="muted">{m.jobs.join(" · ")}</div>
                  <span className="tag dashed" style={{ alignSelf: "flex-start" }}>Not connected</span>
                </div>
              ))}
              {s.apps.length === 0 && <div className="muted">No apps reached Scout yet. Press Change apps in One to connect them.</div>}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

/** What a refusal means, in plain words. */
function explain(r: CallRow): string | null {
  const n = r.note ?? "";
  if (r.ok) return null;
  if (r.status === 429 || /rate limit/i.test(n)) return "The app asked Scout to slow down. Scout paused that app, waited the time it asked for, and tried again by itself.";
  if (/not included in your|API_INACCESSIBLE|ACCESS_DENIED/i.test(n)) return "This account's plan has no API access. Scout set it aside and used the next app that can do the job.";
  if (r.status === 402 || /credits/i.test(n)) return "The app is out of credits. Scout set it aside for this run.";
  if (r.status === 403) return "One refused the call: it is outside the access you gave Scout, so it never reached the app.";
  if (/certificate|SSL|TLS/i.test(n)) return "That website's security certificate is broken, so it could not be read. The company is judged from what else Scout found.";
  if (r.status >= 500) return "The app had a problem on its side. Scout moved on.";
  return null;
}

export function Activity() {
  const [rows, setRows] = useState<CallRow[] | null>(null);
  const [sel, setSel] = useState<CallRow | null>(null);
  useEffect(() => { const l = () => api<{ calls: CallRow[] }>("/calls").then((r) => setRows(r.calls)); void l(); const t = setInterval(l, 4000); return () => clearInterval(t); }, []);
  return (
    <>
      <div className="topbar"><div className="topbar-title"><IconActivity size={16} /><span>Logs</span></div><span className="spacer" /><span className="faint hide-sm">Every call Scout made through One, newest first</span></div>
      <div className="table-wrap">
        {!rows ? <div className="empty"><Spinner size={18} /></div> : rows.length === 0 ? <div className="empty"><p>No calls yet.</p></div> : (
          <div className="table">
            <div className="tr head">
              <div className="th" style={{ width: 110, position: "sticky", left: 0 }}>When</div>
              <div className="th" style={{ width: 150 }}>App</div>
              <div className="th" style={{ width: 260 }}>Action</div>
              <div className="th" style={{ width: 110 }}>Result</div>
              <div className="th" style={{ width: 80 }}>Time</div>
              <div className="th grow" style={{ width: 300 }}>Note</div>
            </div>
            {rows.map((r) => (
              <div key={r.id} className={`tr row ${sel?.id === r.id ? "selected" : ""}`} onClick={() => setSel(r)}>
                <div className="td faint tabular" style={{ width: 110 }}>{new Date(r.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" })}</div>
                <div className="td" style={{ width: 150 }}><span className="status"><img src={appLogo(r.platform)} alt="" width={14} height={14} />{TITLE[r.platform] ?? r.platform}</span></div>
                <div className="td" style={{ width: 260 }}><span className="ellipsis">{r.action.split(" · ").pop()}</span></div>
                <div className="td" style={{ width: 110 }}><span className="status"><span className="dot" style={{ background: r.ok ? "var(--accent)" : r.status === 429 ? "var(--amber)" : "var(--red)" }} />{r.ok ? "OK" : r.status ? `Refused ${r.status}` : "Failed"}</span></div>
                <div className="td faint tabular" style={{ width: 80 }}>{r.ms < 1000 ? `${r.ms}ms` : `${(r.ms / 1000).toFixed(1)}s`}</div>
                <div className="td grow faint" style={{ width: 300 }}><span className="ellipsis" title={r.note ?? ""}>{r.note}</span></div>
              </div>
            ))}
          </div>
        )}
      </div>
      {sel && (
        <div className="panel" style={{ width: 480 }}>
          <div className="panel-head">
            <img src={appLogo(sel.platform)} alt="" width={20} height={20} />
            <span style={{ fontWeight: 600 }} className="ellipsis">{sel.action}</span>
            <span className="spacer" />
            <button className="icon-btn" onClick={() => setSel(null)}><IconX size={16} /></button>
          </div>
          <div className="panel-body">
            <div className="field-grid">
              <span className="field-label">Result</span><span className="field-value status"><span className="dot" style={{ background: sel.ok ? "var(--accent)" : sel.status === 429 ? "var(--amber)" : "var(--red)" }} />{sel.ok ? "OK" : sel.status ? `Refused with ${sel.status}` : "Failed before an answer"}</span>
              <span className="field-label">When</span><span className="field-value">{new Date(sel.at).toLocaleString()}</span>
              <span className="field-label">Took</span><span className="field-value tabular">{sel.ms < 1000 ? `${sel.ms} ms` : `${(sel.ms / 1000).toFixed(1)} s`}</span>
              <span className="field-label">App</span><span className="field-value">{TITLE[sel.platform] ?? sel.platform}{sel.connection_key && <span className="faint">· account …{sel.connection_key.slice(-4)}</span>}</span>
              {sel.run_id && <><span className="field-label">Run</span><span className="field-value mono" style={{ fontSize: 12 }}>{sel.run_id}</span></>}
            </div>
            {explain(sel) && <div className="soft" style={{ padding: "12px 14px", lineHeight: 1.5 }}>{explain(sel)}</div>}
            {sel.note && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="section-title">What the app said</span>
                <pre className="mono" style={{ margin: 0, padding: 12, borderRadius: 8, background: "var(--bg-secondary)", border: "1px solid var(--border-light)", whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 12, lineHeight: 1.55, color: "var(--font-secondary)" }}>{sel.note}</pre>
              </div>
            )}
            {!sel.note && sel.ok && <span className="muted">The app answered normally. Scout keeps what it needs from the answer, not the raw response.</span>}
          </div>
        </div>
      )}
      {sel && (
        <div className="panel" style={{ width: 480 }}>
          <div className="panel-head">
            <img src={appLogo(sel.platform)} alt="" width={20} height={20} />
            <span style={{ fontWeight: 600 }} className="ellipsis">{sel.action}</span>
            <span className="spacer" />
            <button className="icon-btn" onClick={() => setSel(null)}><IconX size={16} /></button>
          </div>
          <div className="panel-body">
            <div className="field-grid">
              <span className="field-label">Result</span><span className="field-value status"><span className="dot" style={{ background: sel.ok ? "var(--accent)" : sel.status === 429 ? "var(--amber)" : "var(--red)" }} />{sel.ok ? "OK" : sel.status ? `Refused with ${sel.status}` : "Failed before an answer"}</span>
              <span className="field-label">When</span><span className="field-value">{new Date(sel.at).toLocaleString()}</span>
              <span className="field-label">Took</span><span className="field-value tabular">{sel.ms < 1000 ? `${sel.ms} ms` : `${(sel.ms / 1000).toFixed(1)} s`}</span>
              <span className="field-label">App</span><span className="field-value">{TITLE[sel.platform] ?? sel.platform}{sel.connection_key && <span className="faint">· account …{sel.connection_key.slice(-4)}</span>}</span>
              {sel.run_id && <><span className="field-label">Run</span><span className="field-value mono" style={{ fontSize: 12 }}>{sel.run_id}</span></>}
            </div>
            {explain(sel) && <div className="soft" style={{ padding: "12px 14px", lineHeight: 1.5 }}>{explain(sel)}</div>}
            {sel.note && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span className="section-title">What the app said</span>
                <pre className="mono" style={{ margin: 0, padding: 12, borderRadius: 8, background: "var(--bg-secondary)", border: "1px solid var(--border-light)", whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 12, lineHeight: 1.55, color: "var(--font-secondary)" }}>{sel.note}</pre>
              </div>
            )}
            {!sel.note && sel.ok && <span className="muted">The app answered normally. Scout keeps what it needs from the answer, not the raw response.</span>}
          </div>
        </div>
      )}
    </>
  );
}
