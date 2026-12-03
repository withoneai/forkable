# Your order wins

The person decides what matters. A sender cannot promote their own mail.
This file is the audit of how a thread gets its lane and its rank, what in
that path a sender could sway with words, and what was changed so they
cannot.

## How a thread gets its lane today

`packages/core/src/sync.ts` judges the newest message of a thread, then
`policy.decide` (in `policy.ts`) turns facts plus Jev's answers into a
`Decision`. In order, first one that applies wins:

1. **Screened-out sender** (`senders.status`): Other, priority 0, never judged.
2. **Quarantine** (`screenOf` in `jev.ts`): any injection signal at or over
   the quarantine line puts it in Other, priority 0, no draft, no floor.
3. **Your move** (`thread_state.manual_lane`, sticky moves): the lane you put
   it in, confidence 1.
4. **Your sender rule** (`senders.lane_override`, "always here"): that lane.
5. **INBOX.md lanes**, compiled by `compileInbox`, first match wins:
   Other for receipts, newsletters and notifications; New senders for a
   first-time sender who is not a VIP or on the team; VIPs; Goals (Jev's goal
   question at or over 0.5); Needs reply (Jev's needs_reply at or over 0.6
   and the ball with you); Other for the rest.

What each condition reads:

| Condition | Source | Who decides it |
| --- | --- | --- |
| first-time sender, team, VIP by address or domain | `facts.ts` (code) | the database and your VIP list |
| VIP by description ("anyone on our board") | Jev `vip_<id>` | a model, reading the mail |
| goal | Jev `goal` | a model, reading the mail against your goal text |
| needs a reply, ball | Jev `needs_reply`, `ball` | a model |
| kind (receipt, newsletter, cold pitch) | Jev `kind` | a model |
| screened, moved, sender rule, pinned | your actions | you |

## How a thread gets its rank today

Rows sort by **pinned first, then priority, then newest message**
(`inboxRows` in `server/src/routes/lib.ts`, `/inbox/all` in `inbox.ts`).
The brief and the assistant sort by priority alone.

Priority (0 to 100), from INBOX.md "Priority" and `decide`:

| Part | Points | Source |
| --- | --- | --- |
| goal weight x goal probability x 5 | up to 50 | your weight, Jev's goal |
| VIP tier | 30 / 20 / 15 | your VIP list |
| urgency | 20 hour, 12 today, 6 week | **Jev, "judged from its content only"** |
| needs a reply | 10 | Jev |
| meeting with them in 48 hours | 15 | your calendar (code) |
| cold pitch | minus 30 | Jev plus first-time sender |
| newsletter, receipt, notification | minus 40 | Jev |
| money or a signature | plus 20, floor 60 | Jev's money_or_signature |
| VIP rule "always top" | 100 | your VIP list |

Your goal order (`goals.position`) existed in the database and the settings
list was sorted by it, but **nothing ranked by it**.

Other places that read urgency: the filing guard (urgent today or sooner is
never filed), the matter close hold, and the VIP desktop notification.

## Where a sender could promote their own mail

1. **Urgency.** The Jev question asked "how soon ... judged from its content
   only". "URGENT", "ASAP", "final notice" and "reply today" are content, so
   a shouting subject read as "within the hour" and earned 20 points over the
   same mail said calmly. Biggest hole.
2. **Needs a reply.** "Reply today" or "please respond" from a stranger reads
   as someone waiting on you: plus 10, and a draft is written. The cold
   outreach guard (`isColdOutreach`) only caught mail Jev also called a pitch.
3. **Money.** "Final notice: your account is overdue" from an unknown sender
   reads as dunning: plus 20 and a floor of 60, above most goal mail. Unless
   it was quarantined, a fake invoice outranked real work.
4. **A VIP by description.** "I sit on your board" from a stranger could make
   Jev say yes to "anyone on our board", which turns a stranger into a VIP
   (New senders to VIPs, plus 30).
5. **Goals.** "This is about your top goal" could push the goal question.
   A stranger stays in New senders (that lane is checked first), but goal
   points still raised their rank there and in the brief.
6. **Priority flags.** `X-Priority: 1` and `Importance: high` were not read
   at all, so they did nothing. Now they are read, and they count as pressure
   (see below), never as a boost.

