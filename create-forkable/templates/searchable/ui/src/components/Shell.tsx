import { STATUS_WORD } from "@/lib/copy";
import { useEffect, useRef, useState } from "react";
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Bookmark, Bot, ChevronRight, Layers, GitMerge, Menu as MenuIcon, MessageCircle, PanelLeftClose, PanelLeftOpen, Search as SearchIcon, Settings, ShieldCheck, X } from "lucide-react";
import { useReview } from "@/screens/Review";
import type { ApiSource, SourceStatus } from "@/contract/api-types";
import { EventsProvider } from "@/lib/events";
import { useKeys } from "@/lib/keys";
import { usePersistedBoolean, usePersistedChoice, usePersistedNumber } from "@/lib/persist";
import { useAgentPrompt, useMe, useSaved, useSources } from "@/lib/queries";
import { useAccounts } from "@/lib/accounts";
import { toggleTheme } from "@/lib/theme";
import { cn, fmtNum, MOD, platformName, useMedia } from "@/lib/utils";
import { WorkspaceProvider, useWorkspace } from "@/lib/workspace";
import { Logo } from "./Logo";
import { SourceLogo } from "./SourceLogo";
import { Avatar } from "./ui/Avatar";
import { Kbd } from "./ui/Kbd";
import { Tooltip } from "./ui/Tooltip";
import { CommandPalette } from "./CommandPalette";
import { Cheatsheet } from "./Cheatsheet";
import { ChatDock } from "./chat/ChatDock";
import { ServerDown, SlowStart } from "./ServerDown";
import { useServerDown, whenBack } from "@/lib/errors";
import { useQueryClient } from "@tanstack/react-query";
import { SampleBar } from "@/components/onboarding/SampleBar";
import { GettingStartedPill, useSteps } from "@/components/onboarding/GettingStarted";
import { setOnboardingUser } from "@/lib/onboarding";

export function Shell() {
  const me = useMe();
  const loc = useLocation();
  setOnboardingUser(me.data?.user?.id);
  if (me.isError) return <ServerDown />;
  if (me.isPending) return <SlowStart />;
  // keep ?one_connect=... so the start screen can say why a sign-in did not finish (B-01)
  if (me.data && !me.data.signedIn) return <Navigate to={{ pathname: "/start", search: loc.search }} replace />;
  return (
    <EventsProvider enabled={!!me.data?.signedIn}>
      <ShellFrame />
    </EventsProvider>
  );
}

export function Splash() {
  return (
    <div className="flex h-full items-center justify-center" role="status" aria-label="Loading">
      <Logo size={28} className="pulse-dot" />
    </div>
  );
}

const SIDEBAR_W = 220;
const DOCK_MIN = 300;
/** The narrowest the page between the sidebar and the assistant may get before the sidebar folds to icons. */
const PAGE_MIN = 560;

function useViewportWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => { const on = () => setW(window.innerWidth); window.addEventListener("resize", on); return () => window.removeEventListener("resize", on); }, []);
  return w;
}

/** Where the assistant helps: searching and reading (results, an item, a person or company page). */
const readingPath = (p: string) => p === "/" || p.startsWith("/item/") || p.startsWith("/people/") || p.startsWith("/companies/");

function ShellFrame() {
  // The assistant stays as she left it while searching and reading (remembered), and is
  // closed everywhere else: on Settings, Access and sources it opens only when she asks,
  // and closes again when she moves to another page there.
  const loc = useLocation();
  const [readOpen, setReadOpen] = usePersistedBoolean("search.dock.open", false);
  const [elseOpen, setElseOpen] = useState(false);
  useEffect(() => { setElseOpen(false); }, [loc.pathname]);
  const reading = readingPath(loc.pathname);
  const dockOpen = reading ? readOpen : elseOpen;
  const setDockOpen = reading ? setReadOpen : setElseOpen;
  return (
    <WorkspaceProvider dockOpen={dockOpen} setDockOpen={setDockOpen}>
      <ShellInner />
    </WorkspaceProvider>
  );
}

