import { useEffect, useState } from "react";
import { IconAlertTriangle, IconCheck, IconExternalLink, IconPlug, IconX } from "@tabler/icons-react";
import { api, ago, type Sources } from "../lib/api";
import { OneLink } from "../screens/Setup";
import { Spinner } from "./bits";

export const appLogo = (p: string) => `https://assets.withone.ai/connectors/${p}.svg`;

/** Logos of the connected apps, overlapping, for the sidebar pill. */
export function AppStack({ platforms, size = 16 }: { platforms: string[]; size?: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center" }}>
      {platforms.slice(0, 4).map((p, i) => (
        <img key={`${p}-${i}`} src={appLogo(p)} alt="" width={size} height={size}
          style={{ borderRadius: 4, background: "#fff", boxShadow: "0 0 0 2px var(--bg-app)", marginLeft: i ? -5 : 0, padding: 1, position: "relative", zIndex: 4 - i }} />
      ))}
    </span>
  );
}

/** Every app Scout uses: connected or not, the access you gave it, and whether it is working. Update reopens One Connect. */
export function AppsDialog({ onClose }: { onClose: () => void }) {
  const [s, setS] = useState<Sources | null>(null);
  useEffect(() => { void api<Sources>("/sources").then(setS); }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  const missing = s?.asked.filter((a) => !a.connected) ?? [];
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-label="Your apps" onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <IconPlug size={16} style={{ color: "var(--font-tertiary)" }} />
          <span style={{ fontWeight: 600 }}>Your apps</span>
          <span className="spacer" />
          <button className="icon-btn" onClick={onClose} title="Close (Esc)"><IconX size={16} /></button>
        </div>
        <div style={{ padding: "4px 20px 0", color: "var(--font-secondary)", lineHeight: 1.5 }}>
          Scout reaches these through One, on your own accounts. You choose the access on One's page, and can change it any time.
        </div>
        {!s ? <div className="empty" style={{ minHeight: 200 }}><Spinner size={18} /></div> : (
          <div className="dialog-list">
            {missing.length > 0 && (
              <div className="tag amber" style={{ height: "auto", padding: "8px 10px", whiteSpace: "normal", margin: "0 0 6px" }}>
                <IconAlertTriangle size={14} style={{ marginRight: 6, flexShrink: 0 }} />{missing.map((m) => m.title).join(", ")} {missing.length === 1 ? "is" : "are"} not connected yet. Scout skips {missing.length === 1 ? "it" : "them"} and uses what you have.
              </div>
            )}
            {s.apps.map((a) => (
              <div key={`${a.platform}-${a.key4}`} className="app-row">
                <img src={appLogo(a.platform)} alt="" width={24} height={24} style={{ borderRadius: 6 }} />
                <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: 1 }}>
                  <span style={{ fontWeight: 500 }}>{a.title}{a.account && <span className="faint" style={{ fontWeight: 400 }}> · {a.account}</span>}</span>
                  <span className="faint ellipsis" style={{ fontSize: 12 }}>{a.jobs.join(" · ") || "Not used by Scout"}{a.calls ? ` · ${a.calls} ${a.calls === 1 ? "call" : "calls"}, last ${ago(a.lastUsed)}` : ""}</span>
                </div>
                <span className={`tag ${a.access === "Read only" ? "green" : "amber"}`}>{a.access}</span>
                <span className="status" style={{ width: 120, justifyContent: "flex-end", fontSize: 12, color: a.paused ? "var(--amber)" : "var(--font-secondary)" }} title={a.paused ?? ""}>
                  {a.paused ? <><IconAlertTriangle size={13} />Set aside</> : <><IconCheck size={13} style={{ color: "var(--accent)" }} />Working</>}
                </span>
              </div>
            ))}
            {missing.map((m) => (
              <div key={m.platform} className="app-row" style={{ opacity: 0.75 }}>
                <img src={appLogo(m.platform)} alt="" width={24} height={24} style={{ borderRadius: 6, filter: "grayscale(1)" }} />
                <div style={{ display: "flex", flexDirection: "column", flex: 1 }}><span style={{ fontWeight: 500 }}>{m.title}</span><span className="faint" style={{ fontSize: 12 }}>{m.jobs.join(" · ")}</span></div>
                <span className="tag dashed">Not connected</span>
                <span style={{ width: 120 }} />
              </div>
            ))}
            {s.apps.some((a) => a.paused) && <div className="faint" style={{ fontSize: 12, padding: "6px 2px 0" }}>Set aside means the app refused for a reason that will not change this run, such as no API on its plan or no credits left. Scout uses the next app that can do the job.</div>}
          </div>
        )}
        <div className="dialog-foot">
          <a className="btn md ghost" href="https://app.withone.ai/connections" target="_blank" rel="noreferrer">Open One<IconExternalLink size={12} /></a>
          <span className="spacer" />
          <OneLink className="btn md primary" href="/api/one/authorize">{missing.length ? "Connect the rest" : "Update apps and access"}</OneLink>
        </div>
      </div>
    </div>
  );
}
