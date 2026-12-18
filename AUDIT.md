# অডিট রিপোর্ট — FSIB Branch Marketing Report

**তারিখ:** ৯ নভেম্বর ২০২৬
**স্কোপ:** `index.html` (পুরো PWA shell), `src/lib/store.ts`, `src/lib/live.ts`, `src/lib/cloud-api.ts`, `netlify/functions/*`, `server/routes/*`, `service-worker.js`, build/deploy config, tests
**পদ্ধতি:** সোর্স রিভিউ + ১০৪টি টেস্ট (`node --test`) + `tsc --noEmit` + বাস্তব PDF তৈরি করে MuPDF দিয়ে খোলা, টেক্সট এক্সট্রাক্ট, xref যাচাই ও পিক্সেল রেন্ডার + প্রোডাকশন হ্যান্ডলার (`createSyncHandler`) দিয়ে API আচরণ যাচাই

---

## এক নজরে

| তীব্রতা | সংখ্যা | কী নিয়ে |
| --- | --- | --- |
| **Critical** | 2 | লেখার এন্ডপয়েন্ট প্রমাণীকরণহীন; পুরো ডেটা পাবলিক রিডেবল |
| **High** | 4 | lost update (CAS নেই), রেট লিমিট নেই, PIN কার্যত সাজসজ্জা, পুরোনো রেকর্ডে থাকা ব্যক্তিগত তথ্য (mobile) পাবলিকভাবে পড়া যায় |
| **Medium** | 6 | সাপ্তাহিক উইন্ডো অসঙ্গতি, restore-এ settings/trash বাদ, security headers নেই, সংখ্যা ভুল হলে চুপচাপ 0, untrusted backup, deploy-এ zip |
| **Low** | 5 | ডুপ্লিকেট কনস্ট্যান্ট, object URL leak, README drift, dev-server path check, save-এর সঙ্গে সঙ্গে WhatsApp খোলা |

এই ব্র্যাঞ্চে **১২টি সমস্যা ঠিক করা হয়েছে** (নিচে `✔ fixed`), বাকিগুলো সুপারিশ হিসেবে রাখা হয়েছে — কারণ সেগুলো ডেটা-নীতির সিদ্ধান্ত (যেমন রিড পাবলিক রাখা হবে কি না) বা ডিপ্লয়ের প্ল্যাটফর্ম কনফিগ।

---

## ১. PDF আউটপুট (যে কারণে অডিট)

### ১.১ সব non-ASCII অক্ষর `?` হয়ে যাচ্ছিল — `✔ fixed`

**প্রমাণ (আগের বিল্ড):**

```
20 September 2026 ? 24 September 2026      ← সাপ্তাহিক রিপোর্টের শিরোনামে en dash
Zone: Cumilla | Team: Team-8 …              ← ব্রাঞ্চের নাম বাংলায় হলে ???? ??????
```

**কারণ:** `pdfEscape()` প্রতিটি `0x20–0x7E`-এর বাইরের অক্ষরকে অক্ষরে-অক্ষরে `?` করে দিত। ফলে

- সাপ্তাহিক রিপোর্টের `–` (en dash) → `?`
- `৳` (Taka sign) → `?`
- বাংলা ব্রাঞ্চ/জোনের নাম → `????`

**সমাধান:** ফন্টে `/Encoding /WinAnsiEncoding` দেওয়া হয়েছে এবং লেখা WinAnsi বাইট হিসেবে octal escape (`\226` = en dash) দিয়ে লেখা হয়। এখন:

- `20 September 2026 – 24 September 2026` ঠিকঠাক প্রিন্ট হয়
- `৳` → `Tk` (টাকার চিহ্নটি বোঝা যায়, প্রশ্নবোধক চিহ্ন নয়)
- বাংলা **সংখ্যা** (`০–৯`) → `0–9`
- শুধু বাংলা **অক্ষর**ই `?` হয় — কারণ base-14 ফন্টে বাংলা গ্লিফ নেই; Unicode বাংলা ফন্ট এমবেড না করলে এটি অসম্ভব। ফাইলটি এখনো সম্পূর্ণ অফলাইনে তৈরি হয়, কোনো লাইব্রেরি বা নেটওয়ার্ক ছাড়া।

