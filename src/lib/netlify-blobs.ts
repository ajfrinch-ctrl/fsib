import { getStore } from "@netlify/blobs";
import { BLOB_KEY, STORE_NAME, type BlobAdapter } from "./store.ts";

/**
 * Build the production Blobs adapter without retaining a Store between calls.
 *
 * Netlify supplies a short-lived Blobs credential to each function invocation.
 * A module-level `store` (or its underlying Client) can therefore survive in a
 * warm function with an expired token, producing:
 *   "Netlify Blobs has generated an internal error (Failed to decode token...)"
 *
 * getStore() reads the current invocation context when it is called and creates
 * a fresh client. Calling it for each operation is cheap (no network request)
 * and keeps both /api/sync and /api/live on the current credential. The store
 * name, key, consistency and data are unchanged.
 *
 * The factory parameter is a test seam; production always uses getStore.
 */
export function createNetlifyBlobAdapter(getStoreFn: typeof getStore = getStore): BlobAdapter {
  const blobs = () => getStoreFn({ name: STORE_NAME, consistency: "strong" });

  return {
    async get() {
      /* v11 has no getJSON(); the JSON shape is an option on get(). A missing
         key resolves to null, which normalizeState() treats as empty. */
      return await blobs().get(BLOB_KEY, { type: "json" });
    },
    async set(value) {
      await blobs().setJSON(BLOB_KEY, value);
    },
    async del() {
      await blobs().delete(BLOB_KEY);
    }
  };
}
