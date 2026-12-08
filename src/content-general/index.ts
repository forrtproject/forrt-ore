import {activeWorkSignal} from "@shared/work-cancellation";
import {isWordOnline} from "@shared/word-online";
import {editorContentSnapshot, isDocumentEditor, editorAnnotatedReferences, editorTitle} from "@shared/document-editor";
import {isGoogleDocs, startGoogleDocs} from "@shared/google-docs";
import {reportNothingFound, waitForWorkToFinish} from "@shared/progress-toast";
import {cancelPageTourStart, closePageTour, offerFirstPageTour, startPageTour, startPageTourOnceIdle} from "@shared/page-tour";
import {withdrawNothingFound} from "@shared/progress-tab";
import {
    beginDomScanPass,
    classifyPageDois,
    extractDOIs,
    extractDOIsFromText,
    extractDoiOccurrences,
    extractPrimaryDOI
} from "@shared/doi-extractor";
import {fetchTitleByDoi, type DoiAugmentRequest} from "@shared/doi-augment";
import {validateDOIs} from "@shared/doi-validate";
import type {ClassifiedDois, DoiContext, DoiString, LookupState} from "@shared/types";
import {
    safeSendMessage,
    augmentDOIsViaWorker,
    isContextInvalidated,
    type LookupRequest,
    type LookupResponse
} from "@shared/messages";
import {
    beginWorkIndicator,
    count,
    endWorkIndicator,
    isWorkCancelled,
    reportWorkStage,
    hideAllFloraUI,
    dropPendingSidePanel,
    hasSidePanel,
    isPendingSidePanel,
    removeSidePanel,
    removeSheetsModal,
    renderSidePanel,
    renderSetupPrompt,
    renderSheetsModal,
    type SheetsModalCallbacks,
    SHEETS_SNOOZE_MINUTES,
    showAllFloraUI
} from "./injector";
import {resetWorkSummary} from "@shared/progress-toast";
import {lookupArticlePubPeer, lookupPubPeerForDois, pubPeerVerdict, type PubPeerFeedback} from "@shared/pubpeer-api";
import {setScanSummarySource, type ScanSummary} from "@shared/toolbar-scan";
import {debugError, debugLog, debugWarn, recentDebugEntries} from "@shared/debug";
import {installErrorReporting, reportCodeError} from "@shared/error-report";
import {isOwnRepoUrl} from "@shared/debug-report";
import {isSetupComplete} from "@shared/settings";
import {getDomainPause, onDomainPauseChange, type DomainPause} from "@shared/domains";
import {reportActiveState, reportBlocked, reportInactive} from "@shared/active-state";
import {isBotCheckPage} from "@shared/bot-check";
import {isAuthGatewayPage} from "@shared/auth-page";
import {injectInlineRetractionPills, removeNoticePillsFor, resetRetractionPills, retractionCheck, RetractionResponse} from "@shared/doi-retraction"
import {createIndicatorPill, removeIndicatorPills, updateIndicatorPillBadges, INDICATOR_PILL_CLASS} from "@shared/indicator-pill";
import {applyPillStyle, applyPlacement, currentSiteAdapter} from "@shared/site-adapters";
import {findArticleTitle, placeTitlePill} from "@shared/article-title";
import {isSearchHost, searchScriptOwns} from "@shared/search-sites";

import {articleOpenAccess} from "@shared/article-open-access";
import {showUpdatedToast, watchForExtensionUpdate} from "@shared/update-notice";
import {showToast, dismissToast} from "@shared/toast";
import {clearOutages, onOutagesChanged, outageSources, retryOutages} from "@shared/outages";
import {resolveReferenceDois, renderResolvedReferences, releaseReferenceEntries, resetReferenceMarkers, type ResolvedReference} from "./references";
import {fetchSheetCsv, parseSheetsUrl, sheetRowsByDoi, sheetTabKey} from "./sheets";
import type {SheetsRowLookup} from "./injector";
import {canStartAutomaticWork, cancelWork, isAbortError, resumeAutomaticWork} from "@shared/work-cancellation";
import {waitUntilVisible} from "@shared/page-visibility";
import {SeenDois} from "./seen-dois";
import {serializeWithRerun} from "./serial-scan";
import {startDomListener} from "./dom-listener";
import {currentPageEntry, isSamePage, pageUrl} from "@shared/page-identity";
import {isExcelOnline, startExcelOnline, excelOnlineText, excelWorkbookKey, excelContentRevision} from "@shared/excel-online";
import {injectLooseDoiPills, resetLooseDoiPills} from "./loose-dois";
import {maybeOfferFeedback} from "@shared/feedback-prompt";
import {countFindings, hasReplication, lookUpMissingReferenceStates, ResolvedReferences} from "./reference-states";
import type {PageFindings, PageStateResponse} from "@shared/messages";
import {installOpenAlexLimitNotice} from "@shared/openalex-notice";

const pageState = new Map<DoiString, LookupState>();
// PubPeer answers gathered before pills are drawn, so a pill's face is final when it appears.
const knownPubPeer = new Map<DoiString, PubPeerFeedback | null>();
const PILL_DATA_WAIT_MS = 3000;
const DOCUMENT_FRAME_LOG_GRACE_MS = 150;
// Retraction notices for the page: `pageNotices` is replaced by each check of
// the page's own DOIs, `refNotices` accumulates those of resolved references
// (whose DOIs are not on the page), and `redacts` is the union everyone reads.
let redacts: RetractionResponse[] = [];
let pageNotices: RetractionResponse[] = [];
const refNotices = new Map<DoiString, RetractionResponse>();
const unavailableRetractionDois = new Set<DoiString>();
// Page DOIs whose FLoRA lookup failed; Retry looks them up again.
const unavailableLookupDois = new Set<DoiString>();
let retryRetractions: (() => Promise<void>) | null = null;
let unavailableToast: HTMLElement | null = null;
let retractionRetryQueued: {page: string; generation: number; sheetGeneration: number} | null = null;
const UNAVAILABLE_TITLE = "Some ORE checks didn't load";

