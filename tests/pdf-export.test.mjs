/* Offline PDF export: boot the real index.html in jsdom with every fetch
   failing — the device is in airplane mode — and prove that the statement and
   account report views still assemble and save their PDFs entirely in the browser. The bytes
   are built by the app's own savePdf(); the test captures the Blob and the
   save anchor instead of the file system. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM, VirtualConsole } from "jsdom";
import { pinClock, FIXTURE_DAY } from "./clock.mjs";

const HTML = readFileSync(new URL("../index.html", import.meta.url), "utf8");

/* Every booted app arms live-channel backoff timers; closing the windows lets
   `node --test` exit instead of waiting on a device that keeps retrying. */
const bootedWindows = [];
after(() => {
  for (const window of bootedWindows) {
    try {
      window.close();
    } catch {
      /* already gone */
    }
  }
});

const day = (date, cash) => ({
  date,
  places: "4",
  cash,
  clearing: "",
  rtgs: "",
  npsb: "",
  agent: "",
  officers: [{ name: "Harun Or Rashid", designation: "Assistant Vice President" }],
  visits: [{ officer: "Harun Or Rashid", type: "School", name: "Tantar High", address: "Tantar", mobile: "01711111111" }],
  /* `no` is what an older build used to store; the number is not collected
     or shown anymore, and a row that still has one must be unaffected. */
  accounts: [{ category: "Savings", no: "1001", amount: "20000" }],
  created: date + "T09:00:00.000Z",
  updated: date + "T09:00:00.000Z"
});

function bootOffline({ records = [], now = null, settings = null } = {}) {
  const downloads = [];
  const blobs = [];
  let fetches = 0;

  const vc = new VirtualConsole();
  vc.on("jsdomError", () => {
    /* offline boot noise (failed live watch, failed auto-upload) is the point */
  });
  vc.on("error", () => {});

  const dom = new JSDOM(HTML, {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    url: "https://fsib.netlify.app/",
    virtualConsole: vc,
    beforeParse(window) {
      if (now) pinClock(window, now);
      window.matchMedia = () => ({
        media: "", matches: false, onchange: null,
        addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false
      });
      Object.defineProperty(window, "crypto", {
        configurable: true,
        value: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; } }
      });
      window.navigator.serviceWorker = { register: () => Promise.resolve({}), ready: new Promise(() => {}), controller: null, addEventListener() {} };
      window.confirm = () => true;
      window.alert = () => {};
      window.prompt = () => null;

      if (records.length) window.localStorage.setItem("bmr_v1_records", JSON.stringify(records));
      window.localStorage.setItem(
        "bmr_v1_settings",
        JSON.stringify(Object.assign(
          { branch: "Tantar Branch", zone: "Cumilla", team: "Team-8", totalBranch: 21, target: 5000000 },
          settings || {}
        ))
      );

      /* Airplane mode: every network call fails. */
      window.fetch = async () => {
        fetches++;
        throw new TypeError("Failed to fetch");
      };

      /* Capture what would have been saved to disk. */
      window.Blob = class {
        constructor(parts, opts) {
          this.parts = parts;
          this.type = (opts && opts.type) || "";
          this.size = parts.reduce((total, part) => total + (typeof part === "string" ? part.length : (part?.byteLength || part?.length || 0)), 0);
          blobs.push(this);
        }
      };
      window.URL.createObjectURL = () => "blob:fake/" + blobs.length;
      window.URL.revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = function () {
        downloads.push({ href: this.href, download: this.download });
      };
    }
  });

  bootedWindows.push(dom.window);
  return {
    window: dom.window,
    downloads,
    blobs,
    fetchCount: () => fetches
  };
}

/* savePdf now hands the OS a Uint8Array (byte offsets in the xref must match
   the octets), so decode the captured parts as latin1 — every byte of a
   statement is < 0x100. */
const pdfText = (blob) =>
  blob.parts.map((part) => (typeof part === "string" ? part : Buffer.from(part).toString("latin1"))).join("");

/* The single-file build injects its PWA manifest as a Blob at boot, so the
   saved PDF is the newest PDF Blob the test sees, not necessarily blobs[0]. */
const pdfBlob = (blobs) =>
  [...blobs].reverse().find((b) => b && b.type === "application/pdf") || blobs[blobs.length - 1];

/* The statement table as the file carries it. The page footer ("Generated …" /
   "Page 1 of 2") is furniture, drawn apart from the report lines, so it is not
   part of the preview↔PDF comparison. */
const statementText = (pdf) =>
  [...pdf.matchAll(/\((.*?)\) Tj/g)]
    .map((m) => m[1])
    .filter((t) => t.trim() && !/^Generated /.test(t) && !/^Page \d+ of \d+$/.test(t))
    .join("\n");

test("PDF export works with the network completely down", async () => {
  const { window, downloads, blobs, fetchCount } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  // let start-up try (and fail) to reach the cloud first
  await new Promise((r) => setTimeout(r, 250));
  window.renderReports("monthly", "2026-09-01");

  const before = fetchCount();
  window.document.querySelector("#downloadPDF").click();          // generate the preview
  window.document.querySelector("#pdfDownloadBtn").click();       // save it from the preview
  assert.equal(fetchCount(), before, "saving a PDF must not touch the network");

  assert.equal(downloads.length, 1);
  assert.match(downloads[0].download, /^BranchMarketingReport_Monthly_Report_September_2026\.pdf$/);
  const pdf = pdfText(pdfBlob(blobs));
  assert.ok(pdf.startsWith("%PDF-1.4"), "a real PDF header");
  assert.ok(pdf.trimEnd().endsWith("%%EOF"), "a complete PDF file");
  assert.equal(pdfBlob(blobs).type, "application/pdf");
});

function statementCells(line, cols) {
  let i = 0;
  return cols.map((c, idx) => {
    const text = line.slice(i, i + c.width);
    i += c.width + (idx < cols.length - 1 ? 1 : 0);
    return text;
  });
}

