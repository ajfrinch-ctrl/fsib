# FSIB Branch Marketing Report

Offline-first **real-time** daily branch marketing report PWA for First Security
Islami Bank PLC, Tantar Branch. The app shell is a single no-build `index.html`;
cloud state lives in **Netlify Blobs** behind two same-origin endpoints:
`/api/sync` for the document and `/api/live` for the change signal.

There is no credential in the page. The blob key stays on the server, so
view-source reveals nothing to sync against — this replaced a JSONBin access key
that used to ship inline in `index.html`.

## Real-time sync

Two devices now converge in about a second, with nobody tapping **Sync**:

- **Download** — one request is parked on `GET /api/live?version=<ours>&wait=20`
  (long-poll). The server holds it and answers the instant another device saves.
  It carries no data, only "the cloud moved", so the device then pulls
  `/api/sync` and merges. A quiet channel costs one `304` with an empty body per
  hold, and backs off while the app sits idle.
- **Upload** — an edit saves to IndexedDB/localStorage first, then uploads by
  itself ~1.5 s after the last keystroke. Every time: there is no daily gate,
  no budget, and no Auto-sync switch. Every change goes up on its own.
- **Offline** — nothing changes: edits queue locally, the parked request is
  dropped, and the queue flushes the moment the device is back online.

- **What a phone cannot know, the server tells it** — every `/api/live` answer
  (the 304 included) carries `X-Live-Max-Wait-Ms`: the longest hold this
  deployment will really honour. A hold that outlives the platform's function
  timeout is *killed*, and a killed hold reaches the browser as a gateway error,
  not as "the cloud is quiet" — so the app used to treat it as a broken channel
  and back off for up to two minutes. Now the app parks for exactly the
  advertised ceiling and grows the hold again when a host proves it can.
- **Both signals are always armed** — a parked request waits on the in-process
  hub (instant, for a write this instance served) *and* on the shared blob
  poller. Netlify runs each invocation in its own instance, so the poller is the
  half that actually finds another device's write; a hub-only hold could only
  ever learn about it by timing out.
- **Safety net** — whenever no request is parked (an older deploy without
  `/api/live`, a gateway that cuts every hold, a tab that has just come back),
  the app looks for changes on a timer instead, and it flushes the pending edit
  the moment the tab is hidden so the other phone sees it before the officer
  puts the phone away.

Long-poll rather than SSE/WebSocket because a Netlify Function is stateless and
capped at 60 s: a held GET works on every host this repo deploys to, with no
reconnect choreography and no sticky session. The live channel is always on.
Settings has no editable cloud-endpoint or Auto-sync settings and no switch that
can turn uploads off. A deploy without `/api/live` is
detected once (404/405) and never retried — downloads then arrive on startup,
the safety net and manual refresh while edits still upload by themselves.

The header shows the truth about the channel: `LIVE` (parked and watching),
`UPDATING` (pulling), `RETRY` (backing off), `NO LIVE` (server has no endpoint)
or `LIVE OFF`. The redesigned Settings menu keeps **Sync Status** and **Copy
Share Link** under Cloud & Sharing; the sync dialog also allows an explicit
manual **Sync Now** or **Refresh**. A green border along the bottom of the top
bar means this device is online and synced.

## Dashboard

The redesigned dashboard has four selectable cards: **Latest Day**, **This Week**, **This Month**, and **Last 30 Days**. Each shows the official Total Deposit in exact Taka and lakh, places visited, and accounts opened. Selecting a card updates the channel Mix, the deposit Flow chart, and the separate A/C Opening flow.

| Period | Accounts | A/C Deposit | Deposit |
| --- | --- | --- | --- |
| Latest Day | accounts in the latest saved day | their initial deposits | that day's deposit |
| This week | accounts in the branch week | their initial deposits | deposit in the branch week |
| This month | accounts this calendar month | their initial deposits | deposit this calendar month |
| Last 30 days | accounts in the rolling 30 days | their initial deposits | deposit in the rolling 30 days |

