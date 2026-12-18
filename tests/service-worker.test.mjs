import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SW = readFileSync(new URL("../service-worker.js", import.meta.url), "utf8");

test("the service worker never caches /api/ (a cached GET would serve a stale version)", () => {
  const fetchHandler = SW.slice(SW.indexOf('addEventListener("fetch"'));
  const bypass = fetchHandler.indexOf('"/api/"');
  const respondWith = fetchHandler.indexOf("event.respondWith");
  assert.ok(bypass !== -1, "no /api/ bypass in the fetch handler");
  assert.ok(bypass < respondWith, "the bypass must run before respondWith");
});

test("no JSONBin credential or endpoint is left in the shipped app shell", () => {
  const shell = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.doesNotMatch(shell, /api\.jsonbin\.io/);
  assert.doesNotMatch(shell, /X-Master-Key|X-Access-Key/);
  assert.doesNotMatch(shell, /\$2a\$10\$/, "a bcrypt-style key must not ship in the page");
  assert.match(SW, /fsib-branch-marketing-v15/);
});

/* A cache-first shell is how a phone keeps "working" while running a build from
   before real-time sync existed: device A saves, device B never shows it, and
   nobody can see why. The shell must come from the network whenever there is
   one, and from the cache only when there is not. */
test("the app shell is network-first, with the cache as the offline fallback", () => {
  const fetchHandler = SW.slice(SW.indexOf('addEventListener("fetch"'));
  const shellBranch = fetchHandler.slice(fetchHandler.indexOf('isShellRequest(event.request, url)'));
  const network = shellBranch.indexOf("fetch(event.request)");
  const cache = shellBranch.indexOf("caches.match(event.request)");
  assert.ok(network !== -1, "the shell is never fetched from the network");
  assert.ok(cache !== -1, "there is no offline fallback for the shell");
  assert.ok(network < cache, "the cached shell is served before the network one");
  assert.ok(shellBranch.indexOf("caches.match(\"./index.html\")") < shellBranch.indexOf("return;"),
    "an offline navigation must fall back to the cached shell");
  /* and a navigation must be recognised as shell traffic */
  assert.match(SW, /request\.mode === "navigate"/);
});

test("the app shell registers a secure relative worker and uses the published manifest", () => {
  const shell = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  const manifestRoot = new URL("../", import.meta.url);

  assert.match(shell, /<link rel="manifest" href="\.\/manifest\.json">/);
  assert.match(shell, /if\("serviceWorker" in navigator && window\.isSecureContext\)/);
  assert.match(shell, /navigator\.serviceWorker\.register\("\.\/service-worker\.js",\{scope:"\.\/",updateViaCache:"none"\}\)/);
  assert.doesNotMatch(shell, /application\/manifest\+json/,
    "a blob manifest must not replace the published manifest");
  assert.doesNotMatch(shell, /Dynamic PWA icon & manifest injection/);
  assert.doesNotMatch(shell, /service-worker\/PWA registration is intentionally omitted/);

  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  for (const size of ["192x192", "512x512"]) {
    const icon = manifest.icons.find((candidate) => candidate.sizes === size && candidate.type === "image/png");
    assert.ok(icon, `the manifest includes a ${size} PNG icon`);
    assert.ok(readFileSync(new URL(icon.src, manifestRoot)).length > 0, `${icon.src} is published`);
  }
});
