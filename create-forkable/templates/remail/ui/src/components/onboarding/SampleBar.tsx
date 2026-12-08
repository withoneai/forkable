// In the demo, a bar at the top of every screen: you are in the demo, the mail
// is made up, the way to your own accounts and the way out. It can't be hidden,
// so nobody has to hunt through Settings to leave.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import type { MeResponse } from "@remail/core/api-types";
import { api } from "@/lib/api";
import { useMailbox } from "@/lib/mailbox";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/Button";

/**
 * The demo is a visitor with only the Acme sample mailbox and no One sign-in, the same test the
 * server uses to show the sample's persona on /me. Someone signed in who also opened the sample is
 * a real person: no bar, and Exit demo would sign them out.
 */
export function isDemo(me: MeResponse | undefined): boolean {
  if (!me?.user || me.connect.connected) return false;
  return me.mailboxes.length > 0 && me.mailboxes.every((m) => m.source === "sample");
}

export function SampleBar() {
  const { me } = useMailbox();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  if (!isDemo(me)) return null;
  const configured = me!.connect.configured;

  const exit = async () => {
    setLeaving(true);
    try {
      await api.signout();
      localStorage.removeItem("remail.mailbox");
      await qc.resetQueries();
      nav("/start");
    } catch (e) {
      toast({ title: "Could not leave the demo", detail: (e as Error).message, tone: "destructive" });
      setLeaving(false);
    }
  };

  return (
    <div data-testid="sample-bar" role="status" className="flex shrink-0 items-center gap-3 border-b border-accent/30 bg-accent/10 px-4 py-2 text-13">
      <span className="inline-flex h-5 shrink-0 items-center rounded-sm bg-accent px-1.5 text-11 font-semibold uppercase tracking-wide text-accent-foreground">Demo</span>
      <span className="hidden min-w-0 truncate text-foreground sm:inline">
        You're in the demo. <span className="text-muted-foreground">Everything here is Acme Inc's made-up mail.</span>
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