"Deposit" here is the official **Total Deposit**: own-branch and other-branch
cash, clearing/BFTN, RTGS, NPSB, the legacy agent outlet amount, and the
Katherpul and Mogra agent amounts. Account opening (initial deposit) money is
tracked separately in the selected card's A/C Dep and A/C Opening flow; it is
never added to Total Deposit. The entry form, dashboard, WhatsApp text and
report PDFs use the same official total; WhatsApp writes it in lakh, while the
PDF keeps the exact Taka figure.

"This week" follows `weeklyStart`/`weeklyEnd` (Sunday–Thursday by default), the
same window History groups by and the weekly report is filed against, so the
card and the report cannot disagree. A period with no entry shows `0`, never a
blank figure. The monthly target remains a goal indicator on the dashboard.

## Reports

The Statement and New Accounts views share the period tabs, Daily/Weekly/Monthly
controls and previous/next period picker. The Statement hero shows the period,
official deposit, lakh equivalent, recorded days/visits and monthly target
progress where applicable. Its donut, legend and Deposit by Method and New
Accounts by Type panels keep the breakdown visible without the old long page of
open cards.

The New Accounts hero shows A/C deposit, account count and days logged. Its
grouped rows show the account category, how many accounts were opened and the
initial deposit; retired account numbers are not displayed. Both views provide
PDF preview/download controls, and closing the preview does not write a file.

## WhatsApp share

One message goes out — **Current Daily Report**, the editable treasury template
itself. It carries `Total Places Visited: {{visits}}` and
`Total Deposit: {{depositLac}}`, and the money it names is written in **lakh**
(`Total Deposit: 15.00 Lac`) because that is the unit the branch reads. The lakh
figure is truncated to two decimals, never rounded — Tk 30,79,541 goes out as
`Total Deposit: 30.79 Lac`. There is
no second, detailed block anymore: the **Detailed Daily Activity** section — its
preview, its `Copy Details` / `Send Details` buttons and the message builder
behind them — has been taken out of the share sheet entirely, so the day's
officers, visit rows and new-account rows stay on the device.

Accounts stay out of the note the same way. Neither the money they brought in
nor how many of them were opened is part of it, and the day's deposit is never
topped up with the account deposit. A template an older build stored, or one the
branch hand-edited, cannot put those lines back: `message()` drops every line
about accounts (`dropAccountLines`) before the fields are filled, and the old
default wording is brought forward to the current one wherever the template is
read (`currentTemplate()`) — from this device's own store, from the cloud or
from a phone that has not been opened in weeks — because a template is a shared
setting and arrives from all three. Settings lists the fields that remain —
`{{accounts}}` is no longer among them, and the box shows what will be sent.
Saving a day only saves it; WhatsApp is opened only when the branch chooses
**WhatsApp Share** and then **Send Summary**, never automatically after Save.

An account number is not collected at all. The entry form asks for an account
type, **how many accounts of that type were opened** (`No. of A/C`), and the
money they brought in, and those totals appear everywhere a number belongs
inside the app: the dashboard, the day cards, the statement PDF (each day's
Accounts cell, and the `TOTAL` row sums the counts beside the summed money) and
the New Account report. A row whose count
is left empty — every day saved by an older build — is one account. The
account *number* itself is never collected or displayed. Server normalization
and backup restore strip the retired `no` field (`RETIRED_ACCOUNT_FIELDS`), so
an older blob or backup cannot put it back into the cloud document.

## Backup & restore

**Backup JSON** includes records, trash and shared settings. **Restore Backup**
validates dates and amounts before changing anything, merges the newest records
and tombstones, and restores shared settings when the backup is newer. Device-only
PINs, retired sync switches and retired account numbers are not imported. An
invalid backup leaves the current data unchanged.

## API