test("the monthly statement PDF is a date table with blank columns", async () => {
  const { window, downloads, blobs } = bootOffline({
    records: [day("2026-09-21", "1250000"), day("2026-09-23", "880000")]
  });
  await new Promise((r) => setTimeout(r, 250));
  const doc = window.document;
  window.renderReports("monthly", "2026-09-01");
  doc.querySelector("#downloadPDF").click();
  assert.equal(doc.querySelector("#pdfPreviewTitle").textContent, "Monthly Statement");
  const previewText = doc.querySelector(".pdfpage.pdf-new").textContent;
  doc.querySelector("#pdfDownloadBtn").click();

  const pdf = pdfText(pdfBlob(blobs));
  assert.match(pdf, /MONTHLY STATEMENT/);
  assert.match(pdf, /TANTAR BRANCH/);
  assert.match(pdf, /September 2026/);
  assert.match(pdf, /21,30,000/);
  assert.match(pdf, /MediaBox \[0 0 842 595\]/);
  assert.match(pdf, /BaseFont \/Helvetica/);
  assert.match(previewText, /TOTAL DEPOSIT/);
  assert.match(previewText, /21,30,000/);
  assert.doesNotMatch(pdf, /DAILY RECORDS/);
  assert.doesNotMatch(pdf, /21 September 2026 \| Deposit/);
  assert.equal(downloads.length, 1);

  const cols = window.statementColumns();
  const lines = window.statementLines("2026-09-01");
  const dateRows = lines.filter((l) => /^\d\d [A-Z][a-z]{2} /.test(l));
  assert.deepEqual(Array.from(dateRows, (l) => l.slice(0, 6).trim()), ["21 Sep", "23 Sep"],
    "only dates with saved records appear in the monthly statement");
  assert.equal(lines.some((l) => l.startsWith("01 Sep")), false,
    "a date without a saved record is omitted instead of printed as an empty row");

  const row21 = lines.find((l) => l.startsWith("21 Sep"));
  const cells21 = statementCells(row21, cols);
  assert.equal(cells21[0].trim(), "21 Sep");
  assert.equal(cells21[1].trim(), "4");
  assert.equal(cells21[2].trim(), "12,50,000");
  assert.equal(cells21[3].trim(), "", "clearing column stays blank when there is no clearing entry");
  assert.equal(cells21[4].trim(), "");
  assert.equal(cells21[5].trim(), "");
  assert.equal(cells21[6].trim(), "");
  const body = lines.join("\n");
  assert.doesNotMatch(body, /Harun Or Rashid/, "agent visits no longer appear in the statement");
  assert.doesNotMatch(body, /School/);
  assert.doesNotMatch(body, /Tantar High/);
  assert.doesNotMatch(body, /01711111111/);
  assert.match(body, /Savings 20,000/);
  assert.doesNotMatch(body, /1001/, "an account number is not printed anywhere");
  const total = lines.find((l) => l.startsWith("TOTAL"));
  const totalCells = statementCells(total, cols);
  assert.equal(totalCells[2].trim(), "21,30,000");
  assert.equal(totalCells[3].trim(), "");
  assert.equal(totalCells[7].trim(), "2 a/c", "the TOTAL row adds the accounts opened, the way it adds the money");

  const feb2024 = window.monthDates("2024-02-01");
  assert.equal(feb2024.length, 29);
  assert.equal(feb2024[28], "2024-02-29");
  const feb2026 = window.monthDates("2026-02-01");
  assert.equal(feb2026.length, 28);
  assert.equal(feb2026[27], "2026-02-28");

  assert.match(previewText, /21 Sep/);
  assert.match(previewText, /23 Sep/);
  assert.match(previewText, /Savings 20,000/);
  assert.match(pdf, /Savings 20,000/);
});

test("a partial day leaves the missing statement columns empty", async () => {
  const sparse = {
    date: "2026-09-02",
    places: "",
    cash: "5000",
    clearing: "0",
    rtgs: "",
    npsb: "",
    agent: "",
    officers: [],
    visits: [{ officer: "", type: "School", name: "", address: "", mobile: "" }],
    accounts: [{ category: "Savings", no: "", amount: "" }],
    created: "2026-09-02T09:00:00.000Z",
    updated: "2026-09-02T09:00:00.000Z"
  };
  const { window } = bootOffline({ records: [sparse] });
  await new Promise((r) => setTimeout(r, 250));
  const cols = window.statementColumns();
  const lines = window.statementLines("2026-09-01");
  const row = lines.find((l) => l.startsWith("02 Sep"));
  const cells = statementCells(row, cols);
  assert.equal(cells[1].trim(), "", "blank places stay blank");
  assert.equal(cells[2].trim(), "5,000");
  assert.equal(cells[3].trim(), "", "a zero clearing entry is an empty column");
  assert.equal(cells[4].trim(), "");
  assert.equal(cells[5].trim(), "");
  assert.equal(cells[6].trim(), "");
  assert.equal(cells[7].trim(), "", "an account row with no number and no amount stays blank");
  assert.equal(lines.some((l) => l.startsWith("03 Sep")), false,
    "a date without a saved record is omitted from the statement");
});

test("redesigned deposit fields stay in the form, totals and statement hash", async () => {
  const rec = {
    ...day("2026-09-21", "1250000"),
    cashOther: "15000",
    agentKatherpul: "6000",
    agentMogra: "7000"
  };
  const { window } = bootOffline({ records: [rec], now: FIXTURE_DAY });
  await new Promise((r) => setTimeout(r, 250));

  assert.equal(window.eval("total(" + JSON.stringify(rec) + ")"), 1278000);
  const before = window.eval("computeLocalHash()");
  window.eval("records[0].cashOther='16000'");
  assert.notEqual(window.eval("computeLocalHash()"), before, "a new deposit field is part of sync change detection");
  window.eval("records[0].cashOther='15000'");

  window.renderEntry(rec);
  const doc = window.document;
  assert.equal(doc.querySelector("#cashOther").value, "15000");
  assert.equal(doc.querySelector("#agentKatherpul").value, "6000");
  assert.equal(doc.querySelector("#agentMogra").value, "7000");
  const form = window.currentForm();
  assert.equal(form.cashOther, "15000");
  assert.equal(form.agentKatherpul, "6000");
  assert.equal(form.agentMogra, "7000");

  const cols = window.statementColumns();
  const lines = window.statementLines("2026-09-21", "daily");
  const row = statementCells(lines.find((l) => /^21 Sep\s/.test(l)), cols);
  assert.equal(row[2].trim(), "12,65,000", "other-branch cash joins the cash column");
  assert.equal(row[6].trim(), "13,000", "both agent fields join the agent column");
  assert.match(lines.join("\n"), /Total Deposit: Tk 12,78,000/);
});

test("the account report exports offline too", async () => {
  const { window, downloads, blobs, fetchCount } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  await new Promise((r) => setTimeout(r, 250));

  /* The visiting view was retired and its stored rows no longer reach the
     statement: the Accounts tab is the only report view left, and it
     exports the same landscape statement. */
  assert.equal(typeof window.renderVisitReport, "undefined", "the visiting view is gone");
  assert.equal(window.document.querySelector("#visitingPage"), null);

  window.renderAccountReport("monthly", "2026-09-01");
  const before = fetchCount();
  window.document.querySelector(".pdf-dl").click();
  assert.equal(window.document.querySelector("#pdfPreviewTitle").textContent, "Monthly Statement");
  window.document.querySelector("#pdfDownloadBtn").click();
  assert.equal(fetchCount(), before, "saving a PDF must not touch the network");
  assert.equal(downloads.length, 1);
  assert.match(downloads[0].download, /^BranchAccountReport_September_2026\.pdf$/);
  const accountPdf = pdfText(pdfBlob(blobs));
  assert.match(accountPdf, /MONTHLY STATEMENT/);
  assert.match(accountPdf, /MediaBox \[0 0 842 595\]/);
  assert.match(accountPdf, /BaseFont \/Helvetica/);
  assert.doesNotMatch(accountPdf, /NEW ACCOUNT REPORT/);
  assert.doesNotMatch(accountPdf, /School/, "agent visits no longer appear in the statement");
  assert.doesNotMatch(accountPdf, /Tantar High/);
  assert.doesNotMatch(accountPdf, /01711111111/);
  assert.match(accountPdf, /Savings 20,000/);
  assert.doesNotMatch(accountPdf, /1001/);
  assert.match(accountPdf, /12,50,000/);
  assert.match(accountPdf, /MONTHLY STATEMENT/);
  assert.match(accountPdf, /Savings 20,000/);
  assert.match(accountPdf, /TOTAL DEPOSIT/);
});

