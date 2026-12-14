// The table's columns, and the menus that change them (Twenty's pattern): a + at the end of the
// header adds one, a click on a header opens that column's menu, and Fields lists every column
// with a switch. A column you add is a name and one question; Scout fills it for every company.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  IconAlignLeft, IconArrowLeft, IconArrowRight, IconArrowsSort, IconBuildingSkyscraper, IconCash, IconEdit, IconEye, IconEyeOff, IconFilter,
  IconHash, IconListCheck, IconListDetails, IconMapPin, IconPlus, IconRefresh, IconSearch, IconSparkles, IconStack2, IconTarget, IconToggleLeft, IconTrash, IconUsers,
  IconTag, IconTags, IconCurrencyDollar, IconCalendar, IconLink, IconMail, IconPhone, IconStar, IconNote, IconUserCircle, IconUsersGroup, IconCalendarEvent, IconTrendingUp, IconClock, IconX,
  IconBrandLinkedin,
} from "@tabler/icons-react";
import { api, ApiError, KNOWN_FIELDS, MANUAL_TYPES, type Column, type ColumnDraft, type ColumnType, type Hunt } from "../lib/api";
import { useStore } from "../lib/store";
import { Check, Spinner } from "./bits";

export type ColKind = "sells" | "stage" | "raised" | "hq" | "linkedin" | "rule" | "provider" | "custom" | "known" | "people" | "crm" | "fit" | "why";
export interface ColDef { key: string; kind: ColKind; label: string; width: number; icon: ReactNode; question?: string; rule?: string; ruleIndex?: number; column?: Column }

/** Every kind of column, in the order the picker shows them (Twenty's field types, minus what a lead table doesn't need). */
export const KINDS: { type: ColumnType; label: string; group: "scout" | "you"; hint: string }[] = [
  { type: "text", label: "Text", group: "scout", hint: "A short answer" },
  { type: "number", label: "Number", group: "scout", hint: "Sorts and filters as a number" },
  { type: "yes_no", label: "Yes or no", group: "scout", hint: "Yes or No, with a few words" },
  { type: "select", label: "Select", group: "scout", hint: "One of your options" },
  { type: "multi_select", label: "Multi-select", group: "scout", hint: "Any of your options" },
  { type: "money", label: "Money", group: "scout", hint: "An amount, like $49/month" },
  { type: "date", label: "Date", group: "scout", hint: "A day, a month or a year" },
  { type: "link", label: "Link", group: "scout", hint: "A page on their site" },
  { type: "email", label: "Email", group: "scout", hint: "An address on their site" },
  { type: "phone", label: "Phone", group: "scout", hint: "A number on their site" },
  { type: "rating", label: "Rating", group: "scout", hint: "1 to 5, with the quote" },
  { type: "notes", label: "Notes", group: "you", hint: "Free text you type" },
  { type: "owner", label: "Owner", group: "you", hint: "Who on your team has it" },
];
export const TYPE_ICON: Record<ColumnType, ReactNode> = {
  text: <IconAlignLeft size={16} />, number: <IconHash size={16} />, yes_no: <IconToggleLeft size={16} />, list: <IconListDetails size={16} />,
  select: <IconTag size={16} />, multi_select: <IconTags size={16} />, money: <IconCurrencyDollar size={16} />, date: <IconCalendar size={16} />, link: <IconLink size={16} />,
  email: <IconMail size={16} />, phone: <IconPhone size={16} />, rating: <IconStar size={16} />, notes: <IconNote size={16} />, owner: <IconUserCircle size={16} />,
};
export const TYPE_LABEL: Record<ColumnType, string> = Object.fromEntries([...KINDS.map((k) => [k.type, k.label]), ["list", "List"]]) as Record<ColumnType, string>;
const WIDTH: Partial<Record<ColumnType, number>> = { number: 104, yes_no: 150, rating: 112, money: 130, date: 120, select: 150, phone: 150, owner: 130 };
const KNOWN_ICON: Record<string, ReactNode> = { headcount: <IconUsersGroup size={16} />, founded: <IconCalendarEvent size={16} />, last_round: <IconTrendingUp size={16} />, last_round_date: <IconClock size={16} /> };

