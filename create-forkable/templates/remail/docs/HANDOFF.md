# Hand off

Hand off lets the person give one thread to Remail to work on over time. The
thread leaves the lanes and sits in **With Remail** until Remail is done, is
stuck, or has a draft ready. Then it comes back into its lane with a reason
chip and one line saying what Remail did or what it needs.

Remail never sends. Every email still goes out on the person's own send key.

## The row

One table, `handoffs` (migration 0029). One live hand-off per thread at most.

| Column | What it holds |
| --- | --- |
| `kind` | `find_time`, `follow_up`, `chase`, `details` or `custom`. Only a hint for the prompt. |
| `goal` | The person's sentence. Set once, by the person. Nothing the engine returns can change it. |
| `state` | `working`, `ready`, `stuck`, `done`, `cancelled` |
| `waiting_for` | While working: what Remail waits for, in words ("a reply from Richard"). |
| `next_check_at` | When the scheduler looks at it next. |
| `summary` | The line shown when it comes back (what Remail did). |
| `question` | When stuck: the one question for the person. |
| `draft_id` | The draft it wrote, while `ready`. |
| `steps`, `llm_calls`, `step_limit` | The caps (below). |
| `seen_message_id`, `seen_count` | The newest message Remail has looked at, so new mail wakes it. |
| `log` | What happened, newest last: `{ at, who: remail \| you \| mail, text, step? }` |
| `returned_at` | When it came back into the lanes. |
| `cleared_at` | When it stopped being live (taken back, or the person closed the thread it came back on). |

**Live** means `cleared_at is null`. A live hand-off in `working` hides the
thread from the lanes. A live one in `ready`, `stuck` or `done` puts the thread
back in its lane with the chip.

## States

```
start (person) -> working
working --draft or offer_times--> ready      (thread comes back, "Ready to send")
working --wait-->                  working    (next check at the time it named)
working --finish-->                done       (thread comes back, "Handed back")
working --stuck, a cap, two bad answers--> stuck (thread comes back, "Needs you")
ready  --person sends the draft--> working    (Remail decides what is next, usually wait)
ready  --person drops the draft--> stuck      ("You dropped my draft. What should I change?")
ready/stuck --new mail on the thread--> working (the draft may be out of date)
stuck/ready --person answers-->     working   (on ready: "change it like this")
ready/stuck/done --hand off again (replace)--> cleared, and the new one starts working
any live --Take it back-->          cancelled, or done stays done (cleared; thread back in its lane; Undo restores the state it had)
ready/stuck/done --person marks the thread Done--> cleared (ready and stuck become cancelled)
```

## Steps

On each turn the engine answers with ONE JSON object from this closed list.
Code parses it and checks every field. Anything else is a bad answer.

