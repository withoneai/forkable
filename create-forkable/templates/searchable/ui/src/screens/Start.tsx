// /start: Sign in with One, or the Acme sample. The split layout: sign in on
// the left, Searchable itself on the right, so the first screen shows the product
// instead of describing it.
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useOneConnect } from "@withone/connect/react";
import { ArrowRight, Building2, CalendarDays, Search as SearchIcon, Sparkles, X } from "lucide-react";
import { api } from "@/lib/api";
import { keys, useMe } from "@/lib/queries";
import { cn, usePrefersReducedMotion } from "@/lib/utils";
import { Logo } from "@/components/Logo";
import { Shape } from "@/components/Shapes";
import { SourceLogo } from "@/components/SourceLogo";
import { Spinner } from "@/components/ui/Button";
import { ServerDown } from "@/components/ServerDown";
import { signInMessage, takeSignInReturn } from "@/lib/signin";
import { errorToast } from "@/lib/errors";

const BUILT_IN = ["gmail", "hubspot", "slack", "notion", "linear", "google-calendar"];

export function Start() {
  const me = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [sampleBusy, setSampleBusy] = useState(false);
  const connect = useOneConnect({ authorizeUrl: "/api/one/authorize" });
  const configured = me.data?.connect.configured ?? false;
  const signedIn = me.data?.signedIn ?? false;

  // What came back from One, said once in plain words above the button (B-01).
  const [ret] = useState(() => takeSignInReturn());
  const [connectErr, setConnectErr] = useState<string | null>(null);
  const note = ret && me.data ? signInMessage(ret, signedIn) : connectErr ? { title: "Sign in did not finish.", detail: "Nothing was shared. Try again when you're ready." }
    : me.data?.connect.notice ? { title: "You were signed out.", detail: me.data.connect.notice } : null;
  useEffect(() => {
    if (connect.status === "connected") void qc.invalidateQueries({ queryKey: keys.me }).then(() => nav("/"));
    if (connect.status === "error") setConnectErr(connect.error?.message ?? "failed"); // copy-ok: kept for the Details only
  }, [connect.status, connect.error, qc, nav]);
  if (me.isError) return <ServerDown />;

  const openSample = async () => {
    setSampleBusy(true);
    try {
      await api.sampleSources();
      await qc.invalidateQueries({ queryKey: keys.me });
      await qc.invalidateQueries({ queryKey: keys.sources });
      nav("/");
    } catch (e) {
      errorToast("Could not open the sample", e);
    } finally {
      setSampleBusy(false);
    }
  };

  return (
    <div className="grid h-full grid-cols-1 bg-background lg:grid-cols-[minmax(440px,5fr)_7fr]">
      <section className="flex min-h-0 flex-col overflow-y-auto px-8 py-6 sm:px-12">
        <div className="flex items-center gap-2"><Logo size={20} /><span className="text-15 font-semibold tracking-tight">Searchable</span></div>
        <div className="mx-auto flex w-full max-w-[380px] flex-1 flex-col justify-center gap-8 py-10">
          <div className="slide-up flex flex-col gap-3">
            <h1 className="text-3xl font-display font-normal tracking-[-0.01em] text-balance">One search box for everything you connect.</h1>
            <p className="text-15 text-muted-foreground text-pretty">Mail, calendars, contacts and deals, docs, issues and chat, in one place you own. Ask a question and the answer links to where every part of it came from.</p>
          </div>

          <div className="flex flex-col gap-3">
            {note && (
              <div role="alert" data-testid="signin-note" className="flex flex-col gap-0.5 rounded-lg border border-warning-text/30 bg-warning-text/[0.07] px-3 py-2.5 text-13">
                <span className="font-medium">{note.title}</span>
                <span className="text-muted-foreground">{note.detail}</span>
              </div>
            )}
            {signedIn && (
              <button type="button" onClick={() => nav("/")} data-testid="open-search"
                className="group flex h-11 items-center gap-2.5 rounded-lg bg-primary px-4 text-primary-foreground transition-colors duration-100 hover:bg-primary-hover active:bg-primary-pressed">
                <SearchIcon className="size-4 stroke-[2]" />
                <span className="text-13 font-medium">Open Searchable</span>
                <ArrowRight className="ml-auto size-3.5 transition-transform duration-100 group-hover:translate-x-0.5" />
              </button>
            )}
            {configured && (
              <button
                type="button"
                onClick={connect.open}
                disabled={connect.status === "connecting"}
                data-testid="sign-in"
                className="group flex h-11 items-center gap-2.5 rounded-lg bg-foreground px-4 text-background shadow-[inset_0_1px_0_rgb(255_255_255/0.12)] transition-[filter,opacity] duration-100 hover:brightness-110 disabled:opacity-45"
              >
                {connect.status === "connecting" ? <Spinner /> : <Logo size={16} />}
                <span className="text-13 font-medium">Sign in with One</span>
                <span className="ml-auto flex items-center gap-1.5 rounded-md bg-background/95 px-1.5 py-1">
                  {BUILT_IN.slice(0, 4).map((p) => <SourceLogo key={p} platform={p} size={14} />)}
                </span>
              </button>
            )}
            {!configured && (
              <p className="text-13 text-muted-foreground" data-testid="signin-not-ready">
                Sign in turns on once this copy of Searchable is set up. Your AI agent can do most of it in a few minutes. Look around the sample in the meantime.
              </p>
            )}
            {configured && <div className="flex items-center gap-3 text-11 text-muted-foreground"><span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" /></div>}
            <button
              type="button"
              onClick={() => void openSample()}
              disabled={sampleBusy}
              data-testid="try-sample"
              className={cn("group flex h-11 items-center gap-2.5 rounded-lg px-4 transition-colors duration-100",
                configured ? "border border-border bg-card hover:border-border-strong hover:bg-card-hover" : "bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-pressed")}
            >
              {sampleBusy ? <Spinner /> : <Building2 className={cn("size-4 stroke-[1.75]", configured ? "text-muted-foreground" : "")} />}
              <span className="text-13 font-medium">Try the Acme sample</span>
              <ArrowRight className={cn("ml-auto size-3.5 transition-transform duration-100 group-hover:translate-x-0.5", configured ? "text-muted-foreground" : "opacity-70")} />
            </button>
            {!configured ? (
              <p className="pt-2 text-11 text-muted-foreground">
                Using your own accounts? <Link to="/setup/connect" className="font-medium text-foreground underline underline-offset-2" data-testid="setup-link">Turn on sign-in</Link>
              </p>
            ) : (
              <p className="text-11 text-muted-foreground">No account needed for the sample. Acme Inc's tools, already indexed.</p>
            )}
          </div>

          <ol className="flex flex-col gap-2.5 border-t border-border pt-6 text-xs">
            {[
              ["Sign in with One", "Pick the tools Searchable may read. Searchable only reads, whatever you allow."],
              ["Let it read", "Each source fills in on its own and stays up to date."],
              ["Search, or ask", "Type it the way you would say it, or ask a question."],
            ].map(([t, d], i) => (
              <li key={t} className="flex items-start gap-3">
                <span className="tnum flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-11 text-muted-foreground">{i + 1}</span>
                <span className="flex flex-col gap-0.5"><span className="font-medium text-foreground">{t}</span><span className="text-muted-foreground">{d}</span></span>
              </li>
            ))}
          </ol>
        </div>
        <p className="text-11 text-muted-foreground">Secured by One. You connect your own accounts and can remove them any time.</p>
      </section>

      <section aria-hidden className="relative hidden min-h-0 overflow-hidden border-l border-border bg-faint lg:block">
        <Shape name="duo" size={150} rotate={-18} className="right-[9%] top-[2%]" />
        <Shape name="ring" size={92} rotate={10} delay={-6} className="left-[46%] top-[4.5%]" />
        <Shape name="ball" size={58} delay={-11} className="left-[14%] top-[7%]" />
        <ProductWindow />
      </section>
    </div>
  );
}

type Row = { platform: string; type: string; title: string; context: string; meta: string };
// "this month" reads as the month by name, the way the box shows it
const THIS_MONTH = new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" });
const ROWS: Row[] = [
  { platform: "hubspot", type: "Deal", title: "Globex renewal 2027", context: "Contract sent · $84,000", meta: "Nov 14" },
  { platform: "gmail", type: "Mail", title: "Priya Shah · Re: Globex renewal terms", context: "(5)", meta: "6h" },
  { platform: "outlook-mail", type: "Mail", title: "Marco Bellini · Globex legal redline, final", context: "", meta: "2d" },
  { platform: "granola", type: "Meeting", title: "Globex contract review", context: "42 min", meta: "Thu" },
  { platform: "slack", type: "Message", title: "Dana in #deals: Globex is basically closed, waiting on signature", context: "", meta: "1d" },
  { platform: "linear", type: "Issue", title: "SSO for Globex rollout", context: "ACME-311 · In Progress", meta: "Mia" },
  { platform: "notion", type: "Doc", title: "Globex account plan", context: "in Accounts", meta: "9d" },
];

function useCycle(n: number, ms: number) {
  const [i, setI] = useState(0);
  const still = usePrefersReducedMotion();
  useEffect(() => { if (still) return; const t = setInterval(() => setI((x) => (x + 1) % n), ms); return () => clearInterval(t); }, [n, ms, still]);
  return i;
}

function Pill({ n, on }: { n: number; on?: boolean }) {
  return <span className={cn("tnum mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-sm px-1 align-[1px] text-10 font-medium", on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>{n}</span>;
}

function ProductWindow() {
  const sel = useCycle(3, 2600);
  const selRow = [0, 2, 3][sel]!;
  return (
    <div className="absolute left-10 top-[19%] w-[min(960px,calc(100%-2.5rem))] overflow-hidden rounded-xl border border-border bg-background shadow-float">
      <div className="flex h-9 items-center gap-1.5 border-b border-border px-3">
        <span className="size-2.5 rounded-full bg-border-strong" /><span className="size-2.5 rounded-full bg-border-strong" /><span className="size-2.5 rounded-full bg-border-strong" />
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="flex min-h-[680px] min-w-0 flex-col xl:border-r xl:border-border">
          <div className="flex h-11 items-center gap-2 border-b border-border px-4">
            <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate text-13">globex renewal this month</span>
          </div>
          {/* the way the app shows a read sentence: the box keeps the words, the chip sits under it */}
          <div className="flex h-9 items-center gap-1.5 border-b border-border px-4 text-11">
            <span className="text-muted-foreground">Understood as</span>
            <span className="inline-flex h-6 items-center gap-1 rounded-md bg-muted pl-1.5 pr-1 font-medium text-foreground"><CalendarDays className="size-3 text-muted-foreground" />{THIS_MONTH}<X className="size-3 text-muted-foreground" /></span>
          </div>
          <div className="flex h-9 items-center gap-1 overflow-hidden border-b border-border px-3 text-xs">
            {[["All", 11], ["Mail", 3], ["Deals", 2], ["Meetings", 2], ["Chat", 2], ["Issues", 1]].map(([l, c], i) => (
              <span key={l} className={cn("inline-flex h-6 items-center gap-1.5 rounded-md px-2 font-medium", i === 0 ? "bg-muted text-foreground" : "text-muted-foreground")}>{l}<span className="tnum text-11 text-muted-foreground">{c}</span></span>
            ))}
          </div>
          <div className="flex flex-col py-1">
            {ROWS.map((r, i) => (
              <div key={r.title} data-demo-row={i === selRow ? "on" : undefined} className={cn("relative flex h-9 items-center gap-2.5 px-3 text-xs transition-colors duration-300", i === selRow && "bg-muted")}>
                {i === selRow && <span className="absolute inset-y-1 left-0 w-[2px] rounded-full bg-accent" />}
                <SourceLogo platform={r.platform} size={16} />
                <span className="w-14 shrink-0 text-11 text-muted-foreground">{r.type}</span>
                <span className="min-w-0 truncate font-medium">{r.title}</span>
                <span className="min-w-0 truncate text-muted-foreground">{r.context}</span>
                <span className="tnum ml-auto shrink-0 text-11 text-muted-foreground">{r.meta}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="hidden flex-col xl:flex">
          <div className="flex h-11 items-center gap-2 border-b border-border px-3 text-13 font-medium"><Sparkles className="size-3.5 text-accent" />Assistant</div>
          <div className="flex flex-col gap-3 p-3 text-xs">
            <p className="self-end rounded-lg bg-muted px-2.5 py-1.5">Where are we with Globex?</p>
            <p className="text-11 text-muted-foreground">Searched 2 ways · read 11 items</p>
            <p className="leading-relaxed">
              Priya Shah is your champion on the $84,000 renewal<Pill n={1} on={sel === 0} />. Globex legal sent the final redline two days ago<Pill n={2} on={sel === 1} />, and on Thursday's call Priya asked for a multi-year discount before signing<Pill n={3} on={sel === 2} />.
            </p>
            <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-2.5">
              <span className="text-11 text-muted-foreground">Try a narrower search</span>
              <span className="flex flex-wrap gap-1 text-11"><span className="rounded-md bg-muted px-1.5 py-0.5">+ With Globex</span><span className="rounded-md bg-muted px-1.5 py-0.5">+ Last 14 days</span></span>
              <span className="flex items-center justify-between text-11"><span className="text-muted-foreground">7 results</span><span className="rounded-md bg-primary px-2 py-0.5 font-medium text-primary-foreground">Apply</span></span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
