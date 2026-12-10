// Source detail (search-ux-mobbin.md 2.10): status pill before the name, the
// sync line, Sync now (R), and Overview, Fields, Runs, Errors. Live through
// the server's SSE "source" and "run" events (lib/events.tsx invalidates).
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Download, MoreHorizontal, RefreshCw, RotateCcw } from "lucide-react";
import type { ApiItemError, ApiRun, ApiSource, SourceError, SourceStatus } from "@/contract/api-types";
import { api } from "@/lib/api";
import { useKeys } from "@/lib/keys";
import { keys, useMe, useErrors, usePatchSource, useProfiles, useRuns, useSource, useSources, useSyncSource } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { cn, fmtAgo, fmtClock, fmtNum, KIND_LABEL, platformName } from "@/lib/utils";
import { SourceLogo } from "@/components/SourceLogo";
import { HealthDot } from "@/components/Shell";
import { everyLabel, healthLine, isProblem, StatusPill, STATUS_WORD } from "@/components/profile/health";
import { profileToRows } from "@/components/profile/fieldmap";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Kbd } from "@/components/ui/Kbd";
import { Menu } from "@/components/ui/Menu";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorDetails, LoadError } from "@/components/ui/EmptyState";
import { SourceProblem } from "@/components/SourceProblem";
import { useConnectMore } from "@/lib/connectMore";
import { Tabs } from "@/components/ui/Tabs";
import { COPY } from "@/lib/copy";
import { errorToast, explainSourceError } from "@/lib/errors";

type Tab = "overview" | "fields" | "runs" | "errors";
const DIMMED: SourceStatus[] = ["auth_needed", "grant_blocked"];