/** Platform health rolled up from its sources: the worst status wins. */
const RANK: SourceStatus[] = ["auth_needed", "grant_blocked", "error", "rate_limited", "degraded", "syncing", "new", "awaiting_grant", "paused", "healthy"];
export function rollup(list: ApiSource[]): { status: SourceStatus; items: number } {
  const status = [...list].sort((a, b) => RANK.indexOf(a.health.status) - RANK.indexOf(b.health.status))[0]?.health.status ?? "new";
  return { status, items: list.reduce((n, s) => n + s.health.itemCount, 0) };
}

/** A tool's page: the part that most needs a look, else the first. That page lists the tool's other parts,
 *  so a tool opens the same kind of page whether Searchable reads one part of it or several. */
export function toolPage(list: ApiSource[]): string {
  const worst = [...list].sort((a, b) => RANK.indexOf(a.health.status) - RANK.indexOf(b.health.status))[0];
  return worst ? `/sources/${worst.id}` : "/settings/integrations";
}

export function HealthDot({ status, className }: { status: SourceStatus; className?: string }) {
  const tone = status === "healthy" ? "bg-success-text"
    : status === "syncing" || status === "new" ? "bg-accent pulse-dot"
    : status === "degraded" || status === "rate_limited" ? "bg-warning-text"
    : status === "paused" || status === "awaiting_grant" ? "bg-muted-foreground/50"
    : "bg-destructive-text";
  return <span aria-hidden data-status={status} className={cn("inline-block size-1.5 shrink-0 rounded-full", tone, className)} />;
}

