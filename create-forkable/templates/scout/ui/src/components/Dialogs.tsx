// Dialogs used across screens: push to HubSpot or Attio, the hunt menu (rename, edit, duplicate,
// delete), add a company by its website, "Find more" with what it will cost, and Send feedback.

import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { IconArrowRight, IconCopy, IconDots, IconDownload, IconExternalLink, IconMessage2, IconPencil, IconPlayerPlay, IconPlus, IconTrash, IconWorldWww, IconX } from "@tabler/icons-react";
import { api, ApiError, download, type Hunt, type PushPlan, type PushResult } from "../lib/api";
import { useStore } from "../lib/store";
import { appLogo } from "./AppsDialog";
import { Popover } from "./Columns";
import { Check, Spinner } from "./bits";

export function Modal({ title, icon, onClose, children, foot, width = 620 }: { title: ReactNode; icon?: ReactNode; onClose: () => void; children: ReactNode; foot?: ReactNode; width?: number }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog" role="dialog" style={{ width }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-head">{icon}<span style={{ fontWeight: 600 }}>{title}</span><span className="spacer" /><button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconX size={16} /></button></div>
        <div className="dialog-body">{children}</div>
        {foot && <div className="dialog-foot">{foot}</div>}
      </div>
    </div>
  );
}

const NAME = { hubspot: "HubSpot", attio: "Attio" } as const;

