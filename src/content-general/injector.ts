import { fetchOpenAccess } from "@shared/openaccess";
import { articleOpenAccess } from "@shared/article-open-access";
import { webUrl } from "@shared/web-url";
import type { DoiString, LookupState, ReplicationResult, ReplicationEntry, OriginalEntry, DoiContext } from "../shared/types";
import type { PubPeerFeedback } from "../shared/pubpeer-api";
import { isPubPeerThreadUrl, type PubPeerComment, type PubPeerCommentsResponse } from "@shared/pubpeer-comments";
import { getHiddenCommenters, isHiddenCommenter, onHiddenCommentersChanged } from "@shared/pubpeer-filter";
import { renderCommentList } from "./pubpeer-comments-view";
import { debugLog, debugWarn } from "../shared/debug";
import { safeSendMessage, type ReportPdfResponse } from "../shared/messages";
import { RetractionResponse, noticePresentation } from "@shared/doi-retraction";
import { outcomeTags, reportUrl, type ReportEntry, type ReportPayload } from "@shared/report";
import { writeClipboard } from "@shared/clipboard";
import { showToast } from "@shared/toast";
import { hideWorkIndicator, showWorkIndicator } from "@shared/progress-toast";
import { ensureFocusStyle, FLORA_OWNED_SELECTOR, FLORA_UI_SELECTOR, pinSvgs } from "@shared/flora-ui";
import { atlasDoiUrl, bindAtlasLink } from "@shared/flora-atlas";
import { hasCustomTabTop, positionTabOnRightEdge, saveCustomTabTop } from "@shared/tab-position";
import { adoptPanelTab, isTabProgressShown, markTabFinding, onTabBusyChange, releasePanelTab, setTabLabel } from "@shared/progress-tab";
import { plainTitle } from "@shared/plain-title";
import { isPageTourOpen, onPageTourOpenChange } from "@shared/page-tour";
import { lookupRegisteredReports, registeredReportDetail, RR_ACCENT, type RegisteredReport } from "@shared/registered-reports";
import { lookupReviewsForDoi } from "@shared/review-client";
import { buildReviewPanelSection } from "@shared/review-row";

// The work/progress toast lives in shared so the Scholar content script can
// drive it without importing this module's article-page rendering.
export { beginWorkIndicator, count, endWorkIndicator, isWorkCancelled, reportWorkStage } from "@shared/progress-toast";

const REMIND_PILL_STYLE =
  "all:unset;cursor:pointer;font-size:11px;font-family:inherit;font-weight:500;" +
  "color:#5f6368;background:#f0f0f0;padding:3px 10px;border-radius:12px;" +
  "transition:background 0.12s,color 0.12s;";

const SETUP_HOST_ID = "flora-setup-prompt";

const SETUP_REMIND_KEY = "flora_setup_remind_after";

function onActivate(el: Element, handler: () => void): void {
  el.addEventListener("click", handler);
  el.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key === "Enter" || key === " ") {
      e.preventDefault();
      handler();
    }
  });
}

async function isSetupPromptSuppressed(): Promise<boolean> {
  // Dismissed this browser session? (relayed via background service worker)
  try {
    const resp = await chrome.runtime.sendMessage({ type: "FLORA_IS_SETUP_DISMISSED" });
    if (resp?.dismissed) return true;
  } catch (err) {
    debugWarn("Setup prompt: dismissed-state check failed —", err);
  }

  // Snoozed until a future time?
  try {
    const synced = await chrome.storage.sync.get(SETUP_REMIND_KEY);
    const remindAfter = synced[SETUP_REMIND_KEY] as number | undefined;
    if (remindAfter && Date.now() < remindAfter) return true;
  } catch (err) {
    debugWarn("Setup prompt: snooze check failed —", err);
  }

  return false;
}

async function dismissSetupForSession(): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ type: "FLORA_DISMISS_SETUP" });
  } catch (err) {
    debugWarn("Setup prompt: dismiss did not persist —", err);
  }
}

async function snoozeSetup(ms: number): Promise<void> {
  try {
    await chrome.storage.sync.set({ [SETUP_REMIND_KEY]: Date.now() + ms });
  } catch (err) {
    debugWarn("Setup prompt: snooze did not persist —", err);
  }
}

export async function renderSetupPrompt(): Promise<void> {
  ensureFocusStyle();
  if (document.getElementById(SETUP_HOST_ID)) return;
  if (await isSetupPromptSuppressed()) return;

  const host = document.createElement("div");
  host.id = SETUP_HOST_ID;
  host.innerHTML = `
    <div style="
      position:fixed;bottom:20px;right:20px;z-index:2147483647;
      max-width:320px;background:#fff;border-radius:10px;
      box-shadow:0 4px 20px rgba(0,0,0,0.15),0 1px 4px rgba(0,0,0,0.08);
      font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
      overflow:hidden;animation:floraFadeIn 0.3s ease-out;
    ">
      <div style="background:linear-gradient(135deg,#853953,#612D53);padding:10px 14px;display:flex;align-items:center;gap:8px;">
        <span style="color:#fff;font-weight:700;font-size:13px;background:rgba(255,255,255,0.2);padding:2px 8px;border-radius:5px;">FORRT ORE</span>
        <span style="color:#fff;font-size:12px;font-weight:500;flex:1;">Optional email setup</span>
        <span class="flora-setup-close" role="button" tabindex="0" aria-label="Close" style="
          cursor:pointer;color:rgba(255,255,255,0.7);font-size:18px;line-height:1;
          width:24px;height:24px;display:flex;align-items:center;justify-content:center;
          border-radius:50%;
        ">\u00d7</span>
      </div>
      <div style="padding:12px 14px;">
        <p style="margin:0 0 6px;font-size:13px;color:#3c4043;line-height:1.45;">
          Add an email to enable open-access lookups and faster title matching.
          Replication, retraction and PubPeer checks work without it.
          Settings explains how Crossref, Unpaywall and NCBI receive the email.
        </p>
        <button class="flora-setup-open" style="
          all:unset;cursor:pointer;display:block;width:100%;text-align:center;
          padding:8px 0;font-size:13px;font-weight:600;color:#fff;
          background:linear-gradient(135deg,#853953,#612D53);border-radius:6px;
        ">Open settings</button>
        <div style="margin-top:10px;border-top:1px solid #e8e8e8;padding-top:8px;">
          <div style="font-size:11px;color:#9a9a9a;margin-bottom:5px;">Remind me later</div>
          <div style="display:flex;flex-wrap:wrap;gap:4px;" class="flora-remind-options">
            <button data-ms="600000" style="${REMIND_PILL_STYLE}">10 min</button>
            <button data-ms="3600000" style="${REMIND_PILL_STYLE}">1 hour</button>
            <button data-ms="18000000" style="${REMIND_PILL_STYLE}">5 hours</button>
            <button data-ms="86400000" style="${REMIND_PILL_STYLE}">1 day</button>
            <button data-ms="604800000" style="${REMIND_PILL_STYLE}">1 week</button>
          </div>
        </div>
      </div>
    </div>
    <style>
      @keyframes floraFadeIn {
        from { opacity:0; transform:translateY(8px); }
        to { opacity:1; transform:translateY(0); }
      }
    </style>`;

  document.body.appendChild(host);

  // The page tour dims everything under it; hold the prompt back until the
  // tour is finished or skipped.
  const followTour = (open: boolean): void => { host.style.display = open ? "none" : ""; };
  followTour(isPageTourOpen());
  const stopFollowingTour = onPageTourOpenChange((open) => {
    if (!host.isConnected) stopFollowingTour();
    else followTour(open);
  });
  const removePrompt = (): void => { stopFollowingTour(); host.remove(); };

  const closeEl = host.querySelector(".flora-setup-close");
  if (closeEl) {
    onActivate(closeEl, () => {
      void dismissSetupForSession().then(removePrompt);
    });
  }

  host.querySelector(".flora-setup-open")?.addEventListener("click", () => {
    void safeSendMessage({ type: "FLORA_OPEN_OPTIONS" });
    removePrompt();
  });

  for (const btn of host.querySelectorAll<HTMLButtonElement>(".flora-remind-options button")) {
    btn.addEventListener("click", async () => {
      const ms = Number(btn.dataset.ms);
      if (!ms) return;
      await snoozeSetup(ms);
      removePrompt();
    });
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[c] ?? c;
  });
}

// ──────────────────────────────────────────────
// Google Sheets modal
// ──────────────────────────────────────────────

const SHEETS_MODAL_ID = "flora-sheets-modal";
/** How long the sheets card's Snooze keeps it away. */
export const SHEETS_SNOOZE_MINUTES = 10;

export interface SheetsModalCallbacks {
  onDismiss: () => void;
  onSnooze: () => void;
}

/** A retraction outranks a concern, which outranks a replication count. */
function sheetsHeadline(retracted: number, concerned: number): string {
  if (retracted > 0) {
    return `${retracted} retracted paper${retracted !== 1 ? "s" : ""} in this sheet`;
  }
  if (concerned > 0) {
    return `${concerned} paper${concerned !== 1 ? "s" : ""} with an expression of concern`;
  }
  return "Replication data found";
}

/** Row lookup for the Sheets card: where each DOI sits in the current tab. */
export interface SheetsRowLookup {
  gid: string;
  byDoi: Map<string, number>;
}

function noticeSection(notices: RetractionResponse[], rows?: SheetsRowLookup): string {
  if (notices.length === 0) return "";

  const rowsHtml = notices.map((notice) => {
    const { label, pillBackground, pillStroke, pillText } = noticePresentation(notice.kind);
    const row = rows?.byDoi.get(notice.originDoi.toLowerCase());
    const goTo = row && rows ? `
          <a data-flora-sheet-row="gid=${encodeURIComponent(rows.gid)}&amp;range=A${row}" href="#gid=${encodeURIComponent(rows.gid)}&amp;range=A${row}" style="
            all:unset;cursor:pointer;flex-shrink:0;font-size:11px;font-weight:600;color:#1a73e8;
          ">Go to row ${row}</a>` : "";
    return `
      <div data-flora-notice-row style="
        padding:6px 8px;border-radius:6px;background:${pillBackground};
        border:1px solid ${pillStroke}55;margin-bottom:6px;box-sizing:border-box;
        display:flex;align-items:center;gap:8px;
      ">
          <span style="
            flex-shrink:0;font-size:10px;font-weight:700;letter-spacing:0.2px;
            color:${pillText};border:1px solid ${pillStroke};background:#fff;
            padding:1px 6px;border-radius:4px;
          ">${label}</span>
          <span style="
            flex:1;min-width:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
            font-size:11px;color:#3c4043;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
          ">${escapeHtml(notice.originDoi)}</span>
          <a href="https://doi.org/${encodeURIComponent(notice.doi)}" target="_blank" rel="noopener" style="
            all:unset;cursor:pointer;flex-shrink:0;font-size:11px;color:${pillText};
          ">Notice ↗</a>${goTo}
      </div>`;
  }).join("");

  return `
      <div data-flora-notices style="margin-bottom:14px;">
        <div style="font-size:11px;font-weight:600;color:#5f6368;letter-spacing:0.4px;text-transform:uppercase;margin-bottom:6px;">
          Withdrawn or questioned
        </div>
        ${rowsHtml}
      </div>`;
}