/** "a", "a and b", "a, b and c" */
function listOf(items: string[]): string {
    return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** One notice, with one Retry, for whichever checks could not run on this page. */
function showUnavailable(): void {
    const outages = outageSources();
    const what: string[] = [];
    // Popover order: open access, PubPeer, replications; then retractions.
    if (outages.has("oa")) what.push("open access");
    if (outages.has("pubpeer")) what.push("PubPeer");
    if (unavailableLookupDois.size > 0) what.push("replication data");
    if (unavailableRetractionDois.size > 0) what.push("retraction checks");
    if (what.length === 0 || floraHidden) {
        // Other provider alerts reuse this host; do not dismiss their newer message.
        if (unavailableToast?.isConnected && unavailableToast.getAttribute("data-flora-toast-title") === UNAVAILABLE_TITLE) unavailableToast.remove();
        unavailableToast = null;
        return;
    }
    const list = listOf(what);
    const message = `${list[0].toUpperCase()}${list.slice(1)} ${what.length > 1 || what[0] === "retraction checks" ? "are" : "is"} unavailable.`;
    if (unavailableToast?.isConnected && unavailableToast.getAttribute("data-flora-toast-title") === UNAVAILABLE_TITLE
        && unavailableToast.getAttribute("data-flora-toast-message") === message) return;
    unavailableToast = showToast(message, {
        title: UNAVAILABLE_TITLE, tone: "info", duration: 0, dismissOnAction: false,
        action: {label: "Retry", onClick: retryUnavailable},
    });
}

// Many pills settle at once; rebuild the notice once per burst.
let unavailableQueued = false;
function queueShowUnavailable(): void {
    if (unavailableQueued) return;
    unavailableQueued = true;
    setTimeout(() => {
        unavailableQueued = false;
        showUnavailable();
    }, 50);
}
onOutagesChanged(queueShowUnavailable);

/** Record whether a page DOI's lookup failed; true when the toast needs updating. */
function noteLookupOutcome(doi: DoiString, failed: boolean): boolean {
    if (failed === unavailableLookupDois.has(doi)) return false;
    if (failed) unavailableLookupDois.add(doi);
    else unavailableLookupDois.delete(doi);
    return true;
}

async function retryUnavailable(): Promise<void> {
    // The failed DOIs stay listed (and the toast up) until a lookup succeeds,
    // so a retry that fails or is cancelled still leaves a Retry to press.
    // DOIs already being looked up again are left alone.
    const again = [...unavailableLookupDois].filter((doi) => pageState.get(doi)?.status !== "loading");
    if (again.length > 0) {
        for (const doi of again) {
            processedDois.delete(doi);
            pageState.delete(doi);
        }
        pageStateVersion++;
        resumeAutomaticWork();
        void runScanPasses();
    }
    retryOutages();
    await retryRetractions?.();
}
function refreshRedacts(): void {
    const onPage = new Set(pageNotices.map((n) => n.originDoi));
    redacts = [...pageNotices, ...[...refNotices.values()].filter((n) => !onPage.has(n.originDoi))];
}
// Reference resolution still running after the pass that started it, and the
// "nothing to flag" verdict it must complete before that toast is shown.
let refsPending = 0;
const resolvedReferences = new ResolvedReferences();
let pendingNothingToFlag: {dois: DoiString[]; flagged: boolean} | null = null;
// Keep memory of detected DOIs to track dynamic page changes
const processedDois = new Set<DoiString>();
const seenDois = new SeenDois();
const doiContext = new Map<DoiString, DoiContext>();
let lastUrl = location.href;
let pageGeneration = 0;
let augmentAttempted = false;
let articleFeedbacksFetched = false;
let articlePubPeerUnavailable = false;
let lastReferenceDoiKey = "";
let lastArticleFeedbacks: PubPeerFeedback[] = [];
// Monotonically increments when FORRT lookup results land in pageState.
let pageStateVersion = 0;
let lastRenderedPageStateVersion = -1;
/** Monotonic counter — incremented on each sheet tab switch to discard stale CSV responses. */
let sheetFetchGen = 0;
// DOIs extracted from the full sheet CSV (populated asynchronously on Sheets)
let sheetCsvDois: DoiString[] = [];
/** Sheet row per DOI from the full-tab export, for the card's "Go to row" links. */
let sheetRows: SheetsRowLookup | undefined;
// Sheet tabs where the user explicitly dismissed the modal (session only).
const dismissedSheets = new Set<string>();
// Timestamp until which all Sheets modals are snoozed.
let snoozeUntil = 0;
// Google sheets match condition
const isExcel = isExcelOnline();
const isGoogleSheets = location.href.includes("docs.google.com/spreadsheets");
const isSheets = isGoogleSheets || isExcel;
// Track whether the popup has hidden FLoRA UI on this page (session only)
let floraHidden = false;
let pausedBySettings = false;

// A FORRT Retry on a pill or panel row writes into pageState from outside a
// scan pass, so it carries this page's identity and reports back when it lands.
const badgeRetryHooks = {
    generation: () => pageGeneration,
    onResolved: (doi: DoiString, ok: boolean): void => {
        pageStateVersion++;
        if (noteLookupOutcome(doi, !ok)) showUnavailable();
        if (isSheets) return;
        // The indicator mints a fresh work signal, so the panel refresh runs
        // even when the previous pass was cancelled.
        beginWorkIndicator({stages: ["lookup"]});
        void checkPubPeer(null)
            .catch((err) => debugError("General: panel refresh after FORRT retry failed —", err))
            .finally(() => endWorkIndicator());
    },
};
/** Repaint every pill/panel badge against the current lookup state and notices. */
function repaintBadges(onlyDoi?: DoiString): void {
    updateIndicatorPillBadges(document, pageState, () => redacts, "pills", onlyDoi, badgeRetryHooks);
}

// Tell the service worker whether FLoRA is active on this tab so it can swap the
// toolbar icon (maroon = active, gray = inactive).


// Listen for popup messages (works regardless of gate checks above)
chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    if (typeof message !== "object" || message === null) return;
    const type = (message as { type?: string }).type;

    if (type === "FLORA_HIDE_UI") {
        floraHidden = true;
        pausedBySettings = false;
        closePageTour();
        hideAllFloraUI();
        reportInactive();
        sendResponse({ok: true});
    } else if (type === "FLORA_SHOW_UI") {
        floraHidden = false;
        pausedBySettings = false;
        resumeAutomaticWork();
        repaintBadges();
        showAllFloraUI();
        showUnavailable();
        void scanWholePage().catch((err) => debugError("General: resumed pass failed —", err));
        reportActiveState(true);
        sendResponse({ok: true});
    } else if (type === "FLORA_GET_STATE") {
        // content-search owns result pages and answers for them with its own summary.
        if (searchScriptOwns()) return;
        if (embedsOfficeDocument()) {
            // The document frame does the work and answers first. A late host answer only keeps the popup asking.
            setTimeout(() => sendResponse({hidden: floraHidden, findings: HOST_STILL_CHECKING} satisfies PageStateResponse),
                OFFICE_HOST_GRACE_MS);
            return true;
        }
        void pageFindings().then((findings) => sendResponse({hidden: floraHidden, findings} satisfies PageStateResponse));
        return true;
    } else if (type === "FLORA_OPEN_PANEL") {
        // The panel lives in the document frame; the host page stays silent rather than say "not opened".
        if (searchScriptOwns() || embedsOfficeDocument()) return;
        sendResponse({opened: openSidePanel()});
    } else if (type === "FLORA_GET_RECENT_LOG") {
        if (searchScriptOwns()) return;
        if (window !== window.top) {
            if (recentDebugEntries().length > 0) sendResponse({entries: recentDebugEntries()});
            return;
        }
        // The first frame to answer wins; let an Office document frame doing the work answer before the host page.
        setTimeout(() => sendResponse({entries: recentDebugEntries()}), DOCUMENT_FRAME_LOG_GRACE_MS);
        return true;
    } else if (type === "FLORA_START_PAGE_TOUR") {
        // Every frame, and content-search on its own pages, hears this; only the page's owner should answer.
        if (window === window.top && !searchScriptOwns()) {
            void startPageTourOnceIdle("article", pageTourAllowed, pageStartup).then((started) => sendResponse({started}));
            return true;
        }
        if (pageTourAllowed() && startPageTour("article")) sendResponse({started: true});
    } else if (type === "FLORA_CANCEL_PAGE_TOUR_START") {
        cancelPageTourStart();
    }
});

/**
 * Word/Excel Online run ORE in the document frame as well as the host page,
 * and the first frame to answer wins, so a host page that embeds a document
 * frame answers late, and only with "still checking".
 */
const OFFICE_HOST_GRACE_MS = 800;
const HOST_STILL_CHECKING: PageFindings = {
    checking: true,
    others: {papers: 0, checked: 0, unavailable: 0, retracted: 0, concern: 0, replications: 0, pubpeer: 0},
    panel: false,
};

/** The Word and Excel editor frames ORE runs in (see manifest.json), not any Office viewer embed. */
const OFFICE_EDITOR_FRAMES = 'iframe[src*=".officeapps.live.com/we/wordeditorframe.aspx"], iframe[src*=".officeapps.live.com/x/_layouts/"]';

function embedsOfficeDocument(): boolean {
    return window === window.top && !!document.querySelector(OFFICE_EDITOR_FRAMES);
}

let startupSettled = false;

/** True when no pass is running. */
async function workIsIdle(): Promise<boolean> {
    let idle = false;
    void waitForWorkToFinish().then(() => { idle = true; });
    await Promise.resolve();
    return idle;
}

/** The page's own paper(s): DOIs classified as the article, plus the primary DOI. */
function articleDois(): Set<DoiString> {
    const dois = new Set<DoiString>();
    for (const [doi, ctx] of doiContext) if (ctx === "article" && !invalidDois.has(doi)) dois.add(doi);
    const primary = extractPrimaryDOI(document);
    if (primary && !invalidDois.has(primary)) dois.add(primary);
    return dois;
}

/** The popup's summary: the article, then its references (or every paper on a page without one). */
async function pageFindings(): Promise<PageFindings> {
    const own = articleDois();
    const ownKeys = new Set([...own].map((doi) => doi.toLowerCase()));
    let article: PageFindings["article"];
    if (own.size > 0) {
        article = {retracted: false, concern: false, replications: 0, reproductions: 0, originals: 0,
            pubpeerComments: 0, incomplete: articlePubPeerUnavailable};
        for (const doi of own) {
            const state = pageState.get(doi);
            if (state?.status === "matched") {
                const stats = state.result.record.stats;
                article.replications += stats.n_replications_total;
                article.reproductions += stats.n_reproductions_total;
                article.originals += stats.n_originals_total;
            }
            if (state?.status === "error" || unavailableRetractionDois.has(doi)) article.incomplete = true;
        }
        for (const notice of redacts) {
            if (!ownKeys.has(notice.originDoi.toLowerCase())) continue;
            if (notice.kind === "retraction") article.retracted = true;
            else article.concern = true;
        }
        if (article.retracted) article.concern = false;
        article.pubpeerComments = Math.max(0, ...lastArticleFeedbacks.map((f) => f.total_comments));
    }
    const group = own.size > 0
        ? [...doiContext].filter(([doi, ctx]) => ctx === "reference" && !ownKeys.has(doi.toLowerCase())).map(([doi]) => doi)
        // A DOI list counts every paper it shows, including ones known only from a notice or PubPeer.
        : [...new Set([...pageState.keys(), ...redacts.map((n) => n.originDoi)])]
            .filter((doi) => pageState.get(doi)?.status !== "idle");
    const others = countFindings(group.filter((doi) => !invalidDois.has(doi)), {
        pageState, notices: redacts, hasComments: (doi) => pubPeerVerdict(doi) === "comments",
        checkFailed: (doi) => unavailableRetractionDois.has(doi) || pubPeerVerdict(doi) === "unavailable",
    });
    const loading = [...pageState.values()].some((state) => state.status === "loading");
    return {
        checking: !startupSettled || loading || !(await workIsIdle()),
        ...(article ? {article} : {}),
        others,
        panel: !floraHidden && !!document.querySelector("#flora-pubpeer-panel [data-flora-panel-tab]"),
    };
}

/** Open the page's side panel through its tab, as a reader's click would. */
function openSidePanel(): boolean {
    const host = document.getElementById("flora-pubpeer-panel");
    const tab = host?.querySelector<HTMLElement>("[data-flora-panel-tab]");
    if (floraHidden || !host || !tab) return false;
    if (host.dataset.floraPanelOpen !== "1") tab.click();
    return host.dataset.floraPanelOpen === "1";
}

