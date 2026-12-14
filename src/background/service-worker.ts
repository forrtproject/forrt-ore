import {SharedRequest} from "@shared/shared-request";
import {collectDebugReport, isIssueFormUrl, issueUrl, renderDebugReport} from "@shared/debug-report";
import {pageFingerprint} from "@shared/page-identity";
import {formatSnoozeEnd} from "@shared/snooze-durations";
import {cancelWorkerRequest, runWorkerRequest, fetchWithDeadline} from "@shared/work-cancellation";
import {LocalCache, MONTH_MS} from "@shared/cache";
import {installCacheBudget} from "@shared/cache-budget";
import {createDoiSet, lookupDOIs} from "@shared/flora-api";
import {RET_COUNT_KEY, RET_MAP_KEY, RET_SYNC_TIME_KEY, RR_MAP_KEY, RR_SYNC_TIME_KEY, registeredReportsSync, retractionEntryCount, validRegisteredReportMap, storageSync, type RetractionMaps} from "@shared/data-extract";
import {getSettings} from "@shared/settings";
import type {DoiString, ReplicationResult, RetractionResponse} from "@shared/types";
import type {RegisteredReport, RegisteredReportMap} from "@shared/registered-reports";
import {LookupResponse, RetractionCheckResponse, RegisteredReportCheckResponse, SheetFetchResponse, AugmentResponse, AugmentRequest, PmcResolveResponse, OpenAlexResolveResponse, ReviewLookupResponse, SemanticScholarResolveResponse, CreateSetResponse, type ScanState} from "@shared/messages";
import {isLookupRequest, isRetractionCheckRequest, isRegisteredReportCheckRequest, isSheetFetchRequest, isAugmentRequest, isPmcResolveRequest, isOpenAlexResolveRequest, isReviewLookupRequest, isSemanticScholarResolveRequest, isDebugEntriesRequest, isStashReportRequest, isTakeReportRequest, isCreateSetRequest, isScanStateMessage, isReferenceDataRequest, type TakeReportResponse, type ReferenceDataResponse, type ReferenceDataStatus} from "@shared/messages";
import {augmentDOIsDetailed, currentOpenAlexTitleLimit, type AugmentSource} from "@shared/doi-augment";
import {resolvePmcIds, type NcbiIdType} from "@shared/pmc-resolve";
import {resolveOpenAlexIds} from "@shared/openalex-resolve";
import {lookupReviewsForDois} from "@shared/review-links";
import {resolveSemanticScholarIds} from "@shared/semanticscholar-resolve";
import {appendDebugEntries, installDebugLogStore, MAX_LOG_ENTRIES} from "@shared/debug-log";
import {debugError, debugLog, debugWarn, isDebugEnabledAsync, isTestingBuild, type DebugLogEntry, type RuntimeErrorInfo} from "@shared/debug";
import {isFeedbackPromptRequest, type FeedbackPromptResponse, type FeedbackPromptStep} from "@shared/messages";
import {extractPubPeerComments, isPubPeerCommentsRequest, pubPeerThreadUrl, type PubPeerCommentsResponse} from "@shared/pubpeer-comments";
import {isReportPdfRequest, type ReportPdfResponse} from "@shared/messages";
import {readPayload} from "@shared/report";
import {buildReportPdf, reportPdfFilename} from "@shared/report-pdf";

// The worker-wide manager budgets all providers together.
const cache = new LocalCache<ReplicationResult>("flora", 0);
// A separate namespace keeps legacy, potentially permanent null entries ignored.
// Both caches share the worker-wide provider budget through the flora: prefix.
const noMatchCache = new LocalCache<never>("flora:no-match", 0);
const NO_MATCH_TTL_MS = 5 * 60_000;
installCacheBudget();

// The worker owns the debug log: its own entries are stored directly, and
// every other context ships batches here via FLORA_DEBUG_ENTRIES.
installDebugLogStore();
// A wake-up marker: with the log open, gaps between a page's request and this
// line show how long Chrome took to start the worker. Logged once the debug
// flag has been read — a top-level debugLog runs before that and is dropped.
isDebugEnabledAsync().then(() => debugLog("Worker started")).catch(() => {});

// Drop the in-memory retraction source when its storage entry changes.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && RET_MAP_KEY in changes) {
        retractionGeneration++;
        cachedRetractionSource = null;
        retractionSourceLoad = null;
    }
    if (area === "local" && RR_MAP_KEY in changes) registeredReportsLoad = null;
});

// ── Toolbar icon: the manifest supplies the gray default. A tab whose content
// script reports itself active gets the maroon variant; one that reports
// inactive mid-page (a paused search site) gets gray back, as does a finished
// scan with no flags: only a flag count earns colour. Chrome clears
// tab-specific icons on navigation, so leaving a site returns to the default
// on its own. Icons are rendered by scripts/make-icons.ts.
const ICONS = {
    active: { 16: "/dist/icons/maroon-16.png", 32: "/dist/icons/maroon-32.png" },
    inactive: { 16: "/dist/icons/gray-16.png", 32: "/dist/icons/gray-32.png" },
    blocked: { 16: "/dist/icons/blocked-16.png", 32: "/dist/icons/blocked-32.png" },
};
const BADGE_COLOURS = { snoozed: "#853953", scanning: "#5f6368", flagged: "#853953", incomplete: "#b45309", error: "#b91c1c" };
const INCOMPLETE_NOTE = " — some checks unavailable, results incomplete";
const TAB_ERROR_PREFIX = "flora_tab_error:";

interface TabError { pageUrl: string; pageKey: string; error: RuntimeErrorInfo; entries: DebugLogEntry[] }

const tabPaints = new Map<number, number>();

function paintTab(tabId: number, path: Record<number, string>, title: string, badge = "", colour = ""): void {
    tabPaints.set(tabId, (tabPaints.get(tabId) ?? 0) + 1);
    chrome.action.setIcon({ tabId, path }).catch(() => {});
    chrome.action.setTitle({ tabId, title: isTestingBuild() ? `${title} (Testing)` : title }).catch(() => {});
    chrome.action.setBadgeText?.({ tabId, text: badge })?.catch?.(() => {});
    if (!badge || !colour) return;
    chrome.action.setBadgeBackgroundColor?.({ tabId, color: colour })?.catch?.(() => {});
    chrome.action.setBadgeTextColor?.({ tabId, color: "#ffffff" })?.catch?.(() => {});
}

