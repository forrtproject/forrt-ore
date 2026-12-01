import {
  getBlockedDomains,
  saveBlockedDomains,
  isDomainBlocked,
  getSnooze,
  clearSnooze,
  snoozeDomain,
  snoozeEverywhere,
  getGlobalSnooze,
} from "../shared/domains";
import {SNOOZE_CHOICES, formatSnoozeEnd} from "../shared/snooze-durations";
import { debugError, debugWarn, isDebugEnabledAsync, isTestingBuild, setDebug, type DebugLogEntry } from "../shared/debug";
import { buildDebugReport, issueUrl, stashIssueReport } from "../shared/debug-report";
import { getSettings, saveSettings } from "../shared/settings";
import { openTourSample } from "../shared/tour-sample";
import type { PageFindings, PageStateResponse, ResultFindings } from "../shared/messages";

const TOUR_CHECKING_DELAY_MS = 300;
const FINDINGS_POLL_MS = 1000;
const FINDINGS_SLOW_POLL_MS = 5000;
const FINDINGS_FAST_POLLS = 30;

const TOUR_HELP = {
  checking: {
    title: "Still checking this page",
    text: "The tour starts as soon as ORE has finished.",
  },
  "no-pills": {
    title: "No pills on this page",
    text: "The tour points out ORE's pills. Try it on a sample article (opens in a new tab).",
  },
  "not-running": {
    title: "ORE isn't running on this tab",
    text: "The tab was probably open before ORE was installed or updated. Reload it, or try a sample article.",
  },
  unavailable: {
    title: "ORE can't run on browser pages",
    text: "Try the tour on a sample article (opens in a new tab).",
  },
  paused: {
    title: "ORE is off on this page",
    text: "It's hidden, snoozed or turned off here. Turn it back on above, or try a sample article.",
  },
} as const;

const domainEl = document.getElementById("current-domain")!;
const blockBtn = document.getElementById("block-btn")!;
const blockLabel = document.getElementById("block-btn-label")!;
const blockSub = document.getElementById("block-btn-sub")!;
const snoozeNote = document.getElementById("snooze-note")!;
const resumeBtn = document.getElementById("resume-btn")!;
const snoozeBtn = document.getElementById("snooze-btn")!;
const snoozeOptions = document.getElementById("snooze-options")!;
const snoozeDurations = document.getElementById("snooze-durations")!;
const snoozeScopeSite = document.getElementById("snooze-scope-site")!;
const snoozeScopeAll = document.getElementById("snooze-scope-all")!;
const hideBtn = document.getElementById("hide-btn")!;
const hideLabel = document.getElementById("hide-btn-label")!;
const hideSub = document.getElementById("hide-btn-sub")!;
const pageTourBtn = document.getElementById("page-tour-btn")!;
const tourBtn = document.getElementById("tour-btn")!;
const optionsBtn = document.getElementById("options-btn")!;
const reportBtn = document.getElementById("report-btn")!;
const debugToggle = document.getElementById("debug-toggle") as HTMLInputElement;
const debugHint = document.getElementById("debug-hint")!;
const logCopyRow = document.getElementById("log-copy-row")!;
const debugStateChip = document.getElementById("debug-state-chip")!;
const logCopyToggle = document.getElementById("log-copy-toggle") as HTMLInputElement;
const screenshotRow = document.getElementById("screenshot-row")!;
const screenshotToggle = document.getElementById("screenshot-toggle") as HTMLInputElement;
const tourHelp = document.getElementById("tour-help")!;
const tourHelpTitle = document.getElementById("tour-help-title")!;
const tourHelpText = document.getElementById("tour-help-text")!;
const tourSampleBtn = document.getElementById("tour-sample-btn")!;
const tourReloadBtn = document.getElementById("tour-reload-btn")!;
const tourDismissBtn = document.getElementById("tour-dismiss-btn")!;
const statusEl = document.getElementById("popup-status")!;
const findingsEl = document.getElementById("page-findings")!;
const findingsList = document.getElementById("page-findings-list")!;
const openReportBtn = document.getElementById("open-report-btn")!;
const versionEl = document.getElementById("popup-version")!;