### ১.২ দুই পাতার স্টেটমেন্টে পাতা নম্বর ও কলাম হেডার ছিল না — `✔ fixed`

আগে ৩১ দিনের মাস + প্রতিদিন একাধিক অ্যাকাউন্ট = ২–৩ পৃষ্ঠা, কিন্তু দ্বিতীয় পৃষ্ঠায় কলামের নাম (`Date Places Cash …`) পুনরাবৃত্তি হতো না এবং কোথাও `Page 1 of 2` থাকত না — আলাদা শিট হিসেবে ফাইল করা ছাড়া উপায় ছিল না। এখন:

- প্রতিটি continuation পৃষ্ঠার শুরুতে কলাম হেডার + রুল
- প্রতিটি পৃষ্ঠার footer-এ `Generated 09 Nov 2026, 13:18 · TANTAR BRANCH` এবং `Page 2 of 3`
- প্রিভিউ-ও একই footer দেখায়, তাই “যা দেখছেন তাই সেভ হচ্ছে” দাবিটি সত্য থাকে

### ১.৩ xref অফসেট অক্ষরে গোনা হচ্ছিল, বাইটে নয় — `✔ fixed` (নীরব বোমা)

`savePdf()` `pdf.length` দিয়ে xref অফসেট বানাত, কিন্তু `Blob()` স্ট্রিংকে UTF-8-এ এনকোড করে। যতক্ষণ প্রতিটি অক্ষর ASCII ছিল ততক্ষণ এটি মিলে যেত; একটি মাত্র non-ASCII বাইট ঢুকলেই প্রতিটি অফসেট সরে যেত এবং ফোনে ফাইলটি **“cannot open PDF”** দেখাত। এখন ফাইলটি `Uint8Array` হিসেবে লেখা হয় এবং `/Length` ও xref — দুটোই প্রকৃত বাইটে গোনা হয়। টেস্ট প্রতিটি অফসেট যাচাই করে (`xref offset i does not point at object i+1`)।

### ১.৪ শিরোনাম ব্লক মাঝে — `✔ fixed`

PDF-এ ছয়টি শিরোনাম লাইন (ব্যাংক, ব্রাঞ্চ, রিপোর্টের ধরন, পিরিয়ড, জোন, পিরিয়ড-টোটাল) আগে থেকেই পাতার মাঝে ছিল, কিন্তু **অ্যাপের প্রিভিউ স্ক্রিনে** সেগুলো বাঁ-ঘেঁষা monospace হিসেবে দেখাত — তাই ফাইলটা কেন্দ্রীভূত হলেও দেখতে ভুল লাগত। এখন প্রিভিউতে ছয় লাইনের আলাদা ব্লক (`text-align:center`), টেবিল বাঁ-ঘেঁষা ফিক্সড-উইডথ। concatenate করলে টেক্সট হুবহু আগের মতোই থাকে, তাই “প্রিভিউ = ফাইল” যাচাই অটুট।

### ১.৫ পুরো পাতা ব্যবহার — `✔ fixed`

তিনটি সমস্যা একসাথে ছিল, তিনটিই এখন ঠিক:

1. **ডানে ফাঁকা** — আট কলাম মিলে ১৬৮ ক্যারেক্টার-সেল; ৮pt-এ প্রতিটি ৪.৮pt, তাই গ্রিড বাঁ মার্জিন ১৬pt থেকে শুরু হয়ে ডান মার্জিন ৮২২.৪pt-এ শেষ হয়। (টেস্টে যাচাই: ৮১০pt-এর মধ্যে, ডান প্রান্তে ১৯.৬pt — বাঁ দিকের ১৬pt-এর সমান।)
2. **মাস শেষ হয়ে যেত প্রায়-খালি দ্বিতীয় পাতায়** — ৩০ দিনের মাস কয়েক লাইনে ৪৮-লাইন সীমা ছাড়ালেই ২ পাতা হতো। এখন লিডিং স্বয়ংক্রিয়ভাবে কমে (সর্বনিম্ন ৯.৬pt) পুরো মাস এক পাতায় বসে; সত্যিই লম্বা স্টেটমেন্টে তখনও দুই পাতা হয় ও কলাম-হেডার পুনরাবৃত্ত হয়।
3. **মাপ ভুল ছিল** — `pdfTextWidth()` Courier-এর জন্য Em-এর বদলে Helvetica-র টেবিল ব্যবহার করত (প্রতি অক্ষর ৪.৮pt-এর জায়গায় ~২.৬pt), তাই কলামের আসল প্রস্থ কখনো মাপা যেত না। এখন monospace ঠিকভাবে হিসাব হয়। এছাড়া খুব লম্বা শিরোনাম (যেমন লম্বা ব্র্যাঞ্চ নাম) আর কাগজের বাইরে যাবে না — ফন্ট একটু ছোট হয়ে মার্জিনে বসে।

