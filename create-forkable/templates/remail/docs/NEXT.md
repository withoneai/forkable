# Next, and two ways to answer

Read with `docs/CONTRACT.md` (sections "Next" and
"Two ways to answer" there are the contract; this note says why).

## Next: one decision at a time

A screen that shows one thread that needs the person, answers it with one or two keys, and
moves on. It is the inbox's lanes read in order, not a new ranking.

### The queue (`packages/core/src/next.ts`, pure)

Built from the same rows the lanes use (`inboxRows`: open, not snoozed, in a tab the user
reads), so a thread is in Next exactly when it is in a lane.

A row is in the queue when it is not quarantined and one of these holds:

| Group | Rows | Why |
|---|---|---|
| 0 Pinned | pinned, any lane | a pin means "do not lose this" |
| 0b Back from Remail | a live hand-off in ready, stuck or done (docs/HANDOFF.md) | work already in motion |
| 1 VIPs | lane `vip` and it needs something (below) | the lane order of the sidebar |
| 2 Goals | lane `goals` and it needs something | |
| 3 Needs reply | lane `reply` and it needs something | |
| 4 Open money | `moneyOpen` in any other lane, Other included | money or a signature still waits on you |
| 5 Follow up | `followUpDue` in any other lane | you wrote last, the timer ran out |
| 6 New senders | lane `screener` | see below |

"Needs something" is code, from what the row already carries: `needsReply`, `moneyOpen`, a
pending invite, a promise of yours still open (`promised`), or a due follow-up. A VIP's FYI
("badge readers go live Monday") stays in its lane and is not a decision.

Inside a group: the lists' own order, `compareRank` from the order work (docs/ORDER.md):
pinned, then in Goals your goal order above any score, then priority, your goal order as the
tie-break, then the newest message. So Goals cards follow the order you dragged your goals into.
The group table is one constant (`NEXT_GROUPS`) and the comparator one function (`compareNext`).

**Open money from any lane (2026-11-30).** A money or signature matter still open
needs the person wherever Remail sorted it, so an automated invoice or signature request in Other
gets a card, after Needs reply and before follow-ups and New senders. The door is `moneyOpen`
and nothing else, the same flag as the Money chip: it is false for money already settled (a paid
receipt, a completed notice that closed its matter, as t46 and t47 are on a fresh sample) and
for a stranger's push (the pressure guard in `decide`), so a fake final notice like t48 never
gets in this way. Its options: **Open it** (the pick, it opens the Reader), **Done**, **Snooze**;
a reply option only when a reply is owed.

Left out: the rest of Other (newsletters, receipts, notifications), filed and done mail, snoozed
mail, quarantined mail.

**New senders: in, last.** The New senders lane is where a stranger waits for one decision of
the person's, let in or screen out, remembered for that sender. That is exactly a Next card. It
goes last because the lane is lower stakes than anything a known person wrote, and cold
outreach (which already gets no draft) is answered by Screen out in one key. Remail's pick
there is code: **Screen out only for automated mail (newsletter, notification, receipt), a cold
pitch Jev is sure of (its cold-pitch probability at 0.7 or more, the policy's own `coldPitch`
line), or a stranger whose mail pushed**; Let in for everyone else. The first rule took Jev's top
kind alone, and on the sample Jev's own recording calls the student (t36), the journalist (t35)
and the speaking invite (t34) cold pitches at 0.58 to 0.59 against 0.41 for a person, so all
three were picked for Screen out. That was Jev's answer, not a hand label, so no label changed;
the rule did.

All inboxes: `GET /next/all` builds each live mailbox's queue and merges them with the same
comparator. Each card carries its mailbox, and every action runs in that mailbox.

### The card

