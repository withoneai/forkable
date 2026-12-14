import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { IconArrowLeft, IconCheck, IconExternalLink, IconKey, IconLock } from "@tabler/icons-react";
import { api, ApiError } from "../lib/api";
import { OneLogo } from "../components/Shell";
import { Spinner } from "../components/bits";

interface Field { name: string; label: string; secret: boolean; required: boolean; where: string; placeholder: string; saved: boolean; from: string | null; last4: string | null }
interface Status { configured: boolean; hasApp: boolean; redirectUri: string; storage: string; missing: string[]; fields: Field[]; create: { state: "idle" | "waiting" | "approved" | "failed"; approvalUrl: string | null; message: string | null; outcome: string | null } }

export function Setup() {
  const [s, setS] = useState<Status | null>(null);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const opened = useRef(false);
  const [since, setSince] = useState<number | null>(null);
  const load = () => api<Status>("/setup/connect").then((st) => { setS(st); return st; }).catch((e) => { setMsg(e.message); return null; });
  // `one connect create` spends ~6s fetching One's catalog before it prints the approval link.
  // Start it as soon as this page opens (nothing is made until you approve), so the click is instant.
  const prepared = useRef(false);
  useEffect(() => {
    void load().then((st) => {
      if (st && !st.hasApp && st.create.state === "idle" && !prepared.current) {
        prepared.current = true;
        setSince(Date.now());
        void api<Status>("/setup/connect/create", { method: "POST" }).then(setS).catch(() => {});
      }
    });
  }, []);
  useEffect(() => {
    if (s?.create.state !== "waiting") return;
    const t = setInterval(() => api<Status>("/setup/connect/create").then(setS), 1500);
    return () => clearInterval(t);
  }, [s?.create.state]);

  const create = async () => {
    // The tab opens inside the click, so the browser never treats it as a pop-up.
    if (s?.create.state === "waiting" && s.create.approvalUrl) { window.open(s.create.approvalUrl, "_blank"); opened.current = true; return; }
    const tab = window.open("about:blank", "_blank");
    tab?.document.write('<title>Opening One</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:#f7f7f2;color:#57564f;font:15px Inter,system-ui,sans-serif"><div style="display:flex;flex-direction:column;align-items:center;gap:14px"><div style="width:22px;height:22px;border-radius:50%;border:2.5px solid #e6e4de;border-top-color:#447d5d;animation:s .8s linear infinite"></div><div>Getting your approval page from One…</div><div style="font-size:13px;color:#8a887f">This tab moves there by itself.</div></div><style>@keyframes s{to{transform:rotate(360deg)}}</style></body>');
    setBusy(true);
    if (!since || s?.create.state !== "waiting") setSince(Date.now());
    try {
      let st = await api<Status>("/setup/connect/create", { method: "POST" });
      for (let i = 0; i < 40 && st.create.state === "waiting" && !st.create.approvalUrl; i++) { await new Promise((r) => setTimeout(r, 250)); st = await api<Status>("/setup/connect/create"); }
      setS(st);
      if (st.create.approvalUrl && tab) tab.location.href = st.create.approvalUrl; else tab?.close();
      opened.current = true;
    } finally { setBusy(false); }
  };
  const cancel = async () => setS(await api<Status>("/setup/connect/create", { method: "DELETE" }));
  const save = async () => {
    setBusy(true); setErrs({}); setMsg(null);
    try { setS(await api<Status>("/setup/connect", { method: "POST", json: vals })); setVals({}); }
    catch (e) { if (e instanceof ApiError) { setErrs(e.fields ?? {}); setMsg(e.message); } }
    finally { setBusy(false); }
  };
  if (!s) return <div className="empty" style={{ height: "100vh" }}>{msg ? <p>{msg}</p> : <Spinner size={18} />}</div>;
  const idField = s.fields.find((f) => f.name === "ONE_CLIENT_ID")!;
  const step2 = s.fields.filter((f) => f.name === "ONE_CLIENT_SECRET" || f.name === "ONE_CONNECT_KEY" || (f.name === "ONE_CLIENT_ID" && !f.saved));
  const approved = s.create.state === "approved" || idField.saved;

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg-app)" }}>
      <div style={{ maxWidth: 680, margin: "0 auto", padding: "40px 24px 80px", display: "flex", flexDirection: "column", gap: 20 }}>
        <Link to="/start" className="status muted" style={{ alignSelf: "flex-start" }}><IconArrowLeft size={14} />Back</Link>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <OneLogo size={28} />
          <h1 className="serif" style={{ fontWeight: 400, fontSize: 32, lineHeight: "38px", letterSpacing: "-0.02em", margin: "8px 0 0" }}>Set up Sign in with One</h1>
          <p className="muted" style={{ margin: 0, lineHeight: 1.55, fontSize: 14 }}>Scout signs you in with your own One Connect app, so every call runs on your accounts and stays inside what you allow. Two minutes, once.</p>
        </div>
        <div className={`tag ${s.configured ? "green" : "amber"}`} style={{ height: "auto", padding: "10px 12px", fontSize: 13, whiteSpace: "normal" }}>
          {s.configured ? "Sign in with One is on." : `Sign in with One is off. Still needed: ${s.missing.map((m) => s.fields.find((f) => f.name === m)?.label.toLowerCase()).join(", ")}.`}
        </div>

        <section className="card" style={{ background: "var(--bg-primary)", padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="status" style={{ fontWeight: 600, fontSize: 14 }}><span className="tag gray tabular">1</span>Create your Connect app{approved && <IconCheck size={16} style={{ color: "var(--accent)" }} />}</div>
          <p className="muted" style={{ margin: 0, lineHeight: 1.5 }}>Runs <span className="mono" style={{ fontSize: 12 }}>one connect create</span> on <span className="mono" style={{ fontSize: 12 }}>one.connect.ts</span>. It asks for Exa, Firecrawl, Apollo, Hunter and ZeroBounce, all read only. You approve it in your browser.</p>
          {(busy || s.create.state === "waiting") && !s.create.approvalUrl ? (
            <CreateProgress since={since ?? Date.now()} ready={false} />
          ) : s.create.state === "waiting" ? (
            <div className="soft" style={{ padding: 14, display: "flex", alignItems: "center", gap: 10 }}>
              {opened.current ? <><Spinner /><span>Waiting for you to approve in One.</span></> : <span>{s.create.approvalUrl ? "Ready. Approve the app on One's page." : "Getting the approval page ready…"}</span>}<span className="spacer" />
              {s.create.approvalUrl && <a className="btn primary" href={s.create.approvalUrl} target="_blank" rel="noreferrer" onClick={() => { opened.current = true; }}>{opened.current ? "Open the page again" : "Create my Connect app"}<IconExternalLink size={12} /></a>}
              <button className="btn ghost" onClick={cancel}>Stop</button>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <button className="btn md primary" onClick={create} disabled={busy}>{busy ? <Spinner /> : null}{idField.saved ? "Update my Connect app" : "Create my Connect app"}</button>
              <a className="btn md" href="https://app.withone.ai/developers/connect" target="_blank" rel="noreferrer">Or make it in the dashboard<IconExternalLink size={12} /></a>
            </div>
          )}
          {s.create.message && <span className={s.create.state === "failed" ? "" : "muted"} style={{ color: s.create.state === "failed" ? "var(--red)" : undefined }}>{s.create.message}</span>}
          <div className="faint" style={{ fontSize: 12 }}>Callback URL to register: <span className="mono">{s.redirectUri}</span></div>
        </section>

        <section className="card" style={{ background: "var(--bg-primary)", padding: 20, display: "flex", flexDirection: "column", gap: 14, opacity: approved ? 1 : 0.55 }}>
          <div className="status" style={{ fontWeight: 600, fontSize: 14 }}><span className="tag gray tabular">2</span>Paste the two secrets{s.configured && <IconCheck size={16} style={{ color: "var(--accent)" }} />}</div>
          <p className="muted" style={{ margin: 0, lineHeight: 1.5 }}>Both are shown once on the approval page. Scout keeps them in your {s.storage === "keychain" ? "macOS Keychain" : "private ~/.scout folder"}, never in a file you could commit.</p>
          {step2.map((f) => (
            <label key={f.name} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span className="status" style={{ fontWeight: 500 }}>{f.secret ? <IconLock size={14} /> : <IconKey size={14} />}{f.label}{f.saved && <span className="tag green">Saved · ends {f.last4}{f.from === "env" ? " · from .env" : ""}</span>}</span>
              <input className="input mono" style={{ fontSize: 12 }} type={f.secret ? "password" : "text"} placeholder={f.saved ? "Paste a new value to replace it" : f.placeholder} value={vals[f.name] ?? ""} onChange={(e) => setVals((v) => ({ ...v, [f.name]: e.target.value }))} autoComplete="off" spellCheck={false} />
              <span className="faint" style={{ fontSize: 12, color: errs[f.name] ? "var(--red)" : undefined }}>{errs[f.name] ?? f.where}</span>
            </label>
          ))}
          {msg && !Object.keys(errs).length && <span style={{ color: "var(--red)" }}>{msg}</span>}
          <div><button className="btn md primary" disabled={busy || !Object.values(vals).some((v) => v.trim())} onClick={save}>Save</button></div>
        </section>

        <section className="card" style={{ background: "var(--bg-primary)", padding: 20, display: "flex", alignItems: "center", gap: 12, opacity: s.configured ? 1 : 0.55 }}>
          <div className="status" style={{ fontWeight: 600, fontSize: 14 }}><span className="tag gray tabular">3</span>Continue with One</div>
          <span className="spacer" />
          <OneLink className={`btn md ${s.configured ? "ink" : ""}`} href="/api/one/authorize" disabled={!s.configured}><OneMark />Continue with One</OneLink>
        </section>
      </div>
    </div>
  );
}