### ১.৬ চেহারা — `✔ improved`

আগে খালি সাদা পাতায় শুধু monospace লাইন। এখন (লেখার একটি অক্ষরও না বদলে, শুধু নিচে আঁকা):

- কলাম হেডার ব্যান্ড, কলাম-বিভাজক রেখা, সারি-সারি হালকা zebra, `TOTAL` সারিতে হাইলাইট
- একটি দিনের অ্যাকাউন্ট কলাম কয়েক লাইনে wrap করে, পুরো সারিজুড়ে একই stripe থাকে
- নেভি শিরোনাম ব্লক, নীল অ্যাকসেন্ট বার আগের মতোই আছে

### ১.৭ যা ইচ্ছাকৃতভাবে বদলানো হয়নি

- **ল্যান্ডস্কেপ A4**: ৮টি কলাম (তারিখ, Places, Cash, Clr/BFTN, RTGS, NPSB, Agent, Accounts) পোর্ট্রেটে পড়ার মতো ফিট হয় না।
- **এক দিনের রিপোর্ট = এক সারি**: দৈনিক/সাপ্তাহিক স্টেটমেন্টে বড় ফাঁকা জায়গা থাকে, কারণ রিপোর্টটি সংজ্ঞা অনুযায়ী “প্রতি তারিখে এক সারি”। README-তে এটি pinned behaviour। চাইলে ভবিষ্যতে একটি সারসংক্ষেপ ব্লক (মেথড-ভিত্তিক ভাঙা, টার্গেট) যোগ করা যায় — সেটি আলাদা সিদ্ধান্ত, তাই এখানে করা হয়নি।

---

## ২. Critical

### ২.১ `/api/sync`-এর লেখা সম্পূর্ণ অপ্রমাণীকৃত — `✔ fixed (opt-in gate)`

`createSyncHandler()`-এ `POST`, `PUT`, **এবং `DELETE`** — তিনটিই কোনো ক্রেডেনশিয়াল ছাড়া কাজ করত। যে কেউ URL জানে সে:

```
curl -X DELETE https://<site>/api/sync          # পুরো ব্রাঞ্চ ডেটা মুছে দিতে পারে
curl -X POST … {"force":true, "records":[]}     # লোড না করেই ওভাররাইট
```

CORS `*` এখানে কোনো সুরক্ষা নয় — `curl` CORS মানে না; আর `GET` তো পাবলিকই।

**সমাধান:** `FSIB_WRITE_TOKEN` env সেট করলে `POST`/`PUT`/`DELETE`-এ `x-fsib-token` হেডার বাধ্যতামূলক (constant-time তুলনা, `401 write-token-required`)। রিড আগের মতোই পাবলিক, তাই শেয়ার লিংক (`?view=1`) ভাঙে না। অ্যাপ ফোনে টোকেন রাখে (`?token=…` একবার খুললেই) এবং সেটি **কখনো ক্লাউডে যায় না** — PIN-এর মতোই ডিভাইস-সিক্রেট। env সেট না করলে আচরণ হুবহু আগের মতো (ব্যাকওয়ার্ড কম্প্যাটিবল)।

**করণীয়:** Netlify-তে `FSIB_WRITE_TOKEN` সেট করুন, তারপর প্রতিটি ফোনে একবার `https://<site>/?token=<same>` খুলুন।

