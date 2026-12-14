import { effectiveCacheQuotaMb, getSettings, MIN_CACHE_QUOTA_MB, saveSettings } from "../shared/settings";
import { getBlockedDomains, saveBlockedDomains } from "../shared/domains";
import { mountSiteCategoryPicker } from "../shared/site-category-picker";
import { safeSendMessage, type ReferenceDataResponse, type ReferenceDataSetStatus, type ReferenceDataStatus } from "../shared/messages";
import { CITATION_FORMATS, citationFormat, fetchCitation } from "../shared/citation";
import {
  getHiddenCommenters,
  isHiddenCommenter,
  saveHiddenCommenters,
} from "../shared/pubpeer-filter";
import { debugError, isDebugEnabledAsync, isTestingBuild, setDebug } from "../shared/debug";
import { clearDebugLog } from "../shared/debug-log";
import {
  buildDebugReport,
  debugReportFilename,
  issueUrl,
  stashIssueReport,
  type DebugReportData,
} from "../shared/debug-report";

document.getElementById("testing-banner")!.hidden = !isTestingBuild();

// ── Email form ──────────────────────────────────────────────────────

const form = document.getElementById("settings-form") as HTMLFormElement;
const emailInput = document.getElementById("email-input") as HTMLInputElement;
const saveBtn = document.getElementById("save-btn") as HTMLButtonElement;
const statusMsg = document.getElementById("status-msg") as HTMLParagraphElement;

getSettings().then(({ email }) => {
  emailInput.value = email;
  if (email) saveBtn.textContent = "Save";
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = emailInput.value.trim();

  saveBtn.disabled = true;
  try {
    await saveSettings({ email });
    statusMsg.textContent =
      email
        ? "Email saved. Reload open tabs to use it for lookups."
        : "Email removed. Reload open tabs. Open-access lookups need an email, and title matching is slower without one; other checks work as before.";
    statusMsg.className = "status success";
    statusMsg.hidden = false;
    saveBtn.textContent = email ? "Save" : "Save contact email";
  } catch (err) {
    debugError("Settings: save failed —", err);
    statusMsg.textContent = "Failed to save — please try again.";
    statusMsg.className = "status error";
    statusMsg.hidden = false;
  } finally {
    saveBtn.disabled = false;
  }
});

// ── OpenAlex key ────────────────────────────────────────────────────

const openalexForm = document.getElementById("openalex-form") as HTMLFormElement;
const openalexInput = document.getElementById("openalex-input") as HTMLInputElement;
const openalexSave = document.getElementById("openalex-save") as HTMLButtonElement;
const openalexStatus = document.getElementById("openalex-status") as HTMLParagraphElement;

getSettings().then(({ openalexKey }) => {
  openalexInput.value = openalexKey;
});

openalexForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const openalexKey = openalexInput.value.trim();
  openalexSave.disabled = true;
  try {
    await saveSettings({ openalexKey });
    openalexStatus.textContent = openalexKey
      ? "Key saved. ORE uses it for OpenAlex lookups from now on."
      : "Key removed. ORE uses the free allowance your network shares.";
    openalexStatus.className = "status success";
  } catch (err) {
    debugError("Settings: saving the OpenAlex key failed —", err);
    openalexStatus.textContent = "Failed to save — please try again.";
    openalexStatus.className = "status error";
  } finally {
    openalexStatus.hidden = false;
    openalexSave.disabled = false;
  }
});

// ── Citation style ──────────────────────────────────────────────────

const citationStyleSelect = document.getElementById("citation-style-select") as HTMLSelectElement;
const citationPreview = document.getElementById("citation-style-preview") as HTMLParagraphElement;

// Ioannidis (2005) — a stable, widely-known record to render the sample from.
const SAMPLE_DOI = "10.1371/journal.pmed.0020124";

for (const format of CITATION_FORMATS) {
  const option = document.createElement("option");
  option.value = format.id;
  option.textContent = format.label;
  citationStyleSelect.appendChild(option);
}

let sampleToken = 0;

