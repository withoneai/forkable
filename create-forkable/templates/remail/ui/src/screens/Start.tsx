import { useEffect } from "react";
import type { ApiMailbox } from "@remail/core/api-types";
import { useMailbox } from "@/lib/mailbox";
import { Splash } from "@/components/Splash";
import { SignIn } from "./SignIn";
import { Setup } from "./Setup";

/** A live account that was never set up: its goals and VIPs are per account, so each one gets the setup screen once. */
export function pendingSetup(mailboxes: ApiMailbox[]): ApiMailbox | null {
  return mailboxes.find((m) => m.source !== "sample" && !m.onboarded && m.status !== "paused") ?? null;
}

/**
 * /start: sign in (or try the sample), else the one setup screen for an account that needs it.
 * docs/ONBOARDING.md, sections 1 and 2.
 */
export function Start() {
  const { loading, mailboxes, mailbox, select } = useMailbox();
  const pending = pendingSetup(mailboxes);
  useEffect(() => { if (pending && mailbox?.id !== pending.id) select(pending.id); }, [pending, mailbox?.id, select]);
  if (loading) return <Splash />;
  if (pending) return <Setup key={pending.id} mailbox={pending} />;
  return <SignIn />;
}