/** Every column of a hunt's table, in order, hidden ones included. "Company" is always shown first and not listed. */
export function tableColumns(h: Hunt | null): ColDef[] {
  const must = h?.must_haves ?? [];
  const cols: ColDef[] = [
    { key: "sells", kind: "sells", label: "What they sell", width: 250, icon: <IconAlignLeft size={16} /> },
    { key: "stage", kind: "stage", label: "Stage", width: 112, icon: <IconCash size={16} /> },
    { key: "raised", kind: "raised", label: "Raised", width: 92, icon: <IconCash size={16} /> },
    { key: "hq", kind: "hq", label: "HQ", width: 150, icon: <IconMapPin size={16} /> },
    { key: "linkedin", kind: "linkedin", label: "LinkedIn", width: 190, icon: <IconBrandLinkedin size={16} /> },
    ...must.map((m, i): ColDef => ({ key: `rule:${i}`, kind: "rule", label: h?.must_labels?.[i] || m.split(/\s+/).slice(0, 3).join(" "), width: 132, icon: <IconListCheck size={16} />, rule: m, ruleIndex: i, question: m })),
    { key: "provider", kind: "provider", label: h?.provider?.label ?? "Built with", width: 150, icon: <IconStack2 size={16} />, question: h?.provider?.question },
    ...(h?.columns ?? []).map((c): ColDef => ({ key: `col:${c.id}`, kind: c.known ? "known" : "custom", label: c.label, width: c.known ? 120 : WIDTH[c.type] ?? 160, icon: c.known ? KNOWN_ICON[c.known] ?? <IconCash size={16} /> : TYPE_ICON[c.type] ?? <IconSparkles size={16} />, question: c.question, column: c })),
    { key: "people", kind: "people", label: "People", width: 120, icon: <IconUsers size={16} /> },
    { key: "crm", kind: "crm", label: "CRM", width: 130, icon: <IconStack2 size={16} /> },
    { key: "fit", kind: "fit", label: "Fit", width: 64, icon: <IconTarget size={16} /> },
    { key: "why", kind: "why", label: "Why them", width: 320, icon: <IconSparkles size={16} /> },
  ];
  return orderBy(cols, h?.col_order);
}

/** Puts columns in your saved order. A key you never placed (a new column, say) stays right after the column it follows by default. */
function orderBy(cols: ColDef[], order: string[] | null | undefined): ColDef[] {
  if (!order?.length) return cols;
  const byKey = new Map(cols.map((c) => [c.key, c]));
  const out: ColDef[] = [...new Set(order)].map((k) => byKey.get(k)).filter((c): c is ColDef => !!c);
  const placed = new Set(out.map((c) => c.key));
  cols.forEach((c, i) => {
    if (placed.has(c.key)) return;
    const before = i > 0 ? cols[i - 1]!.key : null;
    const at = before ? out.findIndex((x) => x.key === before) : -1;
    out.splice(at + 1, 0, c);
    placed.add(c.key);
  });
  return out;
}

/** Moves one column key next to another (before or after it) and returns the full new order. */
export function moveKey(keys: string[], key: string, target: string, side: "before" | "after"): string[] {
  if (key === target) return keys;
  const next = keys.filter((k) => k !== key);
  const at = next.indexOf(target);
  if (at < 0) return keys;
  next.splice(side === "before" ? at : at + 1, 0, key);
  return next;
}

/** Saves the order of every column (hidden ones too). */
export const saveOrder = (huntId: string, order: string[]) => saveView(huntId, { order });

