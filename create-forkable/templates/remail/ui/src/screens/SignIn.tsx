import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ArrowRight, Check, Inbox as InboxIcon, PenLine, Sun } from "lucide-react";
import { LANES, type Lane } from "@remail/core/types";
import { cn, LANE_LABEL, MOD } from "@/lib/utils";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/Button";
import { Kbd } from "@/components/ui/Kbd";
import { reasonFor, Row } from "@/components/inbox/Row";
import { ProviderLogos, LANE_COUNTS, sampleRows, useSignIn } from "./signin-shared";

const noop = () => {};

// The sign-in screen: the split. Sign in on the left, the product itself on the
// right, cycling through the five lanes of the Acme sample so the first
// screen shows what Remail does instead of describing it.
export function SignIn() {
  const s = useSignIn();
  // Until Sign in with One is set up, the sample is the one thing that works,
  // so it is the main button and sign-in is a single line of text.
  const sampleFirst = !s.configured;
  return (
    <div className="grid h-full grid-cols-1 bg-background lg:grid-cols-[minmax(27.5rem,5fr)_7fr]">
      <section className="flex min-h-0 flex-col overflow-y-auto px-6 py-6 sm:px-12">
        <div className="flex items-center gap-2"><Logo size={18} /><span className="text-15 font-semibold tracking-tight">Remail</span></div>
        <div className="mx-auto flex w-full max-w-[23.75rem] flex-1 flex-col justify-center gap-8 py-10">
          <div className="slide-up flex flex-col gap-3">
            <h1 className="text-3xl font-semibold tracking-[-0.02em] text-balance">The inbox that knows what matters.</h1>
            <p className="text-15 text-muted-foreground text-pretty">Remail reads your Gmail or Outlook, puts what counts on top and drafts the replies. Nothing sends without you.</p>
          </div>

          <div className="flex flex-col gap-3">
            {!sampleFirst && (
              <>
                <Button
                  variant="primary"
                  onClick={s.signIn}
                  loading={s.connecting}
                  icon={<Logo size={15} className="text-accent-foreground" />}
                  className="h-11 justify-start gap-2.5 rounded-lg px-4"
                >
                  Sign in with One
                  <ProviderLogos className="ml-auto flex items-center gap-1.5 rounded-md bg-card px-1.5 py-1" />
                </Button>
                <div className="flex items-center gap-3 text-11 text-muted-foreground"><span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" /></div>
              </>
            )}
            <Button
              variant={sampleFirst ? "primary" : "default"}
              onClick={s.openSample}
              loading={s.sampleBusy}
              icon={<InboxIcon />}
              className="group h-11 justify-start gap-2.5 rounded-lg px-4"
            >
              {s.sampleBusy ? "Opening the sample…" : "Try the Acme sample"}
              <ArrowRight className="ml-auto size-3.5 opacity-80 transition-transform duration-100 group-hover:translate-x-0.5" />
            </Button>
            <p className="text-xs text-muted-foreground">No account needed. A founder's week at Acme Inc.</p>
          </div>

        </div>
        <div className="flex flex-col gap-1.5 text-11 text-muted-foreground">
          {/* For whoever runs this copy of Remail, not for the person signing in: one quiet line, never a step. */}
          {sampleFirst && (s.me?.local ? <SetupLine /> : <p>Sign in with One is not set up on this server yet.</p>)}
          <p>Secured by One. You connect your own accounts and can revoke them any time.</p>
        </div>
      </section>

      {/* A picture of the product, not a control: hidden from assistive tech and inert. */}
      <section aria-hidden inert className="pointer-events-none relative hidden min-h-0 select-none overflow-hidden border-l border-border bg-faint lg:block">
        <div className="absolute inset-0 [background-image:radial-gradient(color-mix(in_oklch,var(--muted-foreground)_22%,transparent)_1px,transparent_1px)] [background-size:1.25rem_1.25rem] [mask-image:radial-gradient(ellipse_at_30%_40%,black,transparent_75%)]" />
        <ProductWindow />
      </section>
    </div>
  );
}

/**
 * A fresh fork on this computer: the next step toward your own mail is making
 * Remail's Connect app. The line follows that run, so coming back here mid-way
 * says where it stands instead of starting over.
 */
