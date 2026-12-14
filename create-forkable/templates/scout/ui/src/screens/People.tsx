import { useEffect, useState } from "react";
import { IconAt, IconBrandLinkedin, IconBriefcase, IconBuildingSkyscraper, IconCopy, IconDownload, IconMail, IconMessages, IconPhone, IconRefresh, IconShieldCheck, IconUser, IconUsers, IconX, IconCloudUpload } from "@tabler/icons-react";
import { api, ago, download, type Person } from "../lib/api";
import { useStore } from "../lib/store";
import { Avatar, Check, CheckStatus, CompanyChip, fullName, Spinner } from "../components/bits";
import { CompanyPanel } from "../components/CompanyPanel";
import { LastRun, RunStrip } from "../components/RunBar";
import { appLogo } from "../components/AppsDialog";
import { PushDialog } from "../components/Dialogs";
import { Popover } from "../components/Columns";
import { PhoneCell } from "../components/Phone";

type Tab = "ready" | "all" | "careful" | "replied";
const SOURCE: Record<string, string> = { apollo: "Apollo", hunter: "Hunter", "zero-bounce": "ZeroBounce" };

export function Conversation({ p }: { p: Pick<Person, "thread_status" | "thread_at" | "thread_unread"> }) {
  if (!p.thread_status) return <span className="faint">Not emailed</span>;
  if (p.thread_status === "replied") return <span className="status" style={{ fontWeight: p.thread_unread ? 600 : 400 }}><span className="dot" style={{ background: "var(--blue)" }} />Replied · {ago(p.thread_at ?? null)}</span>;
  if (p.thread_status === "drafted") return <span className="status" title="Send it from Gmail; Scout picks it up once it's sent"><span className="dot" style={{ background: "var(--amber)" }} />In your Gmail drafts</span>;
  if (p.thread_status === "bounced") return <span className="status"><span className="dot" style={{ background: "var(--red)" }} />Bounced</span>;
  return <span className="muted">Sent {ago(p.thread_at ?? null)} · waiting</span>;
}
export function CrmCell({ crm }: { crm: Person["crm"] }) {
  const links = (["hubspot", "attio"] as const).filter((k) => crm?.[k]?.id);
  if (!links.length) return <span className="faint">Not pushed</span>;
  return <span className="status">{links.map((k) => <a key={k} className="crm-tag" href={crm?.[k]?.url ?? undefined} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}><img src={appLogo(k)} alt="" width={12} height={12} />{k === "hubspot" ? "HubSpot" : "Attio"}</a>)}</span>;
}