/** "https://www.linkedin.com/company/pally/" → "company/pally". */
export const shortLinkedin = (url: string) => url.replace(/^https?:\/\/([a-z]{2,3}\.)?(www\.)?linkedin\.com\/?/i, "").replace(/\/$/, "") || "linkedin.com";

/** A menu pinned to the element that opened it. It stays inside the window and closes on Esc or a click outside. */
export function Popover({ anchor, onClose, width = 260, children, align = "left" }: { anchor: DOMRect; onClose: () => void; width?: number; children: ReactNode; align?: "left" | "right" }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: align === "right" ? anchor.right - width : anchor.left, top: anchor.bottom + 4 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const left = Math.max(8, Math.min((align === "right" ? anchor.right - width : anchor.left), window.innerWidth - width - 8));
    const top = anchor.bottom + 4 + h > window.innerHeight - 8 ? Math.max(8, anchor.top - h - 4) : anchor.bottom + 4;
    setPos({ left, top });
  }, [anchor, width, align]);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    const t = setTimeout(() => addEventListener("mousedown", down), 0);
    addEventListener("keydown", key, true);
    return () => { clearTimeout(t); removeEventListener("mousedown", down); removeEventListener("keydown", key, true); };
  }, [onClose]);
  return <div ref={ref} className="menu popover" style={{ position: "fixed", left: pos.left, top: pos.top, width }} onClick={(e) => e.stopPropagation()}>{children}</div>;
}

const saveView = (huntId: string, body: { hidden?: string[]; order?: string[] }) => api(`/hunts/${huntId}/view`, { method: "PUT", json: body });

/** The + menu (Twenty's "Select a field type"): every kind of column, data Scout already has, hidden columns and ideas for this hunt. */
export function PlusMenu({ anchor, onClose, onNew }: { anchor: DOMRect; onClose: () => void; onNew: (draft?: ColumnDraft) => void }) {
  const { hunt, refresh, toast } = useStore();
  const [find, setFind] = useState("");
  const [ideas, setIdeas] = useState<ColumnDraft[] | null>(null);
  const [ideasErr, setIdeasErr] = useState<string | null>(null);
  useEffect(() => {
    if (!hunt) return;
    let live = true;
    api<{ ideas: ColumnDraft[] }>(`/hunts/${hunt.id}/column-ideas`).then((r) => live && setIdeas(r.ideas)).catch((e) => live && setIdeasErr((e as Error).message));
    return () => { live = false; };
  }, [hunt?.id]);
  if (!hunt) return null;
  const hidden = new Set(hunt.hidden_cols ?? []);
  const cols = tableColumns(hunt);
  const match = (s: string) => !find.trim() || s.toLowerCase().includes(find.trim().toLowerCase());
  const known = KNOWN_FIELDS.filter((k) => !hunt.columns.some((c) => c.known === k.field) && match(k.label));
  const hiddenCols = cols.filter((c) => hidden.has(c.key) && match(c.label));
  const freshIdeas = (ideas ?? []).filter((i) => !hunt.columns.some((c) => c.label.toLowerCase() === i.label.toLowerCase()) && match(i.label));
  const kinds = KINDS.filter((k) => match(k.label));
  const addKnown = async (field: string, label: string) => {
    try { await api(`/hunts/${hunt.id}/columns`, { method: "POST", json: { known: field } }); toast(`${label} added`); onClose(); await refresh(); }
    catch (e) { toast((e as Error).message); }
  };
  const show = async (key: string, label: string) => { await saveView(hunt.id, { hidden: [...hidden].filter((k) => k !== key) }); toast(`${label} shown`); onClose(); await refresh(); };
  const grid = (group: "scout" | "you") => (
    <div className="kind-grid">
      {kinds.filter((k) => k.group === group).map((k) => (
        <button key={k.type} className="kind" title={k.hint} onClick={() => onNew({ label: "", question: "", type: k.type })}>{TYPE_ICON[k.type]}<span>{k.label}</span></button>
      ))}
    </div>
  );
  return (
    <Popover anchor={anchor} onClose={onClose} width={384} align="right">
      <div className="menu-search"><IconSearch size={14} /><input autoFocus placeholder="Search a kind or a column" value={find} onChange={(e) => setFind(e.target.value)} /></div>
      {kinds.some((k) => k.group === "scout") && <><div className="menu-title">Scout finds it on their site</div>{grid("scout")}</>}
      {kinds.some((k) => k.group === "you") && <><div className="menu-title">You fill it · free</div>{grid("you")}</>}
      {known.length > 0 && <div className="menu-title">Already known · free</div>}
      {known.length > 0 && <div className="kind-grid">{known.map((k) => <button key={k.field} className="kind" onClick={() => addKnown(k.field, k.label)}>{KNOWN_ICON[k.field] ?? <IconPlus size={14} />}<span>{k.label}</span></button>)}</div>}
      {hiddenCols.length > 0 && <div className="menu-title">Hidden</div>}
      {hiddenCols.map((c) => <button key={c.key} className="menu-item" onClick={() => show(c.key, c.label)}><IconEye size={14} /><span className="ellipsis">{c.label}</span><span className="menu-hint">Show</span></button>)}
      <div className="menu-title">Ideas for this hunt</div>
      {!ideas && !ideasErr && <div className="menu-note"><Spinner size={11} />Your AI is thinking of a few</div>}
      {ideasErr && <div className="menu-note">No ideas right now. {ideasErr.slice(0, 80)}</div>}
      {ideas && freshIdeas.length === 0 && <div className="menu-note">No more ideas. Pick a kind above.</div>}
      {freshIdeas.map((i) => <button key={i.label} className="menu-item" title={i.question} onClick={() => onNew(i)}>{TYPE_ICON[i.type] ?? <IconSparkles size={14} />}<span className="ellipsis">{i.label}</span><span className="menu-hint">{TYPE_LABEL[i.type] ?? "Your AI"}</span></button>)}
    </Popover>
  );
}