test("pick a date, generate, preview, then download from the preview", async () => {
  const { window, downloads, blobs, fetchCount } = bootOffline({
    records: [day("2026-09-21", "1250000"), day("2026-09-24", "2405000")]
  });
  await new Promise((r) => setTimeout(r, 250));
  const doc = window.document;
  window.nav("reports");

  // pick one day: Daily segment + the date field
  doc.querySelector('#repSeg [data-tp="daily"]').onclick();
  const input = doc.querySelector("#repDate");
  input.value = "2026-09-21";
  input.onchange({ target: input });
  assert.match(doc.querySelector(".rh-period, .v3-rh-lbl").textContent, /21 September 2026/);

  // generate: the preview opens and nothing has been written yet
  const before = fetchCount();
  [...doc.querySelectorAll("#reports .pdf-dl")].pop().click();
  assert.ok(doc.querySelector("#pdfModal").classList.contains("show"), "preview did not open");
  assert.equal(blobs.filter((b) => b.type === "application/pdf").length, 0, "generating a preview must not write a file");
  assert.equal(doc.querySelectorAll(".pdfpage").length, 1);
  assert.match(doc.querySelector("#pdfPreviewMeta").textContent, /^BranchMarketingReport_Daily_Report_21_September_2026\.pdf · 1 page · 1 dates$/);

  const previewText = doc.querySelector(".pdfpage.pdf-new").textContent;
  assert.equal(doc.querySelector("#pdfPreviewTitle").textContent, "Daily Statement");
  assert.match(previewText, /DAILY STATEMENT/);
  assert.match(previewText, /TOTAL DEPOSIT/);
  assert.match(previewText, /12,50,000/);
  assert.match(previewText, /21 Sep/);
  assert.doesNotMatch(previewText, /24 Sep/, "the other day must not be in a single-day report");
  assert.doesNotMatch(previewText, /24 September 2026/, "the other day must not be in a single-day report");

  // download from inside the preview
  doc.querySelector("#pdfDownloadBtn").click();
  assert.equal(fetchCount(), before, "the whole generate→preview→download flow is offline");
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].download, "BranchMarketingReport_Daily_Report_21_September_2026.pdf");
  assert.ok(!doc.querySelector("#pdfModal").classList.contains("show"), "preview should close after saving");

  const inPdf = pdfText(pdfBlob(blobs));
  assert.match(inPdf, /DAILY STATEMENT/);
  assert.match(inPdf, /12,50,000/);
  assert.match(inPdf, /21 Sep/);
  assert.doesNotMatch(inPdf, /24 Sep/);
});

test("daily and weekly reports use the same statement table", async () => {
  const { window } = bootOffline({
    records: [day("2026-09-21", "1250000"), day("2026-09-24", "2405000")]
  });
  await new Promise((r) => setTimeout(r, 250));
  const cols = window.statementColumns();
  const dateRows = (lines) => lines.filter((l) => /^\d\d [A-Z][a-z]{2} /.test(l));
  const daily = window.statementLines("2026-09-21", "daily");
  assert.match(daily.join("\n"), /DAILY STATEMENT/);
  assert.equal(dateRows(daily).length, 1);
  assert.equal(daily.find((l) => l.startsWith("21 Sep")).trim().startsWith("21 Sep"), true);
  assert.equal(statementCells(daily.find((l) => l.startsWith("21 Sep")), cols)[3].trim(), "");
  assert.equal(daily.some((l) => l.startsWith("24 Sep")), false);

  const weekly = window.statementLines("2026-09-21", "weekly");
  assert.match(weekly.join("\n"), /WEEKLY STATEMENT/);
  const weekDays = dateRows(weekly);
  assert.equal(weekDays.map((l) => l.slice(0, 6).trim()).join(","), "21 Sep,24 Sep",
    "the weekly statement includes only recorded dates");
  assert.equal(weekDays.some((l) => l.startsWith("20 Sep")), false);
  assert.equal(weekDays.some((l) => l.startsWith("22 Sep")), false);
  assert.equal(statementCells(weekDays.find((l) => l.startsWith("24 Sep")), cols)[2].trim(), "24,05,000");
  assert.equal(weekly.some((l) => l.startsWith("01 Sep")), false);
});

test("WhatsApp share stays the daily message, not the statement table", async () => {
  const { window } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  await new Promise((r) => setTimeout(r, 250));
  window.openShareModal(day("2026-09-21", "1250000"));
  const summary = window.document.querySelector("#summaryPreview").textContent;
  assert.match(summary, /Daily Report Date : 21 September 2026/);
  assert.match(summary, /Total Places Visited: 4/);
  /* The branch reads its money in lakh, so lakh alone goes out on WhatsApp. */
  assert.match(summary, /Total Deposit: 12\.50 Lac/);
  assert.doesNotMatch(summary, /12,50,000/, "the full Taka figure stays off the note");
  /* An account number, and accounts as such, are local record details — the note
     carries the day's deposit and the places it came from, nothing else. */
  assert.doesNotMatch(summary, /account/i);
  assert.doesNotMatch(summary, /1001|20,000|0\.20 Lac/);
  /* There is one block to send: the Detailed Daily Activity section is gone. */
  assert.equal(typeof window.detailedMessage, "undefined", "no detailed message is built anymore");
  assert.equal(window.document.querySelector("#detailPreview"), null);
  assert.equal(window.document.querySelector("#copyDetail"), null);
  assert.equal(window.document.querySelector("#sendDetail"), null);
  assert.equal(window.document.querySelector("#reportModal").textContent.includes("Detailed Daily Activity"), false);
  assert.ok(window.document.querySelector("#copySummary") && window.document.querySelector("#sendSummary"),
    "the daily report can still be copied and sent");
  assert.doesNotMatch(summary, /STATEMENT|Clr\/BFTN/);
});