const extensionVersion = chrome.runtime.getManifest().version;
versionEl.textContent = `v${extensionVersion}`;
versionEl.title = `Extension version ${extensionVersion}`;
document.getElementById("testing-banner")!.hidden = !isTestingBuild();

let currentDomain = "";
let blocked = false;
let snoozedUntil: number | null = null;
let globalSnoozeUntil: number | null = null;
let snoozeAllSites = false;
let hidden = false;
let debugOn = false;
let activeTabId: number | undefined;
let activeWindowId: number | undefined;
let pendingTourStart: object | null = null;
let findings: PageFindings | null = null;
let results: ResultFindings | null = null;
let findingsPolls = 0;
let findingsPollTimer: ReturnType<typeof setTimeout> | undefined;

reportBtn.style.display = "none";

function showStatus(msg: string, type: "success" | "error"): void {
  statusEl.textContent = msg;
  statusEl.className = `popup-status ${type}`;
  statusEl.hidden = false;
  setTimeout(() => {
    statusEl.hidden = true;
  }, 2500);
}

function updateBlockUI(): void {
  blockLabel.textContent = blocked ? "Turn on for this site" : "Turn off on this site";
  blockSub.hidden = blocked;
  blockBtn.classList.toggle("is-blocked", blocked);
  renderFindings();
}