const CREATE_STEPS = [
  { at: 0, label: "Reading one.connect.ts" },
  { at: 700, label: "Loading One's app catalog" },
  { at: 4200, label: "Matching Exa, Firecrawl, Apollo, Hunter and ZeroBounce" },
  { at: 5600, label: "Getting your approval page" },
];

/** What `one connect create` is doing, step by step, until the approval page is ready. */
function CreateProgress({ since, ready }: { since: number; ready: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 200); return () => clearInterval(t); }, []);
  const elapsed = now - since;
  const at = ready ? CREATE_STEPS.length : Math.max(0, CREATE_STEPS.filter((x) => elapsed >= x.at).length - 1);
  return (
    <div className="soft" style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
      {CREATE_STEPS.map((x, i) => (
        <div key={x.label} className="status" style={{ color: i > at ? "var(--font-light)" : i === at ? "var(--font-primary)" : "var(--font-secondary)" }}>
          <span style={{ width: 14, display: "inline-flex", justifyContent: "center" }}>
            {i < at ? <IconCheck size={14} style={{ color: "var(--accent)" }} /> : i === at ? <Spinner /> : <span className="dot" style={{ background: "var(--border-strong)" }} />}
          </span>
          {x.label}
        </div>
      ))}
      {!ready && elapsed > 9000 && <span className="faint" style={{ fontSize: 12, paddingLeft: 22 }}>Still working. One's CLI is slower than usual.</span>}
    </div>
  );
}

/** A link to Sign in with One that says it is working the moment it is clicked. */
export function OneLink({ href, className, style, children, disabled }: { href: string; className?: string; style?: React.CSSProperties; children: React.ReactNode; disabled?: boolean }) {
  const [going, setGoing] = useState(false);
  useEffect(() => { const reset = () => setGoing(false); addEventListener("pageshow", reset); return () => removeEventListener("pageshow", reset); }, []);
  return (
    <a className={className} href={disabled ? undefined : href} aria-disabled={disabled} aria-busy={going} onClick={() => !disabled && setGoing(true)}
      style={{ ...style, ...(disabled ? { pointerEvents: "none" } : {}), ...(going ? { opacity: 0.85, cursor: "progress" } : {}) }}>
      {going ? <><Spinner size={15} /><span>Opening One…</span></> : children}
    </a>
  );
}

export function OneMark({ size = 14 }: { size?: number }) {
  return <span aria-hidden style={{ width: size, height: size, flexShrink: 0, display: "inline-block", background: "currentColor", WebkitMask: "url(/one-ink.svg) center / contain no-repeat", mask: "url(/one-ink.svg) center / contain no-repeat" }} />;
}
