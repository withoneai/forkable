// What an item is missing, said plainly (B16): a file indexed by its name only, a record with no date of its
// own. fetch prints these so an empty body never reads as an empty document, and a first-seen date never
// reads as "edited today".

import { platformName } from "../platforms.js";

const NOUN: Record<string, string> = { doc: "file", email_thread: "thread", event: "event", task: "issue", message: "message", meeting_note: "note", deal: "deal", note: "note", person: "record", company: "record", record: "record" };

export interface ContentNotes { text: string | null; date: string | null }

export function contentNotes(o: { kind: string; platform: string; hasText: boolean; dateUnknown: boolean }): ContentNotes {
  const noun = NOUN[o.kind] ?? "item";
  const tool = platformName(o.platform);
  const text = o.hasText ? null
    : o.kind === "doc"
      ? `This ${noun}'s text was not read: Searchable keeps only its name and details from ${tool}, so search finds it by name, never by what is inside. Open the link to read it.`
      : `This ${noun} has no text in Searchable: ${tool} sent only its title and fields.`;
  const date = o.dateUnknown ? `${tool} gave no date for it; the date shown is when Searchable first saw it, not when it was made or changed.` : null;
  return { text, date };
}
