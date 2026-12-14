// D18: the Playbook. What Scout learned from you, in plain words: competitors it never shows,
// what a strong fit looks like (weighted rules that set every fit score), how you write, and the
// emails of yours that got replies. Every hunt reads it before it searches; every draft before it writes.

import { useEffect, useState, type ReactNode } from "react";
import { IconBook2, IconPlus, IconTrash, IconX } from "@tabler/icons-react";
import { api, type ModelEmail, type Playbook as PlaybookData, type PlaybookItem, type Step } from "../lib/api";
import { useStore } from "../lib/store";
import { Spinner } from "../components/bits";

/** Fired whenever the Playbook changes, so the sidebar count stays right. */
export const PLAYBOOK_EVENT = "scout-playbook";
export const playbookChanged = () => dispatchEvent(new Event(PLAYBOOK_EVENT));

type Kind = "like" | "fit" | "style";
const STEP_LABEL: Record<Step, string> = { first: "First email", follow_up: "Follow-up", reply: "Reply" };
const STEP_WORD: Record<Step, string> = { first: "first email", follow_up: "follow-up", reply: "reply" };
const fmtWeight = (w: number | null) => (w == null ? "0" : w > 0 ? `+${w}` : `−${Math.abs(w)}`);
const parseWeight = (s: string) => { const n = Number(s.replace(/[−–]/g, "-").replace(/[^\d.-]/g, "")); return Number.isFinite(n) ? Math.round(n) : null; };

export function Switch({ on, onChange, disabled, title }: { on: boolean; onChange?: (v: boolean) => void; disabled?: boolean; title?: string }) {
  return <button type="button" role="switch" aria-checked={on} title={title} className={`switch ${on ? "on" : ""}`} disabled={disabled} onClick={(e) => { e.stopPropagation(); onChange?.(!on); }}><span /></button>;
}

/** Text you can click and change; saves on Enter or when you click away. */
function EditText({ value, onSave, className, placeholder }: { value: string; onSave: (v: string) => void; className?: string; placeholder?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = () => { const t = v.trim(); if (!t) { setV(value); return; } if (t !== value) onSave(t); };
  return <input className={`pb-edit ${className ?? ""}`} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={save}
    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setV(value); (e.target as HTMLInputElement).blur(); } }} />;
}

function WeightInput({ value, onSave }: { value: number | null; onSave: (n: number) => void }) {
  const [v, setV] = useState(fmtWeight(value));
  useEffect(() => setV(fmtWeight(value)), [value]);
  const save = () => { const n = parseWeight(v); if (n == null || n === value) { setV(fmtWeight(value)); return; } onSave(n); };
  return <input className={`pb-weight tabular ${(value ?? 0) < 0 ? "neg" : "pos"}`} value={v} title="Points this rule adds to the fit score (negative takes them away)" onChange={(e) => setV(e.target.value)} onBlur={save}
    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />;
}

function Section({ title, sub, action, children }: { title: string; sub: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="pb-section">
      <div className="pb-head"><h2>{title}</h2><span className="faint">{sub}</span><span className="spacer" />{action}</div>
      {children}
    </section>
  );
}