test("the WhatsApp note reads the deposit truncated to lakh — Tk 30,79,541 goes as 30.79 Lac", async () => {
  const rec = { ...day("2026-10-06", "3079541"), places: "2" };
  const { window } = bootOffline({ records: [rec] });
  await new Promise((r) => setTimeout(r, 250));
  /* Truncated, never rounded: 30.79541 Lac reads 30.79, not 30.80. */
  assert.equal(window.eval("lac('3079541')"), "30.79 Lac");
  assert.equal(window.eval("lac('1250000')"), "12.50 Lac");
  assert.equal(window.eval("lac('1249999')"), "12.49 Lac");
  window.openShareModal(rec);
  const summary = window.document.querySelector("#summaryPreview").textContent;
  assert.equal(summary, [
    "Attn : Head of Treasury.",
    "",
    "Daily Report Date : 6 October 2026",
    "",
    "Team-8 (Cumilla Zone)",
    "",
    "Total Branch: 21",
    "Reported Branch: Tantar Branch",
    "",
    "Total Places Visited: 2",
    "",
    "Total Deposit: 30.79 Lac",
    "",
    "Regd.",
    "",
    "Harun Or Rashid",
    "Manager",
    "Tantar Branch"
  ].join("\n"));
  assert.doesNotMatch(summary, /30,79,541/, "the full Taka figure stays off the note");
});

test("a template that arrives from another device is upgraded where it is read", async () => {
  /* A phone that only ever syncs can be handed the old wording by the cloud, by
     IndexedDB or by a device that has not opened the app in weeks — so the
     upgrade is not a one-time boot migration, it is what the message reads. */
  const { window } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  await new Promise((r) => setTimeout(r, 250));
  const legacy = window.eval("LEGACY_TREASURY_TEMPLATE");
  assert.ok(legacy && legacy.includes("Total Accounts: {{accounts}}"), "the old wording is known to the app");
  window.eval("settings.template=" + JSON.stringify(legacy) + ";");
  const rec = day("2026-09-21", "1250000");
  rec.accounts = [{ category: "Savings", count: "2", amount: "300000" }];
  window.openShareModal(rec);
  const summary = window.document.querySelector("#summaryPreview").textContent;
  assert.match(summary, /Total Deposit: 12\.50 Lac/, "the day's money, in lakh, nothing else");
  assert.doesNotMatch(summary, /Accounts|12,50,000|30,000|0\.30 Lac|3\.00 Lac/i);
  /* The Settings box shows the wording that will actually go out, so saving the
     settings as they are shown carries the device forward for every other one. */
  window.eval("_setView='template'; renderSettings();");
  const box = window.document.querySelector("#sTemplate").value;
  assert.doesNotMatch(box, /Accounts|\{\{deposit\}\}/);
  /* A hand-edited template is not touched beyond the retired account lines. */
  const edited = "Daily {{date}}\nTotal Deposit: Tk {{deposit}}\nTotal Accounts: {{accounts}}";
  window.eval("settings.template=" + JSON.stringify(edited) + ";");
  window.openShareModal(rec);
  const editedSummary = window.document.querySelector("#summaryPreview").textContent;
  assert.match(editedSummary, /^Daily 21 September 2026\n/, "the read is not replaced wholesale");
  assert.match(editedSummary, /Total Deposit: Tk 12.50 Lac/, "what the branch wrote itself is what goes out");
  assert.doesNotMatch(editedSummary, /12,50,000/, "even a hand-edited {{deposit}} figure leaves in lakh");
  assert.doesNotMatch(editedSummary, /Accounts/);
});