`OPTIONS` on either endpoint is a 204 preflight, so a shell served from another
host (GitHub Pages) can use this cloud.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/sync` | Load the full state (`ETag` = cloud version) |
| `POST` | `/api/sync` | Save/update (creates version 1 on first write) |
| `PUT` | `/api/sync` | Save/update |
| `DELETE` | `/api/sync` | Clear cloud data |
| `GET` | `/api/live` | Long-poll: has the cloud moved since version N? |

```jsonc
// POST /api/sync
{
  "settings": { "branch": "Tantar Branch", "zone": "Cumilla" },
  "records": [{ "date": "2026-09-14", "cash": "2400000", "updated": "2026-09-14T09:00:00.000Z" }],
  "trash": [],
  "version": 16,     // the version you loaded
  "force": false     // true overwrites regardless of version
}
```

Writes are optimistic-concurrency: a body carrying a stale `version` gets **409**
with `{ error: "version-conflict", currentVersion, providedVersion }`. The server
owns the version increment — clients never choose it. Oversized states get
**413**, a non-JSON body **400**, an unknown verb **405**.

`GET /api/sync` also honours `If-None-Match`, so a device that is already up to
date downloads nothing at all.

### `/api/live`

`wait` is in **seconds** and is clamped server-side. Every answer carries
`X-Live-Max-Wait-Ms`: the effective ceiling, so a client can park for exactly
what the deployment will serve. `netlify/functions/live.ts` defaults to an 8 s
hold — under the 10 s function timeout a Netlify site has unless it has been
raised — and 2 s between blob polls; `FSIB_LIVE_MAX_WAIT_MS` and
`FSIB_LIVE_POLL_MS` override both. The Nitro route uses the same defaults.

| Request | Response |
| --- | --- |
| `?version=12&wait=20`, cloud is at 12 | held, then `304` with an empty body and `ETag: "12"` |
| `?version=12&wait=20`, cloud moved to 15 | `200 { ok, changed: true, version: 15, updatedAt, etag, waitedMs }` |
| `?version=-1` | `200 { ok, baseline: true, version }` — answered at once, never held |
| `?version=20`, cloud is at 3 | `200 { ok, changed: false, reset: true, version: 3 }` — the blob was cleared or an older backup restored |
| no `version` (or junk) | `400 { error: "version-required" }` |
| anything but `GET`/`HEAD` | `405 { error: "method-not-allowed" }` |

A client that gets `404`/`405` marks the channel unavailable and stops asking,
so an older deploy is left alone instead of being hammered; uploads keep
working either way.

Reads are public by design: a share link (`?view=1`) has to load the report
without a credential. Writes can be locked down — set `FSIB_WRITE_TOKEN` on the
site and `POST`/`PUT`/`DELETE` then need an `x-fsib-token` header with that
value; open the app once with `?token=…` to store the token on a phone. The
token is a device secret like the PIN, so it is never part of the synced state,
and a deployment that leaves the variable unset behaves exactly as before.
Without it, anyone who learns the URL can read the branch's figures and — until
this gate existed — could overwrite or delete them with one request.

The `pin` setting is device-only (`localStorage["bmr_v1_pin"]`) and is stripped
server-side, so a lost phone's PIN never reaches a blob every device can read.

Deleting asks for a **deletion PIN twice** — the first entry authorises, the
second confirms — so a pocket tap or a curious colleague cannot empty the
branch's report. The default is `11235`; Settings → PIN & Delete Lock shows it and
lets the branch change it. Like the app PIN it is a property of the device
(`settings.deletePin`), never uploaded, and it is checked before either
**Delete** on a day row or **Clear All Data** does anything. Clearing also
writes a tombstone for every cleared day now: queueing the delete without a
tombstone cleared the phone and let the next merge pull the same days straight
back out of the cloud — the report refilled itself a second after "All data
cleared".
Retired sync switches (`autoSync`, `realtime`) are stripped on every read and
write too. Sync is always real-time. Settings does not expose the retired
endpoint or Auto-sync settings, and an older blob cannot bring those switches
back.

## Two hosts: the shell and the cloud

The app shell is static, the cloud is not. Normally both live on the Netlify
deployment. But the branch's phones have the **GitHub Pages** link
(`ajfrinch-ctrl.github.io/fsib`) on their home screens, and GitHub Pages serves
files only — `/api/sync` there is a **404**, so each phone saved into its own
localStorage and no device ever saw another's entry. That is not a sync bug that
a retry can fix; there is nothing to retry against.

So the shell knows where its cloud is:

- `STATIC_HOST_API` in `index.html` maps a static host to the API origin
  (`ajfrinch-ctrl.github.io` → `https://fsib.netlify.app`). An install from
  Pages therefore syncs through the Netlify functions.