/**
 * Retractions and concerns are reported even when the sheet has no replication
 * data at all — a retracted row is the finding that most needs surfacing, and
 * it would otherwise pass silently.
 */
export function renderSheetsModal(
  matched: { doi: string; result: ReplicationResult }[],
  notices: RetractionResponse[] = [],
  callbacks?: SheetsModalCallbacks,
  rows?: SheetsRowLookup
): void {
  const totalRepl = matched.reduce(
    (sum, m) => sum + m.result.record.stats.n_replications_total, 0
  );
  const totalRepro = matched.reduce(
    (sum, m) => sum + m.result.record.stats.n_reproductions_total, 0
  );
  const hasReplicationData = totalRepl > 0 || totalRepro > 0;

  if (!hasReplicationData && notices.length === 0) {
    removeSheetsModal();
    return;
  }

  const retracted = notices.filter((n) => n.kind === "retraction").length;
  const concerned = notices.length - retracted;
  const doiCount = matched.length;
  const matchedDois = matched.map((m) => m.doi as DoiString);

  const signature = [
    doiCount, totalRepl, totalRepro,
    ...notices.map((n) => `${n.originDoi}:${n.kind}:${rows?.byDoi.get(n.originDoi.toLowerCase()) ?? ""}`).sort(),
  ].join("|");

  const existing = document.getElementById(SHEETS_MODAL_ID);
  if (existing?.dataset.floraSheetsSig === signature) return;
  existing?.remove();

  const summary = hasReplicationData
    ? `Found replication &amp; reproduction data for <strong data-flora-doi-count style="color:#202124;">${doiCount} DOI${doiCount !== 1 ? "s" : ""}</strong> in this spreadsheet.`
    : "Checked the DOIs in this spreadsheet against the Retraction Watch database.";

  const statCards = hasReplicationData ? `
        <div style="display:flex;gap:10px;margin-bottom:4px;">
          <div style="
            flex:1;background:#f9f0f4;border:1px solid #d4a5b8;border-radius:8px;
            padding:12px;text-align:center;
          ">
            <div data-flora-repl-count style="font-size:22px;font-weight:600;color:#853953;line-height:1;">${totalRepl}</div>
            <div data-flora-repl-label style="font-size:11px;color:#612D53;margin-top:4px;font-weight:500;">Replication${totalRepl !== 1 ? "s" : ""}</div>
          </div>
          <div style="
            flex:1;background:#f9f0f4;border:1px solid #d4a5b8;border-radius:8px;
            padding:12px;text-align:center;
          ">
            <div data-flora-repro-count style="font-size:22px;font-weight:600;color:#853953;line-height:1;">${totalRepro}</div>
            <div data-flora-repro-label style="font-size:11px;color:#612D53;margin-top:4px;font-weight:500;">Reproduction${totalRepro !== 1 ? "s" : ""}</div>
          </div>
        </div>` : "";

  const detailsLink = hasReplicationData ? `
        <a data-flora-details-link target="_blank" rel="noopener" style="
          all:unset;cursor:pointer;padding:7px 18px;font-size:13px;font-weight:500;
          color:#fff;background:linear-gradient(135deg,#853953,#612D53);border-radius:6px;text-align:center;
        ">Open in FLoRA Atlas</a>` : "";

  const host = document.createElement("div");
  host.id = SHEETS_MODAL_ID;
  host.dataset.floraSheetsSig = signature;
  host.innerHTML = `
    <div role="dialog" aria-labelledby="flora-modal-title" style="
      position:fixed;top:60px;right:24px;z-index:2147483647;
      width:360px;background:#fff;border-radius:12px;
      box-shadow:0 8px 28px rgba(0,0,0,0.18),0 2px 8px rgba(0,0,0,0.08);
      font-family:'Google Sans',Roboto,-apple-system,sans-serif;
      overflow:hidden;animation:floraSlideIn 0.25s ease-out;
    ">
      <div style="background:linear-gradient(135deg,#853953,#612D53);padding:14px 16px;display:flex;align-items:center;gap:10px;">
        <span style="
          background:rgba(255,255,255,0.2);color:#fff;font-weight:700;font-size:13px;
          padding:4px 10px;border-radius:6px;letter-spacing:0.3px;
        ">FORRT ORE</span>
        <span id="flora-modal-title" data-flora-modal-title style="color:#fff;font-size:13px;font-weight:500;flex:1;">
          ${sheetsHeadline(retracted, concerned)}
        </span>
        <span class="flora-modal-close" role="button" tabindex="0" aria-label="Close" style="
          cursor:pointer;color:rgba(255,255,255,0.7);font-size:20px;line-height:1;
          width:28px;height:28px;display:flex;align-items:center;justify-content:center;
          border-radius:50%;transition:background 0.15s;
        ">\u00d7</span>
      </div>

      <div style="padding:16px;">
        <div style="font-size:13px;color:#3c4043;margin-bottom:14px;line-height:1.5;">${summary}</div>
        ${noticeSection(notices, rows)}
        ${statCards}
      </div>

      <div style="padding:10px 16px 14px;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px;">
        <button class="flora-modal-snooze" title="Hide this card for ${SHEETS_SNOOZE_MINUTES} minutes" style="
          all:unset;cursor:pointer;padding:7px 8px;font-size:13px;font-weight:500;line-height:1;
          color:#5f6368;border-radius:6px;transition:color 0.15s;white-space:nowrap;
          display:flex;align-items:center;justify-content:center;gap:6px;margin-right:auto;
        "><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>Snooze ${SHEETS_SNOOZE_MINUTES} min</button>
        <button class="flora-modal-dismiss" style="
          all:unset;cursor:pointer;padding:7px 12px;font-size:13px;font-weight:500;
          color:#5f6368;border-radius:6px;transition:background 0.15s;white-space:nowrap;
        ">Hide for this sheet</button>
        ${detailsLink}
      </div>
    </div>

    <style>
      @keyframes floraSlideIn {
        from { opacity:0; transform:translateY(-8px); }
        to { opacity:1; transform:translateY(0); }
      }
    </style>`;

  document.body.appendChild(pinSvgs(host));

  bindAtlasLink(host.querySelector<HTMLAnchorElement>("[data-flora-details-link]"), matchedDois);

  // Sheets selects the cell named in its own URL fragment. Set the fragment
  // directly so a <base> element on the page can never turn it into a navigation.
  for (const link of host.querySelectorAll<HTMLAnchorElement>("[data-flora-sheet-row]")) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      location.hash = link.dataset.floraSheetRow ?? "";
    });
  }

  // Wire up close / dismiss
  for (const el of host.querySelectorAll(".flora-modal-close, .flora-modal-dismiss")) {
    onActivate(el, () => {
      removeSheetsModal();
      callbacks?.onDismiss();
    });
  }

  // Wire up snooze
  host.querySelector(".flora-modal-snooze")?.addEventListener("click", () => {
    removeSheetsModal();
    callbacks?.onSnooze();
  });
}

export function removeSheetsModal(): void {
  document.getElementById(SHEETS_MODAL_ID)?.remove();
}

// ──────────────────────────────────────────────
// Hide / show ALL FLoRA UI (popup toggle)
// ──────────────────────────────────────────────

export const HIDE_STYLE_ID = "flora-hide-style";

export function hideAllFloraUI(): void {
  hideWorkIndicator();
  if (!document.getElementById(HIDE_STYLE_ID)) {
    const style = document.createElement("style");
    style.id = HIDE_STYLE_ID;
    style.textContent = `${FLORA_UI_SELECTOR} { display: none !important; }`;
    (document.head ?? document.documentElement).appendChild(style);
  }

  const modal = document.getElementById(SHEETS_MODAL_ID);
  if (modal) modal.style.display = "none";

  const setup = document.getElementById(SETUP_HOST_ID);
  if (setup) setup.style.display = "none";

  const pubpeer = document.getElementById(PUBPEER_PANEL_ID);
  if (pubpeer) pubpeer.style.display = "none";
}

export function showAllFloraUI(): void {
  showWorkIndicator();
  document.getElementById(HIDE_STYLE_ID)?.remove();

  const modal = document.getElementById(SHEETS_MODAL_ID);
  if (modal) modal.style.display = "";

  const setup = document.getElementById(SETUP_HOST_ID);
  if (setup) setup.style.display = "";

  const pubpeer = document.getElementById(PUBPEER_PANEL_ID);
  if (pubpeer) pubpeer.style.display = "";
}

// ──────────────────────────────────────────────
// PubPeer panel
// ──────────────────────────────────────────────

const MASTHEAD_SELECTOR = 'header, nav, [role="banner"], [role="navigation"]';

function headingTextWithoutFloraUi(el: Element): string | null {
  const clone = el.cloneNode(true) as Element;
  for (const owned of clone.querySelectorAll(FLORA_OWNED_SELECTOR)) owned.remove();
  return clone.textContent?.replace(/\s+/g, " ").trim() || null;
}

/**
 * Best on-page article title. Scholarly meta tags first, then headings, with
 * document.title last — some publishers (e.g. APA PsycNet) set document.title to
 * the site name ("APA PsycNet") rather than the paper title.
 */
function getPageArticleTitle(): string | null {
  for (const sel of [
    'meta[name="citation_title"]',
    'meta[name="dc.Title" i]',
    'meta[property="og:title"]',
    'meta[name="twitter:title"]',
  ]) {
    const content = document.querySelector<HTMLMetaElement>(sel)?.content?.trim();
    if (content) return content;
  }
  for (const h1 of document.querySelectorAll<HTMLHeadingElement>("h1")) {
    if (h1.closest(MASTHEAD_SELECTOR)) continue;
    const text = headingTextWithoutFloraUi(h1);
    if (text) return text;
  }
  return document.title?.trim() || null;
}

