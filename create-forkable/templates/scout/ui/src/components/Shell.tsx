import { useEffect, useState } from "react";
import { AppsDialog, AppStack } from "./AppsDialog";
import { AiPicker } from "./AiPicker";
import { ChatDock } from "./ChatDock";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { IconActivity, IconBook2, IconBuildingSkyscraper, IconChevronDown, IconDatabase, IconLayoutKanban, IconListDetails, IconLogout, IconMessage2, IconMessageCircle, IconMoon, IconPencil, IconPlug, IconPlus, IconSearch, IconSun, IconTerminal2, IconUser, IconArrowUpCircle, IconChecklist } from "@tabler/icons-react";
import { Composer } from "./Composer";
import { ThreadPanel } from "./ThreadPanel";
import { Palette } from "./Palette";
import { FeedbackDialog } from "./Dialogs";
import { api, colorFor, type Playbook, type Sources } from "../lib/api";
import { PLAYBOOK_EVENT } from "../screens/Playbook";
import markSvg from "../assets/one-mark.svg?raw";
import scoutSvg from "../assets/scout-mark.svg?raw";
import { useStore } from "../lib/store";
import { Avatar } from "./bits";
import { SampleBar, SampleSignIn } from "./Sample";
import { missingJobs } from "../screens/GetReady";
import { NPM_PACKAGE } from "../lib/npm";

export function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    try { localStorage.setItem("scout-theme", next ? "dark" : "light"); } catch { /* private mode */ }
    setDark(next);
  };
  return { dark, toggle };
}

/** The One mark, from One's brand kit. It takes currentColor: ink on light, stone on dark. */
const MARK = markSvg
  .replace(/<\?xml[^>]*>/, "")
  .replace(/fill="(white|#fff|#FFF|#ffffff|#FFFFFF|black|#000|#000000)"/g, 'fill="currentColor"')
  .replace(/width="[^"]*" height="[^"]*"/, 'width="100%" height="100%"');
export function OneLogo({ size = 16, color = "var(--font-primary)" }: { size?: number; color?: string }) {
  return <span aria-hidden style={{ width: size, height: size, color, display: "inline-flex", flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: MARK }} />;
}
/** Scout's S from the Forkable brand kit (public/brand), cropped to the mark. It takes currentColor. */
const SCOUT = scoutSvg.replace(/width="\d+" height="\d+"/, 'width="100%" height="100%"');
/** Below 24px the radar arcs blur into the S and it reads as "$": the plain S only. */
const SCOUT_PLAIN = SCOUT.replace(/<path d="[^"]*" fill="none"[^>]*\/>/g, "");
export function Logo({ size = 16, color = "var(--font-primary)" }: { size?: number; color?: string }) {
  return <span aria-hidden style={{ width: size, height: size, color, display: "inline-flex", flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: size < 24 ? SCOUT_PLAIN : SCOUT }} />;
}