test("an older, hand-edited template cannot put accounts back in the message", async () => {
  const { window } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  await new Promise((r) => setTimeout(r, 250));
  const legacy = [
    "Attn : Head of Treasury.",
    "",
    "Daily Report Date : {{date}}",
    "",
    "Total Places Visited: {{visits}}",
    "",
    "Total Accounts: {{accounts}}",
    "",
    "Total Deposit: Tk {{deposit}} ({{depositLac}})",
    "",
    "Account Deposit: Tk {{accountDeposit}}"
  ].join("\n");
  window.eval("settings.template=" + JSON.stringify(legacy) + ";");
  window.openShareModal(day("2026-09-21", "1250000"));
  const summary = window.document.querySelector("#summaryPreview").textContent;
  assert.match(summary, /Total Deposit: Tk 12\.50 Lac \(12\.50 Lac\)/,
    "a hand-edited template keeps the fields it uses, the figure in lakh");
  assert.doesNotMatch(summary, /Accounts|Account Deposit|\{\{/, "…but the account lines never leave the phone");
  assert.equal(summary.match(/Total Places Visited: 4\n\nTotal Deposit/)[0], "Total Places Visited: 4\n\nTotal Deposit",
    "the blank line the dropped row left behind collapses back to one");
});

test("the entry form keeps Total Places Visited and saves it with the day", async () => {
  const { window } = bootOffline({ records: [] });
  await new Promise((r) => setTimeout(r, 250));
  window.renderEntry();
  const places = window.document.querySelector("#places");
  assert.ok(places, "the entry form still asks for Total Places Visited");
  const placesRow = places.closest(".v3-row-field") || places.closest(".formgroup");
  const placesCaption = placesRow && placesRow.querySelector('.v3-rf-meta b, label[for="places"]');
  assert.match(placesCaption ? placesCaption.textContent : "", /Places Visited/);
  places.value = "6";
  places.dispatchEvent(new window.Event("input", { bubbles: true }));
  const form = window.currentForm();
  assert.equal(form.places, "6", "the typed count is part of the record");
  assert.equal(window.visits({ date: "2026-09-21", places: form.places, accounts: [] }), 6);

  places.value = "1..5";
  places.dispatchEvent(new window.Event("input", { bubbles: true }));
  window.document.querySelector("#date").value = "2026-09-21";
  window.saveRecord();
  assert.equal(window.eval("records.length"), 0, "an invalid amount must not be silently saved as zero");
  assert.match(window.document.querySelector("#toast").textContent, /invalid amount/i);
});

test("backup restore merges settings and trash and rejects invalid rows", async () => {
  const { window } = bootOffline({
    records: [day("2026-09-21", "1000")],
    settings: { branch: "Local Branch", settingsUpdatedAt: "2026-09-20T00:00:00.000Z" }
  });
  await new Promise((r) => setTimeout(r, 250));
  window.confirm = () => true;
  window.FileReader = class {
    readAsText(file) { this.result = file.text; this.onload(); }
  };
  const backup = {
    records: [{ date: "2026-09-22", cash: "2000", updated: "2026-09-22T09:00:00.000Z", accounts: [{ category: "Savings", count: "1", amount: "500", no: "retired" }] }],
    trash: [{ date: "2026-09-23", cash: "3000", deleted: "2026-09-23T09:00:00.000Z" }],
    settings: { branch: "Backup Branch", teamMembers: 22, settingsUpdatedAt: "2026-09-22T09:00:00.000Z", pin: "1234", autoSync: false }
  };
  window.restore({ target: { files: [{ text: JSON.stringify(backup) }] } });
  assert.equal(window.eval("records.length"), 2);
  assert.equal(window.eval("trash.length"), 1);
  assert.equal(window.eval("settings.branch"), "Backup Branch");
  assert.equal(window.eval("settings.teamMembers"), 22);
  assert.equal(window.eval("settings.pin"), undefined, "device-only PIN is not restored");
  assert.equal(window.eval("settings.autoSync"), undefined, "retired sync switches are not restored");
  assert.equal(window.eval("records[1].accounts[0].no"), undefined, "retired account numbers are stripped");

  const before = window.eval("JSON.stringify(records)");
  window.restore({ target: { files: [{ text: JSON.stringify({ records: [{ date: "2026-13-99" }] }) }] } });
  assert.equal(window.eval("JSON.stringify(records)"), before, "invalid backup rows do not change existing data");
  assert.match(window.document.querySelector("#toast").textContent, /Invalid backup file/i);
});

test("saving a day does not automatically open WhatsApp", async () => {
  const { window } = bootOffline({ records: [], now: FIXTURE_DAY });
  await new Promise((r) => setTimeout(r, 250));
  window.renderEntry();
  const doc = window.document;
  doc.querySelector("#date").value = "2026-09-21";
  doc.querySelector("#places").value = "4";
  doc.querySelector("#cash").value = "1250000";
  let opened = 0;
  window.open = () => { opened++; };

  window.saveRecord();

  assert.equal(window.eval("records.length"), 1, "the daily record is still saved");
  assert.equal(opened, 0, "saving does not trigger a popup or WhatsApp handoff");
  assert.equal(doc.querySelector("#reportModal").classList.contains("show"), false);
  assert.match(doc.querySelector("#toast").textContent, /saved/i);
});

test("an account row is a type and an amount — no account number anywhere", async () => {
  const { window } = bootOffline({ records: [] });
  await new Promise((r) => setTimeout(r, 250));
  window.renderEntry();
  const doc = window.document;
  assert.equal(doc.querySelector("#accounts .ano"), null, "the entry form does not ask for an account number");
  assert.doesNotMatch(doc.querySelector("#accounts").innerHTML, /Account Number/i);

  doc.querySelector("#addAccount").click();
  const row = doc.querySelector("#accounts .account");
  row.querySelector(".acat").value = "MTDR";
  row.querySelector(".aamount").value = "45000";
  const accounts = window.currentForm().accounts;
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].category, "MTDR");
  assert.equal(accounts[0].amount, "45000");
  assert.deepEqual(Object.keys(accounts[0]).sort(), ["amount", "category"],
    "the record carries the type and the money, nothing else");

  /* A day saved by an older build still has numbers in it: they are ignored,
     never shown, and never written back. */
  const { window: w2 } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  await new Promise((r) => setTimeout(r, 250));
  w2.renderAccountReport("daily", "2026-09-21");
  const rows = [...w2.document.querySelectorAll("#reports .v3-ac-row")];
  assert.equal(rows.length, 1);
  assert.match(rows[0].querySelector(".v3-ac-meta b").textContent, /Savings/);
  assert.doesNotMatch(rows[0].innerHTML, /Account Number/i);
  assert.doesNotMatch(rows[0].innerHTML, /1001/);
  assert.match(rows[0].querySelector(".v3-tx-amt").textContent, /20,000/);
  assert.match(w2.document.querySelector("#reports .v3-rep-grid4").textContent, /Total A\/C|Total Deposit/);
  w2.renderReports("daily", "2026-09-21");
  assert.doesNotMatch(w2.document.querySelector("#reports").innerHTML, /1001/);
});
test("each account row says how many accounts were opened, and every total adds them up", async () => {
  const { window } = bootOffline({
    records: [{
      ...day("2026-09-21", "1250000"),
      accounts: [
        { category: "Savings", count: "3", amount: "60000" },
        { category: "MTDR", amount: "10000" }
      ]
    }],
    now: FIXTURE_DAY
  });
  await new Promise((r) => setTimeout(r, 250));
  const doc = window.document;

  window.renderEntry();
  doc.querySelector("#addAccount").click();
  const row = doc.querySelector("#accounts .account");
  row.querySelector(".acat").value = "DPS / Other";
  row.querySelector(".acount").value = "5";
  row.querySelector(".aamount").value = "2500";
  row.querySelector(".acount").dispatchEvent(new window.Event("input", { bubbles: true }));
  row.querySelector(".aamount").dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.deepEqual(Object.keys(window.currentForm().accounts[0]).sort(), ["amount", "category", "count"],
    "the row carries the type, the count and the money");
  const saved = window.currentForm().accounts[0];
  assert.equal(saved.category, "DPS / Other");
  assert.equal(saved.count, "5", "the typed count is saved with the row");
  assert.equal(saved.amount, "2500");
  assert.equal(doc.querySelector("#acCount").textContent, "5", "Number of Accounts adds the typed count");

  const rec = {
    ...day("2026-09-21", "1250000"),
    accounts: [
      { category: "Savings", count: "3", amount: "60000" },
      { category: "MTDR", amount: "10000" }
    ]
  };
  assert.equal(window.accountsCount(rec), 4, "the counts are added up");
  assert.equal(window.accountsTotal(rec), 70000, "the amounts are added up as before");

  window.openShareModal(rec);
  const summary = doc.querySelector("#summaryPreview").textContent;
  assert.match(summary, /Total Deposit: 12\.50 Lac/, "the day's own money, in lakh");
  assert.doesNotMatch(summary, /Accounts: 4|Savings|MTDR|70,000|0\.70 Lac|13\.20/);

  /* The redesigned dashboard keeps account opening money separate from the
     official deposit, and exposes it in the selected period's flow. */
  window.renderDashboard();
  const monthCard = doc.querySelector('#dashboard .pd-card[data-dsel="month"]');
  assert.match(monthCard.querySelector(".pd-amt").textContent, /12,50,000/);
  assert.match(monthCard.querySelector(".pd-meta").textContent, /A\/C 4/);
  monthCard.click();
  assert.match(doc.querySelector(".pd-split-head strong").textContent, /A\/C Dep ৳ 70,000/);
  assert.match(doc.querySelector("#acSparkHeadVal").textContent, /4 A\/C · ৳ 70,000/);
  assert.doesNotMatch(doc.querySelector('#dashboard .pd-card[data-dsel="month"] .pd-amt').textContent, /13,20,000/);

  /* The statement PDF: the day cell carries the count, the header says 4, and
     the TOTAL row adds them up like it adds the money. */
  const cols = window.statementColumns();
  const lines = window.statementLines("2026-09-21", "daily");
  assert.match(lines.join("\n"), /Accounts: 4/);
  const dayCells = statementCells(lines.find((l) => /^21 Sep /.test(l)), cols);
  assert.equal(dayCells[7].trim(), "Savings x3 60,000");
  assert.match(lines.join("\n"), /MTDR 10,000/);
  const totalCells = statementCells(lines.find((l) => l.startsWith("TOTAL")), cols);
  assert.equal(totalCells[7].trim(), "4 a/c");

  /* The redesigned New Account report keeps the same count and amounts. */
  window.renderAccountReport("daily", "2026-09-21");
  assert.match(doc.querySelector(".v3-rep-hero .v3-rh-amt").textContent, /70,000/);
  assert.match(doc.querySelector(".v3-rep-hero .v3-rh-meta").textContent, /4 A\/C · 1 day/);
  const accountRows = [...doc.querySelectorAll("#reports .v3-ac-row")];
  assert.deepEqual(accountRows.map((row) => row.querySelector(".v3-ac-meta b").textContent), ["Savings", "MTDR"]);
  assert.match(accountRows[0].querySelector(".v3-ac-meta small").textContent, /^3 accounts/);
  assert.match(accountRows[1].querySelector(".v3-ac-meta small").textContent, /^1 account/);
  assert.match(accountRows[0].querySelector(".v3-tx-amt").textContent, /60,000/);
  assert.match(accountRows[1].querySelector(".v3-tx-amt").textContent, /10,000/);
});
test("report summaries and account details remain available in the redesigned views", async () => {
  const { window } = bootOffline({
    records: [day("2026-09-21", "1250000"), day("2026-09-24", "2405000")]
  });
  await new Promise((r) => setTimeout(r, 250));
  window.renderReports("monthly", "2026-09-01");
  const doc = window.document;
  assert.match(doc.querySelector(".v3-rep-hero .v3-rh-amt").textContent, /36,55,000/);
  assert.match(doc.querySelector(".v3-rep-grid4").textContent, /New A\/C/);
  assert.match(doc.querySelector(".rep-two-col").textContent, /Deposit by Method/);
  assert.match(doc.querySelector(".rep-two-col").textContent, /New Accounts by Type/);
  assert.ok(doc.querySelector("#downloadPDF"), "the report can still be exported");

  window.renderAccountReport("monthly", "2026-09-01");
  const rows = [...doc.querySelectorAll("#reports .v3-ac-row")];
  assert.equal(rows.length, 2, "both days' accounts remain visible");
  assert.match(doc.querySelector(".v3-rep-hero .v3-rh-amt").textContent, /40,000/);
  assert.match(doc.querySelector(".v3-rep-hero .v3-rh-meta").textContent, /2 A\/C · 2 days/);
  assert.match(rows[0].textContent, /Savings/);
  assert.doesNotMatch(doc.querySelector("#reports").innerHTML, /1001/);
});
test("closing the preview saves nothing", async () => {
  const { window, downloads, blobs } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  await new Promise((r) => setTimeout(r, 250));
  const doc = window.document;
  window.renderReports("monthly", "2026-09-01");

  doc.querySelector("#downloadPDF").click();
  assert.ok(doc.querySelector("#pdfModal").classList.contains("show"));
  doc.querySelector("#pdfBackBtn").click();
  assert.ok(!doc.querySelector("#pdfModal").classList.contains("show"));

  doc.querySelector("#downloadPDF").click();
  doc.querySelector("#closePdfPreview").click();
  assert.equal(blobs.filter((b) => b.type === "application/pdf").length, 0);
  assert.equal(downloads.length, 0, "no file may be written unless Download is tapped");
});

