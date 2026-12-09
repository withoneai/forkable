import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Trash2 } from "lucide-react";
import { useMe } from "@/lib/queries";
import { api } from "@/lib/api";
import { errorToast } from "@/lib/errors";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadError } from "@/components/ui/EmptyState";
import { MeaningNote } from "./SearchSettings";
import { COPY, meaningState } from "@/lib/copy";
import { SectionTitle, SettingRow, SettingsCard } from "./SettingsLayout";

/** Where her data lives, in plain words first; the real folder, address and versions (as the server reports them) under Advanced. */
export function DatabaseSettings() {
  const me = useMe();
  if (me.isError) return <LoadError what="Database" error={me.error} onRetry={() => void me.refetch()} retrying={me.isFetching} className="rounded-lg border border-border bg-card" />;
  const cap = me.data?.capability;
  if (!cap || !me.data) return <Skeleton className="h-48 w-full rounded-lg" />;
  const db = me.data.database ?? null;
  const kind = db?.kind ?? cap.where;
  // PGlite keeps the index on this computer too, inside the app itself
  const embedded = kind === "embedded" || kind === "pglite";
  const meaning = meaningState(me.data);
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <SectionTitle title="Where your data lives" hint={embedded
          ? "Your index stays on this computer. To read for meaning and sort by priority, Searchable sends the text of what it reads, and your search words, through One to the AI helpers you allowed. To answer a question, it sends the results it uses to the AI you picked in Assistant. Calls through One show in Access. The full list is in docs/privacy.md in the Searchable folder."
          : "Your index stays in the database you set up. To read for meaning and sort by priority, Searchable sends the text of what it reads, and your search words, through One to the AI helpers you allowed. To answer a question, it sends the results it uses to the AI you picked in Assistant. Calls through One show in Access. The full list is in docs/privacy.md in the Searchable folder."} />
        <MeaningNote me={me.data} />
        <SettingsCard>
          <SettingRow label="Where" hint={embedded ? "Searchable keeps its own database and starts it with the app." : "A database someone set up for Searchable."}>
            <span className="text-xs font-medium" data-testid="data-where">{embedded ? COPY.onThisComputer : "Your own database"}</span>
          </SettingRow>
          <SettingRow label={COPY.meaning}>
            <span className="text-xs">{meaning.on ? COPY.wordsAndMeaning : COPY.wordsOnly}</span>
          </SettingRow>
        </SettingsCard>
      </section>

      <YourData sample={!!me.data.user?.isSample} />

      <details className="group flex flex-col gap-3" data-copy="advanced" data-testid="database-advanced">
        <summary className="cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">Advanced</summary>
        <div className="mt-3 flex flex-col gap-6">
          <SettingsCard>
            <SettingRow label="Database" hint={db?.version ? `Postgres ${db.version}` : undefined}>
              <span className="text-xs text-muted-foreground">{kind === "pglite" ? "PGlite, inside Searchable" : embedded ? "Embedded, started with Searchable" : "External"}</span>
            </SettingRow>
            {db?.dataDir && (
              <SettingRow label="Data folder"><span className="font-mono text-xs text-muted-foreground" data-testid="data-dir">{db.dataDir}</span></SettingRow>
            )}
            <SettingRow label="Connection" hint="The password never shows here.">
              <span className="break-all font-mono text-xs text-muted-foreground" data-testid="data-url">{db?.url ?? "Sign in to see it"}</span>
            </SettingRow>
            <SettingRow label="Search by meaning in the database" hint={cap.mode === "hybrid" ? `pgvector ${cap.pgvector ?? ""}` : undefined}>
              <span className="text-xs">{cap.mode === "hybrid" ? "Available" : "Not available"}</span>
            </SettingRow>
            {cap.vectorSchema && (
              <SettingRow label="Meaning data kept in"><span className="font-mono text-xs text-muted-foreground">{cap.vectorSchema}</span></SettingRow>
            )}
          </SettingsCard>
          <section className="flex flex-col gap-3">
            <SectionTitle title="Use your own Postgres" hint="Set SEARCHABLE_DATABASE_URL in .env and restart. Supabase works; use the session pooler on 5432, not the transaction pooler on 6543." />
            <pre className="overflow-x-auto rounded-md border border-border bg-faint p-3 font-mono text-xs">SEARCHABLE_DATABASE_URL=postgres://user:password@host:5432/search</pre>
          </section>
        </div>
      </details>
    </div>
  );
}

const CONFIRM = "delete everything";

/** Take it with you, or delete it all (E-16). Both work only on the computer Searchable runs on. */
/** "1.4 GB" */
function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "";
  const u = ["bytes", "KB", "MB", "GB", "TB"];
  let i = 0, x = n;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${x >= 10 || i === 0 ? Math.round(x) : x.toFixed(1)} ${u[i]}`;
}

const KEPT_OUT = "You are looking at the Acme sample. Sign in with One to export or delete your own data.";

function YourData({ sample }: { sample: boolean }) {
  const usage = useQuery({ queryKey: ["data-usage"], queryFn: api.dataUsage, staleTime: 60_000 });
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const ok = typed.trim().toLowerCase() === CONFIRM;
  const kept = sample && !!usage.data?.sampleKeptOut;
  const wipe = async () => {
    setBusy(true);
    try { await api.deleteEverything(typed); window.location.assign("/"); }
    catch (e) { errorToast("Nothing was deleted", e); setBusy(false); }
  };
  return (
    <section className="flex flex-col gap-3" data-testid="your-data">
      <SectionTitle title="Your data" hint="Take a copy of everything Searchable keeps, or delete it all. Your accounts stay connected in One either way." />
      <SettingsCard>
        <SettingRow label="Space used" hint="Old update history and copies nothing uses any more are tidied up every hour.">
          <span className="text-xs tnum" data-testid="space-used">{usage.data ? bytes(usage.data.folder ?? usage.data.database) : "..."}</span>
        </SettingRow>
        <SettingRow label="Export" hint={kept ? KEPT_OUT : "One file with everything Searchable read, your sources, settings, people and chats. It holds your mail and messages in plain text, so keep it somewhere private."}>
          <Button size="sm" icon={<Download />} disabled={kept} onClick={() => window.location.assign(api.exportDataUrl())} data-testid="export-data">Export</Button>
        </SettingRow>
        <SettingRow label="Delete everything" hint={kept ? KEPT_OUT : sample ? "Removes the sample and everything else Searchable keeps on this computer." : "Stops updates and removes everything Searchable read and keeps on this computer, then signs you out. Your accounts stay in One; remove them there to end access."}>
          <Button size="sm" variant="destructive" icon={<Trash2 />} disabled={kept} onClick={() => { setTyped(""); setOpen(true); }} data-testid="delete-everything">Delete everything</Button>
        </SettingRow>
      </SettingsCard>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} title="Delete everything Searchable keeps?" size="sm">
        <div className="flex flex-col gap-4 p-4">
          <p className="text-13 text-muted-foreground">Every item, source, person, chat and setting goes, and you are signed out. This cannot be undone. Export first if you want a copy.</p>
          <label className="flex flex-col gap-1.5 text-xs">
            <span>Type <span className="font-medium text-foreground">{CONFIRM}</span> to confirm</span>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus aria-label="Confirmation" data-testid="delete-confirm" />
          </label>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)} disabled={busy}>Keep it</Button>
            <Button variant="destructive" disabled={!ok || busy} loading={busy} onClick={() => void wipe()} data-testid="delete-go">Delete everything</Button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
