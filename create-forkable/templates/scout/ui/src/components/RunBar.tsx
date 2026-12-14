import { useEffect, useState } from "react";
import { IconCheck, IconClockPause, IconPlayerStopFilled } from "@tabler/icons-react";
import { api, timeOf, type Run } from "../lib/api";
import { Spinner } from "./bits";

/** While a run works: one quiet line under the view bar. When it is done: a chip in the header. */
export function RunStrip({ run, onStop }: { run: Run; onStop: () => void }) {
  const people = run.phase === "people" || run.phase === "check";
  const fillStep = { key: "fill", label: `Filling ${run.fill_label || "your columns"}`, detail: run.fill_total ? `${run.filled} of ${run.fill_total}` : "" };
  const steps = run.kind === "fill" ? [fillStep] : people
    ? [
        { key: "people", label: "Finding people", detail: `${run.people} found · ${run.emails} emails` },
        { key: "check", label: "Checking emails", detail: `${run.checked} checked` },
      ]
    : [
        { key: "understand", label: "Planning the search", detail: "" },
        { key: "find", label: "Finding companies", detail: run.found ? `${run.found} found` : "" },
        { key: "read", label: "Reading their sites", detail: run.found ? `${run.read} of ${Math.max(run.found - run.left_out + (run.passed + run.unclear ? 0 : 0), run.read)} read · ${run.passed} passed` : "" },
        ...(run.phase === "fill" ? [fillStep] : []),
      ];
  const order = steps.map((s) => s.key);
  const at = order.indexOf(run.phase);
  const total = Math.max(1, run.found - (run.left_out - 0));
  const pct = run.phase === "fill" ? Math.min(100, Math.round((run.filled / Math.max(1, run.fill_total)) * 100)) : run.phase === "read" ? Math.min(100, Math.round((run.read / Math.max(1, total)) * 100)) : run.phase === "find" ? 8 : run.phase === "check" ? 80 : 4;
  return (
    <div className="runstrip">
      {steps.map((s, i) => (
        <span key={s.key} className={`step ${i === at ? "on" : i < at ? "done" : ""}`} style={i > at ? { color: "var(--font-light)" } : undefined}>
          {i < at ? <IconCheck size={14} style={{ color: "var(--accent)" }} /> : i === at ? <Spinner /> : <span className="dot" style={{ background: "var(--border-strong)" }} />}
          {s.label}{i <= at && s.detail && <span className="faint tabular">{s.detail}</span>}
        </span>
      ))}
      <span className="spacer" />
      <Waiting run={run} />
      {!people && <div className="bar hide-sm"><div style={{ width: `${pct}%` }} /></div>}
      <button className="btn ghost" onClick={async () => { await api(`/runs/${run.id}/stop`, { method: "POST" }); onStop(); }}><IconPlayerStopFilled size={12} />Stop</button>
    </div>
  );
}

export function LastRun({ run }: { run: Run | null }) {
  if (!run || run.status === "running") return null;
  const when = timeOf(run.finished_at ?? run.started_at);
  if (run.status === "failed") return <span className="last-run" style={{ color: "var(--red)" }} title={run.error ?? ""}><span className="dot" style={{ background: "var(--red)" }} />Last run failed · {when}</span>;
  if (run.kind === "fill") return <span className="last-run hide-sm" title={run.error ?? undefined}><span className="dot" style={{ background: run.status === "done" ? "var(--accent)" : "var(--amber)" }} />{run.status === "done" ? "Filled" : "Stopped filling"} {run.fill_label} · {when}</span>;
  const what = run.people || run.emails ? `${run.emails} ${run.emails === 1 ? "email" : "emails"}` : `${run.passed} passed`;
  return <span className="last-run hide-sm"><span className="dot" style={{ background: "var(--accent)" }} />Last run {when} · {what}</span>;
}

/** "Firecrawl asked Scout to slow down · resuming in 23s", counting down live. */
function Waiting({ run }: { run: Run }) {
  const [now, setNow] = useState(Date.now());
  const until = run.wait_until ? new Date(run.wait_until).getTime() : 0;
  useEffect(() => { if (until <= Date.now()) return; const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, [until]);
  const left = Math.ceil((until - now) / 1000);
  if (left > 0) return (
    <span className="status hide-sm" style={{ color: "var(--amber)", whiteSpace: "nowrap", flexShrink: 0 }} title={`${run.wait_app}'s plan allows only so many requests a minute. Scout now spaces its calls out and carries on by itself.`}>
      <IconClockPause size={14} />{run.wait_app} asked to slow down · <span className="tabular" style={{ minWidth: 26 }}>{left}s</span>
    </span>
  );
  const last = run.note?.split(" · ").pop();
  return last && !/rate limited/.test(last) ? <span className="faint ellipsis hide-sm" style={{ maxWidth: 380 }} title={run.note ?? ""}>{last}</span> : null;
}