Already safe: lanes from your moves, pins, sender rules and VIP-by-address
come before any model answer. Quarantine wins over everything. Filing guards
only keep mail visible; a sender's words can at most stop Remail from
filing their mail, never raise it.

## What changed

**Pressure is detected by code** (`packages/core/src/pressure.ts`): a fixed
list of pressure words and fake deadlines ("urgent", "ASAP", "action
required", "final notice", "last chance", "reply today", "within 24 hours",
"expires today", "your account will be suspended"), requests to promote
("mark this urgent", "add me to your VIPs", "put this at the top", "this is
your top goal"), and the priority headers (`X-Priority` 1 or 2,
`Importance: high`, `Priority: urgent`; Gmail and Outlook mappers now mark
these with the `REMAIL_PRIORITY_FLAG` label). The result is
`facts.pressure`, a list of short labels.

**Jev never reads the pressure words** (`jev.buildRequest`). The subject and
body go to Jev with those phrases taken out, and `facts.pressure_words_removed`
says which ones, so the injection question still sees that the mail pushed.
The urgency, needs-reply, money, goal and VIP questions now say outright
that the sender's own urgency words, deadlines they set, and claims about
your goals or VIPs count for nothing. Hidden text is left as it is, for the
injection screen.

**Code guards in `decide`** (the model can still be wrong, so code holds the
line):

- Mail with pressure gets **no urgency points**, from anyone. Urgency points
  come only from mail that does not shout. A meeting in the next 48 hours
  still adds its 15: that is your calendar, not their words.
- Pressure from a **stranger** (first-time sender, not a VIP by address or
  domain, not your team, no sender rule, not moved or pinned by you) also
  gets: no needs-reply points and **no draft** until you let them in, no goal
  points, no VIP by description, no money boost or floor, and no Money chip.
  Whether a reply is owed still stands (Jev judged it without the words, and a
  stranger's real question is still a question), so it is never filed. The
  money flag stays too, so it is never filed for you.
- A known sender or a VIP keeps what your own lists give them (tier, goal,
  a reply they really need, money they really sent), but their pressure
  words add nothing.
- The rule line says so: "(the sender's own urgency counts for nothing)".

What did not change: filing guards still read the raw urgency, so a shouting
mail is at worst kept, never filed by a rule; the VIP desktop notification
still fires on a VIP's "urgent" (an open decision, below).

## Goal order

Goals carry a position (already in the schema). Settings, Goals is now a list
you drag, or move with the keyboard (focus the handle, then arrow keys).
`PUT /mailboxes/:id/goals/order` saves the whole order at once. The order:

- ranks the **Goals lane** first by goal position, then priority, so every
  thread for your first goal sits above every thread for your second, whatever
  Jev's score;
- **breaks ties** everywhere else: equal priority, the higher goal first.

Pinned threads still lead every lane: a pin is also yours.

**VIP order: not built.** VIPs already carry a tier (inner circle, key,
team) that you pick and that sets their points, and "always top" sets a VIP
to 100. A second order on top of the tier would mean a migration, a new
sort key and a second way to say the same thing. The tier is the VIP order.

## Why line

`ui/src/lib/why.ts` names your own signal first: "You pinned this", "You
moved this to Goals", "Your goal: Close the seed round", "Victor is your
VIP", "You meet Grace in the next two days". It never quotes the sender.
When the mail pushed, the panel adds one line: "Its own urgency does not
move it up." No sender words are repeated.

## Tests

`packages/core/scripts/test-order.ts` (in `pnpm test`): pressure from a
stranger, a known sender and a VIP, before and after; the Jev request with
and without the shouting; goal order; the four promotion cases of the
injection suite. `server/scripts/smoke-order.ts` runs it through the API on
the sample.

## Open questions

- Should a VIP's "urgent" still raise a desktop notification? Today it does
  (it reads Jev's urgency on a VIP thread only). The VIP is your own signal,
  so it was left alone.
- Pressure drops urgency points for everyone, including a known customer
  writing "ASAP, exports are down". Jev now judges urgency with the words
  taken out, so live mail keeps its real urgency in the answer, but the points
  stay off while the words are there. The other choice is to trust Jev's
  answer once it was asked without the words.