test("the weekly statement keeps its en dash instead of printing a question mark", async () => {
  const { window, blobs } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  await new Promise((r) => setTimeout(r, 250));
  window.renderReports("weekly", "2026-09-21");
  window.document.querySelector("#downloadPDF").click();
  window.document.querySelector("#pdfDownloadBtn").click();

  const pdf = pdfText(pdfBlob(blobs));
  /* WinAnsi byte 0x96 is the en dash; before this the writer printed "?" and a
     weekly report read "20 September 2026 ? 24 September 2026". */
  assert.equal(window.pdfEscape("20 September 2026 – 24 September 2026"), "20 September 2026 \\226 24 September 2026");
  assert.ok(pdf.includes("(20 September 2026 \\226 24 September 2026) Tj"), "the en dash must reach the file");
  assert.doesNotMatch(pdf, /2026 \? 24 September/);
  assert.match(pdf, /\/Encoding \/WinAnsiEncoding/);
  /* Bangla cannot be drawn by a base-14 font, but the Taka sign still must not
     become a question mark in front of a figure. */
  assert.equal(window.pdfEscape("৳ 30,79,541"), "Tk 30,79,541");

  /* The xref table is written in bytes: every offset must land on its object. */
  const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  assert.ok(offsets.length >= 2);
  offsets.forEach((at, i) => assert.ok(pdf.startsWith(`${i + 1} 0 obj`, at), `xref offset ${i} does not point at object ${i + 1}`));
});

test("a long statement repeats its column heading and numbers its pages", async () => {
  const records = [];
  for (let d = 1; d <= 30; d++) {
    const r = day("2026-09-" + String(d).padStart(2, "0"), String(120000 + d * 1000));
    r.accounts = [
      { category: "Savings", count: "2", amount: "40000" },
      { category: "Current", amount: "15000" },
      { category: "MTDR", amount: "250000" },
      { category: "DPS / Other", amount: "5000" }
    ];
    records.push(r);
  }
  const { window, blobs, downloads } = bootOffline({ records });
  await new Promise((r) => setTimeout(r, 250));

  const lines = window.statementLines("2026-09-01");
  assert.ok(lines.length > 48, "this fixture must span more than one page");
  assert.match(lines[48], /^Date\s+Places/, "a continuation page repeats the column heading");
  assert.match(lines[49], /^-+ -+/);

  window.renderReports("monthly", "2026-09-01");
  const doc = window.document;
  doc.querySelector("#downloadPDF").click();
  const previewPages = [...doc.querySelectorAll(".pdfpage")];
  const pageCount = previewPages.length;
  assert.ok(pageCount > 1, "a long report is paginated");
  assert.match(doc.querySelector("#pdfPreviewMeta").textContent, new RegExp("· "+pageCount+" pages ·"));
  assert.match(previewPages[1].querySelector("footer").textContent, new RegExp("Page 2 of "+pageCount),
    "the preview shows the page number that will be in the file");
  assert.match(previewPages[1].querySelector("footer").textContent, /Generated /);

  doc.querySelector("#pdfDownloadBtn").click();
  assert.equal(downloads.length, 1);
  const pdf = pdfText(pdfBlob(blobs));
  assert.equal(Number(pdf.match(/\/Count (\d+)/)[1]), pageCount, "the PDF and preview use the same page count");
  assert.ok(pdf.includes("(Page 1 of "+pageCount+") Tj"));
  assert.ok(pdf.includes("(Page "+pageCount+" of "+pageCount+") Tj"));
  assert.match(pdf, /\(Generated [^)]+\) Tj/);
});

