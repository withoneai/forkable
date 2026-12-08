import { useCallback, useEffect, useRef, useState } from "react";
import { matchPath, Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Archive, Calendar, ChevronsUpDown, Ellipsis, Inbox, Layers, ListChecks, Mail, MessageCircle, Moon, Search, Settings, ShieldCheck, Sun, UserPlus } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useOneConnect } from "@withone/connect/react";
import { LANES } from "@remail/core/types";
import type { Lane } from "@remail/core/types";
import type { ApiMailbox, ApiSettings, MailboxEvent, MeResponse } from "@remail/core/api-types";
import { useMailbox } from "@/lib/mailbox";
import { keys, useAllInbox, useFiled, useFilingSuggestions, useNext, useSettings } from "@/lib/queries";
import { useHandoffs } from "@/lib/handoff";
import { browserShouldNotify, showNotification } from "@/lib/notify";
import { toast } from "@/lib/toast";
import { useKeys } from "@/lib/keys";
import { onOpenCheatsheet, onOpenLaneSheet, useFiledOpen, useLaneState } from "@/lib/lane";
import { toggleTheme } from "@/lib/theme";
import { cn, LANE_LABEL, LANE_KEY, MOD, useMedia } from "@/lib/utils";
import { ChatOpenProvider, usePersistedBoolean, usePersistedNumber, type ChatRouteContext } from "@/lib/chatPanel";
import { LANE_ICON } from "./laneIcons";
import { Splash } from "./Splash";
import { pendingSetup } from "@/screens/Start";
import { useNextOnScreen } from "@/lib/next";
import { Logo } from "./Logo";
import { LiveProvider, useLive } from "./Live";
import { Menu } from "./ui/Menu";
import { Kbd } from "./ui/Kbd";
import { Avatar } from "./ui/Avatar";
import { CommandPalette } from "./CommandPalette";
import { Cheatsheet } from "./Cheatsheet";
import { StatusChip } from "./StatusChip";
import { CHECKLIST_COPY, GettingStarted, useChecklistGo } from "./onboarding/GettingStarted";
import { useOnboarding } from "@/lib/onboarding";
import { ChatPanel } from "./chat/ChatPanel";
import { SampleBar } from "./onboarding/SampleBar";


export function Shell() {
  const { loading, mailbox, mailboxId, mailboxes } = useMailbox();
  if (loading) return <Splash />;
  if (!mailbox || !mailboxId) return <Navigate to="/start" replace />;
  // A live account that was never set up (a new sign-in, a second account just added) runs its setup screen first.
  if (pendingSetup(mailboxes)) return <Navigate to="/start" replace />;
  return <ShellLive mailboxId={mailboxId} />;
}

/**
 * The mailbox stream, and the three things it may say out loud: the first
 * filing of the day (one toast), the brief being ready and urgent VIP mail
 * (one browser notification each, only when the reader turned that on).
 */
