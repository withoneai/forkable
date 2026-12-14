import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { IconAlertTriangle, IconArrowsSort, IconBuildingSkyscraper, IconColumns3, IconFilter, IconMessageCircle, IconPlayerPlay, IconPlus, IconTarget, IconUsers, IconX, IconArrowRight, IconCheck, IconDots, IconClockPause, IconMail, IconCloudUpload, IconCopy, IconDownload, IconLayoutList, IconStarFilled, IconStar, IconExternalLink, IconBan, IconSchool } from "@tabler/icons-react";
import { api, download, extraFor, fmtMoney, type Column, type ColumnDraft, type Company, type Playbook, type SavedView } from "../lib/api";
import { appLogo } from "../components/AppsDialog";
import { AddCompanyDialog, FindMorePopover, HuntEditDialog, HuntMenu, PushDialog } from "../components/Dialogs";
import { CrmCell } from "./People";
import { Popover } from "../components/Columns";
import { useStore, type SortKey } from "../lib/store";
import { Check, CompanyChip, Sk, Spinner, StageTag } from "../components/bits";
import { CompanyPanel } from "../components/CompanyPanel";
import { LastRun, RunStrip } from "../components/RunBar";
import { ColumnForm, ColumnMenu, FieldsMenu, moveKey, PlusMenu, saveOrder, shortLinkedin, tableColumns, type ColDef } from "../components/Columns";
import { CompetitorDialog } from "../components/Competitors";
import { TeachFit } from "../components/TeachFit";

type Tab = "passed" | "unclear" | "left_out" | "competitors" | "all";
const TAB_LABEL: Record<Tab, string> = { passed: "Passed", unclear: "Unclear", left_out: "Left out", competitors: "Competitors", all: "All" };
type Pop = { kind: "plus" | "fields" | "more" | "find" | "push" | "views"; anchor: DOMRect } | { kind: "form"; anchor: DOMRect; edit?: Column; draft?: ColumnDraft | null } | { kind: "col"; anchor: DOMRect; col: ColDef };
type Match = { op: "yes" | "is" | "min" | "has"; value?: string };
type Filters = { stages: string[]; countries: string[]; vendor: boolean; people: boolean; has: string[]; rulesYes: string[]; match: Record<string, Match> };
const NO_FILTERS: Filters = { stages: [], countries: [], vendor: false, people: false, has: [], rulesYes: [], match: {} };
const num = (v: string | null | undefined) => { if (v == null) return null; const n = parseFloat(String(v).replace(/,/g, "").replace(/[^\d.]/g, "")); return Number.isFinite(n) ? n * (/\d\s*k\b/i.test(String(v)) ? 1e3 : /\d\s*m\b/i.test(String(v)) ? 1e6 : 1) : null; };

/** The value a column sorts on: numbers as numbers, an answer before no answer. */
function sortValue(c: Company, col: Column): number | string | null {
  if (col.known) { const v = c[col.known]; return v == null ? null : typeof v === "number" ? v : String(v); }
  const v = extraFor(c.extras, col)?.value;
  if (!v) return null;
  if (col.type === "number" || col.type === "money" || col.type === "rating") return num(v);
  if (col.type === "yes_no") return /^yes/i.test(v) ? 1 : 0;
  return v.toLowerCase();
}
const hasValue = (c: Company, col: Column) => sortValue(c, col) != null;

