// ⌘K: search every hunt, company, person and chat, like Twenty's command menu.

import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { IconMessageCircle, IconSearch, IconTarget, IconUser } from "@tabler/icons-react";
import { api } from "../lib/api";
import { useStore } from "../lib/store";
import { Avatar, Favicon, Spinner } from "./bits";

interface Res {
  hunts: { id: string; name: string; prompt: string }[];
  companies: { id: string; name: string; domain: string; status: string; hunt_id: string; hunt: string }[];
  people: { id: string; first_name: string | null; last_name: string | null; title: string | null; email: string | null; company_id: string; hunt_id: string; company: string; domain: string }[];
  chats: { id: string; title: string; hunt_id: string; hunt: string }[];
}
type Item = { key: string; icon: React.ReactNode; title: string; sub: string; go: () => void };

export function Palette({ onClose }: { onClose: () => void }) {
  const { setHuntId, setOpenId, openChat } = useStore();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [r, setR] = useState<Res | null>(null);
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState(0);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  useEffect(() => {
    if (q.trim().length < 2) { setR(null); return; }
    setBusy(true);
    const t = setTimeout(() => { void api<Res>(`/search?q=${encodeURIComponent(q.trim())}`).then((x) => { setR(x); setAt(0); }).finally(() => setBusy(false)); }, 150);
    return () => clearTimeout(t);
  }, [q]);
  const groups = useMemo<[string, Item[]][]>(() => !r ? [] : ([
    ["Companies", r.companies.map((c) => ({ key: c.id, icon: <Favicon domain={c.domain} name={c.name} size={16} />, title: c.name, sub: `${c.domain} · ${c.hunt}`, go: () => { setHuntId(c.hunt_id); nav(`/app/companies?hunt=${c.hunt_id}`); setOpenId(c.id); } }))],
    ["People", r.people.map((p) => { const n = [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "Someone"; return { key: p.id, icon: <Avatar name={n} size={18} />, title: n, sub: `${p.title ?? ""}${p.title ? " · " : ""}${p.company}`, go: () => { setHuntId(p.hunt_id); nav(`/app/people?hunt=${p.hunt_id}`); } }; })],
    ["Hunts", r.hunts.map((h) => ({ key: h.id, icon: <IconTarget size={16} />, title: h.name, sub: h.prompt.slice(0, 80), go: () => { setHuntId(h.id); nav(`/app/companies?hunt=${h.id}`); } }))],
    ["Chats", r.chats.map((c) => ({ key: c.id, icon: <IconMessageCircle size={16} />, title: c.title, sub: c.hunt, go: () => { openChat(c.hunt_id, c.id); nav(`/app/companies?hunt=${c.hunt_id}`); } }))],
  ] as [string, Item[]][]).filter(([, items]) => items.length), [r]);
  const flat = groups.flatMap(([, items]) => items);
  const pick = (i: Item) => { i.go(); onClose(); };
  return (
    <div className="overlay top" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-search"><IconSearch size={16} /><input ref={box} value={q} placeholder="Search companies, people, hunts and chats" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") onClose(); else if (e.key === "ArrowDown") { e.preventDefault(); setAt((a) => Math.min(flat.length - 1, a + 1)); } else if (e.key === "ArrowUp") { e.preventDefault(); setAt((a) => Math.max(0, a - 1)); } else if (e.key === "Enter" && flat[at]) pick(flat[at]!); }} />{busy && <Spinner size={12} />}<span className="kbd">esc</span></div>
        <div className="palette-list">
          {q.trim().length < 2 && <div className="menu-note" style={{ padding: 14 }}>Type a company, a person, an email, a hunt or a word from a chat.</div>}
          {r && !flat.length && <div className="menu-note" style={{ padding: 14 }}>Nothing matches “{q}”.</div>}
          {groups.map(([g, items]) => (
            <div key={g}>
              <div className="menu-title">{g}</div>
              {items.map((i) => { const idx = flat.indexOf(i); return (
                <button key={i.key} className={`palette-row ${idx === at ? "on" : ""}`} onMouseEnter={() => setAt(idx)} onClick={() => pick(i)}>
                  <span className="palette-icon">{i.icon}</span><span className="ellipsis" style={{ fontWeight: 500 }}>{i.title}</span><span className="faint ellipsis" style={{ fontSize: 12 }}>{i.sub}</span>
                </button>
              ); })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export const PaletteIcon = IconUser;
