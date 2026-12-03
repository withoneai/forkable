import { useState } from "react";
import { Link } from "react-router-dom";
import { Download, File, FileArchive, FileSpreadsheet, FileText, Image as ImageIcon, Lock } from "lucide-react";
import type { ApiAttachment } from "@remail/core/api-types";
import { useAllowed } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { cn, fmtBytes } from "@/lib/utils";
import { Button, Spinner } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

const BLOCKED = /\.(exe|msi|bat|cmd|com|scr|pif|vbs|vbe|js|jse|wsf|ps1|jar|app|dmg|pkg|sh|lnk|hta)$/i;

function TypeIcon({ a }: { a: ApiAttachment }) {
  const t = a.mimeType, n = a.filename.toLowerCase();
  if (t.startsWith("image/")) return <ImageIcon />;
  if (/spreadsheet|excel|csv/.test(t) || /\.(xlsx?|csv|numbers)$/.test(n)) return <FileSpreadsheet />;
  if (/zip|compressed|tar|gzip/.test(t) || /\.(zip|tar|gz|7z|rar)$/.test(n)) return <FileArchive />;
  if (t === "application/pdf" || t.startsWith("text/") || /word|document|presentation/.test(t)) return <FileText />;
  return <File />;
}

/** A long name is cut in the middle, so the start and the extension both show. */
function midCut(name: string, max = 34): string {
  if (name.length <= max) return name;
  const tail = Math.min(12, Math.floor(max / 3));
  return `${name.slice(0, max - tail - 1)}…${name.slice(-tail)}`;
}

/** The name without its last few characters (the extension, and a letter or two before it). */
const stemOf = (name: string) => { const dot = name.lastIndexOf("."); const tail = dot > 0 ? Math.min(name.length - dot + 2, 8) : 4; return name.length > tail + 4 ? name.slice(0, name.length - tail) : name; };

const typeWord = (a: ApiAttachment) => (a.filename.includes(".") ? a.filename.split(".").pop()!.toUpperCase() : a.mimeType);

/** Fetches the file through Remail's own route and hands it to the browser as a download. */
async function download(a: ApiAttachment): Promise<void> {
  const res = await fetch(a.url, { credentials: "same-origin" });
  if (!res.ok) {
    throw new Error(res.status === 403 ? "Remail needs permission to open files. Update access to allow it."
      : res.status === 413 ? "This file is too large to open here. Open it in your mail app."
      : "The mailbox did not return this file.");
  }
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = a.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * The files on one message: a row of chips under the body. An image opens in
 * place, everything else downloads. Files from a sender you have not let in
 * stay locked, and programs never open.
 */
export function Attachments({ items, locked, mailboxId }: { items: ApiAttachment[]; locked: boolean; mailboxId: string }) {
  // A sign-in made before Remail asked for attachments cannot download them: say so on the chips, before a click fails.
  const allowed = useAllowed(mailboxId, items.length > 0).attachments;
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<ApiAttachment | null>(null);
  if (items.length === 0) return null;
  const shown = all || items.length <= 4 ? items : items.slice(0, 4);
  const openable = items.filter((a) => !BLOCKED.test(a.filename));
  const many = items.length > 2;

  const get = (a: ApiAttachment) => {
    setBusy((s) => new Set(s).add(a.id));
    download(a)
      .catch((e: Error) => toast({ title: `Could not download ${a.filename}`, detail: e.message, tone: "destructive", action: { label: "Retry", onClick: () => get(a) } }))
      .finally(() => setBusy((s) => { const n = new Set(s); n.delete(a.id); return n; }));
  };
  const open = (a: ApiAttachment) => (a.mimeType.startsWith("image/") && !/svg/.test(a.mimeType) ? setPreview(a) : get(a));

  return (
    // Three files or more sit in a grid of equal chips, so six files are two tidy rows, not four ragged ones.
    <div data-attachments className={cn("mt-3", many ? "grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-1.5" : "flex flex-wrap items-center gap-1.5")}>
      {shown.map((a) => {
        const blocked = BLOCKED.test(a.filename);
        const off = locked || blocked || !allowed;
        return (
          <button
            key={a.id}
            type="button"
            data-attachment={a.id}
            disabled={off}
            title={locked ? "Let this sender in to open their files." : blocked ? "Programs and scripts never open here." : !allowed ? "Remail needs permission to open files." : `${a.filename} · ${typeWord(a)} · ${fmtBytes(a.size)}`}
            onClick={() => open(a)}
            onKeyDown={(e) => { if (e.key.toLowerCase() === "d" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); get(a); } }}
            className={cn(
              "group/att h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-xs transition-colors max-sm:h-9",
              many ? "flex w-full min-w-0" : "inline-flex max-w-full",
              off ? "cursor-default text-muted-foreground" : "hover:border-border-strong hover:bg-card-hover",
            )}
          >
            <span className="flex shrink-0 text-muted-foreground [&>svg]:size-3.5 [&>svg]:stroke-[1.75]">
              {busy.has(a.id) ? <Spinner /> : locked ? <Lock /> : <TypeIcon a={a} />}
            </span>
            {many
              // In the grid the name gives way before its ending does: the cut lands in the stem, the extension always shows.
              ? <span className="flex min-w-0"><span className="truncate">{stemOf(a.filename)}</span><span className="shrink-0">{a.filename.slice(stemOf(a.filename).length)}</span></span>
              : <span className="min-w-0 truncate">{midCut(a.filename)}</span>}
            <span className={cn("shrink-0 text-muted-foreground", many && "ml-auto")}>{many ? "" : "· "}{blocked ? "blocked" : fmtBytes(a.size)}</span>
            {!off && <Download aria-hidden className="hidden size-3 shrink-0 text-muted-foreground group-hover/att:block group-focus-visible/att:block" />}
          </button>
        );
      })}
      {(shown.length < items.length || (!locked && allowed && openable.length >= 2)) && (
        <div className={cn("flex items-center gap-2", many && "col-span-full")}>
          {shown.length < items.length && (
            <button type="button" onClick={() => setAll(true)} className="inline-flex h-7 items-center rounded-md border border-border bg-card px-2 text-xs text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground">
              +{items.length - shown.length} more
            </button>
          )}
          {!locked && allowed && openable.length >= 2 && (
            <button type="button" onClick={() => openable.forEach(get)} className="ml-1 text-xs font-medium text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline">
              Download all
            </button>
          )}
        </div>
      )}
      {!allowed && !locked && (
        <p data-attachments-off className="col-span-full basis-full text-xs text-muted-foreground">Remail needs permission to open files. <Link to="/access" className="font-medium text-foreground underline underline-offset-2">Update access</Link></p>
      )}
      <Dialog open={!!preview} onClose={() => setPreview(null)} title={preview?.filename} size="lg">
        {preview && (
          <div className="flex flex-col">
            <div className="flex max-h-[60vh] items-center justify-center overflow-auto bg-faint p-4">
              <img src={`${preview.url}?inline=1`} alt={preview.filename} className="max-h-full max-w-full rounded-sm" />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-2.5">
              <span className="truncate text-xs text-muted-foreground">{typeWord(preview)} · {fmtBytes(preview.size)}</span>
              <Button size="sm" icon={<Download />} loading={busy.has(preview.id)} onClick={() => get(preview)}>Download</Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
