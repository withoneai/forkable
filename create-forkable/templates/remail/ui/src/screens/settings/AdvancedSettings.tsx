import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, ChevronRight, Copy } from "lucide-react";
import { useMailbox, useMailboxId } from "@/lib/mailbox";
import { useInbox, useSettings } from "@/lib/queries";
import { cn, fmtBytes } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { LoadError } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { SectionTitle, SettingCard, SettingRow } from "./SettingsLayout";

/** The diagnostics: how sorting is doing, the one-time sign-in setup, and where the data lives. */
export function AdvancedSettings() {
  const mailboxId = useMailboxId();
  const { me } = useMailbox();
  const nav = useNavigate();
  return (
    <div className="flex flex-col gap-6">
      <MailHealthCard mailboxId={mailboxId} />
      {me?.local && (
        <div className="flex flex-col gap-2">
          <SectionTitle title="Sign in with One" />
          <SettingCard>
            <SettingRow label="One app" hint="What this computer uses to sign people in. Its secrets stay in your Keychain.">
              <Button size="sm" onClick={() => nav("/setup/connect")}>{me.connect.configured ? "Open setup" : "Set it up"}</Button>
            </SettingRow>
          </SettingCard>
        </div>
      )}
      <DatabaseCard mailboxId={mailboxId} />
      <DeveloperCard />
    </div>
  );
}

const ago = (iso: string | null) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const emails = (n: number) => `${n} ${n === 1 ? "email" : "emails"}`;

/** Proof nothing slipped through: the last sync, whether sorting is answering, and the last check. */
function MailHealthCard({ mailboxId }: { mailboxId: string }) {
  const q = useInbox(mailboxId, "vip");
  const h = q.data?.health;
  if (!h && q.isError) return <LoadError what="mail health" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card py-10" />;
  if (!h) return <Skeleton className="h-40 w-full rounded-lg" />;
  const r = h.reconcile;
  const behind = r ? r.missing + r.stuck : 0;
  return (
    <div className="flex flex-col gap-2">
      <SectionTitle title="Mail health" hint="Remail checks its own work after every sync." />
      <SettingCard>
        <SettingRow label="Last sync">
          <span className={cn("tnum text-13", h.stale ? "font-medium text-warning-text" : "text-muted-foreground")}>{ago(h.lastSyncAt)}{h.stale ? ", over two hours" : ""}</span>
        </SettingRow>
        <SettingRow
          label="Sorting"
          hint={h.jevDownSince
            ? (h.jevFallback
              ? "Down for over an hour. The app that writes your drafts sorts new mail for now. It writes no drafts and marks every email Check."
              : "Not answering. New mail waits up to an hour instead of being guessed.")
            : undefined}
        >
          <span className={cn("text-13", h.jevDownSince ? "font-medium text-warning-text" : "text-muted-foreground")}>
            {h.jevDownSince ? `Down since ${ago(h.jevDownSince)}${h.held ? `, ${emails(h.held)} waiting` : ""}` : "Up to date"}
          </span>
        </SettingRow>
        <SettingRow label="Last check">
          <span className={cn("tnum text-13", behind ? "font-medium text-warning-text" : "text-muted-foreground")}>
            {!r ? "Not run yet"
              : behind ? `Remail is catching up on ${emails(behind)}`
              : `All ${emails(r.listed)} are sorted, ${ago(r.at)}`}
          </span>
        </SettingRow>
        {h.hiddenByTabs > 0 && (
          <SettingRow label="Hidden by tabs">
            <span className="tnum text-13 text-muted-foreground">{h.hiddenByTabs} {h.hiddenByTabs === 1 ? "thread" : "threads"} from tabs that are off</span>
          </SettingRow>
        )}
      </SettingCard>
    </div>
  );
}

function DatabaseCard({ mailboxId }: { mailboxId: string }) {
  const q = useSettings(mailboxId);
  const db = q.data?.database;
  return (
    <div className="flex flex-col gap-2">
      <SectionTitle title="Database" hint="Where Remail keeps your mail, drafts and settings." />
      {!db && q.isError ? <LoadError what="the database details" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card py-10" /> : !db ? <Skeleton className="h-48 w-full rounded-lg" /> : (
        <SettingCard>
          <SettingRow label="In use">
            <span className="text-13">{db.kind === "embedded" ? "Built in, on this computer" : "Your own Postgres"}</span>
          </SettingRow>
          <SettingRow label="Connection"><span className="block break-all font-mono text-xs text-muted-foreground">{db.url}</span></SettingRow>
          <SettingRow label="Size"><span className="tnum text-13 text-muted-foreground">{fmtBytes(db.sizeBytes)}</span></SettingRow>
          {db.dataDir && <SettingRow label="Data folder"><span className="block break-all font-mono text-xs text-muted-foreground">{db.dataDir}</span></SettingRow>}
        </SettingCard>
      )}
    </div>
  );
}

const SAFETY_COMMAND = "pnpm eval:injections";

/** Closed by default: the one command a developer runs to record the safety tests. Results, once recorded, show under Accuracy. */
function DeveloperCard() {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(SAFETY_COMMAND).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => undefined);
  };
  return (
    <section className="overflow-hidden rounded-lg border border-border bg-card" aria-label="For developers" data-developers>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex h-11 w-full items-center gap-2 px-3 text-left text-13 font-medium transition-colors hover:bg-card-hover">
        <ChevronRight className={cn("size-3.5 text-muted-foreground transition-transform duration-100", open && "rotate-90")} />
        For developers
      </button>
      {open && (
        <div className="fade-in flex flex-col gap-2 border-t border-border px-3 py-3">
          <p className="text-13 font-medium">Safety tests</p>
          <p className="max-w-[32.5rem] text-xs text-muted-foreground">
            Test emails written to give Remail instructions go through the same screen as your real mail. To record a run, type this in the folder where Remail is installed:
          </p>
          <div className="flex items-center gap-2">
            <code className="flex h-8 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-faint px-2.5 font-mono text-xs">{SAFETY_COMMAND}</code>
            <Button size="sm" icon={copied ? <Check /> : <Copy />} onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
          </div>
          <p className="max-w-[32.5rem] text-xs text-muted-foreground">It needs a sign-in with One that allows the service that sorts your mail. Results are saved with Remail and then show under Accuracy.</p>
        </div>
      )}
    </section>
  );
}
