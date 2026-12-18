import test from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_ORIGINS_ENV,
  MAX_STATE_BYTES,
  applyWrite,
  createSyncHandler,
  emptyState,
  normalizeRecords,
  normalizeSettings,
  normalizeState,
  RETIRED_SYNC_SETTING_KEYS,
  WRITE_TOKEN_ENV,
  WRITE_TOKEN_HEADER
} from "../src/lib/store.ts";

function memoryAdapter(initial = null) {
  let value = initial;
  return {
    adapter: {
      async get() {
        return value;
      },
      async set(v) {
        value = v;
      },
      async del() {
        value = null;
      }
    },
    peek: () => value
  };
}

function request(method, body) {
  return new Request("https://example.test/api/sync", {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

const day = (date, cash, updated) => ({ date, cash, updated });

test("GET on an empty blob returns the documented empty state", async () => {
  const handler = createSyncHandler(memoryAdapter().adapter);
  const res = await handler(request("GET"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    empty: true,
    state: { settings: {}, records: [], trash: [], version: 0, updatedAt: null }
  });
});

test("POST creates version 1, sorted and stripped of the PIN", async () => {
  const { adapter, peek } = memoryAdapter();
  const handler = createSyncHandler(adapter);
  const res = await handler(
    request("POST", {
      settings: { branch: "Tantar Branch", pin: "1234", theme: "light" },
      records: [day("2026-09-14", "2400000", "2026-09-14T09:00:00.000Z"), day("2026-09-01", "10", "2026-09-01T09:00:00.000Z")],
      trash: [],
      version: 0,
      force: false
    })
  );
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  const state = body.state;
  assert.equal(state.version, 1);
  assert.deepEqual(state.records.map((r) => r.date), ["2026-09-01", "2026-09-14"]);
  assert.equal(state.settings.pin, undefined, "PIN must never reach the blob");
  assert.equal(state.settings.branch, "Tantar Branch");
  assert.equal(peek().settings.pin, undefined);
});

test("a stale version is rejected with 409 and the current version", async () => {
  const { adapter } = memoryAdapter();
  const handler = createSyncHandler(adapter);
  await handler(request("POST", { settings: {}, records: [day("2026-09-01", "1", "2026-09-01T09:00:00.000Z")], trash: [], version: 0 }));
  const res = await handler(
    request("POST", { settings: {}, records: [day("2026-09-02", "2", "2026-09-02T09:00:00.000Z")], trash: [], version: 0 })
  );
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, "version-conflict");
  assert.equal(body.currentVersion, 1);
  assert.equal(body.providedVersion, 0);
});

test("force: true overwrites a stale version", async () => {
  const { adapter } = memoryAdapter();
  const handler = createSyncHandler(adapter);
  await handler(request("POST", { settings: {}, records: [day("2026-09-01", "1", "2026-09-01T09:00:00.000Z")], trash: [], version: 0 }));
  const res = await handler(
    request("POST", { settings: {}, records: [day("2026-09-09", "9", "2026-09-09T09:00:00.000Z")], trash: [], version: 0, force: true })
  );
  assert.equal(res.status, 201);
  const state = (await res.json()).state;
  assert.equal(state.version, 2);
  assert.deepEqual(state.records.map((r) => r.date), ["2026-09-09"]);
});

test("PUT behaves like POST, and DELETE clears the blob", async () => {
  const { adapter } = memoryAdapter();
  const handler = createSyncHandler(adapter);
  await handler(request("POST", { settings: {}, records: [day("2026-09-01", "1", "2026-09-01T09:00:00.000Z")], trash: [], version: 0 }));
  const put = await handler(
    request("PUT", { settings: {}, records: [day("2026-09-01", "5", "2026-09-01T10:00:00.000Z")], trash: [], version: 1 })
  );
  assert.equal(put.status, 200);
  assert.equal((await put.json()).state.version, 2);

  const del = await handler(request("DELETE"));
  assert.equal(del.status, 200);
  const after = await handler(request("GET"));
  assert.equal((await after.json()).state.version, 0);
});

test("writes need a version (or force), and only known verbs are allowed", async () => {
  const handler = createSyncHandler(memoryAdapter().adapter);
  const noVersion = await handler(request("POST", { settings: {}, records: [], trash: [] }));
  assert.equal(noVersion.status, 400);
  assert.equal((await noVersion.json()).error, "version-required");

  const patch = await handler(request("PATCH", { version: 0 }));
  assert.equal(patch.status, 405);
  assert.deepEqual((await patch.json()).allowed, ["GET", "POST", "PUT", "DELETE"]);
});

test("a body that is not JSON is a 400, not a 500", async () => {
  const handler = createSyncHandler(memoryAdapter().adapter);
  const res = await handler(
    new Request("https://example.test/api/sync", { method: "POST", body: "{not json", headers: { "content-type": "application/json" } })
  );
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid-json");
});

test("normalizeRecords drops malformed rows and keeps the newest write per date", () => {
  const rows = normalizeRecords([
    { date: "not-a-date", cash: 1 },
    { date: "2026-09-01", cash: "old", updated: "2026-09-01T08:00:00.000Z", injected: "drop me" },
    { date: "2026-09-01", cash: "new", updated: "2026-09-01T09:00:00.000Z" },
    { date: "2026-09-02", visits: [{ type: "School", name: "X" }, "junk"] }
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].cash, "new");
  assert.equal(rows[0].injected, undefined);
  assert.deepEqual(rows[1].visits, [{ type: "School", name: "X" }]);
});

test("normalizeRecords drops the retired account number but keeps the rest of the row", () => {
  const rows = normalizeRecords([
    {
      date: "2026-09-03",
      accounts: [
        { category: "Savings", no: "1001", count: "3", amount: "20000" },
        { category: "MTDR", amount: "45000" }
      ]
    }
  ]);
  assert.deepEqual(rows[0].accounts, [
    /* The count of accounts opened is wanted; the account number is not. */
    { category: "Savings", count: "3", amount: "20000" },
    { category: "MTDR", amount: "45000" }
  ]);
  assert.equal(JSON.stringify(rows).includes("1001"), false);
});

test("normalizeSettings keeps device preferences but never the PIN or retired sync switches", () => {
  const out = normalizeSettings({
    branch: "Tantar",
    pin: "9999",
    theme: "dark",
    autoSync: false,
    realtime: false,
    fn: () => 1,
    undef: undefined
  });
  assert.deepEqual(out, { branch: "Tantar", theme: "dark" });
  assert.deepEqual(RETIRED_SYNC_SETTING_KEYS, ["autoSync", "realtime"]);
});

test("applyWrite refuses a state over the size limit", () => {
  const big = "x".repeat(Math.ceil(MAX_STATE_BYTES / 2));
  const outcome = applyWrite(emptyState(), {
    settings: {},
    records: [day("2026-09-01", big, "2026-09-01T09:00:00.000Z"), day("2026-09-02", big, "2026-09-02T09:00:00.000Z")],
    trash: [],
    version: 0
  });
  assert.equal(outcome.ok, false);
  if (!outcome.ok) {
    assert.equal(outcome.status, 413);
    assert.equal(outcome.body.error, "state-too-large");
  }
});

test("normalizeState repairs a corrupt blob instead of throwing", () => {
  const state = normalizeState({ settings: "nope", records: { nope: 1 }, trash: null, version: "12", updatedAt: 5 });
  assert.deepEqual(state, { settings: {}, records: [], trash: [], version: 12, updatedAt: null });
});

/* ------------------------------------------------------------------
   CORS — an app shell served from a static host (GitHub Pages runs no
   server code) has to reach this API on the Netlify deployment, so the
   preflight and the answer itself both have to be readable.
------------------------------------------------------------------ */

test("the preflight is answered, and every answer is cross-origin readable", async () => {
  const { adapter } = memoryAdapter(null);
  const sync = createSyncHandler(adapter);

  const preflight = await sync(
    new Request("https://fsib.netlify.app/api/sync", { method: "OPTIONS", headers: { origin: "https://ajfrinch-ctrl.github.io" } })
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);
  assert.match(preflight.headers.get("access-control-allow-headers"), /content-type/);
  assert.match(preflight.headers.get("allow"), /OPTIONS/);

  const get = await sync(new Request("https://fsib.netlify.app/api/sync", { headers: { origin: "https://ajfrinch-ctrl.github.io" } }));
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("access-control-allow-origin"), "*");
  assert.match(get.headers.get("access-control-expose-headers"), /etag/);

  const post = await sync(
    new Request("https://fsib.netlify.app/api/sync", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://ajfrinch-ctrl.github.io" },
      body: JSON.stringify({ settings: {}, records: [day("2026-09-15", "5000", "2026-09-15T09:00:00.000Z")], trash: [], version: 0 })
    })
  );
  assert.equal(post.status, 201);
  assert.equal(post.headers.get("access-control-allow-origin"), "*");

  const notModified = await sync(
    new Request("https://fsib.netlify.app/api/sync", { headers: { origin: "https://ajfrinch-ctrl.github.io", "if-none-match": '"1"' } })
  );
  assert.equal(notModified.status, 304);
  assert.equal(notModified.headers.get("access-control-allow-origin"), "*", "a 304 is read too");
});