function pageTourAllowed(): boolean {
    return !floraHidden && !isSheets && !isDocumentEditor() && !searchScriptOwns();
}

// The pause control on the work toast writes the snooze (or block) to storage
// itself, then announces it here so this page clears immediately instead of
// waiting for a reload.
document.addEventListener("flora-pause-site", () => {
    if (!floraHidden) pausedBySettings = true;
    floraHidden = true;
    closePageTour();
    hideAllFloraUI();
    reportInactive();
});

function pauseHosts(): string[] {
    const hosts = [location.hostname];
    if ((isWordOnline() || isExcel) && document.referrer) hosts.push(new URL(document.referrer).hostname);
    return hosts;
}

function followDomainPause(): void {
    onDomainPauseChange(pauseHosts, ({blocked, snoozedUntil}) => {
        if (blocked || snoozedUntil !== null) {
            if (!floraHidden) pausedBySettings = true;
            floraHidden = true;
            cancelWork();
            closePageTour();
            hideAllFloraUI();
            if (blocked) reportBlocked();
            else reportActiveState(false, snoozedUntil);
            debugLog(`General: ${blocked ? "disabled" : "snoozed"} on this domain from another tab — ORE hidden`);
            return;
        }
        if (!pausedBySettings) return;
        pausedBySettings = false;
        floraHidden = false;
        resumeAutomaticWork();
        repaintBadges();
        showAllFloraUI();
        void scanWholePage().catch((err) => debugError("General: pass after re-enabling failed —", err));
        reportActiveState(true);
    });
}

const MAX_SPREADSHEET_VALIDATIONS = 200;
const invalidDois = new Set<DoiString>();

function disownDoi(doi: DoiString): void {
    invalidDois.add(doi);
    removeNoticePillsFor(doi);
    if (extractPrimaryDOI(document) !== doi) return;
    document.querySelector(`.${INDICATOR_PILL_CLASS}[data-flora-title-pill]`)?.remove();
}

async function primaryDoiFastPath(): Promise<void> {
    if (floraHidden || !canStartAutomaticWork()) return;
    const generation = pageGeneration;
    const primary = extractPrimaryDOI(document);
    if (!primary) return;

    debugLog("General: primary DOI fast path —", primary);
    processedDois.add(primary);
    doiContext.set(primary, "article");
    pageState.set(primary, {status: "loading"});

    const rollback = (): void => {
        if (generation !== pageGeneration) return;
        processedDois.delete(primary);
        pageState.delete(primary);
        doiContext.delete(primary);
    };

    beginWorkIndicator({stages: ["scan"]});
    const validating = validateDOIs([primary]).catch(() => new Map<DoiString, boolean>());
    try {
        // "scan", not "lookup": the bar only moves forward, and the full page
        // pass runs alongside this one.
        reportWorkStage("scan", "Looking up this article…");
        const request: LookupRequest = {type: "FLORA_LOOKUP", dois: [primary]};
        const response = await safeSendMessage<LookupResponse>(request);
        if (generation !== pageGeneration) return;
        if (!response) {
            rollback();
            return;
        }
        if (noteLookupOutcome(primary, Boolean(response.errors[primary])) && !floraHidden) showUnavailable();
        if (response.errors[primary]) {
            pageState.set(primary, {status: "error", message: response.errors[primary]});
        } else if (response.results[primary]) {
            pageState.set(primary, {
                status: "matched",
                result: response.results[primary],
                source: "extracted"
            });
        } else {
            pageState.set(primary, {status: "no-match"});
        }
        pageStateVersion++;

        const validity = (await validating).get(primary);
        if (generation !== pageGeneration) return;
        if (validity === false) {
            debugLog(`General: primary DOI ${primary} rejected by doi.org — dropping it`);
            rollback();
            disownDoi(primary);
            // Scans skip a rejected DOI, so a retry could never clear it.
            if (noteLookupOutcome(primary, false)) showUnavailable();
            return;
        }

        placeTitleIndicatorPill();
        repaintBadges();
    } catch (err) {
        debugError(`Primary DOI fast path failed for ${primary} —`, err);
        rollback();
    } finally {
        endWorkIndicator();
    }
}

async function prefetchPubPeer(dois: DoiString[]): Promise<void> {
    const missing = [...new Set(dois)].filter((doi) => !knownPubPeer.has(doi));
    if (missing.length === 0) return;
    const unavailable = new Set<string>();
    const lookup = lookupPubPeerForDois(missing, unavailable)
        .then((found) => {
            for (const doi of missing) if (!unavailable.has(doi)) knownPubPeer.set(doi, found.get(doi) ?? null);
        })
        .catch((err) => debugWarn(`PubPeer: prefetch for ${missing.length} pill(s) failed —`, err));
    await Promise.race([lookup, new Promise((resolve) => setTimeout(resolve, PILL_DATA_WAIT_MS))]);
}

function looseAndTitleDois(dois: DoiString[]): DoiString[] {
    const primary = extractPrimaryDOI(document);
    const loose = dois.filter((doi) => doiContext.get(doi) === "other");
    return primary ? [primary, ...loose] : loose;
}

function whenIdle(fn: () => void, timeout = 1000): void {
    const ric = (window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: {timeout: number}) => number;
    }).requestIdleCallback;
    if (typeof ric === "function") {
        ric(fn, {timeout});
    } else {
        setTimeout(fn, 0);
    }
}

// Coalesce repeated mutation callbacks, including while the tab is in the background.
const runScanPasses = serializeWithRerun(async () => {
    if (!canStartAutomaticWork() || !await waitUntilVisible(activeWorkSignal())) return;
    if (floraHidden || !canStartAutomaticWork()) return;
    if (searchScriptOwns()) {
        debugLog("General: search results page — content-search owns it");
        return;
    }
    beginWorkIndicator({stages: ["scan", "validate", "augment", "notices", "lookup", "report"]});
    try {
        await runScanPass();
    } catch (err) {
        if (!isAbortError(err) && !isContextInvalidated(err)) reportCodeError("Scan pass failed", err);
    } finally {
        endWorkIndicator();
    }
});

async function scanWholePage(): Promise<void> {
    if (floraHidden || !canStartAutomaticWork()) return;
    await runScanPasses();
    if (pageTourAllowed()) void offerFirstPageTour("article", pageTourAllowed);
}

let nothingToFlagReportedFor: string | null = null;

function scanSummary(): ScanSummary | null {
    if (floraHidden) return null;
    const papers = new Set<DoiString>();
    const flagged = new Set<DoiString>();
    let incomplete = unavailableRetractionDois.size > 0 || articlePubPeerUnavailable;
    for (const [doi, state] of pageState) {
        if (invalidDois.has(doi) || state.status === "idle") continue;
        papers.add(doi);
        const verdict = pubPeerVerdict(doi);
        if (state.status === "error" || state.status === "loading" || verdict === "unavailable") incomplete = true;
        if (hasReplication(state) || verdict === "comments") flagged.add(doi);
    }
    for (const notice of redacts) {
        papers.add(notice.originDoi);
        flagged.add(notice.originDoi);
    }
    if (lastArticleFeedbacks.some((f) => f.total_comments > 0)) {
        const primary = extractPrimaryDOI(document);
        if (primary) {
            papers.add(primary);
            flagged.add(primary);
        }
    }
    return {papers: papers.size, flagged: flagged.size, incomplete};
}

function reportNothingToFlag(dois: DoiString[], flagged: boolean): void {
    const examined = new Set(dois).size;
    if (flagged) withdrawNothingFound();
    if (examined === 0 || flagged || unavailableRetractionDois.size > 0 || dois.some(doi => pageState.get(doi)?.status === "error")) return;
    if (nothingToFlagReportedFor === pageUrl(location.href)) return;
    nothingToFlagReportedFor = pageUrl(location.href);
    reportNothingFound(dois);
}

/**
 * Preserve unavailable checks for an explicit retry, independently of DOI scan
 * markers. Returns null when the check was abandoned (cancelled, hidden or
 * superseded): those DOIs carry no verdict and must be checked again.
 */