type Fill = "all" | "try5" | "new";

/** New column (or edit one), Twenty's two steps in one card: the kind, then its settings. Adding asks how many companies to fill now. */
export function ColumnForm({ anchor, onClose, draft, edit }: { anchor: DOMRect; onClose: () => void; draft?: ColumnDraft | null; edit?: Column }) {
  const { hunt, companies, refresh, toast } = useStore();
  const [label, setLabel] = useState(edit?.label ?? draft?.label ?? "");
  const [question, setQuestion] = useState(edit?.question ?? draft?.question ?? "");
  const [type, setType] = useState<ColumnType>(edit?.type ?? draft?.type ?? "text");
  const [options, setOptions] = useState<string[]>(edit?.options ?? draft?.options ?? []);
  const [opt, setOpt] = useState("");
  const [manual, setManual] = useState(!!edit?.manual || MANUAL_TYPES.includes(edit?.type ?? draft?.type ?? "text"));
  const [fill, setFill] = useState<Fill>("all");
  const [kindOpen, setKindOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!hunt) return null;
  const n = companies.filter((c) => c.status === "passed" || c.status === "unclear").length;
  const known = !!edit?.known;
  const mustManual = MANUAL_TYPES.includes(type);
  const isManual = mustManual || manual;
  const choosy = type === "select" || type === "multi_select";
  const refill = !!edit && !known && !isManual && (question.trim() !== edit.question || type !== edit.type || JSON.stringify(options) !== JSON.stringify(edit.options ?? []));
  const showFill = !known && !isManual && (!edit || refill) && n > 0;
  const addOpt = () => { const v = opt.trim(); if (v && !options.some((o) => o.toLowerCase() === v.toLowerCase())) setOptions([...options, v]); setOpt(""); };
  const fillNote = fill === "all" ? `About ${n} AI ${n === 1 ? "call" : "calls"}, at most ${n * 2} Firecrawl.` : fill === "try5" ? `Check the answers, then fill the rest.` : "Nothing runs now.";
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const json = { label, question, type, options: choosy ? options : undefined, manual: isManual, fill };
      const r = edit
        ? await api<{ runId: string | null; queued: boolean }>(`/hunts/${hunt.id}/columns/${edit.id}`, { method: "PATCH", json })
        : await api<{ runId: string | null; queued: boolean }>(`/hunts/${hunt.id}/columns`, { method: "POST", json });
      const m = Math.min(n, fill === "try5" ? 5 : n);
      toast(r.runId ? (r.queued ? `${label} saved. Scout fills it when the current run ends.` : `Filling ${label} for ${m} ${m === 1 ? "company" : "companies"}`) : `${label} saved`);
      onClose();
      await refresh();
    } catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); setBusy(false); }
  };
  const ready = !!label.trim() && (known || isManual || question.trim().length >= 6) && (!choosy || options.length >= 2);
  return (
    <Popover anchor={anchor} onClose={onClose} width={380} align="right">
      <form className="col-form" onSubmit={(e) => { e.preventDefault(); if (ready) void submit(); }}>
        <div className="col-form-head">
          {known ? null : TYPE_ICON[type]}
          <span className="col-form-title">{edit ? `Edit ${edit.label}` : `New column · ${TYPE_LABEL[type]}`}</span>
          <span className="spacer" />
          {!known && <button type="button" className="link-btn" onClick={() => setKindOpen((o) => !o)}>Change kind</button>}
        </div>
        {kindOpen && (
          <div className="kind-grid" style={{ marginTop: -4 }}>
            {KINDS.map((k) => <button type="button" key={k.type} className={`kind ${type === k.type ? "on" : ""}`} onClick={() => { setType(k.type); setManual(k.group === "you"); setKindOpen(false); }}>{TYPE_ICON[k.type]}<span>{k.label}</span></button>)}
          </div>
        )}
        <label className="col-field"><span>Name</span><input className="input" autoFocus value={label} maxLength={40} placeholder={type === "select" ? "Pricing model" : type === "owner" ? "Owner" : type === "notes" ? "Notes" : "Free plan"} onChange={(e) => setLabel(e.target.value)} /></label>
        {!known && !mustManual && (
          <div className="col-field"><span>Who fills it</span>
            <div className="seg2"><button type="button" className={!manual ? "on" : ""} onClick={() => setManual(false)}>Scout, from their site</button><button type="button" className={manual ? "on" : ""} onClick={() => setManual(true)}>You</button></div>
          </div>
        )}
        {!known && !isManual && (
          <label className="col-field"><span>What should Scout find out?</span><textarea className="textarea" rows={2} value={question} maxLength={300} placeholder={type === "select" ? "How do they charge? Pick the closest option." : type === "rating" ? "How developer-friendly is their product?" : "Can people use it for free, or start a free trial?"} onChange={(e) => setQuestion(e.target.value)} /></label>
        )}
        {choosy && (
          <div className="col-field"><span>{isManual ? "Options" : "Options Scout can pick"}</span>
            <div className="opt-list">
              {options.map((o, i) => <span key={o} className={`tag ${["green", "purple", "blue", "amber", "gray", "red"][i % 6]}`} style={{ gap: 4 }}>{o}<button type="button" className="icon-btn" style={{ width: 14, height: 14, color: "inherit" }} onClick={() => setOptions(options.filter((x) => x !== o))}><IconX size={10} /></button></span>)}
              <input className="opt-input" value={opt} placeholder={options.length ? "+ Add option" : "Type an option, press Enter"} onChange={(e) => setOpt(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addOpt(); } }} onBlur={addOpt} />
            </div>
          </div>
        )}
        {showFill && (
          <div className="col-field"><span>{edit ? "Fill it again for" : "Fill it for"}</span>
            <div className="fill-choice">
              {([["all", `All ${n} now`, `Passed and unclear. About ${n} AI ${n === 1 ? "call" : "calls"}, at most ${n * 2} Firecrawl.`], ["try5", "Try 5 first", "Check the answers, then fill the rest."], ["new", "Only new companies", "Nothing runs now."]] as [Fill, string, string][])
                .filter(([k]) => k !== "try5" || n > 5).map(([k, t, d]) => (
                <button type="button" key={k} className={`fill-opt ${fill === k ? "on" : ""}`} onClick={() => setFill(k)}><span className="radio" /><span className="fill-text"><b>{t}</b><span>{d}</span></span></button>
              ))}
            </div>
          </div>
        )}
        {err && <span className="col-err">{err}</span>}
        <div className="col-actions">
          {!edit && !known && <span className="faint" style={{ fontSize: 12, flex: 1 }}>{isManual ? "Only you fill it. It costs nothing." : showFill ? fillNote : "Every new company gets this column."}</span>}
          <button type="button" className="btn md" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn md primary" disabled={busy || !ready}>{busy ? <Spinner size={12} /> : null}{edit ? "Save" : "Add column"}</button>
        </div>
      </form>
    </Popover>
  );
}

