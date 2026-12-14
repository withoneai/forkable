// D2: Your data. Where it lives, hunts from another sign-in on this computer, backups and
// restore, export and import, and Recently deleted (30 days).

import { useEffect, useRef, useState } from "react";
import { IconDatabase, IconDownload, IconFolder, IconRestore, IconTable, IconTrash, IconUpload, IconArrowBarToDown } from "@tabler/icons-react";
import { api, download, fmtBytes, type DataInfo } from "../lib/api";
import { useStore } from "../lib/store";
import { Modal } from "../components/Dialogs";
import { Spinner } from "../components/bits";
import { NPM_PACKAGE } from "../lib/npm";

const KIND: Record<string, string> = { daily: "Daily", weekly: "Weekly", update: "Before an update", restore: "Before a restore", manual: "Made by you" };
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function YourData() {
  const { refresh, toast, hunts } = useStore();
  const [d, setD] = useState<DataInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [restoreOf, setRestoreOf] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const load = () => api<DataInfo>("/data").then((x) => { setD(x); setFolder((f) => f ?? x.backupDir ?? ""); });
  useEffect(() => { void load(); }, []);
  const act = async (key: string, fn: () => Promise<unknown>, msg?: string) => {
    setBusy(key);
    try { await fn(); if (msg) toast(msg); await load(); await refresh(); } catch (e) { toast((e as Error).message); }
    setBusy(null);
  };
  if (!d) return <><Top /><div className="empty"><Spinner size={18} /></div></>;
  const c = d.counts;
  return (
    <>
      <Top />
      <div className="table-wrap">
        <div className="settings">
          <div className="settings-head">
            <h1>Your data</h1>
            <p>Everything Scout finds lives on this computer, in <span className="mono">{d.home}</span>. Nothing is sent anywhere. {c.hunts} {c.hunts === 1 ? "hunt" : "hunts"} · {c.companies} companies · {c.people} people · {c.chats} chats · {fmtBytes(d.bytes)}.</p>
          </div>

          {d.others.map((o) => (
            <div key={o.id} className="banner amber">
              <IconArrowBarToDown size={18} />
              <div className="banner-text">
                <b>{o.hunts} {o.hunts === 1 ? "hunt" : "hunts"} on this computer belong to another sign-in{o.email ? ` (${o.email})` : ""}</b>
                <span>{o.names.slice(0, 3).join(", ")}{o.names.length > 3 ? ` and ${o.names.length - 3} more` : ""}: {o.companies} companies, {o.people} people, {o.chats} chats. They were made while you were signed in with a different One account.</span>
              </div>
              <button className="btn md primary" disabled={!!busy} onClick={() => act(`claim-${o.id}`, () => api("/data/claim", { method: "POST", json: { userId: o.id } }), `Brought ${o.hunts} ${o.hunts === 1 ? "hunt" : "hunts"} here`)}>{busy === `claim-${o.id}` && <Spinner size={12} />}Bring them here</button>
            </div>
          ))}

          <section>
            <div className="sec-head"><div><h2>Backups</h2><p>Every day while Scout runs, and before each update or restore. Scout keeps 7 daily and 4 weekly.</p></div>
              <button className="btn md" disabled={!!busy} onClick={() => act("backup", () => api("/data/backup", { method: "POST" }), "Backed up")}>{busy === "backup" && <Spinner size={12} />}Back up now</button></div>
            <div className="list-card">
              {d.backups.length === 0 && <div className="list-row"><span className="faint">No backups yet. The first one is made a minute after Scout starts.</span></div>}
              {d.backups.slice(0, 8).map((b, i) => (
                <div key={b.name} className="list-row">
                  <span className="dot" style={{ background: i === 0 ? "var(--accent)" : "var(--border-strong)" }} />
                  <span style={{ fontWeight: 500, width: 200 }}>{when(b.at)}</span>
                  <span className="muted" style={{ flex: 1 }}>{KIND[b.kind] ?? b.kind}</span>
                  <span className="faint tabular" style={{ width: 70 }}>{fmtBytes(b.bytes)}</span>
                  <button className="btn ghost" onClick={() => setRestoreOf(b.name)}><IconRestore size={13} />Restore</button>
                </div>
              ))}
            </div>
            <div className="banner plain">
              <IconFolder size={16} />
              <div className="banner-text"><b>Also keep a copy in another folder</b><span>A synced folder (iCloud Drive, Dropbox, Google Drive) means a new laptop can restore everything.</span>
                <form style={{ display: "flex", gap: 6, marginTop: 6 }} onSubmit={(e) => { e.preventDefault(); void act("folder", () => api("/data/settings", { method: "PUT", json: { backupDir: folder } }), folder ? "Backups now also go there" : "Only in ~/.scout now"); }}>
                  <input className="input" value={folder ?? ""} placeholder="~/Library/Mobile Documents/com~apple~CloudDocs/Scout" onChange={(e) => setFolder(e.target.value)} />
                  <button className="btn md">{busy === "folder" && <Spinner size={12} />}{d.backupDir ? "Save" : "Use this folder"}</button>
                </form>
              </div>
            </div>
          </section>

          <section>
            <div className="sec-head"><div><h2>Take it with you</h2><p>Export opens in Sheets. Import adds hunts next to yours and never replaces anything.</p></div></div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="btn md" onClick={() => download("/data/export")}><IconDownload size={14} />Export everything</button>
              {hunts.slice(0, 1).map((h) => <button key={h.id} className="btn md" onClick={() => download(`/hunts/${h.id}/export.csv?what=companies`)}><IconTable size={14} />Export {h.name} as CSV</button>)}
              <button className="btn md" disabled={!!busy} onClick={() => file.current?.click()}>{busy === "import" ? <Spinner size={12} /> : <IconUpload size={14} />}Import a file</button>
              <input ref={file} type="file" accept=".gz,.jsonl.gz,application/gzip" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void act("import", async () => { const r = await api<{ hunts: number; companies: number }>("/data/import", { method: "POST", body: f, headers: { "content-type": "application/gzip" } }); toast(`Imported ${r.hunts} ${r.hunts === 1 ? "hunt" : "hunts"} with ${r.companies} companies`); }); }} />
            </div>
          </section>

          <section>
            <div className="sec-head"><div><h2>Recently deleted</h2><p>Deleted hunts, columns and chats stay here for 30 days.</p></div></div>
            <div className="list-card">
              {d.trash.length === 0 && <div className="list-row"><span className="faint">Nothing deleted in the last 30 days.</span></div>}
              {d.trash.map((t) => (
                <div key={t.id} className="list-row">
                  <IconTrash size={14} style={{ color: "var(--font-tertiary)" }} />
                  <span style={{ flex: 1 }} className="ellipsis"><b style={{ fontWeight: 500 }}>{t.kind === "column" ? "Column" : t.kind === "chat" ? "Chat" : "Hunt"} “{t.label}”</b><span className="faint">{t.hunt ? ` · ${t.hunt}` : ""} · deleted {when(t.deleted_at)}</span></span>
                  <button className="btn ghost" style={{ color: "var(--accent-text)" }} disabled={!!busy} onClick={() => act(`t-${t.id}`, () => api(`/trash/${t.id}/restore`, { method: "POST" }), `${t.label} is back`)}>Bring back</button>
                </div>
              ))}
            </div>
          </section>
          <p className="faint" style={{ fontSize: 12 }}>Scout {d.version}{d.update && d.latest ? ` · ${d.latest} is out: run npm i -g ${NPM_PACKAGE}` : ""}</p>
        </div>
      </div>
      {restoreOf && (
        <Modal title="Restore this backup?" onClose={() => setRestoreOf(null)} width={480}
          foot={<><span className="spacer" /><button className="btn md" onClick={() => setRestoreOf(null)}>Cancel</button>
            <button className="btn md primary" disabled={!!busy} onClick={() => act("restore", async () => { await api("/data/restore", { method: "POST", json: { name: restoreOf } }); setRestoreOf(null); }, "Restored")}>{busy === "restore" && <Spinner size={12} />}Restore</button></>}>
          <div className="form-col"><p className="muted" style={{ lineHeight: 1.5 }}>Everything here is replaced with the backup from {when(d.backups.find((b) => b.name === restoreOf)?.at ?? new Date().toISOString())}. Scout first backs up what's here now, so you can come back to it.</p></div>
        </Modal>
      )}
    </>
  );
}

function Top() {
  return <div className="topbar"><div className="topbar-title"><IconDatabase size={16} /><span>Your data</span></div></div>;
}
