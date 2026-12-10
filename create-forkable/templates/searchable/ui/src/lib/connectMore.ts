// "Connect accounts": opens One's consent (Sign in with One) in a popup so the
// user can add connections or change access. The callback runs ensureSources,
// so new connections become sources at once; /connected posts back and we refresh.
// Pass openApp ("openai") to open One's page on that app, the way @withone/connect's
// button does: the hash rides through the authorize redirect to One.
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { keys } from "@/lib/queries";
import { toast } from "@/lib/toast";

const URL = "/api/one/authorize?returnTo=/connected";

export function useConnectMore(o: { openApp?: string | null; toast?: { title: string; detail?: string }; onSignedIn?: () => void } = {}) {
  const qc = useQueryClient();
  const popup = useRef<Window | null>(null);
  const [open, setOpen] = useState(false);

  const done = () => {
    popup.current = null;
    setOpen(false);
    void qc.invalidateQueries();
  };

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || (e.data as { type?: string })?.type !== "search:signed-in") return;
      done();
      o.onSignedIn?.();
      toast(o.toast ?? { title: "Connections updated", detail: "New connections show up as sources, and Searchable starts reading them." });
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => { if (popup.current?.closed) done(); }, 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const start = () => {
    const url = o.openApp ? `${URL}#one_open_app=${encodeURIComponent(o.openApp)}` : URL;
    popup.current = window.open(url, "search-connect", "width=520,height=760");
    if (!popup.current) { window.location.href = url; return; }
    setOpen(true);
    void qc.invalidateQueries({ queryKey: keys.sources });
  };

  return { start, open };
}
