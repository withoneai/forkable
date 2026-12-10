// Locks that keep two pieces of work apart: one migration run per database, one sync run per source.
//
// On Postgres these are session advisory locks, exactly as before this file existed: the same keys
// (hashtext of the same text), the same statements, the same connections. They exclude across
// processes, because each holder is its own session.
//
// On PGlite every connection is the same session (db/pglite-wire.ts), so a session advisory lock
// is re-entrant for everyone and excludes nothing. There the locks live in this process, keyed the
// same way. That is complete, because only one process can have a PGlite folder open
// (db/pglite.ts keeps a lock file next to it).
//
// The transaction advisory locks (pg_advisory_xact_lock in consolidate/cluster.ts and
// entities/resolve.ts) are not here on purpose: on PGlite only one transaction runs at a time at
// all, so two holders can never overlap, and the statement itself still runs fine.

import pg from "pg";
import { pgliteFor } from "./engine.js";

export interface Lease { release(): Promise<void> }

// ---------- in-process locks (PGlite) ----------

const held = new Map<string, (() => void)[]>();   // key -> waiters; present means held

function localTry(key: string): boolean {
  if (held.has(key)) return false;
  held.set(key, []);
  return true;
}
function localWait(key: string): Promise<void> {
  if (localTry(key)) return Promise.resolve();
  return new Promise((go) => held.get(key)!.push(go));
}
function localRelease(key: string): void {
  const w = held.get(key);
  if (!w) return;
  const next = w.shift();
  if (next) next(); else held.delete(key);   // handed straight to the next waiter, still held
}
const localKey = (port: number, key: string) => `${port}\u0000${key}`;

/** Drops every in-process lock of a PGlite that closed. */
export function forgetLocalLocks(port: number): void {
  for (const [k, waiters] of held) {
    if (!k.startsWith(`${port}\u0000`)) continue;
    held.delete(k);
    for (const go of waiters) go();
  }
}

// ---------- leases: try once, hold for as long as the work runs ----------

/**
 * Takes the lock named `key` if nobody has it, else null. Never waits.
 * Postgres: `pg_try_advisory_lock(hashtext(key))` on a connection of its own, outside the pool (a
 * run holds its lease for minutes, and pooled lock holders once took every pool slot).
 */
export async function tryLease(db: { $client: pg.Pool }, key: string): Promise<Lease | null> {
  const lite = pgliteFor(db);
  if (lite) {
    const k = localKey(lite.port, key);
    if (!localTry(k)) return null;
    let done = false;
    return { async release() { if (!done) { done = true; localRelease(k); } } };
  }
  const client = new pg.Client(db.$client.options);
  client.on("error", () => { /* Postgres restarted under the holder: never crash the process */ });
  await client.connect();
  let locked = false;
  try {
    const r = await client.query("select pg_try_advisory_lock(hashtext($1)) as ok", [key]);
    locked = !!r.rows[0]?.ok;
  } finally {
    if (!locked) await client.end().catch(() => {});
  }
  if (!locked) return null;
  return {
    async release() {
      await client.query("select pg_advisory_unlock(hashtext($1))", [key]).catch(() => {});
      await client.end().catch(() => {});
    },
  };
}

/** Which of these leases someone holds right now. A probe that gets one lets it go at once. */
export async function leasesHeld(db: { $client: pg.Pool }, keys: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!keys.length) return out;
  const lite = pgliteFor(db);
  if (lite) {
    for (const k of keys) if (held.has(localKey(lite.port, k))) out.add(k);
    return out;
  }
  const probe = new pg.Client(db.$client.options);
  probe.on("error", () => { /* Postgres went away: nothing is held */ });
  await probe.connect();
  try {
    for (const id of keys) {
      const r = await probe.query("select pg_try_advisory_lock(hashtext($1)) as ok", [id]);
      if (r.rows[0]?.ok) await probe.query("select pg_advisory_unlock(hashtext($1))", [id]);
      else out.add(id);
    }
  } finally {
    await probe.end().catch(() => {});
  }
  return out;
}

// ---------- a waiting lease ----------

/**
 * Waits up to `timeoutMs` for the lock named `key`, on a connection of its own (Postgres) or in this
 * process (PGlite), so the holder may keep using the pool. Null when the wait ran out.
 */
export async function waitLease(db: { $client: pg.Pool }, key: string, timeoutMs = 90_000): Promise<Lease | null> {
  const lite = pgliteFor(db);
  if (lite) {
    const k = localKey(lite.port, key);
    if (!localTry(k)) {
      // Queue one waiter and keep its own handle. On a timeout the waiter is taken out of the queue;
      // if the lock reached it in the same tick, it is handed straight on. A timed-out waiter can
      // never end up holding the lock (audit 6.2 #10: it used to stay queued and strand the lock).
      let granted = false;
      let timedOut = false;
      let go!: () => void;
      const arrived = new Promise<void>((r) => { go = () => { granted = true; if (timedOut) localRelease(k); else r(); }; });
      held.get(k)!.push(go);
      let timer: NodeJS.Timeout | undefined;
      const got = await Promise.race([arrived.then(() => true), new Promise<false>((r) => { timer = setTimeout(() => r(false), timeoutMs); })]);
      clearTimeout(timer);
      if (!got) {
        timedOut = true;
        const q = held.get(k);
        const at = q ? q.indexOf(go) : -1;
        if (at >= 0) q!.splice(at, 1);
        else if (granted) localRelease(k);
        return null;
      }
    }
    let done = false;
    return { async release() { if (!done) { done = true; localRelease(k); } } };
  }
  const client = new pg.Client(db.$client.options);
  client.on("error", () => { /* Postgres restarted under the holder: never crash the process */ });
  await client.connect();
  try {
    await client.query(`set statement_timeout = ${Math.max(1000, Math.floor(timeoutMs))}`);
    await client.query("select pg_advisory_lock(hashtext($1))", [key]);
  } catch {
    await client.end().catch(() => {});
    return null;
  }
  return {
    async release() {
      await client.query("select pg_advisory_unlock(hashtext($1))", [key]).catch(() => {});
      await client.end().catch(() => {});
    },
  };
}

// ---------- a waiting lock on a client the caller already has ----------

/**
 * Waits for the lock named `key`, then returns its release.
 * Postgres: `pg_advisory_lock(hashtext(key))` on `client`, released with `pg_advisory_unlock_all()`
 * on the same client (the migration runner's own behaviour).
 */
export async function lockOnClient(pool: pg.Pool, client: pg.PoolClient, key: string): Promise<() => Promise<void>> {
  const lite = pgliteFor(pool);
  if (lite) {
    const k = localKey(lite.port, key);
    await localWait(k);
    return async () => { localRelease(k); };
  }
  await client.query("select pg_advisory_lock(hashtext($1))", [key]);
  return async () => { await client.query("select pg_advisory_unlock_all()").catch(() => {}); };
}