async function showCitationSample(formatId: string): Promise<void> {
  const token = ++sampleToken;
  citationPreview.className = "citation-sample";
  citationPreview.textContent = "Rendering a sample…";
  citationPreview.hidden = false;
  const sample = await fetchCitation(SAMPLE_DOI, formatId);
  if (token !== sampleToken) return;
  if (!sample) {
    citationPreview.textContent = "Sample unavailable — Crossref could not be reached.";
    citationPreview.className = "citation-sample error";
    return;
  }
  // tidyCitationHtml allows only bare <i>/<em>/<b>/<strong>/<sub>/<sup>.
  if (sample.html) citationPreview.innerHTML = sample.html;
  else citationPreview.textContent = sample.text;
}

getSettings().then(({ citationStyle }) => {
  citationStyleSelect.value = citationFormat(citationStyle).id;
  void showCitationSample(citationStyleSelect.value);
});

citationStyleSelect.addEventListener("change", async () => {
  const citationStyle = citationFormat(citationStyleSelect.value).id;
  await saveSettings({ citationStyle });
  void showCitationSample(citationStyle);
});

// ── Cache storage quota ─────────────────────────────────────────────

const cacheQuotaInput = document.getElementById("cache-quota-input") as HTMLInputElement;
const cacheQuotaSaveBtn = document.getElementById("cache-quota-save-btn") as HTMLButtonElement;
const cacheQuotaStatus = document.getElementById("cache-quota-status") as HTMLParagraphElement;

getSettings().then(({ cacheQuotaMb }) => {
  // Show the floored value, so the displayed limit matches the enforced one.
  cacheQuotaInput.value = String(effectiveCacheQuotaMb(cacheQuotaMb));
});

cacheQuotaSaveBtn.addEventListener("click", async () => {
  const raw = parseInt(cacheQuotaInput.value, 10);
  const cacheQuotaMb = effectiveCacheQuotaMb(isNaN(raw) || raw < 0 ? 50 : raw);
  cacheQuotaInput.value = String(cacheQuotaMb);
  cacheQuotaSaveBtn.disabled = true;
  try {
    await saveSettings({ cacheQuotaMb });
    cacheQuotaStatus.textContent = cacheQuotaMb === 0
      ? "Storage limit removed — cache is unlimited."
      : cacheQuotaMb === MIN_CACHE_QUOTA_MB
        ? `Storage limit set to ${MIN_CACHE_QUOTA_MB} MB (the minimum).`
        : `Storage limit set to ${cacheQuotaMb} MB.`;
    cacheQuotaStatus.className = "status domain-status success";
    cacheQuotaStatus.hidden = false;
    setTimeout(() => { cacheQuotaStatus.hidden = true; }, 3000);
  } catch (err) {
    debugError("Settings: cache quota save failed —", err);
    cacheQuotaStatus.textContent = "Failed to save — please try again.";
    cacheQuotaStatus.className = "status domain-status error";
    cacheQuotaStatus.hidden = false;
  } finally {
    cacheQuotaSaveBtn.disabled = false;
  }
});

// ── Reference data ──────────────────────────────────────────────────

const dataRetractions = document.getElementById("data-retractions")!;
const dataRegisteredReports = document.getElementById("data-registered-reports")!;
const dataRefreshBtn = document.getElementById("data-refresh-btn") as HTMLButtonElement;
const dataRefreshLabel = document.getElementById("data-refresh-label")!;
const dataStartupToggle = document.getElementById("data-startup-toggle") as HTMLInputElement;
const dataStatusMsg = document.getElementById("data-status-msg") as HTMLParagraphElement;

