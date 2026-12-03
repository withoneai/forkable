import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// The assistant's replies are plain prose plus the occasional list or bold
// word, never a full document, so a tiny renderer beats a markdown dependency:
// paragraphs, **bold**, "- " and "1." lists and `code`, nothing else. It is
// set like mail in the reader: 14px on 1.6, so an answer reads as prose.

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`/g;
  let last = 0;
  let i = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    if (m[1] !== undefined) nodes.push(<strong key={`${keyPrefix}-${i}`}>{m[1]}</strong>);
    else nodes.push(<code key={`${keyPrefix}-${i}`} className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs">{m[2]}</code>);
    last = re.lastIndex;
    i++;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/**
 * A half-arrived answer ends mid-token: "**Victor L" or "`gma". Close what is
 * open on the last line (bold and code never span lines here), and drop a
 * marker that has nothing after it yet, so raw asterisks never flash by.
 */
export function closeOpenMarks(text: string): string {
  const cut = text.lastIndexOf("\n") + 1;
  let line = text.slice(cut);
  const ticks = (line.match(/`/g) ?? []).length;
  if (ticks % 2 === 1) line = line.endsWith("`") ? line.slice(0, -1) : `${line}\``;
  // Half of a "**" marker: wait for the other half.
  if (/(^|[^*])\*$/.test(line) && !/^\s*\*$/.test(line)) line = line.slice(0, -1);
  // Bold is counted outside code spans.
  const stars = (line.replace(/`[^`]*`/g, "").match(/\*\*/g) ?? []).length;
  if (stars % 2 === 1) line = /\*\*\s*$/.test(line) ? line.replace(/\*\*\s*$/, "") : `${line.trimEnd()}**`;
  return text.slice(0, cut) + line;
}

export function Markdown({ text: raw, className, streaming }: { text: string; className?: string; streaming?: boolean }) {
  const text = streaming ? closeOpenMarks(raw) : raw;
  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  if (blocks.length === 0) return null;
  return (
    <div className={cn("flex flex-col gap-2.5 text-sm leading-[1.6]", className)}>
      {blocks.map((block, bi) => {
        const lines = block.split("\n").filter((l) => l.trim().length > 0);
        const isList = lines.length > 0 && lines.every((l) => /^[-*]\s+/.test(l.trim()));
        const isNumbered = lines.length > 0 && lines.every((l) => /^\d+[.)]\s+/.test(l.trim()));
        if (isNumbered) {
          // The first number is kept, so a list that an answer splits around a paragraph still counts on.
          const first = Number(lines[0]!.trim().match(/^\d+/)![0]);
          return (
            <ol key={bi} start={first} className="flex list-decimal flex-col gap-1.5 pl-5 marker:text-muted-foreground">
              {lines.map((l, li) => (
                <li key={li}>
                  {renderInline(l.trim().replace(/^\d+[.)]\s+/, ""), `${bi}-${li}`)}
                </li>
              ))}
            </ol>
          );
        }
        if (isList) {
          return (
            <ul key={bi} className="flex flex-col gap-1.5 pl-5">
              {lines.map((l, li) => (
                <li key={li} className="list-disc">
                  {renderInline(l.trim().replace(/^[-*]\s+/, ""), `${bi}-${li}`)}
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={bi}>
            {lines.flatMap((l, li) =>
              li === 0 ? renderInline(l, `${bi}-${li}`) : [<br key={`br-${bi}-${li}`} />, ...renderInline(l, `${bi}-${li}`)],
            )}
          </p>
        );
      })}
    </div>
  );
}