export function People() {
  const { me, people, run, refresh, toast, hunt, setCompose, setThreadId } = useStore();
  const sample = !!me?.sample?.active;
  const [tab, setTab] = useState<Tab>("all");
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [pushMenu, setPushMenu] = useState<DOMRect | null>(null);
  const [push, setPush] = useState<"hubspot" | "attio" | null>(null);
  const ready = people.filter((p) => p.email && (p.check_status === "verified_twice" || p.check_status === "verified"));
  const careful = people.filter((p) => p.check_status === "may_bounce" || p.check_status === "invalid" || p.check_status === "unknown");
  const replied = people.filter((p) => p.thread_status === "replied");
  const rows = tab === "ready" ? ready : tab === "careful" ? careful : tab === "replied" ? replied : people;
  const running = run?.status === "running" && (run.phase === "people" || run.phase === "check");
  const copy = async (text: string, msg: string) => { try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast("Could not copy"); } };
  const sel = people.filter((p) => picked.has(p.id));
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOn = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const anyThreads = people.some((p) => p.thread_status);
  useEffect(() => { void api<{ checkedAt: string | null }>(`/threads${hunt ? `?hunt=${hunt.id}` : ""}`).then((r) => setCheckedAt(r.checkedAt)).catch(() => {}); }, [hunt?.id, people.length]);
  const check = async () => {
    setChecking(true);
    try { const r = await api<{ checked: number; replies: number; names: string[] }>("/threads/check", { method: "POST" }); setCheckedAt(new Date().toISOString()); toast(r.replies ? `${r.names.slice(0, 2).join(" and ")} replied` : r.checked ? `No new replies in ${r.checked} ${r.checked === 1 ? "conversation" : "conversations"}` : "No conversations yet"); await refresh(); }
    catch (e) { toast((e as Error).message); }
    setChecking(false);
  };
  const companyIds = [...new Set(sel.map((p) => p.company_id))];
  return (
    <>
      <div className="topbar">
        <div className="topbar-title"><IconUser size={16} /><span>People</span>{hunt && <><span className="crumb-sep">/</span><span className="muted" style={{ fontWeight: 400 }}>{hunt.name}</span></>}</div>
        <span className="spacer" />
        {anyThreads && <span className="faint hide-sm" style={{ fontSize: 12 }}>{checkedAt ? `Replies checked ${ago(checkedAt)}` : "Replies are checked every 5 minutes"}</span>}
        {anyThreads && <button className="btn" onClick={check} disabled={checking}>{checking ? <Spinner size={12} /> : <IconRefresh size={13} />}Check for replies</button>}
        <LastRun run={run} />
      </div>
      <div className="viewbar">
        {([["all", "Everyone", people.length], ["ready", "Safe to send", ready.length], ["careful", "Send with care", careful.length], ["replied", "Replied", replied.length]] as [Tab, string, number][]).map(([k, l, n]) => (
          <button key={k} className={`view-tab ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>{l}<span className="count tabular">{n}</span></button>
        ))}
        <span className="spacer" />
        {hunt && people.length > 0 && <button className="view-action" onClick={() => download(`/hunts/${hunt.id}/export.csv?what=people`)}><IconDownload size={14} />Export</button>}
      </div>
      {picked.size > 0 && (
        <div className="bulkbar">
          <span style={{ fontWeight: 600, color: "var(--accent-text)" }}>{picked.size} selected</span>
          <span className="faint ellipsis">· {[...new Set(sel.map((p) => p.company_name))].slice(0, 3).join(", ")}</span>
          <span className="spacer" />
          <button className="btn primary" disabled={!sel.some((p) => p.email)} onClick={() => setCompose({ personIds: sel.filter((p) => p.email).map((p) => p.id) })}><IconMail size={14} />{sel.length === 1 ? `Email ${(sel[0]!.first_name ?? fullName(sel[0]!)).split(" ")[0]}` : `Email ${sel.filter((p) => p.email).length} people`}</button>
          <button className="btn" onClick={(e) => setPushMenu(e.currentTarget.getBoundingClientRect())}><IconCloudUpload size={14} />Push to CRM</button>
          <button className="btn" disabled={!sel.some((p) => p.email)} onClick={() => copy(sel.filter((p) => p.email).map((p) => p.email).join(", "), `Copied ${sel.filter((p) => p.email).length} emails`)}><IconCopy size={13} />Copy emails</button>
          <button className="btn" onClick={() => hunt && download(`/hunts/${hunt.id}/export.csv?what=people&ids=${sel.map((p) => p.id).join(",")}`)}><IconDownload size={13} />Export CSV</button>
          <button className="icon-btn" onClick={() => setPicked(new Set())} title="Clear"><IconX size={14} /></button>
        </div>
      )}
      {running && run && <RunStrip run={run} onStop={refresh} />}
      <div className="table-wrap">
        {rows.length === 0 ? (
          <div className="empty" style={{ minHeight: 360 }}>
            {running ? <><Spinner size={18} /><p>Finding the right person to reach at each company, then their work emails.</p></> : tab === "replied" ? <><IconMessages size={28} style={{ color: "var(--font-light)" }} /><h2>No replies yet</h2><p>Scout checks the emails you sent from here every 5 minutes while it's open.</p></> : <>
              <IconUsers size={28} style={{ color: "var(--font-light)" }} />
              <h2>No people yet</h2>
              <p>Open Companies and press Find people. Scout looks up the right titles at each company that passed, then checks every email.</p>
            </>}
          </div>
        ) : (
          <div className="table">
            <div className="tr head">
              <div className="th check" onClick={() => setPicked(allOn ? new Set() : new Set(rows.map((r) => r.id)))}><Check on={allOn} /></div>
              <div className="th sticky" style={{ width: 200, left: 0 }}><IconUser size={16} />Name</div>
              <div className="th" style={{ width: 210 }}><IconBriefcase size={16} />Title</div>
              <div className="th" style={{ width: 170 }}><IconBuildingSkyscraper size={16} />Company</div>
              <div className="th" style={{ width: 240 }}><IconAt size={16} />Email</div>
              <div className="th" style={{ width: 150 }}><IconShieldCheck size={16} />Check</div>
              <div className="th" style={{ width: 160 }}><IconPhone size={16} />Phone</div>
              <div className="th" style={{ width: 170 }}><IconMessages size={16} />Conversation</div>
              <div className="th" style={{ width: 150 }}><IconCloudUpload size={16} />CRM</div>
              <div className="th" style={{ width: 170 }}>Found and checked by</div>
              <div className="th grow" style={{ width: 100 }}><IconBrandLinkedin size={16} />LinkedIn</div>
            </div>
            {rows.map((p) => (
              <div key={p.id} className={`tr row appear ${picked.has(p.id) ? "picked" : ""}`} onClick={() => (p.thread_id ? setThreadId(p.thread_id) : setOpen(p.company_id))}>
                <div className="td check" onClick={(e) => { e.stopPropagation(); toggle(p.id); }}><Check on={picked.has(p.id)} /></div>
                <div className="td sticky" style={{ width: 200, left: 0 }}><span className="chip"><Avatar name={fullName(p)} /><span className="chip-text">{fullName(p)}</span></span>
                  {p.email && !p.thread_id && <button className="hover-action" onClick={(e) => { e.stopPropagation(); setCompose({ personIds: [p.id] }); }}><IconMail size={12} />Email</button>}</div>
                <div className="td" style={{ width: 210 }}><span className="ellipsis">{p.title ?? <span className="faint">-</span>}</span></div>
                <div className="td" style={{ width: 170 }}>{p.company_domain && <CompanyChip domain={p.company_domain} name={p.company_name ?? p.company_domain} onClick={() => setOpen(p.company_id)} />}</div>
                <div className="td" style={{ width: 240 }}>{p.email ? <span className="status" style={{ minWidth: 0 }}><span className="mono ellipsis" style={{ fontSize: 12 }}>{p.email}</span><button className="icon-btn" onClick={(e) => { e.stopPropagation(); void copy(p.email!, `Copied ${p.email}`); }} title="Copy"><IconCopy size={14} /></button></span> : <span className="faint">-</span>}</div>
                <div className="td" style={{ width: 150 }}><CheckStatus p={p} sample={sample} /></div>
                <div className="td" style={{ width: 160 }} onClick={(e) => e.stopPropagation()}><PhoneCell p={p} /></div>
                <div className="td" style={{ width: 170 }}><Conversation p={p} /></div>
                <div className="td" style={{ width: 150 }}><CrmCell crm={p.crm} /></div>
                <div className="td" style={{ width: 170 }}><span className="muted ellipsis" title={p.check_detail ?? ""}>{[SOURCE[p.email_source ?? ""] ?? p.email_source, ...(p.check_source ?? "").split(" + ").filter((s) => s && s !== p.email_source).map((s) => SOURCE[s] ?? s)].filter(Boolean).join(" · ") || "-"}</span></div>
                <div className="td grow" style={{ width: 100 }}>{p.linkedin ? <a className="link-pill" href={p.linkedin.startsWith("http") ? p.linkedin : `https://${p.linkedin}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>Profile</a> : <span className="faint">-</span>}</div>
              </div>
            ))}
            <div className="tr table-foot"><div className="td" style={{ paddingLeft: 40 }}>{rows.length} {rows.length === 1 ? "person" : "people"}</div></div>
          </div>
        )}
      </div>
      {open && <CompanyPanel id={open} onClose={() => setOpen(null)} />}
      {pushMenu && (
        <Popover anchor={pushMenu} onClose={() => setPushMenu(null)} width={220}>
          <div className="menu-title">Push their companies and them to</div>
          {(["hubspot", "attio"] as const).map((k) => <button key={k} className="menu-item" onClick={() => { setPushMenu(null); setPush(k); }}><img src={appLogo(k)} alt="" width={14} height={14} />{k === "hubspot" ? "HubSpot" : "Attio"}</button>)}
        </Popover>
      )}
      {push && <PushDialog platform={push} companyIds={companyIds} onClose={() => { setPush(null); setPicked(new Set()); }} />}
    </>
  );
}
