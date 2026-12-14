import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { IconAlertTriangle, IconArrowRight, IconCheck, IconPlus, IconSparkles, IconTarget, IconX } from "@tabler/icons-react";
import { api, ApiError, type Draft, type Playbook } from "../lib/api";
import { useStore } from "../lib/store";
import { Spinner } from "../components/bits";
import { Switch } from "./Playbook";

const EXAMPLES = [
  "Series A to C software companies in the US or UK whose users connect tools like Gmail, Slack or a CRM inside the product, where an AI agent acts for the user",
  "B2B fintech startups in Europe with 20 to 200 people that sell to finance teams and are hiring engineers",
  "Developer tool companies that raised a seed or Series A round and offer a public API",
];
const STAGES = ["Pre-seed", "Seed", "Series A", "Series B", "Series C", "Series D+", "Public"];
const SIZES: { label: string; min: number | null; max: number | null }[] = [
  { label: "1–10", min: 1, max: 10 }, { label: "11–50", min: 11, max: 50 }, { label: "51–200", min: 51, max: 200 }, { label: "201–500", min: 201, max: 500 }, { label: "500+", min: 500, max: null },
];
const COUNTRIES = ["United States", "United Kingdom", "Canada", "Germany", "France", "Netherlands", "India", "Israel", "Singapore", "Australia"];

/** Twenty-style quick filters: pick a field's values before (or instead of) describing it in words. */
function Preset({ label, options, picked, onPick }: { label: string; options: string[]; picked: string[]; onPick: (v: string) => void }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
      <span className="faint" style={{ width: 70, fontSize: 12 }}>{label}</span>
      {options.map((o) => { const on = picked.includes(o); return <button key={o} className={`tag ${on ? "green" : "outline"}`} style={{ cursor: "pointer", height: 24 }} onClick={() => onPick(o)}>{on && <IconCheck size={11} style={{ marginRight: 3 }} />}{o}</button>; })}
    </div>
  );
}

function Chips({ label, hint, values, onChange, placeholder, tone = "outline" }: { label: string; hint: string; values: string[]; onChange: (v: string[]) => void; placeholder: string; tone?: string }) {
  const [text, setText] = useState("");
  const add = () => { const v = text.trim(); if (v && !values.includes(v)) onChange([...values, v]); setText(""); };
  return (
    <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: 16, padding: "14px 0", borderTop: "1px solid var(--border-light)" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}><span style={{ fontWeight: 600 }}>{label}</span><span className="faint" style={{ fontSize: 12, lineHeight: 1.4 }}>{hint}</span></div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        {values.map((v) => <span key={v} className={`tag ${tone}`} style={{ height: "auto", minHeight: 24, padding: "3px 4px 3px 8px", gap: 4, whiteSpace: "normal", lineHeight: 1.35 }}>{v}<button className="icon-btn" style={{ width: 18, height: 18 }} onClick={() => onChange(values.filter((x) => x !== v))}><IconX size={12} /></button></span>)}
        <input className="input" style={{ width: 220, height: 28 }} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} onBlur={add} />
      </div>
    </div>
  );
}