async function checkPageRetractions(dois: DoiString[]): Promise<RetractionResponse[] | null> {
    const passUrl = pageUrl(location.href);
    const generation = sheetFetchGen;
    const checkedPageGeneration = pageGeneration;
    const checkedSheetKey = isSheets ? currentSheetKey() : null;
    const navigated = () => (isSheets ? currentSheetKey() !== checkedSheetKey : pageUrl(location.href) !== passUrl)
        || generation !== sheetFetchGen || checkedPageGeneration !== pageGeneration;
    const signal = activeWorkSignal();
    const stale = () => signal?.aborted || floraHidden || isWorkCancelled()
        || navigated();
    try {
        const notices = await retractionCheck(dois);
        if (stale()) return null;
        for (const doi of dois) unavailableRetractionDois.delete(doi);
        if (unavailableRetractionDois.size === 0) {
            retryRetractions = null;
            showUnavailable();
        }
        return notices;
    } catch (error) {
        if (stale()) return null;
        for (const doi of dois) unavailableRetractionDois.add(doi);
        if (error instanceof Error && error.message.includes("Extension context invalidated")) {
            showUpdatedToast();
            return [];
        }
        debugWarn("Retraction checks unavailable —", error);
        retryRetractions = async () => {
            if (floraHidden || navigated()) return;
            if (retractionRetryQueued?.page === passUrl && retractionRetryQueued.generation === checkedPageGeneration && retractionRetryQueued.sheetGeneration === generation) return;
            const queuedSignal = activeWorkSignal();
            const wasCancelled = queuedSignal?.aborted;
            const queued = {page: passUrl, generation: checkedPageGeneration, sheetGeneration: generation};
            retractionRetryQueued = queued;
            try {
                await waitForWorkToFinish();
                if (floraHidden || navigated()) return;
                if (!wasCancelled && queuedSignal?.aborted) return;
                resumeAutomaticWork();
                beginWorkIndicator({stages: ["notices"]});
                try {
                    const recovered = await checkPageRetractions([...unavailableRetractionDois]);
                    if (!recovered || floraHidden || isWorkCancelled() || navigated()) return;
                    for (const notice of recovered) refNotices.set(notice.originDoi, notice);
                    refreshRedacts();
                    if (isSheets) {
                        const matched = [...pageState.entries()].flatMap(([doi, state]) =>
                            state.status === "matched" ? [{doi, result: state.result}] : []);
                        if (!isSheetsModalSuppressed()) renderSheetsModal(matched, redacts, sheetsModalCallbacks, sheetRows);
                    } else {
                        repaintBadges();
                        beginDomScanPass();
                        injectInlineRetractionPills(extractDoiOccurrences(document), new Map(redacts.map(n => [n.originDoi, n])));
                        lastRenderedPageStateVersion = -1;
                        await checkPubPeer(null);
                    }
                } finally { endWorkIndicator(); }
            } finally { if (retractionRetryQueued === queued) retractionRetryQueued = null; }
        };
        showUnavailable();
        return [];
    }
}

let lastPageEntryKey = currentPageEntry().key;
function syncPageNavigation(): void {
    const current = currentPageEntry();
    // A sheet export belongs to its spreadsheet/tab, regardless of selection or history entry.
    const samePage = isGoogleSheets
        ? sheetTabKey(parseSheetsUrl(lastUrl)) === currentSheetKey()
        : isSamePage({href: lastUrl, key: lastPageEntryKey}, current);
    lastUrl = current.href;
    lastPageEntryKey = current.key;
    if (samePage) return;
    pageGeneration++;
    resetWorkSummary();
    invalidDois.clear();
    processedDois.clear();
    seenDois.clear();
    doiContext.clear();
    lastArticleFeedbacks = [];
    articleFeedbacksFetched = false;
    articlePubPeerUnavailable = false;
    lastReferenceDoiKey = "";
    lastRenderedPageStateVersion = -1;
    pageState.clear();
    knownPubPeer.clear();
    redacts = [];
    pageNotices = [];
    refNotices.clear();
    resolvedReferences.clear();
    unavailableRetractionDois.clear();
    unavailableLookupDois.clear();
    clearOutages();
    retryRetractions = null;
    retractionRetryQueued = null;
    showUnavailable();
    pendingNothingToFlag = null;
    nothingToFlagReportedFor = null;
    augmentAttempted = false;
    resetRetractionPills();
    removeIndicatorPills();
    resetReferenceMarkers();
    resetLooseDoiPills();
    if (isSheets) {
        removeSheetsModal();
    } else {
        removeSidePanel();
    }
}
(window as Window & {navigation?: EventTarget}).navigation?.addEventListener("currententrychange", syncPageNavigation);

