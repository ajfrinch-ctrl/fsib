import { createSyncHandler } from "../../src/lib/store.ts";
import { createNetlifyBlobAdapter } from "../../src/lib/netlify-blobs.ts";

/*
  Netlify Function backing /api/sync.

  Routed by the `config.path` export below (Netlify Functions v2), so no
  redirect entry is needed. The shared adapter calls getStore() for each
  operation so a warm function never reuses an expired per-invocation Blobs
  token; the runtime context is read only inside a Netlify invocation.

  All request handling lives in src/lib/store.ts so the Function, the
  Nitro server route, the dev server and the tests share one implementation.
*/

const adapter = createNetlifyBlobAdapter();

export const config = {
  path: "/api/sync"
};

export default createSyncHandler(adapter);
