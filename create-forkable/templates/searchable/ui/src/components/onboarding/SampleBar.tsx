// In the demo, a bar at the top of every screen: you are in the demo, the data
// is made up, the way to your own accounts and the way out. It can't be hidden,
// so nobody has to hunt through Settings to leave.
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/lib/queries";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { errorToast } from "@/lib/errors";

export function SampleBar() {
  const me = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  if (!me.data?.user?.isSample) return null;
  const configured = me.data.connect.configured;

  const exit = async () => {
    setLeaving(true);
    try {
      await api.signout();
      await qc.resetQueries();
      nav("/start");
    } catch (e) {
      errorToast("Could not leave the demo", e);
      setLeaving(false);
    }
  };

  return (
    <div data-testid="sample-bar" role="status" className="flex shrink-0 items-center gap-3 border-b border-accent/30 bg-accent/10 px-4 py-2 text-13">
      <span className="inline-flex h-5 shrink-0 items-center rounded-sm bg-accent px-1.5 text-11 font-semibold uppercase tracking-wide text-accent-foreground">Demo</span>
      <span className="hidden min-w-0 truncate text-foreground sm:inline">
        You're in the demo. <span className="text-muted-foreground">Everything here is Acme Inc's made-up data.</span>
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button size="sm" variant="primary" onClick={() => nav(configured ? "/start" : "/setup/connect")} data-testid="sample-bar-own">
          <span className="sm:hidden">Use your own</span><span className="hidden sm:inline">{configured ? "Use your own accounts" : "Set up your own accounts"}</span>
        </Button>
        <Button size="sm" variant="ghost" icon={<LogOut />} loading={leaving} onClick={() => void exit()} data-testid="sample-bar-exit">Exit demo</Button>
      </div>
    </div>
  );
}