async function runScanPass(): Promise<void> {
    if (floraHidden || !canStartAutomaticWork()) return;
    syncPageNavigation();
    const scanPageGeneration = pageGeneration;
    const sheetGeneration = sheetFetchGen;
    const sheetIdentity = isSheets ? currentSheetKey() : null;
    const gridRevision = isExcel ? excelContentRevision() : 0;
    const pageChanged = () => scanPageGeneration !== pageGeneration
        || (isSheets && (sheetGeneration !== sheetFetchGen || sheetIdentity !== currentSheetKey()))
        || (isExcel && gridRevision !== excelContentRevision());
    // Fresh DOM scan pass — resets the per-pass findReferenceContainers memo.
    beginDomScanPass();
    reportWorkStage("scan", "Scanning this page for DOIs…");

    // Resolve reference-list DOIs in parallel with the FORRT lookup below.
    const refsPromise = isSheets ? Promise.resolve([]) : resolveReferenceDois();
    // finishReferences() takes the promise over below; an exit before that still
    // owns it, so a failure is reported instead of left unhandled.
    const abandonReferences = (): void =>
        void refsPromise.catch((err) => debugError("References: resolution failed —", err));
    // Same page, no verdict for these references: hand their scan markers back
    // once they resolve, so the pass that resumes marks them up instead of
    // treating them as done. A navigation in the meantime has already released
    // the markers, and the reused nodes may belong to a later pass by then.
    const releaseReferencesWhenResolved = (): void =>
        void refsPromise.then(
            (refs) => { if (!pageChanged()) releaseReferenceEntries(refs); },
            (err) => debugError("References: resolution failed —", err),
        );

    // Non-Sheets: one classification scan (allDois). Sheets: canvas extractDOIs + CSV.
    let dois: DoiString[];
    let classified: ClassifiedDois | null = null;
    if (isSheets) {
        dois = extractDOIs(document);
        const fromGrid = isExcel ? extractDOIsFromText(excelOnlineText()) : sheetCsvDois;
        if (fromGrid.length > 0) {
            dois = [...new Set([...dois, ...fromGrid])];
        }
    } else {
        classified = classifyPageDois(document);
        dois = classified.allDois;
    }
    // doi.org has already rejected these on this page; a pass that finds no
    // unseen DOI skips validation, so drop them here.
    dois = dois.filter((doi) => !invalidDois.has(doi));

    // DOI occurrences with source + anchor, so badges place without re-scanning.
    const occurrences = extractDoiOccurrences(document);

    const hasDoiChange = seenDois.hasUnseen(dois);
    seenDois.mark(dois);

    // Populate per-DOI context only when the set changed (idempotent map sets).
    if (classified) {
        for (const doi of classified.articleDois) doiContext.set(doi, "article");
        for (const doi of classified.referenceDois) doiContext.set(doi, "reference");
        for (const doi of classified.otherDois) doiContext.set(doi, "other");
    }
    if (classified && hasDoiChange) {
        debugLog("General: pageType =", classified.pageType);
        debugLog(classified.articleDois, "article DOIs,", classified.referenceDois, "reference DOIs,", classified.otherDois, "other DOIs");
    }
    debugLog(isSheets ? "Sheets:" : "General:", "Extracted DOIs:", dois.length, dois);
    reportWorkStage("scan", `Found ${count(dois.length, "DOI")} on this page`);

    // Validate extracted DOIs via doi.org — remove invalid ones
    const validateHere = !isSheets || dois.length <= MAX_SPREADSHEET_VALIDATIONS;
    if (hasDoiChange && dois.length > 0 && !validateHere) {
        debugLog(`Sheets: ${dois.length} DOIs is above ${MAX_SPREADSHEET_VALIDATIONS} — skipping doi.org validation`);
    }
    if (hasDoiChange && dois.length > 0 && validateHere) {
        beginWorkIndicator();
        try {
            reportWorkStage("validate", `Checking ${count(dois.length, "DOI")} resolve…`);
            const validation = await validateDOIs(dois);
            if (pageChanged()) {
                seenDois.clear();
                abandonReferences();
                return;
            }
            const before = dois.length;
            for (const [doi, ok] of validation) {
                if (!ok) disownDoi(doi);
            }
            dois = dois.filter((doi) => validation.get(doi) !== false);
            const removed = before - dois.length;
            if (removed > 0) {
                debugLog(`Validation: removed ${removed} invalid DOI(s)`);
            }
        } catch (err) {
            debugWarn(`Validation unavailable for ${dois.length} DOI(s) — keeping them all:`, err);
        } finally {
            endWorkIndicator();
        }
    }

    if (pageChanged()) {
        seenDois.clear();
        abandonReferences();
        return;
    }

    // Drop occurrences inside FLoRA's own UI so we don't pill our own panel rows.
    const FLORA_UI_IDS = ["flora-pubpeer-panel", "flora-banner-host", "flora-setup-prompt", "flora-sheets-modal"];
    const validDois = new Set(dois);
    const pageOccurrences = occurrences.filter(
        (occ) => validDois.has(occ.doi) && !FLORA_UI_IDS.some((id) => occ.anchor.closest(`#${id}`) !== null)
    );

    // Retraction check for the page's own DOIs. Reference resolution (title
    // augmentation, PMC ids) can take many seconds against rate-limited APIs,
    // so the pass does not wait for it: finishReferences() pills those
    // references when their DOIs arrive.
    if (hasDoiChange && dois.length > 0) {
        reportWorkStage("notices", `Checking ${count(dois.length, "DOI")} for retractions…`);
        const notices = await checkPageRetractions(dois);
        if (pageChanged()) {
            seenDois.clear();
            abandonReferences();
            return;
        }
        if (!notices) {
            // Abandoned mid-check on this page: give back the scan markers, so
            // the pass that resumes checks these DOIs instead of skipping them.
            seenDois.clear();
            releaseReferencesWhenResolved();
            return;
        }
        pageNotices = notices;
        refreshRedacts();
        if (!isSheets) repaintBadges();
        injectInlineRetractionPills(
            pageOccurrences,
            new Map(redacts.map((r) => [r.originDoi, r] as const)),
        );
    }
    const refsDone = finishReferences(refsPromise);

    // Filter out already-processed DOIs
    const newDois = dois.filter((doi) => !processedDois.has(doi));

    // If no valid DOIs found, try augmenting from page title in the background
    if (newDois.length === 0 && dois.length === 0) {
        debugLog("No valid DOIs found on page, attempting title augmentation");
        if (!isSheets) placeTitleIndicatorPill();
        if (!isSheets) repaintBadges();
        if (!isSheets) augmentFromTitle().catch((err) => debugError("Title augmentation failed —", err));
        if (!isSheets) void checkPubPeer(refsDone);
        return;
    }

    if (newDois.length === 0) {
        debugLog("No new DOIs (all already processed)");
        // Re-place the title pills against the live DOM — hydrating SPAs (e.g.
        // Sage) re-render and wipe previously placed pills, and this pass
        // (triggered by that mutation) would otherwise return without restoring them.
        if (!isSheets) placeTitleIndicatorPill();
        if (!isSheets) injectLooseDoiPills({
            occurrences: pageOccurrences,
            primary: extractPrimaryDOI(document),
            context: doiContext,
            pageState,
            noticed: new Set(redacts.map((r) => r.originDoi)),
            pubpeer: knownPubPeer,
        });
        if (!isSheets) repaintBadges();
        if (!isSheets) void checkPubPeer(refsDone);
        return;
    }
    debugLog(isSheets ? "Sheets:" : "General:", "New DOIs to look up:", newDois.length, newDois);

    for (const doi of newDois) {
        processedDois.add(doi);
    }

    // Mark all as loading
    for (const doi of newDois) {
        pageState.set(doi, {status: "loading"});
    }

    const request: LookupRequest = {type: "FLORA_LOOKUP", dois: newDois};

    beginWorkIndicator();
    try {
        // Only the lookup itself gets the error banner. Everything after it is
        // our own rendering, and a throw there is a bug on this page's markup —
        // reporting that as a failed lookup sends the reader chasing an outage
        // that isn't happening.
        let response: LookupResponse | undefined;
        try {
            reportWorkStage("lookup", `Looking up ${count(newDois.length, "DOI")} in FLoRA…`);
            response = await safeSendMessage<LookupResponse>(request);
        } catch (err) {
            if (pageChanged()) return;
            if (isWorkCancelled()) {
                for (const doi of newDois) {
                    processedDois.delete(doi);
                    pageState.delete(doi);
                }
                pageStateVersion++;
                return;
            }
            debugError("Replication lookup failed:", err);
            for (const doi of newDois) {
                pageState.set(doi, {status: "error", message: "FORRT unavailable"});
                noteLookupOutcome(doi, true);
            }
            pageStateVersion++;
            if (floraHidden) return;
            if (!isSheets) placeTitleIndicatorPill();
            repaintBadges();
            showUnavailable();
            return;
        }
        if (pageChanged()) return;
        if (!response) {
            // Extension context invalidated (reload/update) — stale script, stop quietly.
            if (!isSheets) placeTitleIndicatorPill();
            return;
        }
        debugLog("Lookup response:", Object.keys(response.results).length, "results,", Object.keys(response.errors).length, "errors");

        // Per-DOI errors are provider failures (HTTP error, network, time
        // budget, malformed record); a DOI with no record is a no-match.
        let unavailableChanged = false;
        for (const doi of newDois) {
            if (noteLookupOutcome(doi, Boolean(response.errors[doi]))) unavailableChanged = true;
            if (response.errors[doi]) {
                pageState.set(doi, {
                    status: "error",
                    message: response.errors[doi]
                });
            } else if (response.results[doi]) {
                pageState.set(doi, {
                    status: "matched",
                    result: response.results[doi],
                    source: "extracted"
                });
            } else {
                pageState.set(doi, {status: "no-match"});
            }
        }
        pageStateVersion++; // signal that replication data is now available
        if (unavailableChanged && !floraHidden) showUnavailable();

        // Paused, hidden or cancelled while the lookup ran — the results stay
        // in pageState for a later pass, but nothing goes on the page.
        if (floraHidden || isWorkCancelled()) return;

        try {
            if (isSheets) reportWorkStage("report", "Generating report…");
            else if (extractPrimaryDOI(document) || isDocumentEditor()) reportWorkStage("lookup", "Marking up the page…");
            else reportWorkStage("report", "Marking up the page…");
            // Collect matched DOIs for display
            // On Sheets, skip the "still in DOM" re-check — the canvas DOM is unreliable
            const currentDois = isSheets ? null : new Set(dois);
            const matched = [...pageState.entries()]
                .filter(([doi, s]) => {
                    if (s.status !== "matched") return false;
                    if (!isSheets && !currentDois!.has(doi)) return false;
                    // Only include DOIs that actually have replication or reproduction data
                    const stats = s.result.record.stats;
                    return stats.n_replications_total > 0 || stats.n_reproductions_total > 0;
                })
                .map(([doi, s]) => ({
                    doi,
                    result: (s as {
                        status: "matched";
                        result: import("../shared/types").ReplicationResult;
                        source: "extracted"
                    }).result,
                }));

            debugLog("Matched DOIs with replication data:", matched.length, matched.map(m => m.doi));
            if (isSheets) {
                if (isSheetsModalSuppressed()) removeSheetsModal();
                else renderSheetsModal(matched, redacts, sheetsModalCallbacks, sheetRows);
            } else {
                void checkPubPeer(refsDone);
            }

            // Merged indicator pills (skip on Google Sheets — modal only).
            if (!isSheets) {
                await prefetchPubPeer(looseAndTitleDois(dois));
                if (pageChanged() || floraHidden || isWorkCancelled()) return;
                placeTitleIndicatorPill();
                injectLooseDoiPills({
                    occurrences: pageOccurrences,
                    primary: extractPrimaryDOI(document),
                    context: doiContext,
                    pageState,
                    noticed: new Set(redacts.map((r) => r.originDoi)),
                    pubpeer: knownPubPeer,
                });
                repaintBadges();
                if (document.querySelector(`.${INDICATOR_PILL_CLASS}`)) void maybeOfferFeedback(() => pageGeneration, () => !floraHidden && pageTourAllowed());
                const flagged = matched.length > 0 || redacts.length > 0;
                if (refsPending > 0) {
                    // Verdict waits for the references still being resolved.
                    pendingNothingToFlag = {dois, flagged};
                    reportWorkStage("augment", "Resolving references without a DOI…");
                } else {
                    reportNothingToFlag(dois, flagged);
                }
            }
        } catch (err) {
            // Rendering failed after a successful lookup: log it for a bug
            // report rather than blaming the service the reader can't fix.
            reportCodeError("Rendering replication results failed", err);
        }
    } finally {
        endWorkIndicator();
    }
}

/**
 * Look up FORRT data for reference DOIs the page scan did not look up, and
 * repaint their pills and badges while loading and once answered. Returns
 * false when abandoned (see lookUpMissingReferenceStates).
 */
async function lookUpReferenceStates(dois: DoiString[], abandoned: () => boolean): Promise<boolean> {
    const looked = await lookUpMissingReferenceStates(pageState, dois.filter((doi) => !invalidDois.has(doi)), {
        send: (missing) => {
            reportWorkStage("lookup", `Looking up ${count(missing.length, "reference")} in FLoRA…`);
            return safeSendMessage<LookupResponse>({type: "FLORA_LOOKUP", dois: missing});
        },
        onLoading: () => repaintBadges(),
        abandoned,
    });
    if (!looked) return false;
    if (looked.length === 0) return true;
    for (const doi of looked) doiContext.set(doi, "reference");
    pageStateVersion++;
    if (!floraHidden && !isWorkCancelled()) repaintBadges();
    return true;
}

/**
 * Second half of a scan pass, off the pass's own timeline: once the DOI-less
 * references are resolved, check them for retractions, pill them, look up
 * their FORRT data, refresh the badges, and settle the "nothing to flag"
 * verdict the pass left open. Keeps the work toast up while it runs. Resolves
 * to every reference resolved on the page so far, or [] when the work was
 * abandoned. Never rejects — a failure
 * releases the reference entries so a later pass can retry them.
 */