function updateSnoozeUI(): void {
  const paused = snoozedUntil !== null;
  snoozeNote.hidden = !paused;
  resumeBtn.hidden = !paused;
  snoozeBtn.hidden = paused;
  if (paused) {
    snoozeNote.textContent = globalSnoozeUntil === null
      ? `Paused until ${formatSnoozeEnd(snoozedUntil!)}`
      : globalSnoozeUntil >= snoozedUntil!
      ? `Paused on all sites until ${formatSnoozeEnd(globalSnoozeUntil)}`
      : `Paused here until ${formatSnoozeEnd(snoozedUntil!)}, on all sites until ${formatSnoozeEnd(globalSnoozeUntil)}`;
    closeSnoozeOptions();
  }
  renderFindings();
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

type Part = { text: string; tone?: "retracted" | "concern" };

function articleParts(f: PageFindings): Part[] {
  const a = f.article!;
  const parts: Part[] = [];
  if (a.retracted) parts.push({ text: "Retracted", tone: "retracted" });
  if (a.concern) parts.push({ text: "Expression of concern", tone: "concern" });
  if (a.replications) parts.push({ text: plural(a.replications, "replication study", "replication studies") });
  if (a.reproductions) parts.push({ text: plural(a.reproductions, "reproduction", "reproductions") });
  if (a.originals) parts.push({ text: `Replicates ${plural(a.originals, "original study", "original studies")}` });
  if (a.pubpeerComments) parts.push({ text: plural(a.pubpeerComments, "PubPeer comment", "PubPeer comments") });
  if (f.checking && parts.length === 0) return [{ text: "Checking…" }];
  if (a.incomplete) parts.push({ text: "some checks unavailable" });
  else if (parts.length === 0) parts.push({ text: "No replications, retractions or PubPeer comments found" });
  return parts;
}

function otherParts(f: PageFindings): Part[] {
  const o = f.others;
  const parts: Part[] = [
    { text: o.checked < o.papers ? `Checking… ${o.checked} of ${o.papers}` : `${o.papers} checked` },
  ];
  if (o.retracted) parts.push({ text: `${o.retracted} retracted`, tone: "retracted" });
  if (o.concern) parts.push({ text: `${o.concern} with an expression of concern`, tone: "concern" });
  if (o.replications) parts.push({ text: `${o.replications} with replication studies` });
  if (o.pubpeer) parts.push({ text: `${o.pubpeer} discussed on PubPeer` });
  if (o.unavailable) parts.push({ text: `${o.unavailable} not fully checked` });
  else if (parts.length === 1 && o.checked >= o.papers && !f.checking) parts.push({ text: "no findings" });
  return parts;
}

function appendScope(label: string, parts: Part[]): void {
  const scope = document.createElement("div");
  scope.className = "popup-findings-scope";
  const name = document.createElement("span");
  name.className = "popup-findings-label";
  name.textContent = label;
  const line = document.createElement("span");
  line.className = "popup-findings-text";
  parts.forEach((part, i) => {
    if (i > 0) line.append(" · ");
    const piece = document.createElement("span");
    if (part.tone) piece.className = `popup-findings-${part.tone}`;
    piece.textContent = part.text;
    line.append(piece);
  });
  scope.append(name, line);
  findingsList.append(scope);
}

/** The summary of what ORE found on this page; hidden while ORE is paused or has nothing to report. */
function renderFindings(): void {
  findingsList.replaceChildren();
  openReportBtn.hidden = true;
  findingsEl.hidden = true;
  if (!currentDomain || blocked || snoozedUntil !== null || hidden) return;
  if (results) {
    if (results.papers === 0) return;
    const parts: Part[] = [{ text: results.checking ? `Checking ${results.papers}…` : `${results.papers} checked` }];
    if (results.flagged) parts.push({ text: `${results.flagged} with findings` });
    if (results.incomplete) parts.push({ text: "some checks unavailable" });
    else if (!results.flagged && !results.checking) parts.push({ text: "no findings" });
    appendScope("Search results", parts);
  } else if (findings) {
    if (findings.article) appendScope("This article", articleParts(findings));
    if (findings.others.papers > 0) {
      appendScope(findings.article ? "References" : "On this page", otherParts(findings));
    }
    if (findingsList.childElementCount === 0) return;
    openReportBtn.hidden = !findings.panel;
  } else {
    return;
  }
  findingsEl.hidden = false;
}

/** Ask the content script for hidden state and findings; keep asking while it is still checking. */
async function refreshPageState(): Promise<void> {
  if (activeTabId == null) return;
  clearTimeout(findingsPollTimer);
  findingsPollTimer = undefined;
  try {
    const response = await chrome.tabs.sendMessage(activeTabId, { type: "FLORA_GET_STATE" }) as PageStateResponse | undefined;
    findings = response?.findings ?? null;
    results = response?.results ?? null;
    if (!!response?.hidden !== hidden) {
      hidden = !!response?.hidden;
      updateHideUI();
    } else {
      renderFindings();
    }
  } catch (err) {
    // Expected on pages ORE doesn't run on; only useful when chasing a report.
    debugWarn("Popup: no content script on this tab —", err);
    findings = null;
    results = null;
    renderFindings();
    return;
  }
  if (findings?.checking || results?.checking) {
    clearTimeout(findingsPollTimer);
    findingsPollTimer = setTimeout(() => void refreshPageState(), findingsPolls++ < FINDINGS_FAST_POLLS ? FINDINGS_POLL_MS : FINDINGS_SLOW_POLL_MS);
  } else {
    findingsPolls = 0;
  }
}

function closeSnoozeOptions(): void {
  snoozeOptions.hidden = true;
  snoozeBtn.setAttribute("aria-expanded", "false");
}

function reportSnoozeState(until: number | null): void {
  if (activeTabId == null) return;
  try {
    chrome.runtime
      .sendMessage({type: "FLORA_ACTIVE_STATE", active: false, snoozedUntil: until, blocked, tabId: activeTabId})
      ?.catch(() => {});
  } catch {}
}

function setSnoozeScope(allSites: boolean): void {
  snoozeAllSites = allSites;
  snoozeScopeSite.setAttribute("aria-checked", String(!allSites));
  snoozeScopeAll.setAttribute("aria-checked", String(allSites));
  snoozeScopeSite.tabIndex = allSites ? -1 : 0;
  snoozeScopeAll.tabIndex = allSites ? 0 : -1;
}

function onSnoozeScopeKey(e: KeyboardEvent): void {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const allSites = e.key === "Home" ? false : e.key === "End" ? true : !snoozeAllSites;
  setSnoozeScope(allSites);
  (allSites ? snoozeScopeAll : snoozeScopeSite).focus();
}

function buildSnoozeOptions(): void {
  snoozeScopeSite.addEventListener("click", () => setSnoozeScope(false));
  snoozeScopeAll.addEventListener("click", () => setSnoozeScope(true));
  snoozeScopeSite.addEventListener("keydown", onSnoozeScopeKey);
  snoozeScopeAll.addEventListener("keydown", onSnoozeScopeKey);
  for (const choice of SNOOZE_CHOICES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "popup-snooze-choice";
    button.textContent = choice.label;
    button.addEventListener("click", async () => {
      if (!currentDomain) return;
      const allSites = snoozeAllSites;
      const until = allSites
        ? await snoozeEverywhere(choice.durationMs())
        : await snoozeDomain(currentDomain, choice.durationMs());
      snoozedUntil = await getSnooze(currentDomain) ?? until;
      globalSnoozeUntil = await getGlobalSnooze();
      updateSnoozeUI();
      const cleared = await tearDownFloraOnPage();
      if (cleared) {
        hidden = true;
        updateHideUI();
      }
      reportSnoozeState(snoozedUntil);
      showStatus(`Snoozed${allSites ? " on all sites" : ""} until ${formatSnoozeEnd(until)}`, "success");
    });
    snoozeDurations.appendChild(button);
  }
}

function updateHideUI(): void {
  hideLabel.textContent = hidden ? "Show on this page" : "Hide on this page";
  hideSub.hidden = hidden;
  hideBtn.classList.toggle("is-hidden", hidden);
  renderFindings();
}

function updateDebugUI(): void {
  debugToggle.checked = debugOn;
  debugHint.textContent = debugOn
    ? "On. Reload the page to see ORE's progress and record a detailed log."
    : "Shows ORE's progress on each page and adds a detailed log to issue reports.";
  logCopyRow.hidden = !debugOn;
  debugStateChip.hidden = !debugOn;
}

async function init(): Promise<void> {
  buildSnoozeOptions();
  debugOn = await isDebugEnabledAsync();
  const settings = await getSettings();
  logCopyToggle.checked = settings.offerLogCopyAfterPass;
  screenshotToggle.checked = settings.attachScreenshot;
  updateDebugUI();

  const requested = new URLSearchParams(location.search).get("tabId");
  const tab = requested && /^\d+$/.test(requested)
    ? await chrome.tabs.get(Number(requested)).catch(() => undefined)
    : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.url) {
    domainEl.textContent = "No active page";
    snoozeBtn.style.display = "none";
    blockBtn.style.display = "none";
    hideBtn.style.display = "none";
    reportBtn.style.display = "none";
    return;
  }

  activeTabId = tab.id;
  activeWindowId = tab.windowId;

  try {
    const url = new URL(tab.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      domainEl.textContent = "Internal page";
      snoozeBtn.style.display = "none";
      blockBtn.style.display = "none";
      hideBtn.style.display = "none";
      reportBtn.style.display = "none";
      return;
    }
    currentDomain = url.hostname;
    domainEl.textContent = currentDomain;
  } catch {
    domainEl.textContent = "Internal page";
    snoozeBtn.style.display = "none";
    blockBtn.style.display = "none";
    hideBtn.style.display = "none";
    reportBtn.style.display = "none";
    return;
  }

  blocked = await isDomainBlocked(currentDomain);
  updateBlockUI();
  snoozedUntil = await getSnooze(currentDomain);
  globalSnoozeUntil = await getGlobalSnooze();
  updateSnoozeUI();
  reportBtn.style.display = "";
  screenshotRow.hidden = false;

  // Ask the content script whether UI is currently hidden, and what it found
  await refreshPageState();
}

