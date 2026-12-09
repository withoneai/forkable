// Spike 2: the stock server queues one protocol message at a time. A Parse/Bind/Execute/Sync group
// that arrives in several TCP chunks (a large parameter) can be cut by another connection's group,
// and both share the one session's unnamed statement. Does that happen in practice?
// Run: NODE_ENV= npx tsx scripts/pglite-spike/02-split-messages.ts [stock|gate]
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import pg from "pg";

const which = process.argv[2] ?? "stock";
const lite = await PGlite.create();
let port: number, stop: () => Promise<void>;
if (which === "gate") {
  const { startWireServer } = await import("../../src/db/pglite-wire.js");
  const s = await startWireServer(lite, { host: "127.0.0.1", port: 0 });
  port = s.port; stop = s.stop;
} else {
  const s = new PGLiteSocketServer({ db: lite, port: 0, host: "127.0.0.1", maxConnections: 20 });
  await s.start();
  port = Number(s.getServerConn().split(":")[1]); stop = () => s.stop();
}
const pool = new pg.Pool({ connectionString: `postgres://search:search@127.0.0.1:${port}/postgres`, max: 8 });
pool.on("error", () => {});
const big = "x".repeat(600_000);
let wrong = 0, errors = 0; const firstErrors: string[] = [];
const fail = (e: Error) => { errors++; if (firstErrors.length < 3) firstErrors.push(e.message); };
const jobs: Promise<void>[] = [];
for (let i = 0; i < 300; i++) {
  if (i % 3 === 0) jobs.push(pool.query("select length($1::text) as len, $2::int as i", [big, i]).then((r) => { if (r.rows[0].len !== big.length || r.rows[0].i !== i) wrong++; }).catch(fail));
  else jobs.push(pool.query("select $1::int + 1 as next", [i]).then((r) => { if (r.rows[0].next !== i + 1) wrong++; }).catch(fail));
}
const done = await Promise.race([Promise.all(jobs).then(() => "finished"), new Promise<string>((d) => setTimeout(() => d("HUNG after 20 s"), 20000))]);
console.log(`${which}: ${done}; wrong=${wrong} errors=${errors}`, firstErrors);
process.exit(0);