test("the weekly statement, the dashboard and History agree on the branch's week", async () => {
  /* weeklyStart/weeklyEnd is a setting; the statement used to hard-code Sunday
     and a five-day span, so a branch that moved its week got a weekly report
     that disagreed with its own dashboard and History. */
  const { window } = bootOffline({
    records: [day("2026-09-21", "1000000"), day("2026-09-25", "500000")],
    now: FIXTURE_DAY
  });
  await new Promise((r) => setTimeout(r, 250));
  window.eval("settings.weeklyStart=1;settings.weeklyEnd=5;");

  const lines = window.statementLines("2026-09-24", "weekly");
  const text = lines.join("\n");
  assert.match(text, /21 September 2026 – 25 September 2026/, "the statement names the configured week");
  assert.equal(lines.some((l) => l.startsWith("20 Sep")), false, "Sunday is outside a Monday-Friday week");
  assert.equal(lines.some((l) => l.startsWith("25 Sep")), true, "Friday is inside it");
  assert.match(text, /Total Deposit: Tk 15,00,000/);

  window.renderDashboard();
  const weekCard = [...window.document.querySelectorAll("#dashboard .pd-card")].find((c) => /This Week/.test(c.querySelector(".pd-lbl").textContent));
  const weekDep = weekCard.querySelector(".pd-amt").textContent.replace(/\s+/g, " ");
  assert.match(weekDep, /15,00,000/, "the dashboard's This week row counts the same days");

  window.renderHistory();
  assert.match(window.document.querySelector("#history").textContent, /21 September 2026 – 25 September 2026/,
    "History groups by the same week");
});

test("deleting a day asks for the PIN twice — 11235 by default", async () => {
  const { window } = bootOffline({ records: [day("2026-09-21", "1250000")], now: FIXTURE_DAY });
  await new Promise((r) => setTimeout(r, 250));
  const answers = [];
  window.prompt = () => (answers.length ? answers.shift() : null);
  const clickDelete = () => {
    window.renderHistory();
    window.document.querySelector(".del").click();
  };
  const toastText = () => window.document.querySelector("#toast").textContent;

  /* Wrong first PIN: refused, and the app does not even ask a second time. */
  answers.push("99999");
  clickDelete();
  assert.equal(window.eval("records.length"), 1, "a wrong PIN must delete nothing");
  assert.equal(answers.length, 0, "the second prompt must not appear after a wrong first PIN");
  assert.match(toastText(), /ভুল PIN/);

  /* Right first PIN, wrong second: still nothing. */
  answers.push("11235", "00000");
  clickDelete();
  assert.equal(window.eval("records.length"), 1);
  assert.match(toastText(), /দ্বিতীয় PIN/);

  /* Cancelling the second prompt is not a delete either. */
  clickDelete();
  assert.equal(window.eval("records.length"), 1);

  /* 11235 twice: the day moves to Trash. */
  answers.push("11235", "11235");
  clickDelete();
  assert.equal(window.eval("records.length"), 0);
  assert.equal(window.eval("trash.length"), 1);
  assert.match(toastText(), /Deleted/);
});

test("clearing all data needs the same PIN twice, and the PIN never leaves the device", async () => {
  const { window } = bootOffline({ records: [day("2026-09-21", "1250000"), day("2026-09-22", "5000")] });
  await new Promise((r) => setTimeout(r, 250));

  /* The deletion PIN is device-only: it must not ride along in a cloud write. */
  assert.equal(window.eval("JSON.stringify(sharedSettings()).includes('deletePin')"), false);

  window.eval("_setView='backup'; renderSettings();");
  const answers = ["11235", "00000"];
  window.prompt = () => (answers.length ? answers.shift() : null);
  window.document.querySelector("#clear").click();
  assert.equal(window.eval("records.length"), 2, "a wrong second PIN must not wipe anything");

  answers.push("11235", "11235");
  window.document.querySelector("#clear").click();
  assert.equal(window.eval("records.length"), 0);
  assert.equal(window.eval("trash.length"), 2, "each cleared day leaves a tombstone");

  /* …and a later merge must not pull the cleared days back out of the cloud. */
  const resurrected = window.eval(`mergeWithCloud({
    records: [${JSON.stringify(day("2026-09-21", "1250000"))}, ${JSON.stringify(day("2026-09-22", "5000"))}],
    trash: [],
    settings: {}
  }).records.length`);
  assert.equal(resurrected, 0, "cleared days must stay deleted when the cloud is read again");

  /* A branch that changes the PIN in Settings keeps its own PIN afterwards. */
  window.eval("settings.deletePin='4321';save();");
  assert.equal(window.eval("deletePin()"), "4321");
});

test("the new statement design shows the same summary and columns in preview and PDF", async () => {
  const { window, blobs } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  await new Promise((r) => setTimeout(r, 250));
  const doc = window.document;
  window.renderReports("monthly", "2026-09-01");
  doc.querySelector("#downloadPDF").click();

  const preview = doc.querySelector(".pdfpage.pdf-new");
  assert.ok(preview.querySelector(".pr-head"), "the preview has the new bank masthead");
  assert.equal(preview.querySelectorAll(".pr-cards > div").length, 4, "four existing summary figures are shown");
  assert.ok(preview.querySelector(".pr-table"), "the report uses a bordered column table");
  assert.match(preview.textContent, /FIRST SECURITY ISLAMI BANK PLC/);
  assert.match(preview.textContent, /21 Sep/);

  doc.querySelector("#pdfDownloadBtn").click();
  const pdf = pdfText(pdfBlob(blobs));
  assert.match(pdf, /FIRST SECURITY ISLAMI BANK PLC/);
  assert.match(pdf, /MONTHLY STATEMENT/);
  assert.match(pdf, /21 Sep/);
  assert.match(pdf, /12,50,000/);
  assert.match(pdf, /Page 1 of 1/);
});

test("the redesigned report table uses the full landscape width", async () => {
  const { window, blobs } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  await new Promise((r) => setTimeout(r, 250));
  const cols = window.statementColumns();
  const cells = cols.reduce((n, c) => n + c.width, 0) + (cols.length - 1);
  const right = 16 + cells * 4.8;
  assert.ok(right <= 842 - 16);
  assert.ok(right >= 826 - 8);

  window.renderReports("monthly", "2026-09-01");
  const doc = window.document;
  doc.querySelector("#downloadPDF").click();
  assert.equal(doc.querySelectorAll(".pr-table th").length, 8);
  assert.match(doc.querySelector(".pr-table").textContent, /Accounts/);
  doc.querySelector("#pdfDownloadBtn").click();
  const pdf = pdfText(pdfBlob(blobs));
  assert.match(pdf, /ACCOUNTS/);
  assert.match(pdf, /MediaBox \[0 0 842 595\]/);
});