function ShellInner() {
  const ws = useWorkspace();
  const me = useMe();
  const nav = useNavigate();
  const loc = useLocation();
  const saved = useSaved();
  const sources = useSources();
  const accounts = useAccounts();
  const [palette, setPalette] = useState(false);
  const [cheat, setCheat] = useState(false);
  const [dockWidth, setDockWidth] = usePersistedNumber("search.dock.width", 360);
  const large = useMedia("(min-width: 1024px)");
  const viewport = useViewportWidth();
  // "auto" keeps the names whenever the page still has room: with the assistant open it
  // first narrows the assistant (down to DOCK_MIN), and folds to icons only when even
  // then the page would be narrower than PAGE_MIN. She can pin names or icons.
  const [sidebar, setSidebar] = usePersistedChoice("search.sidebar", ["auto", "labels", "icons"] as const, "auto");
  const dockFit = ws.dockOpen && large ? Math.max(DOCK_MIN, Math.min(dockWidth, viewport - SIDEBAR_W - PAGE_MIN)) : dockWidth;
  const roomForNames = viewport - SIDEBAR_W - (ws.dockOpen && large ? dockFit : 0) >= PAGE_MIN;
  // Under 640px a rail of unlabelled logos says nothing: a top bar with a menu button opens
  // the whole sidebar, names and all, over the page (B-20e).
  const phone = useMedia("(max-width: 639px)");
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { setMenuOpen(false); }, [loc.pathname, loc.search, phone]);
  const rail = phone ? false : sidebar === "icons" ? true : sidebar === "labels" ? false : !large || !roomForNames;
  // with icons only, names show on hover or keyboard focus, over the page, without moving it
  const [peek, setPeek] = useState(false);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPeek = () => { if (!rail) return; if (peekTimer.current) clearTimeout(peekTimer.current); peekTimer.current = setTimeout(() => setPeek(true), 350); };
  const endPeek = () => { if (peekTimer.current) clearTimeout(peekTimer.current); setPeek(false); };
  useEffect(() => { if (!rail) setPeek(false); }, [rail]);
  useEffect(() => { setPeek(false); }, [loc.pathname]);
  const folded = rail && !peek;

  const user = me.data?.user ?? null;
  const goHome = () => { nav("/"); setTimeout(() => ws.boxFocus.current?.(), 0); };
  const savedList = saved.data ?? [];

  useKeys({ "mod+k": () => setPalette((v) => !v) }, { whileTyping: true });
  useKeys(menuOpen ? { escape: () => setMenuOpen(false) } : {}, { priority: 3 });
  useKeys({
    "mod+j": () => ws.setDockOpen(!ws.dockOpen),
    "mod+shift+j": () => ws.askAbout(),
    "shift+?": () => setCheat((v) => !v),
    "?": () => setCheat((v) => !v),
    "/": () => { if (loc.pathname !== "/") nav(`/${ws.query ? `?q=${encodeURIComponent(ws.query)}` : ""}`); setTimeout(() => ws.boxFocus.current?.(), 0); },
    "g h": goHome,
    "g i": () => { nav("/settings/integrations"); },
    "g a": () => { nav("/access"); },
    "g r": () => { nav("/review"); },
    "g ,": () => { nav("/settings/general"); },
    "g p": () => ws.setQuery("type:person"),
    ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`g ${i + 1}`, () => { const s = savedList[i]; if (s) ws.setQuery(s.query); else return false; }])),
  });
  useEffect(() => { setPalette(false); }, [loc.pathname]);

  // Sources grouped by platform for the sidebar.
  const byPlatform = new Map<string, ApiSource[]>();
  for (const s of sources.data?.sources ?? []) byPlatform.set(s.platform, [...(byPlatform.get(s.platform) ?? []), s]);
  const indexing = (sources.data?.sources ?? []).find((s) => s.health.status === "syncing");
  const needs = (sources.data?.sources ?? []).filter((s) => ["auth_needed", "grant_blocked", "error", "degraded"].includes(s.health.status));
  // counted by tool, like the sidebar: HubSpot's four failing parts are one tool that needs attention
  const needTools = [...byPlatformAll(needs).values()];
  const { down } = useServerDown();
  const [sourcesOpen, setSourcesOpen] = usePersistedBoolean("search.sidebar.sources", false);
  const steps = useSteps();
  const agentPrompt = useAgentPrompt();
  const agentEntry = !!agentPrompt.data && agentPrompt.data.reason !== "connected" && agentPrompt.data.reason !== "hosted";
  const checklistOn = !steps.dismissed && steps.count < 5;
  const attention = [...byPlatformAll(sources.data?.sources ?? []).values()].filter((l) => ["auth_needed", "grant_blocked", "error", "degraded"].includes(rollup(l).status)).length;

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-background text-foreground">
      {/* the first Tab stop: past the sidebar, straight to the results or the page (B-21) */}
      <a href="#main" data-testid="skip-link" onClick={(e) => {
        e.preventDefault();
        const target = document.querySelector<HTMLElement>("[data-testid=results]") ?? document.getElementById("main");
        target?.focus();
      }} className="sr-only z-[60] rounded-md bg-card px-3 py-2 text-13 font-medium text-foreground shadow-pop focus:not-sr-only focus:fixed focus:left-2 focus:top-2">
        {loc.pathname === "/" && ws.query ? "Skip to results" : "Skip to main content"}
      </a>
      {phone && menuOpen && <div className="fade-in fixed inset-0 z-40 bg-foreground/15 dark:bg-background/70" onMouseDown={() => setMenuOpen(false)} aria-hidden />}
      {(!phone || menuOpen) && (
      <div className={cn("relative shrink-0 transition-[width] duration-150 ease-out-quart", phone ? "w-0" : rail ? "w-[52px]" : "w-[220px]")} data-testid="sidebar-slot">
      <aside
        className={cn("inset-y-0 left-0 flex flex-col border-r border-border bg-faint transition-[width] duration-150 ease-out-quart", phone ? "slide-in-left fixed z-50 w-[260px] max-w-[85vw] shadow-[4px_0_24px_rgb(0_0_0/0.18)]" : "absolute", !phone && (folded ? "w-[52px]" : "w-[220px]"), rail && peek && "z-40 shadow-[4px_0_24px_rgb(0_0_0/0.12)]")}
        aria-label="Sidebar" data-testid={phone ? "sidebar-overlay" : undefined} role={phone ? "dialog" : undefined} aria-modal={phone ? true : undefined} data-folded={folded ? "1" : undefined} data-peek={rail && peek ? "1" : undefined}
        onMouseEnter={startPeek} onMouseLeave={endPeek}
        onFocus={(e) => { if (rail && e.target instanceof HTMLElement && e.target.matches(":focus-visible")) setPeek(true); }}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) endPeek(); }}
      >
        <div className={cn("flex shrink-0 items-center gap-2", folded ? "h-auto flex-col justify-center gap-1 pb-1 pt-3" : "h-11 pl-4 pr-2")}>
          <Logo size={18} />
          {!folded && <span className="flex-1 text-13 font-semibold tracking-tight">Searchable</span>}
          {phone ? (
            <button type="button" onClick={() => setMenuOpen(false)} aria-label="Close menu" data-testid="menu-close" autoFocus
              className="flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground [&>svg]:size-4 [&>svg]:stroke-[1.75]">
              <X />
            </button>
          ) : (
          <Tooltip label={rail ? "Keep the names showing" : "Show icons only"}>
            <button type="button" onClick={() => { endPeek(); setSidebar(rail ? "labels" : "icons"); }} aria-label={rail ? "Keep the names showing" : "Show icons only"} aria-expanded={!folded} data-testid="sidebar-toggle"
              className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground [&>svg]:size-4 [&>svg]:stroke-[1.75]">
              {rail ? <PanelLeftOpen /> : <PanelLeftClose />}
            </button>
          </Tooltip>
          )}
        </div>
        <div className={cn("flex flex-col gap-px pb-2", folded ? "items-center px-1.5" : "px-2")}>
          <RailButton rail={folded} icon={<SearchIcon />} label="Search" hint={phone ? "" : "/"} onClick={goHome} active={(loc.pathname === "/" || loc.pathname.startsWith("/item/")) && !savedList.some((x) => x.query === ws.query)} />
          <RailButton rail={folded} icon={<MessageCircle />} label="Ask" hint={phone ? "" : `${MOD}J`} onClick={() => ws.setDockOpen(!ws.dockOpen)} pressed={ws.dockOpen} />
        </div>
        <nav className={cn("flex min-h-0 flex-1 flex-col gap-px overflow-y-auto pt-1 scrollbar-none", folded ? "items-center px-1.5" : "px-2")} aria-label="Saved searches and sources">
          {savedList.length > 0 && (
            <>
              {!folded && <p className="label-caps px-2 pb-1 pt-1">Saved searches</p>}
              {savedList.map((s, i) => (
                <button key={s.id} type="button" onClick={() => ws.setQuery(s.query)} title={folded ? `${s.name}  (G ${i + 1})` : s.query} aria-label={s.name}
                  className={cn("group flex h-8 shrink-0 items-center gap-2.5 rounded-md text-13 transition-colors duration-100", folded ? "w-10 justify-center" : "px-2",
                    ws.query === s.query && loc.pathname === "/" ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-card-hover hover:text-foreground")}>
                  <Bookmark className="size-4 shrink-0 stroke-[1.75]" />
                  {!folded && <><span className="min-w-0 flex-1 truncate text-left">{s.name}</span>{i < 9 && <span className="hidden text-11 text-muted-foreground/70 group-hover:inline">G {i + 1}</span>}</>}
                </button>
              ))}
              <div className={cn("my-2 h-px shrink-0 bg-border", folded ? "w-6" : "mx-2")} />
            </>
          )}
          {/* Sources: folded by default to one line, so the sidebar is her work, not plumbing (B-34).
              Folded, only the tools that need her show; open, every tool, with a dot only when one is off. */}
          {!folded ? (
            <button type="button" onClick={() => setSourcesOpen(!sourcesOpen)} aria-expanded={sourcesOpen} data-testid="sidebar-sources"
              className="group flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2 text-13 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground">
              <Layers className="size-4 shrink-0 stroke-[1.75]" />
              <span className="min-w-0 flex-1 truncate text-left">Sources</span>
              {attention > 0 && <HealthDot status="degraded" />}
              <span className="tnum text-11 text-muted-foreground">{byPlatform.size}</span>
              <ChevronRight className={cn("size-3.5 shrink-0 transition-transform duration-100", sourcesOpen && "rotate-90")} />
            </button>
          ) : (
            <RailLink rail to="/settings/integrations" label={`Sources, ${byPlatform.size} tools${attention ? `, ${attention} need attention` : ""}`} icon={<Layers />} />
          )}
          {[...byPlatform.entries()].filter(([, list]) => sourcesOpen || rollup(list).status !== "healthy" && rollup(list).status !== "syncing" && rollup(list).status !== "new").map(([platform, list]) => {
            const r = rollup(list);
            // a tool always opens its page, whether it has one part or several (HubSpot contacts, companies, deals,
            // notes) or two accounts (each account is listed under it, with its own page); the part that needs a look first
            const to = toolPage(list);
            return (
              <RailTip key={platform} rail={folded} label={`${platformName(platform)}, ${STATUS_WORD[r.status].toLowerCase()}, ${fmtNum(r.items)} items`}>
              <NavLink to={to} aria-label={`${platformName(platform)}, ${STATUS_WORD[r.status]}, ${r.items} items`}
                className={() => cn("group flex h-8 shrink-0 items-center gap-2.5 rounded-md text-13 transition-colors duration-100", folded ? "relative w-10 justify-center" : "px-2",
                  !accounts.isMulti(platform) && list.some((s) => loc.pathname === `/sources/${s.id}`) ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-card-hover hover:text-foreground")}>
                <SourceLogo platform={platform} size={16} />
                {folded ? (r.status !== "healthy" && <HealthDot status={r.status} className="absolute right-1.5 top-1.5" />) : (
                  <>
                    <span className="min-w-0 flex-1 truncate">{platformName(platform)}</span>
                    {r.status !== "healthy" && <HealthDot status={r.status} />}
                    <span className="tnum w-9 text-right text-11 text-muted-foreground">{fmtNum(r.items)}</span>
                  </>
                )}
              </NavLink>
              </RailTip>
            );
          }).flatMap((link) => {
            // two accounts on one platform: each one under it, with its own count
            const platform = String(link.key);
            const accts = folded || !sourcesOpen ? [] : accounts.byPlatform.get(platform) ?? [];
            if (accts.length < 2) return [link];
            return [link, ...accts.map((a) => (
              <NavLink key={`${platform}|${a.label}`} to={`/sources/${a.sourceIds[0]}`} title={a.label} aria-label={`${platformName(platform)}, ${a.label}, ${a.items} items`} data-testid={`sidebar-account-${a.short}`}
                className={() => cn("flex h-7 shrink-0 items-center gap-2 rounded-md pl-9 pr-2 text-xs transition-colors duration-100",
                  a.sourceIds.some((id) => loc.pathname === `/sources/${id}`) ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-card-hover hover:text-foreground")}>
                <span className="min-w-0 flex-1 truncate">{a.label}</span>
                <span className="tnum w-9 text-right text-11 text-muted-foreground">{fmtNum(a.items)}</span>
              </NavLink>
            ))];
          })}
          <div className={cn("my-2 h-px shrink-0 bg-border", folded ? "w-6" : "mx-2")} />
          {/* Agents has one home, Settings, Agents. The sidebar leads there only until an AI app is connected (no second entry after). */}
          {agentEntry && (
            <RailLink rail={folded} to="/settings/agents" label={agentPrompt.data?.reason === "one_step_left" ? "Finish connecting your AI app" : "Connect your AI app"} icon={<Bot />} />
          )}
          <RailLink rail={folded} to="/settings" label="Settings" icon={<Settings />} keyHint="G ," notUnder={agentEntry ? "/settings/agents" : undefined} />
          <RailLink rail={folded} to="/access" label="Access" icon={<ShieldCheck />} keyHint="G A" />
          <ReviewLink rail={folded} />
        </nav>
        <div className={cn("flex shrink-0 flex-col gap-1.5 p-2", folded && "items-center px-1.5")}>
          {!folded && loc.pathname !== "/" && <GettingStartedPill />}
          {!folded && (
            <NavLink to={indexing ? `/sources/${indexing.id}` : needTools.length === 1 ? toolPage(needTools[0]!) : "/settings/integrations"} className="flex h-7 items-center gap-2 rounded-md px-2 text-11 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground" data-testid="indexing-chip">
              <HealthDot status={down ? "error" : indexing || sources.data?.settingUp ? "syncing" : needs.length ? "degraded" : !(sources.data?.sources ?? []).length ? "paused" : "healthy"} />
              <span className="truncate">
                {down ? "Can't reach Searchable"
                  : indexing
                  ? `Updating ${indexing.name}${indexing.health.progress?.estimate ? ` ${Math.min(99, Math.floor(((indexing.health.progress.done ?? 0) / indexing.health.progress.estimate) * 100))}%` : ""}`
                  : needTools.length ? `${needTools.length === 1 ? platformName(needTools[0]![0]!.platform) : `${needTools.length} tools`} need${needTools.length === 1 ? "s" : ""} attention`
                  // no sources yet: never "all up to date" (critic 3)
                  : !(sources.data?.sources ?? []).length ? (sources.data?.settingUp ? "Getting your tools ready" : "Nothing shared yet")
                  : `${fmtNum((sources.data?.sources ?? []).reduce((n, s) => n + s.health.itemCount, 0))} items, all up to date`}
              </span>
            </NavLink>
          )}
          {user && (
            <NavLink to="/settings/general" aria-label={`Signed in as ${user.name ?? user.email}`} title={folded ? `${user.name} · ${user.email}` : undefined}
              className={cn("flex h-10 items-center gap-2.5 rounded-md text-left transition-colors hover:bg-card-hover", folded ? "w-10 justify-center" : "px-2")}>
              <Avatar name={user.name ?? user.email ?? "You"} src={user.avatarUrl} size="md" />
              {!folded && (
                <span className="flex min-w-0 flex-1 flex-col leading-none">
                  <span className="truncate text-xs font-medium">{user.name ?? user.email}</span>
                  <span className="mt-0.5 truncate text-11 text-muted-foreground">{user.isSample ? "Demo · Acme Inc" : user.email}</span>
                </span>
              )}
            </NavLink>
          )}
        </div>
      </aside>
      </div>
      )}

      <main id="main" tabIndex={-1} className="relative flex min-w-0 flex-1 flex-col overflow-hidden outline-none">
        {phone && (
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-faint px-2" data-testid="topbar">
            <button type="button" onClick={() => setMenuOpen(true)} aria-label="Open menu" aria-expanded={menuOpen} data-testid="menu-button"
              className="flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground [&>svg]:size-5 [&>svg]:stroke-[1.75]">
              <MenuIcon />
            </button>
            <button type="button" onClick={goHome} className="flex items-center gap-2 rounded-md px-1 text-13 font-semibold tracking-tight"><Logo size={18} />Searchable</button>
            <button type="button" onClick={() => ws.setDockOpen(!ws.dockOpen)} aria-pressed={ws.dockOpen} className="ml-auto flex h-9 items-center gap-1.5 rounded-md px-2.5 text-13 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"><MessageCircle className="size-4 stroke-[1.75]" />Ask</button>
          </div>
        )}
        <OfflineBanner />
        <SampleBar />
        <Outlet />
      </main>

      {ws.dockOpen && !large && <div className="fade-in fixed inset-0 z-30 bg-foreground/15 dark:bg-background/70" onMouseDown={() => ws.setDockOpen(false)} aria-hidden />}
      {ws.dockOpen && <ChatDock overlay={!large} width={dockFit} onWidthChange={setDockWidth} onClose={() => ws.setDockOpen(false)} />}

      <CommandPalette open={palette} onClose={() => setPalette(false)} onToggleTheme={toggleTheme} onCheatsheet={() => setCheat(true)} />
      <Cheatsheet open={cheat} onClose={() => setCheat(false)} />
    </div>
  );
}

/** Review shows only when something waits for a person, with how many. */
function ReviewLink({ rail }: { rail: boolean }) {
  const q = useReview();
  const n = q.data?.total ?? 0;
  if (!n) return null;
  return <RailLink rail={rail} to="/review" label={`Review (${n})`} icon={<GitMerge />} keyHint="G R" />;
}

function RailLink({ to, label, icon, keyHint, rail, notUnder }: { to: string; label: string; icon: React.ReactNode; keyHint?: string; rail: boolean; notUnder?: string }) {
  const loc = useLocation();
  const excluded = !!notUnder && loc.pathname.startsWith(notUnder);
  return (
    <RailTip rail={rail} label={`${label}${keyHint ? `  (${keyHint})` : ""}`}>
    <NavLink to={to} aria-label={rail ? label : undefined} aria-current={excluded ? false : "page"}
      className={({ isActive }) => cn("group flex h-8 shrink-0 items-center gap-2.5 rounded-md text-13 transition-colors duration-100", rail ? "w-10 justify-center" : "px-2",
        isActive && !excluded ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-card-hover hover:text-foreground")}>
      <span className="[&>svg]:size-4 [&>svg]:stroke-[1.75]">{icon}</span>
      {!rail && (
        <>
          <span className="flex-1 truncate">{label}</span>
          {keyHint && <span className="hidden text-11 text-muted-foreground/70 group-hover:inline">{keyHint}</span>}
        </>
      )}
    </NavLink>
    </RailTip>
  );
}

function RailButton({ icon, label, hint, onClick, active, pressed, rail }: { icon: React.ReactNode; label: string; hint: string; onClick: () => void; active?: boolean; pressed?: boolean; rail: boolean }) {
  return (
    <RailTip rail={rail} label={hint ? `${label}  (${hint})` : label}>
    <button type="button" onClick={onClick} aria-pressed={pressed} aria-label={label}
      className={cn("group flex h-8 items-center gap-2.5 rounded-md text-13 transition-colors duration-100", rail ? "w-10 justify-center" : "px-2",
        active ? "bg-muted font-medium text-foreground" : pressed ? "text-foreground hover:bg-card-hover" : "text-muted-foreground hover:bg-card-hover hover:text-foreground")}>
      <span className="[&>svg]:size-4 [&>svg]:stroke-[1.75]">{icon}</span>
      {!rail && (
        <>
          <span className="flex-1 text-left">{label}</span>
          {hint && <Kbd className="h-4 min-w-4 bg-transparent px-1 text-10 shadow-none">{hint}</Kbd>}
        </>
      )}
    </button>
    </RailTip>
  );
}

/** In the icon rail every item names itself on hover and focus; with labels showing it needs nothing. */
function RailTip({ rail, label, children }: { rail: boolean; label: string; children: React.ReactElement<Record<string, unknown>> }) {
  return rail ? <Tooltip label={label}>{children}</Tooltip> : children;
}

/** Shown over every screen while Searchable is not answering; data reloads when it is back (B-02). */
function OfflineBanner() {
  const { down } = useServerDown();
  const qc = useQueryClient();
  useEffect(() => whenBack(() => void qc.invalidateQueries()), [qc]);
  if (!down) return null;
  return (
    <div role="alert" data-testid="offline-banner" className="flex shrink-0 items-center gap-2 border-b border-warning-text/30 bg-warning-text/[0.08] px-4 py-2 text-13">
      <span className="font-medium">Searchable stopped responding.</span>
      <span className="text-muted-foreground">Your data is safe. Start it again with pnpm dev, or ask your agent to. This page comes back by itself.</span>
    </div>
  );
}

function byPlatformAll(list: ApiSource[]): Map<string, ApiSource[]> {
  const m = new Map<string, ApiSource[]>();
  for (const s of list) m.set(s.platform, [...(m.get(s.platform) ?? []), s]);
  return m;
}
