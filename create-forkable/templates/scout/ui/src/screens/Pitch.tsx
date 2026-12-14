// D12: Your pitch. What you sell, filled from your own website, and why each hunt cares (its
// angle). Every draft is written from these, plus the quotes Scout found on the lead's site.

import { useEffect, useState } from "react";
import { IconPencil, IconPlus, IconX } from "@tabler/icons-react";
import { api, type Hunt, type Pitch } from "../lib/api";
import { useStore } from "../lib/store";
import { Spinner } from "../components/bits";

const TONES = ["Short", "Plain words", "Formal", "Playful", "Warm"];
const blank = (name: string, first: boolean): Pitch => ({ id: "new", name, one_line: "", who: "", ask: "A 20-minute call", problems: [], proof: "", tone: ["Short", "Plain words"], signature: "", site: null, sources: [], is_default: first });

export function PitchPage() {
  const { hunts, refresh, toast } = useStore();
  const [list, setList] = useState<Pitch[] | null>(null);
  const [site, setSite] = useState("");
  const [p, setP] = useState<Pitch | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [prob, setProb] = useState("");
  const load = async (pick?: string) => {
    const r = await api<{ pitches: Pitch[]; site: string | null }>("/pitch");
    setList(r.pitches);
    setSite((s) => s || r.pitches[0]?.site || r.site || "");
    setP(r.pitches.find((x) => x.id === pick) ?? r.pitches[0] ?? blank("Product", true));
  };
  useEffect(() => { void load(); }, []);
  const read = async () => {
    setReading(true); setErr(null);
    try { const r = await api<{ pitch: Pitch }>("/pitch/from-site", { method: "POST", json: { site, pitchId: p?.id !== "new" ? p?.id : undefined } }); await load(r.pitch.id); toast(`Read ${site}`); }
    catch (e) { setErr((e as Error).message); }
    setReading(false);
  };
  const save = async () => {
    if (!p) return;
    setSaving(true); setErr(null);
    try { const r = await api<{ pitch: Pitch }>(`/pitch/${p.id}`, { method: "PUT", json: p }); await load(r.pitch.id); toast("Saved"); }
    catch (e) { setErr((e as Error).message); }
    setSaving(false);
  };
  if (!list || !p) return <><Top /><div className="empty"><Spinner size={18} /></div></>;
  const set = (patch: Partial<Pitch>) => setP({ ...p, ...patch });
  return (
    <>
      <Top />
      <div className="table-wrap">
        <div className="settings">
          <div className="settings-head" style={{ flexDirection: "row", alignItems: "flex-end", display: "flex", gap: 12 }}>
            <div style={{ flex: 1 }}><h1>What you sell</h1><p>Every draft starts here. {p.site ? `Scout filled this from ${p.site}${p.sources.length ? ` (${p.sources.length} pages read)` : ""}.` : "Scout can fill it from your website."} Change anything; your words win.</p></div>
            <div className="seg2">
              {list.map((x) => <button key={x.id} className={x.id === p.id ? "on" : ""} onClick={() => setP(x)}>{x.name}</button>)}
              {p.id === "new" && list.length > 0 && <button className="on">{p.name}</button>}
              <button title="Another pitch, e.g. a partnership pitch" onClick={() => setP(blank(list.length ? "Partnership" : "Product", !list.length))}><IconPlus size={13} /></button>
            </div>
          </div>
          <form className="site-row" onSubmit={(e) => { e.preventDefault(); void read(); }}>
            <input className="input" value={site} placeholder="Your company's website, like acme.com" onChange={(e) => setSite(e.target.value)} />
            <button className="btn md" disabled={reading || site.trim().length < 4}>{reading && <Spinner size={12} />}{p.site ? "Read my site again" : "Fill it from my site"}</button>
          </form>
          {p.id === "new" || list.length > 1 ? <label className="col-field"><span>Name of this pitch</span><input className="input" value={p.name} onChange={(e) => set({ name: e.target.value })} /></label> : null}
          <label className="col-field"><span>In one line</span><input className="input" value={p.one_line} placeholder="What you sell, in one plain sentence" onChange={(e) => set({ one_line: e.target.value })} /></label>
          <div className="two">
            <label className="col-field"><span>Who it's for</span><textarea className="textarea" rows={2} value={p.who} onChange={(e) => set({ who: e.target.value })} /></label>
            <label className="col-field"><span>What you're asking for</span><textarea className="textarea" rows={2} value={p.ask} onChange={(e) => set({ ask: e.target.value })} /></label>
          </div>
          <div className="col-field"><span>Problems it removes</span>
            <div className="list-card" style={{ padding: "6px 10px" }}>
              {p.problems.map((x, i) => <div key={i} className="prob">· <input value={x} onChange={(e) => set({ problems: p.problems.map((y, j) => (j === i ? e.target.value : y)) })} /><button className="icon-btn" onClick={() => set({ problems: p.problems.filter((_, j) => j !== i) })}><IconX size={12} /></button></div>)}
              <form className="prob" onSubmit={(e) => { e.preventDefault(); if (prob.trim()) { set({ problems: [...p.problems, prob.trim()] }); setProb(""); } }}><span className="faint">+</span><input value={prob} placeholder="Add one" onChange={(e) => setProb(e.target.value)} /></form>
            </div>
          </div>
          <div className="col-field"><span>Booking link <span className="faint" style={{ fontWeight: 400 }}>(optional: Cal.com, Calendly or a Google booking page)</span></span>
            <div className="site-row">
              <input className="input" style={!p.booking_url ? { borderStyle: "dashed" } : undefined} value={p.booking_url ?? ""} placeholder="https://cal.com/you/20min" onChange={(e) => set({ booking_url: e.target.value })} />
              <div className="seg2" style={{ flexShrink: 0 }}>
                {([["first", "Every first email"], ["replies", "Only replies"], ["never", "Never"]] as const).map(([k, l]) => <button type="button" key={k} className={(p.booking_when ?? "first") === k ? "on" : ""} onClick={() => set({ booking_when: k })}>{l}</button>)}
              </div>
            </div>
            <span className="faint" style={{ fontSize: 12 }}>{!p.booking_url?.trim() ? "Without a link, drafts ask for a call and replies offer to send times." : (p.booking_when ?? "first") === "first" ? "Every first email ends with this link, and so do replies." : (p.booking_when === "replies" ? "First emails ask for a call; replies offer this link." : "Drafts never include it.")}</span>
          </div>
          <label className="col-field"><span>Proof <span className="faint" style={{ fontWeight: 400 }}>(optional: a customer, a number, a quote you may use)</span></span>
            <input className="input" style={!p.proof ? { borderStyle: "dashed" } : undefined} value={p.proof} placeholder="Nothing yet. Drafts say less when there's no proof." onChange={(e) => set({ proof: e.target.value })} /></label>
          <div className="two">
            <div className="col-field"><span>How you write</span><div className="seg">{TONES.map((t) => <button type="button" key={t} className={p.tone.includes(t) ? "on" : ""} onClick={() => set({ tone: p.tone.includes(t) ? p.tone.filter((x) => x !== t) : [...p.tone, t] })}>{t}</button>)}</div></div>
            <label className="col-field"><span>Signature</span><textarea className="textarea" rows={2} value={p.signature} onChange={(e) => set({ signature: e.target.value })} /></label>
          </div>
          {err && <span className="col-err">{err}</span>}
          <div className="save-row">
            <span className="faint" style={{ fontSize: 12, flex: 1 }}>{p.sources.length ? `Read from ${p.sources.map((s) => s.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")).join(", ")}` : ""}</span>
            {p.id !== "new" && list.length > 1 && <button className="btn md ghost" onClick={async () => { await api(`/pitch/${p.id}`, { method: "DELETE" }); await load(); }}>Delete this pitch</button>}
            <button className="btn md primary" disabled={saving || !p.one_line.trim()} onClick={save}>{saving && <Spinner size={12} />}Save</button>
          </div>

          <section>
            <div className="sec-head"><div><h2>Why each hunt cares</h2><p>Written by your AI from each hunt's description the first time you email someone there. Edit it here.</p></div></div>
            <div className="list-card">
              {hunts.length === 0 && <div className="list-row"><span className="faint">No hunts yet.</span></div>}
              {hunts.map((h) => <Angle key={h.id} h={h} onSaved={refresh} />)}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

function Angle({ h, onSaved }: { h: Hunt; onSaved: () => Promise<void> }) {
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState(h.angle ?? "");
  const [busy, setBusy] = useState(false);
  const write = async () => { setBusy(true); const r = await api<{ angle: string | null }>(`/hunts/${h.id}/angle?write=1`).catch(() => ({ angle: null })); setV(r.angle ?? ""); setBusy(false); await onSaved(); };
  const save = async () => { await api(`/hunts/${h.id}`, { method: "PATCH", json: { angle: v } }); setEdit(false); await onSaved(); };
  return (
    <div className="list-row" style={{ alignItems: "flex-start" }}>
      <span style={{ fontWeight: 500, width: 200, flexShrink: 0 }} className="ellipsis">{h.name}</span>
      {edit ? <textarea className="textarea" rows={2} style={{ flex: 1 }} autoFocus value={v} onChange={(e) => setV(e.target.value)} /> : <span className="muted" style={{ flex: 1, lineHeight: 1.45 }}>{h.angle ?? <span className="faint">Not written yet.</span>}</span>}
      {edit ? <button className="btn" onClick={save}>Save</button>
        : h.angle ? <button className="btn ghost" onClick={() => { setV(h.angle ?? ""); setEdit(true); }}><IconPencil size={13} />Edit</button>
        : <button className="btn ghost" disabled={busy} onClick={write}>{busy && <Spinner size={11} />}Write it</button>}
    </div>
  );
}

function Top() {
  return <div className="topbar"><div className="topbar-title"><IconPencil size={16} /><span>Your pitch</span></div></div>;
}