/** One column's menu. What it offers depends on the column: your own columns can be edited, moved, refilled and deleted. */
export function ColumnMenu({ col, anchor, onClose, onEdit, filters, fitMin, setFitMin }: {
  col: ColDef; anchor: DOMRect; onClose: () => void; onEdit: () => void;
  /** The fit cut-off ("Show fit 70 or more"), for the Fit column's menu. */
  fitMin?: number | null; setFitMin?: (n: number | null) => void;
  filters: { has: string[]; toggleHas: (key: string) => void; vendor: boolean; toggleVendor: () => void; people: boolean; togglePeople: () => void; rulesYes: string[]; toggleRule: (key: string) => void;
    countries: string[]; countryOptions: string[]; toggleCountry: (v: string) => void;
    match: Record<string, { op: "yes" | "is" | "min" | "has"; value?: string }>; setMatch: (key: string, m: { op: "yes" | "is" | "min" | "has"; value?: string } | null) => void };
}) {
  const { hunt, refresh, toast, sort, setSort, companies } = useStore();
  const [confirm, setConfirm] = useState(false);
  if (!hunt) return null;
  const hidden = new Set(hunt.hidden_cols ?? []);
  const own = col.column;
  // Move left / right jumps over hidden columns, then saves the order of every column.
  const keys = tableColumns(hunt).map((c) => c.key);
  const shown = keys.filter((k) => !hidden.has(k));
  const at = shown.indexOf(col.key);
  const empty = own && !own.known ? companies.filter((c) => (c.status === "passed" || c.status === "unclear") && !(c.extras ?? []).some((e) => (e.id === own.id || (!e.id && e.label === own.label)) && e.value)).length : 0;
  const leftOut = own && !own.known ? companies.filter((c) => c.status === "left_out" && !(c.extras ?? []).some((e) => (e.id === own.id || (!e.id && e.label === own.label)) && e.value)).length : 0;
  const act = async (fn: () => Promise<unknown>, msg?: string) => { try { await fn(); if (msg) toast(msg); onClose(); await refresh(); } catch (e) { toast((e as Error).message); } };
  const move = (d: -1 | 1) => act(() => saveOrder(hunt.id, moveKey(keys, col.key, shown[at + d]!, d < 0 ? "before" : "after")));
  const sortKey = own ? (`col:${own.id}` as const) : col.kind === "fit" ? "fit" : col.kind === "raised" ? "raised" : null;
  return (
    <Popover anchor={anchor} onClose={onClose} width={250}>
      {col.question && <div className="menu-question"><span>{col.kind === "rule" ? "Your rule" : col.kind === "known" ? "Already known" : "Your AI asks"}</span>{col.question}</div>}
      {own && !own.known && <button className="menu-item" onClick={() => { onClose(); onEdit(); }}><IconEdit size={14} />Edit question</button>}
      {own?.known && <button className="menu-item" onClick={() => { onClose(); onEdit(); }}><IconEdit size={14} />Rename</button>}
      {sortKey && <button className="menu-item" onClick={() => { setSort(sortKey); onClose(); }}><IconArrowsSort size={14} />Sort{sort === sortKey && <span className="menu-hint">On</span>}</button>}
      {own && <button className="menu-item" onClick={() => { filters.toggleHas(col.key); onClose(); }}><IconFilter size={14} />Only rows with a value{filters.has.includes(col.key) && <span className="menu-hint">On</span>}</button>}
      {own?.type === "yes_no" && <button className="menu-item" onClick={() => { filters.setMatch(col.key, filters.match[col.key]?.op === "yes" ? null : { op: "yes" }); onClose(); }}><IconFilter size={14} />Only "Yes"{filters.match[col.key]?.op === "yes" && <span className="menu-hint">On</span>}</button>}
      {(own?.type === "select" || own?.type === "multi_select") && (own.options ?? []).map((o) => <button key={o} className="menu-item" onClick={() => { const on = filters.match[col.key]?.op === "is" && filters.match[col.key]?.value === o; filters.setMatch(col.key, on ? null : { op: "is", value: o }); onClose(); }}><IconFilter size={14} />Only "{o}"{filters.match[col.key]?.value === o && <span className="menu-hint">On</span>}</button>)}
      {(own?.type === "number" || own?.type === "money" || own?.type === "rating" || own?.known === "headcount" || own?.known === "founded") && <MinFilter current={filters.match[col.key]?.value ?? ""} label={own.type === "rating" ? "At least (1 to 5)" : "At least"} onSet={(v) => { filters.setMatch(col.key, v ? { op: "min", value: v } : null); onClose(); }} />}
      {own && !["yes_no", "select", "multi_select", "number", "money", "rating"].includes(own.type) && !own.known && <MinFilter current={filters.match[col.key]?.op === "has" ? filters.match[col.key]?.value ?? "" : ""} label="Contains" placeholder="any text" numeric={false} onSet={(v) => { filters.setMatch(col.key, v ? { op: "has", value: v } : null); onClose(); }} />}
      {col.kind === "hq" && filters.countryOptions.map((v) => <button key={v} className="menu-item" onClick={() => filters.toggleCountry(v)}><Check on={filters.countries.includes(v)} /><span className="ellipsis">{v}</span></button>)}
      {col.kind === "rule" && <button className="menu-item" onClick={() => { filters.toggleRule(col.key); onClose(); }}><IconFilter size={14} />Only "Yes"{filters.rulesYes.includes(col.key) && <span className="menu-hint">On</span>}</button>}
      {col.kind === "provider" && <button className="menu-item" onClick={() => { filters.toggleVendor(); onClose(); }}><IconFilter size={14} />Only named ones{filters.vendor && <span className="menu-hint">On</span>}</button>}
      {col.kind === "people" && <button className="menu-item" onClick={() => { filters.togglePeople(); onClose(); }}><IconFilter size={14} />Only people found{filters.people && <span className="menu-hint">On</span>}</button>}
      {col.kind === "fit" && setFitMin && fitMin !== 70 && <button className="menu-item" onClick={() => { setFitMin(70); onClose(); }}><IconFilter size={14} />Show fit 70 or more</button>}
      {col.kind === "fit" && setFitMin && fitMin != null && <button className="menu-item" onClick={() => { setFitMin(null); onClose(); }}><IconFilter size={14} />Show every fit<span className="menu-hint">now {fitMin}+</span></button>}
      {at > 0 && <button className="menu-item" onClick={() => move(-1)}><IconArrowLeft size={14} />Move left</button>}
      {at >= 0 && at < shown.length - 1 && <button className="menu-item" onClick={() => move(1)}><IconArrowRight size={14} />Move right</button>}
      <div className="menu-sep" />
      {own && !own.known && !own.manual && <button className="menu-item" disabled={!empty} onClick={() => act(() => api(`/hunts/${hunt.id}/columns/${own.id}/fill`, { method: "POST", json: {} }), `Filling ${empty} empty ${empty === 1 ? "cell" : "cells"}`)}><IconRefresh size={14} />{own.fillFrom ? "Fill the rest" : "Fill empty cells"}<span className="menu-hint">{empty || "none"}</span></button>}
      {own && !own.known && !own.manual && leftOut > 0 && <button className="menu-item" onClick={() => act(() => api(`/hunts/${hunt.id}/columns/${own.id}/fill`, { method: "POST", json: { leftOut: true } }), `Filling ${own.label} for left-out companies too`)}><IconRefresh size={14} />Fill left-out companies too<span className="menu-hint">{leftOut}</span></button>}
      <button className="menu-item" onClick={() => act(() => saveView(hunt.id, { hidden: [...hidden, col.key] }), `${col.label} hidden`)}><IconEyeOff size={14} />Hide<span className="menu-hint">keeps values</span></button>
      {own && (confirm
        ? <button className="menu-item danger" onClick={() => act(() => api(`/hunts/${hunt.id}/columns/${own.id}`, { method: "DELETE" }), `${col.label} deleted · in Recently deleted for 30 days`)}><IconTrash size={14} />Delete it? You can bring it back</button>
        : <button className="menu-item danger" onClick={() => setConfirm(true)}><IconTrash size={14} />Delete column</button>)}
    </Popover>
  );
}

