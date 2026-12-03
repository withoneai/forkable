// Set up Sign in with One (local mode). The usual path: "Create my Connect
// app" runs `one connect create` on one.connect.ts, you approve it in the
// browser, then paste the two values the approval page showed you. The
// fallback, for an app made in the One dashboard: the steps on the left, all
// four values on the right. Write-only either way: a saved value never comes
// back to this page, only that it is saved, where, and its last four. What
// you type is cleared from the page the moment it is saved.

import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Check, ChevronRight, Copy, ExternalLink, Lock, Shield, Sparkles } from "lucide-react";
import { CONNECT_FIELDS, ONE_DASHBOARD_URL, checkConnectField, type ConnectFieldName, type ConnectFieldSpec, type ConnectFieldStatus, type ConnectSetupResponse } from "@remail/core/connect-setup";
import { api, ApiError } from "@/lib/api";
import { keys } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/Logo";
import { Badge } from "@/components/ui/Badge";
import { Button, Spinner } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { Input } from "@/components/ui/Input";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadError } from "@/components/ui/EmptyState";

const setupKey = ["setup", "connect"] as const;
type Draft = Partial<Record<ConnectFieldName, string>>;
/** The secrets step: the two values the approval page showed once. */
const SECRET_FIELDS: ConnectFieldSpec[] = CONNECT_FIELDS.filter((f) => f.name === "ONE_CLIENT_SECRET" || f.name === "ONE_CONNECT_KEY").map((f) => ({
  ...f,
  where: f.name === "ONE_CLIENT_SECRET" ? "On the approval page, under Client secret. Starts with one_secret_." : "On the approval page, under Connect key. Starts with sk_live_.",
}));
const isRunning = (s?: ConnectSetupResponse) => s?.create?.phase === "checking" || s?.create?.phase === "waiting";