function describeDataSet(set: ReferenceDataSetStatus): string {
  const entries = `${set.count.toLocaleString()} ${set.count === 1 ? "entry" : "entries"}`;
  if (set.updatedAt === null) return `${entries} · bundled with ORE`;
  return `${entries} · updated ${new Date(set.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
}

function showReferenceData(status: ReferenceDataStatus): void {
  dataRetractions.textContent = describeDataSet(status.retractions);
  dataRegisteredReports.textContent = describeDataSet(status.registeredReports);
}

function showDataStatus(msg: string, type: "success" | "error"): void {
  dataStatusMsg.textContent = msg;
  dataStatusMsg.className = `status domain-status ${type}`;
  dataStatusMsg.hidden = false;
  setTimeout(() => {
    dataStatusMsg.hidden = true;
  }, 5000);
}

const DATA_SET_NAMES: Record<keyof ReferenceDataStatus, string> = {
  retractions: "retractions",
  registeredReports: "Registered Reports",
};

safeSendMessage<ReferenceDataResponse>({ type: "FLORA_DATA_STATUS" }).catch(() => undefined).then((response) => {
  if (response?.status) showReferenceData(response.status);
  else dataRetractions.textContent = dataRegisteredReports.textContent = "Unavailable";
});

getSettings().then(({ refreshDataOnStartup }) => {
  dataStartupToggle.checked = refreshDataOnStartup;
});

dataStartupToggle.addEventListener("change", async () => {
  const refreshDataOnStartup = dataStartupToggle.checked;
  try {
    await saveSettings({ refreshDataOnStartup });
  } catch (err) {
    debugError("Settings: startup refresh save failed —", err);
    dataStartupToggle.checked = !refreshDataOnStartup;
    showDataStatus("Failed to save — please try again.", "error");
    return;
  }
  showDataStatus(
    refreshDataOnStartup
      ? "Both lists will be downloaded each time the browser starts."
      : "Both lists will be refreshed weekly.",
    "success"
  );
});

dataRefreshBtn.addEventListener("click", async () => {
  dataRefreshBtn.disabled = true;
  dataRefreshLabel.textContent = "Refreshing…";
  try {
    const response = await safeSendMessage<ReferenceDataResponse>({ type: "FLORA_REFRESH_DATA" }).catch(() => undefined);
    if (!response?.status) {
      showDataStatus("Couldn't reach ORE's background worker — try again.", "error");
      return;
    }
    showReferenceData(response.status);
    const failed = response.failed ?? [];
    showDataStatus(
      failed.length === 0
        ? "Retractions and Registered Reports are up to date."
        : `Couldn't download ${failed.map((key) => DATA_SET_NAMES[key]).join(" or ")} — the previous copy is still in use.`,
      failed.length === 0 ? "success" : "error"
    );
  } finally {
    dataRefreshBtn.disabled = false;
    dataRefreshLabel.textContent = "Refresh now";
  }
});

// ── Site categories ─────────────────────────────────────────────────

const siteStatusMsg = document.getElementById("site-status-msg") as HTMLParagraphElement;

mountSiteCategoryPicker(document.getElementById("site-categories") as HTMLDivElement, (msg) => {
  siteStatusMsg.textContent = msg;
  siteStatusMsg.className = "status domain-status success";
  siteStatusMsg.hidden = false;
  setTimeout(() => {
    siteStatusMsg.hidden = true;
  }, 3000);
});

// ── Domain blocklist ────────────────────────────────────────────────

const domainInput = document.getElementById("domain-input") as HTMLInputElement;
const addDomainBtn = document.getElementById("add-domain-btn") as HTMLButtonElement;
const domainList = document.getElementById("domain-list") as HTMLDivElement;
const domainStatusMsg = document.getElementById("domain-status-msg") as HTMLParagraphElement;

let blocked: string[] = [];

function renderBlockedList(): void {
  domainList.innerHTML = "";

  if (blocked.length === 0) {
    const empty = document.createElement("div");
    empty.className = "domain-empty";
    empty.textContent = "No sites blocked.";
    domainList.appendChild(empty);
    return;
  }

  const sorted = [...blocked].sort((a, b) => a.localeCompare(b));

  for (const domain of sorted) {
    const row = document.createElement("div");
    row.className = "domain-row";

    const label = document.createElement("span");
    label.className = "domain-name";
    label.textContent = domain;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "domain-remove";
    removeBtn.setAttribute("aria-label", "Unblock");
    removeBtn.innerHTML = "&times;";
    removeBtn.addEventListener("click", () => unblockDomain(domain));

    row.appendChild(label);
    row.appendChild(removeBtn);
    domainList.appendChild(row);
  }
}

async function unblockDomain(domain: string): Promise<void> {
  blocked = blocked.filter((d) => d !== domain);
  await saveBlockedDomains(blocked);
  renderBlockedList();
  showDomainStatus(`Unblocked ${domain}`, "success");
}