function ShellLive({ mailboxId }: { mailboxId: string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { me } = useMailbox();
  useSettings(mailboxId);
  const onEvent = useCallback((ev: MailboxEvent) => {
    if (ev.type === "filed" && ev.by === "remail" && ev.threadIds.length > 0) {
      const day = new Date().toDateString();
      try {
        if (localStorage.getItem("remail.filed.said") === `${mailboxId}:${day}`) return;
        localStorage.setItem("remail.filed.said", `${mailboxId}:${day}`);
      } catch { return; }
      const n = ev.threadIds.length;
      toast({ title: `Remail filed ${n} ${n === 1 ? "email" : "emails"} for you`, ttl: 10_000, action: { label: "See them", onClick: () => nav("/filed/filed") } });
      return;
    }
    if (ev.type !== "brief_ready" && ev.type !== "urgent") return;
    const notify = qc.getQueryData<ApiSettings>(keys.settings(mailboxId))?.notify;
    if (!notify?.desktop || !browserShouldNotify(me?.local ?? false)) return;
    if (ev.type === "brief_ready" && notify.brief) showNotification(ev.title, ev.body, () => nav("/brief"));
    if (ev.type === "urgent" && notify.urgentVip) showNotification(ev.title, ev.body, () => nav(`/thread/${ev.threadId}`));
  }, [mailboxId, nav, qc, me?.local]);
  return (
    <LiveProvider mailboxId={mailboxId} onEvent={onEvent}>
      <ShellInner />
    </LiveProvider>
  );
}

function ShellInner() {
  const { me, mailbox, mailboxes, select } = useMailbox();
  // The server names whoever this is: the One account, or the sample's own person for a visitor who has not signed in.
  const user = me?.user && (me.user.name || me.user.email) ? me.user : null;
  // Signed in with One, which is what "Add another account" needs. The sample's person is not.
  const signedIn = !!me?.connect.connected || mailboxes.some((m) => m.source !== "sample");
  const live = useLive();
  const nav = useNavigate();
  const loc = useLocation();
  const [palette, setPalette] = useState(false);
  const [cheat, setCheat] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const mb = mailbox!;
  const reconnect = mb.status === "reconnect_required" || live.reconnectRequired;
  const paused = mb.status === "paused" && !reconnect;
  const addAccount = useAddAccount();
  // All inboxes shows once there are two live accounts; inside it the lanes stay in All.
  const liveCount = mailboxes.filter((m) => m.source === "live").length;
  const canAll = liveCount >= 2;
  const allMode = canAll && loc.pathname.startsWith("/all");
  // The lane on screen comes from the inbox itself (lib/lane), so the sidebar can never name a different one.
  const laneState = useLaneState();
  const onInbox = /^\/(inbox|thread|all)(\/|$)/.test(loc.pathname) && !/^\/all\/next$/.test(loc.pathname);
  const activeLane = onInbox ? laneState.active : null;
  const allLane = matchPath("/all/:lane", loc.pathname)?.params.lane;
  const laneNow = allLane && (LANES as readonly string[]).includes(allLane) ? (allLane as Lane) : laneState.last;
  const allCounts = useAllInbox(laneNow, allMode).data?.counts;
  const lanePrefix = allMode ? "/all" : "/inbox";
  // Next: the threads that need you, one at a time. The count is the queue's length.
  const nextTo = allMode ? "/all/next" : "/next";
  const nextCount = useNext(mb.id, allMode).data?.cards.length ?? 0;
  const onNext = /^\/(all\/)?next$/.test(loc.pathname);
  // Filed shows what waits for a decision while Remail suggests, and what it filed today once filing is on.
  const filingMode = useSettings(mb.id).data?.autoFile ?? "off";
  const pending = useFilingSuggestions(mb.id, filingMode === "suggest").data?.rows.length ?? 0;
  const filedToday = useFiled(mb.id, undefined, filingMode === "on").data?.rows.length ?? 0;
  // With Remail counts what Remail is still working on; what came back is counted in its lane.
  const withRemail = useHandoffs(mb.id, !allMode).data?.working ?? 0;
  const filedCount = filingMode === "suggest" ? pending : filingMode === "on" ? filedToday : 0;

  const [chatOpen, setChatOpen] = usePersistedBoolean("remail.chat.open", false);
  const [chatWidth, setChatWidth] = usePersistedNumber("remail.chat.width", 360);
  const composerFocusRef = useRef<(() => void) | null>(null);
  const large = useMedia("(min-width: 1024px)");
  const wide = useMedia("(min-width: 1280px)");
  // A phone gets a bottom bar instead of any sidebar.
  const phone = useMedia("(max-width: 639px)");
  const [sheet, setSheet] = useState<"lanes" | "more" | null>(null);
  // The nav folds to icons under 1024, and between 1024 and 1280 while the docked assistant needs the width.
  // From 1280 the full sidebar stays: lane names and counts never vanish because the assistant opened.
  const rail = !large || (chatOpen && !wide);
  useEffect(() => onOpenCheatsheet(() => setCheat(true)), []);
  useEffect(() => onOpenLaneSheet(() => setSheet("lanes")), []);
  // A closed thread is open: Filed is where it lives.
  const filedOpen = useFiledOpen() && onInbox;
  useEffect(() => { setSheet(null); }, [loc.pathname, phone]);

  const go = useCallback((lane: Lane) => { nav(`${lanePrefix}/${lane}`); }, [nav, lanePrefix]);
  useKeys({ "mod+k": () => setPalette((v) => !v) }, { whileTyping: true });
  useKeys({
    "mod+j": () => { const opening = !chatOpen; setChatOpen(opening); if (opening) setTimeout(() => composerFocusRef.current?.(), 0); },
    "mod+shift+j": () => { setChatOpen(true); setTimeout(() => composerFocusRef.current?.(), 0); },
    "shift+?": () => setCheat((v) => !v),
    "?": () => setCheat((v) => !v),
    "g v": () => { go("vip"); },
    "g g": () => { go("goals"); },
    "g r": () => { go("reply"); },
    "g o": () => { go("other"); },
    "g s": () => { go("screener"); },
    "g n": () => { nav(nextTo); },
    "g i": () => { if (canAll) nav(`/all/${laneNow}`); },
    "g f": () => { nav("/filed"); },
    "g w": () => { nav("/with-remail"); },
    "g b": () => { nav("/brief"); },
    "g c": () => { nav("/calendar"); },
    "g a": () => { nav("/access"); },
    "g ,": () => { nav("/settings"); },
  });
  useEffect(() => { setPalette(false); }, [loc.pathname]);

  const threadMatch = matchPath("/thread/:threadId", loc.pathname);
  const laneMatch = matchPath("/inbox/:lane?", loc.pathname);
  // What Ask answers about: the thread or Next card on screen, the lane on screen, else the whole inbox. Before, every
  // page that is not a lane fell back to the last lane visited, so Ask said "Looking at VIPs" on Next.
  const nextCard = useNextOnScreen();
  const onLane = !!laneMatch || (!!allLane && (LANES as readonly string[]).includes(allLane));
  const routeContext: ChatRouteContext = threadMatch?.params.threadId
    ? { kind: "thread", threadId: threadMatch.params.threadId }
    : onNext && nextCard
      ? { kind: "thread", threadId: nextCard }
      : onLane
        ? { kind: "lane", lane: (laneMatch?.params.lane as Lane | undefined) ?? laneState.last }
        : { kind: "inbox", place: placeName(loc.pathname) };

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-background text-foreground">
      {!phone && <aside className={cn("flex shrink-0 flex-col border-r border-border bg-faint transition-[width] duration-150 ease-out-quart", rail ? "w-13" : "w-55")}>
        <div className={cn("flex h-11 items-center gap-2", rail ? "justify-center" : "px-4")}>
          <Logo size={16} />
          {!rail && <span className="text-13 font-semibold tracking-tight">Remail</span>}
        </div>
        <div className={cn("flex flex-col gap-px pb-2", rail ? "items-center px-1.5" : "px-2")}>
          <RailButton rail={rail} icon={<Search />} label="Search" hint={`${MOD}K`} onClick={() => setPalette(true)} />
          <RailButton rail={rail} icon={<MessageCircle />} label="Ask your inbox" hint={`${MOD}J`} active={chatOpen} onClick={() => setChatOpen(!chatOpen)} pressed={chatOpen} />
        </div>
        <nav className={cn("flex flex-1 flex-col gap-px pt-1", rail ? "items-center px-1.5" : "px-2")} aria-label="Lanes">
          {canAll && (
            <RailLink rail={rail} to={`/all/${laneNow}`} label="All inboxes" icon={<Layers />} keyHint="G I" active={allMode} />
          )}
          <RailLink rail={rail} to={nextTo} label="Next" icon={<ListChecks />} count={nextCount} keyHint="G N" active={onNext} />
          {!rail && <p className="label-caps px-2 pb-1 pt-1">{allMode ? "All inboxes" : "Inbox"}</p>}
          {LANES.map((lane) => (
            <RailLink key={lane} rail={rail} to={`${lanePrefix}/${lane}`} label={LANE_LABEL[lane]} icon={LANE_ICON[lane]} count={allMode ? allCounts?.[lane] ?? 0 : mb.counts[lane]} keyHint={`G ${LANE_KEY[lane]}`}
              active={activeLane === lane} exact />
          ))}
          <RailLink rail={rail} to="/filed" label="Filed" icon={<Archive />} count={filedCount} keyHint="G F" active={filedOpen} />
          {!allMode && <RailLink rail={rail} to="/with-remail" label="With Remail" icon={<Logo size={16} />} count={withRemail} keyHint="G W" />}
          <div className={cn("my-2 h-px bg-border", rail ? "w-6" : "mx-2")} />
          <RailLink rail={rail} to="/brief" label="Brief" icon={<Sun />} keyHint="G B" />
          <RailLink rail={rail} to="/calendar" label="Calendar" icon={<Calendar />} keyHint="G C" />
          <RailLink rail={rail} to="/settings" label="Settings" icon={<Settings />} keyHint="G ," />
          <RailLink rail={rail} to="/access" label="Access" icon={<ShieldCheck />} keyHint="G A" />
        </nav>
        <div className={cn("flex flex-col gap-2 p-2", rail && "items-center px-1.5")}>
          <GettingStarted rail={rail} openAsk={() => setChatOpen(true)} />
          {!rail && <StatusChip />}
          <Menu
            open={switcher}
            onClose={() => setSwitcher(false)}
            className="bottom-full top-auto mb-1 w-51"
            items={((canAll ? [{ key: "all", label: "All inboxes", hint: `${liveCount} accounts`, onSelect: () => nav(`/all/${laneNow}`) }] : []) as { key: string; label: string; hint?: string; onSelect: () => void | Promise<void> }[]).concat(mailboxes.map((m) => ({
              key: m.id,
              label: m.label,
              hint: mailboxHint(m),
              onSelect: () => { select(m.id); nav("/inbox/vip"); },
            }))).concat([
              signedIn
                ? { key: "add", label: addAccount.busy ? "Adding…" : "Add another account", onSelect: addAccount.open }
                : { key: "add", label: "Sign in with One", onSelect: () => nav("/start") },
            ])}
            anchor={
              <button
                type="button"
                onClick={() => setSwitcher((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={switcher}
                aria-label={`Mailbox: ${allMode ? "All inboxes" : mb.label}`}
                title={rail ? (allMode ? "All inboxes" : mb.label) : undefined}
                className={cn(
                  "flex h-10 items-center gap-2.5 rounded-md text-left transition-colors hover:bg-card-hover",
                  rail ? "w-10 justify-center" : "w-51 border border-border bg-card px-2 hover:border-border-strong",
                )}
              >
                <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Mail className="size-3.5 stroke-[1.75]" /></span>
                {!rail && (
                  <>
                    <span className="flex min-w-0 flex-1 flex-col leading-none">
                      <span className="truncate text-xs font-medium">{allMode ? "All inboxes" : mb.label}</span>
                      <span className="mt-0.5 truncate text-11 text-muted-foreground">{allMode ? `${liveCount} accounts` : mb.address ?? (mb.source === "sample" ? "Sample" : "Connected")}</span>
                    </span>
                    <ChevronsUpDown className="size-3 text-muted-foreground" />
                  </>
                )}
              </button>
            }
          />
          {user && <AccountLink rail={rail} signedIn={signedIn} name={user.name ?? user.email ?? "You"} email={user.name ? user.email : null} avatarUrl={user.avatarUrl} />}
        </div>
      </aside>}

      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {reconnect && (
          <div role="alert" className="flex h-9 items-center justify-between gap-3 border-b border-border bg-muted px-4 text-xs">
            <span>Your access was revoked in One. Sign in with One again to continue. Nothing here was deleted.</span>
            <button type="button" className="shrink-0 font-medium underline-offset-2 hover:underline" onClick={() => nav("/start")}>Sign in with One</button>
          </div>
        )}
        {paused && (
          <div role="status" className="flex h-9 items-center justify-between gap-3 border-b border-border bg-muted px-4 text-xs">
            <span>{mb.address ?? mb.label} is no longer connected in One, so it is not syncing. Its mail is kept here.</span>
            <button type="button" className="shrink-0 font-medium underline-offset-2 hover:underline" onClick={addAccount.open}>Add it again</button>
          </div>
        )}
        <main className="flex min-h-0 flex-1 flex-col">
          <SampleBar />
          <ChatOpenProvider value={chatOpen}>
            <Outlet />
          </ChatOpenProvider>
        </main>
        {phone && (
          <BottomBar
            path={loc.pathname}
            chatOpen={chatOpen}
            sheet={sheet}
            onLanes={() => setSheet(sheet === "lanes" ? null : "lanes")}
            onMore={() => setSheet(sheet === "more" ? null : "more")}
            onAsk={() => { setSheet(null); setChatOpen(!chatOpen); }}
          />
        )}
      </div>

      {phone && sheet && (
        <Sheet title={sheet === "lanes" ? (allMode ? "All inboxes" : "Inbox") : "More"} onClose={() => setSheet(null)}>
          {sheet === "lanes" ? (
            LANES.map((lane) => (
              <SheetRow key={lane} icon={LANE_ICON[lane]} label={LANE_LABEL[lane]} count={allMode ? allCounts?.[lane] ?? 0 : mb.counts[lane]} active={activeLane === lane} onClick={() => { setSheet(null); go(lane); }} />
            ))
          ) : (
            <>
              <PhoneChecklist onGo={() => setSheet(null)} openAsk={() => setChatOpen(true)} />
              <SheetRow icon={<ListChecks />} label="Next" count={nextCount} active={onNext} onClick={() => { setSheet(null); nav(nextTo); }} />
              <SheetRow icon={<Search />} label="Search" onClick={() => { setSheet(null); setPalette(true); }} />
              <SheetRow icon={<Archive />} label="Filed" count={filedCount} active={loc.pathname.startsWith("/filed")} onClick={() => { setSheet(null); nav("/filed"); }} />
              <SheetRow icon={<Logo size={16} />} label="With Remail" count={withRemail} active={loc.pathname.startsWith("/with-remail")} onClick={() => { setSheet(null); nav("/with-remail"); }} />
              {canAll && <SheetRow icon={<Layers />} label="All inboxes" active={allMode} onClick={() => { setSheet(null); nav(`/all/${laneNow}`); }} />}
              <SheetRow icon={<Settings />} label="Settings" active={loc.pathname.startsWith("/settings")} onClick={() => { setSheet(null); nav("/settings"); }} />
              <SheetRow icon={<ShieldCheck />} label="Access" active={loc.pathname.startsWith("/access")} onClick={() => { setSheet(null); nav("/access"); }} />
              <SheetRow icon={<Moon />} label="Light or dark" onClick={() => { toggleTheme(); }} />
              <div className="my-1 h-px bg-border" />
              {mailboxes.map((m) => (
                <SheetRow key={m.id} icon={<Mail />} label={m.label} hint={mailboxHint(m)} active={m.id === mb.id && !allMode} onClick={() => { setSheet(null); select(m.id); nav("/inbox/vip"); }} />
              ))}
              {signedIn
                ? <SheetRow icon={<UserPlus />} label={addAccount.busy ? "Adding…" : "Add another account"} hint="Gmail or Outlook" onClick={() => { setSheet(null); addAccount.open(); }} />
                : <SheetRow icon={<UserPlus />} label="Sign in with One" hint="Gmail or Outlook" onClick={() => { setSheet(null); nav("/start"); }} />}
            </>
          )}
        </Sheet>
      )}

      {chatOpen && !large && <div className="fade-in fixed inset-0 z-30 bg-foreground/15 dark:bg-background/70" onMouseDown={() => setChatOpen(false)} aria-hidden />}
      {chatOpen && (
        <ChatPanel
          overlay={!large}
          mailboxId={mb.id}
          width={chatWidth}
          onWidthChange={setChatWidth}
          onClose={() => setChatOpen(false)}
          route={routeContext}
          focusRef={composerFocusRef}
        />
      )}

      <CommandPalette open={palette} onClose={() => setPalette(false)} onToggleTheme={toggleTheme} onCheatsheet={() => setCheat(true)} />
      <Cheatsheet open={cheat} onClose={() => setCheat(false)} allInboxes={canAll} />
    </div>
  );
}

/** Getting started on a phone: the open items as rows at the top of More, with the count. */
function PhoneChecklist({ onGo, openAsk }: { onGo: () => void; openAsk: () => void }) {
  const { view, ready } = useOnboarding();
  const go = useChecklistGo(openAsk);
  const c = view.checklist;
  if (!ready || c.hidden || c.complete || c.total === 0) return null;
  return (
    <div data-getting-started="phone" className="flex flex-col gap-px pb-1">
      <p className="flex items-center justify-between px-2 pb-1 pt-1 text-xs font-medium">Getting started <span className="tnum font-normal text-muted-foreground">{c.done} of {c.total}</span></p>
      {c.items.filter((it) => !it.done).map((it) => (
        <SheetRow key={it.key} icon={<span className="block size-3.5 rounded-full border border-border-strong" />} label={CHECKLIST_COPY[it.key].label} onClick={() => { onGo(); go(it.key); }} />
      ))}
      <div className="my-1 h-px bg-border" />
    </div>
  );
}

/** The page in words, for Ask's context line. */
function placeName(path: string): string {
  if (path.startsWith("/next")) return "Next";
  if (path.startsWith("/brief")) return "the brief";
  if (path.startsWith("/with-remail")) return "With Remail";
  if (path.startsWith("/filed")) return "Filed";
  if (path.startsWith("/calendar")) return "the calendar";
  if (path.startsWith("/settings")) return "Settings";
  if (path.startsWith("/access")) return "Access";
  return "the inbox";
}

function mailboxHint(m: ApiMailbox): string {
  if (m.source === "sample") return "Sample";
  if (m.status === "paused") return "Not connected";
  if (m.status === "reconnect_required") return "Reconnect";
  return m.mailProvider === "outlook-mail" ? "Outlook" : "Gmail";
}

/**
 * Add another mail account to the same grant. One's consent page opens on the
 * Gmail connect screen, then the list, where the user can pick a second Gmail
 * or an Outlook. The callback makes one mailbox per mail connection, so the
 * new account is the mailbox that was not there before: open it.
 */
function useAddAccount() {
  const { mailboxes, select } = useMailbox();
  const qc = useQueryClient();
  const nav = useNavigate();
  const before = useRef<Set<string>>(new Set());
  const connect = useOneConnect({
    authorizeUrl: "/api/one/authorize",
    connector: "gmail",
    onSuccess: async () => {
      await qc.refetchQueries({ queryKey: keys.me });
      const fresh = qc.getQueryData<MeResponse>(keys.me)?.mailboxes.find((m) => m.source === "live" && !before.current.has(m.id));
      if (fresh) {
        select(fresh.id);
        nav("/inbox/vip");
        toast({ title: `Added ${fresh.address ?? fresh.label}`, detail: "The first sync is running." });
      } else {
        toast({ title: "No new account", detail: "One has the same mail accounts as before." });
      }
    },
    onError: (message) => toast({ title: "Could not add the account", detail: message, tone: "destructive" }),
  });
  return {
    busy: connect.status === "connecting",
    open: () => { before.current = new Set(mailboxes.map((m) => m.id)); connect.open(); },
  };
}

/** Who this is: the One account, or the sample's own person. Opens Settings, where the same line lives. */
function AccountLink({ rail, signedIn, name, email, avatarUrl }: { rail: boolean; signedIn: boolean; name: string; email: string | null; avatarUrl: string | null }) {
  return (
    <NavLink
      to="/settings"
      aria-label={signedIn ? `Signed in as ${name}` : `Viewing the sample as ${name}`}
      title={rail ? `${name} · ${signedIn ? email ?? "" : "Demo · Acme Inc"}`.replace(/ · $/, "") : undefined}
      className={cn("flex h-10 items-center gap-2.5 rounded-md text-left transition-colors hover:bg-card-hover", rail ? "w-10 justify-center" : "w-51 px-2")}
    >
      <Avatar name={name} src={avatarUrl} size="md" />
      {!rail && (
        <span className="flex min-w-0 flex-1 flex-col leading-none">
          <span className="truncate text-xs font-medium">{name}</span>
          {signedIn
            ? email && <span className="mt-0.5 truncate text-11 text-muted-foreground">{email}</span>
            : <span className="mt-0.5 truncate text-11 text-muted-foreground">Demo · Acme Inc</span>}
        </span>
      )}
    </NavLink>
  );
}

function RailLink({ to, label, count, icon, keyHint, active, rail, exact }: {
  to: string; label: string; count?: number; icon: React.ReactNode; keyHint?: string; active?: boolean; rail: boolean;
  /** Only `active` decides the highlight (lanes: the inbox says which one is on screen). */
  exact?: boolean;
}) {
  const shown = count !== undefined && count > 0;
  return (
    <NavLink
      to={to}
      aria-label={rail ? `${label}${shown ? `, ${count}` : ""}` : undefined}
      title={rail ? `${label}${shown ? ` · ${count}` : ""}${keyHint ? `  (${keyHint})` : ""}` : undefined}
      data-active={exact ? active || undefined : undefined}
      className={({ isActive }) =>
        cn(
          "group flex h-8 items-center gap-2.5 rounded-md text-13 transition-colors duration-100",
          rail ? "w-10 justify-center" : "px-2",
          (exact ? active : isActive || active) ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-card-hover hover:text-foreground",
        )}
    >
      <span className="[&>svg]:size-4 [&>svg]:stroke-[1.75]">{icon}</span>
      {rail ? null : (
        <>
          <span className="flex-1 truncate">{label}</span>
          {shown && <span className="tnum text-11 text-muted-foreground group-hover:hidden">{count}</span>}
          {keyHint && <span className="hidden text-11 text-muted-foreground group-hover:inline">{keyHint}</span>}
        </>
      )}
    </NavLink>
  );
}

function RailButton({ icon, label, hint, onClick, active, pressed, rail }: { icon: React.ReactNode; label: string; hint: string; onClick: () => void; active?: boolean; pressed?: boolean; rail: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      aria-label={label}
      title={rail ? `${label}  (${hint})` : undefined}
      className={cn(
        "group flex h-8 items-center gap-2.5 rounded-md text-13 transition-colors duration-100",
        rail ? "w-10 justify-center" : "px-2",
        // An open panel is not a place: the lane keeps the one active fill, this only darkens its ink.
        active ? "text-foreground hover:bg-card-hover" : "text-muted-foreground hover:bg-card-hover hover:text-foreground",
      )}
    >
      <span className="[&>svg]:size-4 [&>svg]:stroke-[1.75]">{icon}</span>
      {!rail && (
        <>
          <span className="flex-1 text-left">{label}</span>
          <Kbd className="h-4 min-w-4 bg-transparent px-1 text-10 shadow-none">{hint}</Kbd>
        </>
      )}
    </button>
  );
}

/** The phone's navigation: five labelled targets, 56px high. Inbox and More open a sheet. */
function BottomBar({ path, chatOpen, sheet, onLanes, onMore, onAsk }: {
  path: string; chatOpen: boolean; sheet: "lanes" | "more" | null; onLanes: () => void; onMore: () => void; onAsk: () => void;
}) {
  const nav = useNavigate();
  const onInbox = /^\/(inbox|thread|all)(\/|$)/.test(path);
  const more = path.startsWith("/settings") || path.startsWith("/access") || path.startsWith("/filed");
  return (
    <nav aria-label="Main" className="flex h-14 shrink-0 items-stretch border-t border-border bg-faint px-1 pb-[env(safe-area-inset-bottom)]">
      {/* Always "Inbox": the lane is named in the list's own header, which opens the same sheet. */}
      <BarItem icon={<Inbox />} label="Inbox" active={onInbox && sheet !== "more"} expanded={sheet === "lanes"} onClick={onLanes} />
      <BarItem icon={<Sun />} label="Brief" active={path.startsWith("/brief") && !sheet} onClick={() => nav("/brief")} />
      <BarItem icon={<Calendar />} label="Calendar" active={path.startsWith("/calendar") && !sheet} onClick={() => nav("/calendar")} />
      <BarItem icon={<MessageCircle />} label="Ask" active={chatOpen} onClick={onAsk} />
      <BarItem icon={<Ellipsis />} label="More" active={more || sheet === "more"} expanded={sheet === "more"} onClick={onMore} />
    </nav>
  );
}

function BarItem({ icon, label, active, expanded, onClick }: { icon: React.ReactNode; label: string; active?: boolean; expanded?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-expanded={expanded}
      className={cn("flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md transition-colors duration-100", active ? "text-foreground" : "text-muted-foreground")}
    >
      <span className={cn("flex h-6 w-12 items-center justify-center rounded-full [&>svg]:size-[1.125rem] [&>svg]:stroke-[1.75]", active && "bg-muted")}>{icon}</span>
      <span className={cn("max-w-full truncate px-1 text-10", active && "font-medium")}>{label}</span>
    </button>
  );
}

/** A sheet that rises from the bottom bar. Tap outside or Esc closes it. */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useKeys({ escape: () => onClose() }, { priority: 20 });
  return (
    <>
      <div className="fade-in fixed inset-x-0 bottom-14 top-0 z-30 bg-foreground/15 dark:bg-background/70" onMouseDown={onClose} aria-hidden />
      <div role="dialog" aria-label={title} className="slide-up fixed inset-x-0 bottom-14 z-30 flex max-h-[70vh] flex-col overflow-y-auto rounded-t-xl border-t border-border bg-card p-2 shadow-float">
        <div aria-hidden className="mx-auto mb-1 h-1 w-9 shrink-0 rounded-full bg-border-strong" />
        <p className="label-caps px-3 pb-1 pt-2">{title}</p>
        {children}
      </div>
    </>
  );
}

function SheetRow({ icon, label, hint, count, active, onClick }: { icon: React.ReactNode; label: string; hint?: string; count?: number; active?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      className={cn("flex h-11 w-full items-center gap-3 rounded-md px-3 text-left text-13 transition-colors duration-100", active ? "bg-muted font-medium text-foreground" : "text-foreground active:bg-card-hover")}
    >
      <span className="text-muted-foreground [&>svg]:size-4 [&>svg]:stroke-[1.75]">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && <span className="shrink-0 text-11 text-muted-foreground">{hint}</span>}
      {count !== undefined && count > 0 && <span className="tnum shrink-0 text-xs text-muted-foreground">{count}</span>}
    </button>
  );
}