function finishReferences(refsPromise: Promise<ResolvedReference[]>): Promise<ResolvedReference[]> {
    const passUrl = pageUrl(lastUrl);
    const generation = pageGeneration;
    const stale = () => pageUrl(location.href) !== passUrl || generation !== pageGeneration;
    refsPending++;
    beginWorkIndicator();
    return refsPromise
        .then(async (resolvedRefs) => {
            // Navigation already released old markers; reused nodes may now belong to a new pass.
            if (stale()) return [];
            if (floraHidden || isWorkCancelled()) {
                releaseReferenceEntries(resolvedRefs);
                return [];
            }
            let notices: RetractionResponse[] = [];
            if (resolvedRefs.length > 0) {
                try {
                    reportWorkStage("notices", `Checking ${count(resolvedRefs.length, "reference")} for retractions…`);
                    const checked = await checkPageRetractions([...new Set(resolvedRefs.map((r) => r.doi))]);
                    if (stale()) return [];
                    // No verdict for these references: hand their markers back for a later pass.
                    if (!checked || floraHidden || isWorkCancelled()) {
                        releaseReferenceEntries(resolvedRefs);
                        return [];
                    }
                    notices = checked;
                    for (const n of notices) refNotices.set(n.originDoi, n);
                    refreshRedacts();
                    const refDois = [...new Set(resolvedRefs.map((r) => r.doi))];
                    const abandoned = () => stale() || floraHidden || isWorkCancelled();
                    const looked = await lookUpReferenceStates(refDois, abandoned);
                    if (looked) await prefetchPubPeer(refDois);
                    if (stale()) return [];
                    if (!looked || floraHidden || isWorkCancelled()) {
                        releaseReferenceEntries(resolvedRefs);
                        return [];
                    }
                    reportWorkStage("notices", `Marking up ${count(resolvedRefs.length, "reference")}…`);
                    renderResolvedReferences(resolvedRefs, new Map(redacts.map((r) => [r.originDoi, r] as const)), pageState, knownPubPeer);
                    if (!isSheets) repaintBadges();
                } catch (err) {
                    if (stale()) return [];
                    releaseReferenceEntries(resolvedRefs);
                    reportCodeError(`References: marking up ${resolvedRefs.length} resolved reference(s) failed`, err);
                    return [];
                }
            }
            const pageRefs = resolvedReferences.merge(resolvedRefs);
            const looked = await lookUpReferenceStates(pageRefs.map((r) => r.doi),
                () => stale() || floraHidden || isWorkCancelled());
            if (!looked) return [];
            if (pendingNothingToFlag && refsPending === 1) {
                const {dois, flagged} = pendingNothingToFlag;
                pendingNothingToFlag = null;
                const replicated = pageRefs.some(({doi}) => hasReplication(pageState.get(doi)));
                reportNothingToFlag([...dois, ...pageRefs.map(ref => ref.doi)], flagged || notices.length > 0 || replicated);
            }
            return pageRefs;
        })
        .catch((err) => {
            debugError("References: resolution failed —", err);
            return [];
        })
        .finally(() => {
            refsPending--;
            endWorkIndicator();
        });
}

/**
 * Place the merged FLoRA indicator pill (DOI + Open Access + PubPeer +
 * retraction/replication badge) beside the article title, keyed off the
 * primary DOI rather than the on-page occurrence scan so it still surfaces
 * when the primary DOI is only found via URL/meta tags. Idempotent — checks
 * the live DOM rather than a separate processed flag, so it self-heals if a
 * hydrating SPA wipes the title's children.
 */
const TITLE_SEARCH_ATTR = "data-flora-title-search";

function placeTitleIndicatorPill(): void {
    const primaryDoi = extractPrimaryDOI(document);
    // A page that swaps in another paper keeps its URL; its old pill goes.
    const placed = document.querySelector(`.${INDICATOR_PILL_CLASS}[data-flora-title-pill]`);
    // A pill found by title search has no page DOI to match.
    if (placed && (placed.getAttribute("data-flora-doi") === primaryDoi || (!primaryDoi && placed.hasAttribute(TITLE_SEARCH_ATTR)))) return;
    placed?.remove();
    if (!primaryDoi || invalidDois.has(primaryDoi)) return;
    const titleEl = findArticleTitle(document);
    if (!titleEl && !currentSiteAdapter()?.titlePill?.length) return;

    const retraction = redacts.find((r) => r.originDoi === primaryDoi) ?? null;
    const state = pageState.get(primaryDoi);
    const stats = state?.status === "matched" ? state.result.record.stats : null;

    const pill = createIndicatorPill({
        doi: primaryDoi,
        oaStatus: articleOpenAccess(primaryDoi),
        pubpeer: knownPubPeer.get(primaryDoi),
        retraction,
        replicationsCount: stats?.n_replications_total ?? null,
        reproductionsCount: stats?.n_reproductions_total ?? null,
    });
    insertTitlePill(pill, titleEl);
}

function insertTitlePill(pill: HTMLElement, title: HTMLElement | null): boolean {
    pill.setAttribute("data-flora-title-pill", "");
    const adapter = currentSiteAdapter();
    if (!applyPlacement(adapter?.titlePill, document.documentElement, pill, "title pill")) {
        if (!title) return false;
        placeTitlePill(pill, title);
    }
    applyPillStyle(pill, adapter, "title");
    return true;
}

// Gate augmentFromTitle to real article pages — avoids polluting the cache.
function isScholarlyArticlePage(): boolean {
    return document.querySelector(
        'meta[name="citation_title"],'
        + 'meta[name="citation_doi"],'
        + 'meta[name="citation_author"],'
        + 'meta[name="citation_journal_title"],'
        + 'meta[name="citation_publisher"],'
        + 'meta[name="prism.doi"],'
        + 'meta[name="prism.publicationName"],'
        + 'meta[name="dc.identifier" i],'
        + 'meta[name="dc.title" i],'
        + 'meta[name="DC.Identifier" i]'
    ) !== null;
}

/**
 * Silently try to resolve a DOI from the page title via Crossref/OpenAlex.
 * Runs in the background with no UI.
 */
async function augmentFromTitle(): Promise<void> {
    if (augmentAttempted) return;
    augmentAttempted = true;
    const generation = pageGeneration;
    const signal = activeWorkSignal();
    const stale = () => generation !== pageGeneration || signal?.aborted || floraHidden || isWorkCancelled();

    if (!isScholarlyArticlePage()) {
        debugLog("Title augmentation: skipped — page is not a scholarly article");
        return;
    }

    const titleEl = findArticleTitle(document);
    const pageTitle = metaContent(document, ['meta[name="citation_title"]', 'meta[name="dc.title" i]'])
        || titleEl?.textContent?.trim()
        || document.title?.trim();

    if (!pageTitle) return;

    let resolvedDoi: DoiString | undefined;
    try {
        const augmented = await augmentDOIsViaWorker([{
            title: pageTitle,
            sourceUrl: location.href,
            ...extractPageAugmentationMetadata(document),
        }]);
        if (stale()) return;
        resolvedDoi = augmented.get(pageTitle) ?? undefined;
        debugLog("Title augmentation:", resolvedDoi ? `resolved to ${resolvedDoi}` : "no match");
        if (resolvedDoi) {
            processedDois.add(resolvedDoi);
            const request: LookupRequest = {
                type: "FLORA_LOOKUP",
                dois: [resolvedDoi]
            };
            const lookup = await safeSendMessage<LookupResponse>(request);
            if (stale()) return;
            if (lookup) {
                if (lookup.errors[resolvedDoi]) {
                    pageState.set(resolvedDoi, {status: "error", message: lookup.errors[resolvedDoi]});
                } else if (lookup.results[resolvedDoi]) {
                    pageState.set(resolvedDoi, {status: "matched", result: lookup.results[resolvedDoi], source: "augmented"});
                } else {
                    pageState.set(resolvedDoi, {status: "no-match"});
                }
                pageStateVersion++;
            }

            // Augmented DOI isn't in `dois` — extractPrimaryDOI won't find it either
            // (it was never on the page), so placeTitleIndicatorPill() never fires
            // for this path. Pill it beside the title here instead.
            if (titleEl && !document.querySelector(`.${INDICATOR_PILL_CLASS}[data-flora-title-pill]`)) {
                try {
                    const notices = await checkPageRetractions([resolvedDoi]);
                    if (!notices || stale()) return;
                    await prefetchPubPeer([resolvedDoi]);
                    if (stale()) return;
                    // Same marker as placeTitleIndicatorPill so neither path double-pills.
                    const state = pageState.get(resolvedDoi);
                    const stats = state?.status === "matched" ? state.result.record.stats : null;
                    const pill = createIndicatorPill({
                        doi: resolvedDoi,
                        oaStatus: articleOpenAccess(resolvedDoi),
                        pubpeer: knownPubPeer.get(resolvedDoi),
                        retraction: notices[0] ?? null,
                        replicationsCount: stats?.n_replications_total ?? null,
                        reproductionsCount: stats?.n_reproductions_total ?? null,
                    });
                    pill.setAttribute(TITLE_SEARCH_ATTR, "");
                    insertTitlePill(pill, titleEl);
                } catch (err) {
                    debugWarn(`Title pill for augmented ${resolvedDoi} failed —`, err);
                }
            }
        }
    } catch (err) {
        debugWarn("Title augmentation failed —", err);
        if (resolvedDoi && !stale()) {
            pageState.set(resolvedDoi, {status: "error", message: err instanceof Error ? err.message : String(err)});
            pageStateVersion++;
            augmentAttempted = false;
        }
    } finally {
        // Abandoned on this page, so the resumed pass gets to try the title again.
        // A newer generation owns the flag by then and keeps its own attempt.
        if (generation === pageGeneration && (signal?.aborted || floraHidden || isWorkCancelled())) {
            augmentAttempted = false;
        }
    }
}

function metaContent(doc: Document, selectors: string[]): string | null {
    for (const selector of selectors) {
        const value = doc.querySelector<HTMLMetaElement>(selector)?.content?.trim();
        if (value) return value;
    }
    return null;
}

function parseYear(value: string | null): number | null {
    const match = value?.match(/\b((?:19|20)\d{2})\b/);
    return match ? Number(match[1]) : null;
}

function readJsonLdObjects(doc: Document): unknown[] {
    const values: unknown[] = [];
    for (const script of doc.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]')) {
        try {
            const parsed = JSON.parse(script.textContent ?? "");
            if (Array.isArray(parsed)) values.push(...parsed);
            else values.push(parsed);
        } catch {
            // Invalid publisher JSON-LD should not block title augmentation.
        }
    }
    return values;
}