export function Playbook() {
  const { companies, hunt, toast } = useStore();
  const [pb, setPb] = useState<PlaybookData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState<"competitor" | Kind | null>(null);
  const [text, setText] = useState("");
  const [weight, setWeight] = useState("+20");
  const [fitMin, setFitMin] = useState("");
  const load = async () => {
    try { const p = await api<PlaybookData>("/playbook"); setPb(p); setFitMin(p.fitMin == null ? "" : String(p.fitMin)); setErr(null); }
    catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { void load(); }, []);

  const listOf = (k: PlaybookItem["kind"]): keyof PlaybookData => (k === "competitor" ? "competitors" : k);
  const put = (item: PlaybookItem) => setPb((p) => {
    if (!p) return p;
    const key = listOf(item.kind) as "competitors" | Kind;
    const list = p[key];
    return { ...p, [key]: list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item] };
  });
  const patch = async (item: PlaybookItem, body: { text?: string; weight?: number; on?: boolean }) => {
    put({ ...item, ...body });
    try { const r = await api<{ item: PlaybookItem }>(`/playbook/${item.id}`, { method: "PATCH", json: body }); put(r.item); playbookChanged(); }
    catch (e) { toast((e as Error).message); put(item); }
  };
  const remove = async (item: PlaybookItem) => {
    try {
      await api(`/playbook/${item.id}`, { method: "DELETE" });
      setPb((p) => { if (!p) return p; const key = listOf(item.kind) as "competitors" | Kind; return { ...p, [key]: p[key].filter((x) => x.id !== item.id) }; });
      toast(item.kind === "competitor" ? `${item.domain ?? item.text} is no longer a competitor` : "Rule deleted");
      playbookChanged();
    } catch (e) { toast((e as Error).message); }
  };
  const add = async () => {
    const t = text.trim();
    if (!t || !adding) return;
    try {
      const json = adding === "competitor" ? { kind: "competitor", domain: t } : { kind: adding, text: t, weight: adding === "fit" ? parseWeight(weight) ?? 0 : undefined, source: "You added it" };
      const r = await api<{ item: PlaybookItem }>("/playbook", { method: "POST", json });
      put(r.item); setText(""); setWeight("+20"); playbookChanged();
      if (adding !== "competitor") setAdding(null);
    } catch (e) { toast((e as Error).message); }
  };
  const saveFitMin = async () => {
    const v = fitMin.trim();
    const n = v ? parseWeight(v) : null;
    if (v && n == null) { setFitMin(pb?.fitMin == null ? "" : String(pb.fitMin)); return; }
    if ((pb?.fitMin ?? null) === n) return;
    try { await api("/playbook/fit-min", { method: "PUT", json: { fitMin: n } }); setPb((p) => (p ? { ...p, fitMin: n } : p)); toast(n == null ? "Showing every fit" : `Showing companies with a fit of ${n} or more`); }
    catch (e) { toast((e as Error).message); }
  };
  const startAdd = (k: "competitor" | Kind) => { setAdding(k); setText(""); };

  if (!pb) return <><Top />{err ? <div className="empty"><h2>The Playbook did not load</h2><p>{err}</p><button className="btn md" onClick={load}>Try again</button></div> : <div className="empty"><Spinner size={18} /></div>}</>;

  const addRow = (k: Kind, placeholder: string) => adding === k && (
    <form className="pb-row pb-new" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      {k === "fit" ? <input className="pb-weight tabular pos" value={weight} onChange={(e) => setWeight(e.target.value)} title="Points: +30 adds, −25 takes away" /> : <span className={`pb-dot ${k}`} />}
      <input className="pb-edit" autoFocus value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setAdding(null); }} />
      <button className="btn" type="submit" disabled={!text.trim()}>Add</button>
      <button className="icon-btn" type="button" title="Cancel" onClick={() => setAdding(null)}><IconX size={14} /></button>
    </form>
  );
  const ruleRow = (item: PlaybookItem) => (
    <div key={item.id} className={`pb-row ${item.on ? "" : "off"}`}>
      {item.kind === "fit" ? <WeightInput value={item.weight} onSave={(n) => patch(item, { weight: n })} /> : <span className={`pb-dot ${item.kind}`} />}
      <EditText value={item.text} onSave={(t) => patch(item, { text: t })} />
      {item.source && <span className="pb-source faint">{item.source}</span>}
      <Switch on={item.on} onChange={(on) => patch(item, { on })} title={item.on ? "On: Scout uses it. Click to turn off." : "Off: Scout ignores it. Click to turn on."} />
      <button className="icon-btn pb-del" title="Delete" onClick={() => remove(item)}><IconTrash size={13} /></button>
    </div>
  );

  const passed = companies.filter((c) => c.status === "passed");
  const min = pb.fitMin;
  const shown = min == null ? passed.length : passed.filter((c) => (c.fit ?? 0) >= min).length;
  const steps: Step[] = ["first", "follow_up", "reply"];

  return (
    <>
      <Top />
      <div className="table-wrap">
        <div className="settings pb">
          <div className="settings-head">
            <h1>Playbook</h1>
            <p>What Scout has learned from you, in plain words. Every hunt reads it before it searches, and every draft reads it before it writes. Change anything.</p>
          </div>

          <Section title="Competitors" sub="Never shown as leads, in any hunt" action={<button className="link-btn" onClick={() => startAdd("competitor")}><IconPlus size={12} />Add a website</button>}>
            <div className="card pb-card">
              {(pb.competitors.length > 0 || adding === "competitor") && (
                <div className="pb-chips">
                  {pb.competitors.map((c) => (
                    <span key={c.id} className={`pb-chip ${c.on ? "" : "off"}`} title={c.source ?? undefined}>{c.domain ?? c.text}<button className="icon-btn" title={`Stop treating ${c.domain ?? c.text} as a competitor`} onClick={() => remove(c)}><IconX size={11} /></button></span>
                  ))}
                  {adding === "competitor" && (
                    <form onSubmit={(e) => { e.preventDefault(); void add(); }}>
                      <input className="input pb-chip-input" autoFocus value={text} placeholder="Their website, like acme.com" onChange={(e) => setText(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Escape") setAdding(null); }} onBlur={() => { if (!text.trim()) setAdding(null); }} />
                    </form>
                  )}
                </div>
              )}
              {pb.like.map(ruleRow)}
              {pb.competitors.length === 0 && pb.like.length === 0 && adding !== "competitor" && (
                <div className="pb-empty">No competitors yet. Mark one from a hunt's Companies table, or add their website here. Scout then leaves them out of every hunt.</div>
              )}
            </div>
          </Section>

          <Section title="What a strong fit looks like" sub="Sets every fit score" action={<button className="link-btn" onClick={() => startAdd("fit")}><IconPlus size={12} />Add a rule</button>}>
            <div className="card pb-card">
              {pb.fit.map(ruleRow)}
              {addRow("fit", "Like: sells to small teams, not only to developers")}
              {pb.fit.length === 0 && adding !== "fit" && <div className="pb-empty">No fit rules yet. Rate a few companies in a hunt and Scout writes them for you, or add one here. Each rule adds or takes away points.</div>}
              <form className="pb-row pb-cutoff" onSubmit={(e) => { e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur(); }}>
                <span>Show companies with a fit of</span>
                <input className="pb-min tabular" value={fitMin} placeholder="any" inputMode="numeric" onChange={(e) => setFitMin(e.target.value)} onBlur={saveFitMin} />
                <span>or more</span>
                <span className="pb-source faint">{min == null ? "Empty shows every company" : hunt ? `${shown} of ${passed.length} passed in ${hunt.name}` : ""}</span>
              </form>
            </div>
          </Section>

          <Section title="How you write" sub="Learned from your edits and sent emails" action={<button className="link-btn" onClick={() => startAdd("style")}><IconPlus size={12} />Add a rule</button>}>
            <div className="card pb-card">
              {pb.style.map(ruleRow)}
              {addRow("style", "Like: ask for 20 minutes, not “a quick call”")}
              {pb.style.length === 0 && adding !== "style" && <div className="pb-empty">Nothing yet. When you change a draft before you send it, Scout asks if it should do that in every email.</div>}
            </div>
          </Section>

          <Section title="Emails that got replies" sub="New drafts follow the one for their step">
            <div className="pb-models">
              {steps.map((s) => {
                const st = pb.steps.find((x) => x.step === s) ?? { step: s, sent: 0, replied: 0, model: null };
                return <ModelCard key={s} step={s} sent={st.sent} replied={st.replied} model={st.model} />;
              })}
            </div>
          </Section>
        </div>
      </div>
    </>
  );
}

function ModelCard({ step, sent, replied, model }: { step: Step; sent: number; replied: number; model: ModelEmail | null }) {
  const count = <span className="faint tabular">{replied} {replied === 1 ? "reply" : "replies"} from {sent} sent</span>;
  if (!model) return (
    <div className="pb-model empty-model">
      <div className="pb-model-top"><b>{STEP_LABEL[step]}</b><span className="spacer" />{count}</div>
      <span className="muted">No {STEP_WORD[step]} has a reply yet. The first one that gets a reply becomes the model for the rest.</span>
    </div>
  );
  return (
    <div className="pb-model">
      <div className="pb-model-top"><b className="accent">{STEP_LABEL[step]}</b><span className="spacer" /><span className="tabular" style={{ color: "var(--accent-text)" }}>{replied} {replied === 1 ? "reply" : "replies"} from {sent} sent</span></div>
      <span className="pb-model-subject">{model.subject}</span>
      <span className="pb-model-body muted">{model.body}</span>
      {(model.to_name || model.company) && <span className="faint" style={{ fontSize: 12 }}>To {[model.to_name, model.company].filter(Boolean).join(" at ")}</span>}
    </div>
  );
}

function Top() {
  return <div className="topbar"><div className="topbar-title"><IconBook2 size={16} /><span>Playbook</span></div><span className="spacer" /><span className="faint hide-sm">Every hunt and every draft reads this first</span></div>;
}