export function SourceDetail() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab | null) ?? "overview";
  const setTab = (t: Tab) => setParams(t === "overview" ? {} : { tab: t }, { replace: true });
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useSource(id);
  const all = useSources();
  const runs = useRuns(id);
  const errors = useErrors(id);
  const sync = useSyncSource();
  const patch = usePatchSource();
  const me = useMe();
  const connect = useConnectMore();
  const [menu, setMenu] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const s = q.data;
  const doSync = () => {
    if (!s) return;
    sync.mutate({ id: s.id }, {
      onSuccess: () => toast({ title: `Updating ${sourceLabel(s)}` }),
      onError: (e) => errorToast("Did not start", e),
    });
  };
  useKeys({
    r: () => { doSync(); },
    "1": () => setTab("overview"), "2": () => setTab("fields"), "3": () => setTab("runs"), "4": () => setTab("errors"),
  }, { enabled: !!s && !confirmRemove });

  if (q.isError && !s) return <div className="p-6"><LoadError what="This source" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} /></div>;
  if (!s) return <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-4 px-6 pt-7"><Skeleton className="h-10 w-80" /><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div>;

  const status = s.health.status;
  const siblings = (all.data?.sources ?? []).filter((x) => x.platform === s.platform && x.connectionLabel === s.connectionLabel);
  const dim = DIMMED.includes(status);
  const paused = status === "paused";
  const errCount = errors.data?.length ?? 0;
  const remove = async () => {
    try { await api.deleteSource(s.id); await qc.invalidateQueries({ queryKey: keys.sources }); toast({ title: `Removed ${sourceLabel(s)}` }); nav("/settings/integrations"); }
    catch (e) { errorToast("Could not remove it", e); }
  };
  const updateProfile = async () => {
    try { await api.updateSourceProfile(s.id, s.profile.update ? { builtin: true } : {}); await qc.invalidateQueries({ queryKey: keys.source(s.id) }); toast({ title: "Now on the newest setup" }); }
    catch (e) { errorToast("Did not update", e); }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="source-detail">
      <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-5 px-6 pb-12 pt-6">
        <Link to="/settings/integrations" className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3" />{COPY.sources}</Link>
        <header className="flex flex-wrap items-start gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <StatusPill status={status} />
              <SourceLogo platform={s.platform} size={22} />
              <h1 className="truncate text-xl font-display font-normal tracking-[-0.01em]">{s.name} <span className="text-muted-foreground">{modelLabel(s.name, s.profile.title)}</span></h1>
            </div>
            <p className="text-11 text-muted-foreground" data-testid="sync-line">
              {s.connectionLabel} · {healthLine(s.health)} · {everyLabel(s.scheduleEvery)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {s.profile.updateAvailable && !s.profile.update && <Button size="sm" variant="ghost" onClick={() => void updateProfile()}>Newer setup available</Button>}
            <Button icon={<RefreshCw className={cn(status === "syncing" && "animate-spin")} />} onClick={doSync} disabled={status === "syncing"} loading={sync.isPending} trailing={<Kbd>R</Kbd>} data-testid="sync-now">
              {status === "syncing" ? COPY.updating : dim ? "Try again" : COPY.updateNow}
            </Button>
            <Menu open={menu} onClose={() => setMenu(false)} align="end"
              items={[
                { key: "pause", label: paused ? "Resume" : "Pause", onSelect: () => patch.mutate({ id: s.id, paused: !paused }) },
                { key: "full", label: COPY.updateFromStart, onSelect: () => sync.mutate({ id: s.id, full: true }) },
                { key: "edit", label: COPY.editSource, onSelect: () => setTab("fields") },
                { key: "export", label: COPY.exportSource, onSelect: () => window.open(api.exportProfileUrl(s.profile.id), "_blank") },
                { key: "reconnect", label: "Sign in again", onSelect: () => connect.start(), disabled: !dim || !!me.data?.user?.isSample },
                { key: "remove", label: "Remove", tone: "destructive", onSelect: () => setConfirmRemove(true) },
              ]}
              anchor={<Button aria-label="More actions" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}><MoreHorizontal className="size-4" /></Button>}
            />
          </div>
        </header>
        {s.profile.update && (
          <section className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3" data-testid="update-available">
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-13 font-medium">Update available</p>
              <Button size="sm" onClick={() => void updateProfile()} data-testid="take-update">Use the new setup</Button>
            </div>
            <ul className="flex flex-col gap-1 text-13 text-muted-foreground">
              {s.profile.update.changes.map((c) => <li key={c}>{c}</li>)}
            </ul>
            <p className="text-11 text-muted-foreground">
              {s.profile.update.edited ? "You changed how this source reads, so Searchable kept yours. The new setup replaces your changes for this source." : "It reads everything again from the tool, so Searchable waits for you."}
            </p>
          </section>
        )}

        {status === "awaiting_grant" && (
          <SourceProblem error={null} status={status} name={platformName(s.platform)} sample={me.data?.user?.isSample} />
        )}

        {s.refetchPending && status !== "awaiting_grant" && (
          <div role="status" className="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-13" data-testid="refetch-note">
            <RotateCcw className={cn("size-4 shrink-0 text-muted-foreground", status === "syncing" && "animate-spin")} />
            <span className="min-w-0 flex-1">
              {status === "syncing" ? `Reading all ${fmtNum(s.health.itemCount)} items again with the new settings.`
                : paused ? `Settings changed. All ${fmtNum(s.health.itemCount)} items are read again when you resume.`
                : `Settings changed. The next update reads all ${fmtNum(s.health.itemCount)} items again.`}
            </span>
            {status !== "syncing" && !paused && <Button size="sm" onClick={doSync}>{COPY.updateNow}</Button>}
          </div>
        )}

        {isProblem(status) && (
          <SourceProblem error={s.health.lastError} status={status} name={platformName(s.platform)} onRetry={doSync} nextAt={s.health.nextRunAt} sample={me.data?.user?.isSample} />
        )}

        {errCount > 0 && tab !== "errors" && (
          <div role="status" data-testid="unreadable-note" className="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-13">
            <AlertTriangle className="size-4 shrink-0 text-warning-text" />
            <span className="min-w-0 flex-1">{fmtNum(errCount)} {errCount === 1 ? "item" : "items"} could not be read. Searchable skipped {errCount === 1 ? "it" : "them"} and kept going.</span>
            <Button size="sm" onClick={() => setTab("errors")}>See why</Button>
          </div>
        )}

        <div className={cn("flex flex-col gap-5 transition-opacity", dim && "pointer-events-none opacity-40")} aria-disabled={dim || undefined}>
          <div className="border-b border-border pb-1">
            <Tabs value={tab} onChange={setTab} options={[
              { key: "overview", label: "Overview" }, { key: "fields", label: "What it keeps" }, { key: "runs", label: "History", count: runs.data?.length },
              { key: "errors", label: "Errors", count: errCount },
            ]} />
          </div>
          {tab === "overview" && <Overview s={s} runs={runs.data} siblings={siblings} />}
          {tab === "fields" && <Fields s={s} />}
          {tab === "runs" && <Runs runs={runs.data} loading={runs.isPending} onRetry={doSync} />}
          {tab === "errors" && <Errors id={s.id} errors={errors.data} loading={errors.isPending} />}
        </div>
      </div>

      <Dialog open={confirmRemove} onClose={() => setConfirmRemove(false)} title={`Remove ${sourceLabel(s)}?`} size="sm">
        <div className="flex flex-col gap-4 p-4">
          <p className="text-13 text-muted-foreground">{fmtNum(s.health.itemCount)} items leave Searchable. The account stays connected in One. Remove it there to end access.</p>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirmRemove(false)}>Keep it</Button>
            <Button variant="destructive" onClick={() => void remove()}>Remove</Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function Overview({ s, runs, siblings }: { s: ApiSource; runs: ApiRun[] | undefined; siblings: ApiSource[] }) {
  const h = s.health;
  const tiles = [
    { label: "Items found", value: fmtNum(h.itemCount), testid: "tile-items" },
    { label: "Added 24h", value: fmtNum(h.added24h) },
    { label: "Updated 24h", value: fmtNum(h.updated24h) },
    { label: "Failed 24h", value: fmtNum(h.failed24h), bad: h.failed24h > 0 },
  ];
  const recent = (runs ?? []).slice(0, 5);
  const backfill = typeof s.settings.backfill === "string" ? s.settings.backfill : null;
  const progress = h.progress;
  // A first run on a small source can finish before this screen opens: keep its card up for two minutes, done.
  const first = runs?.[0]?.trigger === "first" ? runs[0] : undefined;
  const firstDone = !(progress && (h.status === "syncing" || h.status === "new")) && !!first && first.outcome !== "running" && Date.now() - Date.parse(first.finishedAt) < 120_000;
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="flex flex-col gap-5">
        {((progress && (h.status === "syncing" || h.status === "new")) || firstDone) && (
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3.5" data-testid="first-run">
            <div className="flex items-center justify-between text-13">
              <span className="flex items-center gap-2 font-medium"><HealthDot status={firstDone ? h.status : "syncing"} />{firstDone ? "First update done" : progress?.waiting ? "Waiting its turn" : h.status === "new" ? "First update" : COPY.updating}</span>
              <span className="tnum text-xs text-muted-foreground">{firstDone ? `${fmtNum(first!.upserted)} indexed` : healthLine(h)}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary transition-[width] duration-500 ease-out-quart" style={{ width: `${firstDone ? 100 : progress?.estimate ? Math.min(100, (progress.done / progress.estimate) * 100) : 30}%` }} />
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {tiles.map((t) => (
            <div key={t.label} className="flex h-16 flex-col justify-center gap-0.5 rounded-xl border border-border bg-card px-3.5" data-testid={t.testid}>
              <span className="text-11 text-muted-foreground">{t.label}</span>
              <span className={cn("tnum text-xl font-semibold tracking-tight", t.bad && "text-destructive-text")}>{t.value}</span>
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-2" data-testid="recent-updates">
          <p className="label-caps">Recent updates</p>
          {recent.length === 0 ? <p className="text-xs text-muted-foreground">No updates yet.</p> : (
            <ul className="overflow-hidden rounded-xl border border-border bg-card text-xs">
              {recent.map((r) => (
                <li key={r.runId} className="flex min-h-9 items-center gap-3 border-b border-border px-3 py-1.5 last:border-b-0">
                  <span className={cn("size-1.5 shrink-0 rounded-full", r.outcome === "ok" ? "bg-success-text" : r.outcome === "running" ? "bg-accent pulse-dot" : r.outcome === "rate_limited" || r.outcome === "partial" ? "bg-warning-text" : "bg-destructive-text")} aria-hidden />
                  <span className="tnum w-24 shrink-0 text-muted-foreground">{fmtAgo(r.finishedAt)}</span>
                  <span className="min-w-0 flex-1 truncate">{runWords(r)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {siblings.length > 1 && (
          <div className="flex flex-col gap-2">
            <p className="label-caps">{COPY.whatToSearch} on this account</p>
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              {siblings.map((x) => (
                <Link key={x.id} to={`/sources/${x.id}`} className={cn("flex h-10 items-center gap-3 border-b border-border px-3 text-13 last:border-b-0 hover:bg-card-hover", x.id === s.id && "bg-muted")}>
                  <HealthDot status={x.health.status} />
                  <span className="min-w-0 flex-1 truncate font-medium">{x.profile.title}</span>
                  <span className="text-11 text-muted-foreground">{STATUS_WORD[x.health.status]}</span>
                  <span className="text-11 text-muted-foreground">{fmtAgo(x.health.lastSuccessAt)}</span>
                  <span className="tnum w-12 text-right">{fmtNum(x.health.itemCount)}</span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
      <aside className="flex flex-col gap-3 rounded-xl border border-border bg-faint p-4 text-xs xl:self-start" aria-label="Details">
        <p className="label-caps">Details</p>
        <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2.5">
          <Detail k="Account" v={s.connectionLabel} />
          <Detail k="Reads from" v={s.mode === "fixture" ? "The sample" : COPY.yourAccess} />
          <Detail k="Type" v={KIND_LABEL[s.profile.kind]} />
          <Detail k="Set up by" v={s.profile.origin === "builtin" ? "Searchable" : s.profile.origin === "user" ? "You" : "Imported"} />
          <Detail k="Updates" v={<ScheduleSelect s={s} />} />
          {Object.entries(s.settingsSpec).filter(([, spec]) => spec.type === "choice").map(([k, spec]) => {
            const opt = spec.type === "choice" ? spec.options.find((o) => o.value === s.settings[k]) : undefined;
            return <Detail key={k} k={spec.label} v={opt?.label ?? String(s.settings[k] ?? "")} />;
          })}
          {backfill && <Detail k="How far back" v={backfill === "all" ? "Everything" : backfill === "30d" ? "30 days" : backfill === "365d" ? "1 year" : backfill} />}
          <Detail k="Next update" v={s.health.nextRunAt ? new Date(s.health.nextRunAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "not scheduled"} />
        </dl>
        <details className="group border-t border-border pt-3" data-copy="advanced" data-testid="source-advanced">
          <summary className="cursor-pointer select-none text-muted-foreground hover:text-foreground">Advanced</summary>
          <dl className="mt-2.5 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2.5">
            <Detail k="Profile" v={<span className="font-mono text-11">{s.profile.slug} v{s.profile.version}</span>} />
            <Detail k="Verified" v={<Badge tone={s.profile.verified === "real" ? "success" : "outline"}>{s.profile.verified === "real" ? "Real grant" : s.profile.verified === "fixture" ? "Fixture-verified" : "Not verified"}</Badge>} />
          </dl>
          <ActionsUsed s={s} />
        </details>
      </aside>
    </div>
  );
}

function ActionsUsed({ s }: { s: ApiSource }) {
  const profiles = useProfiles();
  const p = profiles.data?.find((x) => x.id === s.profile.id)?.json;
  const fallback = p ? [p.list.actionId, ...(p.partitions ? [p.partitions.actionId] : []), ...(p.hydrate ? [p.hydrate.request.actionId] : [])] : [];
  const rows = s.actions?.length ? s.actions : fallback.map((actionId) => ({ actionId, method: null as string | null, path: null as string | null }));
  // The truth from the methods: a Read only grant covers GET; anything else needs the
  // action named in a Custom ask, even when it only reads (a search or a query).
  const known = rows.filter((r) => r.method);
  const nonGet = known.filter((r) => r.method !== "GET");
  const footer = rows.length === 0 ? null
    : known.length < rows.length ? "Method not recorded for some actions."
    : nonGet.length === 0 ? "All GET, read only."
    // copy-ok: shown only in the Advanced disclosure, for whoever maintains the Connect app
    : `${nonGet.length} of ${rows.length} use ${[...new Set(nonGet.map((r) => r.method))].join(", ")} to read. A Read only grant covers GET only, so these must be in the Connect app's ask by name.`;
  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-3" data-copy="advanced">
      <p className="text-muted-foreground">Actions used</p>
      {rows.length === 0 ? <Skeleton className="h-4 w-full" /> : rows.map((a) => (
        <span key={a.actionId} className="flex min-w-0 items-baseline gap-1.5 font-mono text-11" title={a.path ?? undefined}>
          {a.method && <span className={cn("shrink-0 font-semibold", a.method === "GET" ? "text-muted-foreground" : "text-foreground")}>{a.method}</span>}
          <span className="break-all">{a.actionId}</span>
        </span>
      ))}
      {footer && <p className="text-11 text-muted-foreground">{footer}</p>}
    </div>
  );
}

/** "Attio" + "Attio companies" -> "companies": a model title that already names the tool. */
export function modelLabel(name: string, title: string): string {
  const t = title.trim();
  return t.toLowerCase().startsWith(`${name.toLowerCase()} `) ? t.slice(name.length + 1) : t;
}
const sourceLabel = (s: ApiSource) => `${s.name} ${modelLabel(s.name, s.profile.title)}`.trim();

const Detail = ({ k, v }: { k: string; v: React.ReactNode }) => (<><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 truncate">{v}</dd></>);

function Fields({ s }: { s: ApiSource }) {
  const profiles = useProfiles();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const ap = profiles.data?.find((x) => x.id === s.profile.id);
  const rows = useMemo(() => (ap?.json ? profileToRows(ap.json) : []), [ap]);
  if (profiles.isError) return <LoadError what="The fields" error={profiles.error} onRetry={() => void profiles.refetch()} />;
  if (!ap) return <Skeleton className="h-64 w-full rounded-xl" />;
  const reindex = async () => {
    if (!ap.json) return;
    setBusy(true);
    try {
      const r = await api.putProfile(ap.id, ap.json, "Edited in source detail");
      await qc.invalidateQueries({ queryKey: keys.profiles });
      toast({ title: r.effect === "remap" ? `Rereading ${fmtNum(r.affectedItems)} items` : r.effect === "refetch" ? "Reading everything again" : "Saved", detail: r.effect === "remap" ? "From what Searchable already has. Nothing new is fetched." : undefined });
      setConfirm(false);
    } catch (e) { errorToast("Not saved", e); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">How each {s.name} record becomes a search result. {s.profile.origin === "builtin" ? "Editing a built-in makes it yours." : ""}</p>
        <div className="flex gap-1.5">
          <Button size="sm" variant="ghost" icon={<Download />} onClick={() => window.open(api.exportProfileUrl(ap.id), "_blank")}>Export</Button>
          <Button size="sm" onClick={() => setConfirm(true)} data-testid="edit-fields">Edit</Button>
        </div>
      </div>
      <div className="overflow-hidden rounded-xl border border-border bg-card" role="table" aria-label="Field map">
        <div role="row" className="grid h-8 grid-cols-[180px_minmax(0,1fr)] items-center gap-3 border-b border-border bg-faint px-3 text-11 font-medium text-muted-foreground">
          <span>Search field</span><span>From</span>
        </div>
        {rows.map((r, i) => (
          <div key={i} role="row" className="grid h-10 grid-cols-[180px_minmax(0,1fr)] items-center gap-3 border-b border-border px-3 last:border-b-0">
            <span className="truncate text-13">{r.target}</span>
            <span className="truncate font-mono text-xs text-muted-foreground" title={r.expr}>{r.expr}</span>
          </div>
        ))}
      </div>
      <p className="font-mono text-11 text-muted-foreground">list {ap.json?.list.actionId} · results at {ap.json?.list.resultsPath} · {ap.json?.incremental.strategy}{ap.json?.incremental.strategy === "watermark" ? ` on ${ap.json.incremental.field}` : ""}</p>
      <Dialog open={confirm} onClose={() => setConfirm(false)} title={`Read ${fmtNum(s.health.itemCount)} items again?`} size="sm">
        <div className="flex flex-col gap-4 p-4">
          <p className="text-13 text-muted-foreground">A change to the fields rereads what Searchable already has, so it calls nothing. A change to what is fetched starts over from the first page.</p>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirm(false)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void reindex()}>Read again</Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

const TRIGGER: Record<string, string> = { schedule: "Scheduled", manual: "By you", first: "First update", remap: "Reread", reindex: "Read again", resume: "Resumed" };
function dur(r: ApiRun) {
  const ms = new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime();
  return r.outcome === "running" ? "running" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function Runs({ runs, loading, onRetry }: { runs: ApiRun[] | undefined; loading: boolean; onRetry: () => void }) {
  if (loading) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (!runs?.length) return <p className="text-13 text-muted-foreground">No updates yet.</p>;
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card" role="list" aria-label="History" data-testid="runs">
      {runs.map((r) => {
        const bad = r.outcome !== "ok" && r.outcome !== "running";
        return (
          <div key={r.runId} role="listitem" title={r.error ? explainSourceError(r.error, "this tool").title : undefined}
            className={cn("relative flex h-9 items-center gap-3 border-b border-border pl-4 pr-2 text-xs last:border-b-0 hover:bg-card-hover")}>
            <span aria-hidden className={cn("absolute inset-y-0 left-0 w-[3px]", r.outcome === "ok" ? "bg-success-text" : r.outcome === "running" ? "bg-accent pulse-dot" : r.outcome === "rate_limited" || r.outcome === "partial" ? "bg-warning-text" : "bg-destructive-text")} />
            <span className="tnum w-[64px] shrink-0 font-mono text-11 text-muted-foreground">{fmtClock(r.startedAt)}</span>
            <span className="w-[84px] shrink-0 truncate">{TRIGGER[r.trigger] ?? r.trigger}</span>
            <span className={cn("min-w-0 flex-1 truncate", bad ? "text-warning-text" : "text-muted-foreground")}>
              {r.outcome === "running" ? `Updating, ${fmtNum(r.fetched)} read` : bad ? (r.error ? explainSourceError(r.error, "this tool").title : OUTCOME[r.outcome] ?? "Did not finish") : `+${fmtNum(r.upserted)} new, ${fmtNum(r.unchanged)} unchanged, ${fmtNum(r.tombstoned)} removed, 0 failed`}
            </span>
            <span className="tnum w-[60px] shrink-0 text-right text-11 text-muted-foreground">{r.calls} {r.calls === 1 ? "call" : "calls"}</span>
            <span className="tnum w-[56px] shrink-0 text-right text-11 text-muted-foreground">{dur(r)}</span>
            <span className="w-6 shrink-0">
              {bad && <button type="button" aria-label="Retry" onClick={onRetry} className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><RotateCcw className="size-3.5" /></button>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

const OUTCOME: Record<string, string> = { failed: "Did not finish", partial: "Read part of it", rate_limited: "Slowed down, trying again", auth_needed: "Needs sign-in", grant_blocked: "No access", cancelled: "Stopped" };
const BUCKET: Record<string, string> = { blocked_by_grant: "No access", rate_limited: "Slowed down", reconnect_required: "Sign-in", unauthorized: "Sign-in", invalid_profile: "Setup", upstream_error: "The tool", not_found: "Removed" };
function Errors({ id, errors, loading }: { id: string; errors: ApiItemError[] | undefined; loading: boolean }) {
  const [bucket, setBucket] = useState<string | null>(null);
  const qc = useQueryClient();
  if (loading) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (!errors?.length) return <p className="rounded-xl border border-dashed border-border-strong p-6 text-center text-13 text-muted-foreground">No errors. Everything in the last update made it into Searchable.</p>;
  const counts = new Map<string, number>();
  for (const e of errors) counts.set(BUCKET[e.code] ?? "Other", (counts.get(BUCKET[e.code] ?? "Other") ?? 0) + 1);
  const shown = errors.filter((e) => !bucket || (BUCKET[e.code] ?? "Other") === bucket);
  const retry = async (ids?: string[]) => {
    try { const r = await api.retryErrors(id, ids); toast({ title: `Trying ${r.queued} again` }); void qc.invalidateQueries({ queryKey: keys.errors(id) }); }
    catch (e) { errorToast("Could not retry", e); }
  };
  return (
    <div className="flex flex-col gap-3" data-testid="errors">
      <div className="flex flex-wrap items-center gap-1.5">
        {[...counts.entries()].map(([b, n]) => (
          <button key={b} type="button" onClick={() => setBucket((x) => (x === b ? null : b))} aria-pressed={bucket === b}
            className={cn("inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors", bucket === b ? "border-foreground/40 bg-muted" : "border-border bg-card hover:border-border-strong")}>
            {b}<span className="tnum text-muted-foreground">{n}</span>
          </button>
        ))}
        <Button size="sm" variant="ghost" className="ml-auto" icon={<RotateCcw />} onClick={() => void retry()}>Retry all</Button>
      </div>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {shown.map((e) => (
          <div key={e.externalId} className="flex items-start gap-3 border-b border-border px-3 py-2.5 last:border-b-0">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning-text" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <p className="text-13">{explainSourceError({ code: e.code as SourceError["code"], message: e.message, at: e.lastAt }, "this item").title}</p>
              <p className="text-11 text-muted-foreground">{e.attempts} {e.attempts === 1 ? "try" : "tries"} · {fmtAgo(e.lastAt)}</p>
              <ErrorDetails technical={`${e.message} (${e.code}, ${e.stage}, ${e.externalId})`} />
            </div>
            <Button size="sm" onClick={() => void retry([e.externalId])}>Retry</Button>
          </div>
        ))}
      </div>
    </div>
  );
}

const EVERY = [
  { value: "5m", label: "Every 5 min" }, { value: "15m", label: "Every 15 min" }, { value: "30m", label: "Every 30 min" },
  { value: "1h", label: "Hourly" }, { value: "6h", label: "Every 6 hours" }, { value: "1d", label: "Daily" }, { value: "7d", label: "Weekly" },
];

/** How often this source refreshes; saved at once (PATCH /sources/:id scheduleEvery). */
function ScheduleSelect({ s }: { s: ApiSource }) {
  const qc = useQueryClient();
  const known = EVERY.some((o) => o.value === s.scheduleEvery);
  const options = known ? EVERY : [{ value: s.scheduleEvery, label: everyLabel(s.scheduleEvery) }, ...EVERY];
  const change = async (v: string) => {
    if (v === s.scheduleEvery) return;
    try {
      await api.patchSource(s.id, { scheduleEvery: v });
      await qc.invalidateQueries({ queryKey: keys.source(s.id) });
      await qc.invalidateQueries({ queryKey: keys.sources });
      toast({ title: `Updates ${everyLabel(v)}` });
    } catch (e) { errorToast("Could not change how often it updates", e); }
  };
  return <Select label="How often it updates" value={s.scheduleEvery} options={options} onChange={(v) => void change(v)} className="h-7 w-[150px] text-xs" />;
}

/** One update in words: "Added 24 new items", "Nothing new", "Slowed down by the tool, finishes later". */
function runWords(r: ApiRun): string {
  if (r.outcome === "running") return "Updating now";
  const added = r.upserted > 0 ? `${fmtNum(r.upserted)} new or changed` : "Nothing new";
  const gone = r.tombstoned > 0 ? `, ${fmtNum(r.tombstoned)} removed` : "";
  if (r.outcome === "ok") return `${added}${gone}`;
  if (r.outcome === "rate_limited") return `${added}${gone}. Slowed down by the tool, the rest comes next time`;
  if (r.outcome === "partial") return `${added}${gone}. Some items did not come through`;
  return "Did not finish. See Errors";
}
