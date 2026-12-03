# First run

How a new person gets from nothing to their first real moment of value in Remail, and how the
product's few big ideas are taught by doing them. Read with `docs/NEXT.md`, `docs/HANDOFF.md` and
`docs/ORDER.md`.

## The idea in one line

Ask almost nothing, propose the rest from the person's own mail, and put them on a real card in
Next within a minute, where the product teaches itself one key at a time.

## Principles

1. **Propose, don't ask.** VIPs come from the person's sent mail and the top three are ticked.
   Topics come from their mail and are offered, not assumed. One key accepts, one key skips.
2. **One screen of setup, not a wizard.** It runs while the first sync and sort run, says how far
   they are, and never blocks on them.
3. **Teach on real work.** Every tip sits on the card it is about and goes away when the person
   does the thing it names. No tour over dead UI, no carousel, no video, no modal.
4. **One tip at a time,** and only one that applies to what is on screen.
5. **Keys on the control** in the app. Tips name keys on a keyboard and taps on a touch screen.
6. **Honest state only.** Counts are the server's. If sorting is still going, the screen says so
   and shows what is done.
7. **Out of the way after.** A five-item checklist in the sidebar until done or hidden, then gone
   for good. Tips turn off in one press, with Undo.
8. **Never weakens the send rule, never rewards sending.** The send tip teaches "read, then send"
   on a real draft and makes the second key slower to arm, not faster. No checklist item sends.

## Who sees what

| Person | First screen | Setup screen | Tips in Next | Checklist |
|---|---|---|---|---|
| New, tries the sample | Sign in | No, straight to Next | Yes | Yes |
| New, signs in with One | Sign in | Yes | Yes | Yes |
| Learned on the sample, then signs in | Sign in | Yes, on their own mail | Only what is left, plus the send tip once on the first real send | Carries over |
| Adds a second account | (stays in the app) | Yes, for that account | No | Carries over |
| Returning, or on a second device | Their inbox | No | Where they left off | Same progress |
| Skipped setup | Next | Done, nothing saved | Yes | Yes, and the Goals and VIPs lanes say how to add one |

Setup is per mailbox (each account has its own goals and VIPs). What the person has learned and the
checklist are per person, so a second account or a second device never teaches the same thing twice.

## State (server)

- **Setup** stays `settings.onboarded`, per mailbox: true once the person pressed "Start" or "Skip
  for now" on the setup screen. The sample still starts true (it opens on Next). A second account
  now starts false (before, it copied true from the first account and skipped goals and VIPs,
  which are per account).
- **Learning and the checklist** are `users.onboarding jsonb` (migration 0030), per person:

  ```json
  {
    "learned": { "pick": "<iso>", "twoKey": "<iso>", "liveSend": "<iso>", "handoff": "<iso>", "withRemail": "<iso>" },
    "done": { "next": "<iso>", "handoff": "<iso>", "ask": "<iso>", "brief": "<iso>" },
    "tipsOff": "<iso>",
    "checklistHidden": "<iso>"
  }
  ```

  The keys are closed lists in core (`ONBOARDING_LESSONS`, `ONBOARDING_ITEMS` in
  `packages/core/src/onboarding.ts`); the server refuses anything else. A mark is written once:
  the first time wins, so a replayed request changes nothing. Learning `pick` also ticks the
  `next` item and learning `handoff` ticks `handoff`, in one place in code.
- The checklist's **goal** item is marked by the server when the person sets a goal themselves (on
  the setup screen or in Settings), never by the client. The sample's own goals give no free
  progress.
- `GET /api/v1/me` carries `onboarding` (learned, tipsOff, the checklist with each item's done
  flag), so no screen waits on a second request.
- `POST /api/v1/onboarding` takes exactly one of `{ "learned": key }`, `{ "done": key }`,
  `{ "tipsOff": boolean }`, `{ "checklistHidden": boolean }`.
- `POST /api/v1/mailboxes/:id/onboarding/reset` clears the person's state and sets that mailbox's
  `onboarded` back to false (the sample stays true). Settings, General has the button.
- Marks come from the UI after the server said the action worked (the send went through, the
  hand-off started), never on a key press alone.
- The server logs one line per first-run milestone with the seconds since the user row was made:
  setup done, first card answered. That is the "time to first useful outcome" measure, kept apart
  from sign-in time and sort time (which the sync already logs).

## What is proposed, and from what

All by code. No model call on the first-run path: it is instant, it can say why, and it is the same
on the sample and on a real account.

