// Get ready: the first screen after signing in, until the apps that do the work are connected.
// Three steps (signed in, apps, your AI), then "Who do you want to find?". Statuses come from the
// real connections list (/sources) and the AI check (/ai); "Connect in One" is the same flow as
// "Connect the rest" in Your apps.

import { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { IconArrowRight, IconCheck, IconChecklist, IconCpu, IconPlug, IconSearch } from "@tabler/icons-react";
import { api, type Sources } from "../lib/api";
import { useStore } from "../lib/store";
import { appLogo } from "../components/AppsDialog";
import { OneLink, OneMark } from "./Setup";
import { Spinner } from "../components/bits";

type Job = "find" | "read" | "people" | "check" | "send" | "crm";
/** The jobs a first hunt needs: find and read companies, find people, check their emails. */
export const NEEDED: Job[] = ["find", "read", "people", "check"];
/** Find companies waits for these (checking emails can come later). */
const TO_FIND: Job[] = ["find", "read", "people"];

const ROWS: { job: Job; title: string; apps: string[]; names: string; note: string; later?: boolean; missing: string }[] = [
  { job: "find", title: "Find companies", apps: ["exa"], names: "Exa", note: "$10 of free credit", missing: "Connect Exa to find companies" },
  { job: "read", title: "Read their sites", apps: ["firecrawl"], names: "Firecrawl", note: "1,000 pages a month free", missing: "Connect Firecrawl to read their sites" },
  { job: "people", title: "Find people and emails", apps: ["apollo", "hunter"], names: "Apollo or Hunter", note: "People search is free on Apollo", missing: "Connect Apollo or Hunter to find people" },
  { job: "check", title: "Check emails", apps: ["zero-bounce", "hunter"], names: "ZeroBounce or Hunter", note: "100 checks a month free", missing: "Connect ZeroBounce or Hunter to check emails" },
  { job: "send", title: "Send your emails", apps: ["gmail"], names: "Gmail", note: "Only when you press Send", later: true, missing: "" },
  { job: "crm", title: "Your CRM", apps: ["hubspot", "attio"], names: "HubSpot or Attio", note: "Only when you press Push", later: true, missing: "" },
];
const TITLE: Record<string, string> = { exa: "Exa", firecrawl: "Firecrawl", apollo: "Apollo", hunter: "Hunter", "zero-bounce": "ZeroBounce", gmail: "Gmail", hubspot: "HubSpot", attio: "Attio" };

interface AiStatus { current: string; engines: { id: string; name: string; installed: boolean; ok: boolean; issue: string | null; checked: boolean }[] }

const appFor = (s: Sources | null, job: Job) => s?.jobs.find((j) => j.job === job)?.app ?? null;
/** The needed jobs with no app yet. */
export const missingJobs = (s: Sources | null) => (s ? NEEDED.filter((j) => !appFor(s, j)) : NEEDED);

/** /app: Get ready while the needed apps are missing, else the hunt. The sample goes straight to its hunt. */
export function Home() {
  const { me } = useStore();
  const [to, setTo] = useState<string | null>(me?.sample?.active ? "companies" : null);
  useEffect(() => {
    if (to) return;
    void api<Sources>("/sources").then((s) => setTo(missingJobs(s).length ? "get-ready" : "companies")).catch(() => setTo("companies"));
  }, []);
  if (!to) return <div className="empty"><Spinner size={18} /></div>;
  return <Navigate to={`/app/${to}${location.search}`} replace />;
}

export function GetReady() {
  const { me } = useStore();
  const nav = useNavigate();
  const [s, setS] = useState<Sources | null>(null);
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [want, setWant] = useState("");
  useEffect(() => {
    const load = () => { void api<Sources>("/sources").then(setS).catch(() => {}); void api<AiStatus>("/ai").then(setAi).catch(() => {}); };
    load();
    // Coming back from One's page: read the connections again.
    addEventListener("focus", load);
    const t = setInterval(() => { void api<AiStatus>("/ai").then(setAi).catch(() => {}); }, 4000);
    return () => { removeEventListener("focus", load); clearInterval(t); };
  }, []);
  const engine = ai?.engines.find((e) => e.id === ai.current) ?? null;
  const aiOk = !!engine?.ok;
  const aiChecking = !!engine && engine.installed && !engine.checked;
  const appsDone = !!s && missingJobs(s).length === 0;
  const done = 1 + (appsDone ? 1 : 0) + (aiOk ? 1 : 0);
  const blocker = s ? ROWS.find((r) => TO_FIND.includes(r.job) && !appFor(s, r.job)) : null;
  const name = me?.user?.name || me?.user?.email || "you";
  const go = (q: string) => { if (q.trim() && !blocker && s) nav(`/app/hunts/new?q=${encodeURIComponent(q.trim())}`); };
  const ideas = ["Series A fintechs in Europe that sell to finance teams", "B2B software companies in the US with 20 to 200 people that sell to HR teams"];

  return (
    <>
      <div className="topbar">
        <div className="topbar-title"><IconChecklist size={16} /><span>Get ready</span></div>
        <span className="spacer" />
        <span className="ready-count tabular"><span className="ready-dots">{[0, 1, 2].map((i) => <span key={i} className={i < done ? "on" : ""} />)}</span>{done} of 3 done</span>
      </div>
      <div style={{ flex: 1, overflowY: "auto" }}>
        <div className="ready">
          <h1 className="serif ready-title">Three things, then your first hunt.</h1>

          <section className="ready-step done">
            <StepMark n={1} done />
            <div className="ready-step-body">
              <div className="ready-step-title">Signed in with One as {name}</div>
              {me?.user?.email && me.user.name && <div className="faint">{me.user.email}</div>}
            </div>
          </section>

          <section className={`ready-step ${appsDone ? "done" : ""}`}>
            <StepMark n={2} done={appsDone} />
            <div className="ready-step-body">
              <div className="ready-step-title">Connect the apps that do the work</div>
              <div className="muted">Each one runs on your own account, through One. Free plans are enough for a first hunt.</div>
              <div className="card ready-apps">
                {ROWS.map((r) => {
                  const app = appFor(s, r.job);
                  const state = !s ? "loading" : app ? "connected" : r.later ? "later" : "needed";
                  return (
                    <div key={r.job} className="ready-app">
                      <span className="ready-logos">{(app ? [app] : r.apps).map((p) => <img key={p} src={appLogo(p)} alt="" width={20} height={20} style={app ? undefined : { filter: "grayscale(1)", opacity: 0.75 }} />)}</span>
                      <div className="ready-app-text">
                        <span className="ready-app-title">{r.title}</span>
                        <span className="faint ellipsis">{app ? TITLE[app] ?? app : r.names} · {r.note}</span>
                      </div>
                      {state === "loading" ? <Spinner /> : state === "connected" ? <span className="tag green"><IconCheck size={12} style={{ marginRight: 3 }} />Connected</span>
                        : state === "needed" ? <span className="tag amber">Needed</span> : <span className="tag dashed">Later</span>}
                    </div>
                  );
                })}
              </div>
              <div className="ready-actions">
                <OneLink className="btn md primary" href="/api/one/authorize"><OneMark size={14} />Connect in One</OneLink>
                <span className="faint">One opens, you pick the apps and their access, and you come back here.</span>
              </div>
            </div>
          </section>

          <section className={`ready-step ${aiOk ? "done" : ""}`}>
            <StepMark n={3} done={aiOk} />
            <div className="ready-step-body">
              <div className="ready-step-title">{!ai ? "Looking for your AI" : aiChecking ? `Checking ${engine!.name}` : aiOk ? `${engine!.name} found on this computer` : "No AI signed in on this computer yet"}</div>
              <div className="muted">{aiOk || aiChecking || !ai
                ? "It reads their sites and judges fit, on your own plan, with every tool turned off."
                : engine?.issue ?? "Install Claude Code, Codex or Gemini CLI and sign in to it. Scout uses it to read sites and judge fit."}</div>
              {ai && <div className="ready-engines">{ai.engines.map((e) => <span key={e.id} className={`tag ${e.ok ? "green" : "dashed"}`}><IconCpu size={12} style={{ marginRight: 4 }} />{e.name}{e.ok ? "" : e.installed ? " · not signed in" : " · not installed"}</span>)}</div>}
            </div>
          </section>

          <section className="card ready-find">
            <div className="ready-step-title" style={{ display: "flex", alignItems: "center", gap: 8 }}><IconSearch size={16} style={{ color: "var(--font-tertiary)" }} />Who do you want to find?</div>
            <textarea className="textarea" rows={2} value={want} onChange={(e) => setWant(e.target.value)} placeholder="Describe the companies you sell to in one sentence"
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) go(want); }} />
            <div className="ready-chips">
              {ideas.map((t) => <button key={t} className="pb-chip ready-chip" onClick={() => setWant(t)}>{t}</button>)}
            </div>
            <div className="ready-actions">
              <button className="btn md primary" disabled={!want.trim() || !s || !!blocker} onClick={() => go(want)}>Find companies<IconArrowRight size={14} /></button>
              {blocker && <span className="status" style={{ color: "var(--amber)" }}><IconPlug size={14} />{blocker.missing}</span>}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

function StepMark({ n, done }: { n: number; done?: boolean }) {
  return <span className={`ready-mark ${done ? "done" : ""}`}>{done ? <IconCheck size={14} stroke={2.4} /> : n}</span>;
}
