import { useQueryClient } from "@tanstack/react-query";
import { useOneConnect } from "@withone/connect/react";
import { useMailbox } from "@/lib/mailbox";
import { keys } from "@/lib/queries";
import { toast } from "@/lib/toast";

/**
 * Sign in with One again, for the mail account this mailbox is on. It is the one
 * way to add something the first sign-in left out (sending, moving mail, files),
 * so every "Remail is not allowed to" message ends in this button.
 *
 * `ready` is false when Sign in with One is not set up here (the sample on a
 * fresh computer): the button is then disabled and `why` says what to do.
 */
export function useSignInAgain(mailboxId: string) {
  const { mailbox, me } = useMailbox();
  const qc = useQueryClient();
  const connect = useOneConnect({
    authorizeUrl: "/api/one/authorize",
    connector: mailbox?.mailProvider === "outlook-mail" ? "outlook-mail" : "gmail",
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.me });
      void qc.invalidateQueries({ queryKey: keys.access(mailboxId) });
      toast({ title: "Signed in again", detail: "Remail now has the access you allowed." });
    },
    onError: (message) => toast({ title: "Sign in did not finish", detail: message, tone: "destructive" }),
  });
  const ready = me?.connect.configured ?? false;
  return {
    ready,
    /** Set only when the button cannot work. */
    why: ready ? null : me?.local ? "Sign in with One is not set up on this computer yet." : "Sign in with One is not set up on this server yet.",
    /** Where the one-time setup lives, on a computer that can do it. */
    setupPath: !ready && me?.local ? "/setup/connect" : null,
    busy: connect.status === "connecting",
    open: connect.open,
  };
}
