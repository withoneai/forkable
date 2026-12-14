import { useState, type ReactNode } from "react";
import { IconCheck, IconLoader2 } from "@tabler/icons-react";
import { colorFor, faviconOf, initials, type Person } from "../lib/api";

export function Favicon({ domain, name, size = 14 }: { domain: string; name: string; size?: number }) {
  const [bad, setBad] = useState(!domain);
  if (bad) return <span className="letter" style={{ width: size, height: size, background: colorFor(name) }}>{name[0]?.toUpperCase()}</span>;
  return <img className="fav" style={{ width: size, height: size }} src={faviconOf(domain)} alt="" onError={() => setBad(true)} onLoad={(e) => { if ((e.target as HTMLImageElement).naturalWidth <= 16) setBad(true); }} />;
}

export function CompanyChip({ domain, name, onClick }: { domain: string; name: string; onClick?: () => void }) {
  return <span className="chip" onClick={onClick}><Favicon domain={domain} name={name} /><span className="chip-text">{name}</span></span>;
}

export function Avatar({ name, size = 16 }: { name: string; size?: number }) {
  const c = colorFor(name);
  return <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.45, background: `${c}22`, color: c }}>{initials(name)}</span>;
}

export const fullName = (p: Pick<Person, "first_name" | "last_name">) => [p.first_name, p.last_name].filter(Boolean).join(" ") || "Unknown";

export function Check({ on }: { on: boolean }) {
  return <span className={`cb ${on ? "on" : ""}`}>{on && <IconCheck size={10} stroke={3} />}</span>;
}

export function Sk({ w }: { w: number }) { return <span className="sk" style={{ width: w, display: "inline-block" }} />; }
export function Spinner({ size = 12 }: { size?: number }) { return <IconLoader2 size={size} className="spin" style={{ color: "var(--accent)", flexShrink: 0 }} />; }

const STAGE_TONE: Record<string, string> = { "Pre-seed": "amber", Seed: "amber", "Series A": "green", "Series B": "blue", "Series C": "purple", "Series D+": "purple", Public: "gray" };
export function StageTag({ stage }: { stage: string | null }) {
  if (!stage) return <span className="faint">-</span>;
  return <span className={`tag ${STAGE_TONE[stage] ?? "gray"}`}>{stage}</span>;
}

/** `sample`: the sample hunt never looks emails up, so an empty one reads as not looked up rather than not found. */
export function CheckStatus({ p, sample = false }: { p: Pick<Person, "check_status" | "email" | "check_source">; sample?: boolean }) {
  if (!p.email) return <span className="faint">{sample ? "Not looked up yet" : "No email found"}</span>;
  const m: Record<Person["check_status"], [string, string]> = {
    verified_twice: ["var(--accent)", "Verified twice"], verified: ["var(--accent)", "Verified"], may_bounce: ["var(--amber)", "May bounce"],
    invalid: ["var(--red)", "Invalid"], unknown: ["var(--font-light)", "Could not tell"], unchecked: ["var(--font-light)", "Not checked yet"], checking: ["var(--font-light)", "Checking"],
  };
  const [color, label] = m[p.check_status];
  if (p.check_status === "checking") return <span className="status muted"><Spinner size={11} />Checking</span>;
  const hollow = p.check_status === "verified";
  return <span className="status"><span className="dot" style={hollow ? { border: `1.5px solid ${color}`, width: 7, height: 7 } : { background: color }} /><span>{label}</span></span>;
}

export function YesNo({ v, extra }: { v: "yes" | "no" | "unclear" | null; extra?: ReactNode }) {
  if (!v) return <span className="faint">-</span>;
  if (v === "yes") return <span className="status"><IconCheck size={14} stroke={2.2} style={{ color: "var(--accent)" }} />Yes{extra && <span className="faint">{extra}</span>}</span>;
  if (v === "no") return <span className="muted">No</span>;
  return <span className="status" style={{ color: "var(--amber)" }}>Unclear</span>;
}