export function ConnectSetup() {
  const q = useQuery({ queryKey: setupKey, queryFn: api.connectSetup, refetchInterval: (query) => (isRunning(query.state.data) ? 1500 : false) });
  const qc = useQueryClient();
  const nav = useNavigate();

  const apply = async (next: ConnectSetupResponse) => {
    qc.setQueryData(setupKey, next);
    await qc.invalidateQueries({ queryKey: keys.me });
  };

  // Tell the user when an approval lands while they wait.
  const s = q.data;
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const c = s?.create;
    if (!c?.finishedAt || seen.current === c.finishedAt) return;
    const first = seen.current === null;
    seen.current = c.finishedAt;
    if (first) return;
    void qc.invalidateQueries({ queryKey: keys.me });
    if (c.phase === "done") toast({ title: c.outcome === "created" ? "Your Connect app is made" : "Your Connect app is up to date", detail: c.outcome === "created" ? "Paste the two values the approval page showed you" : undefined });
  }, [s?.create, qc]);

  const [dashboardOpen, setDashboardOpen] = useState<boolean | null>(null);
  const showDashboard = dashboardOpen ?? s?.source === "store";

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <Logo size={16} />
        <span className="text-13 font-semibold tracking-tight">Remail</span>
      </header>
      <main className="flex min-h-0 flex-1 justify-center overflow-y-auto px-5 py-8">
        <div className="slide-up flex w-full max-w-[57.5rem] flex-col gap-6">
          <div className="flex flex-col gap-2">
            <Link to="/start" className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3" /> Back</Link>
            <h1 className="text-xl font-semibold tracking-tight">Set up Sign in with One</h1>
            <p className="max-w-[38.75rem] text-13 text-muted-foreground">
              Remail signs people in with your own Connect app. One click makes it from one.connect.ts and you approve it in the browser. Its two secrets go to your macOS Keychain, never to a file in this repo, and this page never shows them again.
            </p>
          </div>

          {q.isError && <LoadError what="the setup page" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card" />}
          {!s && !q.isError && <Skeleton className="h-72 w-full rounded-lg" />}
          {s && !s.available && (
            <p className="rounded-lg border border-border bg-card p-4 text-13 text-muted-foreground">This page works when Remail runs on your own computer. A hosted Remail gets these values from its host.</p>
          )}
          {s?.available && (
            <>
              <Status s={s} onOpen={() => nav("/start")} />
              {s.shadowed && (
                <p className="rounded-lg border border-border bg-card px-4 py-3 text-xs text-muted-foreground" data-testid="setup-shadowed">
                  Remail uses the app named in <span className="font-mono text-foreground">.env</span>. A different app saved here earlier (client ID ending <span className="font-mono text-foreground">{s.shadowed.hint}</span>) is not used. To use that one, remove <span className="font-mono text-foreground">ONE_CLIENT_ID</span> from .env.
                </p>
              )}
              {!s.configured && <CreateFlow s={s} onApply={apply} />}
              <div className="flex flex-col gap-4">
                <button
                  type="button"
                  className="flex w-fit items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                  aria-expanded={showDashboard}
                  onClick={() => setDashboardOpen(!showDashboard)}
                  data-testid="dashboard-toggle"
                >
                  <ChevronRight className={cn("size-3 transition-transform duration-100", showDashboard && "rotate-90")} />
                  {s.configured ? "All four values" : "Made your app in the dashboard instead?"}
                </button>
                {showDashboard && (
                  <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
                    <Steps redirectUri={s.redirectUri} />
                    <ValuesForm s={s} fields={CONNECT_FIELDS} onApply={apply} testId="form-all" />
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

/** Not configured yet: make the app, wait for approval, then paste its two secrets. */
function CreateFlow({ s, onApply }: { s: ConnectSetupResponse; onApply: (next: ConnectSetupResponse) => Promise<void> }) {
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [params, setParams] = useSearchParams();
  const c = s.create;

  const start = async () => {
    setStarting(true);
    try {
      await onApply(await api.createConnectApp());
    } catch (e) {
      toast({ title: "Could not start", detail: (e as Error).message, tone: "destructive" });
    } finally {
      setStarting(false);
    }
  };
  // "Create it" on the sign-in screen lands here with ?create=1: start right
  // away, once, so the next thing the person sees is the approval page button.
  const auto = useRef(false);
  useEffect(() => {
    if (auto.current || params.get("create") !== "1") return;
    auto.current = true;
    setParams((p) => { p.delete("create"); return p; }, { replace: true });
    if (!isRunning(s) && !s.needsSecrets) void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const cancel = async () => {
    setCancelling(true);
    try {
      await onApply(await api.cancelConnectApp());
    } finally {
      setCancelling(false);
    }
  };

  if (c.phase === "checking" || c.phase === "waiting") {
    return (
      <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4" data-testid="create-waiting">
        <p className="text-13 font-semibold">Approve Remail's Connect app</p>
        {c.link ? (
          <>
            <p className="text-xs leading-relaxed text-muted-foreground">
              The approval page shows the app as your users will see it. Approve it there. A new app's client secret and Connect key appear on that page once, so keep it open until you have pasted them here.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" icon={<ExternalLink />} onClick={() => window.open(c.link!, "_blank", "noopener")} data-testid="open-approval">Open the approval page</Button>
              <Button variant="ghost" loading={cancelling} onClick={() => void cancel()}>Cancel</Button>
            </div>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">Checking the One CLI and reading one.connect.ts.</p>
        )}
        <p className="flex items-center gap-2 text-11 text-muted-foreground">
          <Spinner /> {c.link ? "Waiting for your approval. This page moves on by itself." : "Getting the approval page ready."}
        </p>
      </section>
    );
  }

  if (s.needsSecrets) {
    return (
      <section className="flex flex-col gap-3" data-testid="create-secrets">
        <div className="flex flex-col gap-1">
          <p className="text-13 font-semibold">Paste the two values from the approval page</p>
          <p className="text-xs text-muted-foreground">
            For the Connect app with client ID <span className="font-mono text-foreground" data-testid="client-id">{s.clientId}</span>. The approval page showed them once. Lost them? Open the app in the One dashboard and make new ones.
          </p>
        </div>
        <ValuesForm s={s} fields={SECRET_FIELDS.filter((f) => s.missing.includes(f.name))} onApply={onApply} forceOpen testId="form-secrets" />
      </section>
    );
  }

  const err = c.phase === "failed" ? c.error : null;
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4" data-testid="create-start">
      <div className="flex flex-col gap-1">
        <p className="text-13 font-semibold">Make your Connect app</p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Remail makes it from one.connect.ts, asking for exactly what its code calls. You approve it in the browser, then paste the two values it shows you here. Same as <span className="font-mono text-foreground">pnpm connect</span> in a terminal.
        </p>
      </div>
      {err && (
        <div className="flex flex-col gap-1.5 rounded-md border border-border bg-faint px-3 py-2 text-xs" role="alert" data-testid="create-error">
          <span className="text-destructive-text">{err.message}</span>
          {(err.code === "cli_missing" || err.code === "not_logged_in") && <code className="font-mono text-11 text-foreground">pnpm connect</code>}
          {err.code === "node_upgrade" && err.upgrade && <code className="font-mono text-11 text-foreground">{err.upgrade}</code>}
        </div>
      )}
      <div>
        <Button variant="primary" icon={<Sparkles />} loading={starting} onClick={() => void start()} data-testid="create-app">{err ? "Try again" : "Create my Connect app"}</Button>
      </div>
    </section>
  );
}

/** Write-only fields with Save. `forceOpen` shows empty inputs even for a field the store holds (the secrets step). */
function ValuesForm({ s, fields, onApply, forceOpen, testId }: { s: ConnectSetupResponse; fields: ConnectFieldSpec[]; onApply: (next: ConnectSetupResponse) => Promise<void>; forceOpen?: boolean; testId: string }) {
  const [draft, setDraft] = useState<Draft>({});
  const [editing, setEditing] = useState<Set<ConnectFieldName>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<ConnectFieldName | null>(null);

  const typed = Object.entries(draft).filter(([, v]) => v?.trim()) as [ConnectFieldName, string][];
  const invalid = typed.some(([n, v]) => !checkConnectField(n, v).ok);

  const save = async () => {
    setSaving(true);
    setErrors({});
    try {
      const next = await api.saveConnectSetup(Object.fromEntries(typed));
      // Gone from the page the moment the server has it.
      setDraft({});
      setEditing(new Set());
      await onApply(next);
      toast({ title: next.configured ? "Saved. Sign in with One is on" : "Saved", detail: next.storage === "keychain" ? "In your macOS Keychain" : "In a file only you can read" });
    } catch (e) {
      const fields = e instanceof ApiError ? (e.data as { fields?: Record<string, string> } | null)?.fields : undefined;
      if (fields) setErrors(fields);
      else toast({ title: "Did not save", detail: (e as Error).message, tone: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (name: ConnectFieldName) => {
    setRemoving(name);
    try {
      await onApply(await api.removeConnectSetup(name));
    } catch (e) {
      toast({ title: "Could not remove it", detail: (e as Error).message, tone: "destructive" });
    } finally {
      setRemoving(null);
    }
  };

  return (
    <form
      className="flex flex-col self-start rounded-lg border border-border bg-card"
      autoComplete="off"
      data-testid={testId}
      onSubmit={(e) => { e.preventDefault(); if (typed.length && !invalid) void save(); }}
    >
      {fields.map((f) => {
        const st = s.fields.find((x) => x.name === f.name)!;
        const status = forceOpen ? { ...st, saved: false } : st;
        const open = !status.saved || editing.has(f.name);
        return (
          <FieldRow
            key={f.name}
            spec={f}
            status={status}
            open={open}
            value={draft[f.name] ?? ""}
            error={errors[f.name] ?? null}
            removing={removing === f.name}
            onChange={(v) => { setDraft((d) => ({ ...d, [f.name]: v })); setErrors((e) => { const { [f.name]: _, ...rest } = e; return rest; }); }}
            onReplace={() => setEditing((x) => new Set(x).add(f.name))}
            onKeep={() => { setEditing((x) => { const n = new Set(x); n.delete(f.name); return n; }); setDraft((d) => ({ ...d, [f.name]: "" })); }}
            onRemove={() => void remove(f.name)}
          />
        );
      })}
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <span className="flex items-center gap-1.5 text-11 text-muted-foreground">
          <Lock className="size-3" />
          {s.storage === "keychain" ? "Saved to your macOS Keychain" : "Saved to a file only you can read"}
        </span>
        <Button type="submit" variant="primary" loading={saving} disabled={!typed.length || invalid}>Save</Button>
      </div>
    </form>
  );
}

function Status({ s, onOpen }: { s: ConnectSetupResponse; onOpen: () => void }) {
  const labels = s.missing.map((n) => CONNECT_FIELDS.find((f) => f.name === n)!.label.toLowerCase());
  if (s.configured) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-3" data-testid="setup-status">
        <span className="flex size-6 items-center justify-center rounded-full bg-success-text/12 text-success-text"><Check className="size-3.5 stroke-[2.5]" /></span>
        <span className="flex-1 text-13">
          <span className="font-medium">Sign in with One is on.</span>{" "}
          <span className="text-muted-foreground">
            Remail uses the app with client ID <span className="font-mono">{s.clientId}</span>{s.source === "env" ? ", named in .env" : ""}.
          </span>
        </span>
        <Button variant="primary" trailing={<ArrowRight className="size-3.5" />} onClick={onOpen}>Sign in</Button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-3" data-testid="setup-status">
      <span className="flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground"><Shield className="size-3.5" /></span>
      <span className="flex-1 text-13">
        <span className="font-medium">Sign in with One is off.</span> <span className="text-muted-foreground">Still needed: {labels.join(", ")}.</span>
      </span>
    </div>
  );
}

function Steps({ redirectUri }: { redirectUri: string }) {
  return (
    <ol className="flex flex-col gap-5" aria-label="Steps in the One dashboard">
      <Step n={1} title="Open your Connect app">
        <p>In the One dashboard, open <span className="text-foreground">Developers, Connect</span> and pick the app, or make one with <span className="text-foreground">New app</span>.</p>
        <div><Button size="sm" icon={<ExternalLink />} onClick={() => window.open(ONE_DASHBOARD_URL, "_blank", "noopener")}>Open the One dashboard</Button></div>
      </Step>
      <Step n={2} title="Add this return address">
        <p>Paste it under <span className="text-foreground">Where users return</span>, exactly as written.</p>
        <CopyValue value={redirectUri} />
      </Step>
      <Step n={3} title="Copy the three values and save">
        <p>Under <span className="text-foreground">Credentials</span>, copy the client ID and the client secret, then <span className="text-foreground">Connect keys, Create key</span> on Production. The secret and the key are shown once.</p>
        <p>Paste them here and save. Sign in with One turns on right away.</p>
      </Step>
    </ol>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="tnum flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-card text-11 font-semibold text-muted-foreground">{n}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5">
        <p className="text-13 font-semibold">{title}</p>
        <div className="flex flex-col gap-2 text-xs leading-relaxed text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-h-8 items-center gap-2 rounded-md border border-border bg-faint py-1 pl-2.5 pr-1">
      {/* One line, never broken: it has to match character for character, so it scrolls instead of wrapping. */}
      <span className="scrollbar-none min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-11 text-foreground" data-testid="redirect-uri">{value}</span>
      <IconButton size="sm" label={copied ? "Copied" : "Copy the return address"} onClick={() => {
        void navigator.clipboard.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
      }}>{copied ? <Check /> : <Copy />}</IconButton>
    </div>
  );
}

function FieldRow({ spec, status, open, value, error, removing, onChange, onReplace, onKeep, onRemove }: {
  spec: ConnectFieldSpec;
  status: ConnectFieldStatus;
  open: boolean;
  value: string;
  error: string | null;
  removing: boolean;
  onChange: (v: string) => void;
  onReplace: () => void;
  onKeep: () => void;
  onRemove: () => void;
}) {
  const id = `f-${spec.name}`;
  const check = value.trim() ? checkConnectField(spec.name, value) : null;
  const message = error ?? (check ? check.message : spec.where);
  const tone = error || (check && !check.ok) ? "text-destructive-text" : check?.ok ? "text-success-text" : "text-muted-foreground";
  return (
    <div className="flex flex-col gap-1.5 border-b border-border px-4 py-3" data-testid={`field-${spec.name}`}>
      <div className="flex items-baseline gap-2">
        <label htmlFor={id} className="text-xs font-medium" title={spec.name}>{spec.label}</label>
        <span className="ml-auto">
          {status.saved && !open ? <Badge tone="success">Saved</Badge> : !spec.required ? <Badge tone="outline">Optional</Badge> : spec.secret ? <Badge>Secret</Badge> : null}
        </span>
      </div>
      {status.saved && !open ? (
        <div className="flex h-8 items-center gap-2 rounded-md border border-border bg-faint pl-2.5 pr-1">
          <Lock className="size-3.5 shrink-0 text-success-text" />
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">••••{status.hint}</span>
          <span className="hidden shrink-0 text-11 text-muted-foreground sm:inline">
            {status.where === "keychain" ? "Keychain" : "Private file"}{status.updatedAt ? ` · ${new Date(status.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : ""}
          </span>
          <Button size="sm" variant="ghost" onClick={onReplace}>Replace</Button>
          <ConfirmButton size="sm" variant="ghost" confirmLabel="Remove it" loading={removing} onConfirm={onRemove}>Remove</ConfirmButton>
        </div>
      ) : (
        <div className="flex items-center gap-1.5">
          <Input
            id={id}
            type={spec.secret ? "password" : "text"}
            mono
            value={value}
            placeholder={spec.placeholder}
            autoComplete={spec.secret ? "new-password" : "off"}
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            aria-invalid={!!error || (check ? !check.ok : undefined)}
            aria-describedby={`${id}-hint`}
            onChange={(e) => onChange(e.target.value)}
          />
          {status.saved && <Button size="sm" variant="ghost" onClick={onKeep}>Keep saved</Button>}
        </div>
      )}
      <p id={`${id}-hint`} className={cn("text-11", tone)} role={error ? "alert" : undefined}>{message}</p>
    </div>
  );
}