function firstJsonLdAuthorName(value: unknown): string | null {
    if (!value || typeof value !== "object") return null;
    const author = (value as {author?: unknown}).author;
    const firstAuthor = Array.isArray(author) ? author[0] : author;
    if (typeof firstAuthor === "string") return firstAuthor;
    if (firstAuthor && typeof firstAuthor === "object") {
        const {familyName, name} = firstAuthor as {familyName?: unknown; name?: unknown};
        if (typeof familyName === "string") return familyName;
        if (typeof name === "string") return name;
    }
    return null;
}

function jsonLdDate(value: unknown): string | null {
    if (!value || typeof value !== "object") return null;
    const item = value as {datePublished?: unknown; dateCreated?: unknown; dateModified?: unknown};
    for (const date of [item.datePublished, item.dateCreated, item.dateModified]) {
        if (typeof date === "string") return date;
    }
    return null;
}

/**
 * Pull the article's first author and publication year from page metadata
 * (citation_/dc. meta tags, then JSON-LD) so augmentDOIs can disambiguate
 * between similarly-titled works.
 */
function extractPageAugmentationMetadata(doc: Document): Omit<DoiAugmentRequest, "title"> {
    const firstAuthor =
        metaContent(doc, [
            'meta[name="citation_author"]',
            'meta[name="dc.creator"]',
            'meta[name="DC.creator"]',
            'meta[name="author"]',
        ]) ??
        readJsonLdObjects(doc).map(firstJsonLdAuthorName).find((author): author is string => !!author) ??
        null;

    const date =
        metaContent(doc, [
            'meta[name="citation_publication_date"]',
            'meta[name="citation_online_date"]',
            'meta[name="dc.date"]',
            'meta[name="DC.date"]',
            'meta[property="article:published_time"]',
        ]) ??
        readJsonLdObjects(doc).map(jsonLdDate).find((value): value is string => !!value) ??
        null;

    return {
        firstAuthor,
        year: parseYear(date),
    };
}

let pendingPanelPass = 0;

async function checkPubPeer(refsPromise: Promise<unknown> | null): Promise<void> {
    const signal = activeWorkSignal() ?? null;
    if (isSheets || floraHidden || isWorkCancelled()) return;
    const passUrl = pageUrl(location.href);
    const generation = pageGeneration;
    const editorSnapshot = isDocumentEditor() ? editorContentSnapshot() : null;
    const navigated = () => pageUrl(location.href) !== passUrl || generation !== pageGeneration
        || editorSnapshot !== null && editorContentSnapshot() !== editorSnapshot;
    const primaryDoi = extractPrimaryDOI(document);
    const editorDocument = isDocumentEditor();
    if (!primaryDoi && !editorDocument) return;
    beginWorkIndicator();
    let pendingToken: string | null = null;
    try {
        const startArticleLookup = (doi: DoiString) => lookupArticlePubPeer(doi, passUrl, signal, knownPubPeer.get(doi))
            .then(({feedbacks, feedback, unavailable}) => {
                if (unavailable) {
                    if (!signal?.aborted) debugWarn("Article PubPeer data unavailable");
                } else {
                    knownPubPeer.set(doi, feedback);
                }
                return {feedbacks, unavailable};
            });
        const earlyArticle = primaryDoi && !editorDocument && !articleFeedbacksFetched ? startArticleLookup(primaryDoi) : null;
        pendingToken = primaryDoi && !editorDocument && !hasSidePanel() ? String(++pendingPanelPass) : null;
        const token = pendingToken;
        if (token) {
            renderSidePanel(articleFeedbacksFetched ? lastArticleFeedbacks : [], [], pageState, doiContext, new Map(), redacts,
                null, undefined, {pending: articleFeedbacksFetched && !articlePubPeerUnavailable ? undefined : token});
            void earlyArticle?.then((article) => {
                if (article.unavailable || signal?.aborted || floraHidden || isWorkCancelled() || navigated()
                    || !isPendingSidePanel(token)) return;
                renderSidePanel(article.feedbacks, [], pageState, doiContext, new Map(), redacts);
            }).catch(() => {});
        }
        // The pass's reference resolution must settle first; the page's full
        // reference set then comes from resolvedReferences.
        if (refsPromise) await refsPromise;
        if (signal?.aborted || navigated()) return;
        const pageRefs = editorDocument ? editorAnnotatedReferences() : resolvedReferences.all();
        // Covers references whose lookup an earlier pass abandoned, and
        // document-editor annotations, so markers and the report can settle.
        if (!await lookUpReferenceStates(pageRefs.map(ref => ref.doi), () => !!signal?.aborted || navigated())) return;

        // Union resolved refs with on-page reference DOIs for full PubPeer coverage.
        const seen = new Set<DoiString>();
        const referenceDois: DoiString[] = [];
        for (const r of pageRefs) {
            if (seen.has(r.doi)) continue;
            seen.add(r.doi);
            referenceDois.push(r.doi);
        }
        for (const [doi, ctx] of doiContext) {
            if (ctx !== "reference" || editorDocument) continue;
            if (seen.has(doi)) continue;
            seen.add(doi);
            referenceDois.push(doi);
        }

        // Skip re-run when article is fetched, ref DOI set is unchanged, and no new FORRT data.
        const refKey = [...referenceDois].sort().join("|");
        if (articleFeedbacksFetched && refKey === lastReferenceDoiKey && lastRenderedPageStateVersion === pageStateVersion) return;

        if (floraHidden || isWorkCancelled() || navigated()) return;
        // Article: the same per-DOI result its pill shows, with a page-URL
        // match as fallback, once per page. References: one batched, cached lookup.
        const articlePromise = !primaryDoi
            ? Promise.resolve({feedbacks: [] as PubPeerFeedback[], unavailable: false})
            : articleFeedbacksFetched
            ? Promise.resolve({feedbacks: lastArticleFeedbacks, unavailable: articlePubPeerUnavailable})
            : earlyArticle ?? startArticleLookup(primaryDoi);
        const unavailableReferences = new Set<string>();
        reportWorkStage("lookup", `Checking PubPeer for ${count(referenceDois.length + (primaryDoi ? 1 : 0), "paper")}…`);
        const [article, refFeedbackByDoi, articleTitle] = await Promise.all([
            articlePromise,
            lookupPubPeerForDois(referenceDois, unavailableReferences, signal),
            primaryDoi ? fetchTitleByDoi(primaryDoi, signal) : Promise.resolve(editorTitle()),
        ]);
        if (signal?.aborted || floraHidden || isWorkCancelled() || navigated()) return;
        articleFeedbacksFetched = true;
        // On an article page a failed reference lookup shows on that reference's
        // pill, not as the article's state. Documents have no pills, so there
        // the panel keeps the unavailable state and Retry, as before.
        articlePubPeerUnavailable = article.unavailable || (editorDocument && unavailableReferences.size > 0);
        if (article.feedbacks.some((f) => f.total_comments > 0)
            || [...refFeedbackByDoi.values()].some((f) => f.total_comments > 0)) withdrawNothingFound();
        lastArticleFeedbacks = article.feedbacks;
        lastReferenceDoiKey = refKey;

        // Panel lists only refs with PubPeer comments, a notice, or FORRT data.
        const noticeDois = new Set(redacts.map((r) => r.originDoi));
        const flagged = referenceDois.filter((doi) => {
            const fb = refFeedbackByDoi.get(doi);
            return (fb !== undefined && fb.total_comments > 0)
                || noticeDois.has(doi)
                || hasReplication(pageState.get(doi));
        });
        if (pendingToken && hasSidePanel()) {
            renderSidePanel(article.feedbacks,
                flagged.map((doi) => ({doi, title: refFeedbackByDoi.get(doi)?.title ?? ""})),
                pageState, doiContext, refFeedbackByDoi, redacts, articleTitle, undefined,
                {pending: articlePubPeerUnavailable ? pendingToken : undefined});
        }
        const panelRefs = await Promise.all((editorDocument ? referenceDois : flagged).map(async (doi) => {
            const title = refFeedbackByDoi.get(doi)?.title
                ?? (await fetchTitleByDoi(doi, signal))
                ?? doi;
            return {doi, title};
        }));

        if (signal?.aborted || floraHidden || isWorkCancelled() || navigated()) return;
        reportWorkStage("report", "Generating report…");
        lastRenderedPageStateVersion = pageStateVersion;
        renderSidePanel(article.feedbacks, panelRefs, pageState, doiContext, refFeedbackByDoi, redacts, articleTitle,
            articlePubPeerUnavailable ? async () => {
                if (floraHidden || navigated()) return;
                resumeAutomaticWork();
                articleFeedbacksFetched = false;
                beginWorkIndicator({stages: ["scan"]});
                try { await checkPubPeer(null); }
                finally { endWorkIndicator(); }
            } : undefined, {documentMode: editorDocument});

    } catch (err) {
        if (!signal?.aborted) debugWarn("PubPeer panel: lookup or render failed —", err);
    } finally {
        if (pendingToken) dropPendingSidePanel(pendingToken);
        endWorkIndicator();
    }
}

function currentSheetKey(): string {
    return isExcel ? excelWorkbookKey() : sheetTabKey(parseSheetsUrl(location.href));
}