async function tearDownFloraOnPage(): Promise<boolean> {
  if (activeTabId == null) return false;
  try {
    await chrome.tabs.sendMessage(activeTabId, { type: "FLORA_HIDE_UI" });
    return true;
  } catch (err) {
    debugWarn("Popup: could not clear ORE from the page —", err);
    return false;
  }
}

// Block / unblock the current domain
blockBtn.addEventListener("click", async () => {
  if (!currentDomain) return;

  const domains = await getBlockedDomains();

  if (blocked) {
    const updated = domains.filter((d) => d !== currentDomain);
    await saveBlockedDomains(updated);
    blocked = await isDomainBlocked(currentDomain);
    reportSnoozeState(snoozedUntil);
    showStatus(blocked
        ? `${currentDomain} is still turned off by a blocked parent domain or site category — edit it in Settings`
        : `Unblocked ${currentDomain} — reload to apply`, blocked ? "error" : "success");
  } else {
    if (!domains.includes(currentDomain)) {
      domains.push(currentDomain);
      await saveBlockedDomains(domains);
    }
    blocked = true;
    reportSnoozeState(null);
    const cleared = await tearDownFloraOnPage();
    if (cleared) {
      hidden = true;
      updateHideUI();
    }
    showStatus(
      cleared ? `Blocked ${currentDomain}` : `Blocked ${currentDomain} — reload to apply`,
      "success"
    );
  }

  updateBlockUI();
});

