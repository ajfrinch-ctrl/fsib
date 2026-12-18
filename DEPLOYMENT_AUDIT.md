# GitHub → Netlify Automatic Deployment — অডিট রিপোর্ট

**তারিখ:** ۱۸ ডিসেম্বর ২০২৬
**Branch:** `arena/e80259b0-fsib` (base: `main` @ `15ab57e52dcbfb8235f3a8dcf0d484e1d92307ab`)
**পদ্ধতি:** read-only অডিট (GitHub API, repo source, live site fetch) + local build/typecheck/test + local dev-server দিয়ে `/api/sync` ও `/api/live` HTTP test। Production ডেটাবেসে কোনো destructive test করা হয়নি।

---

## ১. GitHub-side (confirmation)

| item | result |
| --- | --- |
| Default branch | **main** ✅ |
| main HEAD | `15ab57e52dcbfb8235f3a8dcf0d484e1d92307ab` — "Add files via upload", pushed **2026-12-18T13:38:27Z** ✅ |
| Repo reachable / pushes work | ✅ GitHub Pages (`ajfrinch-ctrl.github.io/fsib/service-worker.js`) already serves the **new** main: cache `fsib-branch-marketing-v13` ✅ |
| `.github/workflows` | none — by design; deployment relies on Netlify's own Git integration, not Actions ✅ |
| Open PRs | only #21 (dependabot, unrelated) — no conflict ✅ |
| Branch protection / webhooks | token 403 → **NOT VERIFIED** from here |

## ২. Repo build config (all present & locally validated)

| item | result |
| --- | --- |
| `netlify.toml` | ✅ `command = "npm run build"`, `publish = "public"`, `functions = "netlify/functions"`, `node_bundler = "esbuild"`, headers for `/api/*`, `/api/live`, `/service-worker.js`, `/index.html` |
| `package.json` | ✅ build script present; only dep `@netlify/blobs` (needed by functions) |
| `build.mjs` | ✅ denylist-based copy → local `npm run build` publishes exactly 9 entries: `.well-known, README.md, _headers, _redirects, assetlinks.json, icons, index.html, manifest.json, service-worker.js`. `src/`, `server/`, `tests/`, `netlify/`, `netlify.toml`, `AUDIT.md`, `fsib-fix.zip`, `node_modules` — **none ship** ✅ |
| `_redirects` / `_headers` | ✅ copied into `public/` by the build; assetlinks 200 redirect works on prod ✅ |
| `service-worker.js` | ✅ network-first shell, `/api/` never cached, cache `v13` |
| `manifest.json` / icons | ✅ relative `./` paths — work on both Netlify (root) and GitHub Pages (`/fsib/`) ✅ |
| API base path | `/api/sync`, `/api/live` are absolute — correct for Netlify root; the app shell maps GitHub Pages/file:// hosts to `https://fsib.netlify.app` cross-origin (`STATIC_HOST_API`) ✅ (functions answer CORS) |
| `tsc --noEmit` | ✅ clean |
| `npm test` | ⚠️ **94 pass / 14 fail of 108** — see §৫ |

## ৩. Live-site comparison (the actual problem, proven)

| URL | service-worker cache served | meaning |
| --- | --- | --- |
| `ajfrinch-ctrl.github.io/fsib/` | **v13** = current `main` ✅ | GitHub + Pages fully in sync |
| `fsib.netlify.app/` (production) | **v12** ❌ | production is an **older** build |
| `main--fsib.netlify.app/` (branch deploy of main) | **v12** ❌ | Netlify **never built** `15ab57e` |
| `fsib.netlify.app/.well-known/assetlinks.json` | 200 JSON ✅ | `_redirects` works |
| `fsib.netlify.app/manifest.json` | 200 ✅ | |
| `fsib.netlify.app/netlify.toml` | not served ✅ | repo internals not exposed |
| `fsib.netlify.app/api/sync`, `/api/live` | **NOT TESTED** (page fetcher could not read function responses) | must be checked in a browser/curl by the user |
| `deploy-preview-21--fsib.netlify.app` | exists but behind Netlify team protection ("site is private") | previews are access-controlled |

