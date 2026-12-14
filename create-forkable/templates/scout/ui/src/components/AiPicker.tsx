import { useEffect, useState } from "react";
import { IconBrandGoogle, IconBrandOpenai, IconCheck, IconChevronUp } from "@tabler/icons-react";
import { api } from "../lib/api";
import { Spinner } from "./bits";

type EngineId = "claude" | "codex" | "gemini";
interface Engine { id: EngineId; name: string; installed: boolean; ok: boolean; issue: string | null; checked: boolean }
interface AiStatus { current: EngineId; engines: Engine[] }

export function EngineLogo({ id, size = 16 }: { id: EngineId; size?: number }) {
  if (id === "claude") return <img src="/anthropic.svg" alt="" width={size} height={size} className="fav" style={{ borderRadius: 4 }} />;
  if (id === "codex") return <IconBrandOpenai size={size} />;
  return <IconBrandGoogle size={size} />;
}

const stateOf = (e: Engine) => (!e.installed ? "Not installed" : !e.checked ? "Checking" : e.ok ? "Ready" : "Not signed in");

/** Which AI reads the sites and judges fit: the person's own Claude Code, Codex or Gemini CLI. */
export function AiPicker() {
  const [s, setS] = useState<AiStatus | null>(null);
  const [open, setOpen] = useState(false);
  const load = () => api<AiStatus>("/ai").then(setS).catch(() => {});
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (!open) return; void load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, [open]);
  if (!s) return null;
  const cur = s.engines.find((e) => e.id === s.current)!;
  const pick = async (id: EngineId) => { setS(await api<AiStatus>("/ai", { method: "POST", json: { engine: id } })); setOpen(false); };
  return (
    <div style={{ position: "relative", marginBottom: 6 }}>
      <button className="apps-pill" onClick={() => setOpen((o) => !o)} title="The AI that reads sites and judges fit, on your own plan">
        <EngineLogo id={cur.id} size={15} />
        <span className="ellipsis">{cur.name}</span>
        {cur.checked && !cur.ok && <span className="dot" style={{ background: "var(--amber)" }} />}
        <span className="spacer" />
        <IconChevronUp size={14} style={{ color: "var(--font-tertiary)" }} />
      </button>
      {open && (
        <div className="menu" style={{ left: 0, right: 0, bottom: 38, width: "auto" }} onMouseLeave={() => setOpen(false)}>
          <div className="nav-title" style={{ padding: "4px 8px" }}>Your AI · runs on your own plan</div>
          {s.engines.map((e) => (
            <button key={e.id} className="menu-item" disabled={!e.installed} onClick={() => pick(e.id)} title={e.issue ?? undefined} style={{ opacity: e.installed ? 1 : 0.55 }}>
              <EngineLogo id={e.id} size={15} />
              <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", minWidth: 0 }}>
                <span>{e.name}</span>
                <span className="faint" style={{ fontSize: 11, display: "flex", alignItems: "center", gap: 4 }}>{e.installed && !e.checked && <Spinner size={9} />}{stateOf(e)}</span>
              </span>
              {s.current === e.id && <IconCheck size={14} style={{ marginLeft: "auto", color: "var(--accent)" }} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
