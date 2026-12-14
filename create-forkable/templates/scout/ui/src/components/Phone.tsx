import { useState } from "react";
import { createPortal } from "react-dom";
import { IconCopy, IconPhone } from "@tabler/icons-react";
import { api, type Person } from "../lib/api";
import { useStore } from "../lib/store";
import { Popover } from "./Columns";
import { Spinner } from "./bits";

/**
 * A person's mobile number, or the button that looks one up. Looking one up spends Apollo
 * credits (1, plus 8 when Apollo finds a mobile), so it asks first. Apollo answers in a few
 * minutes; Scout checks back by itself and the number appears here.
 */
export function PhoneCell({ p, compact = false }: { p: Person; compact?: boolean }) {
  const { refresh, toast } = useStore();
  const [ask, setAsk] = useState<DOMRect | null>(null);
  const [busy, setBusy] = useState(false);
  const first = p.first_name || "this person";
  if (p.phone) {
    return (
      <span className="status" style={{ minWidth: 0 }}>
        <span className="mono ellipsis" style={{ fontSize: 12 }}>{p.phone}</span>
        <button className="icon-btn" title="Copy" onClick={async (e) => { e.stopPropagation(); try { await navigator.clipboard.writeText(p.phone!); toast(`Copied ${p.phone}`); } catch { /* blocked */ } }}><IconCopy size={12} /></button>
      </span>
    );
  }
  if (p.phone_status === "finding" || busy) return <span className="status faint"><Spinner size={12} />Finding…</span>;
  const go = async () => {
    setAsk(null); setBusy(true);
    try {
      const r = await api<{ status: "finding" | "found" | "none"; phone: string | null }>(`/people/${p.id}/phone`, { method: "POST" });
      toast(r.status === "found" ? `Found ${first}'s number` : r.status === "none" ? `Apollo has no mobile for ${first}` : `Apollo is looking for ${first}'s number. It takes a few minutes.`);
      await refresh();
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <>
      {p.phone_status === "none" && !compact ? <span className="faint" title={p.phone_detail ?? undefined}>None found</span>
        : (
          <button className="btn phone-find" onClick={(e) => { e.stopPropagation(); setAsk(e.currentTarget.getBoundingClientRect()); }} title="Look up a mobile number with Apollo">
            <IconPhone size={13} />{p.phone_status === "none" ? "Try again" : p.phone_status === "failed" ? "Retry phone" : "Find phone"}
          </button>
        )}
      {ask && createPortal(
        <Popover anchor={ask} onClose={() => setAsk(null)} width={280}>
          <div className="phone-ask" onClick={(e) => e.stopPropagation()}>
            <b>Find {first}'s mobile?</b>
            <span className="muted">Apollo charges 1 credit, plus 8 more if it finds a mobile. The number arrives a few minutes later.</span>
            <div className="phone-ask-actions">
              <button className="btn" onClick={() => setAsk(null)}>Cancel</button>
              <button className="btn primary" onClick={() => void go()}><IconPhone size={13} />Find number</button>
            </div>
          </div>
        </Popover>,
        document.body,
      )}
    </>
  );
}