**Root cause (confirmed):** the push of `15ab57e` to `main` today did **not trigger any Netlify build** — not even the `main--` branch deploy. So the blocker is on the **Netlify site side**, not in the repo: most likely the site's Git integration / production branch, auto-deploy or publishing being off, **or the "Skipped due to account credit usage exceeded" blocker** named earlier. `api.netlify.com` is unreachable from this sandbox and no Netlify token is available here, so these dashboard items are **NOT VERIFIED** and must be checked by the user (exact checklist in §৬).

## ৪. Local API endpoint tests (production handler code, throwaway local state)

| test | result |
| --- | --- |
| `GET /api/sync` (empty) | 200 `{ok:true, empty:true, version:0}` ✅ |
| `POST /api/sync {force:true, records:[…]}` | **201**, `version:1` ✅ (local file only — production untouched) |
| `GET /api/sync` after write | record present, normalized ✅ |
| `POST` with stale version | **409 version-conflict** ✅ (lost-update guard) |
| `POST` without version/force | 400 version-required ✅ |
| `GET /api/live?version=0&wait=1` after write | 200 `{changed:true, version:1}` ✅ |
| `GET /api/live?version=1&wait=2` | **304 after ~2.0 s** ✅ long-poll works |
| write without token when `FSIB_WRITE_TOKEN` unset | allowed ✅ backward compatible |
| unit/integration suites `cloud-api`, `live`, `live-e2e`, `store` | 55/55 pass ✅ |

## ৫. Data layer (Firebase checklist → current architecture)

There is **no Firebase code anywhere** in the repo (grep = 0 hits). The current cloud backend is **Netlify Blobs** (store `fsib-app`, key `state`, strong consistency) behind `/api/sync` + `/api/live`; local layer is **IndexedDB + localStorage (`bmr_v1_*`)**; backup/restore = JSON download/upload; PIN and write-token are device-only and never synced. Supabase/Vercel hold **no** FSIB project (checked via connectors) — nothing was migrated, no rules changed, no data deleted, no destructive test run.

