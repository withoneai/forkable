// Audit 2 H4: every account has a sign-in generation (users.signin_generation). A local OAuth code and every
// bearer token (access and refresh) carry the generation they were made in, and answer only while it is still the
// account's. Ending a sign-in (a disconnect here, or a sign-in One ended) moves the account to the next generation
// in the same transaction that revokes its tokens and drops its unused codes, so:
//   - a code handed out before the end can never be exchanged after it,
//   - a refresh token cannot mint a new pair after it,
//   - signing in again later starts a new generation and never revives what the old one issued.

import { and, eq, isNull, sql } from "drizzle-orm";
import { dbSchema, type Db } from "@searchable/core";

const { users, oauthCodes, oauthTokens, connectTokens, connectUsers } = dbSchema;

/** The generation codes and tokens of `userId` are stamped with now. A missing account reads as -1, which nothing carries. */
export async function signInGeneration(db: Db, userId: string): Promise<number> {
  const [r] = await db.select({ g: users.signinGeneration }).from(users).where(eq(users.id, userId)).limit(1);
  return r ? r.g : -1;
}

/**
 * Ends the account's current sign-in generation: next generation, every token revoked, every unused code gone.
 * Pass the caller's transaction so it lands with the rest of the change; on its own it runs in one.
 */
export async function endSignInGeneration(db: Db, userId: string, tx?: Db): Promise<void> {
  const run = async (t: Db) => {
    const now = new Date();
    // the account row first, then its tokens: the same order as a local refresh (audit 3 Medium 1)
    await lockAccount(t, userId);
    await t.update(users).set({ signinGeneration: sql`${users.signinGeneration} + 1` }).where(eq(users.id, userId));
    await t.update(oauthTokens).set({ revokedAt: now }).where(and(eq(oauthTokens.userId, userId), isNull(oauthTokens.revokedAt)));
    await t.delete(oauthCodes).where(eq(oauthCodes.userId, userId));
  };
  if (tx) return run(tx);
  await inTxRetry(db, run);
}

/**
 * Locks the account row (FOR UPDATE) and answers its sign-in generation, or null when there is no account.
 * Every transaction that changes or depends on a sign-in takes this lock FIRST (audit 3 Medium 1), so two
 * of them can never hold each other's rows.
 */
export async function lockAccount(tx: Db, userId: string): Promise<number | null> {
  const r = await tx.execute(sql`select signin_generation from users where id = ${userId} for update`);
  const row = r.rows[0] as { signin_generation: number } | undefined;
  return row ? Number(row.signin_generation) : null;
}

/** Postgres deadlock (40P01) or serialization failure (40001), from pg or wrapped by drizzle. */
export const isDeadlock = (e: unknown): boolean => {
  const x = e as { code?: string; cause?: { code?: string } };
  const code = x?.code ?? x?.cause?.code;
  return code === "40P01" || code === "40001";
};

/** Runs `run` in one transaction; a deadlock victim runs the WHOLE transaction again (audit 3 Medium 1). */
export async function inTxRetry<T>(db: Db, run: (tx: Db) => Promise<T>, tries = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction((t) => run(t as unknown as Db));
    } catch (e) {
      if (attempt >= tries || !isDeadlock(e)) throw e;
      await new Promise((r) => setTimeout(r, 20 * attempt + Math.random() * 30));
    }
  }
}

export interface RetireOptions {
  /** One ended the sign-in (not the person): keep an ended record so the sign-in screen can say so once. */
  ended?: boolean;
}

/** The retirement inside a caller's transaction. The caller holds the person's lock (withUserLocks). */
export async function retireAccountTx(tx: Db, userId: string, opts: RetireOptions = {}): Promise<void> {
  // the account row first (audit 3 Medium 1): every transaction that changes a sign-in locks it before anything else
  await endSignInGeneration(tx, userId, tx);
  if (opts.ended) {
    const now = new Date();
    await tx.update(connectTokens).set({ sealed: null, expiresAt: null, endedAt: now, endedReason: "ended", refreshPendingAt: null, updatedAt: now }).where(eq(connectTokens.userId, userId));
  } else {
    await tx.delete(connectTokens).where(eq(connectTokens.userId, userId));
  }
  await tx.delete(connectUsers).where(eq(connectUsers.userId, userId));
}


/**
 * Audit 3 High 2: what an authorization saw when it was given. A code or an agent's tokens are issued only while
 * all of it still holds, checked in the transaction that issues them (the account row locked first):
 *   - the account's sign-in generation is the one captured at authorization,
 *   - the browser session that gave it is still bound to the account in that generation (when there is one),
 *   - for a real account, its sign-in marker is live on the app this server runs now.
 * So an approval given before a retirement can never mint credentials in the next generation.
 */
export interface SignInSnapshot { userId: string; generation: number; sid: string | null; isSample: boolean }

export class SignInChanged extends Error {}

export async function assertSignInHolds(tx: Db, snap: SignInSnapshot, live: (marker: { reference: string; clientId: string | null } | undefined) => boolean, sidKey: (sid: string) => string): Promise<void> {
  const generation = await lockAccount(tx, snap.userId);
  if (generation === null || generation !== snap.generation) throw new SignInChanged("The sign-in changed before access was given.");
  if (snap.sid !== null) {
    const r = await tx.execute(sql`select user_id, generation from sessions where sid = ${sidKey(snap.sid)}`);
    const s = r.rows[0] as { user_id: string; generation: number } | undefined;
    if (!s || s.user_id !== snap.userId || Number(s.generation) !== generation) throw new SignInChanged("This browser is no longer signed in to that account.");
  }
  if (!snap.isSample) {
    const [m] = await tx.select({ reference: connectUsers.reference, clientId: connectUsers.clientId }).from(connectUsers).where(eq(connectUsers.userId, snap.userId)).limit(1);
    if (!live(m)) throw new SignInChanged("The account's Sign in with One has ended.");
  }
}
