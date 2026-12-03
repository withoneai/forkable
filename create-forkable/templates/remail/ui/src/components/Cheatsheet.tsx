import { LANES } from "@remail/core/types";
import { Dialog } from "./ui/Dialog";
import { Keys } from "./ui/Kbd";
import { LANE_KEY, LANE_LABEL, MOD } from "@/lib/utils";

export interface ShortcutGroup { group: string; items: { keys: string; label: string }[] }

/**
 * Every key the app answers to, built from the same lane table the handlers
 * use. `ui/scripts/smoke-ui.mjs` presses each one and checks that it fires.
 */
export function shortcuts(opts: { allInboxes: boolean }): ShortcutGroup[] {
  // The order packs into three even columns on the sheet: Move and Jump, Act, then the rest.
  return [
    { group: "Move", items: [
      { keys: "J", label: "Next thread" }, { keys: "K", label: "Previous thread" }, { keys: "Enter", label: "Open" }, { keys: "Esc", label: "Back to the list" },
      { keys: "[", label: "Previous day or week, in Calendar" }, { keys: "]", label: "Next day or week, in Calendar" },
    ] },
    { group: "Jump", items: [
      { keys: "G N", label: "Next, one decision at a time" },
      ...(opts.allInboxes ? [{ keys: "G I", label: "All inboxes" }] : []),
      ...LANES.map((lane) => ({ keys: `G ${LANE_KEY[lane]}`, label: LANE_LABEL[lane] })),
      { keys: "G F", label: "Filed" }, { keys: "G W", label: "With Remail" }, { keys: "G B", label: "Brief" }, { keys: "G C", label: "Calendar" }, { keys: "G A", label: "Access" }, { keys: "G ,", label: "Settings" },
    ] },
    { group: "Act", items: [
      { keys: "E", label: "Done" }, { keys: "R", label: "Write or edit the draft" }, { keys: `${MOD} Enter`, label: "Send the reply" },
      { keys: "H", label: "Snooze" }, { keys: "V", label: "Add VIP" }, { keys: "P", label: "Pin or unpin" },
      { keys: "Shift M", label: "Move to a lane" }, { keys: "Shift U", label: "Move to Other" }, { keys: "U", label: "Unsubscribe" }, { keys: "Shift E", label: "Clear Other" },
      { keys: `${MOD} Shift A`, label: "Offer times" }, { keys: "Shift H", label: "Hand off to Remail" }, { keys: "Z", label: "Undo the last action" }, { keys: "W", label: "Compose" },
    ] },
    { group: "Calendar", items: [
      { keys: "1\u00a0to\u00a07", label: "Week of that many days" }, { keys: "D", label: "Day view" }, { keys: "M", label: "Month" }, { keys: "A", label: "Agenda" }, { keys: "T", label: "Today" }, { keys: "C", label: "New event" }, { keys: "Drag", label: "Move or resize your event" },
      { keys: "\\", label: "Show or hide today's meetings" },
    ] },
    // Next reuses the inbox's letters with the same meaning; only the digits and O are its own.
    { group: "In Next", items: [
      { keys: "1\u00a0to\u00a09", label: "Pick that option" }, { keys: "Enter", label: "Remail's pick. Again to send" },
      { keys: "O", label: "Read the whole thread" },
    ] },
    { group: "On an invite", items: [
      { keys: "Y", label: "Yes" }, { keys: "N", label: "No" }, { keys: "M", label: "Maybe" }, { keys: "T", label: "Propose a new time" },
    ] },
    { group: "Everywhere", items: [
      { keys: `${MOD} K`, label: "Search and commands" }, { keys: `${MOD} J`, label: "Ask your inbox" }, { keys: `${MOD} Shift J`, label: "Ask, ready to type" }, { keys: "?", label: "This sheet" },
    ] },
  ];
}

export function Cheatsheet({ open, onClose, allInboxes = false }: { open: boolean; onClose: () => void; allInboxes?: boolean }) {
  return (
    <Dialog open={open} onClose={onClose} title="Keyboard" size="lg" className="max-h-[min(86vh,48rem)] lg:max-w-[56rem]">
      {/* The dialog sits 12vh from the top, so 86vh keeps it on screen; the columns scroll inside it. Columns, not a grid: groups of different lengths pack without the holes a grid row leaves, so the sheet fits an 800px window. */}
      <div className="shrink-0 columns-1 gap-x-10 p-5 pb-0 sm:columns-2 lg:columns-3">
        {shortcuts({ allInboxes }).map((g) => (
          <div key={g.group} className="flex break-inside-avoid flex-col gap-1 pb-5">
            <p className="label-caps mb-1">{g.group}</p>
            {g.items.map((it) => (
              <div key={it.keys + it.label} className="flex min-h-6 items-center justify-between gap-3 text-13">
                <span className="min-w-0 text-foreground">{it.label}</span>
                {/* Key caps hide on a phone everywhere else. Here they are the content, so they stay. */}
                <Keys combo={it.keys} className="shrink-0 max-sm:[&>kbd]:inline-flex" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