const PUBPEER_PANEL_ID = "flora-pubpeer-panel";

const PANEL_WIDTH = 500;

// ── Smart tab positioning + drag ──────────────────────────────────────────

let _tabPositionObserver: MutationObserver | null = null;
let _tabResizeHandler: (() => void) | null = null;
let _tabDragCleanup: (() => void) | null = null;
let _tabRepositionTimer: ReturnType<typeof setTimeout> | null = null;

const panelCleanups: Array<() => void> = [];

const MAX_CACHED_THREADS = 10;
const pubPeerCommentRequests = new Map<string, Promise<PubPeerComment[] | null>>();

function requestPubPeerComments(url: string, commentCount: number): Promise<PubPeerComment[] | null> {
  const key = `${url}#${commentCount}`;
  const cached = pubPeerCommentRequests.get(key);
  if (cached) return cached;
  const request = safeSendMessage<PubPeerCommentsResponse>({ type: "FLORA_PUBPEER_COMMENTS", url })
    .then((response) => response?.comments ?? null, () => null);
  pubPeerCommentRequests.set(key, request);
  if (pubPeerCommentRequests.size > MAX_CACHED_THREADS) {
    pubPeerCommentRequests.delete(pubPeerCommentRequests.keys().next().value!);
  }
  void request.then((comments) => { if (!comments) pubPeerCommentRequests.delete(key); });
  return request;
}

function runPanelCleanups(): void {
  while (panelCleanups.length > 0) panelCleanups.pop()!();
}

let _panelZIndexStyle: HTMLStyleElement | null = null;

function setPanelZIndex(zIndex: string): void {
  if (!_panelZIndexStyle?.isConnected) {
    _panelZIndexStyle = document.createElement("style");
    (document.head ?? document.documentElement).appendChild(_panelZIndexStyle);
    panelCleanups.push(() => {
      _panelZIndexStyle?.remove();
      _panelZIndexStyle = null;
    });
  }
  _panelZIndexStyle.textContent = `#scite-popup,#unpaywall{z-index:${zIndex} !important;}`;
}
function cleanupTabPositioning(): void {
  _tabPositionObserver?.disconnect();
  _tabPositionObserver = null;
  if (_tabResizeHandler) {
    window.removeEventListener("resize", _tabResizeHandler);
    _tabResizeHandler = null;
  }
  _tabDragCleanup?.();
  _tabDragCleanup = null;
  if (_tabRepositionTimer) {
    clearTimeout(_tabRepositionTimer);
    _tabRepositionTimer = null;
  }
}

function attachTabDrag(tab: HTMLElement, handle: HTMLElement): void {
  let isDragging = false;
  let didDrag = false;
  let startY = 0;
  let startTop = 0;

  const onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    isDragging = true;
    didDrag = false;
    startY = e.clientY;
    startTop = parseInt(tab.style.top) || 0;
    // Stop animation so it no longer controls 'right' or interferes
    tab.style.animation = "none";
    tab.style.transition = "filter 0.15s";
    handle.style.cursor = "grabbing";
    e.preventDefault();
  };

  const onMouseMove = (e: MouseEvent): void => {
    if (!isDragging) return;
    const delta = e.clientY - startY;
    if (Math.abs(delta) > 5) didDrag = true;
    if (!didDrag) return;
    const tabH = tab.offsetHeight || 80;
    const newTop = Math.max(0, Math.min(window.innerHeight - tabH, startTop + delta));
    tab.style.top = `${Math.round(newTop)}px`;
  };

  const onMouseUp = (): void => {
    if (!isDragging) return;
    isDragging = false;
    handle.style.cursor = "grab";
    tab.style.transition = "right 0.3s cubic-bezier(0.4,0,0.2,1),filter 0.15s";
    if (didDrag) {
      tab.dataset.dragged = "1"; // click handler reads this to ignore the synthetic click after mouseup
      try {
        saveCustomTabTop(parseInt(tab.style.top));
      } catch (err) {
        debugWarn("PubPeer tab: position did not persist —", err);
      }
    }
  };

  handle.addEventListener("mousedown", onMouseDown);
  document.addEventListener("mousemove", onMouseMove);
  document.addEventListener("mouseup", onMouseUp);

  _tabDragCleanup = (): void => {
    handle.removeEventListener("mousedown", onMouseDown);
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mouseup", onMouseUp);
  };
}

function setupTabPositioning(tab: HTMLElement, handle: HTMLElement): void {
  cleanupTabPositioning();
  positionTabOnRightEdge(tab);
  attachTabDrag(tab, handle);

  const reposition = (): void => {
    if (hasCustomTabTop()) return; // user has a preferred spot
    if (_tabRepositionTimer) clearTimeout(_tabRepositionTimer);
    _tabRepositionTimer = setTimeout(() => positionTabOnRightEdge(tab), 200);
  };

  // subtree:true catches plugins that inject into nested containers
  _tabPositionObserver = new MutationObserver(reposition);
  _tabPositionObserver.observe(document.body, { childList: true, subtree: true });

  _tabResizeHandler = reposition;
  window.addEventListener("resize", reposition, { passive: true });
}

/** Stable string describing everything the side panel renders. */
function panelSignature(
  primary: PubPeerFeedback | null,
  references: { doi: DoiString; title: string }[],
  articleDois: DoiString[],
  pageState: Map<DoiString, LookupState>,
  refFeedbackByDoi: Map<DoiString, PubPeerFeedback>,
  retractionByDoi: Map<DoiString, RetractionResponse>,
  articleTitleText: string
): string {
  const statsOf = (doi: DoiString): string => {
    const s = pageState.get(doi);
    if (s?.status !== "matched") return s?.status ?? "none";
    const { n_replications_total, n_reproductions_total, n_originals_total } = s.result.record.stats;
    return `${n_replications_total}/${n_reproductions_total}/${n_originals_total}`;
  };
  const noticeOf = (doi: DoiString): string => retractionByDoi.get(doi)?.kind ?? "";

  const parts = [
    `title:${articleTitleText}`,
    `primary:${primary ? `${primary.url}#${primary.total_comments}` : "none"}`,
    `article:${articleDois.map((d) => `${d}=${statsOf(d)}:${noticeOf(d)}`).sort().join(",")}`,
    `refs:${references
      .map((r) => `${r.doi}|${r.title}|${statsOf(r.doi)}|${noticeOf(r.doi)}|${refFeedbackByDoi.get(r.doi)?.total_comments ?? 0}`)
      .sort()
      .join(",")}`,
  ];
  return parts.join(";;");
}

const PANEL_SPINNER =
  `<span aria-hidden="true" style="display:block;box-sizing:border-box;width:12px;height:12px;flex-shrink:0;` +
  `border-radius:50%;border:2px solid #e3c9d3;border-top-color:#853953;` +
  `animation:flora-panel-spin 0.8s linear infinite;"></span>`;

const HEADER_ACTION_STYLE =
  "all:unset;cursor:pointer;color:rgba(255,255,255,0.8);line-height:1;" +
  "height:28px;padding:0 8px;display:flex;align-items:center;justify-content:center;gap:5px;" +
  "font-size:12px;font-weight:600;white-space:nowrap;flex-shrink:0;" +
  "border-radius:14px;transition:color 0.15s,background 0.15s;";

