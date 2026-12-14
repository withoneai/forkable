import { useEffect, useState, type ReactNode } from "react";
import { IconBrandOpenai, IconPointer, IconRefresh, IconTerminal2 } from "@tabler/icons-react";
import { api, type AgentsInfo } from "../lib/api";
import { Spinner } from "../components/bits";
import { NPM_PACKAGE } from "../lib/npm";

/** What an AI app can do with Scout. Only run_hunt changes anything, and it spends the person's own credits. */
const TOOLS: [string, string, boolean][] = [
  ["list_hunts", "Your hunts and what each found", false],
  ["get_hunt", "A hunt's companies, column values and people", false],
  ["search_companies", "Companies by name, what they sell, place or column value", false],
  ["get_company", "One company, with the quote for every rule", false],
  ["search_people", "People across every hunt, by name, title or company", false],
  ["ask", "A question about a hunt, answered with sources", false],
  ["run_hunt", "Find more companies for a hunt", true],
];

const LOGO: Record<string, ReactNode> = {
  "claude-code": <img src="/anthropic.svg" alt="" width={18} height={18} />,
  "claude-desktop": <img src="/anthropic.svg" alt="" width={18} height={18} />,
  codex: <IconBrandOpenai size={18} stroke={1.6} />,
  cursor: <IconPointer size={18} stroke={1.6} />,
};

export function Agents() {
  const [info, setInfo] = useState<AgentsInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api<AgentsInfo>("/agents").then(setInfo).catch(() => setInfo({ agents: [], mcpUrl: "" }));
  useEffect(() => { void load(); }, []);
  const connect = async (id: string) => {
    setBusy(id); setNote(null);
    try { const r = await api<{ ok: boolean; message: string }>(`/agents/${id}/install`, { method: "POST" }); setNote({ ok: r.ok, text: r.message }); }
    catch (e) { setNote({ ok: false, text: (e as Error).message }); }
    setBusy(null);
    await load();
  };
  return (
    <>
      <div className="topbar">
        <div className="topbar-title"><IconTerminal2 size={16} /><span>Agents and CLI</span></div>
        <span className="spacer" />
        <button className="btn" onClick={load}><IconRefresh size={14} />Refresh</button>
      </div>
      <div style={{ flex: 1, overflowY: "auto" }}>
        <div style={{ maxWidth: 920, margin: "0 auto", padding: "36px 24px 64px", display: "flex", flexDirection: "column", gap: 28 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <h1 className="serif" style={{ fontWeight: 400, fontSize: 28, letterSpacing: "-0.02em", margin: 0 }}>Use Scout from your AI apps</h1>
            <p className="muted" style={{ margin: 0, lineHeight: 1.5, maxWidth: 640 }}>Claude Code, Codex, Cursor or your terminal can read your hunts, companies and people, and ask Scout's chat. They can start a run too, which spends your own app calls and AI usage. Each app gets its own sign-in, kept in ~/.scout on this computer.</p>
          </div>

          {!info ? <div className="card status muted" style={{ padding: 16 }}><Spinner size={14} />Checking the AI apps on this computer…</div> : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 12 }}>
              {info.agents.map((a) => (
                <div key={a.id} className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div className="status">{LOGO[a.id]}<span style={{ fontWeight: 600, fontSize: 14 }}>{a.name}</span></div>
                  <div className="status faint" style={{ fontSize: 12 }}>
                    {a.installed ? <><span className="dot" style={{ background: "var(--accent)" }} />Connected</> : a.available ? "Not connected" : "Not installed on this computer"}
                  </div>
                  <button className={`btn md ${a.installed ? "" : "primary"}`} style={{ alignSelf: "flex-start" }} disabled={!a.available || busy === a.id} onClick={() => connect(a.id)}>
                    {busy === a.id && <Spinner size={12} />}{a.installed ? "Connect again" : "Connect"}
                  </button>
                </div>
              ))}
            </div>
          )}
          {note && <div className={`tag ${note.ok ? "green" : "red"}`} style={{ height: "auto", padding: "8px 10px", whiteSpace: "normal", alignSelf: "flex-start" }}>{note.text}</div>}

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 16 }}>
            <div className="card" style={{ overflow: "hidden" }}>
              <div className="status" style={{ display: "flex", padding: "12px 16px", borderBottom: "1px solid var(--border-light)" }}>
                <span className="section-title">MCP tools</span><span className="spacer" />
                <span className="faint mono" style={{ fontSize: 12 }}>{(info?.mcpUrl || "localhost:52390/mcp").replace("http://", "")}</span>
              </div>
              {TOOLS.map(([n, what, spends], i) => (
                <div key={n} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 16px", borderTop: i ? "1px solid var(--border-light)" : 0 }}>
                  <span className="mono" style={{ fontSize: 12, width: 132, flexShrink: 0 }}>{n}</span>
                  <span className="muted" style={{ flex: 1, minWidth: 0 }}>{what}</span>
                  <span className={`tag ${spends ? "amber" : "gray"}`}>{spends ? "Spends credits" : "Read"}</span>
                </div>
              ))}
            </div>
            <div className="card" style={{ overflow: "hidden" }}>
              <div className="status" style={{ display: "flex", padding: "12px 16px", borderBottom: "1px solid var(--border-light)" }}><span className="section-title">Terminal</span></div>
              <pre className="mono" style={{ margin: 0, padding: 16, fontSize: 12, lineHeight: 1.7, whiteSpace: "pre-wrap", color: "var(--font-secondary)", background: "var(--bg-secondary)" }}>
{`# scout on your PATH (or put npx ${NPM_PACKAGE} in front)
npm install -g ${NPM_PACKAGE}

# sign in once, in your browser
scout login

scout hunts
scout companies --hunt <id> fintech
scout people "head of growth"
scout ask "which ones have a free plan?"
scout run <hunt id>

# add Scout to an AI app
scout install claude-code`}
              </pre>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