function isSheetsModalSuppressed(): boolean {
    if (Date.now() < snoozeUntil) return true;
    if (dismissedSheets.has(currentSheetKey())) return true;
    return false;
}

const sheetsModalCallbacks: SheetsModalCallbacks = {
    onDismiss() {
        dismissedSheets.add(currentSheetKey());
        debugLog("Sheets modal dismissed for tab:", currentSheetKey());
    },
    onSnooze() {
        snoozeUntil = Date.now() + SHEETS_SNOOZE_MINUTES * 60 * 1000;
        debugLog("Sheets modal snoozed until", new Date(snoozeUntil).toLocaleTimeString());
    },
};

const SHEET_UNAVAILABLE = "The full sheet couldn't be loaded.";
const EXCEL_VISIBLE_ONLY =
    "Excel only draws the rows on screen, so ORE checks those. Scroll the sheet to cover the rest.";

/** Fetch the active tab in full, falling back to visible cells if export fails. */
async function fetchSheetDois(): Promise<void> {
    const parsed = parseSheetsUrl(location.href);
    if (!parsed) return;
    if (!canStartAutomaticWork() || !await waitUntilVisible(activeWorkSignal())) return;
    const current = parseSheetsUrl(location.href);
    if (floraHidden || !canStartAutomaticWork() || !current ||
        current.spreadsheetId !== parsed.spreadsheetId || current.gid !== parsed.gid) return;

    const alert = document.getElementById("flora-alert-toast");
    if (alert?.textContent?.includes(SHEET_UNAVAILABLE)) alert.remove();
    const myGen = sheetFetchGen;
    const isCurrent = () => myGen === sheetFetchGen &&
        sheetTabKey(parsed) === sheetTabKey(parseSheetsUrl(location.href));
    let unavailable = false;
    // One work indicator spans the export and the scan, so Cancel reaches the
    // worker request and a single toast covers the whole pass.
    beginWorkIndicator({stages: ["scan"]});
    try {
        try {
            reportWorkStage("scan", "Exporting this sheet tab…");
            const {csv, fullTab} = await fetchSheetCsv(parsed);
            if (!isCurrent()) return;
            sheetCsvDois = extractDOIsFromText(csv);
            sheetRows = fullTab ? {gid: parsed.gid, byDoi: sheetRowsByDoi(csv)} : undefined;
            debugLog(`Sheets: CSV export found ${sheetCsvDois.length} DOIs`);
        } catch (err) {
            if (!isCurrent() || isAbortError(err)) return;
            sheetCsvDois = [];
            sheetRows = undefined;
            unavailable = true;
            debugWarn("Sheets: full-tab export unavailable — checking visible cells only", err);
        }
        if (isWorkCancelled()) return;
        await scanWholePage().catch((err) => debugError("Sheets: scan pass failed —", err));
    } finally {
        endWorkIndicator();
    }
    if (!isCurrent() || isWorkCancelled()) return;
    if (unavailable) {
        showToast(SHEET_UNAVAILABLE, {
            title: "ORE checked only the visible cells", tone: "info", duration: 0,
            action: {label: "Retry", onClick: () => { resumeAutomaticWork(); return fetchSheetDois(); }},
        });
    } else if (sheetCsvDois.length === 0 && extractDOIs(document).length === 0) {
        showToast("No DOIs found in this sheet tab.");
    }
}


async function startOnPage(): Promise<void> {
    setScanSummarySource(scanSummary);
    installOpenAlexLimitNotice();
    // Applicable page — mark the toolbar icon active for this tab.
    if (floraHidden) reportInactive();
    else reportActiveState(true);
    followDomainPause();
    // Show setup prompt if email not configured (non-blocking — extension still runs)
    if (!floraHidden && !(await isSetupComplete())) {
        renderSetupPrompt().catch((err) => debugError("Setup prompt failed to render —", err));
    }
    const startFlora = (): void => {
        if (isGoogleDocs()) startGoogleDocs(() => {
            if (document.hidden || floraHidden || !canStartAutomaticWork()) return;
            void scanWholePage().catch(err => debugError("Google Docs: scan failed —", err));
        });
        if (isExcel) {
            let toldAboutScrolling = false;
            startExcelOnline(() => {
                if (document.hidden || floraHidden || !canStartAutomaticWork()) return;
                if (!toldAboutScrolling) {
                    toldAboutScrolling = true;
                    showToast(EXCEL_VISIBLE_ONLY);
                }
                void scanWholePage().catch(err => debugError("Excel: scan failed —", err));
            });
        } else if (isSheets) {
            // Fetch full sheet data via CSV export to get all DOIs regardless of scroll
            fetchSheetDois();
            // Poll for sheet tab switches — Sheets uses replaceState (no popstate).
            let lastSheet = sheetTabKey(parseSheetsUrl(location.href));
            setInterval(() => {
                const nowSheet = sheetTabKey(parseSheetsUrl(location.href));
                if (nowSheet !== lastSheet) {
                    lastSheet = nowSheet;
                    debugLog("Sheets: tab change detected:", nowSheet, "— re-fetching…");
                    sheetFetchGen++;
                    sheetCsvDois = [];
                    sheetRows = undefined;
                    processedDois.clear();
                    seenDois.clear();
                    pageState.clear();
                    removeSheetsModal();
                    dismissToast();
                    fetchSheetDois();
                }
            }, 1500);
        } else if (searchScriptOwns()) {
            // content-search works this results page. The listener stays up so
            // a same-document navigation to a record page gets scanned.
            debugLog("General: search results page — content-search owns it");
            startDomListener({scanWholePage, getLastUrl: () => lastUrl});
        } else {
            // Start the article's own lookup off URL/meta/JSON-LD, then let the
            // full scan wait for idle rather than competing with page render.
            beginWorkIndicator();
            const fastPath = primaryDoiFastPath()
                .catch((err) => debugError("General: primary DOI fast path failed —", err));
            const fullScan = new Promise<void>((resolve) => {
                const release = () => {
                    document.removeEventListener("visibilitychange", onHidden);
                    resolve();
                };
                function onHidden(): void {
                    if (document.visibilityState === "hidden") release();
                }
                document.addEventListener("visibilitychange", onHidden);
                whenIdle(() => {
                    void scanWholePage()
                        .catch((err) => debugError("General: initial scan failed —", err))
                        .finally(release);
                });
            });
            void Promise.all([fastPath, fullScan]).finally(() => endWorkIndicator());
            // Defer the observer until full load so load-time mutations don't spam it.
            if (document.readyState === "complete") {
                startDomListener({scanWholePage, getLastUrl: () => lastUrl});
            } else {
                window.addEventListener("load", () => startDomListener({scanWholePage, getLastUrl: () => lastUrl}), { once: true });
            }
        }
    };

    // Only run on the active/visible tab. Content scripts auto-inject into every
    // matching tab (including background ones); defer all work until this tab is
    // shown so background tabs don't scan, look up, or render.
    if (document.visibilityState === "visible") {
        startFlora();
    } else {
        document.addEventListener("visibilitychange", function onVisible() {
            if (document.visibilityState === "visible") {
                document.removeEventListener("visibilitychange", onVisible);
                startFlora();
            }
        });
    }
}

function startWhenResumed(atLoad: DomainPause): void {
    let started = false;
    onDomainPauseChange(pauseHosts, (pause) => {
        if (started) return;
        if (pause.blocked) { reportBlocked(); return; }
        if (pause.snoozedUntil !== null) { reportActiveState(false, pause.snoozedUntil); return; }
        started = true;
        debugLog("General: domain re-enabled — starting ORE on this page");
        void startOnPage().catch((err) => reportCodeError(`ORE failed to start on ${location.hostname}`, err));
    }, atLoad);
}

const pageStartup = (async () => {
  let editorAllowed = false;
  try {
    if (window !== window.top && !isWordOnline() && !isExcel) return;
    installErrorReporting();
    if (!isSearchHost()) watchForExtensionUpdate();

    // A Cloudflare challenge is served at the article's own URL, so the DOI in
    // that URL resolves and FLoRA would pill an interstitial. Render nothing
    // and stop — clearing the challenge loads the real document, and the
    // content script starts over there.
    if (isOwnRepoUrl(location.href)) {
        reportActiveState(false);
        return;
    }

    if (isBotCheckPage()) {
        debugLog("Bot-check interstitial — FLoRA renders nothing on this page");
        reportActiveState(false);
        return;
    }

    if (isAuthGatewayPage()) {
        debugLog("Sign-in step — FLoRA renders nothing on this page");
        reportActiveState(false);
        return;
    }

    const pause = await getDomainPause(pauseHosts());
    if (pause.blocked || pause.snoozedUntil !== null) {
        debugLog(`Domain is ${pause.blocked ? "blocked" : "snoozed"}:`, pauseHosts().join(", "));
        if (pause.blocked) reportBlocked();
        else reportActiveState(false, pause.snoozedUntil);
        if (!isGoogleDocs() && !isExcel) startWhenResumed(pause);
        return;
    }
    editorAllowed = true;
    await startOnPage();
  } catch (err) {
    reportActiveState(false);
    reportCodeError(`ORE failed to start on ${location.hostname}`, err);
  } finally {
    startupSettled = true;
    if (!editorAllowed && isGoogleDocs()) document.dispatchEvent(new Event("flora-docs-stop-capture"));
    if (!editorAllowed && isExcel) document.dispatchEvent(new Event("flora-excel-stop-capture"));
  }
})();
