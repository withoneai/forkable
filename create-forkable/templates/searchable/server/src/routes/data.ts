// Your data (E-16, D14): take it with you, or delete everything. Both answer only on this computer
// and only to the browser session of the person signed in (never to an agent's bearer token).

import { existsSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { Hono } from "hono";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import { databaseUsage, diskUse, clearEmbedHold, deleteEverything, exportData, OthersHere, withAccountsLock, hasRealPerson, loadBuiltinPacks, realPeople, resetSemanticHealth, upsertBuiltins } from "@searchable/core";
import type { AppEnv } from "../deps.js";
import { ApiError, badRequest } from "../errors.js";
import { requireUser, SID_COOKIE } from "../session.js";
import { cookieOnly, readJson } from "./lib.js";
import { localOnly } from "./setup.js";

export const dataRoutes = new Hono<AppEnv>();

/** What a person types to confirm, exactly. */
export const DELETE_CONFIRM = "delete everything";

/**
 * The Acme sample needs no sign-in, so its session never reaches a real person's data (E-43):
 * once a real person's data is here, export and delete answer only to them. "Real data" is judged
 * by what is stored (hasRealPerson), never by whether a sign-in still stands (audit 6.2 #3).
 */
async function sampleKeptOut(c: Parameters<typeof requireUser>[0], what: "export" | "delete"): Promise<void> {
  const u = await requireUser(c);
  if (!u.isSample || !(await hasRealPerson(c.get("deps").db))) return;
  throw new ApiError(403, "forbidden", what === "export"
    ? "The Acme sample cannot export your data. Sign in with One to take a copy of your own."
    : "The Acme sample cannot delete your data. Sign in with One to delete your own.");
}

dataRoutes.get("/data/export", async (c) => {
  cookieOnly(c);
  localOnly(c, "Your data can be exported only on the computer Searchable runs on.");
  // S2-6: a link on another site (or another port on localhost) can not start the download
  const site = c.req.header("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw new ApiError(403, "forbidden_origin", "Export your data from Searchable's own page, Settings, Database.");
  await sampleKeptOut(c, "export");
  const deps = c.get("deps");
  const vectors = c.req.query("vectors") !== "0";
  const name = `search-export-${new Date().toISOString().slice(0, 10)}.jsonl.gz`;
  const gz = createGzip();
  // rows stream through gzip with backpressure; an error ends the download (the file is then incomplete, and gunzip says so)
  // S2-12: a download that is cancelled (the tab closed, the request aborted) destroys gz; the next write
  // then fails, so the export ends and gives back its database connection and snapshot, never waits for good
  const gone = () => new Error("The download was cancelled.");
  const write = (line: string) => new Promise<void>((ok, fail) => {
    if (gz.destroyed || gz.writableEnded) { fail(gone()); return; }
    if (gz.write(`${line}\n`)) { ok(); return; }
    const done = () => { gz.off("drain", done); gz.off("close", done); if (gz.destroyed) fail(gone()); else ok(); };
    gz.once("drain", done);
    gz.once("close", done);
  });
  // every browser export holds the asking person's own rows only, the sample's included (audit 2 H3): a real
  // person who signs in while a sample export starts can never land in the sample's file
  const me = await requireUser(c);
  void exportData(deps.db, write, { version: deps.version, vectors, owner: me.id })
    .then(() => gz.end())
    .catch((e) => { deps.log(`[search] export ${gz.destroyed ? "stopped" : "failed"}: ${(e as Error).message}`); if (!gz.destroyed) gz.destroy(e as Error); });
  return new Response(Readable.toWeb(gz) as unknown as ReadableStream, {
    headers: { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
  });
});

dataRoutes.post("/data/delete", async (c) => {
  cookieOnly(c);
  localOnly(c, "Everything can be deleted only on the computer Searchable runs on.");
  const u = await requireUser(c);
  await sampleKeptOut(c, "delete");
  const deps = c.get("deps");
  const b = await readJson<{ confirm?: string }>(c);
  if ((b.confirm ?? "").trim().toLowerCase() !== DELETE_CONFIRM) throw badRequest(`Type "${DELETE_CONFIRM}" to confirm.`);
  const othersHere = () => new ApiError(409, "conflict", "Someone else also keeps their data in this Searchable, so it cannot all be deleted from your account. Remove your sources one by one in Settings, Sources.");
  // delete everything is install-wide: never while another person's data is here (audit 6.2 #3). Held under the
  // lock Sign in with One takes to make an account, and checked again inside the wiping transaction (audit 2 H3).
  const r = await withAccountsLock(deps.db, async () => {
    if ((await realPeople(deps.db)).some((id) => id !== u.id)) throw othersHere();
    // stop updates and wait for runs in flight, so nothing writes after the wipe
    deps.scheduler.stop();
    await Promise.race([deps.scheduler.idle(), new Promise((r) => setTimeout(r, 30_000))]);
    try {
      return await deleteEverything(deps.db, { onlyOwner: u.id });
    } catch (e) {
      deps.scheduler.start();
      if (e instanceof OthersHere) throw othersHere();
      throw e;
    }
  });
  // put the built-in sources back so Searchable starts as new; nothing of the person's is kept
  await upsertBuiltins(deps.db, loadBuiltinPacks(join(deps.env.ROOT, "profiles")));
  resetSemanticHealth();
  clearEmbedHold(u.id);
  // files Searchable keeps for the person: agent sign-ins and the CLI token (the app's own Connect setup stays)
  const home = resolve(deps.env.HOME);
  // (backups/ keeps copies of the person's own agent configs from before Searchable touched them: never deleted)
  for (const f of ["cli-token.json", "agents", "cache"]) {
    const p = join(home, f);
    if (existsSync(p)) rmSync(p, { recursive: true, force: true });
  }
  deps.scheduler.start();
  deps.log(`[search] deleted everything Searchable kept (${r.rows} rows in ${r.tables} tables) at the person's request`);
  c.header("Set-Cookie", `${SID_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
  return c.json({ deleted: r.rows, files: readdirSync(home).length });
});

/** Space used (E-21): the data folder and the database, biggest tables first. */
dataRoutes.get("/data/usage", async (c) => {
  cookieOnly(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  const db = await databaseUsage(deps.db);
  // the sample's session cannot export or delete once a real person uses this Searchable (E-43)
  const sampleKeptOut = u.isSample && (await hasRealPerson(deps.db));
  return c.json({ folder: deps.dbInfo.kind !== "external" ? diskUse(deps.env.HOME) : null, database: db.bytes, tables: db.tables, sampleKeptOut });
});