async function blockDomain(): Promise<void> {
  const raw = domainInput.value.trim().toLowerCase();
  if (!raw) return;

  // Strip protocol & path
  const domain = raw.replace(/^https?:\/\//, "").replace(/\/.*$/, "");

  if (
    !domain ||
    !/^[a-z0-9]([a-z0-9\-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9\-]*[a-z0-9])?)+$/.test(domain)
  ) {
    showDomainStatus("Invalid domain format.", "error");
    return;
  }

  if (blocked.includes(domain)) {
    showDomainStatus(`${domain} is already blocked.`, "error");
    return;
  }

  blocked.push(domain);
  await saveBlockedDomains(blocked);
  domainInput.value = "";
  renderBlockedList();
  showDomainStatus(`Blocked ${domain}`, "success");
}

function showDomainStatus(msg: string, type: "success" | "error"): void {
  domainStatusMsg.textContent = msg;
  domainStatusMsg.className = `status domain-status ${type}`;
  domainStatusMsg.hidden = false;
  setTimeout(() => {
    domainStatusMsg.hidden = true;
  }, 3000);
}

// Listeners
addDomainBtn.addEventListener("click", blockDomain);
domainInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    blockDomain();
  }
});

// Init
getBlockedDomains().then((b) => {
  blocked = b;
  renderBlockedList();
});

// ── Muted PubPeer commenters ────────────────────────────────────────

const commenterInput = document.getElementById("commenter-input") as HTMLInputElement;
const addCommenterBtn = document.getElementById("add-commenter-btn") as HTMLButtonElement;
const commenterList = document.getElementById("commenter-list") as HTMLDivElement;
const commenterStatusMsg = document.getElementById("commenter-status-msg") as HTMLParagraphElement;

let mutedCommenters: string[] = [];

function renderCommenterList(): void {
  commenterList.innerHTML = "";

  if (mutedCommenters.length === 0) {
    const empty = document.createElement("div");
    empty.className = "domain-empty";
    empty.textContent = "No commenters muted — all PubPeer comments are shown.";
    commenterList.appendChild(empty);
    return;
  }

  const sorted = [...mutedCommenters].sort((a, b) => a.localeCompare(b));

  for (const id of sorted) {
    const row = document.createElement("div");
    row.className = "domain-row";

    const label = document.createElement("span");
    label.className = "domain-name";
    label.textContent = id;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "domain-remove";
    removeBtn.setAttribute("aria-label", `Unmute ${id}`);
    removeBtn.innerHTML = "&times;";
    removeBtn.addEventListener("click", () => unmuteCommenter(id));

    row.appendChild(label);
    row.appendChild(removeBtn);
    commenterList.appendChild(row);
  }
}

async function unmuteCommenter(id: string): Promise<void> {
  mutedCommenters = mutedCommenters.filter((c) => c !== id);
  await saveHiddenCommenters(mutedCommenters);
  renderCommenterList();
  showCommenterStatus(`Unmuted ${id}`, "success");
}

async function muteCommenter(): Promise<void> {
  const id = commenterInput.value.trim();
  if (!id) return;

  if (isHiddenCommenter(id, mutedCommenters)) {
    showCommenterStatus(`${id} is already muted.`, "error");
    return;
  }

  mutedCommenters.push(id);
  await saveHiddenCommenters(mutedCommenters);
  commenterInput.value = "";
  renderCommenterList();
  showCommenterStatus(`Muted ${id}`, "success");
}

function showCommenterStatus(msg: string, type: "success" | "error"): void {
  commenterStatusMsg.textContent = msg;
  commenterStatusMsg.className = `status domain-status ${type}`;
  commenterStatusMsg.hidden = false;
  setTimeout(() => {
    commenterStatusMsg.hidden = true;
  }, 3000);
}

addCommenterBtn.addEventListener("click", muteCommenter);
commenterInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    muteCommenter();
  }
});

getHiddenCommenters().then((ids) => {
  mutedCommenters = ids;
  renderCommenterList();
});

// ── Debug mode & issue reports ──────────────────────────────────────

const debugToggle = document.getElementById("debug-toggle") as HTMLInputElement;
const debugPreview = document.getElementById("debug-preview") as HTMLPreElement;
const debugStatus = document.getElementById("debug-status") as HTMLParagraphElement;
const debugReportBtn = document.getElementById("debug-report-btn") as HTMLButtonElement;
const debugCopyBtn = document.getElementById("debug-copy-btn") as HTMLButtonElement;
const debugDownloadBtn = document.getElementById("debug-download-btn") as HTMLButtonElement;
const debugRefreshBtn = document.getElementById("debug-refresh-btn") as HTMLButtonElement;
const debugClearBtn = document.getElementById("debug-clear-btn") as HTMLButtonElement;

