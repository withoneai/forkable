import type { HttpBindings } from "@hono/node-server";
import type { OneConnectClient } from "@withone/connect/server";
import type { Db, ImageCache, ImageFetchIo, ImageGate, Notifier, UnsubscribeIo, UserRow } from "@remail/core";
import type { ServerEnv } from "./config.js";
import type { ConnectStore } from "./connect-store.js";
import type { ConnectCreator } from "./connect-create.js";
import type { ConnectResolution } from "./config.js";
import type { Hub } from "./events.js";
import type { Scheduler } from "./scheduler.js";

/** What every background job and every route can reach. */
export interface CoreDeps {
  db: Db;
  env: ServerEnv;
  oneConnect: OneConnectClient | null;
  hub: Hub;
  /** Shows a desktop notification. Defaults to macOS `osascript` when Remail runs locally; tests pass their own. */
  notifier?: Notifier;
  /** The HTTP client and the name lookup for a one-click unsubscribe. Defaults to the real ones; tests pass their own. */
  unsubscribeIo?: UnsubscribeIo;
  /** The name lookup and limits for fetching mail pictures. Defaults to the real ones; tests pass their own (and only tests may pass `allowAddress`). */
  imageIo?: ImageFetchIo;
  /** Where fetched mail pictures are kept. Defaults to REMAIL_HOME/cache/images. */
  imageCache?: ImageCache;
  /** How many pictures a mailbox may fetch a minute (120) and how many run at once app-wide (8, the rest wait in line). */
  imageGate?: ImageGate;
  /** Tests only, set in code: let the image route fetch for a mailbox that is not live. The keyless sample never fetches. */
  imageAllowNonLive?: boolean;
}

export interface DbInfo {
  kind: "embedded" | "external";
  /** Masked connection string, safe to show. */
  url: string;
  dataDir: string | null;
}

/** Local mode only: the Connect setup screen's store and a way to pick up what it saved. */
export interface ConnectSetup {
  store: ConnectStore;
  /** How the running Connect app was put together from .env and the store. */
  resolution: ConnectResolution;
  /** The .env Connect values the last reload read, to notice `pnpm connect` writing new ones. */
  envSnapshot: string;
  /** Re-read .env and the store, rebuild the Connect client, swap it in for every route and job. */
  reload(): Promise<void>;
  /** "Create my Connect app": `one connect create` on one.connect.ts. */
  creator: ConnectCreator;
}

export interface Deps extends CoreDeps {
  scheduler: Scheduler;
  connectSetup: ConnectSetup | null;
  dbInfo: DbInfo;
  version: string;
}

/** Hono generics: Node bindings from @hono/node-server, per-request variables. */
export type AppEnv = {
  Bindings: HttpBindings;
  Variables: {
    sid: string;
    /** Set when the middleware minted the cookie on this request. */
    sidCookie: string | null;
    user: UserRow | null;
    deps: Deps;
  };
};
