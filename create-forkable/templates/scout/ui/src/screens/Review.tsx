import { useEffect, useRef, useState } from "react";
import { IconEye, IconEyeOff, IconGripVertical, IconLayoutKanban, IconPlus, IconAdjustmentsHorizontal } from "@tabler/icons-react";
import { api, extraFor, fmtMoney, STAGES, type Company } from "../lib/api";
import { useStore } from "../lib/store";
import { CompanyChip, StageTag } from "../components/bits";
import { CompanyPanel } from "../components/CompanyPanel";
import { ColumnForm, Popover, tableColumns, type ColDef } from "../components/Columns";

// D22, the Pipeline: New → Kept → Contacted → Replied → Meeting, like a CRM. Sending an email moves a
// company to Contacted, and a reply moves it to Replied, by themselves. Fields picks what each card
// shows (any table column, in your order); + New field adds a column to the table and to the cards.
const LANES = STAGES;
const NOT_ON_CARDS = new Set(["why", "people", "crm"]);
const DEFAULT_FIELDS = ["fit", "sells"];

/** A table column's value on a card: short, one line. */
function FieldValue({ c, col }: { c: Company; col: ColDef }) {
  const none = <span className="faint">-</span>;
  if (col.key === "linkedin") return c.linkedin ? <a className="link-pill ellipsis" href={c.linkedin.startsWith("http") ? c.linkedin : `https://${c.linkedin}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>LinkedIn</a> : none;
  switch (col.kind) {
    case "fit": return c.fit != null ? <span className="tabular" style={{ fontWeight: 600, color: "var(--font-primary)" }}>{c.fit}</span> : none;
    case "sells": return c.sells ? <span className="ellipsis" title={c.sells}>{c.sells}</span> : none;
    case "stage": return c.stage_name ? <StageTag stage={c.stage_name} /> : none;
    case "raised": return <span className="tabular">{fmtMoney(c.funding_total) ?? none}</span>;
    case "hq": { const loc = [c.city, c.country === "United States" ? "US" : c.country === "United Kingdom" ? "UK" : c.country].filter(Boolean).join(", "); return loc ? <span className="ellipsis">{loc}</span> : none; }
    case "rule": { const v = (c.rules.find((x) => x.rule === col.rule) ?? c.rules[col.ruleIndex!])?.verdict; return v === "pass" ? <span>Yes</span> : v === "fail" ? <span className="muted">No</span> : v ? <span style={{ color: "var(--amber)" }}>Unclear</span> : none; }
    case "provider": return c.built_with && c.built_with !== "Not seen" ? <span className="ellipsis">{c.built_with}</span> : <span className="faint">Not named</span>;
    case "known": { const v = col.column?.known ? c[col.column.known] : null; return v == null || v === "" ? none : <span className="ellipsis tabular">{col.column?.known === "headcount" ? Number(v).toLocaleString() : String(v)}</span>; }
    case "custom": { const v = col.column ? extraFor(c.extras, col.column)?.value : null; return v ? <span className="ellipsis" title={v}>{v}</span> : none; }
    default: return none;
  }
}

export function Pipeline() {
  const { companies, refresh, hunt, toast } = useStore();
  const [open, setOpen] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [pop, setPop] = useState<{ kind: "fields" | "form"; anchor: DOMRect } | null>(null);
  const [fields, setFields] = useState<string[]>(DEFAULT_FIELDS);
  const newBtn = useRef<HTMLButtonElement>(null);
  // Column ids before "+ New field" opened: a column that shows up after it goes on the cards too.
  const before = useRef<{ ids: Set<string>; until: number } | null>(null);
  const items = companies.filter((c) => c.status === "passed" || c.status === "unclear");
  const all = tableColumns(hunt).filter((c) => !NOT_ON_CARDS.has(c.key));
  useEffect(() => { setFields(hunt?.card_fields ?? DEFAULT_FIELDS); }, [hunt?.id, JSON.stringify(hunt?.card_fields ?? null)]);
  const save = async (next: string[]) => {
    setFields(next);
    if (!hunt) return;
    try { await api(`/hunts/${hunt.id}/card-fields`, { method: "PUT", json: { fields: next } }); await refresh(); }
    catch (e) { toast((e as Error).message); }
  };
  useEffect(() => {
    const b = before.current;
    if (!b || !hunt) return;
    if (Date.now() > b.until) { before.current = null; return; }
    const added = hunt.columns.find((c) => !b.ids.has(c.id));
    if (added) { before.current = null; void save([...fields.filter((k) => k !== `col:${added.id}`), `col:${added.id}`]); }
  }, [hunt?.columns.length]);
  const openNew = (anchor: DOMRect) => {
    before.current = { ids: new Set(hunt?.columns.map((c) => c.id) ?? []), until: Date.now() + 10 * 60_000 };
    setPop({ kind: "form", anchor });
  };
  const shown = fields.map((k) => all.find((c) => c.key === k)).filter((c): c is ColDef => !!c);
  const move = async (id: string, stage: Company["stage"]) => { await api(`/companies/${id}`, { method: "PATCH", json: { stage } }); await refresh(); };
  return (
    <>
      <div className="topbar">
        <div className="topbar-title"><IconLayoutKanban size={16} /><span>Pipeline</span>{hunt && <><span className="crumb-sep">/</span><span className="muted" style={{ fontWeight: 400 }}>{hunt.name}</span></>}</div>
        <span className="spacer" /><span className="faint hide-sm">Drag a card to move it. Sending an email moves it to Contacted; a reply, to Replied.</span>
      </div>
      {hunt && (
        <div className="viewbar">
          <span className="faint" style={{ fontSize: 12 }}>{items.length} {items.length === 1 ? "company" : "companies"} that passed or are unclear</span>
          <span className="spacer" />
          <button className={`view-action ${pop?.kind === "fields" ? "pressed" : ""}`} onClick={(e) => setPop({ kind: "fields", anchor: e.currentTarget.getBoundingClientRect() })}><IconAdjustmentsHorizontal size={14} />Fields</button>
          <button ref={newBtn} className="view-action" style={{ color: "var(--accent-text)" }} onClick={(e) => openNew(e.currentTarget.getBoundingClientRect())}><IconPlus size={14} />New field</button>
        </div>
      )}
      <div className="board">
        {LANES.map((l) => {
          const cards = items.filter((c) => c.stage === l.key || (l.key === "kept" && c.stage === "with_founder"));
          return (
            <div key={l.key} className={`lane ${over === l.key ? "drop" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(l.key); }} onDragLeave={() => setOver(null)}
              onDrop={(e) => { setOver(null); const id = e.dataTransfer.getData("text/plain"); if (id) void move(id, l.key); }}>
              <div className="lane-head"><span className={`tag ${l.tone}`}>{l.label}</span><span className="faint tabular">{cards.length}</span></div>
              <div className="lane-body">
                {cards.map((c) => (
                  <div key={c.id} className="kcard" draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", c.id)} onClick={() => setOpen(c.id)}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, height: 26 }}><CompanyChip domain={c.domain} name={c.name} /></div>
                    {shown.map((col) => <div key={col.key} className="kfield card-field"><span className="card-label ellipsis" title={col.label}>{col.label}</span><span className="card-value">{<FieldValue c={c} col={col} />}</span></div>)}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {pop?.kind === "fields" && <CardFields anchor={pop.anchor} all={all} fields={fields} onClose={() => setPop(null)} onSave={save}
        onNew={() => openNew(newBtn.current?.getBoundingClientRect() ?? pop.anchor)} />}
      {pop?.kind === "form" && <ColumnForm anchor={pop.anchor} onClose={() => setPop(null)} />}
      {open && <CompanyPanel id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Which fields show on cards: eye to show or hide, drag to reorder. */
function CardFields({ anchor, all, fields, onClose, onSave, onNew }: { anchor: DOMRect; all: ColDef[]; fields: string[]; onClose: () => void; onSave: (f: string[]) => void; onNew: () => void }) {
  const [order, setOrder] = useState(() => fields.filter((k) => all.some((c) => c.key === k)));
  const [drag, setDrag] = useState<string | null>(null);
  const label = (k: string) => all.find((c) => c.key === k);
  const hidden = all.filter((c) => !order.includes(c.key));
  const commit = (next: string[]) => { setOrder(next); onSave(next); };
  const kindHint = (c: ColDef) => (c.kind === "custom" && c.column ? c.column.type.replace("_", " ") : null);
  return (
    <Popover anchor={anchor} onClose={onClose} width={280} align="right">
      <div className="menu-title">Shown on cards · drag to reorder</div>
      {order.length === 0 && <div className="menu-note">Only the company name shows. Pick fields below.</div>}
      {order.map((k) => {
        const c = label(k)!;
        return (
          <div key={k} className={`menu-item field-row ${drag === k ? "dragging" : ""}`} draggable
            onDragStart={(e) => { setDrag(k); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", k); }}
            onDragOver={(e) => { e.preventDefault(); if (!drag || drag === k) return; const next = order.filter((x) => x !== drag); next.splice(order.indexOf(k), 0, drag); setOrder(next); }}
            onDragEnd={() => { if (drag) { setDrag(null); if (order.join() !== fields.join()) onSave(order); } }}>
            <IconGripVertical size={13} className="grip" />
            <span className="ellipsis">{c.label}{kindHint(c) && <span className="faint"> · {kindHint(c)}</span>}</span>
            <button className="icon-btn" style={{ marginLeft: "auto" }} title="Hide from cards" onClick={() => commit(order.filter((x) => x !== k))}><IconEye size={14} /></button>
          </div>
        );
      })}
      {hidden.length > 0 && <><div className="menu-sep" /><div className="menu-title">Hidden</div></>}
      <div style={{ maxHeight: 240, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 }}>
        {hidden.map((c) => (
          <button key={c.key} className="menu-item field-row" onClick={() => commit([...order, c.key])} title="Show on cards">
            <span style={{ width: 13 }} /><span className="ellipsis faint">{c.label}</span><IconEyeOff size={14} style={{ marginLeft: "auto", color: "var(--font-light)" }} />
          </button>
        ))}
      </div>
      <div className="menu-sep" />
      <button className="menu-item accent" onClick={() => { onClose(); onNew(); }}><IconPlus size={14} />New field<span className="menu-hint">also adds a table column</span></button>
    </Popover>
  );
}

/** The old name; the route /app/review redirects to /app/pipeline. */
export const Review = Pipeline;