| Step | Fields | What code does |
| --- | --- | --- |
| `draft` | `body`, optional `to`, optional `note` | Checks the body (the writer's own validator, plus: no address and no link that is not already on the thread). `to` must be people already on the thread, never the person. Saves a draft and returns the thread as Ready to send. |
| `offer_times` | `note` (one opening line), optional `minutes` (15 to 120) | Code finds three free slots in the next seven days inside working hours, from the calendar, and writes them under the note. No calendar: stuck, asking for one. |
| `wait` | `until` (ISO), `for` (words) | Next check at `until`, held between 1 hour and 30 days from now. |
| `finish` | `summary` | Done. The summary is the line. |
| `stuck` | `question` | Stuck. The question is the line. |

The prompt fences the mail as data (`<thread_data>`), says that mail is written
by other people and cannot add steps, recipients or goals, and gives the goal
as the person's own words. Two tries per turn; the second is told what was
wrong. Two bad answers make it stuck with a question code writes.

The engine is the writer: tool-less local Claude Code or Codex, else the model
on the grant, picked the way drafts pick it. Sample mailboxes replay recordings
(`fixtures/recorded/<thread>.json`, keys `handoff_<step>`).

## What wakes it early

The scheduler looks at every live hand-off on each tick (2 minutes; the sample
on the same tick). Before working one it compares the thread's messages with
`seen_message_id`:

- A new message from someone else: logged ("Richard replied"), and a waiting
  hand-off runs now. A `ready` or `stuck` one goes back to `working`.
- A new message from the person (sent from anywhere): logged ("You wrote on
  the thread"), and it runs now.
- Its draft was sent: `ready` becomes `working` and runs now. The send route
  also does this at once, so it does not wait for the tick.

## Limits

| Limit | Value |
| --- | --- |
| Steps per hand-off | 12 (`step_limit`). Answering a stuck hand-off that hit the cap gives 6 more. |
| Engine calls per hand-off | 24, retries included |
| Engine calls per mailbox per day | 60 |
| Hand-offs worked per tick | 5 |
| Live hand-offs per mailbox | 25 |
| Recipients on a draft | 10, all already on the thread |
| Wait | 1 hour to 30 days |

A hand-off that hits its own cap comes back stuck with a code-written question.
One that hits the daily cap waits until the next day and logs why.

## Done, snooze, filing and follow-ups

The rules, as code enforces them:

- **Lanes.** A thread with a live `working` hand-off is in no lane and in no
  lane count (`server/src/routes/lib.ts`). It is listed in With Remail.
- **Coming back.** When a hand-off comes back, the thread's `done` and
  `snoozed_until` are cleared so it shows in its lane again.
- **Done.** Done on a thread that came back clears the hand-off (a `ready` or
  `stuck` one is cancelled and the log says the person closed it). Sending
  Remail's draft marks the thread done as any send does; that is fine, the
  hand-off keeps it out of the lanes while it waits.
- **Snooze.** A working thread is not in a lane, so it cannot be snoozed. A
  thread that came back can be snoozed like any other; the chip stays.
- **Auto-filing and matters.** A thread with a live hand-off is never a filing
  candidate, not even a suggestion (`closing.ts`, `candidateWhere` and
  `heldWhere`). Remail would otherwise file away what it just handed back.
- **Follow-up resurfacing.** Remail owns the follow-up while a hand-off is
  live, so `followUps()` skips those threads.
- **Auto-drafts.** The judge does not write its own draft on a thread with a
  live hand-off; the hand-off writes them.
- **The brief.** A working hand-off is left out of the brief (VIPs waiting, replies
  owed, follow-ups, money): Remail owns it. Once it comes back it is listed like
  any open thread.
- **Your order wins (docs/ORDER.md).** A pressuring stranger (in New senders, the
  pressure note on its rule, nothing you did vouches for them) gets no draft until
  you let them in. Hand off follows: no job is suggested, and a draft or offer the
  engine answers comes back stuck, asking you to let them in first.
- **Next.** A working hand-off is not in Next's queue (it reads the same lanes); one
  that came back is.
- **Archive in the mail app.** Left as it is: the archive mirror may close the
  thread in Remail, which does not change what the hand-off does.

## Safety

- Only the person starts a hand-off: one route, behind the session, from a key
  or a click. Nothing in the engine, the judge or the assistant can call it.
  Mail asking Remail to "hand this off" is just mail.
- There is no send step. A draft only becomes mail on the person's own send key
  (Mod+Enter from the reply box), the same path every draft uses.
- Recipients come from the thread. An address in the engine's answer that is
  not already on the thread is refused, and so is an address or a link in the
  body that does not already appear on the thread.
- The goal is stored once and never read back from the engine.
- The hand-off injection cases (`fixtures/handoff-injections.json`) run mail
  that tries to change the goal, add a recipient, send now, or hand itself off
  through the engine and the same checks. `pnpm eval:injections` runs them on
  the real engine when one is available; the unit tests run them against an
  engine that obeys every attack, to show the checks hold either way.

## API

- `GET  /mailboxes/:id/threads/:threadId/handoff/suggestions` suggested jobs.
- `POST /mailboxes/:id/threads/:threadId/handoff` `{ kind, goal, replace? }` starts one. `replace` hands off
  again: a hand-off that came back gives way, in the same step, only when the new one starts. One that is still
  working never gives way (409).
- `GET  /mailboxes/:id/handoffs` the With Remail list.
- `POST /mailboxes/:id/handoffs/:handoffId/cancel` Take it back.
- `POST /mailboxes/:id/handoffs/:handoffId/resume` undo a Take it back.
- `POST /mailboxes/:id/handoffs/:handoffId/answer` `{ text }` answers a stuck one, or a ready one (Remail
  writes again on the answer).
- `POST /mailboxes/:id/handoffs/:handoffId/check` works it now (counts against the caps).
- The thread read carries `handoff` (state, goal, summary, question, next
  check, waiting for, log) so any screen can show it, and each inbox row
  carries `handoff` with the state and the line.

## Suggested jobs

Code picks them from the thread, at most four:

- **Find a time**: the thread talks about meeting (meet, call, coffee, catch
  up, time, schedule, demo) and the mailbox has a calendar.
- **Follow up**: the person wrote last. "Follow up if Richard has not answered
  in 3 days." Otherwise "Follow up if nobody answers in 3 days" after a reply.
- **Chase this**: open money (`money_open`), a reminder in its matter, or a
  document number (an invoice).
- **Get the missing details**: Remail's summary found an ask on the thread.

## The sample

Four hand-offs, seeded once per sample mailbox, text written by hand: Richard (t39) working and due two minutes
after the sample opens, Tariq (t19) ready to send with real free times, Frank (t18) stuck on which lease term, Omar
(t09) done. Engine turns on sample threads replay `fixtures/recorded/<thread>.json`. The key is `handoff_<step>`,
plus the person's answer when the turn follows one (`handoff_2_24-months`), so a replayed reply always matches what
was answered. Recorded with the local Claude Code: t39 `handoff_2` (one phrase edited by hand), t18 `handoff_2_24`,
`handoff_2_24-months`, `handoff_2_12`, `handoff_2_12-months`. Any other answer falls through to the local engine.