snoozeBtn.addEventListener("click", () => {
  const open = !snoozeOptions.hidden;
  snoozeOptions.hidden = open;
  snoozeBtn.setAttribute("aria-expanded", String(!open));
});

// End a temporary pause on the current domain
resumeBtn.addEventListener("click", async () => {
  if (!currentDomain) return;

  const wasEverywhere = globalSnoozeUntil !== null;
  await clearSnooze(currentDomain);
  snoozedUntil = null;
  globalSnoozeUntil = null;
  updateSnoozeUI();
  reportSnoozeState(null);
  showStatus(`Resumed on ${wasEverywhere ? `${currentDomain} and all sites` : currentDomain} — reload to apply`, "success");
});

// Toggle FLoRA UI visibility on the current page (session only)
hideBtn.addEventListener("click", async () => {
  if (activeTabId == null) return;

  const messageType = hidden ? "FLORA_SHOW_UI" : "FLORA_HIDE_UI";

  try {
    await chrome.tabs.sendMessage(activeTabId, { type: messageType });
    hidden = !hidden;
    updateHideUI();
    showStatus(hidden ? "Hidden until page refresh" : "ORE restored", "success");
    // Showing ORE again brings back its panel and findings; ask for them afresh.
    if (!hidden) void refreshPageState();
  } catch (err) {
    debugWarn("Popup: hide/show message failed —", err);
    showStatus("Nothing from ORE on this page", "error");
  }
});

// Toggle debug logging
debugToggle.addEventListener("change", () => {
  debugOn = debugToggle.checked;
  setDebug(debugOn);
  updateDebugUI();
  showStatus(
    debugOn ? "Debug mode on — reload the page to see ORE's progress" : "Debug mode off",
    "success"
  );
});

screenshotToggle.addEventListener("change", () => {
  void saveSettings({ attachScreenshot: screenshotToggle.checked });
});

async function captureScreenshot(): Promise<string | undefined> {
  if (activeWindowId == null) return undefined;
  try {
    const [visible] = await chrome.tabs.query({ active: true, windowId: activeWindowId });
    if (visible?.id !== activeTabId) return undefined;
    return await chrome.tabs.captureVisibleTab(activeWindowId, { format: "png" });
  } catch (err) {
    debugWarn("Popup: screenshot capture failed —", err);
    return undefined;
  }
}

async function pageEntries(): Promise<DebugLogEntry[]> {
  if (activeTabId == null) return [];
  try {
    const reply = await chrome.tabs.sendMessage(activeTabId, { type: "FLORA_GET_RECENT_LOG" }) as { entries?: DebugLogEntry[] } | undefined;
    return Array.isArray(reply?.entries) ? reply.entries : [];
  } catch {
    return [];
  }
}

// Keep a one-line "Copy log" toast up after each pass (debug mode only)
logCopyToggle.addEventListener("change", () => {
  void saveSettings({ offerLogCopyAfterPass: logCopyToggle.checked });
});

