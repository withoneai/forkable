// D8: a conversation Scout started. Only Scout's own threads, read fresh when opened, with a
// reply drafted from the thread and sent into the same Gmail conversation.

import { useEffect, useState } from "react";
import { IconArrowForwardUp, IconExternalLink, IconMail, IconRefresh, IconSparkles, IconX } from "@tabler/icons-react";
import { api, type Draft, type Thread, type ThreadMessage } from "../lib/api";
import { useStore } from "../lib/store";
import { appLogo } from "./AppsDialog";
import { Avatar, Spinner } from "./bits";
import { when } from "./ChatDock";

export function ThreadPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { refresh, toast, setOpenId, me } = useStore();
  const [data, setData] = useState<{ thread: Thread & { gmail_thread_id: string | null; company_id: string | null }; messages: ThreadMessage[]; draft: Draft | null } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [body, setBody] = useState("");
  const [draftId, setDraftId] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = async (fresh = false) => {
    const r = await api<NonNullable<typeof data>>(`/threads/${id}${fresh ? "?fresh=1" : ""}`);
    setData(r);
    if (r.draft && !draftId) { setDraftId(r.draft.id); setBody(r.draft.body); }
  };
  useEffect(() => { void load(); }, [id]);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  if (!data) return <div className="panel"><div className="panel-head"><Spinner /></div></div>;
  const t = data.thread;
  const name = [t.first_name, t.last_name].filter(Boolean).join(" ") || t.to_name || t.to_email;
  const last = data.messages[data.messages.length - 1];
  const lastId = last?.id;
  // Your email was the last word and no one answered: offer a follow-up in the same thread.
  const followUp = t.status === "sent" && (last ? last.from_me : t.last_from_me);
  const drafted = t.status === "drafted";
  const write = async () => {
    setWriting(true); setErr(null);
    try { const r = await api<{ draft: Draft }>(followUp ? `/threads/${id}/follow-up` : `/threads/${id}/draft`, { method: "POST" }); setDraftId(r.draft.id); setBody(r.draft.body); }
    catch (e) { setErr((e as Error).message); }
    setWriting(false);
  };
  const send = async () => {
    setSending(true); setErr(null);
    try {
      let did = draftId;
      if (!did) { const r = await api<{ draft: Draft }>(followUp ? `/threads/${id}/follow-up` : `/threads/${id}/draft`, { method: "POST" }).catch(() => null); did = r?.draft.id ?? null; }
      if (!did) throw new Error("Write a reply first.");
      await api(`/drafts/${did}/send`, { method: "POST", json: { body } });
      setBody(""); setDraftId(null); toast(`Reply sent to ${name}`); await load(true); await refresh();
    } catch (e) { setErr((e as Error).message); }
    setSending(false);
  };
  return (
    <div className="panel" role="dialog" aria-label={`Conversation with ${name}`}>
      <div className="panel-head">
        <Avatar name={name} size={28} />
        <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
          <span style={{ fontWeight: 600, fontSize: 14 }} className="ellipsis">{name}</span>
          <span className="faint ellipsis" style={{ fontSize: 12 }}>{t.person_title ?? ""}{t.company ? ` · ${t.company}` : ""}</span>
        </div>
        <span className="spacer" />
        <span className={`tag ${t.status === "replied" ? "purple" : t.status === "bounced" ? "red" : drafted ? "amber" : "gray"}`}>{t.status === "replied" ? "Replied" : t.status === "bounced" ? "Bounced" : drafted ? "In your Gmail drafts" : "Waiting"}</span>
        {t.gmail_thread_id && <a className="btn" href={`https://mail.google.com/mail/u/0/#all/${t.gmail_thread_id}`} target="_blank" rel="noreferrer"><img src={appLogo("gmail")} alt="" width={13} height={13} />Open in Gmail<IconExternalLink size={12} /></a>}
        <button className="icon-btn" onClick={() => load(true)} title="Check for a reply now"><IconRefresh size={15} /></button>
        <button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconX size={16} /></button>
      </div>
      <div className="panel-body thread-body">
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <span className="thread-subject">{t.subject}</span><span className="spacer" />
          {t.company_id && <button className="link-btn" onClick={() => { onClose(); setOpenId(t.company_id); }}>Open {t.company ?? "company"}</button>}
        </div>
        {data.messages.map((m) => {
          const expanded = m.id === lastId || open.has(m.id);
          const who = m.from_me ? (me?.user?.name || "You") : (m.from_name ?? m.from_email ?? name);
          return (
            <div key={m.id} className={`tmsg ${expanded ? "open" : ""}`} onClick={() => !expanded && setOpen(new Set([...open, m.id]))}>
              <Avatar name={who} size={26} />
              <div className="tmsg-main">
                <div className="tmsg-top"><span style={{ fontWeight: 600 }}>{m.from_me ? "You" : who}</span><span className="faint" style={{ fontSize: 11 }}>{m.from_me ? `to ${t.to_name ?? t.to_email}` : "to you"}</span><span className="spacer" /><span className="faint tabular" style={{ fontSize: 12 }} title={new Date(m.at).toLocaleString()}>{when(m.at)}</span></div>
                {expanded ? <div className="tmsg-text">{m.text || "(no text)"}</div> : <div className="faint ellipsis">{m.text.replace(/\s+/g, " ").slice(0, 160)}</div>}
              </div>
            </div>
          );
        })}
        {drafted && <div className="drafted-note">This email is waiting in your Gmail Drafts folder. Send it from Gmail when you're ready; Scout picks it up once it's sent and checks for replies. <a className="link-btn" href="https://mail.google.com/mail/u/0/#drafts" target="_blank" rel="noreferrer">Open your drafts</a></div>}
        {data.messages.length === 0 && !drafted && <p className="muted">Sent. The conversation shows here once Gmail has it.</p>}
      </div>
      {!drafted && <div className="reply">
        <div className="reply-box">
          <span className="faint" style={{ fontSize: 12 }}>{followUp ? `Follow up with ${name.split(" ")[0]}` : `Reply to ${name.split(" ")[0]}`} · same thread</span>
          <textarea value={body} rows={5} placeholder={writing ? "" : followUp ? `No reply yet. Write a follow-up, or let your AI draft one` : "Write your reply, or let your AI draft one from the thread"} onChange={(e) => setBody(e.target.value)} disabled={writing}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && body.trim()) { e.preventDefault(); void send(); } }} />
        </div>
        {err && <span className="col-err">{err}</span>}
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button className="btn" onClick={write} disabled={writing}>{writing ? <Spinner size={12} /> : followUp && !body ? <IconArrowForwardUp size={13} /> : <IconSparkles size={13} />}{body ? "Rewrite" : followUp ? "Draft a follow-up" : "Draft a reply"}</button>
          <span className="faint" style={{ fontSize: 12 }}>{writing ? `${me?.ai?.name ?? "Your AI"} is reading the thread…` : draftId ? `Drafted by ${me?.ai?.name ?? "your AI"} from the thread` : ""}</span>
          <span className="spacer" />
          <button className="btn md primary" disabled={!body.trim() || sending} onClick={send}>{sending ? <Spinner size={12} /> : <IconMail size={14} />}{followUp ? "Send follow-up" : "Send reply"}<span className="kbd" style={{ color: "rgba(255,255,255,0.7)" }}>⌘↵</span></button>
        </div>
      </div>}
    </div>
  );
}
