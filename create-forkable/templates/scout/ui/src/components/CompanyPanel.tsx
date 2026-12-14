import { useEffect, useState } from "react";
import { IconBuilding, IconCalendar, IconCash, IconCheck, IconExternalLink, IconMail, IconMapPin, IconNote, IconQuestionMark, IconStack2, IconUsers, IconWorld, IconX, IconCopy, IconBrandLinkedin, IconBan, IconThumbUp } from "@tabler/icons-react";
import { api, extraFor, fmtMoney, LEGACY_STAGES, STAGES, stageLabel, type Company, type Person } from "../lib/api";
import { appLogo } from "./AppsDialog";
import { Conversation } from "../screens/People";
import { useStore } from "../lib/store";
import { Avatar, CheckStatus, Favicon, fullName, Spinner, StageTag } from "./bits";
import { shortLinkedin } from "./Columns";
import { CompetitorDialog } from "./Competitors";
import { PhoneCell } from "./Phone";

type Rating = "strong" | "maybe" | "no";
const RATINGS: { key: Rating; label: string }[] = [{ key: "strong", label: "Strong fit" }, { key: "maybe", label: "Maybe" }, { key: "no", label: "Not a fit" }];

export function CompanyPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { me, refresh, toast, huntId, hunt, setCompose, setThreadId, setHuntId } = useStore();
  const sample = !!me?.sample?.active;
  const [notes, setNotes] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [np, setNp] = useState({ first_name: "", last_name: "", title: "", email: "" });
  const [marking, setMarking] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const [rating, setRating] = useState<Rating | null | undefined>(undefined);
  useEffect(() => { setWhy(null); setRating(undefined); setMarking(false); }, [id]);
  const providerLabel = hunt?.provider?.label ?? "Built with";
  const [data, setData] = useState<{ company: Company; people: Person[] } | null>(null);
  const load = () => api<{ company: Company; people: Person[] }>(`/companies/${id}`).then(setData);
  useEffect(() => { void load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, [id]);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  if (!data) return <div className="panel"><div className="panel-head"><Spinner /></div></div>;
  const c = data.company;
  const busy = c.status === "reading" || c.status === "judging" || c.status === "found";
  const setStage = async (stage: Company["stage"]) => { await api(`/companies/${c.id}`, { method: "PATCH", json: { stage } }); await refresh(); await load(); toast(stage === "skipped" ? "Moved to Skipped" : stage === "kept" ? "Kept for review" : `Moved to ${stageLabel(stage)}`); };
  const saveNotes = async () => { if (notes === null || notes === (c.notes ?? "")) return; await api(`/companies/${c.id}`, { method: "PATCH", json: { notes } }); await load(); await refresh(); toast("Notes saved"); };
  const crm = (["hubspot", "attio"] as const).filter((k) => c.crm?.[k]?.id);
  const myRating = rating === undefined ? c.rating : rating;
  const rate = async (r: Rating, w = why ?? c.rating_why ?? "") => {
    const was = myRating;
    setRating(r);
    try { await api(`/companies/${c.id}/rating`, { method: "POST", json: { rating: r, why: w.trim() || undefined } }); await load(); setRating(undefined); setWhy(null); toast(w.trim() && r === was ? "Saved your why" : `Rated ${RATINGS.find((x) => x.key === r)!.label.toLowerCase()}. Teach fit uses it.`); }
    catch (e) { setRating(undefined); toast((e as Error).message); }
  };
  const undoCompetitor = async () => {
    try { await api(`/companies/${c.id}/competitor/undo`, { method: "POST" }); window.dispatchEvent(new Event("scout-playbook")); await refresh(); await load(); toast(`${c.name} is no longer a competitor`); }
    catch (e) { toast((e as Error).message); }
  };
  const findPeople = async () => { await api(`/hunts/${huntId}/people`, { method: "POST", json: { companyIds: [c.id] } }); toast(`Finding people at ${c.name}`); await refresh(); };
  return (
    <div className="panel" role="dialog" aria-label={c.name}>
      <div className="panel-head">
        <Favicon domain={c.domain} name={c.name} size={20} />
        <span style={{ fontWeight: 600, fontSize: 14 }} className="ellipsis">{c.name}</span>
        <a className="link-pill" href={c.url} target="_blank" rel="noreferrer">{c.domain}</a>
        <span className="spacer" />
        {c.fit != null && <span className="tag green" style={{ fontWeight: 600 }}>Fit {c.fit}</span>}
        <button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconX size={16} /></button>
      </div>
      <div className="panel-body">
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div className="serif" style={{ fontSize: 22, lineHeight: "28px", letterSpacing: "-0.01em" }}>{busy ? <span className="status"><Spinner />{c.status === "judging" ? "Claude is checking your rules" : "Reading their site"}</span> : c.sells ?? c.name}</div>
          {c.competitor ? (
            <div className="comp-line"><IconBan size={14} /><span>Marked as a competitor{c.left_out_reason ? <span className="faint"> · {c.left_out_reason}</span> : null}</span><button className="btn" onClick={undoCompetitor}>Undo</button></div>
          ) : c.status === "left_out" && c.left_out_reason && <span className="tag red" style={{ alignSelf: "flex-start" }}>Left out · {c.left_out_reason}</span>}
          {c.status === "unclear" && <span className="tag amber" style={{ alignSelf: "flex-start" }}>Unclear · the site did not say enough</span>}
        </div>

        <div className="field-grid">
          <span className="field-label"><IconCash size={16} />Stage</span><span className="field-value"><StageTag stage={c.stage_name} />{c.last_round_date && <span className="faint">{c.last_round_date.slice(0, 7)}</span>}</span>
          <span className="field-label"><IconBuilding size={16} />Raised</span><span className="field-value">{fmtMoney(c.funding_total) ?? <span className="faint">Not public</span>}</span>
          <span className="field-label"><IconMapPin size={16} />HQ</span><span className="field-value">{[c.city, c.country].filter(Boolean).join(", ") || <span className="faint">-</span>}</span>
          <span className="field-label"><IconUsers size={16} />Team size</span><span className="field-value tabular">{c.headcount?.toLocaleString() ?? <span className="faint">-</span>}</span>
          <span className="field-label"><IconCalendar size={16} />Founded</span><span className="field-value tabular">{c.founded ?? <span className="faint">-</span>}</span>
          <span className="field-label"><IconWorld size={16} />Website</span><span className="field-value"><a href={c.url} target="_blank" rel="noreferrer" className="status" style={{ color: "var(--accent-text)" }}>{c.domain}<IconExternalLink size={12} /></a></span>
          <span className="field-label"><IconBrandLinkedin size={16} />LinkedIn</span><span className="field-value">{c.linkedin ? <a href={c.linkedin} target="_blank" rel="noreferrer" className="status" style={{ color: "var(--accent-text)", minWidth: 0 }}><span className="ellipsis">{shortLinkedin(c.linkedin)}</span><IconExternalLink size={12} /></a> : <span className="faint">-</span>}</span>
          {(c.status === "passed" || c.status === "unclear" || c.rating) && <>
            <span className="field-label"><IconThumbUp size={16} />Your rating</span>
            <span className="field-value rate-row">
              {RATINGS.map((r) => <button key={r.key} className={`rate-btn ${r.key} ${myRating === r.key ? "on" : ""}`} onClick={() => void rate(r.key)}>{r.label}</button>)}
            </span>
            {myRating && <><span />
              <span className="field-value" style={{ padding: 0 }}>
                <input className="input rate-why" maxLength={200} placeholder="Why? One line helps Scout most" value={why ?? c.rating_why ?? ""} onChange={(e) => setWhy(e.target.value)}
                  onBlur={() => { if (why !== null && why !== (c.rating_why ?? "")) void rate(myRating, why); }}
                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
              </span></>}
          </>}
          <span className="field-label"><IconStack2 size={16} />CRM</span><span className="field-value">{crm.length ? crm.map((k) => <a key={k} className="crm-tag" href={c.crm?.[k]?.url ?? undefined} target="_blank" rel="noreferrer"><img src={appLogo(k)} alt="" width={12} height={12} />{k === "hubspot" ? "HubSpot" : "Attio"}<IconExternalLink size={11} /></a>) : <span className="faint">Not pushed yet</span>}</span>
        </div>
        {(c.also?.length ?? 0) > 0 && (
          <div className="also-box"><b>Also in {c.also!.length === 1 ? "another hunt" : `${c.also!.length} other hunts`}:</b> {c.also!.map((a, i) => <span key={a.huntId}>{i ? ", " : ""}<button className="link-btn" onClick={() => setHuntId(a.huntId)}>{a.hunt}</button> <span className="faint">({a.stage !== "new" ? stageLabel(a.stage) : a.status.replace("_", " ")})</span></span>)}. Check before you email them twice.</div>
        )}

        {!busy && (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 18, borderTop: "1px solid var(--border-light)" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="status">{c.built_with && c.built_with !== "Not seen" ? <><span style={{ fontWeight: 500 }}>{providerLabel}: {c.built_with}</span>{c.built_with_quote ? <span className="tag green">Proof found</span> : null}</> : <><span style={{ fontWeight: 500 }}>{providerLabel}</span><span className="tag dashed">Not named on their site</span></>}</div>
                {c.built_with_quote && <div className="quote">“{c.built_with_quote}”</div>}
                {c.built_with_url && <a className="src ellipsis" href={c.built_with_url} target="_blank" rel="noreferrer">{c.built_with_url.replace(/^https?:\/\//, "")}</a>}
              </div>
              {(hunt?.columns ?? []).filter((col) => !col.known).map((col) => { const e = extraFor(c.extras, col); return (
                <div key={col.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div className="status"><span style={{ fontWeight: 500 }}>{col.label}</span>{e?.value ? <span className="muted">{e.value}</span> : <span className="tag dashed">{e?.tried === "research" ? "Not on their site" : e?.tried ? "Looking at one more page" : col.manual ? "Empty" : "Not filled yet"}</span>}</div>
                  {e?.quote && <div className="quote">“{e.quote}”</div>}
                  {e?.url && <a className="src ellipsis" href={e.url} target="_blank" rel="noreferrer">{e.url.replace(/^https?:\/\//, "")}</a>}
                </div>
              ); })}
            </div>

            {c.rules.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 14, paddingTop: 18, borderTop: "1px solid var(--border-light)" }}>
                <div className="section-title">Your rules</div>
                {c.rules.map((r, i) => (
                  <div key={i} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div className="status" style={{ alignItems: "flex-start" }}>
                      <span style={{ marginTop: 1 }}>{r.verdict === "pass" ? <IconCheck size={15} style={{ color: "var(--accent)" }} /> : r.verdict === "fail" ? <IconX size={15} style={{ color: "var(--red)" }} /> : <IconQuestionMark size={15} style={{ color: "var(--amber)" }} />}</span>
                      <span style={{ fontWeight: 500 }}>{r.rule.replace(/^\s*(MUST|NICE)\s*:\s*/i, "")}</span>
                    </div>
                    {r.quote && <div className="quote" style={{ marginLeft: 22 }}>“{r.quote}”</div>}
                    {r.url && <a className="src ellipsis" style={{ marginLeft: 22 }} href={r.url} target="_blank" rel="noreferrer">{r.url.replace(/^https?:\/\//, "")}</a>}
                  </div>
                ))}
              </div>
            )}

            {c.why && (
              <div className="soft" style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 8 }}>
                <span className="faint" style={{ fontSize: 12, fontWeight: 600 }}>Why them · written by your AI from the quotes above</span>
                <span style={{ fontSize: 14, lineHeight: 1.5 }}>{c.why}</span>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 18, borderTop: "1px solid var(--border-light)" }}>
              <div className="section-title"><IconUsers size={16} />People{c.people_status === "finding" && <Spinner />}</div>
              {data.people.length === 0 && <span className="muted">{c.people_status === "none_found" ? "No one with the right title was found." : c.people_status === "finding" ? "Looking for the people who own this…" : "Not looked up yet. Finding people uses your Apollo or Hunter credits."}</span>}
              {data.people.map((p) => (
                <div key={p.id} className="card" style={{ padding: "10px 12px", display: "flex", alignItems: "center", gap: 10 }}>
                  <Avatar name={fullName(p)} size={28} />
                  <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1, gap: 2 }}>
                    <span style={{ fontWeight: 500 }}>{fullName(p)} <span className="muted" style={{ fontWeight: 400 }}>· {p.title ?? "-"}</span></span>
                    <span className="status" style={{ minWidth: 0 }}>{!p.email && sample ? <span className="faint" style={{ fontSize: 12 }}>Email not looked up yet</span> : <span className="mono ellipsis" style={{ fontSize: 12, color: "var(--font-secondary)" }}>{p.email ?? "no email"}</span>}{p.email && <button className="icon-btn" title="Copy" onClick={async () => { try { await navigator.clipboard.writeText(p.email!); toast(`Copied ${p.email}`); } catch { /* blocked */ } }}><IconCopy size={12} /></button>}</span>
                    {(p.email || !sample) && <span style={{ fontSize: 12 }}><CheckStatus p={p} /></span>}
                    <span style={{ fontSize: 12 }}><PhoneCell p={p} /></span>
                  </div>
                  {p.thread_id ? <button className="btn" onClick={() => setThreadId(p.thread_id!)}><Conversation p={p} /></button>
                    : p.email ? <button className="btn" onClick={() => setCompose({ personIds: [p.id] })}><IconMail size={13} />Email</button> : null}
                </div>
              ))}
              {adding ? (
                <form className="card add-person" onSubmit={async (e) => { e.preventDefault(); try { await api(`/companies/${c.id}/people`, { method: "POST", json: np }); setAdding(false); setNp({ first_name: "", last_name: "", title: "", email: "" }); await load(); await refresh(); toast(`Added ${np.first_name}`); } catch (err) { toast((err as Error).message); } }}>
                  <div className="two"><input className="input" autoFocus placeholder="First name" value={np.first_name} onChange={(e) => setNp({ ...np, first_name: e.target.value })} /><input className="input" placeholder="Last name" value={np.last_name} onChange={(e) => setNp({ ...np, last_name: e.target.value })} /></div>
                  <div className="two"><input className="input" placeholder="Title, like Founder" value={np.title} onChange={(e) => setNp({ ...np, title: e.target.value })} /><input className="input" type="email" placeholder="Work email" value={np.email} onChange={(e) => setNp({ ...np, email: e.target.value })} /></div>
                  <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}><button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button><button className="btn primary" disabled={!np.first_name.trim() || !np.email.includes("@")}>Add person</button></div>
                </form>
              ) : <button className="link-btn" style={{ alignSelf: "flex-start" }} onClick={() => setAdding(true)}>+ Add a person you know</button>}
            </div>
          </>
        )}
      </div>
      {!busy && (
        <div className="panel-notes">
          <span className="section-title" style={{ fontSize: 12 }}><IconNote size={14} />Notes</span>
          <textarea className="textarea" rows={2} placeholder="What happened, who owns it, what's next. Only for you." value={notes ?? c.notes ?? ""} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} />
        </div>
      )}
      <div className="panel-foot">
        <select className="plain-select" value={c.stage} onChange={(e) => setStage(e.target.value as Company["stage"])} title="Where it is in your review">
          {[...STAGES, ...LEGACY_STAGES.filter((s) => s.key === c.stage)].map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <span className="spacer" />
        {!c.competitor && !busy && <button className="btn md" onClick={() => setMarking(true)} title="Leave it out of every hunt"><IconBan size={14} />Mark as competitor</button>}
        <button className="btn md" onClick={() => setStage(c.stage === "skipped" ? "new" : "skipped")}>{c.stage === "skipped" ? "Bring back" : "Skip"}</button>
        {c.status === "passed" && c.people_status === "none" ? <button className="btn md primary" onClick={findPeople}><IconUsers size={14} />Find people here</button>
          : <button className="btn md primary" onClick={() => setStage("kept")} disabled={c.stage === "kept"}>Keep</button>}
      </div>
      {marking && <CompetitorDialog companies={[c]} onClose={() => setMarking(false)} onDone={() => void load()} />}
    </div>
  );
}