const DOWNLOAD_ICON =
  `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ` +
  `stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>` +
  `<polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;

const SHARE_ICON =
  `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ` +
  `stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>` +
  `<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`;

/** A header button with an icon and a visible label; `description` is the tooltip. */
function headerAction(icon: string, text: string, description: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.title = description;
  btn.style.cssText = HEADER_ACTION_STYLE;
  btn.innerHTML = icon;
  const label = document.createElement("span");
  label.textContent = text;
  btn.append(label);
  btn.addEventListener("mouseenter", () => {
    btn.style.color = "#fff";
    btn.style.background = "rgba(255,255,255,0.15)";
  });
  btn.addEventListener("mouseleave", () => {
    btn.style.color = "rgba(255,255,255,0.8)";
    btn.style.background = "";
  });
  btn.addEventListener("click", onClick);
  return btn;
}

function buildRegisteredReportBanner(report: RegisteredReport): HTMLAnchorElement {
  const detail = registeredReportDetail(report);
  const banner = document.createElement("a");
  banner.href = detail.href;
  banner.target = "_blank";
  banner.rel = "noopener noreferrer";
  banner.title = detail.actionLabel;
  banner.setAttribute("data-flora-rr-banner", "");
  banner.style.cssText =
    "display:flex;align-items:center;gap:8px;margin:0 16px 12px;padding:10px 12px;" +
    `background:#f0fdfa;border:1px solid #99f6e4;border-left:4px solid ${RR_ACCENT};` +
    "border-radius:8px;text-decoration:none;";
  const dot = document.createElement("span");
  dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${RR_ACCENT};flex-shrink:0;`;
  const text = document.createElement("span");
  text.style.cssText = `flex:1;font-size:12px;font-weight:600;color:${RR_ACCENT};line-height:1.4;`;
  text.textContent = `Registered Report — ${detail.subtitle}`;
  const action = document.createElement("span");
  action.style.cssText = `flex-shrink:0;font-size:11px;font-weight:600;color:${RR_ACCENT};`;
  action.textContent = `${detail.actionLabel} ↗`;
  banner.append(dot, text, action);
  return banner;
}

function buildRegisteredReportTag(report: RegisteredReport): HTMLAnchorElement {
  const detail = registeredReportDetail(report);
  const tag = document.createElement("a");
  tag.href = detail.href;
  tag.target = "_blank";
  tag.rel = "noopener noreferrer";
  tag.title = `Registered Report — ${detail.subtitle}`;
  tag.setAttribute("data-flora-rr-tag", "");
  tag.style.cssText =
    `flex-shrink:0;font-size:10px;font-weight:600;color:${RR_ACCENT};` +
    "background:#f0fdfa;border:1px solid #99f6e4;padding:1px 7px;border-radius:10px;" +
    "white-space:nowrap;text-decoration:none;cursor:pointer;";
  tag.textContent = report.stage ? `Registered Report · Stage ${report.stage}` : "Registered Report";
  return tag;
}

function toReportEntry(entry: {
  doi?: string | null; title?: string | null; journal?: string | null;
  year?: number | null; url?: string | null; outcome?: string | null;
  authors?: Array<{ given?: string | null; family?: string | null }> | null;
}): ReportEntry {
  const first = entry.authors?.[0];
  const name = first?.family ?? first?.given ?? null;
  return {
    title: plainTitle(entry.title) || entry.doi || "Unknown",
    doi: entry.doi ?? null,
    url: entry.url ?? null,
    authors: name ? (entry.authors!.length > 1 ? `${name} et al.` : name) : null,
    year: entry.year ?? null,
    journal: plainTitle(entry.journal) || null,
    outcome: entry.outcome ?? null,
  };
}

function saveFile(bytes: Uint8Array<ArrayBuffer>, filename: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function buildSaveButton(payload: () => ReportPayload): HTMLButtonElement {
  let busy = false;
  const button = headerAction(DOWNLOAD_ICON, "Download", "Download this report as a PDF", () => {
    if (busy) return;
    busy = true;
    button.setAttribute("aria-busy", "true");
    void safeSendMessage<ReportPdfResponse>({ type: "FLORA_REPORT_PDF", payload: payload() })
      .then((response) => {
        if (!response?.pdf || !response.filename) throw new Error(response?.error ?? "No response");
        saveFile(Uint8Array.from(atob(response.pdf), (c) => c.charCodeAt(0)), response.filename, "application/pdf");
      })
      .catch((err) => {
        debugWarn("Report: PDF download failed —", err);
        showToast("Couldn't create the PDF", { tone: "error" });
      })
      .finally(() => {
        busy = false;
        button.removeAttribute("aria-busy");
      });
  });
  return button;
}

function buildShareButton(payload: () => ReportPayload): HTMLButtonElement {
  return headerAction(SHARE_ICON, "Copy link", "Copy a link to this report", () => {
    void reportUrl(payload())
      .then((url) => writeClipboard(url))
      .then((copied) => {
        showToast(
          copied ? "Report link copied — the report travels inside the link" : "Couldn't copy the link",
          { tone: copied ? "success" : "error" }
        );
      })
      .catch(() => showToast("Couldn't build the report link", { tone: "error" }));
  });
}

export function renderSidePanel(
  articleFeedbacks: PubPeerFeedback[],
  rawReferences: { doi: DoiString; title: string }[],
  pageState: Map<DoiString, LookupState>,
  doiContext: Map<DoiString, DoiContext>,
  refFeedbackByDoi: Map<DoiString, PubPeerFeedback> = new Map(),
  retractions: RetractionResponse[] = [],
  articleTitle: string | null = null,
  onRetryPubPeer?: () => Promise<void>,
  options: {documentMode?: boolean; pending?: string} = {},
): void {
  ensureFocusStyle();
  const references = rawReferences.map((ref) => ({ ...ref, title: plainTitle(ref.title) }));
  const existingHost = document.getElementById(PUBPEER_PANEL_ID);
  // Track open state via a stateful marker on the host — comparing inline
  // `transform` strings is fragile because browsers may normalise the value
  // (e.g. `translateX(0)` → `translateX(0px)`). The marker is set in
  // openPanel/closePanel below so reading it here is always reliable.
  const wasOpen = existingHost?.dataset.floraPanelOpen === "1";

  const withComments = articleFeedbacks.filter((f) => f.total_comments > 0);

  // Article FORRT stats — computed before guard so they can trigger panel display
  const articleDois = [...doiContext.entries()]
    .filter(([, ctx]) => ctx === "article")
    .map(([doi]) => doi);

  if (options.documentMode && !options.pending && !onRetryPubPeer && references.length === 0
      && articleDois.length === 0 && withComments.length === 0) {
    debugLog("renderSidePanel: document has nothing to report — no panel");
    removeSidePanel();
    return;
  }

  let articleReplications = 0;
  let articleReproductions = 0;
  let articleOriginals = 0;
  const allReplicationEntries: ReplicationEntry[] = [];
  const allReproductionEntries: ReplicationEntry[] = [];
  const allOriginalEntries: OriginalEntry[] = [];
  for (const doi of articleDois) {
    const state = pageState.get(doi);
    if (state?.status === "matched") {
      articleReplications += state.result.record.stats.n_replications_total;
      articleReproductions += state.result.record.stats.n_reproductions_total;
      articleOriginals += state.result.record.stats.n_originals_total;
      allReplicationEntries.push(...state.result.record.replications);
      if (state.result.record.reproductions) {
        allReproductionEntries.push(...state.result.record.reproductions);
      }
      allOriginalEntries.push(...state.result.record.originals);
    }
  }

  // When the viewed paper is itself a replication (it has original studies), the
  // panel should focus on the original(s) it replicated — not list it as a
  // replication. Suppress the replication/reproduction sections in that case.
  const articleIsReplication = articleOriginals > 0;

  const hasReplicationData = articleReplications > 0 || articleReproductions > 0 || articleOriginals > 0;

  // Notice status — keyed by the DOI as it appears on the page (originDoi).
  // A "notice" is either a retraction or an expression of concern; the kind
  // discriminator drives the banner palette and copy via noticePresentation().
  const retractionByDoi = new Map<DoiString, RetractionResponse>();
  for (const r of retractions) retractionByDoi.set(r.originDoi, r);
  const articleNotice = articleDois
    .map((doi) => retractionByDoi.get(doi))
    .find((r): r is RetractionResponse => r !== undefined);

  // Recognised articles and document editors retain the report panel even
  // without flagged references. Only articles show a confirmed-empty PubPeer
  // state; both modes show unavailable status and Retry when checks fail.
  debugLog(
    "renderSidePanel:",
    `articleComments=${withComments.length}`,
    `replicationData=${hasReplicationData}`,
    `articleNotice=${articleNotice?.kind ?? "none"}`,
    `flaggedRefs=${references.length}`
  );

  const primary = withComments.length > 0
    ? withComments.reduce((best, f) => f.total_comments > best.total_comments ? f : best)
    : null;

  if (primary && !isSafePubPeerUrl(primary.url)) return;

  const articleTitleText =
    plainTitle(primary?.title) ||
    plainTitle(articleTitle) ||
    plainTitle(getPageArticleTitle()) ||
    "Article";

  const signature = panelSignature(
    primary, references, articleDois, pageState, refFeedbackByDoi, retractionByDoi, articleTitleText
  ) + `;pubpeer:${onRetryPubPeer ? "unavailable" : options.pending ? "pending" : "available"}`;
  if (existingHost && existingHost.dataset.floraPanelSig === signature) {
    if (options.pending) existingHost.dataset.floraPanelPending = options.pending;
    else delete existingHost.dataset.floraPanelPending;
    debugLog("renderSidePanel: unchanged — kept existing panel");
    return;
  }

  cleanupTabPositioning();
  runPanelCleanups();
  if (existingHost) {
    existingHost.dataset.floraPanelStale = "1";
    existingHost.remove();
  }

  const host = document.createElement("div");
  host.id = PUBPEER_PANEL_ID;
  host.dataset.floraPanelSig = signature;
  if (options.pending) host.dataset.floraPanelPending = options.pending;

  const hostStyle = document.createElement("style");
  hostStyle.textContent = `
    @keyframes flora-tab-enter {
      0%   { opacity: 0; right: -28px; }
      60%  { opacity: 1; right: 4px; }
      100% { opacity: 1; right: 0; }
    }
    @keyframes flora-panel-spin { to { transform: rotate(360deg); } }
    @keyframes flora-tab-pulse {
      0%, 100% { box-shadow: -2px 0 10px rgba(0,0,0,0.2), 0 0 0 0 rgba(133,57,83,0.5); }
      50%       { box-shadow: -2px 0 10px rgba(0,0,0,0.2), 0 0 0 10px rgba(133,57,83,0); }
    }
  `;
  host.appendChild(hostStyle);

  // Tab trigger — always visible on right edge
  const tab = document.createElement("button");
  tab.setAttribute("aria-label", "Open the FORRT ORE panel");
  tab.setAttribute("data-flora-panel-tab", "");
  // all:unset resets animation, so animation is declared explicitly after it.
  // 'right' is animated by flora-tab-enter; openPanel/closePanel clear the animation
  // before touching 'right' so the JS value isn't suppressed by the fill mode.
  tab.style.cssText =
    "all:unset;cursor:pointer;pointer-events:all;direction:ltr;" +
    "position:fixed;right:0;top:0;" +
    "width:28px;padding:14px 0;z-index:2147483647;" +
    "background:linear-gradient(180deg,#853953,#612D53);" +
    "border-radius:6px 0 0 6px;" +
    "display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;" +
    "box-shadow:-2px 0 10px rgba(0,0,0,0.2);" +
    "transition:right 0.3s cubic-bezier(0.4,0,0.2,1),filter 0.15s;" +
    "animation:flora-tab-enter 0.5s cubic-bezier(0.34,1.4,0.64,1) forwards," +
    "flora-tab-pulse 1.8s ease-in-out 0.6s 3;";
  tab.addEventListener("mouseenter", () => { tab.style.filter = "brightness(1.15)"; });
  tab.addEventListener("mouseleave", () => { tab.style.filter = ""; });

  // Grip dots — visual hint that the tab is draggable
  const grip = document.createElement("span");
  grip.title = "Drag to move";
  grip.setAttribute("data-flora-tab-grip", "");
  grip.style.cssText =
    "display:grid;grid-template-columns:repeat(2,3px);gap:2px;opacity:0.5;" +
    "cursor:grab;padding:4px 6px;margin:-4px 0;";
  for (let i = 0; i < 6; i++) {
    const dot = document.createElement("span");
    dot.style.cssText = "width:3px;height:3px;border-radius:50%;background:#fff;";
    grip.appendChild(dot);
  }

  const tabLabel = document.createElement("span");
  tabLabel.style.cssText =
    "color:#fff;font-size:10px;font-weight:700;letter-spacing:1.2px;" +
    "writing-mode:vertical-rl;text-orientation:mixed;transform:rotate(180deg);" +
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;" +
    "pointer-events:none;";
  tabLabel.textContent = "FORRT ORE";

  const arrow = document.createElement("span");
  arrow.style.cssText =
    "color:rgba(255,255,255,0.9);font-size:16px;line-height:1;" +
    "transition:transform 0.3s cubic-bezier(0.4,0,0.2,1);pointer-events:none;";
  arrow.textContent = "‹";
  arrow.setAttribute("data-flora-tab-arrow", "");

  tab.appendChild(grip);
  tab.appendChild(tabLabel);
  tab.appendChild(arrow);

  // Sliding panel
  const panel = document.createElement("div");
  panel.className = "flora-sliding-panel";
  panel.style.cssText =
    `position:fixed;top:0;right:0;height:100vh;width:${PANEL_WIDTH}px;` +
    "background:#fff;display:flex;flex-direction:column;" +
    "box-shadow:-4px 0 24px rgba(0,0,0,0.15);" +
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;" +
    "transform:translateX(100%);transition:transform 0.3s cubic-bezier(0.4,0,0.2,1);" +
    "z-index:2147483647;overflow:hidden;" +
    "text-align:left;direction:ltr;text-indent:0;text-transform:none;letter-spacing:normal;word-spacing:normal;";

  // Header
  const header = document.createElement("div");
  header.style.cssText =
    "background:linear-gradient(135deg,#853953,#612D53);padding:14px 16px;" +
    "display:flex;align-items:center;gap:10px;flex-shrink:0;line-height:1;";
  header.innerHTML = `
    <span style="display:inline-flex;align-items:center;box-sizing:border-box;height:24px;line-height:1;color:#fff;font-weight:700;font-size:13px;background:rgba(255,255,255,0.2);padding:0 8px;border-radius:5px;white-space:nowrap;">FORRT ORE</span>
    <span style="display:flex;align-items:center;height:28px;line-height:1;color:#fff;font-size:14px;font-weight:500;flex:1;min-width:0;">Meta Report</span>`;

  const buildPayload = (): ReportPayload => ({
    v: 1,
    title: articleTitleText,
    doi: articleDois[0] ?? null,
    authors: subtitleAuthors,
    year: subtitleYear,
    sourceUrl: location.href,
    generated: Date.now(),
    notice: articleNotice ? { kind: articleNotice.kind, doi: articleNotice.doi } : null,
    replications: articleIsReplication ? [] : allReplicationEntries.map(toReportEntry),
    reproductions: articleIsReplication ? [] : allReproductionEntries.map(toReportEntry),
    originals: allOriginalEntries.map(toReportEntry),
    references: references.map((ref) => {
      const state = pageState.get(ref.doi);
      const stats = state?.status === "matched" ? state.result.record.stats : null;
      return {
        title: ref.title || plainTitle(refFeedbackByDoi.get(ref.doi)?.title) || ref.doi,
        doi: ref.doi,
        replications: stats?.n_replications_total ?? 0,
        reproductions: stats?.n_reproductions_total ?? 0,
        inAtlas: (stats?.n_originals_total ?? 0) > 0,
        notice: retractionByDoi.get(ref.doi)?.kind ?? null,
        comments: refFeedbackByDoi.get(ref.doi)?.total_comments ?? 0,
      };
    }),
    pubpeer: primary ? { comments: primary.total_comments, url: primary.url } : null,
  });

  header.appendChild(buildSaveButton(buildPayload));
  header.appendChild(buildShareButton(buildPayload));

  const closeBtn = document.createElement("button");
  closeBtn.setAttribute("aria-label", "Close panel");
  closeBtn.style.cssText =
    "all:unset;cursor:pointer;color:rgba(255,255,255,0.8);font-size:20px;line-height:1;" +
    "width:28px;height:28px;display:flex;align-items:center;justify-content:center;border-radius:50%;";
  closeBtn.innerHTML =
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" ` +
    `stroke-linecap="round" aria-hidden="true" style="display:block;"><path d="M6 6l12 12M18 6L6 18"/></svg>`;
  header.appendChild(closeBtn);
  panel.appendChild(header);

  // Summary section
  const summary = document.createElement("div");
  summary.style.cssText =
    "border-bottom:1px solid #e8e8e8;background:#f5f8fa;" +
    "font-size:12px;color:#3c4043;line-height:1.6;flex-shrink:0;";

  const articleFloraUrl = articleDois.length > 0
    ? atlasDoiUrl([articleDois[0]])
    : null;

  const articleTitleEl = document.createElement("div");
  articleTitleEl.style.cssText = "display:flex;flex-direction:column;padding:12px 16px 8px;gap:6px;";
  const titleRow = document.createElement("div");
  titleRow.style.cssText = "display:flex;align-items:flex-start;gap:8px;";
  // OA placeholder for the main article — filled in by the Unpaywall lookup below.
  // Kept as a sibling of the title (not a child of titleLink) to avoid nested <a>.
  let articleOaPlaceholder: HTMLElement | undefined;
  if (articleFloraUrl) {
    const titleLink = document.createElement("a");
    titleLink.href = articleFloraUrl;
    titleLink.target = "_blank";
    titleLink.rel = "noopener";
    titleLink.title = "Open in FLoRA";
    titleLink.style.cssText =
      "display:inline-flex;align-items:flex-start;gap:4px;color:#853953;font-weight:600;" +
      "font-size:18px;text-decoration:none;line-height:1.4;word-break:break-word;flex:1;min-width:0;";
    const titleSpan = document.createElement("span");
    titleSpan.textContent = articleTitleText;
    titleLink.appendChild(titleSpan);
    titleRow.appendChild(titleLink);
  } else {
    const titleSpan = document.createElement("span");
    titleSpan.style.cssText =
      "color:#853953;font-weight:600;font-size:18px;line-height:1.4;word-break:break-word;flex:1;min-width:0;";
    titleSpan.textContent = articleTitleText;
    titleRow.appendChild(titleSpan);
  }
  if (articleDois.length > 0) {
    articleOaPlaceholder = document.createElement("span");
    articleOaPlaceholder.style.cssText = "flex-shrink:0;";
    titleRow.appendChild(articleOaPlaceholder);
  }
  articleTitleEl.appendChild(titleRow);

  // Authors and year subtitle — FORRT API data first, then page metadata fallback
  let subtitleAuthors: string | null = null;
  let subtitleYear: number | null = null;
  for (const doi of articleDois) {
    const state = pageState.get(doi);
    if (state?.status === "matched") {
      const { authors, year } = state.result;
      if (authors?.length) {
        const first = authors[0];
        const name = first.family ?? first.given ?? null;
        if (name) subtitleAuthors = authors.length > 1 ? `${name} et al.` : name;
      }
      if (year) subtitleYear = year;
      break;
    }
  }
  if (!subtitleAuthors) {
    const metaAuthor = document.querySelector<HTMLMetaElement>(
      'meta[name="citation_author"], meta[name="dc.creator"]'
    )?.content?.trim() ?? null;
    if (metaAuthor) subtitleAuthors = metaAuthor;
  }
  if (!subtitleYear) {
    const metaDate = document.querySelector<HTMLMetaElement>(
      'meta[name="citation_publication_date"], meta[name="citation_online_date"], meta[name="dc.date"]'
    )?.content?.trim() ?? null;
    if (metaDate) {
      const yearMatch = metaDate.match(/\b((?:19|20)\d{2})\b/);
      if (yearMatch) subtitleYear = Number(yearMatch[1]);
    }
  }
  if (subtitleAuthors !== null || subtitleYear !== null) {
    const subtitleParts: string[] = [];
    if (subtitleAuthors) subtitleParts.push(subtitleAuthors);
    if (subtitleYear) subtitleParts.push(String(subtitleYear));
    const subtitleEl = document.createElement("div");
    subtitleEl.style.cssText = "font-size:13px;color:#5f6368;line-height:1.4;";
    subtitleEl.textContent = subtitleParts.join(" · ");
    articleTitleEl.appendChild(subtitleEl);
  }

  summary.appendChild(articleTitleEl);

  // Notice alert — shown when the article's DOI carries a retraction or an
  // expression of concern. Styling and copy come from noticePresentation.
  if (articleNotice) {
    const np = noticePresentation(articleNotice.kind);
    const titleText = articleNotice.kind === "concern"
      ? "View the expression-of-concern notice"
      : "View the retraction notice";
    const noticeBanner = document.createElement("a");
    noticeBanner.href = `https://doi.org/${articleNotice.doi}`;
    noticeBanner.target = "_blank";
    noticeBanner.rel = "noopener noreferrer";
    noticeBanner.title = titleText;
    noticeBanner.style.cssText =
      "display:flex;align-items:center;gap:8px;margin:0 16px 12px;padding:10px 12px;" +
      `background:${np.bannerBackground};border:1px solid ${np.bannerBorder};border-left:4px solid ${np.bannerLeftAccent};` +
      "border-radius:8px;text-decoration:none;";
    noticeBanner.innerHTML =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" width="18" height="18" fill="${np.bannerIconColor}" style="flex-shrink:0;">` +
      `<path d="M320 64C334.7 64 348.2 72.1 355.2 85L571.2 485C577.9 497.4 577.6 512.4 570.4 524.5C563.2 536.6 550.1 544 536 544L104 544C89.9 544 76.8 536.6 69.6 524.5C62.4 512.4 62.1 497.4 68.8 485L284.8 85C291.8 72.1 305.3 64 320 64zM320 416C302.3 416 288 430.3 288 448C288 465.7 302.3 480 320 480C337.7 480 352 465.7 352 448C352 430.3 337.7 416 320 416zM320 224C301.8 224 287.3 239.5 288.6 257.7L296 361.7C296.9 374.2 307.4 384 319.9 384C332.5 384 342.9 374.3 343.8 361.7L351.2 257.7C352.5 239.5 338.1 224 319.8 224z"/></svg>` +
      `<span style="font-size:12px;font-weight:600;color:${np.bannerText};line-height:1.4;">` +
      `${np.bannerCopy} `;
    summary.appendChild(noticeBanner);
  }

  const rrSlot = document.createElement("div");
  summary.appendChild(rrSlot);
  const rrTagRows = new Map<DoiString, HTMLElement[]>();

  // Replication/reproduction/original entry lists from FORRT API
  const renderEntrySection = (
    entries: Array<{
      doi?: string | null; title?: string | null;
      authors?: Array<{ given?: string | null; family?: string | null }> | null;
      journal?: string | null; year?: number | null; url?: string | null;
      outcome?: string | null;
    }>,
    sectionTitle: string,
    showOaPlaceholder = false
  ): Map<string, HTMLElement> => {
    const oaPlaceholders = new Map<string, HTMLElement>();
    if (entries.length === 0) return oaPlaceholders;
    const section = document.createElement("div");
    section.style.cssText = "border-top:1px solid #e8e8e8;";
    const sectionLabel = document.createElement("div");
    sectionLabel.style.cssText =
      "font-size:14px;font-weight:600;color:#5f6368;text-transform:uppercase;padding:0px 16px 10px 12px;" +
      "letter-spacing:0.5px;margin-bottom:6px;border-bottom:1px solid #e8e8e8;padding:10px 16px;";
    sectionLabel.textContent = `${sectionTitle} (${entries.length})`;
    section.appendChild(sectionLabel);

    const COLLAPSED_COUNT = 5;
    const items: HTMLDivElement[] = [];
    for (const entry of entries) {
      const item = document.createElement("div");
      item.style.cssText = "padding:6px 0;border-bottom:1px solid #f0f0f0;padding:10px 16px;";
      const entryUrl = entry.url ?? (entry.doi ? `https://doi.org/${entry.doi}` : null);
      const titleText = plainTitle(entry.title) || entry.doi || "Unknown";
      const titleRow = document.createElement("div");
      titleRow.style.cssText = "display:flex;align-items:flex-start;gap:8px;";
      if (entryUrl && /^https?:\/\//i.test(entryUrl)) {
        const a = document.createElement("a");
        a.href = entryUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.style.cssText =
          "font-size:12px;font-weight:500;color:#853953;text-decoration:none;line-height:1.4;flex:1;min-width:0;";
        a.textContent = titleText;
        titleRow.appendChild(a);
      } else {
        const titleEl = document.createElement("div");
        titleEl.style.cssText = "font-size:12px;font-weight:500;color:#202124;line-height:1.4;flex:1;min-width:0;";
        titleEl.textContent = titleText;
        titleRow.appendChild(titleEl);
      }
      if (showOaPlaceholder && entry.doi) {
        const placeholder = document.createElement("span");
        titleRow.appendChild(placeholder);
        oaPlaceholders.set(entry.doi, placeholder);
      }
      const tags = entry.outcome ? outcomeTags(entry.outcome) : [];
      if (tags.length > 0) {
        const badges = document.createElement("span");
        badges.style.cssText = "display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px;flex-shrink:0;max-width:45%;";
        for (const tag of tags) {
          const outcome = tag.toLowerCase();
          const isSuccess = outcome.includes("success") || outcome.includes("replicated") || outcome === "yes";
          const isFailure = outcome.includes("fail") || outcome === "no";
          const badge = document.createElement("span");
          badge.style.cssText =
            "flex-shrink:0;font-size:10px;font-weight:600;" +
            "padding:1px 7px;border-radius:10px;line-height:1.6;" +
            (isSuccess
              ? "background:#d1fae5;color:#065f46;"
              : isFailure
                ? "background:#fee2e2;color:#991b1b;"
                : "background:#fef8e8;color:#b8860b;");
          badge.textContent = tag;
          badges.appendChild(badge);
        }
        titleRow.appendChild(badges);
      }
      item.appendChild(titleRow);
      const meta: string[] = [];
      if (entry.authors?.length) {
        const first = entry.authors[0];
        const authorStr = first.family ?? first.given ?? "";
        if (authorStr) meta.push(entry.authors.length > 1 ? `${authorStr} et al.` : authorStr);
      }
      if (entry.year) meta.push(String(entry.year));
      const journal = plainTitle(entry.journal);
      if (journal) meta.push(journal);
      if (meta.length > 0) {
        const metaEl = document.createElement("div");
        metaEl.style.cssText = "font-size:11px;color:#5f6368;margin-top:2px;";
        metaEl.textContent = meta.join(" · ");
        item.appendChild(metaEl);
      }
      items.push(item);
      section.appendChild(item);
    }

    if (items.length > COLLAPSED_COUNT) {
      const hidden = items.slice(COLLAPSED_COUNT);
      for (const item of hidden) item.style.display = "none";

      const toggleWrap = document.createElement("div");
      toggleWrap.style.cssText = "padding:8px 16px;text-align:center;border-bottom:1px solid #f0f0f0;";

      const toggle = document.createElement("button");
      toggle.style.cssText =
        "all:unset;cursor:pointer;font-size:12px;font-weight:600;color:#853953;" +
        "padding:4px 10px;border-radius:6px;transition:background 0.15s;";
      toggle.addEventListener("mouseenter", () => { toggle.style.background = "#f9f0f4"; });
      toggle.addEventListener("mouseleave", () => { toggle.style.background = ""; });

      const noun = sectionTitle.replace(/s$/i, "").toLowerCase();
      let expanded = false;
      const setLabel = (): void => {
        toggle.textContent = expanded
          ? `Show fewer ${noun}s`
          : `Show ${hidden.length} more ${noun}${hidden.length === 1 ? "" : "s"}`;
      };
      setLabel();
      toggle.addEventListener("click", () => {
        expanded = !expanded;
        for (const item of hidden) item.style.display = expanded ? "" : "none";
        setLabel();
      });

      toggleWrap.appendChild(toggle);
      section.appendChild(toggleWrap);
    }

    summary.appendChild(section);
    return oaPlaceholders;
  };

  // A replication paper shows only the original study it replicated; otherwise
  // show what replicated/reproduced this paper.
  const oaPlaceholders = articleIsReplication
    ? new Map<string, HTMLElement>()
    : renderEntrySection(allReplicationEntries, `Replication${allReplicationEntries.length !== 1 ? "s" : ""}`, true);
  if (!articleIsReplication) {
    renderEntrySection(allReproductionEntries, `Reproduction${allReproductionEntries.length !== 1 ? "s" : ""}`);
  }
  renderEntrySection(allOriginalEntries, `Original Paper${allOriginalEntries.length !== 1 ? "s" : ""}`);

  if (articleDois.length > 0) {
    const reviewsSlot = document.createElement("div");
    summary.appendChild(reviewsSlot);
    const reviewedDoi = articleDois[0];
    void lookupReviewsForDoi(reviewedDoi, null)
      .then((found) => {
        if (host.dataset.floraPanelStale === "1" || !reviewsSlot.isConnected) return;
        if (found.disabled || (found.reviews.length === 0 && !found.incomplete)) return;
        if (found.reviews.length > 0) markTabFinding(tab);
        reviewsSlot.replaceWith(buildReviewPanelSection(found, reviewedDoi));
      })
      .catch((err) => {
        if (!chrome.runtime?.id) return;
        debugWarn("Side panel: peer review lookup failed —", err);
      });
  }

  // Include the main article in the Unpaywall lookup. Skip if its DOI already
  // belongs to a replication entry so that entry's placeholder isn't clobbered.
  if (articleOaPlaceholder && articleDois.length > 0 && !oaPlaceholders.has(articleDois[0])) {
    oaPlaceholders.set(articleDois[0], articleOaPlaceholder);
  }

  void (async () => {
    if (oaPlaceholders.size === 0) return;
    await Promise.allSettled([...oaPlaceholders].map(async ([doi, placeholder]) => {
      try {
        if (host.dataset.floraPanelStale === "1") return;
        // Panel request, independent of the page scan's cancellation.
        const status = placeholder === articleOaPlaceholder
          ? await articleOpenAccess(doi, location.href, fetchOpenAccess(doi, null))
          : await fetchOpenAccess(doi, null);
        const oaUrl = status?.isOa ? webUrl(status.url) : null;
        if (!oaUrl || host.dataset.floraPanelStale === "1") return;
        const icon = document.createElement("a");
        icon.href = oaUrl;
        icon.target = "_blank";
        icon.rel = "noopener noreferrer";
        icon.title = "Free PDF available via Unpaywall";
        // Both the article title and the reference/replication entries get a
        // circular OA badge so the status reads as a deliberate element; the
        // title's is larger to match its prominence.
        const isArticleBadge = placeholder === articleOaPlaceholder;
        const circleSize = isArticleBadge ? 30 : 20;
        const svgSize = isArticleBadge ? 16 : 11;
        icon.style.cssText =
          `flex-shrink:0;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;` +
          `width:${circleSize}px;height:${circleSize}px;border-radius:50%;background:#f9f0f4;` +
          `border:1px solid #d4a5b8;color:#853953;line-height:1;transition:background 0.15s;`;
        icon.addEventListener("mouseenter", () => { icon.style.background = "#f1dde5"; });
        icon.addEventListener("mouseleave", () => { icon.style.background = "#f9f0f4"; });
        icon.innerHTML =
          `<svg xmlns="http://www.w3.org/2000/svg" width="${svgSize}" height="${svgSize}" viewBox="0 0 24 24" fill="none" ` +
          `stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">` +
          `<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>` +
          `<path d="M7 11V7a5 5 0 0 1 9.9-1"/>` +
          `</svg>`;
        if (!placeholder.isConnected) return;
        placeholder.replaceWith(pinSvgs(icon));
      } catch (err) {
        debugWarn("Side panel: open-access icon lookup failed for an entry —", err);
      }
    }));
  })();

  // Build one reference row (title + FORRT/retraction/PubPeer tags).
  const buildRefRow = (ref: { doi: DoiString; title: string }): HTMLLIElement => {
    const doi = ref.doi;
    const feedback = refFeedbackByDoi.get(doi);
    const li = document.createElement("li");
    li.style.cssText = "padding:10px 16px;border-bottom:1px solid #f0f0f0;";

    // Canonical title resolved by the caller (PubPeer / Crossref / OpenAlex).
    const title = ref.title || plainTitle(feedback?.title) || doi;
    const titleLink = document.createElement("a");
    titleLink.href = feedback?.url || `https://doi.org/${doi}`;
    titleLink.target = "_blank";
    titleLink.rel = "noopener";
    // Clamp to 3 lines so a long/unparsed citation can't blow up the row.
    titleLink.style.cssText =
      "display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;" +
      "overflow:hidden;text-overflow:ellipsis;word-break:break-word;" +
      "font-size:12px;font-weight:500;color:#853953;" +
      "text-decoration:none;line-height:1.4;margin-bottom:6px;";
    titleLink.textContent = title;

    const tagsRow = document.createElement("div");
    tagsRow.style.cssText = "display:flex;align-items:center;flex-wrap:wrap;gap:4px;";

    const s = pageState.get(doi);
    if (s?.status === "matched") {
      const { n_replications_total, n_reproductions_total, n_originals_total } = s.result.record.stats;
      const floraUrl = atlasDoiUrl([doi]);
      const makeTag = (label: string, bg: string, fg: string, border: string): HTMLAnchorElement => {
        const tag = document.createElement("a");
        tag.href = floraUrl;
        tag.target = "_blank";
        tag.rel = "noopener noreferrer";
        tag.style.cssText =
          `flex-shrink:0;font-size:10px;font-weight:600;color:${fg};` +
          `background:${bg};border:1px solid ${border};padding:1px 7px;border-radius:10px;` +
          "white-space:nowrap;text-decoration:none;cursor:pointer;";
        tag.textContent = label;
        return tag;
      };
      if (n_replications_total > 0) {
        tagsRow.appendChild(makeTag(
          `${n_replications_total} Replication${n_replications_total === 1 ? "" : "s"}`,
          "#e0f2fe", "#0369a1", "#7dd3fc"
        ));
      }
      if (n_reproductions_total > 0) {
        tagsRow.appendChild(makeTag(
          `${n_reproductions_total} Reproduction${n_reproductions_total === 1 ? "" : "s"}`,
          "#ede9fe", "#6d28d9", "#c4b5fd"
        ));
      }
      if (n_originals_total > 0) {
        tagsRow.appendChild(makeTag("View in Atlas", "#fef9c3", "#854d0e", "#fde047"));
      }
    }

    const refNotice = retractionByDoi.get(doi);
    if (refNotice) {
      const np = noticePresentation(refNotice.kind);
      const isRetraction = refNotice.kind === "retraction";
      const noticeTag = document.createElement("a");
      noticeTag.href = `https://doi.org/${refNotice.doi}`;
      noticeTag.target = "_blank";
      noticeTag.rel = "noopener noreferrer";
      noticeTag.title = isRetraction
        ? "View the retraction notice"
        : "View the expression-of-concern notice";
      noticeTag.style.cssText =
        "flex-shrink:0;font-size:10px;font-weight:600;" +
        (isRetraction
          ? "color:#fff;background:#FF1744;border:1px solid #FF1744;"
          : `color:${np.pillText};background:${np.pillBackground};border:1px solid ${np.pillStroke};`) +
        "padding:1px 7px;border-radius:10px;white-space:nowrap;text-decoration:none;cursor:pointer;";
      noticeTag.textContent = np.label;
      tagsRow.appendChild(noticeTag);
    }

    if (feedback && feedback.total_comments > 0) {
      const commentText = `${feedback.total_comments} ${feedback.total_comments === 1 ? "comment" : "comments"}`;
      // PubPeer-branded pill: speech-bubble mark + count in PubPeer's colours
      // (#446058 teal on a light-teal background).
      const commentTag = document.createElement("a");
      commentTag.href = feedback.url;
      commentTag.target = "_blank";
      commentTag.rel = "noopener noreferrer";
      commentTag.title = "View on PubPeer";
      commentTag.style.cssText =
        "flex-shrink:0;display:inline-flex;align-items:center;gap:4px;" +
        "font-size:10px;font-weight:600;color:#446058;" +
        "background:#e9f3f1;border:1px solid #7accc8;padding:1px 7px;border-radius:10px;" +
        "white-space:nowrap;text-decoration:none;cursor:pointer;";
      commentTag.innerHTML =
        `<svg width="9" height="13" viewBox="0 0 98.5 146.5" fill="none" stroke="#446058" ` +
        `stroke-width="7" stroke-linecap="round" style="display:block;flex-shrink:0;">` +
        `<circle cx="13.667" cy="34.833" r="10.167"/>` +
        `<circle cx="86.302" cy="80.344" r="10.167"/>` +
        `<circle cx="86.302" cy="12.741" r="10.167"/>` +
        `<circle cx="13.04" cy="133.811" r="10.166"/>` +
        `<line x1="13.04" y1="45" x2="13.04" y2="123.645"/>` +
        `<line x1="23.44" y1="32.04" x2="76.554" y2="15.626"/>` +
        `<line x1="86.303" y1="22.907" x2="86.303" y2="70.177"/>` +
        `<line x1="18.027" y1="124.955" x2="80.772" y2="21.267"/>` +
        `<line x1="76.136" y1="80.344" x2="45.023" y2="80.344"/></svg>` +
        `<span>${commentText}</span>`;
      tagsRow.appendChild(commentTag);
    }

    rrTagRows.set(doi, [...(rrTagRows.get(doi) ?? []), tagsRow]);

    li.appendChild(titleLink);
    li.appendChild(tagsRow);
    return li;
  };

  // Render a collapsible reference-row section (first 5 visible, toggle reveals rest).
  const renderRefSection = (
    headingText: string,
    refs: { doi: DoiString; title: string }[],
    noun: string
  ): void => {
    if (refs.length === 0) return;
    const section = document.createElement("div");
    section.style.cssText = "border-top:1px solid #e8e8e8;";

    const label = document.createElement("div");
    label.style.cssText =
      "font-size:14px;font-weight:600;color:#5f6368;text-transform:uppercase;" +
      "letter-spacing:0.5px;border-bottom:1px solid #e8e8e8;padding:10px 16px;";
    label.textContent = `${headingText} with Tags (${refs.length})`;
    section.appendChild(label);

    const list = document.createElement("ul");
    list.style.cssText = "margin:0;list-style:none;padding:0;";

    const COLLAPSED_COUNT = 5;
    // Retracted and expression-of-concern references lead the list and are
    // never folded behind "Show more".
    const noticeRank = (doi: DoiString): number => {
      const kind = retractionByDoi.get(doi)?.kind;
      return kind === "retraction" ? 0 : kind ? 1 : 2;
    };
    const ordered = [...refs].sort((a, b) => noticeRank(a.doi) - noticeRank(b.doi));
    const noticeCount = ordered.filter((ref) => noticeRank(ref.doi) < 2).length;
    const visibleCount = Math.max(COLLAPSED_COUNT, noticeCount);
    const items: HTMLLIElement[] = [];
    for (const ref of ordered) {
      const li = buildRefRow(ref);
      items.push(li);
      list.appendChild(li);
    }
    section.appendChild(list);

    if (items.length > visibleCount) {
      const hidden = items.slice(visibleCount);
      for (const li of hidden) li.style.display = "none";

      const toggleWrap = document.createElement("div");
      toggleWrap.style.cssText = "padding:8px 16px;text-align:center;border-bottom:1px solid #f0f0f0;";

      const toggle = document.createElement("button");
      toggle.style.cssText =
        "all:unset;cursor:pointer;font-size:12px;font-weight:600;color:#853953;" +
        "padding:4px 10px;border-radius:6px;transition:background 0.15s;";
      toggle.addEventListener("mouseenter", () => { toggle.style.background = "#f9f0f4"; });
      toggle.addEventListener("mouseleave", () => { toggle.style.background = ""; });

      let expanded = false;
      const setLabel = (): void => {
        toggle.textContent = expanded
          ? `Show fewer ${noun}s`
          : `Show ${hidden.length} more ${noun}${hidden.length === 1 ? "" : "s"}`;
      };
      setLabel();
      toggle.addEventListener("click", () => {
        expanded = !expanded;
        for (const li of hidden) li.style.display = expanded ? "" : "none";
        setLabel();
      });

      toggleWrap.appendChild(toggle);
      section.appendChild(toggleWrap);
    }

    summary.appendChild(section);
  };

  // References that carry FORRT replication/reproduction/original data are
  // promoted to a section at the top of the panel so they're prominent — they
  // still appear in the full References list below as well.
  // Full reference list — every flagged reference.
  renderRefSection("References", references, "reference");

  const rrDois = [...articleDois.slice(0, 1), ...rrTagRows.keys()];
  if (rrDois.length > 0) {
    void lookupRegisteredReports(rrDois)
      .then((reports) => {
        if (host.dataset.floraPanelStale === "1") return;
        if (rrDois.some((doi) => reports.get(doi))) markTabFinding(tab);
        const article = articleDois[0] ? reports.get(articleDois[0]) : null;
        if (article && rrSlot.isConnected) rrSlot.replaceWith(buildRegisteredReportBanner(article));
        for (const [doi, rows] of rrTagRows) {
          const report = reports.get(doi);
          if (report) for (const row of rows) row.appendChild(buildRegisteredReportTag(report));
        }
      })
      .catch((err) => {
        // A page left behind by an extension reload can no longer reach the worker; that is not a fault.
        if (!chrome.runtime?.id) return;
        debugWarn(`Side panel: Registered Reports lookup failed for ${rrDois.length} DOI(s) —`, err);
      });
  }

  // Single scrollable body between header and footer
  const scrollBody = document.createElement("div");
  scrollBody.style.cssText = "flex:1;overflow-y:auto; background: #f5f8fa;";
  const loadingStrip = document.createElement("div");
  loadingStrip.dataset.floraPanelLoading = "";
  loadingStrip.setAttribute("role", "status");
  loadingStrip.style.cssText =
    "position:sticky;top:0;z-index:1;align-items:center;gap:8px;padding:8px 16px;" +
    "font-size:12px;color:#5f6368;background:#fff;border-bottom:1px solid #e8e8e8;";
  loadingStrip.innerHTML = PANEL_SPINNER + "<span>Still checking this page. Results appear as they load.</span>";
  const syncLoading = (busy: boolean): void => {
    loadingStrip.style.display = busy || options.pending ? "flex" : "none";
  };
  syncLoading(isTabProgressShown());
  panelCleanups.push(onTabBusyChange(syncLoading));
  scrollBody.appendChild(loadingStrip);
  scrollBody.appendChild(summary);

  let loadThreadComments: (() => void) | null = null;
  // PubPeer comments section — only rendered when there is a primary PubPeer URL
  if (primary) {
    const commentsHeader = document.createElement("p");
    commentsHeader.style.cssText =
      "padding:12px 16px;font-size:14px;color:#5f6368;line-height:1.6;" +
      "flex-shrink:0;margin:0;font-weight:600;background:#f5f8fa;text-transform:uppercase;";
    commentsHeader.textContent = "Comments";
    scrollBody.appendChild(commentsHeader);

    const threadUrl = primary.url;
    const threadCommentCount = primary.total_comments;
    const commentsBody = document.createElement("div");
    commentsBody.dataset.floraPubpeerComments = "";
    commentsBody.setAttribute("aria-live", "polite");
    scrollBody.appendChild(commentsBody);

    const threadLink = (text: string): HTMLAnchorElement => {
      const link = document.createElement("a");
      link.href = threadUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = text;
      link.style.cssText =
        "display:inline-flex;align-items:center;gap:6px;padding:8px 14px;" +
        "font-size:13px;font-weight:600;color:#fff;background:#853953;" +
        "border-radius:6px;text-decoration:none;";
      return link;
    };

    const showCommentsStatus = (message: string, withLink: boolean, onRetry?: () => void, loading = false): void => {
      const status = document.createElement("div");
      status.style.cssText =
        "display:flex;flex-direction:column;align-items:center;gap:10px;" +
        "padding:24px 20px;text-align:center;color:#5f6368;";
      const msg = document.createElement("span");
      msg.style.cssText = "font-size:12px;line-height:1.5;";
      msg.textContent = message;
      if (loading) {
        const row = document.createElement("span");
        row.style.cssText = "display:flex;align-items:center;gap:8px;";
        row.innerHTML = PANEL_SPINNER;
        row.appendChild(msg);
        status.appendChild(row);
      } else {
        status.appendChild(msg);
      }
      if (onRetry) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "Retry";
        retry.style.cssText = "cursor:pointer;padding:6px 14px;font-size:12px;font-weight:500;" +
          "color:#853953;border:1px solid #853953;border-radius:6px;background:white;";
        retry.addEventListener("click", onRetry);
        status.appendChild(retry);
      }
      if (withLink) status.appendChild(threadLink("View comments on PubPeer ↗"));
      commentsBody.replaceChildren(status);
    };

    let loadedComments: PubPeerComment[] | null = null;
    const paintComments = (hidden: readonly string[]): void => {
      if (!loadedComments) return;
      const visible = loadedComments.filter((c) => !isHiddenCommenter(c.user, hidden));
      if (loadedComments.length === 0) {
        showCommentsStatus("These comments can only be read on PubPeer.", true);
      } else if (visible.length === 0) {
        showCommentsStatus("Every comment here is from a commenter you've hidden in Settings.", true);
      } else {
        const footer = document.createElement("div");
        footer.style.cssText = "display:flex;justify-content:center;padding:4px 16px 16px;";
        footer.appendChild(threadLink("Reply on PubPeer ↗"));
        commentsBody.replaceChildren(renderCommentList(visible), footer);
      }
    };

    let commentsRequested = false;
    loadThreadComments = (): void => {
      if (commentsRequested) return;
      commentsRequested = true;
      if (!isPubPeerThreadUrl(threadUrl)) {
        showCommentsStatus("These comments can only be read on PubPeer.", true);
        return;
      }
      showCommentsStatus("Loading comments…", false, undefined, true);
      void Promise.all([requestPubPeerComments(threadUrl, threadCommentCount), getHiddenCommenters()])
        .then(([comments, hidden]) => {
          if (!host.isConnected) return;
          if (!comments) {
            commentsRequested = false;
            showCommentsStatus("PubPeer comments couldn't be loaded here.", true, () => loadThreadComments?.());
            return;
          }
          loadedComments = comments;
          paintComments(hidden);
        });
    };
    panelCleanups.push(onHiddenCommentersChanged(paintComments));
  } else if (options.pending) {
    const commentsHeader = document.createElement("p");
    commentsHeader.style.cssText =
      "padding:12px 16px;font-size:14px;color:#5f6368;line-height:1.6;" +
      "flex-shrink:0;margin:0;font-weight:600;background:#f5f8fa;text-transform:uppercase;" +
      "border-top:1px solid #e8e8e8;";
    commentsHeader.textContent = "Comments";
    scrollBody.appendChild(commentsHeader);

    const pendingState = document.createElement("div");
    pendingState.style.cssText =
      "display:flex;align-items:center;justify-content:center;gap:8px;" +
      "padding:32px 24px;font-size:12px;color:#5f6368;";
    pendingState.innerHTML = PANEL_SPINNER + "<span>Checking PubPeer…</span>";
    scrollBody.appendChild(pendingState);
  } else if (!options.documentMode || onRetryPubPeer) {
    // Documents omit a confirmed-empty state, but retain unavailable status and Retry.
    // No PubPeer thread for this article — show an empty state so the panel
    // doesn't read as broken when there's only FORRT replication data, or
    // nothing flagged at all.
    const commentsHeader = document.createElement("p");
    commentsHeader.style.cssText =
      "padding:12px 16px;font-size:14px;color:#5f6368;line-height:1.6;" +
      "flex-shrink:0;margin:0;font-weight:600;background:#f5f8fa;text-transform:uppercase;" +
      "border-top:1px solid #e8e8e8;";
    commentsHeader.textContent = "Comments";
    scrollBody.appendChild(commentsHeader);

    const emptyState = document.createElement("div");
    emptyState.style.cssText =
      "display:flex;flex-direction:column;align-items:center;gap:8px;" +
      "padding:32px 24px;text-align:center;color:#9aa0a6;";
    emptyState.innerHTML =
      `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" ` +
      `fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">` +
      `<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>` +
      `<span style="font-size:13px;font-weight:500;color:#5f6368;">No PubPeer comments yet</span>` +
      `<span style="font-size:12px;line-height:1.5;">This article hasn't been discussed on PubPeer.</span>`;

    if (onRetryPubPeer) {
      const labels = emptyState.querySelectorAll("span");
      labels[0].textContent = "PubPeer unavailable";
      labels[1].textContent = "Discussion status could not be checked. Other available findings are shown above.";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "Retry";
      retry.style.cssText = "cursor:pointer;margin-top:8px;padding:6px 14px;font-size:12px;font-weight:500;" +
        "color:#853953;border:1px solid #853953;border-radius:6px;background:white;";
      retry.addEventListener("click", async () => {
        const hadFocus = document.activeElement === retry;
        retry.disabled = true;
        retry.textContent = "Retrying…";
        try { await onRetryPubPeer(); }
        finally {
          retry.disabled = false;
          retry.textContent = "Retry";
          // Replacement removes the focused button; do not steal focus if the
          // user moved elsewhere while the lookup was running.
          const currentPanel = document.getElementById(PUBPEER_PANEL_ID);
          if (hadFocus && currentPanel && document.activeElement === document.body) {
            const target = retry.isConnected ? retry : currentPanel.querySelector<HTMLElement>('[aria-label="Close panel"]');
            target?.focus({ preventScroll: true });
          }
        }
      });
      emptyState.appendChild(retry);
    } else {
      const startDiscussion = document.createElement("a");
      startDiscussion.href = articleDois.length > 0
        ? `https://pubpeer.com/search?q=${encodeURIComponent(articleDois[0])}`
        : "https://pubpeer.com/";
      startDiscussion.target = "_blank";
      startDiscussion.rel = "noopener";
      startDiscussion.textContent = "Start a discussion on PubPeer";
      startDiscussion.style.cssText =
        "all:unset;cursor:pointer;margin-top:8px;padding:6px 14px;font-size:12px;font-weight:500;" +
        "color:#853953;border:1px solid #853953;border-radius:6px;transition:background 0.15s;";
      startDiscussion.addEventListener("mouseenter", () => { startDiscussion.style.background = "#f9f0f4"; });
      startDiscussion.addEventListener("mouseleave", () => { startDiscussion.style.background = ""; });
      emptyState.appendChild(startDiscussion);
    }

    scrollBody.appendChild(emptyState);
  }

  panel.appendChild(scrollBody);

  // Footer — always pinned at bottom, links to FLoRA Atlas for the article DOI
  if (articleDois.length > 0) {
    const footer = document.createElement("div");
    footer.style.cssText =
      "padding:10px 16px;display:flex;justify-content:flex-end;border-top:1px solid #e8e8e8;flex-shrink:0;";
    const openLink = document.createElement("a");
    openLink.href = atlasDoiUrl([articleDois[0]]);
    openLink.target = "_blank";
    openLink.rel = "noopener";
    openLink.style.cssText =
      "all:unset;cursor:pointer;padding:6px 16px;font-size:12px;font-weight:500;" +
      "color:#fff;background:linear-gradient(135deg,#853953,#612D53);border-radius:6px;";
    openLink.textContent = "Open in FLoRA Atlas";
    footer.appendChild(openLink);
    panel.appendChild(footer);
  }

  // Toggle logic
  let isOpen = false;

  const openPanel = (): void => {
    // Clear animation fill so JS can freely control 'right'
    tab.style.animation = "none";
    isOpen = true;
    host.dataset.floraPanelOpen = "1";
    panel.style.transform = "translateX(0)";
    tab.style.right = `${PANEL_WIDTH}px`;
    arrow.style.transform = "rotate(180deg)";
    setTabLabel(tab, "Close FLoRA panel");
    setPanelZIndex("2147483646");
    loadThreadComments?.();
  };

  const closePanel = (): void => {
    tab.style.animation = "none";
    isOpen = false;
    host.dataset.floraPanelOpen = "0";
    panel.style.transform = "translateX(100%)";
    tab.style.right = "0";
    arrow.style.transform = "rotate(0deg)";
    setTabLabel(tab, "Open the FORRT ORE panel");
    setPanelZIndex("2147483647");
  };

  // Use a shared didDrag flag so the click handler can tell drag from tap.
  // attachTabDrag (called inside setupTabPositioning) sets this via its own closure,
  // so we read it off the tab element via a data attribute instead.
  tab.addEventListener("click", () => {
    if (tab.dataset.dragged === "1") { tab.dataset.dragged = ""; return; }
    if (isOpen) closePanel();
    else openPanel();
  });
  closeBtn.addEventListener("click", () => closePanel());

  host.appendChild(tab);
  host.appendChild(panel);
  document.body.appendChild(pinSvgs(host));
  debugLog(`renderSidePanel: panel rendered (${references.length} reference row(s), reopened=${wasOpen})`);

  setupTabPositioning(tab, grip);
  adoptPanelTab(tab);

  if (wasOpen) {
    // The panel was already open before this re-render (e.g. references
    // lazy-loaded and triggered a content refresh). Snap it straight to the
    // open position without the 0.3s slide-in — otherwise the user perceives
    // the panel as closing and reopening on every content update. Drop the
    // transition for one frame, set the open state, then restore it so future
    // user-driven open/close still animates.
    const savedTransition = panel.style.transition;
    panel.style.transition = "none";
    openPanel();
    // Force a reflow so the transition reset takes effect before re-enabling.
    void panel.offsetHeight;
    panel.style.transition = savedTransition;
  }
}

export function hasSidePanel(): boolean {
  return document.getElementById(PUBPEER_PANEL_ID) !== null;
}

export function isPendingSidePanel(token: string): boolean {
  return document.getElementById(PUBPEER_PANEL_ID)?.dataset.floraPanelPending === token;
}

export function dropPendingSidePanel(token: string): void {
  if (document.getElementById(PUBPEER_PANEL_ID)?.dataset.floraPanelPending === token) removeSidePanel();
}

export function removeSidePanel(): void {
  releasePanelTab();
  cleanupTabPositioning();
  runPanelCleanups();
  const host = document.getElementById(PUBPEER_PANEL_ID);
  if (host) {
    host.dataset.floraPanelStale = "1";
    host.remove();
  }
}

function isSafePubPeerUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "pubpeer.com" || parsed.hostname.endsWith(".pubpeer.com");
  } catch {
    return false;
  }
}