// Report an issue on the current domain. The report is parked in the service
// worker, and the content script on the issue form fills it into the body — the
// log can't ride in the URL, GitHub rejects issue links that long. It also goes
// to the clipboard so a failed autofill is still one paste away.
reportBtn.addEventListener("click", async () => {
  if (!currentDomain) return;

  let attached = false;
  let link = issueUrl({ domain: currentDomain });

  try {
    const screenshot = screenshotToggle.checked ? await captureScreenshot() : undefined;
    const { text, data } = await buildDebugReport({ pageUrl: currentDomain, pageEntries: await pageEntries() });
    link = issueUrl({ domain: currentDomain, report: data });
    // Park the full log even when the URL already carries a trimmed one: the
    // issue form upgrades it in place if it can.
    const stashed = await stashIssueReport(text, screenshot);
    attached = link.embedded || stashed;
    await navigator.clipboard.writeText(text).catch(() => {});
  } catch (err) {
    debugError("Popup: building the debug report failed —", err);
  }

  chrome.tabs.create({ url: link.url });

  if (!attached) {
    showStatus("Couldn't attach the log — grab it from Settings", "error");
    return;
  }
  window.close();
});

function showTourHelp(kind: keyof typeof TOUR_HELP): void {
  tourHelpTitle.textContent = TOUR_HELP[kind].title;
  tourHelpText.textContent = TOUR_HELP[kind].text;
  tourSampleBtn.hidden = kind === "checking";
  tourReloadBtn.hidden = kind !== "not-running";
  tourHelp.hidden = false;
  (tourSampleBtn.hidden ? tourDismissBtn : tourSampleBtn).focus();
}

function closeTourHelp(): void {
  tourHelp.hidden = true;
  pageTourBtn.focus();
  if (pendingTourStart && activeTabId != null) {
    pendingTourStart = null;
    chrome.tabs.sendMessage(activeTabId, { type: "FLORA_CANCEL_PAGE_TOUR_START" }).catch(() => {});
  }
}

pageTourBtn.addEventListener("click", async () => {
  await ready;
  if (activeTabId == null || !currentDomain) {
    showTourHelp("unavailable");
    return;
  }
  const request = {};
  pendingTourStart = request;
  const checking = setTimeout(() => {
    if (pendingTourStart === request) showTourHelp("checking");
  }, TOUR_CHECKING_DELAY_MS);
  try {
    const response = await chrome.tabs.sendMessage(activeTabId, { type: "FLORA_START_PAGE_TOUR" }) as { started?: boolean } | undefined;
    if (pendingTourStart !== request) return;
    pendingTourStart = null;
    if (response?.started) {
      window.close();
      return;
    }
    showTourHelp(blocked || snoozedUntil !== null || hidden ? "paused" : "no-pills");
  } catch (err) {
    debugWarn("Popup: page tour message failed —", err);
    if (pendingTourStart !== request) return;
    pendingTourStart = null;
    showTourHelp("not-running");
  } finally {
    clearTimeout(checking);
  }
});

tourSampleBtn.addEventListener("click", async () => {
  try {
    await openTourSample();
    window.close();
  } catch (err) {
    debugError("Popup: could not open the sample article —", err);
    closeTourHelp();
    showStatus("Couldn't open the sample article", "error");
  }
});

tourReloadBtn.addEventListener("click", async () => {
  if (activeTabId != null) await chrome.tabs.reload(activeTabId);
  window.close();
});

tourDismissBtn.addEventListener("click", closeTourHelp);

tourHelp.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeTourHelp();
});

openReportBtn.addEventListener("click", async () => {
  if (activeTabId == null) return;
  try {
    const reply = await chrome.tabs.sendMessage(activeTabId, { type: "FLORA_OPEN_PANEL" }) as { opened?: boolean } | undefined;
    if (reply?.opened) {
      window.close();
      return;
    }
  } catch (err) {
    debugWarn("Popup: open report message failed —", err);
  }
  showStatus("Couldn't open the report on this page", "error");
});

// Open walkthrough
tourBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("dist/walkthrough.html") });
  window.close();
});

// Open settings page
optionsBtn.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

const ready = init().catch((err) => {
  debugError("Popup: init failed —", err);
  domainEl.textContent = "Couldn't read this tab";
  showStatus("ORE couldn't start — see Settings to report it", "error");
});