Who, subject, the one reason chip (the Row's own `reasonFor`), then two short lines:

- **What happened**: `thread_state.gist`, one line of at most 14 words. The summary step
  already returned `summary` and `ask` in one call; it now returns `gist` too, in the same call
  (no second LLM call per thread). A row summarized before the field existed falls back to the
  first sentence of its summary.
- **What they want**: the existing `ask`, shown only when the thread needs a reply (the
  Reader's own rule). An invite says "An answer to the invite".

The sample's gists are written by hand (fixtures/recorded, key `summary.gist`), not recorded.

### Back from Remail (2026-11-30, with Hand off)

A thread Remail is still working on (`working`) is in With Remail, never in Next (the lanes leave it
out, and `nextGroupOf` refuses it too). One that came back is a card, right after pins, before VIPs:
it is work already in motion. `NextCard.handoff` (`NextHandoff`) carries the hand-off's id, state
(`ready_to_send`, `stuck`, `done`), Remail's line, the person's goal, the question, the summary, the
draft id and the log, read with the hand-off module's own `liveHandoff`. Its options, by code:

| State | Card shows | Options (1 is the pick) |
|---|---|---|
| Ready to send | Remail's line and the whole draft | Send Remail's draft (armed, the same two-key rule), Edit the draft, Take it back, Snooze |
| Needs you (stuck) | Remail's question with an answer box on the card, no draft | Answer Remail (Enter focuses the box, Enter in it answers and moves on), Take it back, Snooze |
| Handed back (done) | what Remail did | Done, Write a reply (or send a draft if one is there), Hand off again, Snooze |

Everything runs through the hand-off routes and mutations (`useHandoffMutations`:
answer, cancel, resume; the dialog's start). Take it back has Undo (resume). Hand off again takes
the returned hand-off back first, since a thread has one live hand-off at most, then opens the
dialog. "What Remail did" folds under the line, as in the Reader.

**Hand off to Remail** is a code-built option on cards that owe something (a reply, a follow-up,
open money, a promise), never on a new sender, an invite, mail that pushed (docs/ORDER.md), or a
thread Remail already holds. It is never the pick. It opens the hand-off dialog with its own
suggested jobs; `Shift H` does the same on the card. A thread handed off leaves the queue.

The end state and the empty state add "N with Remail" (the With Remail count), linking there.

### Options (`nextOptions`, code only, never the model)

Built from the row and its draft. Numbered in this order, at most 9:

0. New senders: **Let them in**, **Screen them out** come first; that decision is the card.
1. **Send Remail's draft** (one option per answer when there are two, labeled with the answer's
   label), the whole draft shown under the options.
2. **Open it** on open money that owes no reply (it opens the Reader).
3. **Write a reply** when a reply is owed and there is no draft; **Write a follow-up** on a due
   follow-up you wrote last.
4. Invites: **Yes**, **No**, **Maybe** (the RSVP the Reader already does).
5. **Offer times** when there is a draft and the ask is about meeting (a code word list over
   the ask line). It opens the existing Offer times panel and puts the times into the draft.
6. **Done, no reply**, or **Done** when no reply is owed (not on a new sender: the screener
   choice is the answer there).
7. **Snooze** (the existing snooze choices).

Remail's pick, by code: a new sender's choice (above); else the first draft answer; else Yes on
an invite; else Open it on open money with no reply owed; else Write a reply / follow-up; else
Done.

The model writes text (gist, ask, drafts, labels). It never decides which options exist or which
one is the pick.

### Keys

Read from `ui/src/lib/keys.ts`, `Cheatsheet.tsx` and `Inbox.tsx`. Next reuses the inbox's
letters with the same meaning and adds only what had no letter:

| Key | In Next | Same as the inbox? |
|---|---|---|
| `1` to `9` | pick that option | new (Calendar's 1 to 7 only work on Calendar) |
| `Enter` | take Remail's pick | in a list Enter opens; here there is no list |
| `E` | Done, no reply | yes |
| `R` | edit the draft (or write one) | yes |
| `H` | snooze | yes |
| `Y` `N` `M` | Yes, No, Maybe on an invite | yes (the Reader's invite keys) |
| `J` `K` | next / previous card without answering | yes |
| `O` | open the thread in the Reader | new; Esc there comes back to the same card |
| `Z` | undo the last action | yes |
| `Esc` | take back an armed send, else leave Next | yes |
| `G N` | jump to Next, from anywhere | new; N was free in the `G` table |

**Nothing sends on one key.** An option that writes to another person (send a draft, an RSVP)
only arms: the card shows the full draft and the button turns into "Send to Priya?". The second,
deliberate key is the same digit, `Enter` or `Mod Enter` (the existing send key; in the reply
box it arms first, like everything here), and Enter is ignored for 400ms
after arming so a double tap or a held key cannot send. Esc, J, K or any other option disarms.
Sending has no Undo in Remail today (the send route sends at once), so Next does not invent one;
Done, snooze, let in and screen out keep their Undo toast and `Z`.

### Live

The UI keeps the order it was shown. A refetch (SSE, a sync) keeps the cards already in the
session in place, drops the ones that left the queue unless one is on screen, and adds new
mail at the end. The card on screen never moves under the person.

Every action goes through the existing mutations and routes (`/threads/:id/actions`,
`/drafts/:id/send`, `/events/:id/rsvp`), so Undo, Done archiving in the mailbox, snooze and
sender rules behave the same as in the inbox.

Progress reads "3 of 7". When the queue runs out the card says what was handled this session
(sent, done, snoozed, let in, screened out), counted on the client. Opening Next on an empty
queue says so and offers the inbox.

Entry points: a sidebar item with the count, `G N`, the command palette, the Cheatsheet.
`Shift H` keeps its inbox meaning in Next (hand off), so the Cheatsheet's existing row covers it.

## Two ways to answer

### When

A mail that asks the person to decide something gets two drafts instead of one. Signals the app
had did not separate "decide between options" from "do a task" (`needs_reply`, `ball = me`,
`thread_state = open_question` are the same for "pick 1 or 2" and "send me the deck"), so Jev
gets **one new question, `decision`** (noul): the sender asks the recipient to choose or decide
(yes or no, accept or decline, pick between options). Parsed as optional, like `automated`: null
when absent (old recordings, a writer that skipped it), and null never counts as yes. The sample
carries hand labels in `expect.decision`, filled at 0.9 and marked `sample-label` the way the
other late questions are.

Two answers are written only when all hold: the policy already wants a draft (so cold outreach
from strangers still gets none, and every existing no-draft rule stands), `decision` is at least
0.5, and the mail is not a calendar invite (an invite is answered by Yes/No/Maybe, not a draft).

### Writing

`writer.draftTwo` sends ONE request: the existing draft prompt and voice block, plus a JSON shape
`{"answers":[{"label","body"},{"label","body"}]}`. Labels are at most 6 words. Both bodies go
through `validateDraft`; one retry with the reasons, as the single draft does. When the answer
cannot be parsed into two, Remail falls back to the one-draft path (a second call only on that
failure), so a decision mail always gets at least the usual draft.

### Storage (migration 0028)

`drafts.options jsonb` (`[{label, body}, {label, body}]`, index 0 is Remail's pick, null for a
single draft) and `drafts.shown integer` (which option `body` holds). `body` stays the live text,
so send, save, discard, stale handling and the brief work unchanged on whichever answer shows.
`thread_state.gist text` rides in the same migration.

Choosing the other answer (`POST /drafts/:id/choose`) stores the edits of the shown answer back
into its option, then puts the other one in `body`. The rewrite with an instruction rewrites the
answer that shows and keeps its label.

**Provider Drafts.** Today a reply reaches Gmail or Outlook Drafts only when the person presses
Save, and each save makes a new provider draft (the grant has create draft, no update or delete
draft). So choosing never writes to the mailbox by itself: when the draft had been saved, the
answer says so (`savedCopyOutdated`) and the UI tells the person the saved copy is the other
answer. Updating the saved copy in place needs Gmail's update-draft action in the manifest,
which is the owner's call (the Connect app's ask changes).

Redraft on newer mail, discard and send act on the one draft row, so both answers go together.

### Sample

Two answers on t02 (hiring offers), t06 (offsite A or B), t13 (an intro), t17 (option pool), t18 (lease term)
and t19 (coffee), recorded with the real local Claude Code (Sonnet 5.5). The gists are hand-written.

Open money: t51 (an insurance renewal to sign, from a made-up insurer, hand labels and a
hand-written summary) is the sample's card for it. t46 and t47 stay closed by their matter.