function SetupLine() {
  const q = useQuery({ queryKey: ["setup", "connect"], queryFn: api.connectSetup, refetchInterval: (query) => (["checking", "waiting"].includes(query.state.data?.create.phase ?? "") ? 1500 : false) });
  const s = q.data;
  const link = "font-medium text-foreground underline underline-offset-2";
  if (s?.create.phase === "waiting" || s?.create.phase === "checking") {
    return <p>Running Remail yourself? Your Connect app is waiting for your approval. <Link to="/setup/connect" className={link} data-setup-line="waiting">Continue</Link></p>;
  }
  if (s?.needsSecrets) {
    return <p>Running Remail yourself? Your Connect app is made. <Link to="/setup/connect" className={link} data-setup-line="secrets">Finish setting up sign-in</Link></p>;
  }
  return <p>Running Remail yourself? <Link to="/setup/connect?create=1" className={link} data-setup-line="create">Set up sign-in</Link></p>;
}

function useCycle(n: number, ms: number) {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((x) => (x + 1) % n), ms);
    return () => clearInterval(t);
  }, [n, ms]);
  return i;
}

/** The inbox, drawn by the real `Row` on a slice of the Acme sample. */
function ProductWindow() {
  const i = useCycle(LANES.length, 3200);
  const lane: Lane = LANES[i]!;
  const all = useMemo(() => sampleRows(), []);
  const rows = all.filter((r) => r.lane === lane);
  const hasChips = rows.some((r) => reasonFor(r, lane) !== null);
  return (
    <div className="absolute left-8 top-[14%] w-[60rem] overflow-hidden rounded-xl border border-border bg-background shadow-float xl:left-14">
      <div className="flex h-9 items-center gap-1.5 border-b border-border px-3">
        <span className="size-2.5 rounded-full bg-border-strong" /><span className="size-2.5 rounded-full bg-border-strong" /><span className="size-2.5 rounded-full bg-border-strong" />
        <span className="ml-3 text-11 text-muted-foreground">dana@acme.com</span>
      </div>
      {/* Under 1280 the preview is the list alone, so a subject shows more than four letters. */}
      <div className="grid grid-cols-1 xl:grid-cols-[11.25rem_minmax(0,1fr)]">
        <nav className="hidden flex-col gap-px border-r border-border bg-faint p-2 xl:flex">
          <div className="flex items-center gap-2 px-2 pb-2 pt-1"><Logo size={13} /><span className="text-13 font-semibold">Remail</span></div>
          {LANES.map((l) => (
            <div key={l} className={cn("flex h-7 items-center rounded-md px-2 text-xs transition-colors duration-200", l === lane ? "bg-muted font-medium text-foreground" : "text-muted-foreground")}>
              {LANE_LABEL[l]}<span className="tnum ml-auto text-11 font-normal text-muted-foreground">{LANE_COUNTS[l]}</span>
            </div>
          ))}
          <div className="mx-2 my-1.5 h-px bg-border" />
          <div className="flex h-7 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground"><Sun className="size-3.5 stroke-[1.75]" />Brief</div>
        </nav>
        <div className="@container flex min-h-[45rem] min-w-0 flex-col">
          <div className="flex h-11 items-baseline gap-1.5 border-b border-border px-3 pt-3.5">
            <span className="text-13 font-semibold tracking-tight">{LANE_LABEL[lane]}</span>
            <span className="tnum text-xs text-muted-foreground">{LANE_COUNTS[lane]}</span>
          </div>
          <div key={lane} className="fade-in flex flex-col py-1.5">
            {rows.map((r) => (
              <Row key={r.threadId} row={r} lane={lane} chipColumn={hasChips} selected={false} open={false} onSelect={noop} onOpen={noop} />
            ))}
          </div>
        </div>
      </div>
      <DraftCard />
    </div>
  );
}

function DraftCard() {
  return (
    <div className="absolute left-[9rem] top-[23.5rem] w-[22.5rem] rounded-lg xl:left-[19rem] border border-border bg-card p-3 shadow-pop">
      <div className="flex items-center gap-1.5 text-11 text-muted-foreground"><PenLine className="size-3" />Remail drafted a reply to Riley Chen</div>
      <p className="mt-2 text-xs leading-relaxed">Hi Riley, let's take the first dates. Please confirm the venue before they release it, and send the invoice my way.</p>
      <div className="mt-3 flex items-center gap-2 text-11 text-muted-foreground">
        <Check className="size-3" />Nothing sends until you press Send
        <span className="ml-auto flex items-center gap-0.5"><Kbd>{MOD}</Kbd><Kbd>↵</Kbd></span>
      </div>
    </div>
  );
}