- A standalone static copy of the shell also falls back to
  `https://fsib.netlify.app` when its host has no same-origin `/api/*`. Uploading
  the HTML does **not** copy or migrate the database; the existing Netlify data
  stays in place. Upload the `public/` assets together for the full PWA, and allow
  the new origin in `FSIB_ALLOWED_ORIGINS` if that restriction is enabled.
- `?api=https://host` overrides the origin for a test or a new host, and is
  remembered in `localStorage["bmr_v1_apiOrigin"]`. The Sync Status dialog shows
  the connection state, last sync, pending changes and cloud version.
- Both endpoints answer CORS, preflight included (`OPTIONS` → 204), and expose
  the headers the app reads (`etag`, `x-live-max-wait-ms`). The default is
  `access-control-allow-origin: *` — this API has never carried a credential, so
  that is not a new exposure; set `FSIB_ALLOWED_ORIGINS` on the Netlify site to a
  comma-separated list to restrict it to the hosts you name.

The production Blobs adapter deliberately does **not** cache a Store at module
scope. Netlify gives each function invocation a short-lived credential; a warm
instance that reuses the first Store can fail later with `Failed to decode
token: Token expired`. `src/lib/netlify-blobs.ts` opens a fresh Store for every
operation in both `/api/sync` and `/api/live`, without changing the store name,
key, consistency, schema, or data. `tests/netlify-blobs.test.mjs` covers the
warm-invocation case and ensures token errors are not mistaken for empty data.

Data that a phone saved while it was running a Pages install with no cloud lives
in that device's localStorage under the Pages origin, so switching to the
Netlify link does not upload it: use **Settings → Backup JSON** in the old app
and **Restore Backup** in the new one (or keep using the Pages link, which now
syncs too).

## Layout

| Path | What it is |
| --- | --- |
| `AUDIT.md` | The security / correctness audit of this build, with what was fixed here and what is still recommended |
| `index.html` | The whole PWA: UI, local-first storage, sync client, real-time channel, dashboard, API-origin resolution |
| `src/lib/store.ts` | The `/api/sync` contract + blob-agnostic state logic (the only implementation) |
| `src/lib/live.ts` | The `/api/live` long-poll contract + the in-process wake-up hub |
| `src/lib/cloud-api.ts` | Typed browser client for both contracts |
| `src/lib/netlify-blobs.ts` | Fresh-per-operation Netlify Blobs adapter for warm functions |
| `netlify/functions/sync.ts` | Netlify Function routed to `/api/sync` — what this repo deploys |
| `netlify/functions/live.ts` | Netlify Function routed to `/api/live` |
| `server/routes/api/*.ts` | Nitro-style routes for the deployed fsib.netlify.app build; thin adapters over the same handlers |
| `dev-server.mjs` | Local static server + both endpoints on a JSON file, one hub so two tabs are instant |
| `build.mjs` | Copies the app shell into `public/` for deploy |

`index.html` is deliberately buildless, so it carries an inline mirror of
`src/lib/cloud-api.ts` (search for “Mirrors src/lib/cloud-api.ts” and “real-time
channel: /api/live long-poll”). Keep the two in step.

## Develop

```bash
npm install
npm run dev        # http://localhost:8080 — cloud state in .tmp/dev-state.json
npm test           # 116 tests: store/live/client sync, standalone static-host API fallback, warm Netlify Blobs token regression, backup validation/restore, CORS and offline e2e, PDF/report layout, PWA manifest/worker regression, WhatsApp templates, new deposit-field round trips, History windows, delete PIN, and save-without-popup
npm run typecheck  # tsc over src/ and netlify/
npm run build      # produce public/
```