/** Latest rendered report — what the copy/download/issue buttons act on. */
let debugReport = "";

function showDebugStatus(msg: string, type: "success" | "error"): void {
  debugStatus.textContent = msg;
  debugStatus.className = `status domain-status ${type}`;
  debugStatus.hidden = false;
  setTimeout(() => {
    debugStatus.hidden = true;
  }, 4000);
}

async function refreshDebugReport(): Promise<DebugReportData> {
  const { text, entryCount, data } = await buildDebugReport();
  debugReport = text;
  debugPreview.textContent = text;
  debugPreview.classList.toggle("empty", entryCount === 0);
  return data;
}

async function copyDebugReport(): Promise<boolean> {
  await refreshDebugReport();
  try {
    await navigator.clipboard.writeText(debugReport);
    return true;
  } catch (err) {
    debugError("Settings: copying the debug report failed —", err);
    return false;
  }
}

isDebugEnabledAsync().then((enabled) => {
  debugToggle.checked = enabled;
});
void refreshDebugReport();

debugToggle.addEventListener("change", () => {
  setDebug(debugToggle.checked);
  showDebugStatus(
    debugToggle.checked
      ? "Debug mode on — reload a page to see ORE's progress toast."
      : "Debug mode off. Warnings and errors are still logged.",
    "success"
  );
});

debugRefreshBtn.addEventListener("click", () => {
  void refreshDebugReport().then(() => showDebugStatus("Report refreshed.", "success"));
});

debugCopyBtn.addEventListener("click", async () => {
  if (await copyDebugReport()) {
    showDebugStatus("Report copied to the clipboard.", "success");
  } else {
    showDebugStatus(
      "Couldn't reach the clipboard — select the report below and copy it manually.",
      "error"
    );
  }
});

debugDownloadBtn.addEventListener("click", async () => {
  await refreshDebugReport();
  const blob = new Blob([debugReport], { type: "text/markdown" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = debugReportFilename();
  link.click();
  URL.revokeObjectURL(url);
  showDebugStatus("Report downloaded — attach the file to your issue.", "success");
});

debugReportBtn.addEventListener("click", async () => {
  const data = await refreshDebugReport();
  const link = issueUrl({ report: data });
  const stashed = await stashIssueReport(debugReport);
  // Clipboard as well: if GitHub ever reshapes its issue form, a paste still
  // beats sending the user back here to fetch the report by hand.
  await navigator.clipboard.writeText(debugReport).catch(() => {});

  chrome.tabs.create({ url: link.url });

  const attached = link.embedded || stashed;
  showDebugStatus(
    attached
      ? "Opening a GitHub issue with the report filled in."
      : "Couldn't attach the report — it's on your clipboard, paste it into the issue.",
    attached ? "success" : "error"
  );
});

debugClearBtn.addEventListener("click", async () => {
  await clearDebugLog();
  await refreshDebugReport();
  showDebugStatus("Debug log cleared.", "success");
});

// A jump link to a collapsed card opens it.
for (const link of document.querySelectorAll<HTMLAnchorElement>(".section-nav a")) {
  link.addEventListener("click", () => {
    const target = document.querySelector(link.hash);
    if (target instanceof HTMLDetailsElement) target.open = true;
  });
}

const reviewLinksToggle = document.getElementById("review-links-toggle") as HTMLInputElement;
const reviewLinksStatus = document.getElementById("review-links-status") as HTMLElement;

reviewLinksToggle.disabled = true;
getSettings()
  .then(({ reviewLinks }) => {
    reviewLinksToggle.checked = reviewLinks;
  })
  .finally(() => {
    reviewLinksToggle.disabled = false;
  });

reviewLinksToggle.addEventListener("change", async () => {
  const reviewLinks = reviewLinksToggle.checked;
  try {
    await saveSettings({ reviewLinks });
  } catch (err) {
    debugError("Settings: review links save failed —", err);
    reviewLinksToggle.checked = !reviewLinks;
    reviewLinksStatus.textContent = "Failed to save — please try again.";
    reviewLinksStatus.className = "status domain-status error";
    reviewLinksStatus.hidden = false;
    return;
  }
  reviewLinksStatus.hidden = true;
});