- **VIPs**: `sentTo(ctx, 50)` (the provider's existing read of sent mail, now over 50 threads),
  minus the mailbox's own address and the signed-in email, minus list and no-reply addresses
  (`noreply`, `notifications`, `team@`, `info@`, `support@`, `hello@`, list hosts). Up to eight
  shown. Up to three start ticked, and only people written to twice or more (a row of ties is no evidence). Why line: "You wrote to them 9 times recently".
- **Goals**: `proposeGoals(threads)` matches a small closed table of topics (raising money,
  hiring, customers and pilots, a launch, contracts and legal, travel and events) with word lists
  against the subjects and snippets of the mail synced so far. A topic is offered when at least
  three threads match, most matches first, at most four. Why line: "Found in 11 synced emails".
  None are ticked. Ticking up to three makes them goals, in the order ticked.
- Goals that fit everyone ("reply to people waiting", "money or a signature") are not offered:
  the Needs reply lane and the money guard already do that work.
- **Existing goals or VIPs** (a reset, a second pass) come first and ticked. New proposals start
  unticked. Confirming never silently replaces what the person chose before.
- The time zone, when unset, is taken from the browser on Start. Not asked.

## The flow, screen by screen

### 1. Sign in (`/start`, `SignIn.tsx`)

Kept: the split with the live product on the right. Changed:

- The three numbered steps under the buttons go. They described a setup that no longer exists.
- No key hints on the sign-in buttons (nobody signs in from the keyboard, and Enter here must
  never carry over into the next screen).
- When Sign in with One is not set up on this server, the sample is the primary, and the builder
  sees one quiet sentence at the bottom: "Running Remail yourself? Set up sign-in" (to
  `/setup/connect`, or the state of a Connect app already in progress). No button for an end user.

Copy: headline "The inbox that knows what matters." Line "Remail reads your Gmail or Outlook, puts
what counts on top and drafts the replies. Nothing sends without you." Primary "Sign in with One".
Second "Try the Acme sample", under it "No account needed. A founder's week at Acme Inc." While it
opens: "Opening the sample…". Footer "Secured by One. You connect your own accounts and can revoke
them any time."

### 2. Setup (`/start`, a live mailbox with `onboarded` false)

One screen, single column, max 40rem. The header carries the live sync line on the right.

```
Remail                                        Sorting your mail · 212 of 640
--------------------------------------------------------------------------
Here's who and what matters to you
Remail found these in your mail. Keep what's right. Change it any time.

VIPS  Their mail goes in VIPs, at the top.
[x] Priya Nair   priya@acme.com            You wrote to them 9 times recently
[x] Riley Chen   riley@acme.com            You wrote to them 6 times recently
[x] ...
[ ] ...

GOALS  Pick up to three. Mail that moves a goal goes on top, in the order you pick them.
[ ] Close the round                          Found in 11 synced emails
    Investors, term sheets, data room questions.
[ ] Hire                                     Found in 4 synced emails
+ Add your own goal                                                     A

--------------------------------------------------------------------------
3 VIPs, no goals                    Skip for now  Esc     [ Start with these  ↵ ]
```

- **Keys**: `J`/`K` or the arrows move between rows (roving focus), `Space` or `X` ticks the
  focused row, `A` adds a goal (a title field opens in place; Enter adds it, Esc closes), `↵`
  starts from anywhere outside a field or a focused button, `Esc` skips. Enter on a focused button
  presses that button. Enter is ignored for 600 ms after the screen opens, so a double tap on
  sign-in can never confirm it. Focus starts on the first row.
- **Limits**: a fourth goal cannot be ticked; the row says "Three is plenty to start. Add more in
  Settings." With three ticked, `A` says the same.
- **Sync line** (`aria-live="polite"`, announced on a change of state and every quarter):
  - before anything arrives: "Reading your mail"
  - while judging: "Sorting your mail · 212 of 640"
  - done: "Sorted · 640 emails"
  - failed: "Remail could not read your mail." and a "Try again" button that runs the sync again
- **VIPs while sent mail is read**: three skeleton rows and "Reading who you write to". If the read
  fails: "Could not read your sent mail. Add VIPs any time in Settings." Not blocking.
- **Goals while mail is read**: "Still reading. Topics from your mail show up here." A topic row
  appears when it has three matches. Rows are ordered by matches when they first appear and never
  move after; once the person ticks anything the list is frozen and later topics are not added.
- **Start with these** saves the ticked VIPs, the ticked goals in the order ticked, the time zone if
  unset, sets `onboarded`, and opens Next. **Skip for now** sets `onboarded` and opens Next, saving
  nothing. The primary reads "Start" when nothing is ticked.
- Under 640 wide the why line moves under the name. The footer sticks to the bottom, and drops
  away while the add-goal field has focus so the phone keyboard never covers it.

### 3. Next, the first session (`/next`)

**The first card is chosen.** While `pick` is not learned and tips are on, the session starts on the
first plain card whose pick is a send (a reply Remail wrote), moved to the front of this session's
order, so one card teaches both the pick and the two-key send. Cards that came back from a hand-off
wait at the end of this session's order until the person has learned hand-off, so nobody closes a
thread from a hand-off they never made. The server's order is untouched.

Tips are one line in the card's own flow, just above the options, never floating, in one polite live
region. Which tip shows is code (`tipFor` in core), from the card on screen, the session and what the
person has learned. First match wins:

| When | Keyboard copy | Touch copy | Learned when |
|---|---|---|---|
| a send is armed, `twoKey` not learned | "Ready. ↵ again sends it to Priya. Esc takes it back." | "Ready. Tap Send to Priya to send it." | a send from an armed option goes through |
| a send is armed on a live mailbox, `twoKey` learned on the sample only | "This one goes to a real person. ↵ again sends it. Esc takes it back." | "This one goes to a real person. Tap Send to send it." | the first live send goes through (`liveSend`) |
| the pick is a send, `twoKey` not learned | "Remail wrote the reply below. Read it. ↵ gets it ready, ↵ again sends." | "Remail wrote the reply below. Read it, then tap Send Remail's draft. Nothing sends until you confirm." | (as above) |
| `pick` not learned | "One email at a time. ↵ takes Remail's pick, a number picks another." | "One email at a time. Tap Remail's pick, or another option." | any option on a card completes |
| two cards handled this session, the card can be handed off, `handoff` not learned | "Want Remail to work on this one? Shift H hands it off. Nothing sends." | "Want Remail to work on this one? Tap Hand off. Nothing sends." | a hand-off starts |

- While the send tip shows, Enter is ignored for 900 ms after arming (the product's own guard is
  400 ms). The armed button already reads "Send to Priya?" with the whole draft above it. While any
  send tip shows, the draft footer's own send sentence and the option's "Press again" hint step
  aside, so the rule is said once.
- `⌘J` opens Ask ready to type (before, it opened without focus and typed words fired shortcuts).
- After a hand-off starts, its toast says "With Remail now. Back in Next when it's done." with
  "Show me G W". The With Remail page carries the line "Remail works on these and
  puts each one back in Next when it's done or needs you. G then N goes back to Next." for the whole
  first visit; `withRemail` is learned when the person leaves the page.
- "Hide tips" at the end of the line sets `tipsOff`, with Undo in the toast. The checklist stays.
- Keys are spelled out for screen readers ("Press Enter"), and new controls carry
  `aria-keyshortcuts`.

**Round 3 rules on cards (decided 2026-12-01):**

- **Remail's pick is never Done while an unsent draft waits on the thread.** A hand-off that finishes says nothing is
  left to send, so the draft Remail wrote before it is stale and is discarded when the hand-off finishes (and when
  the sample seeds t09). Only Remail's untouched drafts go: a draft the person edited or saved is theirs and stays,
  and the card's pick then opens it ("Open the draft"). The grant has no delete-draft action, so a copy saved to
  the mail's own Drafts stays there.
- **A stuck card focuses its answer box** when it comes on screen: answering is its one job. Esc gives the card its
  keys back (J, K, digits); a second Esc leaves Next as before. A line under the box says which keys are live: "Esc
  for keys" while typing, "R to answer" after. Typing never reaches the card's keys while a field has focus.
- Cards back from Remail are ordered stuck, then ready to send, then done (`compareNext` on `remail`). The first
  session still holds all of them at the end until the person has handed one off.
- **On a phone the send action stays on screen.** A row stuck to the bottom of the card holds Edit and the send
  option while a long draft scrolls above it. The first tap gets it ready ("Send to Victor?"), the second sends.
- **Ask answers about what is on screen.** A Next card is a thread. A lane is a lane. Any other page (Brief, With
  Remail, Settings) is the whole inbox, said as "Looking at your whole inbox". Before, every page that was not a lane
  fell back to the last lane visited, so on Next Ask said "Looking at VIPs" and sent the VIP lane's rows as context.
  ⌘J opens Ask ready to type. The model picker moved to Settings, Writing ("Who answers in Ask your inbox"); Ask
  keeps one quiet line, "Answers by Claude Code. Change in Settings".

Empty and waiting states in Next:

- **Still sorting, nothing yet**: "Remail is still sorting your mail." Detail: "Cards show up here as
  they're ready." plus the live "212 of 640" line. The first card shows by itself when it arrives.
- **Sorted, nothing needs the person** (day one All clear): "All clear. Nothing needs you right now."
  Detail: "Remail sorted 640 emails into your lanes. Next fills up as mail arrives." Button "Open the
  inbox" `↵`.
- The end state ("That's everything that needed you") is unchanged.

### 4. The checklist (sidebar)

A small block above the account switcher: "Getting started" and "2 of 5" with a thin bar
(`role="progressbar"`) that is the real fraction. Pressing it opens the list:

| Item | Key | Done when |
|---|---|---|
| Answer a card in Next | G N | `learned.pick` |
| Hand a thread to Remail | ⇧H | `learned.handoff` |
| Pick a goal | (Settings, Goals) | a mailbox has a goal |
| Ask your inbox a question | ⌘J | a question was sent in Ask |
| Read your morning brief | G B | the Brief was opened |

Each open item is a button that goes where it is about. Done items show a check and stay. The
footer says "Press ? for every key." When all five are done the block says "You're set" until the
next page change, then goes for good. Its menu has "Hide getting started", with Undo in the toast.
On the icon rail it is a ring with the count; on a phone, a row in the More sheet.

### 5. Smart empty states

- **Goals lane, no goals**: "No goals yet." Detail: "Mail that moves a goal goes on top. Add your first
  one." Button "Add a goal" (Settings, Goals).
- **VIPs lane, no VIPs**: "No VIPs yet." Detail: "Mail from the people you pick always goes here."
  Button "Add a VIP" (Settings, VIPs).
- Other lanes keep their text.

### 6. Returning and edge states

- **Sample versus real**: the sample is labeled in the switcher as today. Signing in from the sample
  keeps the person's learning; their real mailbox runs its own setup screen.
- **Second account**: added from the switcher; the new mailbox opens on its setup screen with its own
  proposals.
- **Skipped setup**: Next works; the empty Goals and VIPs lanes say how to add one.
- **Sync running**: setup and Next both show the live line. Nothing waits on it.
- **Sync failed**: the setup line has Try again. After setup, the inbox's existing mail-health line.
- **Connect not set up**: one quiet line for the builder on the sign-in screen; `/setup/connect` is
  unchanged.
- **Reset**: Settings, General, "Getting started", "Show it again".

### 7. Accessibility, motion, sizes

- Setup is two `fieldset`s of real checkboxes with legends ("VIPs", "Goals"); a screen reader hears
  "Priya Nair, checkbox, checked, You wrote to them 9 times recently".
- Tips are one `aria-live="polite"` region; an armed send announces "Send to Priya? Press Enter to
  send, Escape to take it back."
- Touch: wording by `(pointer: coarse)`, not by width. Key badges hide on touch as they do today.
- Transitions are the existing `fade-in` and `slide-up` (150 ms), off under reduced motion.
- Every new surface uses the theme tokens only (`bg-card`, `bg-faint`, `border-border`, `text-muted-foreground`,
  the accent through `variant="primary"`), so it follows the One palette (Stone, Ink and Forest in light; Ink and
  Mint in dark) with no colour of its own.
- Checked at 390, 1024, 1280 and 1536, light and dark.

## What done looks like (measured)

- **Setup done**: `settings.onboarded`, logged with seconds since sign-in.
- **First useful outcome**: `learned.pick` (a card answered), logged with seconds since sign-in.
- **Getting started done**: all five items, or hidden. The first session is not "done" by a count of
  tips: a person whose mail never offers a hand-off has still had a good first session.

## Not doing, and why

- **No model call for proposals.** A model could name goals better but adds seconds and a failure
  mode to the first screen. Code is instant, explainable and the same on the sample. A model pass
  that only adds rows could come later (the owner's call).
- **No setup on the sample.** Confirming a stranger's goals teaches nothing.
- **No universal goals.** They duplicate built-in behavior.
- **No reordering on the setup screen.** Tick order is the order; drag lives in Settings.
- **No keyboard drill or practice inbox.** The real first cards are the practice.
- **No welcome screen, tour, carousel or video.** No streaks, confetti or points.
- **No checklist item that sends or that a one-goal person cannot do.**
- **No questions about name, time zone, brief time or writing style.** Each has a default or is read
  from the account or the browser.