function papersText(n: number): string {
    return `${n} ${n === 1 ? "paper" : "papers"}`;
}

function defaultPopup(): string {
    try {
        return chrome.runtime.getManifest().action?.default_popup ?? "dist/popup.html";
    } catch {
        return "dist/popup.html";
    }
}

function leaveErrorState(tabId: number): Promise<void> {
    chrome.storage.session.remove(TAB_ERROR_PREFIX + tabId).catch(() => {});
    return Promise.resolve(chrome.action.setPopup?.({ tabId, popup: defaultPopup() })).then(() => {}, () => {});
}

function clearTabError(tabId: number): Promise<void> {
    paintTab(tabId, ICONS.inactive, "FORRT ORE");
    return leaveErrorState(tabId);
}

async function showPopup(tabId: number): Promise<void> {
    try {
        if (chrome.action.openPopup) {
            await chrome.action.openPopup();
            return;
        }
    } catch {}
    const url = chrome.runtime.getURL(`${defaultPopup()}?tabId=${tabId}`);
    await chrome.tabs.create({ url }).catch((err) => debugError("Toolbar: could not open the popup —", err));
}

function mergeEntries(current: DebugLogEntry[], captured: DebugLogEntry[]): DebugLogEntry[] {
    const keyOf = (e: DebugLogEntry) => `${e.t}|${e.level}|${e.ctx}|${e.msg}`;
    const seen = new Set(current.map(keyOf));
    const extra = captured.filter((e) => !seen.has(keyOf(e)));
    return extra.length === 0 ? current : [...current, ...extra].sort((a, b) => a.t - b.t).slice(-MAX_LOG_ENTRIES);
}

function setTabIcon(tabId: number, active: boolean, snoozedUntil?: number | null, blocked = false): void {
    leaveErrorState(tabId);
    const snoozed = !blocked && typeof snoozedUntil === "number";
    paintTab(
        tabId,
        blocked ? ICONS.blocked : active ? ICONS.active : ICONS.inactive,
        blocked ? "FORRT ORE — turned off on this domain"
            : snoozed ? `FORRT ORE — snoozed here until ${formatSnoozeEnd(snoozedUntil as number)}`
            : active ? "FORRT ORE — active on this page" : "FORRT ORE — inactive on this page",
        snoozed ? "Zz" : "",
        BADGE_COLOURS.snoozed,
    );
}

function setTabScanState(tabId: number, state: ScanState): void {
    if (state.phase === "error") {
        const stored: TabError = { pageUrl: state.pageUrl, pageKey: state.pageKey, error: state.error, entries: state.entries };
        chrome.storage.session.set({ [TAB_ERROR_PREFIX + tabId]: stored }).catch(() => {});
        chrome.action.setPopup?.({ tabId, popup: "" })?.catch?.(() => {});
        paintTab(tabId, ICONS.inactive, "FORRT ORE — something went wrong. Click to report a bug", "!", BADGE_COLOURS.error);
        return;
    }
    leaveErrorState(tabId);
    if (state.phase === "scanning") {
        paintTab(tabId, ICONS.inactive,
            state.papers > 0 ? `FORRT ORE — checking ${papersText(state.papers)}…` : "FORRT ORE — checking this page…",
            "…", BADGE_COLOURS.scanning);
        return;
    }
    const note = state.incomplete ? INCOMPLETE_NOTE : "";
    if (state.flagged > 0) {
        paintTab(tabId, ICONS.active, `FORRT ORE — ${papersText(state.flagged)} flagged${note}`,
            state.flagged > 99 ? "99+" : String(state.flagged),
            state.incomplete ? BADGE_COLOURS.incomplete : BADGE_COLOURS.flagged);
    } else {
        paintTab(tabId, ICONS.inactive, `FORRT ORE — no flags: checked ${papersText(state.papers)}${note}`,
            state.incomplete ? "!" : "", BADGE_COLOURS.incomplete);
    }
}

function hostOf(url: string): string | null {
    try { return new URL(url).hostname || null; } catch { return null; }
}

function samePage(stored: TabError, url: string): boolean {
    return stored.pageKey === pageFingerprint(url);
}

async function captureForReport(windowId: number | undefined): Promise<string | undefined> {
    if (windowId == null) return undefined;
    try {
        if (!(await getSettings()).attachScreenshot) return undefined;
        return await chrome.tabs.captureVisibleTab(windowId, {format: "png"});
    } catch (err) {
        debugWarn("Toolbar: screenshot capture failed —", err);
        return undefined;
    }
}

async function openTabErrorIssue(tabId: number, tabUrl: string | undefined, windowId?: number): Promise<void> {
    const key = TAB_ERROR_PREFIX + tabId;
    const raw = await chrome.storage.session.get(key).catch(() => ({})) as Record<string, TabError | undefined>;
    const stored = raw[key];
    if (!stored || (tabUrl && !samePage(stored, tabUrl))) {
        await clearTabError(tabId);
        await showPopup(tabId);
        return;
    }
    const domain = hostOf(stored.pageUrl);
    let url = issueUrl({ domain, error: stored.error }).url;
    const screenshot = captureForReport(windowId);
    try {
        const data = await collectDebugReport({ pageUrl: stored.pageUrl, error: stored.error });
        data.entries = mergeEntries(data.entries, stored.entries);
        url = issueUrl({ domain, report: data, error: stored.error }).url;
        await stashReport(renderDebugReport(data), await screenshot);
    } catch (err) {
        debugError("Toolbar: building the error report failed —", err);
    }
    chrome.tabs.create({ url }).catch((err) => debugError("Toolbar: could not open the issue form —", err));
}

