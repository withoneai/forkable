// A real person signed in but shared nothing Searchable can read (B-05). Says the sign-in
// worked, reopens One's consent to pick tools, and never offers the sample (that
// would quietly sign her out of her own account).
import { Plug } from "lucide-react";
import { useConnectMore } from "@/lib/connectMore";
import { Button } from "@/components/ui/Button";
import { SourceLogo } from "@/components/SourceLogo";
import { platformName } from "@/lib/utils";

const READS = ["gmail", "google-calendar", "hubspot", "attio", "slack", "notion", "linear", "outlook-mail", "outlook-calendar", "teams", "granola", "intercom"];

export function NothingShared() {
  const connect = useConnectMore();
  return (
    <div data-testid="nothing-shared" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-faint"><Plug className="size-4" /></span>
        <div className="flex flex-col gap-0.5">
          <p className="text-13 font-semibold">You're signed in. Nothing is shared with Searchable yet.</p>
          <p className="text-xs text-muted-foreground">Pick the tools Searchable may read in One. It starts reading them right away, and you can search while it does.</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5" aria-label="Tools Searchable reads">
        {READS.map((p) => <span key={p} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs"><SourceLogo platform={p} size={14} />{platformName(p)}</span>)}
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="primary" onClick={connect.start} disabled={connect.open}>{connect.open ? "Waiting for One" : "Pick tools in One"}</Button>
        <span className="text-11 text-muted-foreground">Secured by One. Searchable only reads.</span>
      </div>
    </div>
  );
}
