// The Worker's entry point. Only `default` is exported here: workerd reads every named export of
// the entry module as an entrypoint and refuses one that is not a handler (a string, for one), so
// the broker's logic and its test helpers live in ./broker.ts. What the broker does: ./broker.ts.

import { handle, type Env } from "./broker.ts";

export default {
  fetch: (request: Request, env: Env): Promise<Response> => handle(request, env),
};
