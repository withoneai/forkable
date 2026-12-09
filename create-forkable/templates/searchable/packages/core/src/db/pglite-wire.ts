// PGlite behind the Postgres wire protocol on loopback, so node-postgres (pg.Pool, pg.Client,
// drizzle's node-postgres driver, the migration runner) talks to it unchanged and every result is
// parsed exactly as on Postgres.
//
// PGlite is ONE Postgres session. Every connection made here shares it: one backend pid, one
// search_path, one unnamed prepared statement, one open transaction. So this server lets one
// connection at a time use the session, and keeps it with that connection until the backend says
// it is idle again:
//
// - a simple query (Q) or an extended group (Parse, Bind, Describe, Execute ... Sync) is never
//   cut by another connection's messages, even when it arrives in several TCP chunks. The stock
//   `@electric-sql/pglite-socket` server queues message by message, and a group with a large
//   parameter got another connection's statement (scripts/pglite-spike/02-split-messages.ts);
// - a connection inside BEGIN ... COMMIT keeps the session until it commits or rolls back (the
//   backend's ReadyForQuery status says so). Everyone else waits, as if every transaction were
//   serializable and took one global lock;
// - a connection that goes away mid-group or mid-transaction is cleaned up (Sync, ROLLBACK) before
//   the next one gets the session.
//
// What this cannot give: two sessions. Session advisory locks, session settings, LISTEN, temp
// tables and named prepared statements are shared by every connection (see db/locks.ts for locks).
// Code that awaits a query on the pool while it holds a transaction open on another client waits
// for itself; the watchdog below says so in the log instead of hanging silently.

import net from "node:net";
import type { PGlite } from "@electric-sql/pglite";

const SSL_REQUEST = 80877103, GSSENC_REQUEST = 80877104, CANCEL_REQUEST = 80877102, PROTOCOL_3 = 196608;
const SYNC = new Uint8Array([0x53, 0, 0, 0, 4]);
const ROLLBACK = (() => { const q = Buffer.from("ROLLBACK\0"); const b = Buffer.alloc(5 + q.length); b.write("Q"); b.writeInt32BE(4 + q.length, 1); q.copy(b, 5); return new Uint8Array(b); })();

export interface WireServer {
  host: string;
  port: number;
  /** Connections open now, and how many wait for the session. */
  stats(): { connections: number; waiting: number; ownerInTransaction: boolean };
  stop(): Promise<void>;
}

export interface WireOptions {
  host?: string;
  /** 0 picks a free port. */
  port?: number;
  log?: (line: string) => void;
  /** Warn when a connection has kept the session this long while others wait (ms, default 30 s; 0 is off). */
  stallWarnMs?: number;
  /**
   * Fail a query that has waited this long behind a connection that sits idle inside a transaction (ms; 0,
   * the default, waits for ever, as Postgres would wait on a lock). The tests set it (SEARCHABLE_PGLITE_STALL_FAIL_MS),
   * so code that queries the pool while it holds a transaction open on another client fails loudly there
   * instead of hanging the run.
   */
  stallFailMs?: number;
}

/** Finds ReadyForQuery in the backend's answer, across chunk boundaries. */
class ReadyScanner {
  private head = Buffer.alloc(5);
  private have = 0;       // header bytes read
  private left = 0;       // body bytes left to skip
  private type = 0;
  /** The status of the last ReadyForQuery seen since reset(): I idle, T in a transaction, E failed transaction. */
  ready: "I" | "T" | "E" | null = null;
  reset(): void { this.ready = null; }
  push(data: Uint8Array): void {
    let i = 0;
    while (i < data.length) {
      if (this.left > 0) {
        if (this.type === 0x5a) this.ready = String.fromCharCode(data[i]!) as "I" | "T" | "E";
        const n = Math.min(this.left, data.length - i);
        this.left -= n; i += n;
        continue;
      }
      this.head[this.have++] = data[i++]!;
      if (this.have === 5) {
        this.type = this.head[0]!;
        this.left = this.head.readInt32BE(1) - 4;
        this.have = 0;
      }
    }
  }
}

