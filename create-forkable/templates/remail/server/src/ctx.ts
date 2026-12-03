import { eq } from "drizzle-orm";
import { desktopNotify, notifyOf, schema, type Ctx, type MailboxEvent, type MailboxRow, type SettingsRow, type UserRow } from "@remail/core";
import type { CoreDeps } from "./deps.js";

/** The settings row for a mailbox, created with defaults when missing. */
export async function loadSettings(deps: Pick<CoreDeps, "db">, mailboxId: string): Promise<SettingsRow> {
  const [row] = await deps.db.select().from(schema.settings).where(eq(schema.settings.mailboxId, mailboxId)).limit(1);
  if (row) return row;
  await deps.db.insert(schema.settings).values({ mailboxId }).onConflictDoNothing();
  const [created] = await deps.db.select().from(schema.settings).where(eq(schema.settings.mailboxId, mailboxId)).limit(1);
  if (!created) throw new Error("could not create the settings row");
  return created;
}

/** Everything core needs to act for one mailbox; `emit` fans out to the mailbox's SSE streams. */
export async function buildCtx(deps: CoreDeps, mailbox: MailboxRow, user: UserRow, settings?: SettingsRow): Promise<Ctx> {
  const s = settings ?? (await loadSettings(deps, mailbox.id));
  return {
    db: deps.db,
    mailbox,
    user,
    settings: s,
    oneConnect: deps.oneConnect,
    env: deps.env,
    emit: (event) => {
      deps.hub.emit(mailbox.id, event);
      desktop(deps, s, event);
    },
  };
}

/**
 * The desktop side of the two events that are worth an interruption: a brief
 * that was just written and a VIP who needs you now. Only when Remail runs on
 * the user's own machine and settings.notify.desktop is on. Never throws.
 */
function desktop(deps: CoreDeps, settings: SettingsRow, event: MailboxEvent): void {
  if (event.type !== "urgent" && event.type !== "brief_ready") return;
  notifyDesktop(deps, settings, event.title, event.body);
}

/** A desktop notification, when Remail runs locally and the user turned them on. A no-op otherwise. Never throws. */
export function notifyDesktop(deps: CoreDeps, settings: SettingsRow, title: string, body: string): void {
  if (!deps.env.LOCAL || !notifyOf(settings).desktop) return;
  try {
    (deps.notifier ?? desktopNotify)(title, body);
  } catch {
    // a notification is a nicety
  }
}