test("FSIB_ALLOWED_ORIGINS restricts the API to the hosts you name", async () => {
  const { adapter } = memoryAdapter(null);
  const sync = createSyncHandler(adapter);
  const previous = process.env[ALLOWED_ORIGINS_ENV];
  process.env[ALLOWED_ORIGINS_ENV] = "https://ajfrinch-ctrl.github.io, https://fsib.netlify.app/";
  try {
    const listed = await sync(new Request("https://fsib.netlify.app/api/sync", { headers: { origin: "https://ajfrinch-ctrl.github.io" } }));
    assert.equal(listed.headers.get("access-control-allow-origin"), "https://ajfrinch-ctrl.github.io");
    assert.equal(listed.headers.get("vary"), "origin");

    /* A trailing slash and stray spaces in the setting must not break the match. */
    const second = await sync(new Request("https://fsib.netlify.app/api/sync", { headers: { origin: "https://fsib.netlify.app" } }));
    assert.equal(second.headers.get("access-control-allow-origin"), "https://fsib.netlify.app");

    const stranger = await sync(new Request("https://fsib.netlify.app/api/sync", { headers: { origin: "https://evil.example" } }));
    assert.equal(stranger.headers.get("access-control-allow-origin"), null, "an unlisted origin is not granted");
    assert.equal(stranger.status, 200, "the API still answers; the browser is what refuses to hand it over");
  } finally {
    if (previous === undefined) delete process.env[ALLOWED_ORIGINS_ENV];
    else process.env[ALLOWED_ORIGINS_ENV] = previous;
  }
});