### ২.২ পুরো ডেটা পাবলিকভাবে পড়া যায় — সিদ্ধান্ত প্রয়োজন

`GET /api/sync` অনুমতিহীন; এটাই ডিজাইন (share link)। কিন্তু এর মানে ডেটায় থাকা সব কিছু — দৈনিক ডিপোজিট, টার্গেট, ম্যানেজারের নাম — URL জানলেই পড়া যায়। টোকেন যোগ করলে শেয়ার লিংক ভাঙবে, তাই এটি জোর করে বদলানো হয়নি। বিকল্প: (ক) রিডেও টোকেন (শেয়ার লিংকের জন্য আলাদা read-only token), অথবা (খ) পাবলিক ভিউয়ের জন্য একটি সারসংক্ষেপ-অনলি এন্ডপয়েন্ট। সিদ্ধান্ত আপনার।

---

## ৩. High

### ৩.১ Lost update: read-modify-write-এ CAS নেই

`POST` পথে সিকোয়েন্স হলো `adapter.get()` → `applyWrite(current, body)` → `adapter.set()`. দুই ডিভাইস একই সময়ে v5 পড়ে দুজনেই v6 লিখলে একজনের লেখা নিঃশব্দে হারায় — কেউ `409` পায় না, আর যে ডিভাইস হেরে গেল সে `lastCloudHash` নিজের কনটেন্ট হিসেবে সেভ করে queue খালি করে ফেলে; ফলে তার দিনটি ক্লাউডে ফিরে নাও আসতে পারে (লোকাল কপি থাকে, তাই ডেটা সম্পূর্ণ হারায় না, কিন্তু অন্য ফোন সেটি দেখে না)।

**সুপারিশ:** `@netlify/blobs` v11-এ `setJSON(..., { onlyIfMatch: etag })` আছে — `getWithMetadata()` দিয়ে etag নিয়ে conditional write করুন, ব্যর্থ হলে `409` ফেরত দিন। এতে ক্লায়েন্টের বিদ্যমান re-merge + retry পথটি কাজে লাগবে।

### ৩.২ রেট লিমিট / খরচ নিয়ন্ত্রণ নেই

`/api/live` প্রতিটি hold = একটি function invocation + বারবার blob read; `/api/sync` প্রতিটি GET = একটি invocation। কোনো সীমা নেই, তাই কেউ লুপে হাজারো hold খুলে বিল বাড়াতে পারে (DoS-ই যথেষ্ট, ডেটা চুরির দরকার নেই)। **সুপারিশ:** Netlify rate limiting / WAF, অথবা টোকেন-গেটেড লাইভ চ্যানেল।

### ৩.৩ PIN কার্যত সাজসজ্জা (ডিলিট PIN আলাদা)

ডিলিটের জন্য এখন আলাদা **দুই-ধাপ PIN** আছে (ডিফল্ট `11235`, ডিভাইস-only) — এটি ভুলবশত/কৌতূহলবশত মোছা আটকায়। কিন্তু অ্যাপ-লক PIN (`getPin()`) এখনো দুর্বল: প্লেইনটেক্সট localStorage, সরাসরি তুলনা, কোনো ব্রুট-ফোর্স থ্রটল নেই (৪ ডিজিট = ১০,০০০ চেষ্টা), `autoLock` ডিফল্ট `0` তাই অ্যাপ কখনো নিজে লক হয় না, লঞ্চে লক হয় না, এবং লক শুধু একটি modal ওভারলে — ডেটা IndexedDB/localStorage-এ প্লেইন টেক্সটে পড়া যায় (ডেটা চুরির বিরুদ্ধে এটি কোনো সুরক্ষা নয়, শুধু কৌতূহলী চোখের বিরুদ্ধে)। **সুপারিশ:** লঞ্চে PIN, PBKDF2/WebCrypto হ্যাশ, ভুল চেষ্টায় বাড়তে থাকা delay, এবং PIN সেট থাকলে `?view=1` ছাড়া অ্যাপ না খোলা।

