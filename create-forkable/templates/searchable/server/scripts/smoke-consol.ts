// MCP smoke (SPEC 19, Phase 3): the official MCP SDK client against /mcp with no
// token, so it runs the whole MCP auth dance itself (401, protected resource
// metadata, AS metadata, DCR as a public client, /authorize with PKCE, token).
// The "browser" step picks "Use the Acme sample" on the consent page. Then it lists
// the five tools and runs each on the sample. Tmp SEARCHABLE_HOME, own ports.
//
//   pnpm --filter @searchable/server smoke:mcp

// Must stay the first import: fails the run if it touches the repo's Connect ask or .env.
// Consolidation over MCP and REST on the Acme sample (audit C): one row per person, deals with
// their company, the Teams-only Mia as a possible match, raw lists every record. Own ports.
import "@searchable/core/test-guard";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationFull, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { sql } from "drizzle-orm";
import { startServer } from "../src/node.js";

const PORT = Number(process.env.SMOKE_PORT ?? 52386);
const home = mkdtempSync(join(tmpdir(), "search-smoke-mcp-"));
let failures = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `  (${typeof detail === "string" ? detail : JSON.stringify(detail)?.slice(0, 400)})` : ""}`);
};

const server = await startServer({ env: { HOME: home, PORT, PG_PORT: Number(process.env.SMOKE_PG_PORT ?? 55459), SECRETS: "file", ENV_DIR: home, UI_URL: undefined, ONE_CLIENT_ID: undefined, PUBLIC_URL: `http://localhost:${PORT}` }, serveUi: false, startScheduler: false, log: () => {} });
const base = `http://localhost:${PORT}`;
const REDIRECT = "http://127.0.0.1:47777/callback";

/** The browser half: open the consent page, choose the sample, read the code off the redirect. */
async function consentWithSample(url: URL): Promise<string> {
  const jar: string[] = [];
  const res = await fetch(url, { redirect: "manual" });
  for (const c of res.headers.getSetCookie()) jar.push(c.split(";")[0]!);
  const html = await res.text();
  const pending = /name="pending" value="([^"]+)"/.exec(html)?.[1];
  if (!pending) throw new Error(`no consent page: ${res.status} ${html.slice(0, 200)}`);
  const r = await fetch(`${base}/oauth/consent`, { method: "POST", redirect: "manual", headers: { cookie: jar.join("; "), "content-type": "application/x-www-form-urlencoded", origin: base }, body: new URLSearchParams({ pending, action: "sample" }).toString() });
  const loc = new URL(r.headers.get("location") ?? "http://x/");
  const code = loc.searchParams.get("code");
  if (!code) throw new Error(`no code: ${loc}`);
  return code;
}

class Provider implements OAuthClientProvider {
  info?: OAuthClientInformationFull; tok?: OAuthTokens; verifier = ""; authUrl?: URL;
  get redirectUrl() { return REDIRECT; }
  get clientMetadata(): OAuthClientMetadata { return { client_name: "MCP SDK smoke", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }; }
  clientInformation() { return this.info; }
  saveClientInformation(i: OAuthClientInformationFull) { this.info = i; }
  tokens() { return this.tok; }
  saveTokens(t: OAuthTokens) { this.tok = t; }
  redirectToAuthorization(u: URL) { this.authUrl = u; }
  saveCodeVerifier(v: string) { this.verifier = v; }
  codeVerifier() { return this.verifier; }
}