⚠️ **Pre-existing code-state issue on `main` (needs a user decision, NOT changed):** the single squashed commit `15ab57e` mixed file versions — `index.html` does not match the test suite (14 UI/PDF tests fail; one service-worker test still expects cache `v11` while the file is `v13`). `npm run build` still succeeds (build doesn't run tests), so this does **not** block Netlify builds, but the canonical app version should be confirmed before further deploys. No design/feature file was touched in this branch.

## ৬. What the user must verify in the Netlify dashboard (cannot be checked from this sandbox)

Site **fsib** (`5bc0f067-1a2f-4ec1-945d-614c4f886484`), app.netlify.com:

1. **Site settings → Build & deploy → Continuous deployment**: GitHub provider, repo `ajfrinch-ctrl/fsib`, connection active; **Production branch = `main`**; **Auto publishing = ON** (not paused).
2. **Deploys tab**: is there a build for `15ab57e`? If it says *Skipped due to account credit usage exceeded* → check **Team → Billing/Usage**: current credit usage, remaining, limit, reset date. Fixing billing/credit is a user action — no purchase/upgrade was made from here.
3. **Blobs** enabled for the site (functions use `@netlify/blobs`).
4. **Environment variables** (optional): `FSIB_WRITE_TOKEN` (write gate), `FSIB_LIVE_MAX_WAIT_MS`, `FSIB_LIVE_POLL_MS` (defaults 8 s / 2 s are safe on a 10 s function timeout).
5. **Domain**: `fsib.netlify.app` points at the latest **Ready** production deploy; compare its commit SHA with `15ab57e…`.
6. After fixing the above, either push an empty commit to `main` or press **Trigger deploy → Deploy latest branch commit** once (a single retry, not a loop, to avoid wasting credit).

## ৭. Changes in this branch

| file | change |
| --- | --- |
| `DEPLOYMENT_AUDIT.md` | this report (new) |
| `build.mjs` | added `DEPLOYMENT_AUDIT.md` to the publish denylist so docs never ship to the site (same pattern as `AUDIT.md`) |

No design, feature, Firebase/Supabase config, API endpoint, dependency, or data file was changed.

## ৮. Result summary

- GitHub repo/default branch/HEAD/Pages: **PASS**
- Repo build config (`netlify.toml`, build, publish dir, functions, redirects, headers, SW): **PASS** (local build + typecheck)
- Netlify built latest `main`: **FAIL — not deployed** (prod & `main--` both serve older `v12`)
- Netlify dashboard connection / production branch / auto-publish / credit: **NOT VERIFIED — user action required (§৬)**
- `/api/sync`, `/api/live` functionality: **PASS locally** (production: NOT TESTED from here)
- Data integrity (Blobs/IndexedDB/localStorage/backup): **unchanged, no destructive ops**; production data read: NOT TESTED
- Local test suite: **94/108 pass, 14 pre-existing failures** (mixed upload on `main`) — reported, not silently "fixed"
- Automatic-deployment end-to-end test: **NOT POSSIBLE until the Netlify-side blocker in §৬ is cleared** — proven by pushing this branch (`arena/e80259b0-fsib`, commit `b50dae7`, PR #23): ~2 min later `arena-e80259b0-fsib--fsib.netlify.app` does **not** exist and `main--fsib.netlify.app` still serves `v12`, i.e. Netlify builds **no** new push at all (consistent with auto-deploy off / disconnected integration / the credit-exceeded skip). Production was not touched; merging PR #23 remains the user's decision.

## ৯. GitHub Pages থেকে cloud sync — architecture ও troubleshooting

**Architecture (verified in source + live):**
- GitHub Pages static-only — কোনো server code runs there. The app shell detects its host: `STATIC_HOST_API = { 'ajfrinch-ctrl.github.io': 'https://fsib.netlify.app', '': 'https://fsib.netlify.app' }` (`index.html` ~L781), so a Pages install sends its API calls **cross-origin** to the Netlify deployment's `/api/sync` + `/api/live` — the same blob store every phone uses.
- CORS is supported by the functions: OPTIONS preflight answered, `access-control-allow-origin: *` **by default** (restrictable via `FSIB_ALLOWED_ORIGINS`), `x-fsib-token` allowed in `access-control-allow-headers`. Verified locally with `Origin: https://ajfrinch-ctrl.github.io`: preflight 204 + ACAO `*`, GET 200 + ACAO `*`, `/api/live` 304 + ACAO `*`.
- Live production check: `GET https://fsib.netlify.app/api/sync` → **200**, `version: 304`, all records (Aug–Dec 2026) + settings intact; `GET /api/live?version=0&wait=1` → **200 `{changed:true, version:304}`**. So the cloud backend and data are healthy; Pages syncs the **same** cloud state. (The stale `v12` prod shell is only the Netlify-hosted UI, not the data.)

**If a phone opened from Pages shows no sync, check in this order:**
1. Netlify env **`FSIB_ALLOWED_ORIGINS`** — if set to a list that omits `https://ajfrinch-ctrl.github.io`, the browser blocks the responses (no ACAO) while same-origin on `fsib.netlify.app` keeps working. Fix: add `https://ajfrinch-ctrl.github.io` or unset the variable.
2. Netlify env **`FSIB_WRITE_TOKEN`** — if set, every write needs `x-fsib-token`. The token is stored in **per-origin** localStorage, so a token saved on `fsib.netlify.app` is absent on `ajfrinch-ctrl.github.io` → writes from Pages get `401 write-token-required` (reads stay public). Fix: open `https://ajfrinch-ctrl.github.io/fsib/?token=<same-token>` **once per device**.
3. A stale saved API override (`bmr_v1_apiOrigin` in localStorage, set by an old `?api=` URL) — reset by opening `…/fsib/?api=https://fsib.netlify.app`.
4. Read the exact error in the app's sync log / browser console (401 vs CORS-block vs 409 version-conflict tell these apart). The Pages service worker never intercepts cross-origin `/api/` calls — by design.

### Re-check 2026-12-18 ~14:10 UTC (after "sync stopped" report)

- `GET /api/sync` on `fsib.netlify.app` → **200**, `version: 304`, all records + settings intact (data NOT lost).
- `GET /api/live`: stale cursor → **200 `{changed:true}`**; ahead cursor → **200 `{reset:true}`**; **up-to-date cursor → the contract's `304` with empty body** (the page-fetcher cannot render an empty 304 and reported it as an error — an earlier "HTTP 500" reading was this artifact; against the local server the identical request returns `HTTP 304`, and the unit tests assert 304 for exactly this case). A 304 is the healthy "nothing moved" answer; the app handles it by design.
- ⇒ Read path and the real-time channel on production are **healthy right now**.
- **NOT verifiable from this sandbox: the WRITE path (`POST /api/sync`)** — no POST capability here, and destructive tests on the production store are forbidden. If a device cannot push, the cause is almost always one of: `FSIB_WRITE_TOKEN` set (writes need `x-fsib-token`; the token lives in per-origin localStorage, so each origin — including `ajfrinch-ctrl.github.io` — needs one `?token=…` open; reads stay public), or `FSIB_ALLOWED_ORIGINS` set without `https://ajfrinch-ctrl.github.io` (browser then blocks even reads cross-origin). Check both under Site settings → Environment variables.
- On the phone: the top-bar sync indicator + **Sync Now** + the sync log (Settings) name the exact failure (`401 write-token-required`, CORS block, `409 version-conflict`; a quiet 304 is normal).

## 10. ROOT CAUSE PROVEN from the GitHub side (2026-12-18 ~14:20 UTC)

- PR #23's branch **did** get a Netlify build: status context `netlify/fsib/deploy-preview` = **SUCCESS** → `deploy-preview-23--fsib.netlify.app` (build config works on Netlify; previews are just behind team protection).
- But on `main` commits — both `15ab57e` (13:38Z) and the merge `20689d1` (14:13Z, PR #23 merged) — the **only** check-runs are `github-actions` (GitHub Pages: build/deploy/report-build-status). **No Netlify check/status exists at all on main pushes.**
- ⇒ Netlify's site integration builds **PR previews** but never starts a build for `main`: the site's **Production branch is not `main`** (and main branch-deploys are off), or main builds are excluded/paused. `main--fsib.netlify.app` and `fsib.netlify.app` therefore still serve `v12`.
- **Fix (dashboard only, cannot be done from this sandbox — no Netlify API/token here):** app.netlify.com → project **fsib** → Site settings → Build & deploy → Continuous deployment: set **Production branch = `main`**, Auto publishing **ON**; then Deploys → **Trigger deploy → Deploy latest branch commit** (`20689d1`). Verify: `fsib.netlify.app/service-worker.js` must show `fsib-branch-marketing-v13`. If the deploy is skipped again with *"credit usage exceeded"*, fix billing first (Team → Billing/Usage) — that is a user action; nothing was purchased/changed from here.

## 11. "Same page on fsib.netlify.app?" — checked 2026-12-18 ~14:15 UTC

**No — not the same build (but the same data):**
- `fsib.netlify.app` serves the **older build** (service worker cache `v12`): old dashboard ("Deposit Collection", "PeriodDeposit", "By Account Type", "Highlights").
- `ajfrinch-ctrl.github.io/fsib/` serves **current `main`** (`v13`): new dashboard ("Latest Day / This Week / This Month / Last 30 Days / This Month Mix / 7-Day Flow").
- Both render the **identical cloud numbers** (week ৳1,12,35,362 · month ৳2,98,15,482 · 30d ৳5,05,18,188 · best day 17 Dec ৳56,03,121), because both read the same Netlify Blobs state via `/api/sync` (Pages cross-origin, Netlify same-origin). Data is shared and intact; only the deployed **shell** on Netlify is stale, because Netlify has not built `main@15ab57e` (see §৩/§৬). Once the Netlify-side blocker is fixed and `main` deploys, both URLs will show the same new page.
