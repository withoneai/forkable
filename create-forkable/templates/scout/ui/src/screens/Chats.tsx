// D5: every chat, every hunt. Grouped like Twenty (Today, Yesterday, Previous 7 days, by month),
// searchable across questions and answers, with rename, copy as text, open its hunt and delete.

import { Fragment, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { IconBuildingSkyscraper, IconCopy, IconDots, IconMessageCircle, IconPencil, IconPlus, IconSearch, IconTrash } from "@tabler/icons-react";
import { api, colorFor, type ChatMessage, type ChatSummary } from "../lib/api";
import { useStore } from "../lib/store";
import { Popover } from "../components/Columns";
import { groupByDay, when } from "../components/ChatDock";
import { Spinner } from "../components/bits";

export function Chats() {
  const { hunts, openChat, toast, bumpChats, huntId, setChatOpen } = useStore();
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const [find, setFind] = useState("");
  const [hunt, setHunt] = useState(params.get("only") ?? "");
  const [rows, setRows] = useState<ChatSummary[] | null>(null);
  const [menu, setMenu] = useState<{ c: ChatSummary; anchor: DOMRect } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const load = () => api<{ chats: ChatSummary[] }>(`/chats?${new URLSearchParams({ ...(hunt ? { hunt } : {}), ...(find.trim() ? { q: find.trim() } : {}) })}`).then((r) => setRows(r.chats));
  useEffect(() => { const t = setTimeout(() => void load(), find ? 200 : 0); return () => clearTimeout(t); }, [find, hunt]);
  const open = (c: ChatSummary) => { openChat(c.hunt_id!, c.id); nav(`/app/companies?hunt=${c.hunt_id}`); };
  const copy = async (c: ChatSummary) => {
    const r = await api<{ messages: ChatMessage[] }>(`/chats/${c.id}`);
    const text = `${c.title}\n\n${r.messages.map((m) => `${m.role === "user" ? "Q" : "A"}: ${m.content}`).join("\n\n")}`;
    try { await navigator.clipboard.writeText(text); toast("Copied the chat"); } catch { toast("Could not copy"); }
  };
  const del = async (c: ChatSummary) => { await api(`/chats/${c.id}`, { method: "DELETE" }); toast("Chat deleted · in Recently deleted for 30 days"); bumpChats(); void load(); };
  return (
    <>
      <div className="topbar">
        <div className="topbar-title"><IconMessageCircle size={16} /><span>Chats</span></div>
        <span className="spacer" />
        <button className="btn primary" onClick={() => { setChatOpen(true); if (huntId) nav(`/app/companies?hunt=${huntId}`); }}><IconPlus size={14} />New chat</button>
      </div>
      <div className="viewbar" style={{ gap: 8 }}>
        <div className="search-box"><IconSearch size={14} /><input placeholder="Search questions and answers" value={find} onChange={(e) => setFind(e.target.value)} /></div>
        <select className="plain-select" value={hunt} onChange={(e) => { setHunt(e.target.value); setParams((p) => { if (e.target.value) p.set("only", e.target.value); else p.delete("only"); return p; }, { replace: true }); }}>
          <option value="">Hunt: All</option>{hunts.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
        </select>
        <span className="spacer" />{rows && <span className="faint tabular">{rows.length} {rows.length === 1 ? "chat" : "chats"}</span>}
      </div>
      <div className="table-wrap">
        {!rows ? <div className="empty"><Spinner size={18} /></div> : rows.length === 0 ? (
          <div className="empty"><IconMessageCircle size={28} style={{ color: "var(--font-light)" }} /><h2>{find.trim() ? "No chat mentions that" : "No chats yet"}</h2><p>{find.trim() ? "Try fewer words, or a company's name." : "Press Ask (⌘J) on a hunt and ask about its leads. Every chat is saved here, and so are the questions you ask from Claude Code."}</p></div>
        ) : (
          <div className="chat-list">
            {groupByDay(rows).map(([g, items]) => (
              <Fragment key={g}>
                <div className="hist-group" style={{ padding: "14px 8px 6px" }}>{g}</div>
                {items.map((c) => renaming?.id === c.id ? (
                  <form key={c.id} className="chat-row" onSubmit={async (e) => { e.preventDefault(); await api(`/chats/${c.id}`, { method: "PATCH", json: { title: renaming.title } }); setRenaming(null); bumpChats(); void load(); }}>
                    <IconMessageCircle size={16} className="faint" /><input className="input" autoFocus value={renaming.title} onChange={(e) => setRenaming({ id: c.id, title: e.target.value })} onBlur={() => setRenaming(null)} />
                  </form>
                ) : (
                  <div key={c.id} className="chat-row" onClick={() => open(c)}>
                    <IconMessageCircle size={16} style={{ color: "var(--font-tertiary)", flexShrink: 0 }} />
                    <div className="chat-main"><span className="ellipsis" style={{ fontWeight: 500 }}>{c.title}</span><span className="faint ellipsis">{c.last ?? "No answer yet"}</span></div>
                    <div className="chat-tags">
                      <span className="tag" style={{ background: `${colorFor(c.hunt ?? "")}1a`, color: colorFor(c.hunt ?? "") }}>{c.hunt}</span>
                      {c.source && c.source !== "app" && <span className="tag gray">From {c.source}</span>}
                    </div>
                    <span className="faint tabular" style={{ fontSize: 12, width: 72, textAlign: "right", flexShrink: 0 }}>{when(c.updated_at)}</span>
                    <button className="icon-btn row-menu" onClick={(e) => { e.stopPropagation(); setMenu({ c, anchor: e.currentTarget.getBoundingClientRect() }); }}><IconDots size={15} /></button>
                  </div>
                ))}
              </Fragment>
            ))}
          </div>
        )}
      </div>
      {menu && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={190} align="right">
          <button className="menu-item" onClick={() => { setRenaming({ id: menu.c.id, title: menu.c.title }); setMenu(null); }}><IconPencil size={14} />Rename</button>
          <button className="menu-item" onClick={() => { void copy(menu.c); setMenu(null); }}><IconCopy size={14} />Copy as text</button>
          <button className="menu-item" onClick={() => { nav(`/app/companies?hunt=${menu.c.hunt_id}`); setMenu(null); }}><IconBuildingSkyscraper size={14} />Open its hunt</button>
          <div className="menu-sep" />
          <button className="menu-item danger" onClick={() => { void del(menu.c); setMenu(null); }}><IconTrash size={14} />Delete</button>
        </Popover>
      )}
    </>
  );
}
