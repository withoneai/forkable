import { serve } from "@hono/node-server";
import { app } from "./app.js";
import { PORT, UI_URL } from "./config.js";
import { activeDefault, creator, reloadConnect } from "./connect.js";
import { refreshAll } from "./default-connect.js";
import { bootDb, pool, q, stopDb } from "./db.js";
import { backupIfDue } from "./backup.js";
import { claudeHealth } from "./claude.js";
import { tidyOwners } from "./owners.js";
import { purgeTrash } from "./data.js";
import { checkAllReplies } from "./mail.js";
import { backfillLinkedin, pollPhones } from "./playbook.js";

const log = (l: string) => console.log(l);
await bootDb(log);
await tidyOwners(log);
await purgeTrash();
// Jobs live in this process. Any still marked running were cut off when Scout last closed.
await q("update runs set status = 'stopped', cut_off = true, error = 'Scout was closed while this ran.', finished_at = now() where status = 'running'");
await q("update companies set status = 'error', left_out_reason = 'Scout was closed while reading this one.' where status in ('reading','judging')");
await q("update companies set people_status = 'none' where people_status = 'finding'");
// Scout 0.6 and earlier could sign in through a hosted courier (scout-edge). It is retired: those
// sign-ins are dropped here, so each person signs in once more. Their leads stay where they are.
const hosted = await q("delete from connect_users where reference like 'hosted:%' and user_id <> 'usr_sample'");
if (hosted.rowCount) log(`[scout] the hosted sign-in is retired: ${hosted.rowCount} ${hosted.rowCount === 1 ? "person signs" : "people sign"} in with One once more (leads are kept)`);
await reloadConnect(log);
claudeHealth(); // checks Claude Code in the background, so New hunt can say what is wrong before anyone types
serve({ fetch: app.fetch, port: PORT, hostname: "127.0.0.1" }, () => {
  log(`[scout] server on http://localhost:${PORT}`);
  log(`[scout] open ${UI_URL}`);
});
/**
 * Scout's own Connect app (token mode): every 30 seconds, refresh each sign-in whose access token
 * ends within 10 minutes (the same tick as Searchable), so no token runs out while Scout runs.
 * refreshAll only reads the local store until a pair is due, so a quiet tick sends nothing.
 * Every call refreshes too, before it goes out.
 */
let refreshing = false; // a slow tick is never overlapped by the next one
const refresh = () => {
  const dc = activeDefault();
  if (!dc || refreshing) return;
  refreshing = true;
  refreshAll(dc).then((r) => { if (r.signedOut) log(`[scout] One ended ${r.signedOut} sign-in(s); they sign in again`); }).catch((e) => console.error("[scout] sign-in refresh:", (e as Error).message)).finally(() => { refreshing = false; });
};
const refreshTimer = setInterval(refresh, 30_000);
setTimeout(refresh, 15_000);
/** A backup once a day while Scout runs (see backup.ts). */
const daily = () => { backupIfDue(pool).then((b) => b && log(`[scout] backup saved: ${b.name}`)).catch((e) => console.error("[scout] backup:", (e as Error).message)); };
const backupTimer = setInterval(daily, 60 * 60_000);
setTimeout(daily, 60_000);
/** Replies to the threads Scout started, every 5 minutes while it runs. */
const replies = () => { checkAllReplies().catch((e) => console.error("[scout] replies:", (e as Error).message)); };
const repliesTimer = setInterval(replies, 5 * 60_000);
// Phone numbers Apollo is still finding: ask again every 30 seconds (0 credits).
const phones = () => { pollPhones().catch((e) => console.error("[scout] phones:", (e as Error).message)); };
const phonesTimer = setInterval(phones, 30_000);
void backfillLinkedin().then((n) => { if (n) console.log(`[scout] found the LinkedIn page of ${n} companies in pages Scout had already read`); }).catch(() => {});
setTimeout(replies, 30_000);

const shutdown = async () => { clearInterval(refreshTimer); clearInterval(backupTimer); clearInterval(repliesTimer); clearInterval(phonesTimer); creator.stop(); await stopDb(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