const provider = new Provider();
const mkTransport = () => new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: provider });
try {
  let transport = mkTransport();
  let client = new Client({ name: "smoke", version: "0" });
  try {
    await client.connect(transport);
    check("connect without a token is refused", false);
  } catch (e) {
    check("connect without a token asks for auth (UnauthorizedError)", e instanceof UnauthorizedError, String(e));
  }
  check("the SDK registered a public client by DCR", !!provider.info?.client_id && !provider.info.client_secret, provider.info);
  check("and built an /authorize URL with S256 and the /mcp resource", provider.authUrl?.pathname === "/authorize" && provider.authUrl.searchParams.get("code_challenge_method") === "S256" && provider.authUrl.searchParams.get("resource") === `${base}/mcp`, provider.authUrl?.toString());
  const code = await consentWithSample(provider.authUrl!);
  await transport.finishAuth(code);
  check("finishAuth exchanged the code for tokens", !!provider.tok?.access_token && !!provider.tok.refresh_token && provider.tok.scope === "search:read search:ask", provider.tok);

  transport = mkTransport();
  client = new Client({ name: "smoke", version: "0" });
  await client.connect(transport);
  check("connected with the token", client.getServerVersion()?.name === "search", client.getServerVersion());
  check("the server sends instructions: which tool for which question, as-of and freshness, one thing per result", /get_entity/.test(client.getInstructions() ?? "") && /timeline/.test(client.getInstructions() ?? "") && /As of/.test(client.getInstructions() ?? "") && /sources lists every tool/.test(client.getInstructions() ?? ""));

  // ---------- consolidation over MCP and REST (audit C check round) ----------
  const sc = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })) as any).structuredContent;
  for (const args of [{ query: "priya" }, { query: "mia" }, { type: "person" }, { type: "person", group: "conversation" }]) {
    const r = await sc("search", { limit: 50, ...args });
    const people = (r?.results ?? []).filter((x: any) => x.kind === "person");
    const titles = people.map((x: any) => `${x.title}|${x.people?.map((p: any) => p.email).join(",") ?? ""}|${x.id}`);
    check(`MCP search ${JSON.stringify(args)}: one row per person`, new Set(people.map((x: any) => x.id)).size === people.length && (args.type !== "person" || people.length === 15), titles);
  }
  const deals = await sc("search", { type: "deal", limit: 50 });
  check("MCP search type deal: the Globex deal is one thing of two records", deals?.results?.some((x: any) => x.title === "Globex renewal 2027" && x.members?.length === 2));
  const ge = await sc("get_entity", { query: "globex.com" });
  check("MCP get_entity Globex lists the Globex deal", JSON.stringify(ge?.deals ?? []).includes("Globex renewal 2027"), ge?.deals);
  const tl = await sc("timeline", { entity: "globex.com", limit: 200 });
  check("MCP timeline for Globex holds the deal", JSON.stringify(tl).includes("Globex renewal 2027"));
  const mia = await sc("get_entity", { query: "mia@acme.com" });
  check("MCP get_entity Acme's Mia shows her Teams guest record as a possible match", (mia?.possibleMatches ?? []).some((m: any) => m.name === "Mia Park" && m.confidence > 0.6), mia?.possibleMatches);
  const rm = await sc("review_matches", {});
  check("MCP review_matches lists Mia and Ravi", JSON.stringify(rm).includes("mia@acme.com") && JSON.stringify(rm).includes("ravi@initech.io"));
  const raw = await sc("search", { type: "deal", consolidate: false, limit: 50 });
  const nDeals = Number(((await server.deps.db.execute(sql`select count(*)::int as n from items i join users u on u.id = i.user_id where u.is_sample and i.kind = 'deal' and i.deleted_at is null`)).rows[0] as { n: number }).n);
  const g2 = (raw?.results ?? []).filter((x: any) => x.title === "Globex renewal 2027");
  // (which thing each raw record belongs to is checked on REST below; MCP's raw rows set thingId in mcp.ts)
  check(`MCP search consolidate false: every deal record (${raw?.results?.length} of ${nDeals})`, raw?.results?.length === nDeals && g2.length === 2, raw?.results?.map((x: any) => [x.title, x.thingId]));
  // REST, same questions
  // REST as the web app calls it: the sample session (an MCP token is bound to /mcp and REST refuses it)
  const sr = await fetch(`${base}/api/v1/sources/sample`, { method: "POST", headers: { host: `localhost:${PORT}` } });
  const cookie = sr.headers.getSetCookie().find((c) => c.startsWith("search_sid="))!.split(";")[0]!;
  const rest = async (path: string) => (await fetch(`${base}/api/v1${path}`, { headers: { cookie, host: `localhost:${PORT}` } })).json() as Promise<any>;
  const rd = await rest("/search?q=type%3Adeal&consolidate=0&limit=50");
  check("REST consolidate=0: every deal record with its thingId", rd.results?.length === nDeals && rd.results.every((x: any) => typeof x.thingId === "string"), rd.results?.length ?? rd);
  check("REST consolidate=0: both Globex records name one thing", (() => { const g = rd.results.filter((x: any) => x.title === "Globex renewal 2027"); return g.length === 2 && /^thg_/.test(g[0].thingId) && g[0].thingId === g[1].thingId; })(), rd.results?.map((x: any) => [x.title, x.thingId]));
  const rf = await rest("/search?q=type%3Adeal&limit=50");
  check("REST deals carry the company they are about (entityIds)", rf.results?.filter((x: any) => x.kind === "deal").every((x: any) => (x.entityIds ?? []).length >= 1), rf.results?.map((x: any) => [x.title, x.entityIds?.length]));
  const rp = await rest("/search?q=type%3Aperson&limit=50");
  check("REST type:person: 15 rows for 15 people", rp.results?.length === 15, rp.results?.length);
  await client.close();
} finally { await server.stop(); rmSync(home, { recursive: true, force: true }); }
console.log(failures ? `${failures} failed, ${passed} passed` : `all ${passed} passed`);
process.exit(failures ? 1 : 0);
