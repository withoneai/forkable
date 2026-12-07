// GET /api/openapi.json (audit A-23): the REST API an agent or script reads, as
// OpenAPI 3.1. Hand-written and short: the read routes a bearer token reaches, their
// parameters and where the response types live (packages/core/src/api-types.ts).
// Built from the request's own address, like /start.md. No secrets, no person.

const p = (name: string, description: string, schema: Record<string, unknown> = { type: "string" }, required = false) => ({ name, in: "query", required, description, schema });
const id = { name: "id", in: "path", required: true, schema: { type: "string" } };
const ok = (type: string, description: string) => ({ 200: { description: `${description} Shape: ${type} in packages/core/src/api-types.ts.`, content: { "application/json": { schema: { type: "object" } } } } });
const TIME = [
  p("tz", "IANA zone the times are read and written in (default: the person's)."),
  p("since", "From this time on: ISO time, 2026-11-30, or a word (yesterday, this-week)."),
  p("until", "Before this time, same forms as since."),
  p("time", "Which date since and until read.", { type: "string", enum: ["happened", "edited", "due"] }),
  p("sort", "Order.", { type: "string", enum: ["best", "newest", "oldest", "upcoming"] }),
];

export function openApi(base: string): Record<string, unknown> {
  const b = base.replace(/\/+$/, "");
  return {
    openapi: "3.1.0",
    info: {
      title: "Searchable REST API",
      version: "1",
      description: "The person's own search over what they connected through One. Read only for programs. Every list carries the time envelope (asOf, tz, timeFilter, sort, freshness, freshnessLine) and one row per thing (sources, members). Errors are { error: { code, message } } and the message says what to do next.",
    },
    servers: [{ url: `${b}/api/v1` }],
    components: {
      securitySchemes: {
        oauth: {
          type: "oauth2",
          description: "OAuth 2.1 with PKCE and dynamic client registration; the resource is this server's /api/v1. The CLI does it for you: pnpm run searchable login.",
          flows: { authorizationCode: { authorizationUrl: `${b}/authorize`, tokenUrl: `${b}/token`, refreshUrl: `${b}/token`, scopes: { "search:read": "search and read items", "search:ask": "written answers", "sources:write": "sync, pause and resume sources", "account:read": "who is signed in" } } },
        },
      },
    },
    security: [{ oauth: ["search:read"] }],
    paths: {
      "/search": { get: { summary: "Search", parameters: [p("q", "Words and typed filters (from:priya type:mail in:#deals amount:>=50000).", { type: "string" }, true), p("limit", "1 to 200, default 30.", { type: "integer" }), p("offset", "For the next page.", { type: "integer" }), p("understand", "1: read a person's sentence into filters.", { type: "string", enum: ["0", "1"] }), p("consolidate", "0: one row per record, each with thingId.", { type: "string", enum: ["0", "1"] }), ...TIME], responses: ok("SearchResponse", "Rows (one per thing) with the envelope.") } },
      "/search/count": { get: { summary: "Count matches", parameters: [p("q", "As /search.", { type: "string" }, true), p("understand", "As /search."), p("tz", "As /search.")], responses: ok("{ count }", "How many match.") } },
      "/items/{id}": { get: { summary: "One item in full", parameters: [id, p("tz", "Zone for times.")], responses: ok("ItemDetail", "The row, its body and parts (thread messages), properties and related items. A thg_ id opens the record the thing shows.") } },
      "/timeline": { get: { summary: "A person's, company's, thread's or search's history", parameters: [p("entity", "A person or company (ent_...)."), p("item", "An item: its thread."), p("q", "A search, in time order."), p("limit", "Past rows, default 50.", { type: "integer" }), p("upcoming", "Rows ahead, default 3.", { type: "integer" }), p("tz", "Zone.")], responses: ok("TimelineResponse", "Coming up (soonest first) and earlier (newest first).") } },
      "/changes": { get: { summary: "What is new, changed or removed", parameters: [p("since", "An ISO time; default the last 24 hours."), p("cursor", "nextCursor from the previous answer. A cursor Searchable did not give out answers 400."), p("limit", "Rows.", { type: "integer" }), p("tz", "Zone.")], responses: ok("ChangesResponse", "Changes newest first, with each field's before and after, and nextCursor.") } },
      "/entities": { get: { summary: "People and companies", parameters: [p("q", "A name, email or domain.")], responses: ok("EntityChip[]", "Matching people and companies.") } },
      "/entities/{id}": { get: { summary: "A person or company", parameters: [id, p("tz", "Zone.")], responses: ok("EntityDetail", "The card, its timeline and possible duplicates.") } },
      "/sources": { get: { summary: "What is connected", responses: ok("SourcesResponse", "Each source with its health and freshness.") } },
      "/answer": { post: { summary: "One written answer with citations", security: [{ oauth: ["search:ask"] }], requestBody: { content: { "application/json": { schema: { type: "object", properties: { q: { type: "string" }, understand: { type: "boolean" }, tz: { type: "string" } }, required: ["q"] } } } }, responses: ok("AnswerResponse", "Grounded only in the person's items.") } },
      "/me": { get: { summary: "Who is signed in", security: [{ oauth: ["account:read"] }], responses: ok("MeResponse", "The account behind the token.") } },
    },
  };
}
