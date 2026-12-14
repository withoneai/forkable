// D17 · Mark as competitor: once, for every hunt. Your AI reads the chosen companies and writes one
// "leave out companies like them" rule; other companies in this hunt that fit it can move too.

import { useEffect, useRef, useState } from "react";
import { IconBan } from "@tabler/icons-react";
import { api, type Company } from "../lib/api";
import { useStore } from "../lib/store";
import { Modal } from "./Dialogs";
import { Check, Favicon, Spinner } from "./bits";

type Chosen = Pick<Company, "id" | "name" | "domain">;
interface Preview { rule: string | null; matches: Chosen[] }

export function CompetitorDialog({ companies, onClose, onDone }: { companies: Chosen[]; onClose: () => void; onDone?: () => void }) {
  const { refresh, toast } = useStore();
  const ids = companies.map((c) => c.id);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [like, setLike] = useState(true);
  const [rule, setRule] = useState("");
  const [editing, setEditing] = useState(false);
  const [moveToo, setMoveToo] = useState(true);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    api<Preview>("/competitors/preview", { method: "POST", json: { companyIds: ids } })
      .then((p) => { if (!live.current) return; setPreview(p); setRule(p.rule ?? ""); if (!p.rule) setEditing(true); })
      .catch((e) => { if (!live.current) return; setErr((e as Error).message); setPreview({ rule: null, matches: [] }); setEditing(true); });
    return () => { live.current = false; };
  }, [ids.join(",")]);

  const writing = !preview;
  const matches = like ? preview?.matches ?? [] : [];
  const also = moveToo ? matches : [];
  const total = ids.length + also.length;
  const n = companies.length;
  const sites = companies.map((c) => c.domain);
  const edited = !!preview?.rule && rule.trim() !== preview.rule.trim();
  const confirm = async () => {
    setBusy(true);
    try {
      const r = await api<{ marked: number }>("/competitors", { method: "POST", json: { companyIds: ids, rule: like && rule.trim() ? rule.trim() : null, alsoIds: also.map((m) => m.id) } }); window.dispatchEvent(new Event("scout-playbook"));
      const marked = r.marked ?? total;
      toast(`Marked ${marked} as ${marked === 1 ? "a competitor" : "competitors"}`);
      onDone?.(); onClose();
      await refresh();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <Modal title={n === 1 ? `Mark ${companies[0]!.name} as a competitor` : `Mark ${n} companies as competitors`} onClose={onClose} width={560}
      foot={<><span className="faint" style={{ fontSize: 12, flex: 1 }}>Saved to Playbook · Competitors</span>
        <button className="btn md" onClick={onClose}>Cancel</button>
        <button className="btn md primary" disabled={busy || n === 0 || (like && writing)} onClick={confirm}>{busy ? <Spinner size={12} /> : <IconBan size={14} />}Mark {total} as {total === 1 ? "a competitor" : "competitors"}</button></>}>
      <div className="comp-body">
        <div className="comp-chips">
          {companies.map((c) => <span key={c.id} className="comp-chip"><Favicon domain={c.domain} name={c.name} />{c.name}<span className="faint">{c.domain}</span></span>)}
        </div>
        <div className="comp-opt">
          <span className="comp-check disabled"><Check on /></span>
          <div className="comp-opt-text">
            <b>Leave {n === 1 ? "it" : "them"} out of every hunt</b>
            <span className="muted">{n === 1 ? "It moves" : "They move"} to the Competitors tab here and never show up as leads again. Undo any time in Playbook.</span>
          </div>
        </div>
        <div className="comp-opt">
          <button className="comp-check" onClick={() => setLike(!like)} aria-pressed={like}><Check on={like} /></button>
          <div className="comp-opt-text">
            <b className="click" onClick={() => setLike(!like)}>Also leave out companies like {n === 1 ? "it" : "them"}</b>
            <span className="muted">Scout reads {n === 1 ? "its site" : n === 2 ? "both sites" : "their sites"} and writes this rule. It is checked on every company, in every hunt.</span>
            {like && (
              <div className="comp-rule">
                {writing ? <span className="status muted"><Spinner size={12} />Your AI is reading {sites.join(" and ")} and writing the rule…</span>
                  : editing ? <textarea className="textarea" rows={2} autoFocus value={rule} maxLength={300} placeholder="Leave out companies whose main product is…" onChange={(e) => setRule(e.target.value)} />
                  : <span className="comp-rule-text">“{rule}”</span>}
                {!writing && (
                  <span className="comp-rule-foot">
                    {!editing && <button className="link-btn" onClick={() => setEditing(true)}>Edit rule</button>}
                    {editing && preview?.rule && <button className="link-btn" onClick={() => setEditing(false)}>Done</button>}
                    <span className="faint">{preview?.rule ? `Written from ${sites.join(" and ")}` : "Scout could not write one. Type your own, or leave it empty."}</span>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        {err && <span className="col-err">{err}</span>}
      </div>
      {matches.length > 0 && (
        <div className="comp-matches">
          <b>{matches.length} more in this hunt {matches.length === 1 ? "matches" : "match"} the new rule</b>
          <div className="comp-chips">
            {matches.map((m) => <span key={m.id} className={`comp-chip small ${moveToo ? "" : "off"}`} title={m.domain}><Favicon domain={m.domain} name={m.name} />{m.name}</span>)}
            <button className="comp-move" onClick={() => setMoveToo(!moveToo)}><Check on={moveToo} />Move them too</button>
          </div>
          {edited && <span className="faint" style={{ fontSize: 12 }}>Found with the rule Scout wrote, before your edit.</span>}
        </div>
      )}
    </Modal>
  );
}
