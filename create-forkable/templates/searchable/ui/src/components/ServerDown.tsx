// Searchable itself is not answering (B-02): stopped, crashed or restarting. Never a lone
// logo forever. Checks /api/health every 3 s and reloads the data when it answers.
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PlugZap } from "lucide-react";
import { checkNow, reportOffline, whenBack } from "@/lib/errors";
import { Logo } from "./Logo";

export function ServerDown({ full = true }: { full?: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  useEffect(() => { reportOffline(); return whenBack(() => void qc.invalidateQueries()); }, [qc]);
  const retry = async () => { setBusy(true); await checkNow(); await qc.invalidateQueries(); setBusy(false); };
  return (
    <div role="alert" data-testid="server-down" className={full ? "flex h-full items-center justify-center bg-background p-6" : "p-6"}>
      <div className="flex max-w-[380px] flex-col items-start gap-3">
        <div className="flex items-center gap-2"><Logo size={20} /><span className="text-15 font-semibold tracking-tight">Searchable</span></div>
        <h1 className="flex items-center gap-2 text-lg font-semibold"><PlugZap className="size-4 text-warning-text" />Searchable is not running on this computer</h1>
        <p className="text-13 text-muted-foreground">Your data is safe. Start Searchable again with <code className="rounded bg-muted px-1 font-mono text-xs">pnpm dev</code> in its folder, or ask your agent to start it. This page comes back by itself when it is running.</p>
        <button type="button" onClick={() => void retry()} disabled={busy}
          className="inline-flex h-8 items-center rounded-md border border-border bg-card px-3 text-13 font-medium transition-colors hover:bg-card-hover disabled:opacity-60">
          {busy ? "Checking…" : "Check again"}
        </button>
      </div>
    </div>
  );
}

/** The splash, but never forever: after 6 s with no answer it says what is going on. */
export function SlowStart() {
  const [late, setLate] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLate(true), 6000); return () => clearTimeout(t); }, []);
  if (late) return <ServerDown />;
  return (
    <div className="flex h-full items-center justify-center" role="status" aria-label="Loading">
      <Logo size={28} className="pulse-dot" />
    </div>
  );
}
