# The composer

One writing box for Remail: the reply in the Reader, the
reply on a Next card, and Compose (`W`). Read with `docs/CONTRACT.md` ("Composer") for the wiring.

## What fits an email composer, and what does not

**Fits, and is built:**

- One shared component for every writing surface, same type, padding and frame everywhere. Remail
  had three different boxes (the Reader's card with a header strip and a footer bar, Next's
  read-only button that turned into a textarea, Compose's form with its own buttons).
- The frame: one border, focus by the border alone, click the padding to type.
- Grows with the text from about five lines to a ceiling (45% of the window), then scrolls.
- One quiet action row. Left: what you do to the words (Rewrite, Offer times). Right: the save
  state, a More menu, and the one primary action.
- Banners inside the frame, above the field (`above`): the two-answers switch, "they wrote again",
  "rewritten with the new message".
- A quiet line under the frame that says the one thing that matters now.
- Chips above the field, for recipients rather than files.
- Esc that stops at the innermost thing (the rewrite field closes first).
- The draft kept across leaving and reloads. Remail already keeps replies on the server and Compose
  in memory per mailbox; both stay as they were.

**Fits, changed for mail:**

- **Send never sits on Enter.** In mail, Enter is a new paragraph. Send is `Mod Enter` from the box,
  as before, and the key is shown on the button itself because a send is the one action that leaves
  the building. On a Next card a send still arms first and goes on a second key.
- **Send is a labelled button, not an icon.** "Send" (and "Send to Riley?" when armed) says exactly
  what happens.
- **Recipients are chips with autocomplete** from the contacts route. To always; Cc and Bcc appear
  when used, behind a quiet "Cc Bcc" switch.
- **Rewrite is folded in.** One control; pressing it turns the left of the action row into the
  instruction field in place, with the same Rewrite and Cancel.

**Does not fit, and is left out:**

- `@` mentions and `/` commands: an email body is read by a person, not an agent. Nothing to
  reference.
- Long paste into a chip, drag and drop, file chips: the mailbox's send and draft actions take no
  attachments (checked in the action docs: To, Cc, Bcc, subject, body, threading; no files). The
  box says so plainly where a person would look for it, instead of offering a paperclip that cannot
  work.
- Auto-commit countdowns: nothing in Remail happens to mail on a timer.
- A model picker in the box: Remail picks the writer in Settings.

## What changed in Remail

See `docs/CONTRACT.md`, "Composer". In short: `ui/src/components/compose/Composer.tsx` (the box),
used by the Reader's reply, the reply on a Next card and Compose. Replies keep their server draft
and its save chain; Compose keeps its per-mailbox memory. Cc and Bcc are new (drafts store them,
save and send pass them to the mailbox). Discard has Undo.

## After the first-run merge (2026-12-01)

- On a phone, Next docks the composer's own action row to the bottom of the card (`actionsTarget`). One row, never two.
- Armed, the recipients give way to one tinted band that names everyone the mail goes to.
- A click or tap on the armed Send gets the same guard as Enter; inside it the button reads "Read it first".
- Esc in the Reader's reply goes back to the list, as the Cheatsheet says; the words are saved first.