chrome.action.onClicked.addListener((tab) => {
    if (tab.id != null) void openTabErrorIssue(tab.id, tab.url, tab.windowId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    const url = changeInfo.url;
    if (!url) return;
    const key = TAB_ERROR_PREFIX + tabId;
    const paints = tabPaints.get(tabId);
    chrome.storage.session.get(key).then((raw) => {
        const stored = (raw as Record<string, TabError | undefined>)[key];
        if (stored && !samePage(stored, url) && tabPaints.get(tabId) === paints) void clearTabError(tabId);
    }).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
    tabPaints.delete(tabId);
    chrome.storage.session.remove(TAB_ERROR_PREFIX + tabId).catch(() => {});
});

// Open the walkthrough on first install and seed retraction data immediately.
chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason === "install") {
        chrome.tabs.create({ url: chrome.runtime.getURL("dist/walkthrough.html") });
    }
    syncRetractionsInfo().catch((err) => debugError("Retractions: sync failed —", err));
    syncRegisteredReports().catch((err) => debugError("Registered Reports: sync failed —", err));
});

chrome.runtime.onUpdateAvailable.addListener(() => chrome.runtime.reload());

chrome.runtime.onStartup.addListener(() => {
    getSettings()
        .then(({refreshDataOnStartup}) => refreshDataOnStartup
            ? refreshReferenceData().then(() => {})
            : Promise.all([syncRetractionsInfo(), syncRegisteredReports()]).then(() => {}))
        .catch((err) => debugError("Reference data: startup sync failed —", err));
});

const RETRACTION_SYNC_ALARM = "flora-retraction-sync";

async function ensureRetractionSyncAlarm(): Promise<void> {
    const existing = await chrome.alarms.get(RETRACTION_SYNC_ALARM);
    if (!existing) chrome.alarms.create(RETRACTION_SYNC_ALARM, {periodInMinutes: 60 * 24});
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === RETRACTION_SYNC_ALARM) {
        syncRetractionsInfo().catch((err) => debugError("Retractions: scheduled sync failed —", err));
        syncRegisteredReports().catch((err) => debugError("Registered Reports: scheduled sync failed —", err));
    }
});

ensureRetractionSyncAlarm().catch((err) => {
    debugWarn("Retractions: could not schedule the daily refresh alarm —", err);
});


type LookupBatch = SharedRequest<{results: Map<DoiString, ReplicationResult>; errors: Record<string, string>}>;

/** In-flight dedup: prevents duplicate API calls for the same DOI */
const inflight = new Map<DoiString, LookupBatch>();