### ৩.৪ পুরোনো রেকর্ডে থাকা ব্যক্তিগত তথ্য (মোবাইল নম্বর) পাবলিক

অ্যাপ এখন visits/officers সংগ্রহ করে না, কিন্তু পুরোনো ব্লব/রেকর্ডে `visits[].mobile`, `address`, `officer` এখনো আছে; `src/lib/store.ts`-এর `normalizeRecords()` সেগুলো রেখে দেয় এবং `GET /api/sync` পাবলিক — অর্থাৎ গ্রাহক/কর্মকর্তার ফোন নম্বর যে কেউ পড়তে পারে। **সুপারিশ:** `RETIRED_ACCOUNT_FIELDS`-এর মতো `visits`/`officers` কে retired field হিসেবে read/write-এ বাদ দেওয়া (অ্যাপ আর ব্যবহারই করে না), অথবা একবার মাইগ্রেশন চালিয়ে মুছে ফেলা।

---

## ৪. Medium

### ৪.১ সাপ্তাহিক উইন্ডো তিন জায়গায় তিন রকম — `✔ fixed`

`settings.weeklyStart/weeklyEnd` সেটিং, কিন্তু:

| জায়গা | আগে কী করত |
| --- | --- |
| Dashboard “This week” | সেটিং মানত (ঠিক) |
| History গ্রুপিং | `weeklyStart` মানত, কিন্তু **span সবসময় ৫ দিন** |
| সাপ্তাহিক স্টেটমেন্ট PDF | **রবিবার থেকে ৫ দিন** hard-coded |

ফলে সোমবার–শুক্রবার সপ্তাহ সেট করলে Dashboard এক কথা, PDF আরেক কথা বলত। এখন সবাই একটিই ফাংশন `weekRange()` ব্যবহার করে (wrap-around সহ, যেমন শুক্র→বৃহ)। নতুন টেস্ট: “the weekly statement, the dashboard and History agree on the branch's week”।

### ৪.২ Restore Backup-এ settings ও trash ফিরে আসে না — `✔ fixed`

`backup()` ফাইলে `{records, trash, settings}` লেখে, কিন্তু `restore()` শুধু `records` নেয় (এবং শুধু নতুন তারিখ যোগ করে)। নতুন ফোনে restore করলে টেমপ্লেট, টার্গেট, ম্যানেজারের নাম, Weekly window — সব ডিফল্টে থেকে যায়, ব্যবহারকারী কিছু বোঝে না। **সমাধান:** restore এখন records + trash merge করে এবং newer shared settings restore করে। device-only PIN, retired sync switches ও retired account numbers import হয় না; confirm dialog-এ merge behaviour স্পষ্ট।

### ৪.৩ Security headers নেই

`_headers` শুধু `assetlinks.json`-এর জন্য। `index.html`-এ inline script/style থাকায় CSP সহজ নয়, তবে অন্তত `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options/frame-ancestors`, আর Netlify-তে HSTS যোগ করা উচিত।

### ৪.৪ ভুল সংখ্যা চুপচাপ ০ হয়ে সেভ হয় — `✔ fixed`

ইনপুট ফিল্টার শুধু `[^0-9.]` সরায়; `1..5` বা `12.3.4` লিখলে `num()` → `NaN` → `0`. ব্যবহারকারী টাকা লিখেছেন ভেবে সেভ করেন, রিপোর্টে ০ দেখায়। **সমাধান:** save-এর আগে সব amount field ও account amount validate করা হয়; `1..5`-এর মতো invalid input zero হয়ে save হয় না এবং ব্যবহারকারী error message পায়।

### ৪.৫ Restore/backup-এ স্কিমা ভ্যালিডেশন নেই — `✔ fixed`

`restore()` যেকোনো JSON-এর `records` অ্যারে ঢুকিয়ে দেয়; ভুল তারিখ (`"2026-13-99"`) sort/report ভাঙতে পারে। সার্ভারে `normalizeRecords()` আছে, ক্লায়েন্টে নেই। **সমাধান:** client-side backup validation date, amount, array shape ও account rows যাচাই করে; invalid file current data unchanged রাখে এবং retired account `no` stripped হয়।