/** Every column with a switch, like Twenty's Fields. Hiding keeps the values. */
export function FieldsMenu({ anchor, onClose, onAdd }: { anchor: DOMRect; onClose: () => void; onAdd: () => void }) {
  const { hunt, refresh } = useStore();
  const [hidden, setHidden] = useState(() => new Set(hunt?.hidden_cols ?? []));
  if (!hunt) return null;
  const flip = async (key: string) => {
    const next = new Set(hidden);
    if (next.has(key)) next.delete(key); else next.add(key);
    setHidden(next);
    await saveView(hunt.id, { hidden: [...next] });
    await refresh();
  };
  return (
    <Popover anchor={anchor} onClose={onClose} width={260} align="right">
      <div className="menu-title">Columns</div>
      <div className="menu-item" style={{ color: "var(--font-tertiary)" }}><IconBuildingSkyscraper size={14} />Company<span className="menu-hint">Always</span></div>
      <div style={{ maxHeight: 360, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 }}>
        {tableColumns(hunt).map((c) => (
          <button key={c.key} className="menu-item" onClick={() => flip(c.key)}><Check on={!hidden.has(c.key)} /><span className="ellipsis">{c.label}</span>{(c.kind === "custom" || c.kind === "known") && <span className="menu-hint">Yours</span>}</button>
        ))}
      </div>
      <div className="menu-sep" />
      <button className="menu-item accent" onClick={() => { onClose(); onAdd(); }}><IconPlus size={14} />New column</button>
    </Popover>
  );
}

function MinFilter({ current, label, onSet, placeholder = "any", numeric = true }: { current: string; label: string; onSet: (v: string) => void; placeholder?: string; numeric?: boolean }) {
  const [v, setV] = useState(current);
  return (
    <form className="menu-item" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); onSet(v.trim()); }}>
      <IconFilter size={14} /><span>{label}</span>
      <input className="input" style={{ width: numeric ? 70 : 120, height: 24, marginLeft: "auto" }} value={v} inputMode={numeric ? "decimal" : "text"} onChange={(e) => setV(e.target.value)} placeholder={placeholder} />
    </form>
  );
}