chrome.runtime.onMessage.addListener(
    (message: unknown, sender, sendResponse) => {
        if ((message as {type?: string} | null)?.type === "FLORA_CANCEL_REQUEST") {
            cancelWorkerRequest(message, sender);
            return false;
        }
        const run = <T>(task: (signal?: AbortSignal) => Promise<T>) => runWorkerRequest(message, sender, task);
        if (
            typeof message === "object" &&
            message !== null &&
            (message as { type?: string }).type === "FLORA_ACTIVE_STATE"
        ) {
            const state = message as { active?: boolean; snoozedUntil?: number | null; tabId?: number; blocked?: boolean };
            const active = state.active === true;
            const tabId = sender.tab?.id ?? state.tabId;
            if (tabId != null) setTabIcon(tabId, active, state.snoozedUntil, state.blocked === true);
            return false;
        }

        if (isScanStateMessage(message)) {
            const tabId = sender.tab?.id;
            if (tabId != null) setTabScanState(tabId, message.state);
            return false;
        }

        if (isDebugEntriesRequest(message)) {
            void appendDebugEntries(message.entries);
            return false;
        }

        if (isStashReportRequest(message)) {
            stashReport(message.report, message.screenshot).then((ok) => sendResponse({ok}));
            return true;
        }

        if (isTakeReportRequest(message)) {
            takeReport(message.type === "FLORA_TAKE_REPORT")
                .then((pending) =>
                    sendResponse({type: "FLORA_TAKE_REPORT_RESULT", report: pending?.report ?? null, screenshot: pending?.screenshot ?? null} satisfies TakeReportResponse)
                )
                .catch(() =>
                    sendResponse({type: "FLORA_TAKE_REPORT_RESULT", report: null} satisfies TakeReportResponse)
                );
            return true;
        }

        if (isLookupRequest(message)) {
            const dois = message.dois;
            run(signal => handleLookup(dois, signal))
                .then(sendResponse)
                .catch(() =>
                    sendResponse({
                        type: "FLORA_LOOKUP_RESULT",
                        results: {},
                        errors: Object.fromEntries(
                            dois.map((d) => [d, "Service worker error"])
                        ),
                    } satisfies LookupResponse)
                );
            return true;
        }

        if (isCreateSetRequest(message)) {
            run(signal => createDoiSet(message.dois, signal))
                .then((setId) =>
                    sendResponse({type: "FLORA_CREATE_SET_RESULT", setId} satisfies CreateSetResponse)
                )
                .catch(() =>
                    sendResponse({type: "FLORA_CREATE_SET_RESULT", setId: null} satisfies CreateSetResponse)
                );
            return true;
        }

        if (isRetractionCheckRequest(message)) {
            run(signal => handleRetractionCheck(message.dois, signal))
                .then(sendResponse)
                .catch(() =>
                    sendResponse({
                        type: "FLORA_RET_CHECK_RESULT",
                        results: [],
                        error: "Service worker error",
                    } satisfies RetractionCheckResponse)
                );
            return true;
        }

        if (isReferenceDataRequest(message)) {
            const work = message.type === "FLORA_REFRESH_DATA"
                ? refreshReferenceData()
                : referenceDataStatus().then((status) => ({status, failed: undefined}));
            work.then(({status, failed}) =>
                sendResponse({type: "FLORA_DATA_STATUS_RESULT", status, failed} satisfies ReferenceDataResponse))
                .catch((err) => {
                    debugError("Reference data: status request failed —", err);
                    sendResponse(undefined);
                });
            return true;
        }

        if (isRegisteredReportCheckRequest(message)) {
            handleRegisteredReportCheck(message.dois).then(sendResponse);
            return true;
        }

        if (isFeedbackPromptRequest(message)) {
            stepFeedbackPrompt(message.step).then(sendResponse).catch(() => sendResponse(undefined));
            return true;
        }

        if (
            typeof message === "object" &&
            message !== null &&
            (message as { type?: string }).type === "FLORA_OPEN_OPTIONS"
        ) {
            chrome.runtime.openOptionsPage();
            return false;
        }

        if (
            typeof message === "object" &&
            message !== null &&
            (message as { type?: string }).type === "FLORA_OPEN_ISSUE"
        ) {
            const url = (message as { url?: unknown }).url;
            if (typeof url !== "string" || !isIssueFormUrl(url)) {
                debugError("Issue form: refused to open", url);
                sendResponse({opened: false});
                return false;
            }
            chrome.tabs.create({url})
                .then(() => sendResponse({opened: true}))
                .catch((err) => {
                    debugError("Issue form: could not open a tab —", err);
                    sendResponse({opened: false});
                });
            return true;
        }

        if (
            typeof message === "object" &&
            message !== null &&
            (message as { type?: string }).type === "FLORA_DISMISS_SETUP"
        ) {
            chrome.storage.session.set({flora_setup_dismissed: true})
                .then(() => sendResponse({ok: true}))
                .catch((err) => {
                    debugError("Setup dismiss failed —", err);
                    sendResponse({ok: false});
                });
            return true;
        }

        if (
            typeof message === "object" &&
            message !== null &&
            (message as { type?: string }).type === "FLORA_IS_SETUP_DISMISSED"
        ) {
            chrome.storage.session.get("flora_setup_dismissed")
                .then((result) => sendResponse({dismissed: !!result.flora_setup_dismissed}))
                .catch((err) => {
                    debugError("Setup dismiss read failed —", err);
                    sendResponse({dismissed: false});
                });
            return true;
        }
        if (isSheetFetchRequest(message)) {
            run(signal => handleSheetFetch(message.spreadsheetId, message.gid, signal))
                .then(sendResponse)
                .catch(() =>
                    sendResponse({
                        type: "FLORA_SHEET_FETCH_RESULT",
                        csv: null,
                        error: "Failed to fetch spreadsheet data",
                    } satisfies SheetFetchResponse)
                );
            return true;
        }

        if (isPubPeerCommentsRequest(message)) {
            void fetchPubPeerComments(pubPeerThreadUrl(message.url)!).then(sendResponse);
            return true;
        }

        if (isReportPdfRequest(message)) {
            sendResponse(handleReportPdf(message.payload));
            return false;
        }

        if (isAugmentRequest(message)) {
            run(signal => handleAugment(message.requests, signal))
                .then(sendResponse)
                .catch(() =>
                    sendResponse({
                        type: "FLORA_AUGMENT_RESULT",
                        results: {},
                    } satisfies AugmentResponse)
                );
            return true;
        }

        if (isPmcResolveRequest(message)) {
            run(signal => handlePmcResolve(message.pmcids, message.idtype, signal))
                .then(sendResponse)
                .catch(() =>
                    sendResponse({
                        type: "FLORA_PMC_RESOLVE_RESULT",
                        results: {},
                    } satisfies PmcResolveResponse)
                );
            return true;
        }

        if (isOpenAlexResolveRequest(message)) {
            run(signal => handleOpenAlexResolve(message.ids, signal))
                .then(sendResponse)
                .catch(() =>
                    sendResponse({
                        type: "FLORA_OPENALEX_RESOLVE_RESULT",
                        results: {},
                    } satisfies OpenAlexResolveResponse)
                );
            return true;
        }

        if (isReviewLookupRequest(message)) {
            run(signal => handleReviewLookup(message.dois as DoiString[], signal))
                .then(sendResponse)
                .catch(() =>
                    sendResponse({
                        type: "FLORA_REVIEWS_RESULT",
                        results: {},
                        failed: true,
                    } satisfies ReviewLookupResponse)
                );
            return true;
        }

        if (isSemanticScholarResolveRequest(message)) {
            run(signal => handleSemanticScholarResolve(message.ids, signal))
                .then(sendResponse)
                .catch(() =>
                    sendResponse({
                        type: "FLORA_S2_RESOLVE_RESULT",
                        results: {},
                    } satisfies SemanticScholarResolveResponse)
                );
            return true;
        }

        return false;
    }
);

// ── Pending issue report ────────────────────────────────────────────────────
// A report waits here between "Report an issue" being clicked and the GitHub
// issue form loading. It lives in session storage — never written to disk, gone
// when the browser closes — and only the worker can read it, so the content
// script has to ask for it by message.

const PENDING_REPORT_KEY = "flora_pending_report";

/**
 * How long a parked report stays claimable. Long enough to survive a detour
 * through GitHub's sign-in flow, short enough that an abandoned report doesn't
 * turn up in an unrelated issue days later.
 */
const PENDING_REPORT_TTL_MS = 15 * 60 * 1000;

async function stashReport(report: string, screenshot?: string): Promise<boolean> {
    try {
        await chrome.storage.session.set({
            [PENDING_REPORT_KEY]: {report, screenshot, createdAt: Date.now()},
        });
        return true;
    } catch (err) {
        if (screenshot) {
            debugWarn("Debug report: could not park the screenshot, parking the report without it —", err);
            return stashReport(report);
        }
        // The report is still on the clipboard; only the autofill handoff is lost.
        debugError("Debug report: could not park the report for the issue form —", err);
        return false;
    }
}

/**
 * Read the parked report, consuming it unless this is only a peek — a peek
 * asks "is one waiting?" so a failed autofill can say so without throwing the
 * report away.
 */
async function takeReport(consume: boolean): Promise<{report: string; screenshot: string | null} | null> {
    const raw = await chrome.storage.session.get(PENDING_REPORT_KEY);
    const pending = raw?.[PENDING_REPORT_KEY] as
        | {report?: string; screenshot?: string; createdAt?: number}
        | undefined;
    if (!pending?.report) return null;

    const expired = Date.now() - (pending.createdAt ?? 0) > PENDING_REPORT_TTL_MS;
    if (consume || expired) await chrome.storage.session.remove(PENDING_REPORT_KEY);
    return expired ? null : {report: pending.report, screenshot: pending.screenshot ?? null};
}

