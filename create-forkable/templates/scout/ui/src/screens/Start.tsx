import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { IconArrowRight, IconFlask } from "@tabler/icons-react";
import { api, type Me } from "../lib/api";
import { NPM_PACKAGE } from "../lib/npm";
import { Spinner } from "../components/bits";
import { Logo, useTheme } from "../components/Shell";
import { OneLink, OneMark } from "./Setup";
import sampleLight from "../assets/landing/sample-light.png";
import sampleDark from "../assets/landing/sample-dark.png";

const APPS = ["exa", "firecrawl", "apollo", "hunter", "zero-bounce", "|", "gmail", "hubspot", "attio"];

export function Start({ me }: { me: Me }) {
  const [params] = useSearchParams();
  const err = params.get("one_connect");
  const ready = me.connect.configured;
  const demo = !!me.sample?.demo || params.get("demo") === "1";
  const { dark } = useTheme();
  return (
    <div style={{ minHeight: "100vh", display: "grid", gridTemplateColumns: "minmax(380px, 520px) 1fr", background: "var(--bg-primary)" }} className="start">
      <div style={{ display: "flex", flexDirection: "column", padding: "40px 48px", gap: 28 }}>
        <Link to="/" className="status" style={{ fontWeight: 600, fontSize: 15 }}><Logo size={22} />Scout</Link>
        <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", gap: 22, maxWidth: 400 }}>
          <h1 className="serif" style={{ fontWeight: 400, fontSize: 38, lineHeight: "44px", letterSpacing: "-0.02em", margin: 0 }}>Every company that fits, <span style={{ color: "var(--accent-text)" }}>and who to email at each.</span></h1>
          <p className="muted" style={{ margin: 0, fontSize: 15, lineHeight: 1.55 }}>Scout finds companies that fit your rules, quotes the proof from their own site, and hands you the person who owns the problem, with an email checked twice.</p>
          {params.get("cli") && <div className="tag blue" style={{ height: "auto", padding: "8px 10px", whiteSpace: "normal" }}>The Scout CLI asked to sign in. Continue with One here first, then run scout login again in your terminal.</div>}
          {err && err !== "success" && <div className="tag red" style={{ height: "auto", padding: "8px 10px", whiteSpace: "normal" }}>Sign in with One did not finish{err === "denied" ? ": you said no on One's page" : ""}. Try again.</div>}
          {demo ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <SampleLink primary />
              <div style={{ padding: "10px 12px", borderRadius: 8, background: "var(--bg-tertiary)", color: "var(--font-secondary)", lineHeight: 1.5 }}>This copy of Scout runs the sample only: no sign-in, no keys, nothing sent. To find your own leads, run <span className="mono">npx {NPM_PACKAGE}</span> and Continue with One.</div>
            </div>
          ) : ready ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {me.signInNote && <span className="muted" style={{ fontSize: 13, lineHeight: 1.5, marginBottom: 4 }}>{me.signInNote}</span>}
              <OneLink className="btn lg ink" href="/api/one/authorize" style={{ justifyContent: "center", height: 44 }}><OneMark size={16} />Continue with One</OneLink>
              <SampleLink />
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <Link className="btn lg ink" to="/setup/connect" style={{ justifyContent: "center", height: 44 }}>Set up Sign in with One<IconArrowRight size={16} /></Link>
              <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 8 }}>
                {["Create your Connect app, approved in your browser", "Paste its secret and Connect key", "Continue with One and pick your apps"].map((t, i) => (
                  <li key={t} className="status muted"><span className="tag gray tabular" style={{ width: 20, justifyContent: "center", padding: 0 }}>{i + 1}</span>{t}</li>
                ))}
              </ol>
              <SampleLink />
            </div>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 18, borderTop: "1px solid var(--border-light)" }}>
            <span className="faint" style={{ fontSize: 13 }}>Runs on your own accounts. You pick them on One's next screen.</span>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              {APPS.map((p) => p === "|" ? <span key={p} style={{ width: 1, height: 18, background: "var(--border-medium)" }} /> : (
                <span key={p} title={p} style={{ width: 30, height: 30, borderRadius: 7, border: "1px solid var(--border-medium)", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--bg-primary)" }}><img src={`/${p}.svg`} alt="" width={20} height={20} /></span>
              ))}
            </div>
            <span className="faint" style={{ fontSize: 12.5, lineHeight: 1.5 }}>Research apps are read only. Gmail, HubSpot and Attio act only when you press Send or Push.</span>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}><span className="faint">Free and open source · a Forkable app on One Connect</span>{!demo && <Link to="/setup/connect" className="muted">Use your own Connect app</Link>}</div>
      </div>
      <div className="start-art" style={{ position: "relative", overflow: "hidden", background: "var(--bg-app)", borderLeft: "1px solid var(--border-medium)" }}>
        <div className="horizon" style={{ top: 640 }} />
        <div style={{ position: "absolute", left: 56, top: 72, width: 1180, transformOrigin: "top left", transform: "scale(0.82)" }}>
          <div style={{ borderRadius: 14, overflow: "hidden", border: "1px solid var(--border-medium)", boxShadow: "var(--shadow-strong)", height: 760 }}><img src={dark ? sampleDark : sampleLight} alt="" width={1440} height={900} style={{ display: "block", width: 1440, height: 900 }} /></div>
        </div>
      </div>
    </div>
  );
}

/** "See a sample hunt first": the same app on a finished hunt of real companies, read only, no keys and no sign-in. */
function SampleLink({ primary }: { primary?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const open = async () => {
    setBusy(true); setErr(null);
    try { const r = await api<{ huntId: string }>("/sample/open", { method: "POST" }); location.href = `/app/companies?hunt=${r.huntId}`; }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <>
      <button className={primary ? "btn lg ink" : "start-sample"} style={primary ? { justifyContent: "center", height: 44 } : undefined} onClick={() => void open()} disabled={busy}>
        {busy ? <Spinner size={14} /> : primary ? <IconFlask size={16} /> : null}{primary ? "Open the sample hunt" : "See a sample hunt first"}<IconArrowRight size={14} />
      </button>
      {err && <span className="tag red" style={{ height: "auto", padding: "6px 10px", whiteSpace: "normal" }}>{err}</span>}
    </>
  );
}
