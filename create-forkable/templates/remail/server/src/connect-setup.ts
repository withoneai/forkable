import { applyStoredConnect, connectConfigured, readConnectEnv, type ServerEnv } from "./config.js";
import { ConnectCreator } from "./connect-create.js";
import type { ConnectStore } from "./connect-store.js";
import type { ConnectSetup } from "./deps.js";

/**
 * The setup screen's state for local mode: resolves the Connect app from .env
 * and the store now, and again on every reload. `rebuild` swaps in a new
 * Connect client once `env` holds the new values.
 */
export async function createConnectSetup(env: ServerEnv, store: ConnectStore, rebuild: () => void, log: (line: string) => void = () => {}): Promise<ConnectSetup> {
  const first = readConnectEnv(env.ROOT);
  const setup: ConnectSetup = {
    store,
    resolution: await applyStoredConnect(env, store, first),
    envSnapshot: JSON.stringify(first),
    async reload() {
      const fresh = readConnectEnv(env.ROOT);
      setup.envSnapshot = JSON.stringify(fresh);
      setup.resolution = await applyStoredConnect(env, store, fresh);
      rebuild();
      const from = setup.resolution.source === "env" ? ".env" : setup.resolution.source === "store" ? "setup screen" : "nothing set";
      log(`[remail] connect: ${connectConfigured(env) ? "configured" : "not configured"} (${from})`);
    },
    creator: undefined as unknown as ConnectCreator,
  };
  setup.creator = new ConnectCreator({ root: env.ROOT, onApproved: () => setup.reload(), log });
  if (setup.resolution.shadowedClientId) {
    log(`[remail] connect: .env names a Connect app, so the different app saved on the setup screen (client id ending ${setup.resolution.shadowedClientId.slice(-4)}) is not used`);
  }
  return setup;
}
