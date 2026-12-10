# Searchable Connect broker

A Searchable fork signs people in with One on Searchable's own Connect app by
default, so nobody has to make a Connect app before they can try it. A fork
cannot carry a client secret. This Worker holds it.

It serves one route, `POST /oauth/token`, for two requests the fork's local
server would otherwise send to One: the code exchange after sign-in and the
refresh (about once an hour). It adds the Connect app's client id and secret
and passes back One's answer in an allowlisted OAuth shape: the token fields the
app reads, or `error` with a short description. It sends the secret only to
`https://api.withone.ai` (or plain http on this computer, for `wrangler dev`),
refuses upstream redirects, refuses a request with a field the grant does not use
or a field sent twice, and reads at most 16 KiB of body, counted in bytes as it
streams in.

It holds no tokens, stores nothing and logs no bodies. Every read on a grant
goes from the person's computer straight to One on their own access token,
never through here.

A fork that sets its own Connect app (`pnpm connect` at the repo root, or the
`ONE_*` values in `.env`) does not use this at all.

## Live

`https://searchable.one.new` (Worker `searchable-connect`, Buildable account).
`GET /health` answers `{ ok, app, ready }`; `ready` is true once the client id
and the secret are both set.

## Set up

1. `pnpm install --ignore-workspace`
2. `pnpm connect` makes the Connect app from `one.connect.ts`. Approve it in
   the browser. The CLI writes its ids to `.env` here (not a secret, still
   gitignored). The page shows the client secret once.
3. `npx wrangler secret put ONE_CLIENT_SECRET` and paste the secret at the
   prompt. It goes to Cloudflare and nowhere else. The connect key on the
   same page is not used: forks on this app run in token mode.
4. Put `ONE_CLIENT_ID` from `.env` into `vars` in `wrangler.jsonc`, then
   `npx wrangler deploy`.

## Checks

`pnpm test` (no network): the exchange and the refresh pass through with the
real credentials, One's refusal comes back with its error, unknown, duplicate
or foreign fields are refused, the body cap stops an endless stream, other One
origins never get the secret, redirects are never followed and read as a lost answer, only allowlisted fields come
back, the secret is in no answer, and web pages, other grants, other redirect
addresses and other paths are refused before One is called.
Every answer that reached One carries `X-Searchable-One-Answer`: `token`, `oauth-error`
(a definitive OAuth error from One, status 400 or 401, so the refresh token was not spent) or
`unclear` (anything else: the app keeps its refresh-outcome-unknown mark).
`test/runtime.test.ts` runs the bundle `wrangler deploy --dry-run` builds in workerd
(Miniflare), with its fetch to One routed to a stub on localhost, so an error only
the Workers runtime raises fails the suite (a `redirect: "error"` fetch did once).

## What this makes Searchable's Connect app

A public client, like any desktop app's sign-in: anyone can send this Worker a
code or a refresh token, but a code only works with the verifier of the fork
that started the sign-in and only returns to that computer's port 52289, and a
refresh token is the person's own. The client secret stays here.
