// D19 · Teach fit: rate a few companies, Scout writes the fit rules. Each rating is saved as you go;
// from the second one on, your AI reads all your ratings and proposes weighted rules. Re-score
// saves the rules you kept and scores every passed and unclear company again (the run bar shows it).

import { useEffect, useRef, useState } from "react";
import { IconX } from "@tabler/icons-react";
import { api, type Company, type FitProposal } from "../lib/api";
import { useStore } from "../lib/store";
import { Modal } from "./Dialogs";
import { Favicon, Spinner } from "./bits";

type Rating = "strong" | "maybe" | "no";
const RATINGS: { key: Rating; label: string; kbd: string }[] = [
  { key: "strong", label: "Strong fit", kbd: "S" }, { key: "maybe", label: "Maybe", kbd: "M" }, { key: "no", label: "Not a fit", kbd: "N" },
];
const HOW_MANY = 8;
const signed = (w: number) => `${w > 0 ? "+" : w < 0 ? "−" : ""}${Math.abs(w)}`;

export function TeachFit({ onClose }: { onClose: () => void }) {
  const { hunt, companies, refresh, toast } = useStore();
  const pool = companies.filter((c) => c.status === "passed" || c.status === "unclear");
  // The companies to rate are picked once: unrated first, then the highest fit.
  const [queue] = useState<Company[]>(() => [...pool]
    .sort((a, b) => (a.rating ? 1 : 0) - (b.rating ? 1 : 0) || (b.fit ?? -1) - (a.fit ?? -1)).slice(0, HOW_MANY));
  const [i, setI] = useState(0);
  const [why, setWhy] = useState("");
  const [given, setGiven] = useState<Record<string, Rating>>({});
  const [saving, setSaving] = useState(false);
  const [proposals, setProposals] = useState<(FitProposal & { fresh: boolean })[]>([]);
  const [learning, setLearning] = useState(false);
  const [learnErr, setLearnErr] = useState<string | null>(null);
  const [rescoring, setRescoring] = useState(false);
  const asked = useRef(0);
  // Ratings you gave before (any hunt shown here) count too: Scout learns from all of them.
  const [before] = useState(() => companies.filter((x) => x.rating).length);
  const rated = before + Object.keys(given).filter((id) => !companies.find((x) => x.id === id)?.rating).length;
  const c = queue[i] ?? null;

  const learn = async () => {
    if (!hunt) return;
    const n = ++asked.current;
    setLearning(true); setLearnErr(null);
    try {
      const r = await api<{ proposals: FitProposal[] }>("/playbook/learn-fit", { method: "POST", json: { huntId: hunt.id } });
      if (n !== asked.current) return;
      setProposals((old) => r.proposals.map((p) => ({ ...p, fresh: old.length > 0 && !old.some((o) => o.text === p.text) })));
    } catch (e) { if (n === asked.current) setLearnErr((e as Error).message); }
    finally { if (n === asked.current) setLearning(false); }
  };

  const rate = async (rating: Rating) => {
    if (!c || saving) return;
    setSaving(true);
    try {
      await api(`/companies/${c.id}/rating`, { method: "POST", json: { rating, why: why.trim() || undefined } });
      const next = { ...given, [c.id]: rating };
      setGiven(next); setWhy(""); setI((x) => x + 1);
      if (before + Object.keys(next).length >= 2) void learn();
    } catch (e) { toast((e as Error).message); }
    setSaving(false);
  };

  // Opened with ratings already saved: show what they teach right away.
  useEffect(() => { if (before >= 2) void learn(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // S, M and N rate the company on screen, unless you're typing.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable))) return;
      const r = RATINGS.find((x) => x.kbd.toLowerCase() === e.key.toLowerCase());
      if (r) { e.preventDefault(); void rate(r.key); }
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  });

  const rescore = async () => {
    if (!hunt || !proposals.length) return;
    setRescoring(true);
    try {
      const r = await api<{ total: number; runId: string }>(`/hunts/${hunt.id}/rescore`, { method: "POST", json: { rules: proposals.map(({ text, weight, source }) => ({ text, weight, source })) } });
      toast(`Re-scoring ${r.total} ${r.total === 1 ? "company" : "companies"} with your new fit rules`);
      onClose();
      await refresh();
    } catch (e) { toast((e as Error).message); setRescoring(false); }
  };

  const loc = (x: Company) => [x.city, x.country === "United States" ? "US" : x.country === "United Kingdom" ? "UK" : x.country].filter(Boolean).join(", ");
  const title = (
    <span className="teach-title">Teach Scout what a fit is
      {queue.length > 0 && <><span className="faint tabular" style={{ fontWeight: 400 }}>{Math.min(i + 1, queue.length)} of {queue.length}</span>
        <span className="teach-progress"><span style={{ width: `${(Math.min(i, queue.length) / queue.length) * 100}%` }} /></span></>}
    </span>
  );

  return (
    <Modal title={title} onClose={onClose} width={900}>
      <div className="teach">
        <div className="teach-main">
          {queue.length === 0 ? (
            <div className="empty" style={{ minHeight: 240 }}><p>No passed or unclear companies in this hunt yet. Find some first, then rate a few.</p></div>
          ) : !c ? (
            <div className="empty" style={{ minHeight: 240 }}>
              <h2>That's all {queue.length}</h2>
              <p>{proposals.length ? "Check what Scout learned on the right, remove anything that's wrong, then re-score." : learning ? "Scout is reading your ratings…" : "Scout needs at least 2 ratings to learn from."}</p>
            </div>
          ) : (
            <>
              <div className="teach-head">
                <Favicon domain={c.domain} name={c.name} size={32} />
                <div className="teach-name">
                  <b>{c.name}</b>
                  <span className="faint">{[c.domain, loc(c)].filter(Boolean).join(" · ")}</span>
                </div>
                <span className="spacer" />
                <div className="teach-fit">
                  <b className="tabular">{c.fit ?? "-"}</b>
                  <span className="faint">Scout's fit today</span>
                </div>
              </div>
              {(c.sells || c.description) && <p className="teach-sells">{c.sells ?? c.description}</p>}
              {c.rules.length > 0 && (
                <ul className="teach-rules">
                  {c.rules.map((r, k) => (
                    <li key={k} title={r.quote ?? undefined}>
                      <span className={`dot ${r.verdict}`} />
                      <span><span>{r.rule.replace(/^\s*(MUST|NICE)\s*:\s*/i, "")}</span>
                        <span className="faint"> · {r.verdict === "pass" ? "Yes" : r.verdict === "fail" ? "No" : "Not seen on their site"}{r.quote ? `: “${r.quote.length > 110 ? `${r.quote.slice(0, 110)}…` : r.quote}”` : ""}</span></span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="teach-rate">
                {RATINGS.map((r) => (
                  <button key={r.key} className={`teach-btn ${r.key} ${(given[c.id] ?? c.rating) === r.key ? "on" : ""}`} disabled={saving} onClick={() => void rate(r.key)}>
                    {r.label}<span className="kbd">{r.kbd}</span>
                  </button>
                ))}
              </div>
              <label className="col-field">
                <span>Why? One line helps Scout most</span>
                <input className="input" value={why} maxLength={200} placeholder={`What makes ${c.name} a fit or not, in your words`} onChange={(e) => setWhy(e.target.value)} />
              </label>
              <div className="teach-skip">
                {saving && <span className="status faint"><Spinner size={11} />Saving</span>}
                <span className="spacer" />
                <button className="link-btn" onClick={() => { setWhy(""); setI((x) => x + 1); }}>Skip this one</button>
              </div>
            </>
          )}
        </div>
        <div className="teach-side">
          <div className="teach-side-title">Scout has learned{learning && <Spinner size={11} />}</div>
          {proposals.length === 0 && (
            <span className="faint teach-side-note">{learnErr ? learnErr : learning ? "Your AI is reading your ratings…" : rated >= 2 ? "Nothing new yet. Rate a few more." : "Rate 2 or more and Scout writes fit rules from them."}</span>
          )}
          {proposals.map((p) => (
            <div key={p.text} className={`teach-rule ${p.fresh ? "fresh" : ""}`} title={p.source}>
              <span className={`teach-weight tabular ${p.weight < 0 ? "neg" : ""}`}>{signed(p.weight)}</span>
              <span className="teach-rule-text"><span>{p.text}{p.fresh && <span className="accent"> · new</span>}</span>{p.source && <span className="faint teach-rule-src">{p.source}</span>}</span>
              <button className="icon-btn" title="Remove this rule" onClick={() => setProposals((list) => list.filter((x) => x.text !== p.text))}><IconX size={12} /></button>
            </div>
          ))}
          <span className="spacer" />
          <div className="teach-side-foot">
            <span className="muted">Re-scoring checks these rules on every passed and unclear company. It uses your AI, not app credits.</span>
            <button className="btn md ink teach-go" disabled={!proposals.length || rescoring} onClick={rescore}>
              {rescoring && <Spinner size={12} />}Re-score {pool.length} {pool.length === 1 ? "company" : "companies"}
            </button>
            {!proposals.length && <span className="faint" style={{ fontSize: 12, textAlign: "center" }}>Rate 2 or more</span>}
          </div>
        </div>
      </div>
    </Modal>
  );
}
