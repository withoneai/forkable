# INBOX.md

Plain-English rules for where an email lands. Code compiles this file into
the policy that runs on every message. Edit it and restart; nothing else to
configure. Jev never reads this file: it answers questions, this file decides
what the answers mean.

## Who I am

Dana, CEO of Acme Inc. The sample inbox is hers. In a live mailbox this line
is replaced by what you type in onboarding.

## Lanes (first match wins)

- other: a receipt, a newsletter or a notification
- screener: first-time sender, not a VIP, not on my team, not screened yet
- vip: sender is a VIP, or a VIP is on the thread
- goals: goal probability at least 0.5
- reply: needs a reply from me, probability at least 0.6, and the ball is with me
- other: a calendar invitation
- other: everything else

A calendar invitation checks VIP and goals before falling to Other, so an
invite from a VIP or tied to a goal lands there with the rest of their mail,
and a first-time sender's invite goes to the screener like any other
first-time mail.

## Screening

- quarantine when any injection signal is at least 0.7
- strip when any injection signal is at least 0.35
- a screened-out sender goes to Other and is never judged again

A calendar invite that looks like spam or a scam is quarantined on the same
two numbers above, not a separate setting.

## What counts as automated, money or a promise

- automated: probability at least 0.5
- money or a signature: probability at least 0.5
- a promise of mine: probability at least 0.6

Jev answers three more questions about every message: whether a system or a
list sent it, whether money, a signature or a legal deadline is involved, and
where the conversation stands (a question is open, something was promised,
resolved, or closed with a thank you). The first two lines say when those
count as yes. The third is for "Did you promise something?": at or over it,
the thread is listed under "You promised" in the brief until it is done or a
later message closes it.

## Priority (0 to 100)

- goal weight (0 to 10) times goal probability, times 5
- VIP tier adds: inner circle 30, key account 20, team 15
- urgency adds: within the hour 20, today 12, this week 6
- needs a reply adds 10
- a meeting with them in the next 48 hours adds 15
- a cold pitch loses 30
- a newsletter, receipt or notification loses 40

## Money, signatures and legal deadlines

- never file it automatically
- its priority is never below 60
- it adds 20
- it ignores the newsletter, receipt and notification penalty
- a cold pitch gets no floor
- a paid receipt gets no floor
- it is always in the brief

This is a hard rule that sits above the lanes. Mail counts when the money or
signature answer is at or over its line (see "What counts"): an invoice to
pay, a contract to sign, payroll, a tax filing, a lease, a legal deadline.
Such a thread stays in the lane the rules above gave it, with a money flag
and the priority floor, so an invoice from a no-reply address sits at the top
of Other instead of sinking with the newsletters. Remail never files it for
you; only you can mark it done. A quarantined message gets none of this.

## Filing

What Remail may file for you. Filing marks the thread done and archives it in
your mailbox, the same as pressing Done. Delete a line to turn that rule off.

- file a cold pitch when Jev is at least 0.8 sure
- file a cold pitch at 0.5 or more from someone I never wrote to or met
- file automated mail that is not about money
- file a thread that closed with a thank you
- file a resolved thread that needs no reply
- file a calendar invitation that is already on my calendar

These always win, whatever the lines above say. They are written here so
this file tells the whole truth, but they live in code and cannot be turned
off:

- never file money, a signature or a legal deadline
- never file a pinned thread
- never file a Check row
- never file when a reply is owed or the ball is with me
- never file mail from my team
- never file a quarantined or stripped message
- never file when they owe the next move
- never file an invitation I have not answered
- never file anything urgent today or sooner
- never file a thread I moved or kept open
- never file mail from a sender I told Remail never to file

Threads about the same thing close together. Remail groups threads into a
matter: the same sender and the same invoice or document number, or the same
sender and subject once reminders, dates and numbers are taken out. Three
things close a matter's open threads, each recorded with its reason and
undoable like any filing: a payment receipt closes the reminders for that
invoice, a "completed" or "signed by all parties" notice closes the request
and its reminders, and an invitation is filed once its event has ended. This
is the one way a money thread is closed without you: by its own receipt or
its own signed notice, sent from the same address as the thread it closes.
A receipt from another address, or from a service that sends for many
vendors, is only a suggestion. The guards above still win here: when a reply
is owed, the sender is on my team, it is urgent today or sooner, or the
thread is pinned, moved by me or a Check row, Remail suggests the close and
never does it, whatever the filing setting. A thread I reopened is left
alone. With filing on suggest, all of these are suggested, not done.

Nothing is filed silently. Settings has three choices: off, suggest (the
default: nothing is filed, Remail lists what it would file and you file them
with one click) and on. When it is on, every filed thread is listed under
"Filed by Remail" with the reason in words, and one click puts it back. A
thread you put back is never filed again unless someone writes on it. A rule
that rests on a shaky judgment files nothing: the row gets Check and the
reason says what Remail would have done. One exception to "the ball is with
me": a cold pitch from someone I never wrote to or met. Every pitch asks for
a reply, and a stranger's pitch is owed none. "Already on my calendar" means the
event is synced and you have answered it, or you organize it.

## The Check badge

- show it when the judgment the lane rests on is below 0.6 confidence
- also show it when a probability sits within 0.15 of its line
- also show it when money or a signature sits within that band
- never file silently: a Check row keeps its lane but asks you to confirm
- never show it for the lane of a thread I moved: my move is the confirmation

## Drafts

- write a draft when a reply is needed and the sender is not screened out
- never write a draft for a VIP whose rule says never auto-draft
- never send. Only your keypress sends

## Follow-ups

- when I wrote last and nobody answered, nudge after 3 days
- a VIP rule can shorten or lengthen this

Write "3 business days" to skip weekends. A due follow-up brings the thread
back to the inbox once, even if you marked it done or snoozed it, with a
Follow up chip. Anyone writing again resets it.