/* ------------------------------------------------------------------
   Writes can be locked; reads stay public. This is the difference between
   "anyone who finds the URL can read the branch's figures" — which the share
   link needs — and "anyone who finds the URL can wipe them with one DELETE".
------------------------------------------------------------------ */

test("FSIB_WRITE_TOKEN locks writes and leaves reads public", async () => {
  const { adapter, peek } = memoryAdapter(null);
  const sync = createSyncHandler(adapter);
  const previous = process.env[WRITE_TOKEN_ENV];
  process.env[WRITE_TOKEN_ENV] = "s3cret-token";
  const url = "https://fsib.netlify.app/api/sync";
  const body = JSON.stringify({ settings: {}, records: [], trash: [], version: 0 });
  const write = (headers = {}, method = "POST") =>
    sync(new Request(url, { method, headers: { "content-type": "application/json", ...headers }, body: method === "DELETE" ? undefined : body }));
  try {
    assert.equal((await sync(new Request(url))).status, 200, "a read is still open — the share view depends on it");

    const noToken = await write();
    assert.equal(noToken.status, 401);
    assert.equal((await noToken.json()).error, "write-token-required");

    const wrong = await write({ [WRITE_TOKEN_HEADER]: "not-the-token" });
    assert.equal(wrong.status, 401);
    assert.equal(peek(), null, "a rejected write must not touch the blob");

    const right = await write({ [WRITE_TOKEN_HEADER]: "s3cret-token" });
    assert.equal(right.status, 201);
    assert.equal(peek().version, 1);

    const del = await write({}, "DELETE");
    assert.equal(del.status, 401, "a wipe needs the token too");
    assert.equal(peek().version, 1, "the cloud was not cleared");

    const preflight = await sync(new Request(url, { method: "OPTIONS", headers: { origin: "https://ajfrinch-ctrl.github.io" } }));
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("access-control-allow-headers"), /x-fsib-token/,
      "a browser cannot send the token cross-origin unless the preflight allows it");
  } finally {
    if (previous === undefined) delete process.env[WRITE_TOKEN_ENV];
    else process.env[WRITE_TOKEN_ENV] = previous;
  }
});

test("with no FSIB_WRITE_TOKEN nothing changes on the wire", async () => {
  const previous = process.env[WRITE_TOKEN_ENV];
  delete process.env[WRITE_TOKEN_ENV];
  try {
    const { adapter } = memoryAdapter(null);
    const sync = createSyncHandler(adapter);
    const res = await sync(new Request("https://fsib.netlify.app/api/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings: {}, records: [], trash: [], version: 0 })
    }));
    assert.equal(res.status, 201, "the default stays open, exactly as before");
  } finally {
    if (previous !== undefined) process.env[WRITE_TOKEN_ENV] = previous;
  }
});


test("redesigned report fields survive POST to GET without changing legacy records", async () => {
  const { adapter, peek } = memoryAdapter();
  const handler = createSyncHandler(adapter);
  const record = {
    date: "2026-12-18",
    places: "12",
    cash: "100000",
    cashOther: "15000",
    clearing: "20000",
    rtgs: "30000",
    npsb: "40000",
    agent: "5000",
    agentKatherpul: "6000",
    agentMogra: "7000",
    officers: [{ name: "Legacy Officer" }],
    visits: [{ place: "Legacy Place" }],
    accounts: [{ category: "Savings", count: "2", amount: "50000" }],
    created: "2026-12-18T08:00:00.000Z",
    updated: "2026-12-18T09:00:00.000Z"
  };

  const post = await handler(request("POST", {
    settings: { branch: "Tantar Branch" },
    records: [record],
    trash: [],
    version: 0
  }));
  assert.equal(post.status, 201);
  assert.deepEqual((await post.json()).state.records[0], record);
  assert.deepEqual(peek().records[0], record);

  const get = await handler(request("GET"));
  assert.equal(get.status, 200);
  const state = (await get.json()).state;
  assert.deepEqual(state.records[0], record);
  assert.equal(state.records[0].cashOther, "15000");
  assert.equal(state.records[0].agentKatherpul, "6000");
  assert.equal(state.records[0].agentMogra, "7000");
});
