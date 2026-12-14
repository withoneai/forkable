import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { api, type ChatSummary, type ColumnDraft, type Company, type CutOff, type Hunt, type Me, type Person, type Run } from "./api";

/** What the table shows right now, so the chat answers about the same companies. */
export interface TableView { tab: string; label: string; ids: string[] }
export type SortKey = "fit" | "raised" | "newest" | "name" | `col:${string}`;

interface Store {
  me: Me | null; hunts: Hunt[]; hunt: Hunt | null; huntId: string | null; setHuntId: (id: string) => void;
  companies: Company[]; people: Person[]; run: Run | null; loaded: boolean; refresh: () => Promise<void>;
  toast: (msg: string) => void;
  chatOpen: boolean; setChatOpen: (v: boolean | ((o: boolean) => boolean)) => void;
  view: TableView | null; setView: (v: TableView | null) => void;
  /** "Show only these" from a chat card; a chip on the table clears it. */
  chatFilter: { label: string; ids: string[] } | null; setChatFilter: (v: { label: string; ids: string[] } | null) => void;
  sort: SortKey; setSort: (s: SortKey) => void;
  openId: string | null; setOpenId: (id: string | null) => void;
  /** A column the chat proposed, opened in the new-column form to edit before adding. */
  columnDraft: ColumnDraft | null; setColumnDraft: (d: ColumnDraft | null) => void;
  /** A chat to open in the Ask panel (from the sidebar, the Chats page or ⌘K). */
  chatPick: { huntId: string; chatId: string; n: number } | null; openChat: (huntId: string, chatId: string) => void;
  recentChats: ChatSummary[]; bumpChats: () => void;
  cutoff: CutOff | null;
  version: { version: string; latest: string | null; update: boolean } | null;
  /** Open a person's email (a new draft or their conversation), from anywhere. */
  compose: { personIds: string[] } | null; setCompose: (v: { personIds: string[] } | null) => void;
  threadId: string | null; setThreadId: (id: string | null) => void;
  palette: boolean; setPalette: (v: boolean) => void;
}
const Ctx = createContext<Store | null>(null);
export const useStore = () => useContext(Ctx)!;

export function StoreProvider({ me, children }: { me: Me; children: ReactNode }) {
  const [params, setParams] = useSearchParams();
  const [hunts, setHunts] = useState<Hunt[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const [cutoff, setCutoff] = useState<CutOff | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const stored = (() => { try { return localStorage.getItem("scout-hunt"); } catch { return null; } })();
  const huntId = params.get("hunt") ?? (hunts.some((h) => h.id === stored) ? stored : hunts[0]?.id ?? null);
  const setHuntId = useCallback((id: string) => {
    try { localStorage.setItem("scout-hunt", id); } catch { /* private mode */ }
    setParams((p) => { p.set("hunt", id); return p; }, { replace: true });
  }, [setParams]);

  const refresh = useCallback(async () => {
    const { hunts: hs } = await api<{ hunts: Hunt[] }>("/hunts");
    setHunts(hs);
    const id = params.get("hunt") ?? (hs.some((h) => h.id === stored) ? stored : hs[0]?.id ?? null);
    if (id) {
      const [c, p, r, k] = await Promise.all([
        api<{ companies: Company[] }>(`/companies?hunt=${id}`), api<{ people: Person[] }>(`/people?hunt=${id}`), api<{ run: Run | null }>(`/runs/latest?hunt=${id}`),
        api<{ cutoff: CutOff | null }>(`/runs/cutoff?hunt=${id}`).catch(() => ({ cutoff: null })),
      ]);
      setCompanies(c.companies); setPeople(p.people); setRun(r.run); setCutoff(r.run?.status === "running" ? null : k.cutoff);
    } else { setCompanies([]); setPeople([]); setRun(null); setCutoff(null); }
    setLoaded(true);
  }, [params, stored]);

  useEffect(() => { void refresh(); }, [refresh]);
  const runningRef = useRef(false);
  runningRef.current = run?.status === "running";
  useEffect(() => {
    const t = setInterval(() => { if (runningRef.current) void refresh(); }, 1500);
    const slow = setInterval(() => { if (!runningRef.current) void refresh(); }, 20000);
    return () => { clearInterval(t); clearInterval(slow); };
  }, [refresh]);

  const toast = useCallback((m: string) => { setToastMsg(m); setTimeout(() => setToastMsg(null), 3200); }, []);
  const hunt = hunts.find((h) => h.id === huntId) ?? null;
  // Ask starts closed on every screen; ⌘J or the Ask button opens it, and Scout remembers what you chose.
  const [chatOpen, setChatOpenRaw] = useState(() => { try { return localStorage.getItem("scout-chat") === "open" && window.innerWidth > 1100; } catch { return false; } });
  const setChatOpen = useCallback((v: boolean | ((o: boolean) => boolean)) => setChatOpenRaw((o) => {
    const next = typeof v === "function" ? v(o) : v;
    try { localStorage.setItem("scout-chat", next ? "open" : "closed"); } catch { /* private mode */ }
    return next;
  }), []);
  const [view, setView] = useState<TableView | null>(null);
  const [chatFilter, setChatFilter] = useState<{ label: string; ids: string[] } | null>(null);
  const [sort, setSort] = useState<SortKey>("fit");
  const [openId, setOpenId] = useState<string | null>(null);
  const [columnDraft, setColumnDraft] = useState<ColumnDraft | null>(null);
  const [chatPick, setChatPick] = useState<{ huntId: string; chatId: string; n: number } | null>(null);
  const openChat = useCallback((h: string, chatId: string) => {
    try { localStorage.setItem(`scout-chat-${h}`, chatId); } catch { /* private mode */ }
    setHuntId(h); setChatOpen(true); setChatPick((p) => ({ huntId: h, chatId, n: (p?.n ?? 0) + 1 }));
  }, [setHuntId, setChatOpen]);
  const [recentChats, setRecentChats] = useState<ChatSummary[]>([]);
  const [chatsN, setChatsN] = useState(0);
  const bumpChats = useCallback(() => setChatsN((n) => n + 1), []);
  useEffect(() => { void api<{ chats: ChatSummary[] }>("/chats").then((r) => setRecentChats(r.chats.slice(0, 5))).catch(() => {}); }, [chatsN, hunts.length]);
  const [version, setVersion] = useState<{ version: string; latest: string | null; update: boolean } | null>(null);
  useEffect(() => { void api<{ version: string; latest: string | null; update: boolean }>("/version").then(setVersion).catch(() => {}); }, []);
  const [compose, setCompose] = useState<{ personIds: string[] } | null>(null);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  useEffect(() => { setChatFilter(null); setOpenId(null); }, [huntId]);
  const value = useMemo(() => ({ me, hunts, hunt, huntId, setHuntId, companies, people, run, loaded, refresh, toast, chatOpen, setChatOpen, view, setView, chatFilter, setChatFilter, sort, setSort, openId, setOpenId, columnDraft, setColumnDraft,
    chatPick, openChat, recentChats, bumpChats, cutoff, version, compose, setCompose, threadId, setThreadId, palette, setPalette }),
    [me, hunts, hunt, huntId, setHuntId, companies, people, run, loaded, refresh, toast, chatOpen, setChatOpen, view, chatFilter, sort, openId, columnDraft, chatPick, openChat, recentChats, bumpChats, cutoff, version, compose, threadId, palette]);
  return <Ctx.Provider value={value}>{children}{toastMsg && <div className="toast">{toastMsg}</div>}</Ctx.Provider>;
}