async function handleLookup(dois: DoiString[], signal?: AbortSignal): Promise<LookupResponse> {
    const results: Record<string, ReplicationResult> = {};
    const errors: Record<string, string> = {};
    const toFetch: DoiString[] = [];
    const joined = new Map<LookupBatch, DoiString[]>();

    // Confirmed no-matches expire after five minutes; provider errors are never cached.
    const [cached, noMatches] = await Promise.all([cache.getMany(dois), noMatchCache.getMany(dois)]);
    for (const doi of dois) {
        const hit = cached.get(doi);
        const running = inflight.get(doi);
        if (hit) {
            results[doi] = hit;
        } else if (noMatches.has(doi)) {
            continue;
        } else if (running && !running.aborted) {
            const batchDois = joined.get(running);
            if (batchDois) batchDois.push(doi);
            else joined.set(running, [doi]);
        } else {
            toFetch.push(doi);
        }
    }

    const collect = (batch: LookupBatch, batchDois: DoiString[]): Promise<void> => batch.subscribe(signal).then(
        (completed) => {
            for (const doi of batchDois) {
                const result = completed.results.get(doi);
                if (result) results[doi] = result;
                if (completed.errors[doi]) errors[doi] = completed.errors[doi];
            }
        },
        (err) => {
            const msg = err instanceof Error ? err.message : "Unknown error";
            if (!signal?.aborted) debugError(`Lookup: FORRT API failed for ${batchDois.length} DOI(s) — ${msg}`, err);
            for (const doi of batchDois) errors[doi] = msg;
        },
    );
    if (joined.size > 0 || toFetch.length > 0) signal?.throwIfAborted();
    const waits = [...joined].map(([batch, batchDois]) => collect(batch, batchDois));
    if (toFetch.length > 0) waits.push(collect(startLookupBatch(toFetch), toFetch));
    await Promise.all(waits);
    return {type: "FLORA_LOOKUP_RESULT", results, errors};
}

function startLookupBatch(toFetch: DoiString[]): LookupBatch {
    const batch: LookupBatch = new SharedRequest(async (transportSignal: AbortSignal) => {
        try {
            const batchErrors: Record<string, string> = {};
            const apiResults = await lookupDOIs(toFetch, batchErrors, transportSignal);
            try {
                const writes: Array<[string, ReplicationResult]> = [];
                const misses: Array<[string, null]> = [];
                for (const doi of toFetch) {
                    const result = apiResults.get(doi);
                    if (result) writes.push([doi, result]);
                    else if (!Object.hasOwn(batchErrors, doi)) misses.push([doi, null]);
                }
                await cache.setMany(writes, MONTH_MS);
                await noMatchCache.setMany(misses, NO_MATCH_TTL_MS);
            } catch (err) {
                debugWarn("Lookup: cache write failed —", err);
            }
            return {results: apiResults, errors: batchErrors};
        } finally {
            for (const doi of toFetch) if (inflight.get(doi) === batch) inflight.delete(doi);
        }
    });
    for (const doi of toFetch) inflight.set(doi, batch);
    return batch;
}

async function handleAugment(
    requests: AugmentRequest["requests"], signal?: AbortSignal
): Promise<AugmentResponse> {
    const resultMap = await augmentDOIsDetailed(requests, signal);
    const results: Record<string, string | null> = {};
    const sources: Record<string, AugmentSource | null> = {};
    const unanswered: string[] = [];
    for (const [title, outcome] of resultMap) {
        results[title] = outcome.doi ?? null;
        sources[title] = outcome.source;
        if (!outcome.answered) unanswered.push(title);
    }
    const openalexLimit = await currentOpenAlexTitleLimit();
    return { type: "FLORA_AUGMENT_RESULT", results, sources, unanswered, ...(openalexLimit ? {openalexLimit} : {}) };
}

async function handleOpenAlexResolve(ids: string[], signal?: AbortSignal): Promise<OpenAlexResolveResponse> {
    const results: Record<string, string | null> = {};
    for (const [id, doi] of await resolveOpenAlexIds(ids, signal)) results[id] = doi;
    return {type: "FLORA_OPENALEX_RESOLVE_RESULT", results};
}

async function handleReviewLookup(dois: DoiString[], signal?: AbortSignal): Promise<ReviewLookupResponse> {
    const results: ReviewLookupResponse["results"] = {};
    for (const [doi, summary] of await lookupReviewsForDois(dois, signal)) results[doi] = summary;
    return {type: "FLORA_REVIEWS_RESULT", results};
}

async function handleSemanticScholarResolve(ids: string[], signal?: AbortSignal): Promise<SemanticScholarResolveResponse> {
    const results: Record<string, string | null> = {};
    for (const [id, doi] of await resolveSemanticScholarIds(ids, signal)) results[id] = doi;
    return {type: "FLORA_S2_RESOLVE_RESULT", results};
}

async function handlePmcResolve(pmcids: string[], idtype: NcbiIdType = "pmcid", signal?: AbortSignal): Promise<PmcResolveResponse> {
    const resultMap = await resolvePmcIds(pmcids, idtype, signal);
    const results: Record<string, string | null> = {};
    for (const [pmcid, doi] of resultMap) results[pmcid] = doi ?? null;
    return {type: "FLORA_PMC_RESOLVE_RESULT", results};
}

// `/export` returns every row and cell as stored. `gviz` drops text in
// mostly-numeric columns and blank rows, and can merge a section row into the
// header, so it is only the fallback (e.g. owners who disable downloads).
function sheetCsvUrls(spreadsheetId: string, gid: string): string[] {
    const base = `https://docs.google.com/spreadsheets/d/${spreadsheetId}`;
    return [`${base}/export?format=csv&gid=${gid}`, `${base}/gviz/tq?tqx=out:csv&gid=${gid}`];
}

