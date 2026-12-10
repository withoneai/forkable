// Ending an account's sign-in (audit 3 High 1). One operation, used by every path that ends one: the
// Disconnect button (any mode, `off` included), a sign-in One ended (invalid_grant in token mode), and a
// grant One says is gone in key mode. Under the person's lock and in ONE transaction it:
//   - removes the sign-in marker, whichever kind of Connect app made it (token, cu_ reference, staged),
//   - removes the sealed token pair (or keeps an "ended" record when One ended it, for the one-line notice),
//   - moves the account to its next sign-in generation, revoking every local bearer and dropping every code.
// Browser sessions carry the generation they were signed in at (audit 3 High 6), so they stop counting in the
// same commit. A crash anywhere leaves either the whole sign-in or none of it: never a gone grant whose local
// credentials still answer.

import { eq, sql } from "drizzle-orm";
import { dbSchema, forgetGrant, type Db } from "@searchable/core";
import { withUserLocks } from "./default-connect.js";
import { inTxRetry, lockAccount, retireAccountTx, type RetireOptions } from "./signin-generation.js";
import { sidKey } from "./session.js";

export { retireAccountTx, type RetireOptions };

const { connectTokens, connectUsers, connectRetirements } = dbSchema;

/**
 * Retires the account's sign-in: its own lock, one transaction, retried whole on a deadlock.
 * `locked`: the caller already holds the person's lock (the package's token store calls inside it).
 */
export async function retireAccount(db: Db, userId: string, opts: RetireOptions & { locked?: boolean; ifMarker?: MarkerVersion } = {}): Promise<boolean> {
  const go = () => inTxRetry(db, async (tx) => {
    // audit 4 item 2: only the grant version that failed: a marker replaced since (a newer sign-in) is left alone
    if (opts.ifMarker) {
      await lockAccount(tx, userId);
      const r = await tx.execute(sql`select reference, client_id, updated_at from connect_users where user_id = ${userId} for update`);
      const now = r.rows[0] as { reference: string; client_id: string | null; updated_at: Date | string } | undefined;
      if (!now || !sameMarker(now, opts.ifMarker)) return false;
    }
    await retireAccountTx(tx, userId, opts);
    return true;
  });
  const done = opts.locked ? await go() : await withUserLocks(db, [userId], go);
  forgetGrant(userId);
  return done;
}

/** A sign-in marker as one call saw it: the grant version a refusal belongs to. */
export interface MarkerVersion { reference: string; clientId: string | null; updatedAt: Date }
const sameMarker = (row: { reference: string; client_id: string | null; updated_at: Date | string }, m: MarkerVersion) =>
  row.reference === m.reference && (row.client_id ?? null) === (m.clientId ?? null) && new Date(row.updated_at).getTime() === m.updatedAt.getTime();

/** The marker an account holds now, to pin a call to its grant version. */
export async function markerVersion(db: Db, userId: string): Promise<MarkerVersion | null> {
  const [m] = await db.select({ reference: connectUsers.reference, clientId: connectUsers.clientId, updatedAt: connectUsers.updatedAt }).from(connectUsers).where(eq(connectUsers.userId, userId)).limit(1);
  return m ?? null;
}

/**
 * Audit 4 item 2: One said for certain the grant behind `marker` is gone. Retire exactly that grant version. If the
 * retirement fails, a durable row asks the scheduler to try again (the account reads as signed out meanwhile) and the
 * log says it failed; success is never logged unless it happened.
 */
export async function retireForGrantLoss(db: Db, userId: string, marker: MarkerVersion, log: (line: string) => void = () => {}): Promise<"retired" | "newer" | "pending"> {
  try {
    const done = await retireAccount(db, userId, { ended: true, ifMarker: marker });
    await db.delete(connectRetirements).where(eq(connectRetirements.userId, userId)).catch(() => {});
    log(done
      ? "[search] connect: One says this person's grant is gone; they are signed out here, in their AI apps and CLI, until they sign in again"
      : "[search] connect: One said an older grant of this person is gone; a newer sign-in replaced it, so nothing was signed out");
    return done ? "retired" : "newer";
  } catch (e) {
    const why = e instanceof Error ? e.message.slice(0, 200) : "unknown error";
    try {
      await db.insert(connectRetirements).values({ userId, reference: marker.reference, clientId: marker.clientId, markerUpdatedAt: marker.updatedAt, attempts: 1, lastError: why })
        .onConflictDoUpdate({ target: connectRetirements.userId, set: { attempts: sql`${connectRetirements.attempts} + 1`, lastError: why } });
    } catch { /* the database is down: the next refusal or the scheduler's pass tries again */ }
    log(`[search] connect: One says a grant is gone, but signing that person out failed (${why}); Searchable will try again and treats them as signed out until then`);
    return "pending";
  }
}

/** The scheduler's pass over retirements that failed before. Answers how many are still waiting. */
export async function retryRetirements(db: Db, log: (line: string) => void = () => {}): Promise<number> {
  const rows = await db.select().from(connectRetirements);
  let left = 0;
  for (const r of rows) {
    const out = await retireForGrantLoss(db, r.userId, { reference: r.reference, clientId: r.clientId, updatedAt: r.markerUpdatedAt }, log);
    if (out === "pending") left++;
  }
  return left;
}

/** Whether a retirement for this account is still waiting (the account reads as signed out). */
export async function retirementPending(db: Db, userId: string): Promise<boolean> {
  const [r] = await db.select({ id: connectRetirements.userId }).from(connectRetirements).where(eq(connectRetirements.userId, userId)).limit(1);
  return !!r;
}

/** Tests: whether anything of a sign-in is left for this account. */
export async function signInLeft(db: Db, userId: string): Promise<{ marker: boolean; pair: boolean }> {
  const [m] = await db.select({ id: connectUsers.userId }).from(connectUsers).where(eq(connectUsers.userId, userId)).limit(1);
  const [p] = await db.select({ id: connectTokens.userId }).from(connectTokens).where(sql`${connectTokens.userId} = ${userId} and ${connectTokens.sealed} is not null`).limit(1);
  return { marker: !!m, pair: !!p };
}

/**
 * Audit 4 item 3: an account-wide action from a browser (sign-out ends the person's agent sign-ins, Disconnect
 * retires the sign-in) runs only while that browser's session is still bound to the account in its current
 * generation, checked under the person's lock and in the same transaction as the action. A stale browser (from
 * before a retirement or an app switch) gets false and may only clear its own cookie. The generation check, not
 * the sign-in marker, is what counts, so Disconnect still cleans up in `off` mode.
 */
export async function withCurrentSession(db: Db, userId: string, sid: string, act: (tx: Db) => Promise<void>): Promise<boolean> {
  if (!sid) return false;
  return withUserLocks(db, [userId], () => inTxRetry(db, async (tx) => {
    const generation = await lockAccount(tx, userId);
    if (generation === null) return false;
    const r = await tx.execute(sql`select user_id, generation from sessions where sid = ${sidKey(sid)} for update`);
    const row = r.rows[0] as { user_id: string; generation: number } | undefined;
    if (!row || row.user_id !== userId || Number(row.generation) !== generation) return false;
    await act(tx);
    return true;
  }));
}
