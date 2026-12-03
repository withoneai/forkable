import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Save } from "lucide-react";
import { ApiError } from "@/lib/api";
import { useAllowed, useCompose, useComposeSend } from "@/lib/queries";
import { useMailbox } from "@/lib/mailbox";
import { toast } from "@/lib/toast";
import { offerUndo } from "@/lib/undo";
import { MOD } from "@/lib/utils";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { type Attendee } from "../calendar/AttendeeInput";
import { ATTACH_NOTE, Composer } from "../compose/Composer";

const NO_SEND = "Remail does not have permission to send from this account yet.";
/** The one way forward when sending is not allowed: Access, where Sign in again lives. */
const UpdateAccess = ({ onClick }: { onClick: () => void }) => <Link to="/access" onClick={onClick} className="font-medium underline underline-offset-2">Update access</Link>;

// What has been typed, per mailbox. It outlives the dialog and the inbox screen: closing Compose, or leaving
// for another screen, never throws a message away. Only Send, Save draft and Discard empty it.
type Kept = { to: Attendee[]; cc: Attendee[]; bcc: Attendee[]; subject: string; body: string };
const kept = new Map<string, Kept>();

/**
 * A new message, in the shared composer. Send sends it through the mailbox; nothing leaves until you press Send
 * (or Cmd+Enter inside this dialog). "Save draft" puts it in the mailbox's own Drafts instead. Discard empties it
 * at once and Undo (the toast, or Z) brings every word back.
 */
export function ComposeDialog({ mailboxId, open, onClose }: { mailboxId: string; open: boolean; onClose: () => void }) {
  const first = kept.get(mailboxId);
  const [to, setTo] = useState<Attendee[]>(() => first?.to ?? []);
  const [cc, setCc] = useState<Attendee[]>(() => first?.cc ?? []);
  const [bcc, setBcc] = useState<Attendee[]>(() => first?.bcc ?? []);
  const [subject, setSubject] = useState(() => first?.subject ?? "");
  const [body, setBody] = useState(() => first?.body ?? "");
  const [failed, setFailed] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const hasText = to.length > 0 || cc.length > 0 || bcc.length > 0 || subject.length > 0 || body.length > 0;
  useEffect(() => { if (hasText) kept.set(mailboxId, { to, cc, bcc, subject, body }); else kept.delete(mailboxId); }, [mailboxId, to, cc, bcc, subject, body, hasText]);
  const form = useRef<HTMLFormElement>(null);
  const save = useCompose(mailboxId);
  const send = useComposeSend(mailboxId);
  const allowed = useAllowed(mailboxId, open);
  const mailName = useMailbox().mailbox?.mailProvider === "outlook-mail" ? "Outlook" : "Gmail";
  const busy = save.isPending || send.isPending;
  const ready = to.length > 0 && subject.trim().length > 0;

  // Where typing goes when the dialog opens: the first field still empty, so a message brought back with W
  // carries on where it stopped. Never a recipient's remove button, where Enter would drop the recipient.
  const focusOn: "to" | "subject" | "body" = to.length === 0 ? "to" : subject.length === 0 ? "subject" : "body";

  const restore = (k: Kept) => { setTo(k.to); setCc(k.cc); setBcc(k.bcc); setSubject(k.subject); setBody(k.body); };
  const reset = () => { restore({ to: [], cc: [], bcc: [], subject: "", body: "" }); setFailed(null); setRefused(false); kept.delete(mailboxId); };
  /** Send, Save draft and Discard end the message. Esc and a click outside only hide it: W brings it back as it was. */
  const close = () => { onClose(); reset(); };
  /** Discard at once; Undo puts every field back as it was. */
  const discard = () => {
    const was: Kept = { to, cc, bcc, subject, body };
    close();
    const undo = offerUndo(() => { restore(was); kept.set(mailboxId, was); toast({ title: "Message back", detail: "Press W to open it" }); });
    toast({ title: "Message discarded", detail: was.subject.trim() || undefined, actions: [{ label: "Undo", onClick: undo }] });
  };
  const input = () => ({ to: to.map((a) => a.email), cc: cc.map((a) => a.email), bcc: bcc.map((a) => a.email), subject: subject.trim(), body });

  const saveDraft = (after?: string) => {
    if (!ready || busy) return;
    setFailed(null);
    save.mutate(input(), {
      onSuccess: () => { toast({ title: `Saved to ${mailName} Drafts`, detail: after ?? subject.trim() }); close(); },
      onError: (e) => setFailed(`Not saved. ${e.message}`),
    });
  };
  const sendNow = () => {
    if (!ready || busy || !allowed.send) return;
    setFailed(null); setRefused(false);
    send.mutate(input(), {
      onSuccess: () => { toast({ title: "Sent", detail: `to ${to.map((a) => a.name ?? a.email).join(", ")}` }); close(); },
      // Nothing left the mailbox. The words stay in the dialog, and Save draft still works.
      onError: (e) => {
        const noAccess = e instanceof ApiError && e.status === 403;
        setRefused(noAccess);
        setFailed(noAccess ? `Not sent. ${NO_SEND}` : `Not sent. ${e.message} Your message is still here.`);
      },
    });
  };

  const notes = failed
    ? <p role="alert" className="border-t border-border bg-destructive-text/[0.06] px-3.5 py-2 text-xs text-destructive-text">{failed}{refused && <> <UpdateAccess onClick={onClose} /></>}</p>
    : !allowed.send ? <p role="note" data-no-send className="border-t border-border bg-faint px-3.5 py-2 text-xs text-muted-foreground">{NO_SEND} <UpdateAccess onClick={onClose} /></p> : null;

  return (
    <Dialog open={open} onClose={onClose} title="New message" className="max-w-[40rem]" sheet>
      <form
        ref={form}
        data-compose
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => { e.preventDefault(); }}
        onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); e.stopPropagation(); sendNow(); } }}
      >
        <Composer
          mailboxId={mailboxId}
          label="Message"
          size="sheet"
          recipients={{
            to, cc, bcc, autoFocus: focusOn === "to",
            onChange: (n) => { setTo(n.to); setCc(n.cc); setBcc(n.bcc); },
          }}
          subject={{ value: subject, onChange: setSubject, autoFocus: focusOn === "subject" }}
          body={body}
          onBodyChange={setBody}
          bodyLabel="Message"
          placeholder="Write your message"
          autoFocusBody={focusOn === "body"}
          below={notes}
          attachNote={ATTACH_NOTE}
          // The way out sits on the left, away from Send; Save draft stays beside it, the quiet second choice.
          tools={hasText
            ? <Button type="button" size="sm" variant="ghost" data-compose-discard onClick={discard}>Discard</Button>
            : <Button type="button" size="sm" variant="ghost" onClick={close}>Cancel</Button>}
          secondary={(
            <>
              <Button type="button" size="sm" variant="ghost" icon={<Save />} loading={save.isPending} disabled={!ready || busy} onClick={() => saveDraft()} title={ready ? undefined : "Add a recipient and a subject"}>
                <span className="max-sm:hidden">Save draft</span>
              </Button>
            </>
          )}
          primary={{
            label: "Send",
            onClick: sendNow,
            keyHint: `${MOD} ↵`,
            loading: send.isPending,
            disabled: !ready || busy || !allowed.send,
            title: !allowed.send ? NO_SEND : ready ? `Send (${MOD} Enter)` : "Add a recipient and a subject",
          }}
        />
      </form>
    </Dialog>
  );
}
