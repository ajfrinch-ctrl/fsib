import { createSyncHandler } from "../../../src/lib/store.ts";
import { createNetlifyBlobAdapter } from "../../../src/lib/netlify-blobs.ts";

/*
  Nitro server route for /api/sync — the file layout used by the deployed
  fsib.netlify.app build (Nitro/Nuxt style: server/routes/**).

  This repository's own deploy path is the Netlify Function in
  netlify/functions/sync.ts, which is what Netlify picks up from a
  buildless static site. Both files are thin adapters over the same
  src/lib/store.ts handler, so the wire contract cannot drift between them.

  `defineEventHandler`, `toWebRequest` and `sendWebResponse` are h3
  auto-imports provided by the Nitro runtime.
*/

const adapter = createNetlifyBlobAdapter();

const handler = createSyncHandler(adapter);

export default defineEventHandler(async (event) => {
  const response = await handler(toWebRequest(event));
  return sendWebResponse(event, response);
});