export function Shell() {
  const { me, hunts, huntId, setHuntId, companies, people, chatOpen, setChatOpen, recentChats, openChat, version, compose, setCompose, threadId, setThreadId, palette, setPalette } = useStore();
  const [feedback, setFeedback] = useState(false);
  // ⌘J (Ctrl+J) opens and closes the chat; ⌘K searches everything. From any screen.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") { e.preventDefault(); setChatOpen((o) => !o); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette(true); }
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [setChatOpen, setPalette]);
  const { dark, toggle } = useTheme();
  const nav = useNavigate();
  const loc = useLocation();
  const [menu, setMenu] = useState(false);
  const [appsOpen, setAppsOpen] = useState(false);
  const [apps, setApps] = useState<Sources | null>(null);
  useEffect(() => { if (!appsOpen) void api<Sources>("/sources").then(setApps).catch(() => {}); }, [appsOpen]);
  // The Playbook's count: rules and competitors that are on. Re-read when the Playbook changes, and on each page change.
  const [playbookOn, setPlaybookOn] = useState<number | null>(null);
  useEffect(() => {
    const load = () => void api<Playbook>("/playbook").then((p) => setPlaybookOn([...p.competitors, ...p.like, ...p.fit, ...p.style].filter((i) => i.on).length)).catch(() => {});
    load();
    addEventListener(PLAYBOOK_EVENT, load);
    return () => removeEventListener(PLAYBOOK_EVENT, load);
  }, [loc.pathname]);
  const missingApps = apps?.asked.filter((a) => !a.connected).length ?? 0;
  const pausedApps = apps?.apps.filter((a) => a.paused).length ?? 0;
  const q = huntId ? `?hunt=${huntId}` : "";
  const passed = companies.filter((c) => c.status === "passed").length;
  const review = companies.filter((c) => (c.status === "passed" || c.status === "unclear") && c.stage === "new").length;
  const name = me?.user?.name || me?.user?.email || "You";
  const sample = !!me?.sample?.active;
  // Get ready stays in the sidebar until the needed apps are connected and your AI answers.
  const readyDone = apps ? 1 + (missingJobs(apps).length ? 0 : 1) + (me?.claude ? 1 : 0) : 3;
  const item = (to: string, icon: React.ReactNode, label: string, right?: React.ReactNode) => (
    <NavLink to={`${to}${q}`} className={() => `nav-item ${loc.pathname === to ? "active" : ""}`}>{icon}<span className="ellipsis">{label}</span>{right}</NavLink>
  );
  return (
    <div className="shell">
      <aside className="drawer">
        <div className="ws" style={{ position: "relative" }}>
          <Logo />
          <span className="ws-name">Scout</span>
          <IconChevronDown size={14} style={{ color: "var(--font-tertiary)" }} />
          <div className="drawer-top-actions">
            <button className="icon-btn" title="Search everything (⌘K)" onClick={() => setPalette(true)}><IconSearch size={16} /></button>
            <button className="icon-btn" title={dark ? "Light mode" : "Dark mode"} onClick={toggle}>{dark ? <IconSun size={16} /> : <IconMoon size={16} />}</button>
          </div>
        </div>

        {!sample && readyDone < 3 && (
          <div className="nav-section">
            {item("/app/get-ready", <IconChecklist size={16} stroke={1.8} />, "Get ready", <span className="nav-count tabular">{readyDone} of 3</span>)}
          </div>
        )}

        <div className="nav-section">
          <div className="nav-title">Hunts</div>
          {hunts.map((h) => (
            <div key={h.id} className={`nav-item ${h.id === huntId && loc.pathname !== "/app/hunts/new" ? "active" : ""}`} onClick={() => { setHuntId(h.id); if (!/companies|people|pipeline/.test(loc.pathname)) nav(`/app/companies?hunt=${h.id}`); }}>
              <span className="nav-letter" style={{ background: `${colorFor(h.name)}1f`, color: colorFor(h.name) }}>{h.name[0]?.toUpperCase()}</span>
              <span className="ellipsis">{h.name}</span>
              {Number(h.passed) > 0 && <span className="nav-count tabular">{h.passed}</span>}
            </div>
          ))}
          <NavLink to="/app/hunts/new" className={() => `nav-item ${loc.pathname === "/app/hunts/new" ? "active" : ""}`}><IconPlus size={16} stroke={1.8} /><span>New hunt</span></NavLink>
        </div>

        {recentChats.length > 0 && (
          <div className="nav-section">
            <div className="nav-title">Chats</div>
            {recentChats.map((c) => (
              <div key={c.id} className="nav-item" title={`${c.title} · ${c.hunt}`} onClick={() => { openChat(c.hunt_id!, c.id); if (!/companies|people|pipeline/.test(loc.pathname)) nav(`/app/companies?hunt=${c.hunt_id}`); }}>
                <IconMessageCircle size={16} stroke={1.8} /><span className="ellipsis">{c.title}</span><span className="nav-count">{shortAgo(c.updated_at)}</span>
              </div>
            ))}
            <NavLink to="/app/chats" className={() => `nav-item ${loc.pathname === "/app/chats" ? "active" : ""}`}><IconListDetails size={16} stroke={1.8} /><span>All chats</span></NavLink>
          </div>
        )}

        <div className="nav-section">
          <div className="nav-title">Leads</div>
          {item("/app/companies", <IconBuildingSkyscraper size={16} stroke={1.8} />, "Companies", passed ? <span className="nav-count tabular">{passed}</span> : null)}
          {item("/app/people", <IconUser size={16} stroke={1.8} />, "People", people.length ? <span className="nav-count tabular">{people.length}</span> : null)}
          {item("/app/pipeline", <IconLayoutKanban size={16} stroke={1.8} />, "Pipeline", review ? <span className="nav-badge tabular">{review}</span> : null)}
        </div>

        <div className="nav-section">
          <div className="nav-title">Workspace</div>
          {item("/app/playbook", <IconBook2 size={16} stroke={1.8} />, "Playbook", playbookOn ? <span className="nav-count tabular">{playbookOn}</span> : null)}
          {item("/app/sources", <IconPlug size={16} stroke={1.8} />, "Sources")}
          {item("/app/logs", <IconActivity size={16} stroke={1.8} />, "Logs")}
          {item("/app/agents", <IconTerminal2 size={16} stroke={1.8} />, "Agents and CLI")}
          {item("/app/pitch", <IconPencil size={16} stroke={1.8} />, "Your pitch")}
          {item("/app/data", <IconDatabase size={16} stroke={1.8} />, "Your data")}
        </div>

        <div style={{ marginTop: "auto", paddingBottom: 8 }}>
          {version?.update && <a className="update-pill" href={`https://www.npmjs.com/package/${NPM_PACKAGE}`} target="_blank" rel="noreferrer" title={`Run: npm i -g ${NPM_PACKAGE}, then restart Scout`}><IconArrowUpCircle size={14} />Scout {version.latest} is out<span className="faint">npm i -g {NPM_PACKAGE}</span></a>}
          <AiPicker />
          <button className="apps-pill" onClick={() => setAppsOpen(true)} title="Your apps and the access you gave Scout">
            <span className="ellipsis">{missingApps ? `Connect ${missingApps} more ${missingApps === 1 ? "app" : "apps"}` : "Your apps"}</span>
            {(missingApps > 0 || pausedApps > 0) && <span className="dot" style={{ background: "var(--amber)" }} />}
            <span className="spacer" />
            <AppStack platforms={apps?.apps.map((a) => a.platform) ?? []} />
          </button>
        </div>
        <div className="drawer-foot" style={{ position: "relative", marginTop: 0 }}>
          <div className="ws" style={{ flex: 1, minWidth: 0, height: 36, cursor: "pointer" }} onClick={() => setMenu((m) => !m)}>
            {me?.user?.avatarUrl ? <img src={me.user.avatarUrl} alt="" style={{ width: 24, height: 24, borderRadius: "50%" }} /> : <Avatar name={name} size={24} />}
            <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
              <span className="ellipsis" style={{ fontWeight: 500 }}>{name}</span>
              <span className="faint" style={{ fontSize: 11 }}>{sample ? "Sample hunt · read only" : "Signed in with One"}</span>
            </div>
          </div>
          {menu && (
            <div className="menu" style={{ bottom: 44, left: 0, width: 204 }}>
              <button className="menu-item" onClick={() => { setMenu(false); setFeedback(true); }}><IconMessage2 size={16} />Send feedback</button>
              <div className="menu-item" style={{ cursor: "default", color: "var(--font-tertiary)", fontSize: 12 }}>Scout {version?.version ?? ""}</div>
              <div className="menu-sep" />
              <button className="menu-item" onClick={async () => { await api("/signout", { method: "POST" }); location.href = "/start"; }}><IconLogout size={16} />Sign out</button>
            </div>
          )}
        </div>
      </aside>
      <main className="main"><div className="page">{sample && <SampleBar me={me} />}<Outlet /></div>{chatOpen && <ChatDock onClose={() => setChatOpen(false)} />}</main>
      {appsOpen && <AppsDialog onClose={() => setAppsOpen(false)} />}
      {compose && <Composer personIds={compose.personIds} onClose={() => setCompose(null)} />}
      {threadId && <ThreadPanel id={threadId} onClose={() => setThreadId(null)} />}
      {palette && <Palette onClose={() => setPalette(false)} />}
      {feedback && <FeedbackDialog onClose={() => setFeedback(false)} />}
      {sample && <SampleSignIn me={me} />}
      <nav className="tabbar">
        {[["/app/companies", <IconBuildingSkyscraper size={20} stroke={1.7} key="c" />, "Companies"], ["/app/people", <IconUser size={20} stroke={1.7} key="p" />, "People"], ["/app/pipeline", <IconLayoutKanban size={20} stroke={1.7} key="r" />, "Pipeline"], ["/app/hunts/new", <IconPlus size={20} stroke={1.7} key="n" />, "New hunt"], ["/app/sources", <IconPlug size={20} stroke={1.7} key="s" />, "Sources"]].map(([to, icon, label]) => (
          <NavLink key={to as string} to={`${to}${to === "/app/hunts/new" ? "" : q}`} className={() => `tab ${loc.pathname === to ? "on" : ""}`}>{icon}<span>{label as string}</span></NavLink>
        ))}
      </nav>
    </div>
  );
}

const shortAgo = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  return s < 3600 ? "now" : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};