Open `npm run dev` in two browser tabs: type in one and the other updates within
about a second. The dev server owns one hub, so a write through `/api/sync`
wakes every parked `/api/live` request in the process instead of waiting for a
poll tick.

```bash
PORT=9000 node dev-server.mjs      # another port
STATE_FILE=/tmp/x.json node dev-server.mjs   # a throwaway cloud (used by the e2e test)
rm .tmp/dev-state.json             # reset the cloud state
```

`npm test` boots the real `index.html` in jsdom and points its `fetch` at the
real handlers from `src/lib/store.ts` and `src/lib/live.ts`, so the app's
`syncNow()` and its live channel are tested against the same code Netlify runs —
including a lost-race 409 that must re-merge and retry, unlimited automatic
uploads with no daily gate, and a server with no `/api/live` whose edits still
upload by themselves. `tests/live-e2e.test.mjs` goes one step further: it
spawns `dev-server.mjs` on a free port and runs two devices against it over
real sockets. `tests/pdf-export.test.mjs` boots the app with every network call
failing and walks the statement and account-report flows — pick a period,
generate, check the preview, download — proving the PDFs are built and saved
by the browser alone. The retired visiting view is not exported. Both remaining
report views use the same landscape statement for a day, week or month. Only
dates with saved records get rows, while the heading retains the selected
period; missing amount cells stay blank. The preview and PDF share the structured
eight-column table, summary cards, dynamic pagination and `Generated` / `Page`
footer.

The landscape page is 842 × 595 pt. Its eight columns use the available width;
short, sparse statements use more of the page height, while long statements
continue with the table heading repeated. A title line that cannot fit is set
smaller rather than clipped. Text is written in WinAnsiEncoding, so the en dash
of a weekly range (`20 September 2026 – 24 September 2026`) and the middle dot
of a header survive into the file instead of becoming `?`; a base-14 font
cannot draw Bangla script, so Bangla digits are converted, `৳` becomes `Tk`,
and Bangla letters are the only characters that still fall back to `?`. WhatsApp
share text is separate and is not this table — the printed statement carries
exact Taka figures, while the note on the phone says the same day in lakh.

A test that reads the dashboard's *this month* strip pins the day instead of
dating its fixtures around the calendar: `bootApp({ ..., now: FIXTURE_DAY })`
and `bootOffline({ ..., now: FIXTURE_DAY })` hand the booted page a frozen
`Date` (`tests/clock.mjs`), so a fixture dated September is still in "this
month" in October. Only the page's clock is pinned — `setTimeout`, the waits and
the runner stay on real time, so a debounce still debounces.

## Deploy

`netlify.toml` builds with `npm run build` and publishes `public/`; both
functions are picked up from `netlify/functions/`.

A GitHub Pages deploy of the same branch is supported as a *shell only*: the
app runs there and talks to this API cross-origin (see above). Nothing about the
cloud runs on Pages, so a Pages URL alone can never sync.

`service-worker.js` is network-first for the app shell: a phone must never keep
running an old build (a cache-first shell is exactly how a device "works" while
silently missing every edit another device makes). The cache is the offline
fallback, `/api/` is never cached, and a new worker taking over an installed app
reloads it once so the phone starts on the build it just downloaded. Netlify Blobs needs no
provisioning — the store `fsib-app` / key `state` is created on first write.

Each parked `/api/live` request is one function invocation, so a device left
open all day costs roughly one invocation per `wait` window (default 20 s) while
it is in the foreground; hidden tabs and offline devices park nothing, and an
idle device backs off to one request every two minutes.

Blob reads are the other half of the bill, and they are shared: Netlify gives one
invocation no memory of the instance that served a write, so a parked request has
to look for the change itself — but every request parked on the same instance
joins **one** poller (`trackerFor` in `src/lib/live.ts`), which reads the blob at
most once per `LIVE_POLL_INTERVAL_MS` (750 ms) and stops the moment nobody is
waiting. Six devices on one instance cost one read per tick, not six. Where a
process *can* be notified — `dev-server.mjs`, the tests, a Nitro server — the hub
in `withLiveNotify` wakes the poller immediately instead of waiting for the tick.