### ৪.৬ “Clear All Data”-এর পর ডেটা ক্লাউড থেকে ফিরে আসত — `✔ fixed`

বাল্ক ক্লিয়ার শুধু সিঙ্ক-কিউতে DELETE লিখত, কিন্তু `trash`-এ **tombstone** লিখত না। ফলে লোকাল রেকর্ড মুছে গেলেও পরের merge-এ ক্লাউডের সারিগুলো কোনো “মৃত” চিহ্ন ছাড়াই ফিরে আসত — “All data cleared” বলার এক সেকেন্ড পর রিপোর্ট আবার ভরে যেত। এখন প্রতিটি মোছা দিনের জন্য tombstone লেখা হয় (একক দিন মোছার মতোই), এবং একটি টেস্ট merge-এর পরেও সারি ফিরে না আসা যাচাই করে।

### ৪.৭ ডিলিটের জন্য দুই-ধাপ PIN — `✔ fixed (ফোনের UI-তে)`

দিন মোছা বা “Clear All Data” এখন **একই PIN দুইবার** চায় (ডিফল্ট `11235`, Settings → App security-তে বদলানো যায়, ডিভাইস-only তাই ক্লাউডে ওঠে না)। প্রথম PIN অনুমতি, দ্বিতীয়টি নিশ্চিতকরণ; ভুল/বাতিল হলে কিছুই মোছে না। এটি **ফোনে** ভুলবশত বা কৌতূহলবশত মোছা আটকায় — তবে সার্ভার API এখনো টোকেন ছাড়া খোলা (২.১), তাই কারো কাছে URL ও কৌশল থাকলে সরাসরি curl দিয়ে মোছা এখনো সম্ভব; সেটি বন্ধ করতে `FSIB_WRITE_TOKEN` লাগবে।

### ৪.৮ Deploy-এ `fsib-fix.zip` যাচ্ছিল — `✔ fixed`

`build.mjs` denylist-ভিত্তিক, তাই রিপোতে থাকা `fsib-fix.zip` `public/`-এ কপি হয়ে সাইটে প্রকাশ হচ্ছিল। এখন `AUDIT.md` (এই ফাইলটি) এবং `fsib-fix.zip` — দুটোই deploy থেকে বাদ।

---

## ৫. Low — resolved

1. **ডুপ্লিকেট কনস্ট্যান্ট:** `✔ fixed` — `RETIRED_SYNC_SETTING_KEYS` এখন শুধু `SYNC_CONFIG`-তে সংজ্ঞায়িত।
2. **Object URL leak:** `✔ fixed` — `backup()` download-এর পর object URL revoke করে।
3. **README drift:** `✔ fixed` — README-এ বর্তমান test count 115।
4. **Dev-server path check:** `✔ fixed` — `path.resolve` + `path.relative` দিয়ে root-এর বাইরে traversal blocked।
5. **Save করলেই WhatsApp খোলে:** `✔ fixed` — save automatic share খোলে না; explicit “Send Summary” remaining.

---

## ৬. যা যাচাই করা হয়েছে

```
npm test          → # tests 115  # pass 115  # fail 0
npm run typecheck → tsc --noEmit, কোনো এরর নেই
npm run build     → 9 entries published (AUDIT.md / fsib-fix.zip নেই)
```

PDF যাচাই (MuPDF):

- মাসিক (৩ দিনের ডেটা) — ১ পৃষ্ঠা, টেক্সট এক্সট্রাক্ট ঠিক, `MediaBox [0 0 842 595]`
- ৩০ দিন × ৪ অ্যাকাউন্ট (wrap) — ৩ পৃষ্ঠা, প্রতিটি পৃষ্ঠায় কলাম হেডার, `Page 1/2/3 of 3`, footer, zebra
- সাপ্তাহিক — `20 September 2026 – 24 September 2026` (en dash ঠিক, `?` নেই)
- প্রতিটি অবজেক্টে xref অফসেট বাইট-সঠিক, ফাইল যেকোনো ভিউয়ারে খোলে
- প্রিভিউ ↔ ফাইল টেক্সট তুলনা টেস্ট পাস (footer বাদে, কারণ footer আলাদা furniture)