test("a title line that is too long shrinks to the margins instead of running off the paper", async () => {
  const longName = "TANTAR BRANCH " + "CORPORATE SUB BRANCH ".repeat(6);
  const { window, blobs } = bootOffline({ records: [day("2026-09-24", "1000000")], settings: { branch: longName } });
  await new Promise((r) => setTimeout(r, 250));
  window.renderReports("daily", "2026-09-24");
  const doc = window.document;
  doc.querySelector("#downloadPDF").click();
  doc.querySelector("#pdfDownloadBtn").click();

  const pdf = pdfText(pdfBlob(blobs));
  const spans = [...pdf.matchAll(/\/(F\d) ([\d.]+) Tf\n1 0 0 1 ([\d.]+) [\d.]+ Tm\n\((.*?)\) Tj/g)]
    .map((m) => ({ font: m[1], size: Number(m[2]), x: Number(m[3]), text: m[4] }));
  const title = spans.find((s) => s.text.includes("CORPORATE SUB BRANCH"));
  assert.ok(title, "the long branch name is still printed in full");
  assert.ok(title.size < 9.5, `it is set smaller than the usual 9.5pt (${title.size}pt)`);
  const named = { F1: "Courier", F2: "Courier-Bold", F3: "Helvetica", F4: "Helvetica-Bold" };
  const width = window.pdfTextWidth(title.text, named[title.font], title.size, 0);
  assert.ok(title.x >= 16 && title.x + width <= 826,
    `the line fits the margins: ${title.x.toFixed(1)} + ${width.toFixed(1)} = ${(title.x + width).toFixed(1)}`);
});

test("a full month stays on readable pages instead of shrinking text excessively", async () => {
  const records = [];
  for (let d = 1; d <= 30; d++) {
    const date = `2026-09-${String(d).padStart(2, "0")}`;
    const row = day(date, "1000000");
    /* A few days opened two kinds of account, so several rows run to two lines
       — that is what used to push a 30-day month over the 48-line page. */
    if (d % 4 === 0) {
      row.accounts = [
        { category: "Savings", count: "2", amount: "40000" },
        { category: "MTDR", count: "1", amount: "250000" }
      ];
    }
    records.push(row);
  }
  const { window, blobs } = bootOffline({ records });
  await new Promise((r) => setTimeout(r, 250));
  const doc = window.document;
  window.renderReports("monthly", "2026-09-01");
  doc.querySelector("#downloadPDF").click();
  assert.match(doc.querySelector("#pdfPreviewMeta").textContent, /· [2-9]\d* pages/,
    "the new layout paginates a full month instead of shrinking text excessively");
  doc.querySelector("#pdfDownloadBtn").click();
  const pdf = pdfText(pdfBlob(blobs));
  const pageCount = Number(pdf.match(/\/Count (\d+)/)[1]);
  assert.ok(pageCount > 1, "a full month is split across readable pages");
  assert.ok(pdf.includes("(Page 1 of "+pageCount+") Tj"));
  assert.ok(pdf.includes("(Page "+pageCount+" of "+pageCount+") Tj"));

  /* Fitted, not squeezed off the paper: the last report line still sits above
     the footer rule (26pt) and its text (15pt). */
  const ys = [...pdf.matchAll(/1 0 0 1 [\d.]+ ([\d.]+) Tm/g)].map((m) => Number(m[1])).filter((y) => y > 26);
  assert.ok(ys.length > 0, "the page carries report lines above the footer");
  const lastY = Math.min(...ys);
  assert.ok(lastY >= 38, `the last report line sits at ${lastY}pt, clear of the footer`);
});


test("History shows only the latest seven calendar days and searches within that range", async () => {
  const records = [
    day("2026-09-17", "1000"),
    day("2026-09-18", "2000"),
    day("2026-09-24", "3000"),
    day("2026-09-25", "4000")
  ];
  const { window } = bootOffline({ records, now: FIXTURE_DAY });
  await new Promise((r) => setTimeout(r, 250));
  window.renderHistory();
  const doc = window.document;
  const history = doc.querySelector("#history");
  /* Only the listed rows prove what the window contains — week-group headings
     repeat calendar dates (the week of the 18th is labelled 13–17 September). */
  const shownDates = () => [...history.querySelectorAll("button.del")].map((b) => b.dataset.date).sort();
  assert.deepEqual(shownDates(), ["2026-09-18", "2026-09-24"],
    "the seven-day window starts on the 18th and holds today; the eighth day and future dates are excluded");

  const search = doc.querySelector("#search");
  search.value = "2026-09-17";
  search.oninput({ target: search });
  assert.deepEqual(shownDates(), [],
    "search cannot reveal records outside the seven-day window");

  search.value = "2026-09-18";
  search.oninput({ target: search });
  assert.deepEqual(shownDates(), ["2026-09-18"],
    "search can still find a record inside the window");
});

test("a sparse monthly statement fills the report preview with the redesigned table", async () => {
  const records = [
    day("2026-09-01", "100000"),
    day("2026-09-03", "200000"),
    day("2026-09-06", "300000"),
    day("2026-09-08", "400000"),
    day("2026-09-10", "500000"),
    day("2026-09-12", "600000"),
    day("2026-09-15", "700000"),
    day("2026-09-21", "800000")
  ];
  const { window } = bootOffline({ records });
  await new Promise((r) => setTimeout(r, 250));
  window.renderReports("monthly", "2026-09-01");
  const doc = window.document;
  doc.querySelector("#downloadPDF").click();

  const leading = window.eval("_statementLayout.leading");
  assert.ok(leading > 11, "a short report uses more of the page height");
  assert.ok(doc.querySelector(".pdfpage.pdf-new .pr-table"), "the preview uses the new structured table");
  assert.equal(doc.querySelectorAll(".pdfpage").length, 1);
  assert.equal(doc.querySelectorAll(".pr-table tbody tr").length, 9, "all eight saved days and the total remain visible");
});


test("deleting a stale History date never removes a different saved record", async () => {
  const { window } = bootOffline({ records: [day("2026-09-21", "1250000")] });
  await new Promise((r) => setTimeout(r, 250));
  window.confirm = () => true;
  const answers = ["11235", "11235"];
  window.prompt = () => answers.shift() ?? null;

  window.deleteRecord("2026-09-20");

  assert.equal(window.eval("records.length"), 1, "a missing date must not splice the last record");
  assert.equal(window.eval("trash.length"), 0, "nothing should be moved to Trash");
  assert.equal(answers.length, 2, "a stale date should be rejected before asking for the deletion PIN");
  assert.match(window.document.querySelector("#toast").textContent, /Record not found/);
});