async function fetchSheetCsv(url: string, signal?: AbortSignal): Promise<SheetFetchResponse & {timedOut?: boolean}> {
    try {
        const resp = await fetchWithDeadline(url, {credentials: "include", signal});
        if (!resp.ok) {
            return {
                type: "FLORA_SHEET_FETCH_RESULT",
                csv: null,
                error: `HTTP ${resp.status}`
            };
        }
        // Access failures can redirect to a sign-in/error document with HTTP 200.
        // Inspect its media type rather than rejecting legitimate HTML-looking CSV cells.
        if (resp.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() === "text/html") {
            return {type: "FLORA_SHEET_FETCH_RESULT", csv: null, error: "Sheet export returned a sign-in or error page"};
        }
        const csv = await resp.text();
        return {type: "FLORA_SHEET_FETCH_RESULT", csv, error: null};
    } catch (err) {
        debugError("Sheets: CSV export fetch failed —", err);
        return {
            type: "FLORA_SHEET_FETCH_RESULT",
            csv: null,
            error: err instanceof Error || err instanceof DOMException ? err.message : "Fetch failed",
            timedOut: (err as {name?: unknown} | null)?.name === "TimeoutError",
        };
    }
}

function toBase64(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

function handleReportPdf(raw: unknown): ReportPdfResponse {
    const payload = readPayload(raw);
    if (!payload) return {type: "FLORA_REPORT_PDF_RESULT", pdf: null, filename: null, error: "Invalid report"};
    try {
        return {
            type: "FLORA_REPORT_PDF_RESULT",
            pdf: toBase64(new Uint8Array(buildReportPdf(payload))),
            filename: reportPdfFilename(payload),
            error: null,
        };
    } catch (err) {
        debugError("Report: PDF build failed —", err);
        return {type: "FLORA_REPORT_PDF_RESULT", pdf: null, filename: null, error: err instanceof Error ? err.message : "PDF build failed"};
    }
}

async function fetchPubPeerComments(url: string): Promise<PubPeerCommentsResponse> {
    try {
        const resp = await fetchWithDeadline(url, {credentials: "omit", signal: null});
        if (!resp.ok) return {type: "FLORA_PUBPEER_COMMENTS_RESULT", comments: null, error: `HTTP ${resp.status}`};
        const comments = extractPubPeerComments(await resp.text());
        if (!comments) return {type: "FLORA_PUBPEER_COMMENTS_RESULT", comments: null, error: "No comment data on the PubPeer page"};
        return {type: "FLORA_PUBPEER_COMMENTS_RESULT", comments, error: null};
    } catch (err) {
        debugError("PubPeer: comment fetch failed —", err);
        return {
            type: "FLORA_PUBPEER_COMMENTS_RESULT",
            comments: null,
            error: err instanceof Error ? err.message : "Fetch failed",
        };
    }
}

async function handleSheetFetch(
    spreadsheetId: string,
    gid: string, signal?: AbortSignal
): Promise<SheetFetchResponse> {
    const [exportUrl, gvizUrl] = sheetCsvUrls(spreadsheetId, gid);
    const {timedOut, ...exported} = await fetchSheetCsv(exportUrl, signal);
    if (exported.csv !== null) return {...exported, fullTab: true};
    if (signal?.aborted || timedOut) return exported;
    debugLog(`Sheets: export failed (${exported.error}) — falling back to gviz`);
    const gviz = await fetchSheetCsv(gvizUrl, signal);
    delete gviz.timedOut;
    return gviz;
}

// ── Retraction lookups ──────────────────────────────────────────────────────
// Retraction data lives in the service worker so the multi-megabyte
// `retractions.json` never ships inside content bundles. Content scripts ask
// for a verdict via FLORA_RET_CHECK; the worker reads the synced map (falling
// back to the bundled JSON), tags each hit as a retraction or concern, and
// returns the notice DOIs.

/**
 * Retraction Watch publishes DOIs in their original publisher case (SICI-style
 * Elsevier identifiers, NEJM, ASCE, etc. carry uppercase letters), but every
 * DOI we look up has been through normaliseDOI() which lowercases it. Without
 * normalising the source keys too, ~12.7k of the ~58.6k retractions would
 * never match.
 */
function lowercaseKeys(obj: Record<string, string> | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    if (!obj) return out;
    for (const k in obj) out[k.toLowerCase()] = obj[k];
    return out;
}

function normaliseRetractionMaps(map: RetractionMaps): RetractionMaps {
    if (map.lowercasedKeys) return map;
    return {
        retractions: lowercaseKeys(map.retractions),
        concerns: lowercaseKeys(map.concerns),
        lowercasedKeys: true,
    };
}

// Normalised retraction source, cached so lowercaseKeys runs once per sync
// rather than once per lookup. Invalidated by the storage.onChanged listener
// above whenever a fresh map is written.
let cachedRetractionSource: RetractionMaps | null = null;

let retractionGeneration = 0;

// The bundled fallback is fetched lazily (not statically imported) so it stays
// out of the worker bundle until the very first install before any sync.
let bundledRetractionLoad: SharedRequest<RetractionMaps> | null = null;

function loadBundledRetractionMap(signal?: AbortSignal): Promise<RetractionMaps> {
    signal?.throwIfAborted();
    if (!bundledRetractionLoad || bundledRetractionLoad.aborted) {
        const load: SharedRequest<RetractionMaps> = new SharedRequest(async transportSignal => {
            try {
                const response = await fetchWithDeadline(chrome.runtime.getURL("dist/retractions.json"), {signal: transportSignal});
                if (!response.ok) throw new Error(`Failed to load bundled retractions: ${response.status}`);
                const data = await response.json() as RetractionMaps;
                transportSignal.throwIfAborted();
                return normaliseRetractionMaps(data);
            } catch (error) {
                if (bundledRetractionLoad === load) bundledRetractionLoad = null;
                if (!transportSignal.aborted) debugError("Retractions: bundled fallback map failed to load —", error);
                throw error;
            }
        });
        bundledRetractionLoad = load;
    }
    return bundledRetractionLoad.subscribe(signal);
}

// Shared across checks that arrive while the first load is still running. The
// worker is killed after ~30s idle, so every wake reloads: reading the 3.5MB
// blob and rebuilding both maps per concurrent check cost seconds on a page
// that asks about its DOIs one at a time.
let retractionSourceLoad: SharedRequest<RetractionMaps> | null = null;

function getRetractionSource(signal?: AbortSignal): Promise<RetractionMaps> {
    signal?.throwIfAborted();
    if (cachedRetractionSource) return Promise.resolve(cachedRetractionSource);
    if (!retractionSourceLoad || retractionSourceLoad.aborted) {
        const load: SharedRequest<RetractionMaps> = new SharedRequest(transportSignal => loadRetractionSource(transportSignal).finally(() => {
            if (retractionSourceLoad === load) retractionSourceLoad = null;
        }));
        retractionSourceLoad = load;
    }
    return retractionSourceLoad.subscribe(signal);
}

async function loadRetractionSource(signal: AbortSignal): Promise<RetractionMaps> {
    signal.throwIfAborted();
    const generation = retractionGeneration;
    const started = performance.now();
    let stored: RetractionMaps | undefined;
    try {
        const storageResult = await chrome.storage.local.get([RET_MAP_KEY]);
        stored = storageResult[RET_MAP_KEY] as RetractionMaps | undefined;
    } catch (error) {
        signal.throwIfAborted();
        debugWarn("Retractions: storage unavailable — using bundled data", error);
    }
    // A completed read is cached even when every caller has stopped waiting,
    // so the next check does not start from zero.
    const hasStoredData = !!stored && (
        Object.keys(stored.retractions || {}).length > 0 ||
        Object.keys(stored.concerns || {}).length > 0
    );

    if (hasStoredData) {
        const source = normaliseRetractionMaps(stored!);
        if (generation === retractionGeneration) cachedRetractionSource = source;
        debugLog(`Retractions: source loaded from storage in ${Math.round(performance.now() - started)} ms`);
        return source;
    }
    signal.throwIfAborted();

    // The synced map is absent on first use and after a failed sync. Answer
    // from the bundled JSON and check whether refresh is due. Don't cache this
    // source choice, so a newly synced map is noticed on next check.
    debugLog("Retractions: no stored map — answering from the bundled map and checking refresh schedule");
    syncRetractionsInfo(true).catch((err) => debugError("Retractions: sync failed —", err));
    return loadBundledRetractionMap(signal);
}

async function handleRetractionCheck(dois: DoiString[], signal?: AbortSignal): Promise<RetractionCheckResponse> {
    const started = performance.now();
    let source: RetractionMaps;
    try {
        source = await getRetractionSource(signal);
        signal?.throwIfAborted();
    } catch (err) {
        signal?.throwIfAborted();
        debugError(`Retractions: no source available, ${dois.length} DOI(s) unchecked —`, err);
        return {type: "FLORA_RET_CHECK_RESULT", results: [], error: "Retraction data unavailable"};
    }
    debugLog(`Retractions: checking ${dois.length} DOI(s), source ready after ${Math.round(performance.now() - started)} ms`);

    const results: RetractionResponse[] = [];
    for (const doi of dois) {
        const retractionDoi = source.retractions[doi];
        if (retractionDoi) {
            results.push({originDoi: doi, doi: retractionDoi, kind: "retraction"});
            continue;
        }
        const concernDoi = source.concerns?.[doi];
        if (concernDoi) {
            results.push({originDoi: doi, doi: concernDoi, kind: "concern"});
        }
    }
    return {type: "FLORA_RET_CHECK_RESULT", results};
}

// Every uncached check kicks off a sync; without this guard a page's worth of
// them each download the full 3.5MB map and write it back.
let syncInFlight: Promise<void> | null = null;
let mapMissingReported = false;

export function syncRetractionsInfo(mapMissing = false): Promise<void> {
    if (mapMissing) mapMissingReported = true;
    syncInFlight ??= (async () => {
        do {
            const reported = mapMissingReported;
            mapMissingReported = false;
            await runRetractionSync(reported);
        } while (mapMissingReported);
    })().finally(() => {
        syncInFlight = null;
    });
    return syncInFlight;
}

async function forceRetractionSync(): Promise<boolean> {
    await syncInFlight?.catch(() => {});
    const done = withKeepAlive(storageSync());
    syncInFlight = done.then(() => {}, () => {}).finally(() => { syncInFlight = null; });
    return done;
}

// A missing map makes every check ask for a sync, so a download that keeps
// failing must not be retried on each of them. The attempt time is held in
// memory for the life of this worker and stored as well, because the worker
// idles out between checks and would otherwise forget it.
const RETRY_INTERVAL = 1000 * 60 * 10;
const SYNC_ATTEMPT_KEY = "flora_retraction_sync_attempt";
let lastSyncAttemptAt = 0;

async function storedRetractionCount(recorded: unknown): Promise<number> {
    if (typeof recorded === "number") return recorded;
    const stored = await chrome.storage.local.get(RET_MAP_KEY);
    const count = retractionEntryCount(stored[RET_MAP_KEY] as RetractionMaps | undefined);
    await chrome.storage.local.set({[RET_COUNT_KEY]: count})
        .catch(err => debugWarn("Retraction sync: entry count not stored —", err));
    return count;
}

async function runRetractionSync(missingReported: boolean): Promise<void> {
    const minInterval = 1000 * 60 * 60 * 24 * 7; // weekly
    const currentTime = Date.now();
    const mapMissing = missingReported && retractionEntryCount(
        (await chrome.storage.local.get(RET_MAP_KEY))[RET_MAP_KEY] as RetractionMaps | undefined) === 0;
    const previous = await chrome.storage.local.get([RET_SYNC_TIME_KEY, RET_COUNT_KEY, SYNC_ATTEMPT_KEY]);
    const lastSync = previous[RET_SYNC_TIME_KEY] || 0;
    const nextUpdate = lastSync + minInterval;
    if (mapMissing && previous[RET_COUNT_KEY] !== 0) {
        await chrome.storage.local.set({[RET_COUNT_KEY]: 0})
            .catch(err => debugWarn("Retraction sync: entry count not reset —", err));
    }
    const isEmpty = mapMissing || await storedRetractionCount(previous[RET_COUNT_KEY]) === 0;
    if (!isEmpty && currentTime <= nextUpdate) return;
    const storedAttempt = typeof previous[SYNC_ATTEMPT_KEY] === "number" ? previous[SYNC_ATTEMPT_KEY] as number : 0;
    const lastAttempt = Math.max(storedAttempt, lastSyncAttemptAt);
    if (currentTime - lastAttempt < RETRY_INTERVAL) return;
    lastSyncAttemptAt = currentTime;
    await chrome.storage.local.set({[SYNC_ATTEMPT_KEY]: currentTime})
        .catch(err => debugWarn("Retraction sync: attempt time not stored —", err));
    await withKeepAlive(storageSync());
}

// Chrome stops a worker whose fetch response takes over 30 s; extension API calls reset that timer.
async function withKeepAlive<T>(work: Promise<T>): Promise<T> {
    const keepAlive = setInterval(() => { chrome.runtime.getPlatformInfo?.().catch(() => {}); }, 20_000);
    try {
        return await work;
    } finally {
        clearInterval(keepAlive);
    }
}

// ── Registered Reports lookups ──────────────────────────────────────────────

let registeredReportsLoad: Promise<Record<string, RegisteredReport>> | null = null;

async function loadBundledRegisteredReports(): Promise<Record<string, RegisteredReport>> {
    const response = await fetchWithDeadline(chrome.runtime.getURL("dist/registered-reports.json"), {signal: null});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = validRegisteredReportMap(await response.json());
    if (!data) throw new Error("Unexpected data shape");
    return data.reports;
}

function loadRegisteredReports(): Promise<Record<string, RegisteredReport>> {
    registeredReportsLoad ??= (async () => {
        const raw = await chrome.storage.local.get(RR_MAP_KEY).catch(() => ({})) as Record<string, unknown>;
        return validRegisteredReportMap(raw[RR_MAP_KEY])?.reports ?? loadBundledRegisteredReports();
    })().catch((error) => {
        registeredReportsLoad = null;
        throw error;
    });
    return registeredReportsLoad;
}

async function handleRegisteredReportCheck(dois: DoiString[]): Promise<RegisteredReportCheckResponse> {
    let reports: Record<string, RegisteredReport>;
    try {
        reports = await loadRegisteredReports();
    } catch (error) {
        debugError("Registered Reports: data failed to load —", error);
        return {type: "FLORA_RR_CHECK_RESULT", results: {}, error: "Registered Reports data unavailable"};
    }
    const results: Record<string, RegisteredReport> = {};
    for (const doi of dois) {
        const report = reports[doi];
        if (report) results[doi] = report;
    }
    return {type: "FLORA_RR_CHECK_RESULT", results};
}

const RR_SYNC_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
let rrSyncInFlight: Promise<boolean> | null = null;
let rrForcedSyncInFlight: Promise<boolean> | null = null;

function syncRegisteredReports(force = false): Promise<boolean> {
    const pending = force ? rrForcedSyncInFlight : rrSyncInFlight;
    if (pending) return pending;
    const previous = rrSyncInFlight;
    const sync: Promise<boolean> = (async () => {
        await previous?.catch(() => {});
        if (!force) {
            const last = (await chrome.storage.local.get(RR_SYNC_TIME_KEY))[RR_SYNC_TIME_KEY];
            if (typeof last === "number" && Date.now() - last < RR_SYNC_INTERVAL_MS) return true;
        }
        return withKeepAlive(registeredReportsSync());
    })().finally(() => {
        if (rrSyncInFlight === sync) rrSyncInFlight = null;
        if (rrForcedSyncInFlight === sync) rrForcedSyncInFlight = null;
    });
    rrSyncInFlight = sync;
    if (force) rrForcedSyncInFlight = sync;
    return sync;
}

const timeOrNull = (value: unknown): number | null => typeof value === "number" ? value : null;

async function referenceDataStatus(): Promise<ReferenceDataStatus> {
    const stored = await chrome.storage.local.get([RET_COUNT_KEY, RET_SYNC_TIME_KEY, RR_SYNC_TIME_KEY]);
    const reports = await loadRegisteredReports().catch(() => ({}));
    const retractionCount = typeof stored[RET_COUNT_KEY] === "number"
        ? stored[RET_COUNT_KEY] as number
        : retractionEntryCount(await getRetractionSource().catch(() => undefined));
    return {
        retractions: {count: retractionCount, updatedAt: timeOrNull(stored[RET_SYNC_TIME_KEY])},
        registeredReports: {count: Object.keys(reports).length, updatedAt: timeOrNull(stored[RR_SYNC_TIME_KEY])},
    };
}

async function refreshReferenceData(): Promise<{status: ReferenceDataStatus; failed: Array<keyof ReferenceDataStatus>}> {
    debugLog("Reference data: refreshing retractions and Registered Reports");
    const [retractions, registeredReports] = await Promise.all([
        forceRetractionSync().catch(() => false),
        syncRegisteredReports(true).catch(() => false),
    ]);
    const failed: Array<keyof ReferenceDataStatus> = [];
    if (!retractions) failed.push("retractions");
    if (!registeredReports) failed.push("registeredReports");
    if (failed.length) debugWarn(`Reference data: refresh failed for ${failed.join(", ")}`);
    return {status: await referenceDataStatus(), failed};
}

const FEEDBACK_STATE_KEY = "flora_feedback_prompt";
let feedbackPromptQueue: Promise<unknown> = Promise.resolve();

export function stepFeedbackPrompt(step: FeedbackPromptStep): Promise<FeedbackPromptResponse> {
    const result = feedbackPromptQueue.then(async (): Promise<FeedbackPromptResponse> => {
        const stored = (await chrome.storage.local.get(FEEDBACK_STATE_KEY))[FEEDBACK_STATE_KEY] as {shown?: unknown; pages?: unknown} | undefined;
        const shown = stored?.shown === true;
        const pages = typeof stored?.pages === "number" ? stored.pages : 0;
        if (step === "release") {
            await chrome.storage.local.set({[FEEDBACK_STATE_KEY]: {shown: false, pages}});
            return {granted: true, pages};
        }
        if (shown) return {granted: false, pages};
        const next = step === "visit" ? {shown: false, pages: pages + 1} : {shown: true, pages};
        await chrome.storage.local.set({[FEEDBACK_STATE_KEY]: next});
        return {granted: true, pages: next.pages};
    });
    feedbackPromptQueue = result.catch(() => {});
    return result;
}
