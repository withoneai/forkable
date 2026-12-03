// In the sample, one thin line at the top: this is made up, and the way to your own.
import { Link } from "react-router-dom";
import { useMe } from "@/lib/queries";
import { usePersistedBoolean } from "@/lib/persist";
import { X } from "lucide-react";

export function SampleBar() {
  const me = useMe();
  const [hidden, setHidden] = usePersistedBoolean("search.samplebar.hidden", false);
  if (!me.data?.user?.isSample || hidden) return null;
  const configured = me.data.connect.configured;
  return (
    <div data-testid="sample-bar" className="flex shrink-0 items-center gap-2 border-b border-border bg-faint px-4 py-1.5 text-xs">
      <span className="text-muted-foreground">You're looking at Acme Inc's made-up tools.</span>
      <Link to={configured ? "/start" : "/setup/connect"} className="font-medium underline-offset-2 hover:underline" data-testid="sample-bar-own">
        {configured ? "Use your own accounts" : "Set up your own accounts"}
      </Link>
      <button type="button" aria-label="Hide this line" onClick={() => setHidden(true)} className="ml-auto inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground"><X className="size-3" /></button>
    </div>
  );
}