export function Companies() {
  const { hunt, huntId, companies, people, run, refresh, toast, loaded, chatFilter, setChatFilter, sort, setSort, openId: open, setOpenId: setOpen, setView, columnDraft, setColumnDraft, chatOpen, setChatOpen, cutoff, setCompose } = useStore();
  const [dialog, setDialog] = useState<{ kind: "edit"; focus: "name" | "rules" } | { kind: "add" } | { kind: "push"; platform: "hubspot" | "attio" } | { kind: "competitor" } | { kind: "teach" } | null>(null);
  // The fit cut-off from your Playbook: passed and unclear rows under it are hidden.
  const [fitMin, setFitMinRaw] = useState<number | null>(null);
  useEffect(() => { void api<Playbook>("/playbook").then((p) => setFitMinRaw(p.fitMin ?? null)).catch(() => {}); }, []);
  // Dragging a column header: which one, and where it would land. The new order shows at once, before the save comes back.
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ key: string; side: "before" | "after"; x: number } | null>(null);
  const [localOrder, setLocalOrder] = useState<string[] | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  const [viewName, setViewName] = useState("");
  const [seenRun, setSeenRun] = useState<string | null>(null);
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>("passed");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  useEffect(() => { setFilters(NO_FILTERS); setViewId(null); setPicked(new Set()); }, [huntId]);
  const [menu, setMenu] = useState<"filter" | "sort" | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const [hideNext, setHideNext] = useState(false);
  const plusRef = useRef<HTMLDivElement>(null);
  const running = run?.status === "running";
  useEffect(() => { setLocalOrder(null); }, [huntId, (hunt?.col_order ?? []).join(",")]);
  const allCols = tableColumns(hunt && localOrder ? { ...hunt, col_order: localOrder } : hunt);
  const hidden = new Set(hunt?.hidden_cols ?? []);
  const cols = allCols.filter((c) => !hidden.has(c.key));
  const providerLabel = hunt?.provider?.label ?? "Built with";
  const working = (c: Company) => c.status === "found" || c.status === "reading" || c.status === "judging";
  const underCut = (c: Company) => fitMin != null && c.fit != null && c.fit < fitMin && (c.status === "passed" || c.status === "unclear");
  const counts = useMemo(() => ({
    passed: companies.filter((c) => c.status === "passed" && !underCut(c)).length,
    unclear: companies.filter((c) => (c.status === "unclear" || c.status === "error") && !underCut(c)).length,
    left_out: companies.filter((c) => c.status === "left_out" && !c.competitor).length,
    competitors: companies.filter((c) => c.competitor).length,
    all: companies.length,
  }), [companies, fitMin]);

  // A card in the chat can show a set of companies: switch to All so every one of them is there.
  useEffect(() => { if (chatFilter) setTab("all"); }, [chatFilter]);
  // A column the chat proposed opens in the form, to edit before adding.
  useEffect(() => {
    if (!columnDraft) return;
    const anchor = plusRef.current?.getBoundingClientRect() ?? new DOMRect(window.innerWidth - (chatOpen ? 420 : 40), 120, 0, 0);
    setPop({ kind: "form", anchor, draft: columnDraft });
    setColumnDraft(null);
  }, [columnDraft]);

  const colOf = (key: string) => allCols.find((c) => c.key === key);
  const inTab = companies.filter((c) => chatFilter ? chatFilter.ids.includes(c.id) : tab === "all" ? true : tab === "passed" ? c.status === "passed" || (running && run?.phase !== "fill" && working(c)) : tab === "unclear" ? c.status === "unclear" || c.status === "error" : tab === "competitors" ? c.competitor : c.status === "left_out" && !c.competitor);
  const cutHidden = !chatFilter && (tab === "passed" || tab === "unclear") ? inTab.filter(underCut).length : 0;
  const rows = inTab
    .filter((c) => chatFilter || (tab !== "passed" && tab !== "unclear") || !underCut(c))
    .filter((c) => !filters.stages.length || filters.stages.includes(c.stage_name ?? "Unknown"))
    .filter((c) => !filters.countries.length || filters.countries.includes(c.country ?? "Unknown"))
    .filter((c) => !filters.vendor || (c.built_with && c.built_with !== "Not seen"))
    .filter((c) => !filters.people || (c.people?.length ?? 0) > 0)
    .filter((c) => filters.has.every((k) => { const col = colOf(k)?.column; return !col || hasValue(c, col); }))
    .filter((c) => filters.rulesYes.every((k) => { const i = colOf(k)?.ruleIndex ?? -1; return i < 0 || (c.rules.find((x) => x.rule === colOf(k)?.rule) ?? c.rules[i])?.verdict === "pass"; }))
    .filter((c) => Object.entries(filters.match).every(([k, m]) => {
      const col = colOf(k)?.column; if (!col) return true;
      const v = col.known ? (c[col.known] == null ? null : String(c[col.known])) : extraFor(c.extras, col)?.value ?? null;
      if (m.op === "yes") return !!v && /^yes/i.test(v);
      if (m.op === "is") return !!v && v.split(/\s*,\s*/).some((x) => x.toLowerCase() === (m.value ?? "").toLowerCase());
      if (m.op === "has") return !!v && v.toLowerCase().includes((m.value ?? "").toLowerCase());
      if (m.op === "min") { const n = num(v), min = num(m.value); return min == null || (n != null && n >= min); }
      return true;
    }))
    .sort((a, b) => {
      if (sort.startsWith("col:")) {
        const col = hunt?.columns.find((x) => `col:${x.id}` === sort);
        if (col) {
          const va = sortValue(a, col), vb = sortValue(b, col);
          if (va == null || vb == null) return va == null && vb == null ? (b.fit ?? -1) - (a.fit ?? -1) : va == null ? 1 : -1;
          return typeof va === "number" && typeof vb === "number" ? vb - va : String(va).localeCompare(String(vb));
        }
      }
      return sort === "raised" ? Number(b.funding_total ?? 0) - Number(a.funding_total ?? 0) : sort === "name" ? a.name.localeCompare(b.name) : sort === "newest" ? b.created_at.localeCompare(a.created_at) : (b.fit ?? -1) - (a.fit ?? -1);
    });
  const stageOptions = [...new Set(inTab.map((c) => c.stage_name ?? "Unknown"))];
  const countryOptions = [...new Set(inTab.map((c) => c.country ?? "Unknown"))].sort();
  const active = filters.stages.length + filters.countries.length + (filters.vendor ? 1 : 0) + (filters.people ? 1 : 0) + filters.has.length + filters.rulesYes.length + Object.keys(filters.match).length;
  const flip = (k: "stages" | "countries" | "has" | "rulesYes", v: string) => setFilters((f) => ({ ...f, [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] }));
  const needPeople = companies.filter((c) => c.status === "passed" && c.people_status === "none").length;
  const somePeople = companies.some((c) => c.status === "passed" && c.people_status !== "none");

  // Tell the chat which companies are on screen.
  const idsKey = rows.map((r) => r.id).join(",");
  const viewLabel = chatFilter ? `"${chatFilter.label}"` : `the ${TAB_LABEL[tab]} tab`;
  useEffect(() => { setView({ tab, label: viewLabel, ids: rows.map((r) => r.id) }); }, [idsKey, viewLabel]);
  useEffect(() => () => setView(null), []);

  if (!loaded) return <div className="empty"><Spinner size={18} /><p>Loading your hunts and leads…</p></div>;
  if (!huntId) return (
    <div className="empty">
      <IconTarget size={28} style={{ color: "var(--font-light)" }} />
      <h2>Who do you want to find?</h2>
      <p>Describe the companies you sell to in one sentence. Scout finds them, reads their sites, and checks each one against your rules with a quote you can verify.</p>
      <button className="btn lg primary" onClick={() => nav("/app/hunts/new")}><IconPlus size={16} />New hunt</button>
    </div>
  );

  const setFitMin = async (n: number | null) => {
    const was = fitMin;
    setFitMinRaw(n);
    try { await api("/playbook/fit-min", { method: "PUT", json: { fitMin: n } }); toast(n == null ? "Showing every fit" : `Showing fit ${n} or more`); }
    catch (e) { setFitMinRaw(was); toast((e as Error).message); }
  };
  const saveColOrder = async (order: string[]) => {
    if (!huntId) return;
    setLocalOrder(order);
    try { await saveOrder(huntId, order); await refresh(); }
    catch (e) { setLocalOrder(null); toast((e as Error).message); }
  };
  const endDrag = () => { setDrag(null); setDrop(null); };
  const dragOver = (e: React.DragEvent<HTMLDivElement>, key: string) => {
    if (!drag || drag === key) { if (drop) setDrop(null); return; }
    e.preventDefault(); e.dataTransfer.dropEffect = "move";
    const el = e.currentTarget, r = el.getBoundingClientRect();
    const side = e.clientX < r.left + r.width / 2 ? "before" : "after";
    const x = el.offsetLeft + (side === "after" ? el.offsetWidth : 0) - 1;
    if (drop?.key !== key || drop.side !== side || drop.x !== x) setDrop({ key, side, x });
  };
  const dropOn = (e: React.DragEvent<HTMLDivElement>, key: string) => {
    e.preventDefault();
    const from = drag, d = drop; endDrag();
    if (!from || !d || from === key) return;
    const keys = allCols.map((c) => c.key);
    const next = moveKey(keys, from, key, d.side);
    if (next.join(",") !== keys.join(",")) void saveColOrder(next);
  };
  const startRun = async () => { await api(`/hunts/${huntId}/run`, { method: "POST" }); toast("Looking for new companies"); await refresh(); };
  const views: SavedView[] = hunt?.views ?? [];
  const saveViews = async (next: SavedView[]) => { await api(`/hunts/${huntId}/views`, { method: "PUT", json: { views: next } }); await refresh(); };
  const applyView = (v: SavedView | null) => {
    setViewId(v?.id ?? null); setPop(null);
    if (!v) { setFilters(NO_FILTERS); setTab("passed"); setSort("fit"); return; }
    setFilters({ ...NO_FILTERS, ...(v.filters as Partial<Filters>) }); setTab((v.tab as Tab) || "passed"); setSort(v.sort as SortKey);
  };
  const currentView = views.find((v) => v.id === viewId) ?? null;
  // After Find more: what it found, and whether to keep going. Dismissed per run, in this browser only.
  const seenKey = run ? `scout-run-seen-${run.id}` : "";
  const finishedFind = !!run && !running && run.kind === "find" && run.searched > 0 && (run.status === "done" || run.status === "stopped") && !!run.finished_at
    && Date.now() - new Date(run.finished_at).getTime() < 24 * 3600_000 && seenRun !== run.id && (() => { try { return !localStorage.getItem(seenKey); } catch { return true; } })();
  const doneWithRun = () => { if (!run) return; try { localStorage.setItem(seenKey, "1"); } catch { /* private window */ } setSeenRun(run.id); };
  const findAgain = async () => { const n = run?.size ?? hunt?.max_companies ?? 25; doneWithRun(); await api(`/hunts/${huntId}/run`, { method: "POST", json: { size: n } }); toast(`Looking for ${n} more companies`); await refresh(); };
  const resume = async () => { if (!cutoff) return; await api(`/runs/${cutoff.runId}/resume`, { method: "POST" }); toast("Picking up where it stopped"); await refresh(); };
  const dismissCut = async () => { if (!cutoff) return; await api(`/runs/${cutoff.runId}/dismiss`, { method: "POST" }); await refresh(); };
  const pickedRows = companies.filter((c) => picked.has(c.id));
  const pickedPeople = people.filter((p) => picked.has(p.company_id) && p.email && p.check_status !== "invalid");
  const findPeople = async () => {
    const ids = [...picked];
    await api(`/hunts/${huntId}/people`, { method: "POST", json: ids.length ? { companyIds: ids } : {} });
    toast(ids.length ? `Finding people at ${ids.length} ${ids.length === 1 ? "company" : "companies"}` : `Finding people at ${needPeople} companies`);
    setPicked(new Set()); await refresh();
  };
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allOn = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const fillingLabels = running && run?.phase === "fill" ? (run.fill_label ?? "").split(", ") : [];
  const whyShown = cols.some((c) => c.kind === "why");
  const sortName = sort.startsWith("col:") ? hunt?.columns.find((x) => `col:${x.id}` === sort)?.label ?? "Fit" : ({ fit: "Fit", raised: "Raised", newest: "Newest", name: "Name" } as Record<string, string>)[sort];
  const openPlus = (e: React.MouseEvent) => setPop({ kind: "plus", anchor: e.currentTarget.getBoundingClientRect() });
  const filterApi = {
    has: filters.has, toggleHas: (k: string) => flip("has", k), vendor: filters.vendor, toggleVendor: () => setFilters((f) => ({ ...f, vendor: !f.vendor })),
    people: filters.people, togglePeople: () => setFilters((f) => ({ ...f, people: !f.people })), rulesYes: filters.rulesYes, toggleRule: (k: string) => flip("rulesYes", k),
    countries: filters.countries, countryOptions, toggleCountry: (v: string) => flip("countries", v),
    match: filters.match, setMatch: (k: string, m: Match | null) => setFilters((f) => { const next = { ...f.match }; if (m) next[k] = m; else delete next[k]; return { ...f, match: next }; }),
  };

  return (
    <>
      <div className="topbar">
        <div className="topbar-title"><IconBuildingSkyscraper size={16} /><span>Companies</span>{hunt && <><span className="crumb-sep">/</span><span className="muted ellipsis" style={{ fontWeight: 400 }}>{hunt.name}</span></>}</div>
        <span className="spacer" />
        <LastRun run={run} />
        {!running && <button className="btn" onClick={(e) => setPop({ kind: "find", anchor: e.currentTarget.getBoundingClientRect() })}><IconPlayerPlay size={14} />Find more</button>}
        {!running && (needPeople > 0 || picked.size > 0) && <button className="btn primary" onClick={findPeople}><IconUsers size={14} />Find people{picked.size ? ` at ${picked.size}` : ""}</button>}
        <button className={`btn ${chatOpen ? "pressed" : ""}`} onClick={() => setChatOpen((o) => !o)} title="Ask about these leads (⌘J)"><IconMessageCircle size={14} />Ask<span className="kbd hide-sm">⌘J</span></button>
        <button className="btn" style={{ padding: "0 5px" }} title="Add a company, rename, edit, duplicate, export, delete" onClick={(e) => setPop({ kind: "more", anchor: e.currentTarget.getBoundingClientRect() })}><IconDots size={15} /></button>
      </div>
      <div className="viewbar">
        {chatFilter ? (
          <span className="tag green" style={{ gap: 4 }} title="Shown from the chat">{chatFilter.label} · {chatFilter.ids.length}<button className="icon-btn" style={{ width: 16, height: 16, color: "inherit" }} onClick={() => setChatFilter(null)} title="Show every company again"><IconX size={11} /></button></span>
        ) : (([["passed", "Passed"], ["unclear", "Unclear"], ["left_out", "Left out"], ["competitors", "Competitors"], ["all", "All"]] as [Tab, string][]).map(([k, l]) => (
          <button key={k} className={`view-tab ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>{l}<span className="count tabular">{counts[k]}</span></button>
        )))}
        <span className="spacer" />
        {fitMin != null && !chatFilter && <span className="tag green fit-chip" title={cutHidden ? `${cutHidden} with a lower fit hidden here` : "Set in your Playbook"}>Fit {fitMin} or more<button className="icon-btn" onClick={() => void setFitMin(null)} title="Show every fit"><IconX size={11} /></button></span>}
        <button className="view-action" onClick={(e) => setPop({ kind: "views", anchor: e.currentTarget.getBoundingClientRect() })} style={currentView ? { color: "var(--accent-text)" } : undefined}><IconLayoutList size={14} />{currentView ? currentView.name : "Views"}</button>
        <span style={{ position: "relative" }}>
          <button className="view-action" onClick={() => setMenu(menu === "filter" ? null : "filter")} style={active ? { color: "var(--accent-text)" } : undefined}><IconFilter size={14} />Filter{active ? ` · ${active}` : ""}</button>
          {menu === "filter" && (
            <div className="menu" style={{ right: 0, top: 30, width: 260, maxHeight: 420, overflowY: "auto" }} onMouseLeave={() => setMenu(null)}>
              <div className="nav-title" style={{ padding: "4px 8px" }}>Stage</div>
              {stageOptions.map((v) => <button key={v} className="menu-item" onClick={() => flip("stages", v)}><Check on={filters.stages.includes(v)} />{v}</button>)}
              <div className="nav-title" style={{ padding: "8px 8px 4px" }}>Country</div>
              {countryOptions.map((v) => <button key={v} className="menu-item" onClick={() => flip("countries", v)}><Check on={filters.countries.includes(v)} /><span className="ellipsis">{v}</span></button>)}
              <div className="nav-title" style={{ padding: "8px 8px 4px" }}>Proof</div>
              <button className="menu-item" onClick={() => setFilters((f) => ({ ...f, vendor: !f.vendor }))}><Check on={filters.vendor} />{providerLabel} named</button>
              <button className="menu-item" onClick={() => setFilters((f) => ({ ...f, people: !f.people }))}><Check on={filters.people} />People found</button>
              {(hunt?.columns.length ?? 0) > 0 && <div className="nav-title" style={{ padding: "8px 8px 4px" }}>Your columns have a value</div>}
              {hunt?.columns.map((c) => <button key={c.id} className="menu-item" onClick={() => flip("has", `col:${c.id}`)}><Check on={filters.has.includes(`col:${c.id}`)} /><span className="ellipsis">{c.label}</span></button>)}
            </div>
          )}
        </span>
        <span style={{ position: "relative" }}>
          <button className="view-action" onClick={() => setMenu(menu === "sort" ? null : "sort")}><IconArrowsSort size={14} />Sort · {sortName}</button>
          {menu === "sort" && (
            <div className="menu" style={{ right: 0, top: 30, width: 200 }} onMouseLeave={() => setMenu(null)}>
              {(["fit", "raised", "newest", "name"] as const).map((k) => <button key={k} className="menu-item" onClick={() => { setSort(k); setMenu(null); }}>{({ fit: "Fit, best first", raised: "Raised, most first", newest: "Newest first", name: "Name, A to Z" })[k]}{sort === k && <IconCheck size={14} style={{ marginLeft: "auto", color: "var(--accent)" }} />}</button>)}
              {hunt?.columns.map((c) => { const k = `col:${c.id}` as SortKey; return <button key={c.id} className="menu-item" onClick={() => { setSort(k); setMenu(null); }}><span className="ellipsis">{c.label}</span>{sort === k && <IconCheck size={14} style={{ marginLeft: "auto", color: "var(--accent)" }} />}</button>; })}
            </div>
          )}
        </span>
        <button className="view-action" onClick={(e) => setPop({ kind: "fields", anchor: e.currentTarget.getBoundingClientRect() })}><IconColumns3 size={14} />Fields</button>
        <button className="view-action" onClick={() => setDialog({ kind: "teach" })} title="Rate a few companies; Scout learns what a fit is and re-scores the rest"><IconSchool size={14} />Teach fit</button>
      </div>
      {active > 0 && (
        <div className="viewbar" style={{ height: 36, gap: 6 }}>
          {filters.stages.length > 0 && <Chip label={`Stage: ${filters.stages.join(", ")}`} clear={() => setFilters((f) => ({ ...f, stages: [] }))} />}
          {filters.countries.length > 0 && <Chip label={`Country: ${filters.countries.join(", ")}`} clear={() => setFilters((f) => ({ ...f, countries: [] }))} />}
          {filters.vendor && <Chip label={`${providerLabel} named`} clear={() => setFilters((f) => ({ ...f, vendor: false }))} />}
          {filters.people && <Chip label="People found" clear={() => setFilters((f) => ({ ...f, people: false }))} />}
          {filters.has.map((k) => <Chip key={k} label={`${colOf(k)?.label ?? "Column"}: has a value`} clear={() => flip("has", k)} />)}
          {filters.rulesYes.map((k) => <Chip key={k} label={`${colOf(k)?.label ?? "Rule"}: Yes`} clear={() => flip("rulesYes", k)} />)}
          {Object.entries(filters.match).map(([k, m]) => <Chip key={k} label={`${colOf(k)?.label ?? "Column"}: ${m.op === "yes" ? "Yes" : m.op === "is" ? m.value : m.op === "has" ? `contains “${m.value}”` : `at least ${m.value}`}`} clear={() => filterApi.setMatch(k, null)} />)}
          <button className="view-action" onClick={() => setFilters(NO_FILTERS)}>Clear</button>
          <span className="spacer" />
          {!currentView && <button className="view-action" style={{ color: "var(--accent-text)" }} onClick={(e) => setPop({ kind: "views", anchor: e.currentTarget.getBoundingClientRect() })}>Save as a view</button>}
        </div>
      )}
      {picked.size > 0 && (
        <div className="bulkbar">
          <span style={{ fontWeight: 600, color: "var(--accent-text)" }}>{picked.size} {picked.size === 1 ? "company" : "companies"} selected</span>
          <span className="faint ellipsis hide-sm">{pickedPeople.length ? `· ${pickedPeople.length} ${pickedPeople.length === 1 ? "person" : "people"} with checked emails` : "· no people found yet"}</span>
          <span className="spacer" />
          {!running && pickedRows.some((c) => c.people_status === "none") && <button className="btn" onClick={findPeople}><IconUsers size={13} />Find people</button>}
          <button className="btn" disabled={!pickedPeople.length} onClick={() => setCompose({ personIds: pickedPeople.map((p) => p.id) })}><IconMail size={13} />Email {pickedPeople.length || ""} {pickedPeople.length === 1 ? "person" : "people"}</button>
          <button className="btn primary" onClick={(e) => setPop({ kind: "push", anchor: e.currentTarget.getBoundingClientRect() })}><IconCloudUpload size={13} />Push to CRM</button>
          {pickedRows.some((c) => !c.competitor) && <button className="btn" onClick={() => setDialog({ kind: "competitor" })} title="Leave them out of every hunt"><IconBan size={13} />Mark as competitor</button>}
          <button className="btn" disabled={!pickedPeople.length} onClick={async () => { try { await navigator.clipboard.writeText(pickedPeople.map((p) => p.email).join(", ")); toast(`Copied ${pickedPeople.length} emails`); } catch { toast("Could not copy"); } }}><IconCopy size={13} />Copy emails</button>
          <button className="btn" onClick={() => download(`/hunts/${huntId}/export.csv?what=companies&ids=${[...picked].join(",")}`)}><IconDownload size={13} />Export CSV</button>
          <button className="icon-btn" onClick={() => setPicked(new Set())} title="Clear"><IconX size={14} /></button>
        </div>
      )}
      {!running && cutoff && (cutoff.left > 0 || cutoff.kind !== "find") && (
        <div className="runstrip" style={{ background: "var(--amber-soft)", color: "var(--font-primary)" }}>
          <IconClockPause size={15} style={{ color: "var(--amber)", flexShrink: 0 }} />
          <span className="ellipsis"><b style={{ fontWeight: 600 }}>Scout was closed while {cutoff.kind === "fill" ? "filling a column" : cutoff.kind === "people" ? "finding people" : "Find more"} ran.</b>{" "}
            <span className="muted">{cutoff.kind === "find" ? `It read ${cutoff.read} of ${cutoff.read + cutoff.left} companies. Those are saved. Resume reads the other ${cutoff.left}.` : cutoff.kind === "fill" ? `It filled ${cutoff.filled} of ${cutoff.fillTotal}. Resume fills the rest.` : "Resume carries on at the companies still waiting."}</span></span>
          <span className="spacer" />
          {cutoff.kind === "find" && <span className="faint hide-sm" style={{ fontSize: 12, whiteSpace: "nowrap" }}>About {Math.round(cutoff.left * 2.4)} Firecrawl and {cutoff.left} AI calls</span>}
          <button className="btn primary" onClick={resume}>Resume</button>
          <button className="icon-btn" onClick={dismissCut} title="Not now"><IconX size={14} /></button>
        </div>
      )}
      {running && run && <RunStrip run={run} onStop={refresh} />}
      {finishedFind && run && (
        <div className="runstrip" style={{ background: run.found ? "var(--accent-soft)" : "var(--bg-secondary)", color: "var(--font-primary)" }}>
          <span className="ellipsis">{run.found
            ? <><b style={{ fontWeight: 600 }}>Found {run.found} new {run.found === 1 ? "company" : "companies"}</b> · {run.passed} passed{run.unclear ? ` · ${run.unclear} unclear` : ""}{run.left_out ? ` · ${run.left_out} left out by your filters` : ""}{run.new_searches ? <span className="muted"> · tried {run.new_searches} new searches</span> : null}. <span className="muted">Keep going?</span></>
            : <><b style={{ fontWeight: 600 }}>No new companies this time</b>{run.new_searches ? `, even with ${run.new_searches} new searches` : ""}. <span className="muted">To widen the hunt, change what it looks for.</span></>}</span>
          <span className="spacer" />
          {run.found ? <button className="btn primary" onClick={findAgain}>Find {run.size ?? hunt?.max_companies ?? 25} more</button>
            : <button className="btn" onClick={() => { doneWithRun(); setDialog({ kind: "edit", focus: "rules" }); }}>Edit what it looks for</button>}
          <button className="btn ghost" onClick={doneWithRun}>Done</button>
        </div>
      )}
      {!running && run?.status === "failed" && run.error && (
        <div className="runstrip" style={{ background: "var(--red-soft, rgba(220,38,38,0.08))", color: "var(--red)" }}>
          <IconAlertTriangle size={15} style={{ flexShrink: 0 }} />
          <span className="ellipsis" title={run.error}><b style={{ fontWeight: 600 }}>{run.kind === "fill" ? "Filling your column stopped." : "The last run stopped."}</b> {run.error}</span>
          <span className="spacer" />
          {run.kind !== "fill" && <button className="btn" onClick={startRun}><IconPlayerPlay size={13} />Try again</button>}
        </div>
      )}
      {!running && needPeople > 0 && !hideNext && tab === "passed" && !chatFilter && (
        <div className="runstrip" style={{ background: "var(--accent-soft)", color: "var(--accent-text)" }}>
          <IconUsers size={15} />
          <span><b style={{ fontWeight: 600 }}>{somePeople ? `${needPeople} passed ${needPeople === 1 ? "company has" : "companies have"} no people yet.` : `${needPeople} ${needPeople === 1 ? "company" : "companies"} passed.`}</b> Next, find the people who own the problem there, with work emails checked.</span>
          <span className="spacer" />
          <span className="faint hide-sm" style={{ fontSize: 12 }}>Uses your Apollo or Hunter credits</span>
          <button className="btn primary" onClick={findPeople}>Find people<IconArrowRight size={13} /></button>
          <button className="icon-btn" onClick={() => setHideNext(true)} title="Hide"><IconX size={14} /></button>
        </div>
      )}
      <div className="table-wrap">
        {rows.length === 0 ? (
          <div className="empty" style={{ minHeight: 360 }}>
            {running && run?.phase !== "fill" ? <><Spinner size={18} /><p>{run?.phase === "understand" ? "Your AI is turning your sentence into searches." : "Searching. Companies appear here as each one is read."}</p></>
              : <p>{active ? "No company matches these filters." : cutHidden ? `Every company here has a fit under ${fitMin}. Remove the "Fit ${fitMin} or more" chip to see them.` : tab === "competitors" ? "No competitors yet. Select companies and press Mark as competitor to leave them out of every hunt." : tab === "passed" ? "No company has passed your rules yet. Look at Unclear, or run again for more." : "Nothing here."}</p>}
          </div>
        ) : (
          <div className={`table ${drag ? "dragging" : ""}`}>
            {drag && drop && <div className="col-drop-line" style={{ left: drop.x }} />}
            <div className="tr head">
              <div className="th check" onClick={() => setPicked(allOn ? new Set() : new Set(rows.map((r) => r.id)))}><Check on={allOn} /></div>
              <div className="th sticky" style={{ width: 210 }} onDragOver={() => drop && setDrop(null)}><IconBuildingSkyscraper size={16} />Company</div>
              {cols.map((col) => {
                const head = (
                  <div key={col.key} className={`th click ${col.kind === "why" ? "grow" : ""} ${fillingLabels.includes(col.label) && col.kind === "custom" ? "filling" : ""} ${drag === col.key ? "dragged" : ""}`} style={{ width: col.width }} title={col.question ?? "Drag to move"}
                    draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", col.key); setDrag(col.key); setPop(null); }}
                    onDragOver={(e) => dragOver(e, col.key)} onDrop={(e) => dropOn(e, col.key)} onDragEnd={endDrag}
                    onClick={(e) => setPop({ kind: "col", anchor: e.currentTarget.getBoundingClientRect(), col })}>
                    {col.icon}<span className="ellipsis">{col.kind === "why" && tab === "left_out" ? "Why left out" : col.kind === "why" && tab === "competitors" ? "Why" : col.label}</span>
                  </div>
                );
                return col.kind === "why" ? [<div key="plus" ref={plusRef} className="th plus" title="Add a column" onClick={openPlus}><IconPlus size={15} /></div>, head] : head;
              })}
              {!whyShown && <div ref={plusRef} className="th plus" title="Add a column" onClick={openPlus}><IconPlus size={15} /></div>}
              {!whyShown && <div className="th grow" />}
            </div>
            {rows.map((c) => <Row key={c.id} c={c} cols={cols} whyShown={whyShown} on={picked.has(c.id)} toggle={() => toggle(c.id)} open={() => setOpen(c.id)} selected={open === c.id} leftOut={tab === "left_out" || tab === "competitors"} filling={fillingLabels}
              findPeople={async () => { await api(`/hunts/${huntId}/people`, { method: "POST", json: { companyIds: [c.id] } }); toast(`Finding people at ${c.name}`); await refresh(); }} />)}
            <div className="tr table-foot"><div className="td" style={{ paddingLeft: 40 }}>{rows.length} {rows.length === 1 ? "company" : "companies"}{tab === "passed" && counts.unclear && !chatFilter ? <span className="faint"> · {counts.unclear} unclear</span> : null}{cutHidden ? <span className="faint"> · {cutHidden} under fit {fitMin} hidden</span> : null}</div></div>
          </div>
        )}
      </div>
      {open && <CompanyPanel id={open} onClose={() => setOpen(null)} />}
      {pop?.kind === "plus" && <PlusMenu anchor={pop.anchor} onClose={() => setPop(null)} onNew={(draft) => setPop({ kind: "form", anchor: pop.anchor, draft })} />}
      {pop?.kind === "fields" && <FieldsMenu anchor={pop.anchor} onClose={() => setPop(null)} onAdd={() => setPop({ kind: "form", anchor: plusRef.current?.getBoundingClientRect() ?? pop.anchor })} />}
      {pop?.kind === "form" && <ColumnForm anchor={pop.anchor} onClose={() => setPop(null)} edit={pop.edit} draft={pop.draft} />}
      {pop?.kind === "col" && <ColumnMenu col={pop.col} anchor={pop.anchor} onClose={() => setPop(null)} filters={filterApi} fitMin={fitMin} setFitMin={(n) => void setFitMin(n)} onEdit={() => pop.col.column && setPop({ kind: "form", anchor: pop.anchor, edit: pop.col.column })} />}
      {pop?.kind === "find" && <FindMorePopover anchor={pop.anchor} onClose={() => setPop(null)} />}
      {pop?.kind === "more" && <HuntMenu anchor={pop.anchor} onClose={() => setPop(null)} onEdit={(focus) => setDialog({ kind: "edit", focus })} onAdd={() => setDialog({ kind: "add" })} />}
      {pop?.kind === "push" && (
        <Popover anchor={pop.anchor} onClose={() => setPop(null)} width={230}>
          <div className="menu-title">Push {picked.size} {picked.size === 1 ? "company" : "companies"} and their people to</div>
          {(["hubspot", "attio"] as const).map((k) => <button key={k} className="menu-item" onClick={() => { setPop(null); setDialog({ kind: "push", platform: k }); }}><img src={appLogo(k)} alt="" width={14} height={14} />{k === "hubspot" ? "HubSpot" : "Attio"}</button>)}
        </Popover>
      )}
      {pop?.kind === "views" && (
        <Popover anchor={pop.anchor} onClose={() => setPop(null)} width={250} align="right">
          <button className="menu-item" onClick={() => applyView(null)}>{!currentView ? <IconCheck size={14} style={{ color: "var(--accent)" }} /> : <span style={{ width: 14 }} />}All companies<span className="menu-hint">default</span></button>
          {views.map((v) => <button key={v.id} className="menu-item" onClick={() => applyView(v)}>{v.id === viewId ? <IconCheck size={14} style={{ color: "var(--accent)" }} /> : <span style={{ width: 14 }} />}<span className="ellipsis">{v.name}</span>
            <span className="menu-hint" onClick={async (e) => { e.stopPropagation(); await saveViews(views.filter((x) => x.id !== v.id)); if (viewId === v.id) applyView(null); }}><IconX size={12} /></span></button>)}
          <div className="menu-sep" />
          {currentView && <button className="menu-item" onClick={async () => { await saveViews(views.map((v) => (v.id === currentView.id ? { ...v, tab, sort, filters } : v))); setPop(null); toast(`Updated ${currentView.name}`); }}>Update “{currentView.name}”</button>}
          <form className="menu-item" style={{ gap: 6 }} onSubmit={async (e) => { e.preventDefault(); if (!viewName.trim()) return; const v: SavedView = { id: `view_${Date.now()}`, name: viewName.trim(), tab, sort, filters }; await saveViews([...views, v]); setViewId(v.id); setViewName(""); setPop(null); toast(`Saved ${v.name}`); }}>
            <IconPlus size={14} /><input className="input" style={{ height: 24 }} placeholder="Save as new view" value={viewName} onChange={(e) => setViewName(e.target.value)} />
          </form>
        </Popover>
      )}
      {dialog?.kind === "edit" && <HuntEditDialog focus={dialog.focus} onClose={() => setDialog(null)} />}
      {dialog?.kind === "add" && <AddCompanyDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === "competitor" && <CompetitorDialog companies={pickedRows.filter((c) => !c.competitor)} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setPicked(new Set()); }} />}
      {dialog?.kind === "teach" && <TeachFit onClose={() => setDialog(null)} />}
      {dialog?.kind === "push" && <PushDialog platform={dialog.platform} companyIds={[...picked]} onClose={() => { setDialog(null); setPicked(new Set()); }} />}
    </>
  );
}

/** The Fit cell's tooltip: the rules of yours that held, with their weights. */
function fitTitle(c: Company): string | undefined {
  const held = (c.fit_rules ?? []).filter((r) => r.verdict === "pass");
  if (!held.length) return undefined;
  const lines = held.map((r) => `${r.weight > 0 ? "+" : r.weight < 0 ? "−" : ""}${Math.abs(r.weight)} ${r.text}`);
  return [...(c.fit_base != null ? [`${c.fit_base} Scout's own read`] : []), ...lines].join("\n");
}

function Chip({ label, clear }: { label: string; clear: () => void }) {
  return <span className="tag outline" style={{ gap: 4 }}>{label}<button className="icon-btn" style={{ width: 16, height: 16 }} onClick={clear}><IconX size={11} /></button></span>;
}

function Verdict({ v }: { v: "pass" | "fail" | "unclear" | undefined }) {
  if (v === "pass") return <span className="status"><IconCheck size={14} style={{ color: "var(--accent)" }} />Yes</span>;
  if (v === "fail") return <span className="muted">No</span>;
  return <span className="status" style={{ color: "var(--amber)" }}>Unclear</span>;
}

/** A cell of a column you added. Empty cells say whether Scout is still on it or looked and found nothing. */
function OwnCell({ c, col, filling }: { c: Company; col: Column; filling: boolean }) {
  if (col.known) {
    const v = c[col.known];
    if (v == null || v === "") return <span className="faint">-</span>;
    if (col.known === "headcount") return <span className="tabular">{Number(v).toLocaleString()}</span>;
    if (col.known === "last_round_date") return <span className="tabular">{String(v).slice(0, 10)}</span>;
    return <span className="ellipsis tabular">{String(v)}</span>;
  }
  const e = extraFor(c.extras, col);
  if (e?.value) {
    const mine = e.by === "you" ? <span className="you" title="You typed this. Scout never writes over it.">You</span> : null;
    if (col.type === "select" || col.type === "multi_select" || col.type === "list") {
      const items = e.value.split(/\s*,\s*/).filter(Boolean);
      return <span className="status ellipsis" title={e.quote ?? undefined}>{items.map((x) => { const i = Math.max(0, (col.options ?? []).findIndex((o) => o.toLowerCase() === x.toLowerCase())); return <span key={x} className={`tag ${col.type === "list" ? "gray" : TONES[i % TONES.length]}`}>{x}</span>; })}{mine}</span>;
    }
    if (col.type === "rating") { const n = Math.max(0, Math.min(5, Number(e.value) || 0)); return <span className="stars" title={e.quote ?? undefined}>{[1, 2, 3, 4, 5].map((i) => i <= n ? <IconStarFilled key={i} size={12} /> : <IconStar key={i} size={12} />)}{mine}</span>; }
    if (col.type === "link") return <a className="link-pill ellipsis" href={e.value} target="_blank" rel="noreferrer" onClick={(ev) => ev.stopPropagation()} title={e.quote ?? e.value}>{e.value.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}<IconExternalLink size={11} /></a>;
    if (col.type === "email" || col.type === "phone") return <span className="status ellipsis" title={e.quote ?? undefined}><span className={col.type === "email" ? "mono ellipsis" : "tabular ellipsis"} style={col.type === "email" ? { fontSize: 12 } : undefined}>{e.value}</span><button className="icon-btn" onClick={async (ev) => { ev.stopPropagation(); try { await navigator.clipboard.writeText(e.value!); } catch { /* blocked */ } }} title="Copy"><IconCopy size={12} /></button>{mine}</span>;
    if (col.type === "money" || col.type === "date") return <span className="tabular ellipsis" title={e.quote ?? undefined}>{e.value}{mine}</span>;
    if (col.type === "yes_no") {
      const [yn, ...rest] = e.value.split(" · ");
      return yn === "Yes"
        ? <span className="status ellipsis" title={e.quote ?? undefined}><IconCheck size={14} style={{ color: "var(--accent)", flexShrink: 0 }} />Yes{rest.length > 0 && <span className="faint ellipsis">{rest.join(" · ")}</span>}</span>
        : <span className="muted ellipsis" title={e.quote ?? undefined}>No{rest.length > 0 && <span className="faint"> · {rest.join(" · ")}</span>}</span>;
    }
    return <span className={`ellipsis ${col.type === "number" ? "tabular" : ""}`} title={e.quote ?? undefined}>{e.value}{mine}</span>;
  }
  if (col.manual) return <span className="faint cell-add">Add</span>;
  if (filling && (c.status === "passed" || c.status === "unclear") && e?.tried !== "research") return <Sk w={56} />;
  if (e?.tried === "research") return <span className="faint" title="Not on the pages Scout read, nor on the one more page it looked at">Not found</span>;
  return <span className="faint">-</span>;
}

const TONES = ["green", "purple", "blue", "amber", "gray", "red"];

/** Type a value into a cell yourself (any column you added). Empty hands it back to Scout. */
function CellEditor({ c, col, onDone }: { c: Company; col: Column; onDone: () => void }) {
  const { refresh, toast } = useStore();
  const e = extraFor(c.extras, col);
  const [v, setV] = useState(e?.value ?? "");
  const save = async () => {
    if (v === (e?.value ?? "")) return onDone();
    try { await api(`/companies/${c.id}/cells/${col.id}`, { method: "PUT", json: { value: v } }); await refresh(); } catch (err) { toast((err as Error).message); }
    onDone();
  };
  if ((col.type === "select") && col.options?.length) return (
    <select className="cell-input" autoFocus value={v} onClick={(ev) => ev.stopPropagation()} onChange={(ev) => setV(ev.target.value)} onBlur={save}>
      <option value="">Empty (Scout fills it)</option>{col.options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
  return <input className="cell-input" autoFocus value={v} placeholder={col.manual ? "Type…" : "Your value (Scout won't change it)"} onClick={(ev) => ev.stopPropagation()} onChange={(ev) => setV(ev.target.value)}
    onKeyDown={(ev) => { if (ev.key === "Enter") void save(); if (ev.key === "Escape") onDone(); }} onBlur={save} />;
}

function Row({ c, cols, whyShown, on, toggle, open, selected, leftOut, filling, findPeople }: { c: Company; cols: ColDef[]; whyShown: boolean; on: boolean; toggle: () => void; open: () => void; selected: boolean; leftOut: boolean; filling: string[]; findPeople: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const working = c.status === "found" || c.status === "reading" || c.status === "judging";
  const loc = [c.city, c.country === "United States" ? "US" : c.country === "United Kingdom" ? "UK" : c.country].filter(Boolean).join(", ");
  const unread = c.status === "left_out" && !c.rules.length;
  const cell = (col: ColDef) => {
    switch (col.kind) {
      case "sells": return working ? <span className="status muted"><Spinner size={11} />{c.status === "judging" ? "Checking your rules" : c.status === "reading" ? "Reading their site" : "In line"}</span> : <span className="ellipsis">{c.sells ?? <span className="faint">-</span>}</span>;
      case "stage": return <StageTag stage={c.stage_name} />;
      case "raised": return <span className="tabular">{fmtMoney(c.funding_total) ?? <span className="faint">-</span>}</span>;
      case "hq": return <span className="ellipsis">{loc || <span className="faint">-</span>}</span>;
      case "linkedin": return c.linkedin ? <a className="cell-link ellipsis" href={c.linkedin} target="_blank" rel="noreferrer" title={c.linkedin} onClick={(e) => e.stopPropagation()}>{shortLinkedin(c.linkedin)}</a> : <span className="faint">-</span>;
      case "rule": return working ? <Sk w={50} /> : unread ? <span className="faint">-</span> : <Verdict v={(c.rules.find((x) => x.rule === col.rule) ?? c.rules[col.ruleIndex!])?.verdict} />;
      case "provider": return working ? <Sk w={60} /> : unread ? <span className="faint">-</span> : c.built_with && c.built_with !== "Not seen" ? <span className={`tag ${c.built_with === "In-house" || c.built_with === "Their own" ? "gray" : "outline"}`} title={c.built_with_quote ?? undefined}>{c.built_with}</span> : <span className="faint" title="Their site does not name one">Not named</span>;
      case "custom": return working ? <Sk w={60} /> : editing === col.key ? <CellEditor c={c} col={col.column!} onDone={() => setEditing(null)} /> : <OwnCell c={c} col={col.column!} filling={filling.includes(col.label)} />;
      case "known": return working ? <Sk w={60} /> : <OwnCell c={c} col={col.column!} filling={false} />;
      case "crm": return <CrmCell crm={c.crm} />;
      case "people": return c.people_status === "finding" ? <span className="status muted"><Spinner size={11} />Finding</span> : c.people?.length ? <span className="ellipsis">{c.people[0]!.name}{c.people.length > 1 && <span className="faint"> +{c.people.length - 1}</span>}</span> : c.people_status === "none_found" ? <span className="faint">None found</span> : c.status === "passed" || c.status === "unclear" ? <><span className="faint row-rest">-</span><button className="hover-action" onClick={(e) => { e.stopPropagation(); findPeople(); }}><IconUsers size={12} />Find people</button></> : <span className="faint">-</span>;
      case "fit": return working ? <Sk w={20} /> : <span style={{ fontWeight: 600 }} className="tabular" title={fitTitle(c)}>{c.fit ?? <span className="faint">-</span>}</span>;
      case "why": return working ? <Sk w={180} /> : <span className="ellipsis muted">{leftOut ? c.left_out_reason : c.status === "error" ? "Could not read this one" : c.why}</span>;
    }
  };
  return (
    <div className={`tr row appear ${selected ? "selected" : ""}`} onClick={open}>
      <div className="td check" onClick={(e) => { e.stopPropagation(); toggle(); }}><Check on={on} /></div>
      <div className="td sticky" style={{ width: 210 }}><CompanyChip domain={c.domain} name={c.name} />
        {c.also?.length ? <span className="also" title={`Also in ${c.also.map((a) => `${a.hunt} (${a.stage === "new" ? a.status.replace("_", " ") : a.stage})`).join(", ")}`}>Also in {c.also.length}</span> : null}
        {c.thread && <span className={`also ${c.thread.status === "replied" ? "replied" : ""}`} title={c.thread.status === "replied" ? "They replied" : "Emailed"}><IconMail size={10} />{c.thread.status === "replied" ? "Replied" : "Emailed"}</span>}</div>
      {cols.map((col) => col.kind === "why"
        ? [<div key="plus" className="td plus" />, <div key={col.key} className="td grow" style={{ width: col.width }}>{cell(col)}</div>]
        : <div key={col.key} className={`td ${col.kind === "custom" ? "editable" : ""}`} style={{ width: col.width }}
            onDoubleClick={col.kind === "custom" ? (ev) => { ev.stopPropagation(); setEditing(col.key); } : undefined}
            onClick={col.kind === "custom" && col.column?.manual ? (ev) => { ev.stopPropagation(); setEditing(col.key); } : undefined}>{cell(col)}</div>)}
      {!whyShown && <div className="td plus" />}
      {!whyShown && <div className="td grow" />}
    </div>
  );
}