---

## ৭. পরিবর্তিত ফাইল

| ফাইল | কী বদলেছে |
| --- | --- |
| `index.html` | PDF writer (WinAnsi, বাইট-সঠিক, footer, continuation header, table chrome), `weekRange()` একক সংজ্ঞা, `writeToken()`, দুই-ধাপ delete PIN, clear-all tombstone |
| `src/lib/store.ts` | `FSIB_WRITE_TOKEN` গেট, `x-fsib-token` CORS হেডার |
| `build.mjs` | `AUDIT.md` ও `fsib-fix.zip` deploy থেকে বাদ |
| `README.md` | টোকেন, PDF আউটপুট, টেস্ট সংখ্যা |
| `tests/*` | ১১টি নতুন টেস্ট (PDF এনকোডিং, xref, মাল্টি-পেজ, সাপ্তাহিক উইন্ডো, টোকেন গেট ও ক্লায়েন্ট হেডার) |

---

## ৮. পরবর্তী করণীয় (অগ্রাধিকার ক্রমে)

1. **`FSIB_WRITE_TOKEN` সেট করুন** এবং প্রতিটি ফোনে একবার `?token=…` খুলুন — এতে যে কেউ ডেটা মুছতে পারার ঝুঁকি বন্ধ হয়।
2. **Conditional write (CAS)** — `onlyIfMatch` দিয়ে lost update বন্ধ।
3. **রিড-প্রাইভেসি সিদ্ধান্ত** — পাবলিক শেয়ার লিংক রাখবেন কি না; রাখলে পুরোনো `visits`-এর ফোন নম্বর বাদ দেওয়া।
4. **PIN শক্ত করা** (লঞ্চ-লক, হ্যাশ, থ্রটল)।
5. **Restore**-এ settings ও trash আনা + ক্লায়েন্ট-সাইড ভ্যালিডেশন — `✔ fixed` (section ৪.২ ও ৪.৫)।
6. **Security headers / CSP** এবং রেট লিমিট।

---

## ৯. ১৮ ডিসেম্বর ২০২৬ follow-up — current branch

- স্থানীয় যাচাই: `npm test` → **115/115 passed**, `npm run typecheck` → clean,
  `npm run build` → 9 entries (`AUDIT.md` ও `fsib-fix.zip` বাদ)।
- Netlify configuration, `/api/sync` ও `/api/live`, API-origin mapping এবং
  `fsib-app` / `state` blob path অপরিবর্তিত। Existing records, trash ও settings
  preserve করা হয়েছে; কোনো cloud write, migration বা production deploy করা হয়নি।
- Warm Netlify function-এর expired Blobs token (`GET 500`, `Failed to decode
  token`) fix: `src/lib/netlify-blobs.ts` প্রতি operation-এ fresh store খোলে;
  Netlify Functions ও Nitro routes উভয়ই এটি ব্যবহার করে। Store name, key,
  consistency, schema ও existing data অপরিবর্তিত। Regression test-এ fresh
  invocation context ও token-error propagation যাচাই করা হয়েছে; production
  deploy ও live verification এখনও pending।
- অন্য static host-এ uploaded standalone `index.html` existing Netlify API-তে
  fallback করবে; আলাদা database বা Supabase migration তৈরি করা হয়নি।
- WhatsApp-এ documented lakh-only template behaviour restore করা হয়েছে এবং
  save-এর সঙ্গে automatic WhatsApp popup বন্ধ করা হয়েছে; “Send Summary”
  user-initiated থাকবে।
- `cashOther`, `agentKatherpul` ও `agentMogra` client form, totals, PDF, sync
  hash এবং server whitelist-এ preserve করা হয়েছে। `teamMembers` typed cloud
  client-এর shared settings-এও যুক্ত হয়েছে।
- উপরের অবশিষ্ট security/privacy/CAS/rate-limit recommendations-এর জন্য আলাদা
  data-policy ও cloud-configuration সিদ্ধান্ত দরকার; সেগুলো এই follow-up-এ পরিবর্তন করা হয়নি।