/** D9 / D10: what goes where, what already exists, and the choices, before anything is written. */
export function PushDialog({ platform, companyIds, onClose }: { platform: "hubspot" | "attio"; companyIds: string[]; onClose: () => void }) {
  const { hunt, refresh, toast } = useStore();
  const [plan, setPlan] = useState<PushPlan | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [list, setList] = useState(true);
  const [fields, setFields] = useState(true);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<PushResult | null>(null);
  useEffect(() => {
    if (!hunt) return;
    api<PushPlan>(`/crm/${platform}/plan`, { method: "POST", json: { huntId: hunt.id, companyIds } }).then(setPlan).catch((e) => setErr((e as Error).message));
  }, [platform, companyIds.join(",")]);
  const name = NAME[platform];
  const push = async () => {
    if (!hunt) return;
    setBusy(true); setErr(null);
    try {
      const r = await api<PushResult>(`/crm/${platform}/push`, { method: "POST", json: { huntId: hunt.id, companyIds, list, createFields: fields, overwrite } });
      setDone(r); await refresh();
      if (!r.errors.length) toast(`In ${name} now`);
    } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); }
    setBusy(false);
  };
  const logo = <img src={appLogo(platform)} alt="" width={20} height={20} style={{ borderRadius: 5, background: "#fff" }} />;
  if (done) return (
    <Modal title={`In ${name} now`} icon={logo} onClose={onClose} width={560}
      foot={<><span className="spacer" />{done.listUrl && <a className="btn md" href={done.listUrl} target="_blank" rel="noreferrer">Open the list in {name}<IconExternalLink size={13} /></a>}<button className="btn md primary" onClick={onClose}>Done</button></>}>
      <div className="push-done">
        <p>{pushLine(done.companies.created, done.companies.updated, "company", "companies")} {pushLine(done.people.created, done.people.updated, "person", "people")}{done.people.created + done.people.updated ? " Each person is linked to their company." : ""}</p>
        {done.listName && <p className="muted">All of them are in the list “{done.listName}”.</p>}
        {done.errors.length > 0 && <div className="col-err" style={{ display: "flex", flexDirection: "column", gap: 4 }}><b>{done.errors.length} {done.errors.length === 1 ? "thing" : "things"} didn't go through:</b>{done.errors.slice(0, 6).map((e) => <span key={e}>{e}</span>)}</div>}
      </div>
    </Modal>
  );
  return (
    <Modal title={`Push to ${name}`} icon={logo} onClose={onClose} width={720}
      foot={<><span className="faint" style={{ fontSize: 12, flex: 1 }}>Nothing changes in {name} until you press Push.</span><button className="btn md" onClick={onClose}>Cancel</button>
        <button className="btn md primary" disabled={!plan || busy} onClick={push}>{busy ? <Spinner size={12} /> : null}Push {plan ? `${plan.companies} ${plan.companies === 1 ? "company" : "companies"}${plan.people ? ` and ${plan.people} ${plan.people === 1 ? "person" : "people"}` : ""}` : ""}</button></>}>
      {err && <div className="col-err" style={{ margin: "0 20px" }}>{err}</div>}
      {!plan && !err && <div className="empty" style={{ minHeight: 220 }}><Spinner size={18} /><p>Reading your {name} fields and checking what's already there…</p></div>}
      {plan && (
        <div className="push-body">
          <div className="push-stats">
            <div className="soft"><b>{plan.companies} {plan.companies === 1 ? "company" : "companies"}</b><span className="muted">{plan.already ? `${plan.companies - plan.already} new · ${plan.already} already in ${name}${plan.alreadyNames.length ? ` (${plan.alreadyNames.join(", ")})` : ""}, matched by domain` : `All new to ${name}, matched by domain`}</span></div>
            <div className="soft"><b>{plan.people} {plan.people === 1 ? "person" : "people"}</b><span className="muted">{plan.people ? "Matched by email · each linked to their company" : "No people with checked emails yet. Find people first to include them."}</span></div>
          </div>
          <div className="map">
            <div className="map-row head"><span>From Scout</span><span /><span>To {name}</span></div>
            {plan.mapping.map(([a, b]) => <div key={a} className="map-row"><span>{a}</span><span className="faint">→</span><span>{b.split(" · ").map((x, i) => <span key={x}>{i ? " · " : ""}<span style={/^(Scout:|List entry)/.test(x) ? { color: "var(--accent-text)" } : undefined}>{x}</span></span>)}</span></div>)}
          </div>
          <div className="push-opts">
            <button className="opt-row" onClick={() => setList(!list)}><Check on={list} /><span>Add them to a list: <b>{plan.list}</b>{platform === "attio" ? ", with Fit and Stage on each entry" : ""}</span></button>
            {plan.newFields.length > 0 && <button className="opt-row" onClick={() => setFields(!fields)}><Check on={fields} /><span>Create {plan.newFields.length} “Scout” {plan.newFields.length === 1 ? "field" : "fields"} in {name} <span className="faint">({plan.newFields.slice(0, 5).join(", ")}{plan.newFields.length > 5 ? "…" : ""})</span></span></button>}
            {plan.already > 0 && (
              <div className="opt-row" style={{ cursor: "default" }}><span className="muted" style={{ width: 210 }}>For the {plan.already} already in {name}</span>
                <div className="seg2"><button className={!overwrite ? "on" : ""} onClick={() => setOverwrite(false)}>Fill empty fields only</button><button className={overwrite ? "on" : ""} onClick={() => setOverwrite(true)}>Overwrite with Scout's data</button></div>
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

/** The ⋯ menu of a hunt: add a company, rename or edit it, copy it, export it, delete it. */
export function HuntMenu({ anchor, onClose, onEdit, onAdd }: { anchor: DOMRect; onClose: () => void; onEdit: (focus: "name" | "rules") => void; onAdd: () => void }) {
  const { hunt, refresh, toast, setHuntId } = useStore();
  const nav = useNavigate();
  const [confirm, setConfirm] = useState(false);
  if (!hunt) return null;
  const dup = async () => {
    const r = await api<{ id: string }>(`/hunts/${hunt.id}/duplicate`, { method: "POST", json: {} });
    onClose(); await refresh(); setHuntId(r.id); nav(`/app/companies?hunt=${r.id}`); toast(`Copied ${hunt.name}. Change what it looks for, then press Find more.`);
  };
  const del = async () => {
    await api(`/hunts/${hunt.id}`, { method: "DELETE" });
    onClose(); toast(`${hunt.name} deleted · in Recently deleted (Your data) for 30 days`);
    try { localStorage.removeItem("scout-hunt"); } catch { /* private mode */ }
    nav("/app/companies"); await refresh();
  };
  return (
    <Popover anchor={anchor} onClose={onClose} width={240} align="right">
      <button className="menu-item" onClick={() => { onClose(); onAdd(); }}><IconWorldWww size={14} />Add a company by its website</button>
      <div className="menu-sep" />
      <button className="menu-item" onClick={() => { onClose(); onEdit("name"); }}><IconPencil size={14} />Rename</button>
      <button className="menu-item" onClick={() => { onClose(); onEdit("rules"); }}><IconPencil size={14} />Edit what it looks for</button>
      <button className="menu-item" onClick={dup}><IconCopy size={14} />Duplicate<span className="menu-hint">same rules, no companies</span></button>
      <button className="menu-item" onClick={() => { onClose(); download(`/hunts/${hunt.id}/export.csv?what=companies`); }}><IconDownload size={14} />Export companies (CSV)</button>
      <button className="menu-item" onClick={() => { onClose(); download(`/hunts/${hunt.id}/export.csv?what=people`); }}><IconDownload size={14} />Export people (CSV)</button>
      <div className="menu-sep" />
      {confirm ? <button className="menu-item danger" onClick={del}><IconTrash size={14} />Delete it? Back from Your data for 30 days</button>
        : <button className="menu-item danger" onClick={() => setConfirm(true)}><IconTrash size={14} />Delete hunt</button>}
    </Popover>
  );
}

const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

/** Rename a hunt or change what it looks for. New rules apply to companies found from now on. */
export function HuntEditDialog({ focus, onClose }: { focus: "name" | "rules"; onClose: () => void }) {
  const { hunt, refresh, toast } = useStore();
  const [h, setH] = useState(() => ({ name: hunt?.name ?? "", prompt: hunt?.prompt ?? "", must: (hunt?.must_haves ?? []).join("\n"), nice: (hunt?.nice_to_haves ?? []).join("\n"), titles: (hunt?.titles ?? []).join(", "),
    countries: (hunt?.countries ?? []).join(", "), max: hunt?.max_companies ?? 25, angle: hunt?.angle ?? "" }));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!hunt) return null;
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ searchChanged: boolean }>(`/hunts/${hunt.id}`, { method: "PATCH", json: { name: h.name, prompt: h.prompt, mustHaves: lines(h.must), niceToHaves: lines(h.nice), titles: h.titles.split(",").map((x) => x.trim()).filter(Boolean), countries: h.countries.split(",").map((x) => x.trim()).filter(Boolean), maxCompanies: Number(h.max) || 25, angle: h.angle } });
      toast(r.searchChanged ? "Saved. Find more uses the new search; companies already judged keep their verdicts." : "Saved");
      onClose(); await refresh();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const set = (k: keyof typeof h) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setH({ ...h, [k]: e.target.value });
  return (
    <Modal title={focus === "name" ? "Rename hunt" : "Edit what it looks for"} onClose={onClose} width={620}
      foot={<><span className="spacer" /><button className="btn md" onClick={onClose}>Cancel</button><button className="btn md primary" disabled={busy || !h.name.trim()} onClick={save}>{busy && <Spinner size={12} />}Save</button></>}>
      <div className="form-col">
        <label className="col-field"><span>Name</span><input className="input" autoFocus={focus === "name"} value={h.name} onChange={set("name")} /></label>
        {focus === "rules" && <>
          <label className="col-field"><span>Who you're looking for</span><textarea className="textarea" rows={3} autoFocus value={h.prompt} onChange={set("prompt")} /></label>
          <label className="col-field"><span>Rules a company must pass, one per line</span><textarea className="textarea" rows={4} value={h.must} onChange={set("must")} /></label>
          <label className="col-field"><span>Nice to have, one per line</span><textarea className="textarea" rows={2} value={h.nice} onChange={set("nice")} /></label>
          <div style={{ display: "flex", gap: 12 }}>
            <label className="col-field" style={{ flex: 1 }}><span>Countries</span><input className="input" value={h.countries} onChange={set("countries")} placeholder="Any" /></label>
            <label className="col-field" style={{ width: 150 }}><span>Companies per run</span><input className="input tabular" type="number" min={5} max={100} value={h.max} onChange={set("max")} /></label>
          </div>
          <label className="col-field"><span>People to find (titles)</span><input className="input" value={h.titles} onChange={set("titles")} /></label>
          <label className="col-field"><span>Why this kind of company cares (the angle your emails use)</span><textarea className="textarea" rows={2} value={h.angle} onChange={set("angle")} placeholder="Written for you the first time you email someone here" /></label>
          <span className="faint" style={{ fontSize: 12 }}>New rules apply to companies Scout finds from now on. Companies already judged keep their verdicts and quotes.</span>
        </>}
        {err && <span className="col-err">{err}</span>}
      </div>
    </Modal>
  );
}

/** Paste a website; Scout reads and judges only that one company. */
export function AddCompanyDialog({ onClose }: { onClose: () => void }) {
  const { hunt, refresh, toast } = useStore();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!hunt) return null;
  const add = async () => {
    setBusy(true); setErr(null);
    try { await api(`/hunts/${hunt.id}/companies`, { method: "POST", json: { url } }); toast(`Reading ${url.replace(/^https?:\/\//, "")}. It shows up when it's judged.`); onClose(); await refresh(); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <Modal title="Add a company" icon={<IconWorldWww size={16} style={{ color: "var(--font-tertiary)" }} />} onClose={onClose} width={480}
      foot={<><span className="faint" style={{ fontSize: 12, flex: 1 }}>About 2 Firecrawl reads and 1 AI call.</span><button className="btn md" onClick={onClose}>Cancel</button><button className="btn md primary" disabled={busy || url.trim().length < 4} onClick={add}>{busy && <Spinner size={12} />}Read and judge it</button></>}>
      <form className="form-col" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <label className="col-field"><span>Their website</span><input className="input" autoFocus value={url} placeholder="acme.com" onChange={(e) => setUrl(e.target.value)} /></label>
        <span className="faint" style={{ fontSize: 12 }}>Scout reads it and checks it against {hunt.name}'s rules and columns, like any company it finds.</span>
        {err && <span className="col-err">{err}</span>}
      </form>
    </Modal>
  );
}

/** "Find more", with what it will cost first, and what this hunt has spent so far. */
export function FindMorePopover({ anchor, onClose }: { anchor: DOMRect; onClose: () => void }) {
  const { hunt, refresh, toast } = useStore();
  const [c, setC] = useState<{ estimate: { companies: number; searches: number; reads: number; ai: number }; spent: { platform: string; title: string; calls: number }[] } | null>(null);
  const [size, setSize] = useState(() => hunt?.max_companies ?? 25);
  useEffect(() => { if (hunt) void api<typeof c>(`/hunts/${hunt.id}/cost?size=${size}`).then(setC).catch(() => {}); }, [hunt?.id, size]);
  if (!hunt) return null;
  const go = async () => { await api(`/hunts/${hunt.id}/run`, { method: "POST", json: { size } }); onClose(); toast(`Looking for ${size} more companies`); await refresh(); };
  return (
    <Popover anchor={anchor} onClose={onClose} width={300} align="right">
      <div className="cost">
        <b>How many more this time?</b>
        <div className="seg2" style={{ alignSelf: "flex-start" }}>{[10, 25, 50].map((n) => <button key={n} className={size === n ? "on" : ""} onClick={() => setSize(n)}>{n}</button>)}</div>
        <span className="faint" style={{ fontSize: 12 }}>Scout skips every company already in this hunt. When its searches stop finding new ones, it writes new searches.</span>
        {c ? <span className="muted">About {c.estimate.searches} Exa searches, {c.estimate.reads} Firecrawl reads and {c.estimate.ai} AI calls, on your own accounts.</span> : <span className="faint">Working out the cost…</span>}
        {c && c.spent.length > 0 && <span className="faint" style={{ fontSize: 12 }}>This hunt so far: {c.spent.map((s) => `${s.calls} ${s.title}`).join(", ")} calls.</span>}
        <button className="btn md primary" style={{ alignSelf: "flex-start" }} onClick={go}><IconPlayerPlay size={13} />Start</button>
      </div>
    </Popover>
  );
}

/** "Send feedback": an email from your Gmail to the Scout team, with the version and the screen. No lead data. */
/** Feedback opens a new GitHub issue, filled in, in your browser: nothing is sent from your accounts, and no lead data. */
export function FeedbackDialog({ onClose }: { onClose: () => void }) {
  const { version } = useStore();
  const [text, setText] = useState("");
  const [base, setBase] = useState<string | null>(null);
  useEffect(() => { void api<{ url: string }>("/feedback").then((r) => setBase(r.url)).catch(() => setBase("https://github.com/withoneai/forkable-scout/issues/new")); }, []);
  const words = text.trim();
  const title = words.split("\n")[0]!.slice(0, 80) || "Feedback";
  const body = `${words}\n\n---\nScout ${version?.version ?? ""} · screen: ${location.pathname}`;
  const href = base ? `${base}${base.includes("?") ? "&" : "?"}${new URLSearchParams({ title, body })}` : undefined;
  return (
    <Modal title="Send feedback" icon={<IconMessage2 size={16} style={{ color: "var(--font-tertiary)" }} />} onClose={onClose} width={520}
      foot={<><span className="faint" style={{ fontSize: 12, flex: 1 }}>Opens a new GitHub issue with this text, the version and this screen's name. No lead data.</span><button className="btn md" onClick={onClose}>Cancel</button>
        <a className="btn md primary" href={words ? href : undefined} aria-disabled={!words || !href} style={!words || !href ? { opacity: 0.5, pointerEvents: "none" } : undefined} target="_blank" rel="noreferrer" onClick={() => setTimeout(onClose, 0)}>Open issue<IconExternalLink size={12} /></a></>}>
      <div className="form-col">
        <textarea className="textarea" rows={6} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="What's broken, confusing, or missing?" />
      </div>
    </Modal>
  );
}

export { IconDots, IconPlus, IconArrowRight };

/** "1 company created." / "2 people filled in." / "1 company created and 1 filled in." No zeros. */
function pushLine(created: number, updated: number, one: string, many: string) {
  const n = (k: number) => `${k} ${k === 1 ? one : many}`;
  if (created && updated) return `${n(created)} created and ${updated} filled in.`;
  if (created) return `${n(created)} created.`;
  if (updated) return `${n(updated)} already there, empty fields filled in.`;
  return `${n(0).replace(/^0 /, "No ")} changed.`;
}