interface Conn {
  id: number;
  socket: net.Socket;
  buf: Buffer;
  started: boolean;        // startup packet seen
  busy: boolean;           // its pump is running
  closed: boolean;
  scan: ReadyScanner;
  heldSince: number;
}

export async function startWireServer(lite: PGlite, o: WireOptions = {}): Promise<WireServer> {
  const log = o.log ?? (() => {});
  const stallWarnMs = o.stallWarnMs ?? 30_000;
  await lite.waitReady;

  let owner: Conn | null = null;
  const waiters: { conn: Conn; go: () => void; since: number }[] = [];
  const stallFailMs = o.stallFailMs ?? 0;
  let ownerIdleSince = 0;   // when the owner last finished a message and kept the session (inside a transaction)
  const conns = new Set<Conn>();
  let nextId = 1;
  let stopping = false;
  let stallWarned = 0;

  function acquire(conn: Conn): Promise<void> {
    if (owner === conn) return Promise.resolve();
    if (!owner) { owner = conn; conn.heldSince = Date.now(); return Promise.resolve(); }
    return new Promise((go) => waiters.push({ conn, go, since: Date.now() }));
  }
  function release(conn: Conn): void {
    if (owner !== conn) return;
    owner = null;
    let next = waiters.shift();
    while (next && next.conn.closed) next = waiters.shift();
    if (next) { owner = next.conn; next.conn.heldSince = Date.now(); next.go(); }
  }

  const watchdog = stallWarnMs > 0 ? setInterval(() => {
    if (!owner || !waiters.length || owner.busy) return;
    const held = Date.now() - owner.heldSince;
    if (held < stallWarnMs || stallWarned === owner.id) return;
    stallWarned = owner.id;
    log(`PGlite: one connection has kept a transaction open for ${Math.round(held / 1000)} s while ${waiters.length} quer${waiters.length === 1 ? "y waits" : "ies wait"}. PGlite has one session, so a query made outside a transaction waits until it ends.`);
  }, Math.min(stallWarnMs, 5000)) : null;
  watchdog?.unref();

  /** ErrorResponse 55P03 to a waiter, then its connection is closed: node-postgres rejects the query with this text. */
  function refuse(conn: Conn, held: number): void {
    const text = `PGlite: this query waited ${Math.round(held / 1000)} s behind a transaction that another connection of this process holds open and is not using. PGlite has one session, so a query on the pool can never run while a transaction is open on another client: use the transaction's own handle, or run the query before it begins.`;
    const fields = Buffer.concat([Buffer.from("SERROR\0"), Buffer.from("VERROR\0"), Buffer.from("C55P03\0"), Buffer.from(`M${text}\0`), Buffer.from("\0")]);
    const head = Buffer.alloc(5); head.write("E"); head.writeInt32BE(4 + fields.length, 1);
    log(text);
    try { conn.socket.write(Buffer.concat([head, fields])); } catch { /* gone */ }
    conn.socket.end();
  }
  const stallFail = stallFailMs > 0 ? setInterval(() => {
    if (!owner || owner.busy || !waiters.length || !ownerIdleSince) return;
    const now = Date.now();
    if (now - ownerIdleSince < stallFailMs) return;
    for (const w of [...waiters]) if (now - w.since >= stallFailMs && now - ownerIdleSince >= stallFailMs) refuse(w.conn, now - w.since);
  }, Math.max(50, Math.min(1000, Math.floor(stallFailMs / 4)))) : null;
  stallFail?.unref();

  async function send(conn: Conn, message: Uint8Array): Promise<void> {
    await lite.runExclusive(() => lite.execProtocolRawStream(message, {
      onRawData: (data) => {
        conn.scan.push(data);
        if (!conn.closed && conn.socket.writable) conn.socket.write(Buffer.from(data));
      },
    }));
  }

  /** One complete message off the front of the buffer, or null when more bytes are needed. */
  function take(conn: Conn): Buffer | "ssl" | "cancel" | null {
    const b = conn.buf;
    if (!conn.started) {
      if (b.length < 8) return null;
      const len = b.readInt32BE(0), code = b.readInt32BE(4);
      if (len === 8 && (code === SSL_REQUEST || code === GSSENC_REQUEST)) { conn.buf = b.subarray(8); return "ssl"; }
      if (len === 16 && code === CANCEL_REQUEST) { if (b.length < 16) return null; conn.buf = b.subarray(16); return "cancel"; }
      if (code !== PROTOCOL_3) throw new Error(`unsupported protocol ${code}`);
      if (b.length < len) return null;
      conn.buf = b.subarray(len);
      conn.started = true;
      return b.subarray(0, len);
    }
    if (b.length < 5) return null;
    const len = 1 + b.readInt32BE(1);
    if (b.length < len) return null;
    conn.buf = b.subarray(len);
    return b.subarray(0, len);
  }

  async function pump(conn: Conn): Promise<void> {
    if (conn.busy) return;
    conn.busy = true;
    try {
      for (;;) {
        if (conn.closed) break;
        const m = take(conn);
        if (m === null) break;
        if (m === "ssl") { conn.socket.write("N"); continue; }
        // nothing to signal: PGlite runs one statement at a time in this thread
        if (m === "cancel") { conn.socket.end(); break; }
        if (m[0] === 0x58 /* X Terminate */ && m.length === 5) { conn.socket.end(); break; }
        await acquire(conn);
        if (conn.closed) break;
        conn.scan.reset();
        await send(conn, new Uint8Array(m));
        // the backend is idle again (no group half sent, no transaction open): someone else may go
        if (conn.scan.ready === "I") release(conn); else ownerIdleSince = Date.now();
      }
    } catch (e) {
      log(`PGlite connection ${conn.id}: ${String((e as Error)?.message ?? e)}`);
      conn.socket.destroy();
    } finally {
      conn.busy = false;
    }
    if (conn.closed) await cleanup(conn);
  }

  /** A connection that left while it had the session: end its group and its transaction, then pass the session on. */
  async function cleanup(conn: Conn): Promise<void> {
    if (owner !== conn || conn.busy) return;
    try {
      if (!stopping) {
        const sink = { ...conn, closed: true } as Conn;
        if (conn.scan.ready === null) await send(sink, SYNC);
        if (lite.isInTransaction()) await send(sink, ROLLBACK);
      }
    } catch (e) {
      log(`PGlite: could not clean up after connection ${conn.id}: ${String((e as Error)?.message ?? e)}`);
    } finally {
      release(conn);
    }
  }

  const server = net.createServer((socket) => {
    if (stopping) { socket.destroy(); return; }
    socket.setNoDelay(true);
    const conn: Conn = { id: nextId++, socket, buf: Buffer.alloc(0), started: false, busy: false, closed: false, scan: new ReadyScanner(), heldSince: 0 };
    conns.add(conn);
    socket.on("data", (d) => {
      conn.buf = conn.buf.length ? Buffer.concat([conn.buf, d]) : d;
      void pump(conn);
    });
    socket.on("error", () => { /* the client went away */ });
    socket.on("close", () => {
      conn.closed = true;
      conns.delete(conn);
      const i = waiters.findIndex((w) => w.conn === conn);
      if (i >= 0) waiters.splice(i, 1)[0]!.go();
      void cleanup(conn);
    });
  });

  const host = o.host ?? "127.0.0.1";
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(o.port ?? 0, host, () => { server.off("error", fail); ok(); });
  });
  server.on("error", (e) => log(`PGlite server: ${e.message}`));
  const port = (server.address() as net.AddressInfo).port;

  return {
    host, port,
    stats: () => ({ connections: conns.size, waiting: waiters.length, ownerInTransaction: !!owner && lite.isInTransaction() }),
    async stop() {
      stopping = true;
      if (watchdog) clearInterval(watchdog);
      if (stallFail) clearInterval(stallFail);
      for (const c of conns) c.socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
      // let a statement that was running finish before the caller closes PGlite
      await lite.runExclusive(async () => {});
    },
  };
}