export function NewHunt() {
  const { refresh, setHuntId, me } = useStore();
  const nav = useNavigate();
  const [prompt, setPrompt] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<"draft" | "run" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [size, setSize] = useState(25);
  const [pre, setPre] = useState<{ stages: string[]; sizes: string[]; countries: string[] }>({ stages: [], sizes: [], countries: [] });
  const flip = (k: keyof typeof pre, v: string) => setPre((p) => ({ ...p, [k]: p[k].includes(v) ? p[k].filter((x) => x !== v) : [...p[k], v] }));
  const presetText = [pre.stages.length && `Stage: ${pre.stages.join(", ")}`, pre.sizes.length && `People: ${pre.sizes.join(" or ")}`, pre.countries.length && `Based in: ${pre.countries.join(", ")}`].filter(Boolean).join(". ");
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  // Competitors start from the Playbook (left out of every hunt); ones you add here go into it.
  const [competitors, setCompetitors] = useState<string[]>([]);
  const [findPhones, setFindPhones] = useState(false);
  useEffect(() => { void api<Playbook>("/playbook").then((p) => setCompetitors(p.competitors.filter((c) => c.on).map((c) => c.domain ?? c.text))).catch(() => {}); }, []);

  const makeDraft = async (text: string = prompt) => {
    setBusy("draft"); setErr(null);
    try {
      const d = (await api<{ draft: Draft }>("/hunts/draft", { method: "POST", json: { prompt: presetText ? `${text.trim() || "Companies"}. ${presetText}.` : text } })).draft;
      // What you picked always wins over what Claude Code read from the sentence.
      const bands = SIZES.filter((x) => pre.sizes.includes(x.label));
      setDraft({ ...d, prompt: text.trim() || d.prompt,
        stages: pre.stages.length ? pre.stages : d.stages, countries: pre.countries.length ? pre.countries : d.countries,
        employeesMin: bands.length ? Math.min(...bands.map((b) => b.min ?? 1)) : d.employeesMin,
        employeesMax: bands.length ? (bands.some((b) => b.max == null) ? null : Math.max(...bands.map((b) => b.max!))) : d.employeesMax });
    }
    catch (e) { setErr(e instanceof ApiError ? e.message : "Your AI did not answer. Try again."); }
    finally { setBusy(null); }
  };
  // ?q= from Ask (D15): put the sentence in the box and draft it, as if you typed it and pressed Draft.
  const [params, setParams] = useSearchParams();
  const handledQ = useRef<string | null>(null);
  useEffect(() => {
    const q = params.get("q")?.trim();
    if (!q || handledQ.current === q) return;
    handledQ.current = q;
    setPrompt(q); setDraft(null);
    setParams((p) => { p.delete("q"); return p; }, { replace: true });
    void makeDraft(q);
  }, [params]);
  const run = async () => {
    if (!draft) return;
    setBusy("run");
    try {
      const r = await api<{ id: string }>("/hunts", { method: "POST", json: { ...draft, maxCompanies: size, competitors, findPhones } });
      setHuntId(r.id); await refresh(); nav(`/app/companies?hunt=${r.id}`);
    } catch (e) { setErr(e instanceof ApiError ? e.message : "Could not start."); setBusy(null); }
  };

  return (
    <>
      <div className="topbar"><div className="topbar-title"><IconTarget size={16} /><span>New hunt</span></div></div>
      <div style={{ flex: 1, overflowY: "auto" }}>
        <div style={{ maxWidth: 760, margin: "0 auto", padding: "48px 24px 80px", display: "flex", flexDirection: "column", gap: 20 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <h1 className="serif" style={{ fontWeight: 400, fontSize: 34, lineHeight: "40px", letterSpacing: "-0.02em", margin: 0 }}>Who do you want to find?</h1>
            <p className="muted" style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>One sentence is enough. Your AI turns it into filters and rules you can edit before anything runs.</p>
          </div>
          {me && !me.claude && (
            <div className="runstrip" style={{ background: "var(--amber-soft, rgba(183,121,31,0.12))", color: "var(--amber)", borderRadius: 8, height: "auto", padding: "10px 12px", alignItems: "flex-start" }}>
              <IconAlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
              <span style={{ lineHeight: 1.5 }}>{me.claudeIssue ?? `${me.ai?.name ?? "Your AI"} is not working on this computer.`} <span style={{ color: "var(--font-secondary)" }}>Scout uses it to read sites and judge fit. You can also pick another AI at the bottom left.</span></span>
            </div>
          )}
          <div style={{ position: "relative" }}>
            <textarea className="textarea" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Companies that…" style={{ fontSize: 15, paddingBottom: 52 }}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && prompt.trim()) void makeDraft(); }} />
            <div style={{ position: "absolute", left: 12, right: 12, bottom: 10, display: "flex", alignItems: "center", gap: 8 }}>
              <span className="faint" style={{ fontSize: 12 }}>{me?.claude ? `Uses your ${me?.ai?.name ?? "Claude Code"} plan` : `${me?.ai?.name ?? "Your AI"} is not ready`}</span>
              <span className="spacer" />
              <button className="btn md primary" disabled={(!prompt.trim() && !presetText) || busy !== null} onClick={() => makeDraft()}>{busy === "draft" ? <Spinner /> : <IconSparkles size={14} />}{draft ? "Draft again" : "Draft the hunt"}<span className="kbd" style={{ color: "rgba(255,255,255,0.7)" }}>⌘↵</span></button>
            </div>
          </div>
          {!draft && (
            <div className="card" style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
              <span style={{ fontWeight: 600 }}>Filters <span className="faint" style={{ fontWeight: 400 }}>· optional, they always win over the sentence</span></span>
              <Preset label="Stage" options={STAGES} picked={pre.stages} onPick={(v) => flip("stages", v)} />
              <Preset label="People" options={SIZES.map((x) => x.label)} picked={pre.sizes} onPick={(v) => flip("sizes", v)} />
              <Preset label="Country" options={COUNTRIES} picked={pre.countries} onPick={(v) => flip("countries", v)} />
            </div>
          )}
          {!draft && !busy && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span className="faint" style={{ fontSize: 12 }}>Try one</span>
              {EXAMPLES.map((x) => <button key={x} className="btn ghost" style={{ height: "auto", padding: "8px 10px", whiteSpace: "normal", textAlign: "left", justifyContent: "flex-start", fontWeight: 400, lineHeight: 1.45, color: "var(--font-secondary)" }} onClick={() => setPrompt(x)}><IconArrowRight size={14} style={{ flexShrink: 0 }} />{x}</button>)}
            </div>
          )}
          {busy === "draft" && <div className="status muted"><Spinner />{me?.ai?.name ?? "Your AI"} is reading your sentence…</div>}
          {err && <div className="tag red" style={{ height: "auto", padding: "8px 10px", whiteSpace: "normal" }}>{err}</div>}
          {draft && (
            <div className="card" style={{ padding: "6px 20px 18px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 0" }}>
                <span className="faint" style={{ width: 160, flexShrink: 0, fontWeight: 600, color: "var(--font-primary)" }}>Name</span>
                <input className="input" value={draft.name} onChange={(e) => set("name", e.target.value)} style={{ maxWidth: 320 }} />
              </div>
              <Chips label="Must have" hint="Checked on each company's own site. Fail one and it is left out. Each one is a column." values={draft.mustHaves} placeholder="Add a rule" tone="green"
                onChange={(v) => { const old = new Map(draft.mustHaves.map((m, i) => [m, draft.mustLabels?.[i]])); setDraft((d) => (d ? { ...d, mustHaves: v, mustLabels: v.map((m) => old.get(m) ?? m.split(/\s+/).slice(0, 3).join(" ")) } : d)); }} />
              <Chips label="Nice to have" hint="Adds to the fit score. Never leaves anyone out." values={draft.niceToHaves} onChange={(v) => set("niceToHaves", v)} placeholder="Add a rule" />
              <Chips label="Competitors" hint="Never shown as leads. Kept in your Playbook for every hunt." values={competitors} onChange={setCompetitors} placeholder="Add a name or website" tone="red" />
              <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: 16, padding: "14px 0", borderTop: "1px solid var(--border-light)" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}><span style={{ fontWeight: 600 }}>Stage</span><span className="faint" style={{ fontSize: 12 }}>Unknown stages are kept.</span></div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{STAGES.map((s) => { const on = draft.stages.includes(s); return <button key={s} className={`tag ${on ? "green" : "outline"}`} style={{ cursor: "pointer", height: 26 }} onClick={() => set("stages", on ? draft.stages.filter((x) => x !== s) : [...draft.stages, s])}>{s}</button>; })}</div>
              </div>
              <Chips label="Countries" hint="Where they are based. Empty means anywhere." values={draft.countries} onChange={(v) => set("countries", v)} placeholder="Add a country" />
              <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: 16, padding: "14px 0", borderTop: "1px solid var(--border-light)" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}><span style={{ fontWeight: 600 }}>Company size</span><span className="faint" style={{ fontSize: 12 }}>People, when it is known.</span></div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input className="input tabular" style={{ width: 90 }} placeholder="Any" value={draft.employeesMin ?? ""} onChange={(e) => set("employeesMin", e.target.value ? Number(e.target.value) : null)} />
                  <span className="faint">to</span>
                  <input className="input tabular" style={{ width: 90 }} placeholder="Any" value={draft.employeesMax ?? ""} onChange={(e) => set("employeesMax", e.target.value ? Number(e.target.value) : null)} />
                </div>
              </div>
              <Chips label="People" hint="Job titles of the person who would buy." values={draft.titles} onChange={(v) => set("titles", v)} placeholder="Add a title" tone="blue" />
              <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: 16, padding: "14px 0", borderTop: "1px solid var(--border-light)" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}><span style={{ fontWeight: 600 }}>Contact details</span><span className="faint" style={{ fontSize: 12, lineHeight: 1.4 }}>What Scout looks up for each person.</span></div>
                <div className="contact-opts">
                  <div className="contact-opt"><Switch on disabled title="Always on" /><span className="contact-text"><b>Work email, checked twice</b><span className="faint">Hunter or Apollo finds it, ZeroBounce checks it · about 1 credit each</span></span></div>
                  <div className="contact-opt"><Switch on disabled title="Always on" /><span className="contact-text"><b>LinkedIn profile</b><span className="faint">Comes with the email when Apollo has it · free</span></span><span className="contact-fixed">Always on</span></div>
                  <div className={`contact-opt ${findPhones ? "warn" : ""}`} onClick={() => setFindPhones((v) => !v)} style={{ cursor: "pointer" }}>
                    <Switch on={findPhones} onChange={setFindPhones} />
                    <span className="contact-text"><b>Mobile phone numbers</b><span className="contact-cost">Costly: Apollo charges 8 more credits for each mobile it finds</span>
                      {findPhones && <span className="contact-detail">That is up to 9 credits a person: 1 to look, 8 more when there is a number. With {size} companies and a few people at each, it adds up fast. Nothing more is charged when no number is found. Numbers arrive a few minutes after the emails.</span>}
                    </span>
                  </div>
                </div>
              </div>
              {draft.provider && (
                <Chips label={draft.provider.label} hint={`${draft.provider.question} Scout looks for these on each site, and adds any new one it finds.`} placeholder="Add a provider"
                  values={draft.provider.known.map((k) => k.name)}
                  onChange={(v) => set("provider", { ...draft.provider!, known: v.map((n) => draft.provider!.known.find((k) => k.name === n) ?? { name: n, domains: [] }) })} />
              )}
              {(draft.extract?.length ?? 0) > 0 && (
                <Chips label="Also find" hint="Extra columns, each answered from the company's own site with a quote." placeholder="Add a column, e.g. Pricing"
                  values={draft.extract!.map((e) => e.label)}
                  onChange={(v) => set("extract", v.map((l) => draft.extract!.find((e) => e.label === l) ?? { label: l, question: `What is their ${l.toLowerCase()}?` }))} />
              )}
              <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: 16, padding: "14px 0", borderTop: "1px solid var(--border-light)" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}><span style={{ fontWeight: 600 }}>How many</span><span className="faint" style={{ fontSize: 12 }}>New companies to read this run.</span></div>
                <div style={{ display: "flex", gap: 6 }}>{[10, 25, 50].map((n) => <button key={n} className={`view-tab ${size === n ? "active" : ""}`} style={{ border: "1px solid var(--border-medium)" }} onClick={() => setSize(n)}>{n}</button>)}</div>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 16, borderTop: "1px solid var(--border-light)" }}>
                <button className="btn md" onClick={() => setDraft(null)}>Start over</button>
                <button className="btn md primary" disabled={busy !== null || !draft.mustHaves.length} onClick={run}>{busy === "run" ? <Spinner /> : <IconPlus size={14} />}Find companies</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
