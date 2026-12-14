// Write and send from Scout (D7), with "What do you sell?" the first time (D13). Several people
// means one draft each: you look at every one, then send. Nothing sends until you press Send.

import { useEffect, useRef, useState } from "react";
import { IconArrowUp, IconBook2, IconCheck, IconChevronLeft, IconChevronRight, IconMail, IconRefresh, IconSparkles, IconX } from "@tabler/icons-react";
import { api, ApiError, type Draft, type Learned, type ModelEmail, type Person, type Pitch, type Step } from "../lib/api";
import { playbookChanged } from "../screens/Playbook";
import { useStore } from "../lib/store";
import { Modal } from "./Dialogs";
import { Avatar, CheckStatus, fullName, Spinner } from "./bits";

// sent: done with this one, by Send or by Save to Gmail drafts (gmail). learned: a writing rule
// Scout noticed in your edit, waiting for Remember or Just this once. model: the email of yours that got a reply this one follows.
type Slot = { person: Person; draft: Draft | null; error: string | null; seen: boolean; sent: boolean; gmail?: boolean; learned?: Learned | null; model?: ModelEmail | null };
const STEP_WORD: Record<Step, string> = { first: "first email", follow_up: "follow-up", reply: "reply" };

export function Composer({ personIds, onClose }: { personIds: string[]; onClose: () => void }) {
  const { people, hunt, refresh, toast, me } = useStore();
  const [pitches, setPitches] = useState<Pitch[] | null>(null);
  const [site, setSite] = useState<string | null>(null);
  const [slots, setSlots] = useState<Slot[]>(() => personIds.map((id) => people.find((p) => p.id === id)).filter((p): p is Person => !!p && !!p.email).map((person) => ({ person, draft: null, error: null, seen: false, sent: false })));
  const [at, setAt] = useState(0);
  const [sending, setSending] = useState(false);
  const [confirmBad, setConfirmBad] = useState(false);
  const [how, setHow] = useState("");
  const [rewriting, setRewriting] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveT = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [saved, setSaved] = useState(true);
  const [sender, setSender] = useState<string | null>(null);
  useEffect(() => { void api<{ pitches: Pitch[]; site: string | null }>("/pitch").then((r) => { setPitches(r.pitches); setSite(r.site); }); }, []);
  useEffect(() => { void api<{ email: string | null }>("/mail/me").then((r) => setSender(r.email)).catch(() => {}); }, []);
  const slot = slots[at];
  const needPitch = pitches !== null && pitches.length === 0;

  // A draft for the person on screen: the one you were writing, or a new one from your AI.
  const load = async (i: number, fresh = false, pitchId?: string) => {
    const s = slots[i];
    if (!s || (s.draft && !fresh)) { if (s && !s.seen) setSlots((x) => x.map((y, j) => (j === i ? { ...y, seen: true } : y))); return; }
    setSlots((x) => x.map((y, j) => (j === i ? { ...y, draft: fresh ? null : y.draft, error: null } : y)));
    try {
      const r = await api<{ draft: Draft; model?: ModelEmail | null }>("/drafts", { method: "POST", json: { personId: s.person.id, fresh, pitchId } });
      const inGmail = r.draft.state === "in_gmail";
      setSlots((x) => x.map((y, j) => (j === i ? { ...y, draft: r.draft, seen: true, model: r.model ?? null, ...(inGmail ? { sent: true, gmail: true } : {}) } : y)));
    } catch (e) { setSlots((x) => x.map((y, j) => (j === i ? { ...y, error: (e as Error).message } : y))); }
  };
  useEffect(() => { if (pitches && pitches.length) void load(at); }, [at, pitches?.length]);

  const edit = (patch: Partial<Draft>) => {
    setSlots((x) => x.map((y, j) => (j === at && y.draft ? { ...y, draft: { ...y.draft, ...patch } } : y)));
    setSaved(false);
    if (saveT.current) clearTimeout(saveT.current);
    const id = slot?.draft?.id;
    saveT.current = setTimeout(async () => { if (id) { await api(`/drafts/${id}`, { method: "PATCH", json: patch }).catch(() => {}); setSaved(true); } }, 600);
  };
  const rewrite = async (h: string) => {
    if (!slot?.draft) return;
    setRewriting(true);
    try {
      const r = await api<{ subject: string; body: string; learned?: Learned | null }>(`/drafts/${slot.draft.id}/rewrite`, { method: "POST", json: { how: h } });
      setSlots((x) => x.map((y, j) => (j === at && y.draft ? { ...y, draft: { ...y.draft, subject: r.subject, body: r.body }, learned: r.learned ?? y.learned ?? null } : y))); setHow("");
    }
    catch (e) { toast((e as Error).message); }
    setRewriting(false);
  };
  /** Sends one draft. Returns whether it went, and the writing rule Scout noticed in your edits (if any). */
  const sendOne = async (i: number, anyway = false): Promise<{ ok: boolean; learned: Learned | null }> => {
    const s = slots[i];
    if (!s?.draft) return { ok: false, learned: null };
    try {
      const r = await api<{ ok: boolean; learned?: Learned | null }>(`/drafts/${s.draft.id}/send`, { method: "POST", json: { subject: s.draft.subject, body: s.draft.body, anyway } });
      const learned = r.learned ?? null;
      setSlots((x) => x.map((y, j) => (j === i ? { ...y, sent: true, learned: learned ?? y.learned ?? null } : y)));
      return { ok: true, learned };
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && /bounce/i.test(e.message)) { setConfirmBad(true); return { ok: false, learned: null }; }
      setSlots((x) => x.map((y, j) => (j === i ? { ...y, error: (e as Error).message } : y))); return { ok: false, learned: null };
    }
  };
  const send = async (anyway = false) => {
    setSending(true);
    const r = await sendOne(at, anyway);
    setSending(false); setConfirmBad(false);
    // Stay on what you just sent: moving on is its own click, so a double press never sends the next one.
    // With a rule to remember, stay open so you can answer it.
    if (r.ok) { toast(`Sent to ${fullName(slot!.person)}`); await refresh(); if (!r.learned && !slot?.learned && !slots.some((s, j) => j !== at && !s.sent)) onClose(); }
  };
  const sendAll = async () => {
    setSending(true);
    let n = 0, learned = false;
    for (let i = 0; i < slots.length; i++) if (!slots[i]!.sent && slots[i]!.draft && slots[i]!.seen && slots[i]!.person.check_status !== "invalid") { const r = await sendOne(i); if (r.ok) n++; if (r.learned) learned = true; }
    setSending(false); toast(`Sent ${n} ${n === 1 ? "email" : "emails"}`); await refresh();
    if (!learned && slots.every((s) => s.sent || s.person.check_status === "invalid")) onClose();
  };
  /** Save to Gmail drafts instead of sending: it waits in your Drafts folder, and counts as done here. */
  const toGmail = async () => {
    const d0 = slot?.draft;
    if (!d0) return;
    setSaving(true);
    try {
      await api(`/drafts/${d0.id}/gmail-draft`, { method: "POST", json: { subject: d0.subject, body: d0.body } });
      setSlots((x) => x.map((y, j) => (j === at ? { ...y, sent: true, gmail: true, draft: y.draft ? { ...y.draft, state: "in_gmail" } : y.draft } : y)));
      toast("Saved to your Gmail drafts"); await refresh();
    } catch (e) { toast((e as Error).message); }
    setSaving(false);
  };
  const setLearned = (i: number, learned: Learned | null) => setSlots((x) => x.map((y, j) => (j === i ? { ...y, learned } : y)));
  const remember = async (l: Learned) => {
    try { await api("/playbook", { method: "POST", json: { kind: "style", text: l.rule, source: "From your edit" } }); toast("Saved to your Playbook. Every new draft does this."); playbookChanged(); setLearned(at, null); }
    catch (e) { toast((e as Error).message); }
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && slot?.draft && !sending && !slot.sent) { e.preventDefault(); void send(); } };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  });

  if (!slots.length) return <Modal title="Email" onClose={onClose} width={460}><div className="form-col"><p className="muted">No one here has an email yet. Find people first.</p></div></Modal>;
  if (pitches === null) return <Modal title="Email" onClose={onClose} width={460}><div className="empty" style={{ minHeight: 160 }}><Spinner size={18} /></div></Modal>;
  if (needPitch) return <PitchSheet site={site} huntName={hunt?.name ?? "this hunt"} personName={slot ? fullName(slot.person).split(" ")[0]! : "them"} onClose={onClose} onSaved={(p) => setPitches([p])} />;

  const d = slot?.draft;
  const pitch = pitches.find((p) => p.id === d?.pitch_id) ?? pitches[0];
  const allSeen = slots.every((s) => s.seen || s.sent);
  const left = slots.filter((s) => !s.sent).length;
  const nextUnsent = slots.findIndex((s, j) => j !== at && !s.sent);
  const sameCo = slot ? slots.filter((s) => s.person.company_id === slot.person.company_id && s.person.id !== slot.person.id).map((s) => fullName(s.person).split(" ")[0]) : [];
  const evidence = (d?.evidence ?? []).filter((e, i, all) => all.findIndex((x) => x.text === e.text) === i);
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="composer" role="dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="composer-head">
          <span style={{ fontWeight: 600 }}>Email {slot ? fullName(slot.person).split(" ")[0] : ""}</span>
          {slot && <span className="faint ellipsis">· {slot.person.title ?? "-"} at {slot.person.company_name}</span>}
          <span className="spacer" />
          {slots.length > 1 && <span className="tabular faint" style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <button className="icon-btn" disabled={at === 0} onClick={() => setAt(at - 1)}><IconChevronLeft size={15} /></button>{at + 1} of {slots.length}<button className="icon-btn" disabled={at === slots.length - 1} onClick={() => setAt(at + 1)}><IconChevronRight size={15} /></button></span>}
          <button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconX size={16} /></button>
        </div>
        {slot && (
          <>
            <div className="composer-fields">
              <div className="cf-row"><span className="cf-label">To</span>
                <span className="to-chip"><Avatar name={fullName(slot.person)} size={18} /><span>{fullName(slot.person)}</span><span className="mono faint" style={{ fontSize: 12 }}>{slot.person.email}</span></span>
                <CheckStatus p={slot.person} />{slot.sent && <span className="tag green">{slot.gmail ? "In Gmail drafts" : "Sent"}</span>}
              </div>
              <div className="cf-row"><span className="cf-label">Subject</span>{d ? <input className="cf-input" value={d.subject} onChange={(e) => edit({ subject: e.target.value })} /> : <span className="sk" style={{ width: 220 }} />}</div>
            </div>
            <div className="composer-body">
              {slot.error ? <div className="col-err">{slot.error}{/what you sell/i.test(slot.error) ? null : <button className="btn" style={{ marginLeft: 8 }} onClick={() => load(at, true)}>Try again</button>}</div>
                : !d ? <div className="draft-sk"><span className="status muted"><Spinner size={12} />{me?.ai?.name ?? "Your AI"} is writing from what Scout found on their site…</span>{[92, 100, 84, 96, 60].map((w, i) => <span key={i} className="sk" style={{ width: `${w}%` }} />)}</div>
                : <textarea className="composer-text" value={d.body} onChange={(e) => edit({ body: e.target.value })} />}
            </div>
            {d && (
              <div className="evidence">
                <span className="faint" style={{ fontSize: 12 }}>Written from</span>
                {pitch && <span className="ev-chip accent" title={pitch.one_line}>Pitch: {pitch.name}{hunt?.angle ? ` · Angle: ${hunt.name}` : ""}</span>}
                {evidence.map((e, i) => <a key={`${at}-${i}-${e.text}`} className="ev-chip" href={e.url ?? undefined} target="_blank" rel="noreferrer" title={e.kind}>“{e.text.length > 60 ? `${e.text.slice(0, 58)}…` : e.text}”{e.url && <span className="faint">{e.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").slice(0, 28)}</span>}</a>)}
                {pitches.length > 1 && <select className="ev-select" value={pitch?.id} onChange={(e) => load(at, true, e.target.value)}>{pitches.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
              </div>
            )}
            {sameCo.length > 0 && !slot.sent && <div className="composer-warn">{sameCo.join(" and ")} {sameCo.length === 1 ? "also works" : "also work"} at {slot.person.company_name}. Each draft is written to read differently, but they may compare notes: you might email just one.</div>}
            {confirmBad && <div className="col-err" style={{ margin: "0 16px" }}>{slot.person.email} failed its email check and will likely bounce. <button className="btn" onClick={() => send(true)}>Send anyway</button> <button className="btn ghost" onClick={() => setConfirmBad(false)}>Cancel</button></div>}
            {slot.learned && (
              <div className="learned-bar">
                <IconBook2 size={15} />
                <span className="learned-text">{slot.learned.before != null && slot.learned.after != null
                  ? <>You changed “{slot.learned.before}” to “{slot.learned.after}”. Do that in every email?</>
                  : <>Use “{slot.learned.rule}” in every email?</>}</span>
                <button className="btn ghost learned-yes" onClick={() => remember(slot.learned!)}>Remember</button>
                <button className="btn ghost" onClick={() => setLearned(at, null)}>Just this once</button>
              </div>
            )}
            {!slot.sent && (
              <form className="change-box" onSubmit={(e) => { e.preventDefault(); if (how.trim() && !rewriting) void rewrite(how); }}>
                {rewriting ? <Spinner size={13} /> : <IconSparkles size={14} />}
                <input value={how} placeholder={rewriting ? "Rewriting…" : "Tell Scout what to change, like “mention their Series A”"} onChange={(e) => setHow(e.target.value)} disabled={!d || rewriting} aria-label="Tell Scout what to change" />
                {d && !rewriting && <>
                  <button type="button" className="change-chip" onClick={() => rewrite("Make it shorter")}>Shorter</button>
                  <button type="button" className="change-chip" onClick={() => rewrite("Make it warmer")}>Warmer</button>
                  <button type="button" className="icon-btn" title="Write a new draft" onClick={() => load(at, true)}><IconRefresh size={13} /></button>
                </>}
                <button type="submit" className="change-go" disabled={!how.trim() || rewriting || !d} title="Rewrite (↵)"><IconArrowUp size={13} /></button>
              </form>
            )}
            <div className="composer-foot">
              {slot.model ? <span className="model-note" title={`${slot.model.subject}${slot.model.company ? ` · ${slot.model.company}` : ""}`}><IconCheck size={13} />Written like your {STEP_WORD[slot.model.step]}{slot.model.to_name ? ` to ${slot.model.to_name}` : ""} that got a reply</span> : null}
              <span className="spacer" />
              <span className="faint" style={{ fontSize: 12 }}>{d && !slot.sent ? (saved ? "Saved" : "Saving…") : ""}</span>
              {slots.length > 1 && left > 1 && <button className="btn md" disabled={!allSeen || sending} title={allSeen ? "" : "Look at every draft first"} onClick={sendAll}>Send all {left}</button>}
              {slot.sent
                ? <><span className="tag green" style={{ height: 28 }}>{slot.gmail ? "In Gmail drafts ✓" : "Sent ✓"}</span>{nextUnsent >= 0 && <button className="btn md" onClick={() => setAt(nextUnsent)}>Next: {fullName(slots[nextUnsent]!.person).split(" ")[0]}<IconChevronRight size={14} /></button>}</>
                : <>
                  <button className="btn md" disabled={!d || sending || saving} onClick={toGmail} title="Put it in your Gmail Drafts folder instead of sending">{saving ? <Spinner size={12} /> : <IconMail size={14} />}Save to Gmail drafts</button>
                  <button className="btn md primary" disabled={!d || sending || saving} onClick={() => send()}>{sending ? <Spinner size={12} /> : <IconMail size={14} />}Send<span className="kbd" style={{ color: "rgba(255,255,255,0.7)" }}>⌘↵</span></button>
                </>}
            </div>
          </>
        )}
        <div className="composer-note">Sends from {sender ?? "your Gmail"}. Nothing sends until you press Send; Save to Gmail drafts puts it in your Drafts folder instead. Scout keeps the thread next to {slots.length > 1 ? "each person" : slot ? fullName(slot.person).split(" ")[0] : "them"} and checks it for replies.</div>
      </div>
    </div>
  );
}

/** D13: before the first draft, what do you sell? Filled from your website, yours to fix. */
export function PitchSheet({ site, huntName, personName, onClose, onSaved }: { site: string | null; huntName: string; personName: string; onClose: () => void; onSaved: (p: Pitch) => void }) {
  const { hunt } = useStore();
  const [url, setUrl] = useState(site ?? "");
  const [p, setP] = useState<Pitch | null>(null);
  const [angle, setAngle] = useState(hunt?.angle ?? "");
  const [reading, setReading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const read = async () => {
    setReading(true); setErr(null);
    try {
      const r = await api<{ pitch: Pitch }>("/pitch/from-site", { method: "POST", json: { site: url } });
      setP(r.pitch);
      if (hunt && !angle) { const a = await api<{ angle: string | null }>(`/hunts/${hunt.id}/angle?write=1`).catch(() => ({ angle: null })); if (a.angle) setAngle(a.angle); }
    } catch (e) { setErr((e as Error).message); }
    setReading(false);
  };
  useEffect(() => { if (site) void read(); }, []);
  const save = async () => {
    if (!p) return;
    setBusy(true);
    try {
      const r = await api<{ pitch: Pitch }>(`/pitch/${p.id}`, { method: "PUT", json: p });
      if (hunt && angle.trim()) await api(`/hunts/${hunt.id}`, { method: "PATCH", json: { angle } });
      onSaved(r.pitch);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const blank = () => setP({ id: "new", name: "Product", one_line: "", who: "", ask: "A 20-minute call", problems: [], proof: "", tone: ["Short", "Plain words"], signature: "", site: null, sources: [], is_default: true });
  return (
    <Modal title={<span style={{ display: "flex", flexDirection: "column", lineHeight: 1.3 }}><span className="kicker-sm">Before the first draft</span><span>What do you sell?</span></span>} onClose={onClose} width={640}
      foot={<><span className="faint" style={{ fontSize: 12, flex: 1 }}>Add problems, proof and tone on Your pitch.</span><button className="btn md" onClick={onClose}>Cancel</button>
        <button className="btn md primary" disabled={!p || !p.one_line.trim() || busy} onClick={save}>{busy && <Spinner size={12} />}Save and write the draft</button></>}>
      <div className="form-col">
        <span className="muted" style={{ fontSize: 13, lineHeight: 1.5 }}>Scout reads your website and writes a first version. Fix anything, then it writes {personName}'s email. You only do this once; it lives under Your pitch.</span>
        <form style={{ display: "flex", gap: 8 }} onSubmit={(e) => { e.preventDefault(); void read(); }}>
          <input className="input" value={url} placeholder="Your company's website, like acme.com" onChange={(e) => setUrl(e.target.value)} />
          <button className="btn md" disabled={reading || url.trim().length < 4}>{reading ? <Spinner size={12} /> : null}{p ? "Read again" : "Read my site"}</button>
          {!p && <button type="button" className="btn md ghost" onClick={blank}>Type it myself</button>}
        </form>
        {err && <span className="col-err">{err}</span>}
        {reading && !p && <div className="status muted"><Spinner size={12} />Reading {url} (about 3 Firecrawl calls)…</div>}
        {p && <>
          <label className="col-field"><span>In one line</span><input className="input" value={p.one_line} onChange={(e) => setP({ ...p, one_line: e.target.value })} /></label>
          <div style={{ display: "flex", gap: 12 }}>
            <label className="col-field" style={{ flex: 1 }}><span>Who it's for</span><input className="input" value={p.who} onChange={(e) => setP({ ...p, who: e.target.value })} /></label>
            <label className="col-field" style={{ width: 190 }}><span>You're asking for</span><input className="input" value={p.ask} onChange={(e) => setP({ ...p, ask: e.target.value })} /></label>
          </div>
          <label className="col-field"><span>Why {huntName} would care</span><textarea className="textarea" rows={2} value={angle} onChange={(e) => setAngle(e.target.value)} placeholder="Scout writes this from the hunt" /></label>
          <label className="col-field"><span>Signature</span><textarea className="textarea" rows={2} value={p.signature} onChange={(e) => setP({ ...p, signature: e.target.value })} /></label>
        </>}
      </div>
    </Modal>
  );
}
