import test from "node:test";
import assert from "node:assert/strict";
import { createNetlifyBlobAdapter } from "../src/lib/netlify-blobs.ts";
import { BLOB_KEY, STORE_NAME } from "../src/lib/store.ts";

const state = { settings: {}, records: [], trash: [], version: 1, updatedAt: null };

test("the production Blobs adapter opens a fresh store for every operation", async () => {
  const calls = [];
  const operations = [];
  const adapter = createNetlifyBlobAdapter((options) => {
    const id = calls.length + 1;
    calls.push(options);
    return {
      async get(key, getOptions) {
        operations.push({ id, method: "get", key, getOptions });
        return { id };
      },
      async setJSON(key, value) {
        operations.push({ id, method: "set", key, value });
      },
      async delete(key) {
        operations.push({ id, method: "delete", key });
      }
    };
  });

  assert.deepEqual(await adapter.get(), { id: 1 });
  await adapter.set(state);
  await adapter.del();

  assert.equal(calls.length, 3, "a warm adapter must not reuse its first store");
  for (const options of calls) {
    assert.deepEqual(options, { name: STORE_NAME, consistency: "strong" });
  }
  assert.deepEqual(operations.map((operation) => [operation.id, operation.method, operation.key]), [
    [1, "get", BLOB_KEY],
    [2, "set", BLOB_KEY],
    [3, "delete", BLOB_KEY]
  ]);
  assert.deepEqual(operations[0].getOptions, { type: "json" });
  assert.equal(operations[1].value, state);
});

test("a warm adapter uses the new invocation context instead of the old token", async () => {
  let invocation = "first-token";
  let storeCount = 0;
  const adapter = createNetlifyBlobAdapter(() => {
    const token = invocation;
    storeCount++;
    return {
      async get() {
        return token;
      },
      async setJSON() {},
      async delete() {}
    };
  });

  assert.equal(await adapter.get(), "first-token");
  invocation = "second-token";
  assert.equal(await adapter.get(), "second-token");
  assert.equal(storeCount, 2);
});

test("Blobs token errors stay errors instead of becoming an empty cloud", async () => {
  const adapter = createNetlifyBlobAdapter(() => ({
    async get() {
      throw new Error("Failed to decode token: Token expired");
    },
    async setJSON() {},
    async delete() {}
  }));

  await assert.rejects(adapter.get(), /Failed to decode token: Token expired/);
});
