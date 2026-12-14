# Scout Connect broker

Scout signs people in with One on Scout's own Connect app by default, so nobody
has to make a Connect app before they can try it. Scout runs on each person's
own computer and cannot carry a client secret. This Worker holds it.

It serves one route, `POST /oauth/token`, for two requests Scout's local server
would otherwise send to One: the code exchange after sign-in and the refresh.
It adds the Connect app's client id and secret and passes back One's answer in
an allowlisted OAuth shape: the token fields the app reads (and One's `cu_` id),
or `error` with a short description. It sends the secret only to
`https://api.withone.ai`, refuses upstream redirects, refuses a web page (an
`Origin` header), a request with a field the grant does not use or a field sent
twice, and a redirect address that is not Scout's, and reads at most 16 KiB of
body. One address may ask 60 times a minute.

It holds no tokens, stores nothing and logs no bodies. Every call on a grant
goes from the person's computer straight to One on their own access token,
never through here.

A copy of Scout that sets its own Connect app (`pnpm connect` at the repo root)
does not use this at all.

## Live

`https://scout.one.new` (Worker `scout-connect`, Buildable account, `one.new`
zone). `GET /health` answers `{ ok, app, ready }`; `ready` is true once the
client id and the secret are both set.

Scout reads this address and the app's public ids from `public.json`.
`SCOUT_BROKER_URL` overrides the address, for testing a temporary broker only.

## Deploy (a person with Workers access on the Buildable account)

1. `pnpm install --ignore-workspace` in this folder.
2. `npx wrangler secret put ONE_CLIENT_SECRET` and paste the client secret of
   Scout's Connect app (`a29f90bf...`, in `wrangler.jsonc`) at the prompt. A
   person types it; it goes to Cloudflare and nowhere else. The Connect key is
   not used here: Scout's own app runs in token mode.
3. `npx wrangler deploy`. It makes the `scout.one.new` custom domain on the
   `one.new` zone.
4. `curl https://scout.one.new/health` answers `"ready": true`.

The Connect app itself is made from `../one.connect.ts` (`pnpm connect` at the
repo root, with that app's id in `.env`). Its redirect addresses must match
`ALLOWED_REDIRECT_URIS` here: port 52390 on `localhost` and `127.0.0.1`.

## Checks

`pnpm test` (no network): the exchange and the refresh pass through with the
real credentials, One's refusal comes back with its error, unknown, duplicate
or foreign fields are refused, the body cap stops an endless stream, other One
origins never get the secret, redirects are never followed and read as a lost
answer, only allowlisted fields come back, the secret is in no answer, and web
pages, other grants, other redirect addresses and other paths are refused
before One is called. Every answer that reached One carries
`X-Scout-One-Answer`: `token`, `oauth-error` (a definitive OAuth error from
One, status 400 or 401, so the refresh token was not spent) or `unclear`.
`test/runtime.test.ts` runs the bundle `wrangler deploy --dry-run` builds in
workerd (Miniflare), with its fetch to One routed to a stub on localhost.

## What this makes Scout's Connect app

A public client, like any desktop app's sign-in: anyone can send this Worker a
code or a refresh token, but a code only works with the verifier of the Scout
that started the sign-in and only returns to that computer's port 52390, and a
refresh token is the person's own. The client secret stays here.
