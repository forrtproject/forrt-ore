import {safeSendMessage, type LookupResponse} from "@shared/messages";
import {fetchOpenAccess} from "@shared/openaccess";
import {noteOutage, outageEpoch} from "@shared/outages";
import {isAbortError} from "@shared/work-cancellation";
import {webUrl} from "@shared/web-url";
// Merged FLoRA indicator pill — combines the DOI badge, Open Access padlock,
// PubPeer discussion marker, and retraction/replication badge into a single
// pill (mockup: a rounded maroon pill with icon segments split by dividers).
//
// Segments that have no data stay in the pill (dimmed) rather than
// disappearing, so the pill's width/segment order never shifts as async
// lookups resolve. The segments themselves are just status glyphs — hovering
// (or clicking, to pin) the pill opens a popover listing every indicator as
// its own row, and all actual interaction (copy DOI, open on doi.org, open
// the OA full text, open the PubPeer thread, open the retraction notice or
// FLoRA Atlas entry) happens from inside that popover.

import type {DoiString, LookupState, RetractionResponse} from "@shared/types";
import type {OpenAccessLocation, OpenAccessStatus} from "@shared/openaccess";
import type {PubPeerFeedback} from "@shared/pubpeer-api";
import {lookupPubPeerForDoi} from "@shared/pubpeer-api";
import {lookupReviewsForDoi} from "@shared/review-client";
import {buildReviewRow, type ReviewState} from "@shared/review-row";
import {noticePresentation, removeNoticePillsFor} from "@shared/doi-retraction";
import {atlasDoiUrl} from "@shared/flora-atlas";
import {lookupRegisteredReport, registeredReportDetail, RR_ACCENT, type RegisteredReport} from "@shared/registered-reports";
import {OA_UNLOCK_SVG} from "@shared/doi-label";
import {fetchCitationDetailed, preferredCitationFormat, type CitationFormat} from "@shared/citation";
import {debugWarn} from "@shared/debug";
import {ensureFocusStyle, pinSvgs, setSvgIcon} from "@shared/flora-ui";
import {getSettings} from "@shared/settings";
import {MARKER_EDGE_GAP} from "@shared/editor-marker";
import {writeClipboard, writeRichClipboard} from "@shared/clipboard";
import {showToast} from "@shared/toast";
import {PILL_ROW_CLASS} from "@shared/pill-row";
import {backdropColor, blend, contrastRatio, followPageTheme, isDark, type Rgb} from "@shared/backdrop";

export const NO_DATA_SHORT = "—";

export const INDICATOR_PILL_CLASS = "flora-indicator-pill";

// Two scripts can share a page: content-general owns the title pills, the
// search content script owns the per-result panels (on Europe PMC, Scopus,
// EBSCOhost, …). Each removes and re-badges only its own kind, or one script's
// SPA reset would wipe the other's work.
export type IndicatorScope = "pills" | "panels";

function indicatorSelector(scope: IndicatorScope): string {
    return scope === "panels"
        ? `.${INDICATOR_PILL_CLASS}[data-flora-panel]`
        : `.${INDICATOR_PILL_CLASS}:not([data-flora-panel])`;
}

export function removeIndicatorPills(root: ParentNode = document, scope: IndicatorScope = "pills"): void {
    for (const pill of root.querySelectorAll(indicatorSelector(scope))) pill.remove();
    for (const row of root.querySelectorAll(`.${PILL_ROW_CLASS}`)) {
        if (row.childElementCount === 0) row.remove();
    }
}

export const PAGE_PROVENANCE = "Found on this page";
export const SEARCH_PROVENANCE =
    "Matched by search — looked up by title, first author and year. Check it is the right paper.";

export const PUBPEER_HUB_SVG =
    `<svg width="11" height="15" viewBox="0 0 98.5 146.5" fill="none" stroke="currentColor" ` +
    `stroke-width="9" stroke-linecap="round" style="display:block;">` +
    `<circle cx="13.667" cy="34.833" r="10.167"/>` +
    `<circle cx="86.302" cy="80.344" r="10.167"/>` +
    `<circle cx="86.302" cy="12.741" r="10.167"/>` +
    `<circle cx="13.04" cy="133.811" r="10.166"/>` +
    `<line x1="13.04" y1="45" x2="13.04" y2="123.645"/>` +
    `<line x1="23.44" y1="32.04" x2="76.554" y2="15.626"/>` +
    `<line x1="86.303" y1="22.907" x2="86.303" y2="70.177"/>` +
    `<line x1="18.027" y1="124.955" x2="80.772" y2="21.267"/>` +
    `<line x1="76.136" y1="80.344" x2="45.023" y2="80.344"/></svg>`;

const PILL_LINK_SVG =
    `<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" ` +
    `stroke-width="1.6" stroke-linecap="round" style="display:block;">` +
    `<path d="M5 6.5a2.5 2.5 0 0 0 3.5.5l1.5-1.5a2.5 2.5 0 0 0-3.5-3.5L5.5 3"/>` +
    `<path d="M7 5.5a2.5 2.5 0 0 0-3.5-.5L2 6.5a2.5 2.5 0 0 0 3.5 3.5L6.5 9"/></svg>`;

export const PILL_REPEAT_SVG =
    `<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" ` +
    `stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" style="display:block;">` +
    `<path d="M2 4h7.5a.5.5 0 0 1 .5.5v2"/><path d="M8 2l2 2-2 2"/>` +
    `<path d="M10 8H2.5a.5.5 0 0 1-.5-.5V5"/><path d="M4 6l-2 2 2 2"/></svg>`;

const PILL_ALERT_SVG =
    `<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" ` +
    `stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" style="display:block;">` +
    `<path d="M6 1.6 11.2 10.6H0.8z"/><path d="M6 5v2.3"/><path d="M6 9.1h0.01"/></svg>`;

// Link/chain glyph for the popover's DOI row — same Octicons family as the
// copy/open/check icons used elsewhere in the popover.
export const DOI_LINK_SVG =
    `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" style="display:block;">` +
    `<path d="M7.775 3.275a.75.75 0 0 0 1.06 1.06l1.25-1.25a2 2 0 1 1 2.83 2.83l-2.5 2.5a2 2 0 0 1-2.83 0 ` +
    `.75.75 0 0 0-1.06 1.06 3.5 3.5 0 0 0 4.95 0l2.5-2.5a3.5 3.5 0 0 0-4.95-4.95l-1.25 1.25Zm-4.69 9.64a2 2 0 0 1 0-2.83l2.5-2.5a2 2 0 0 1 2.83 0 ` +
    `.75.75 0 0 0 1.06-1.06 3.5 3.5 0 0 0-4.95 0l-2.5 2.5a3.5 3.5 0 0 0 4.95 4.95l1.25-1.25a.75.75 0 0 0-1.06-1.06l-1.25 1.25a2 2 0 0 1-2.83 0Z">` +
    `</path></svg>`;

// Quotation-mark glyph for the DOI row's "copy this reference" action.
const QUOTE_SVG =
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="display:block;">` +
    `<path d="M6 17h3l2-4V7H5v6h3zm8 0h3l2-4V7h-6v6h3z"/></svg>`;

const CLIPBOARD_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" style="display:block;"><path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"></path><path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"></path></svg>`;
const CHECK_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" style="display:block;"><path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.75.75 0 0 1 1.06-1.06L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"></path></svg>`;

const ICON_BTN_STYLE = `
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: content-box;
    width: 14px !important;
    height: 14px !important;
    min-width: 0 !important;
    max-width: 14px !important;
    padding: 0 !important;
    margin: 0;
    border: none !important;
    background: transparent !important;
    cursor: pointer;
    color: #656d76;
    transition: color 0.15s ease;
    line-height: 0;
    font-size: 0;
    text-decoration: none;
    flex: 0 0 auto;
  `;

// Shared by the indicator pill and the retraction/concern notice pill so the
// two align with each other wherever they land beside the same citation.
//
// Two things keep the pill centred on the text it annotates, at any size:
//
// `line-height: 0` — the wrapper is an inline-block, so without it the
// wrapper's strut inherits the host's line-height and the box grows taller
// than the pill drawn inside it (38px of box around a 22px pill in a heading
// with `line-height: 1.55`). `vertical-align` then centres that inflated box
// while the visible pill hangs low inside it, by an amount that follows the
// host's line-height rather than anything we control.
//
// `top: -0.1em` — `vertical-align: middle` centres on the parent's x-height
// (0.52em in a typical sans) rather than its cap height (0.71em), leaving the
// pill low by half the difference. In `em` so it tracks the host's font size.
// `top` and not `transform`: a transform would make this wrapper the
// containing block for the position:fixed popover, throwing its viewport
// coordinates far off.
export const PILL_WRAPPER_STYLE =
    "position: relative; display: inline-block; vertical-align: middle;"
    + " line-height: 0 !important; top: -0.1em;"
    + " margin-left: 0 !important; margin-right: 0 !important;"
    + " margin-inline-start: 6px !important;";

const BOX_SIDES = ["top", "right", "bottom", "left"] as const;

const INHERITED_TEXT_RESETS = [
    ["text-indent", "0"],
    ["text-transform", "none"],
    ["letter-spacing", "normal"],
    ["word-spacing", "normal"],
    ["font-variant", "normal"],
    ["text-shadow", "none"],
] as const;

function resetInheritedText<T extends Element>(root: T): T {
    const style = (root as Partial<ElementCSSInlineStyle>).style;
    if (!style) return root;
    for (const [prop, value] of INHERITED_TEXT_RESETS) {
        if (!style.getPropertyValue(prop)) style.setProperty(prop, value, "important");
    }
    return root;
}

function shieldFromPageCss<T extends Element>(root: T): T {
    const nodes = [root, ...root.querySelectorAll("*")] as Iterable<Partial<ElementCSSInlineStyle>>;
    for (const node of nodes) {
        const style = node.style;
        if (!style) continue;
        for (const side of BOX_SIDES) {
            for (const prop of [`padding-${side}`, `margin-${side}`, `border-${side}-width`]) {
                if (!style.getPropertyValue(prop)) style.setProperty(prop, "0", "important");
            }
        }
    }
    return resetInheritedText(pinSvgs(root));
}

const SEGMENT_ATTR = "data-flora-segment";
const SEGMENT_LABEL_ATTR = "data-flora-segment-label";
const SEGMENT_COUNT_ATTR = "data-flora-segment-count";
const MARKER_ATTR = "data-flora-compact-marker";
const MARKER_EXPANDED_ATTR = "data-flora-marker-expanded";
const SEGMENT_PRESENT_ATTR = "data-flora-present";
const SEGMENT_PENDING_ATTR = "data-flora-pending";
const SEGMENT_DIVIDER_ATTR = "data-flora-segment-divider";
const SEGMENT_STRIP_ATTR = "data-flora-segments";
const SEGMENT_ACCENT_ATTR = "data-flora-accent";
const MORE_SEGMENT_ATTR = "data-flora-more-segment";
const MORE_FG_VAR = "--flora-more-fg";
const MORE_BG_VAR = "--flora-more-bg";
const MORE_FAINT = "#f9f0f4";
const DARK_MORE_BG = "rgba(255,255,255,0.14)";

const TOP_LAYER = typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;

function enterTopLayer(popover: HTMLElement): void {
    if (!TOP_LAYER || !popover.isConnected || popover.matches(":popover-open")) return;
    try { (popover as HTMLElement & {showPopover(): void}).showPopover(); }
    catch { /* Already open, or detached mid-hover. */ }
}

function leaveTopLayer(popover: HTMLElement): void {
    if (!TOP_LAYER || !popover.matches(":popover-open")) return;
    try { (popover as HTMLElement & {hidePopover(): void}).hidePopover(); }
    catch { /* Already closed. */ }
}

const NOTICE_COLOR = "#a72f2f";
const NOTICE_SEGMENT_ATTR = "data-flora-notice-segment";
const RR_ROW_ATTR = "data-flora-rr-row";
const MARKER_RESTING_SHADOW = "0 1px 2px rgba(27,31,36,0.12)";

const DARK_ATTR = "data-flora-dark";
const DARK_BORDER = "rgba(255,255,255,0.22)";
const DARK_BORDER_HOVER = "rgba(255,255,255,0.4)";
const DARK_ABSENT_ALPHA = 0.6;
const DARK_ABSENT_TEXT = `rgba(255,255,255,${DARK_ABSENT_ALPHA})`;
const DARK_ABSENT_STRIKE = "rgba(255,255,255,0.35)";
const DARK_FILL: Rgb = [28, 28, 31];
const LIGHT_FILL = "#ffffff";
const WHITE: Rgb = [255, 255, 255];
const MIN_TEXT_CONTRAST = 4.5;
const ABSENT_TEXT_VAR = "--flora-absent";
const ABSENT_STRIKE_VAR = "--flora-absent-strike";

interface PillTheme {
    dark: boolean;
    fill: string;
}

function themeFor(backdrop: Rgb): PillTheme {
    if (!isDark(backdrop)) return {dark: false, fill: LIGHT_FILL};
    const seeThrough = contrastRatio(blend(WHITE, DARK_ABSENT_ALPHA, backdrop), backdrop) >= MIN_TEXT_CONTRAST;
    return {dark: true, fill: seeThrough ? "transparent" : `rgb(${DARK_FILL.join(",")})`};
}

const FILL_ALPHA = "c7";
const FILL_HOVER_ALPHA = "e6";
const BORDER_ALPHA = "4d";
const ABSENT_ALPHA = "80";
const ABSENT_HOVER_ALPHA = "14";

function makeDivider(): HTMLElement {
    const d = document.createElement("span");
    d.setAttribute(SEGMENT_DIVIDER_ATTR, "");
    d.style.cssText = "width:1px;align-self:stretch;background:rgba(255,255,255,0.22);flex-shrink:0;margin:4px 0;";
    return shieldFromPageCss(d);
}

interface SegmentSpec {
    attr: string;
    iconHtml: string;
    label: string;
    title: string;
    exists: boolean;
    /** Still being checked: drawn faded and pulsing instead of struck through. */
    pending?: boolean;
    count?: number | string;
    fill?: string;
    decoration?: string;
}

function buildSegment(spec: SegmentSpec, color: string): HTMLElement {
    const rest = spec.exists ? spec.fill ?? `${color}${FILL_ALPHA}` : "transparent";
    const hover = spec.exists
        ? spec.fill ?? `${color}${FILL_HOVER_ALPHA}`
        : `${color}${ABSENT_HOVER_ALPHA}`;
    const decoration = spec.decoration
        ?? (spec.exists || spec.pending ? "text-decoration:none;" : `text-decoration:line-through;text-decoration-color:var(${ABSENT_STRIKE_VAR}, ${color}${ABSENT_ALPHA});`);

    const el = document.createElement("span");
    el.setAttribute(spec.attr, "");
    el.setAttribute(SEGMENT_ATTR, "");
    if (spec.exists) el.setAttribute(SEGMENT_PRESENT_ATTR, "");
    if (spec.pending) el.setAttribute(SEGMENT_PENDING_ATTR, "");
    el.title = spec.title;
    el.style.cssText = `
    display:inline-flex;align-items:center;gap:5px;flex-shrink:0;
    padding:3px 9px;white-space:nowrap;line-height:1;
    color:${spec.exists ? "#fff" : `var(${ABSENT_TEXT_VAR}, ${color}${ABSENT_ALPHA})`};
    background:${rest};
    ${decoration}
    transition:background 0.15s ease;
  `;
    el.addEventListener("mouseenter", () => { el.style.background = hover; });
    el.addEventListener("mouseleave", () => { el.style.background = rest; });

    const icon = document.createElement("span");
    icon.style.cssText = `display:inline-flex;align-items:center;line-height:0;opacity:${spec.exists ? "1" : "0.6"};`
        + (spec.pending ? "animation:flora-segment-pending 1.2s ease-in-out infinite;" : "");
    icon.innerHTML = spec.iconHtml;
    el.appendChild(icon);

    const label = document.createElement("span");
    label.setAttribute(SEGMENT_LABEL_ATTR, "");
    label.textContent = spec.label;
    label.style.cssText = "font-size:10.5px;font-weight:600;letter-spacing:0.02em;line-height:1;text-box:trim-both cap alphabetic;";
    el.appendChild(label);

    if (spec.exists && spec.count !== undefined) {
        const count = document.createElement("span");
        count.setAttribute(SEGMENT_COUNT_ATTR, "");
        count.textContent = `${spec.count}`;
        count.style.cssText =
            "font-size:9px;font-weight:700;line-height:1;padding:2px 3px;border-radius:3px;"
            + "background:rgba(255,255,255,0.18);font-variant-numeric:tabular-nums;";
        el.appendChild(count);
    }
    return shieldFromPageCss(el);
}

function refreshSegmentStrip(strip: HTMLElement): void {
    for (const divider of strip.querySelectorAll(`[${SEGMENT_DIVIDER_ATTR}]`)) divider.remove();

    const segments = [...strip.querySelectorAll<HTMLElement>(`[${SEGMENT_ATTR}]`)];
    segments.forEach((seg, i) => {
        const present = seg.hasAttribute(SEGMENT_PRESENT_ATTR);
        const prev = i > 0 ? segments[i - 1].hasAttribute(SEGMENT_PRESENT_ATTR) : null;
        const next = i < segments.length - 1 ? segments[i + 1].hasAttribute(SEGMENT_PRESENT_ATTR) : null;

        const start = i === 0 ? "9999px" : seg.hasAttribute(MORE_SEGMENT_ATTR) || present && prev === false ? "4px" : "0";
        const end = i === segments.length - 1 ? "9999px" : present && next === false ? "4px" : "0";
        seg.style.setProperty("border-start-start-radius", start);
        seg.style.setProperty("border-end-start-radius", start);
        seg.style.setProperty("border-start-end-radius", end);
        seg.style.setProperty("border-end-end-radius", end);

        const gap = prev === null ? "0" : seg.hasAttribute(MORE_SEGMENT_ATTR) || prev !== present ? "3px" : present ? "0" : "2px";
        seg.style.setProperty("margin-inline-start", gap, "important");

        if (present && prev) strip.insertBefore(makeDivider(), seg);
    });
    if (strip.hasAttribute(MARKER_ATTR)) applyMarkerScale(strip);
}

const LABEL_EXTRA_WIDTH = 11;
const FALLBACK_LABEL_WIDTH = 96;

function markerLabelBudget(strip: HTMLElement): number {
    const rect = strip.getBoundingClientRect();
    if (!rect.width) return Number.POSITIVE_INFINITY;
    return window.innerWidth - MARKER_EDGE_GAP - rect.right;
}

function applyMarkerScale(strip: HTMLElement): void {
    const accent = strip.getAttribute(SEGMENT_ACCENT_ATTR) ?? "#853953";
    let budget = strip.hasAttribute(MARKER_EXPANDED_ATTR)
        ? Number(strip.dataset.floraMarkerBudget ?? Number.POSITIVE_INFINITY)
        : 0;
    for (const segment of strip.querySelectorAll<HTMLElement>(`[${SEGMENT_ATTR}]`)) {
        const label = segment.querySelector<HTMLElement>(`[${SEGMENT_LABEL_ATTR}]`);
        const natural = label ? label.scrollWidth || FALLBACK_LABEL_WIDTH : 0;
        const show = !!label && natural + LABEL_EXTRA_WIDTH <= budget;
        if (show) budget -= natural + LABEL_EXTRA_WIDTH;
        segment.style.setProperty("padding", show ? "3px 8px" : "3px 6px", "important");
        segment.style.setProperty("gap", show ? "5px" : "0", "important");
        const struck = show && !segment.hasAttribute(SEGMENT_PRESENT_ATTR) && !segment.hasAttribute(SEGMENT_PENDING_ATTR);
        segment.style.setProperty("text-decoration", struck ? "line-through" : "none", "important");
        segment.style.setProperty("text-decoration-color", `${accent}${ABSENT_ALPHA}`, "important");
        segment.querySelector<HTMLElement>(`[${SEGMENT_COUNT_ATTR}]`)
            ?.style.setProperty("margin-inline-start", show ? "0px" : "5px", "important");
        if (!label) continue;
        label.style.setProperty("display", "inline-block");
        label.style.setProperty("overflow", "hidden");
        label.style.setProperty("white-space", "nowrap");
        label.style.setProperty("max-width", show ? `${natural}px` : "0px");
        label.style.setProperty("opacity", show ? "1" : "0");
        label.style.setProperty("transition", "max-width 0.18s ease, opacity 0.18s ease");
    }
}

function buildMoreSegment(findings: readonly string[], color: string): HTMLElement {
    const el = document.createElement("span");
    el.setAttribute(SEGMENT_ATTR, "");
    el.setAttribute(MORE_SEGMENT_ATTR, "");
    el.setAttribute("aria-hidden", "true");
    el.title = moreFindingsPhrase(findings);
    el.textContent = `+${findings.length}`;
    el.style.cssText = `
    display:inline-flex;align-items:center;flex-shrink:0;
    padding:3px 8px;white-space:nowrap;line-height:1;
    font-size:10.5px;font-weight:700;letter-spacing:0.02em;font-variant-numeric:tabular-nums;
    color:var(${MORE_FG_VAR}, ${color});
    background:var(${MORE_BG_VAR}, ${MORE_FAINT});
    text-decoration:none;
  `;
    return shieldFromPageCss(el);
}

function moreFindingsPhrase(findings: readonly string[]): string {
    const n = findings.length;
    return `${n} more ${n === 1 ? "finding" : "findings"} in details: ${findings.join(", ")}`;
}

function popoverOnlyFindings(lookups: IndicatorLookups): string[] {
    const found: string[] = [];
    const {reviews, registeredReport} = lookups;
    if (typeof reviews === "object" && !reviews.disabled && reviews.reviews.length > 0) found.push("peer reviews");
    if (registeredReport && typeof registeredReport === "object") found.push("Registered Report");
    return found;
}

function buildDoiSegment(isAugmented: boolean, provenanceLabel?: string, color = "#853953", stackPosition?: string): HTMLElement {
    return buildSegment({
        attr: "data-flora-doi-segment",
        iconHtml: PILL_LINK_SVG,
        label: "DOI",
        title: provenanceLabel ?? (isAugmented ? SEARCH_PROVENANCE : PAGE_PROVENANCE),
        exists: true,
        count: stackPosition,
        decoration: isAugmented
            ? "text-decoration:underline dotted;text-underline-offset:2px;text-decoration-thickness:1px;"
            : undefined,
    }, color);
}

function hiddenOaPart(attr: string): HTMLElement {
    const el = document.createElement("span");
    el.setAttribute(attr, "");
    el.style.display = "none";
    return el;
}

const onThisPage = (state: OaState): boolean => typeof state === "object" && !!state?.onThisPage;

function buildOaSegment(state: OaState, color = "#853953"): HTMLElement {
    const available = typeof state === "object" && !!state?.isOa && !onThisPage(state);
    return buildSegment({
        attr: "data-flora-oa-segment",
        iconHtml: OA_UNLOCK_SVG.replace('width="12" height="12"', 'width="11" height="11"'),
        label: "OA",
        title: state === "pending" ? "Checking for an open-access version…"
            : onThisPage(state) ? "Open Access — no other open-access version" : `Open Access — ${oaSubtitle(state, available)}`,
        exists: available,
        pending: state === "pending",
    }, color);
}

/** Whether a PubPeer lookup landed, is still running, or was cancelled. */
type PubPeerAnswered = boolean | "pending" | "cancelled";

function buildPubPeerSegment(
    feedback: PubPeerFeedback | null,
    answered: PubPeerAnswered = "pending",
    color = "#853953"
): HTMLElement {
    const available = !!feedback && feedback.total_comments > 0;
    const title = answered === "pending" ? "Checking PubPeer…" : answered === "cancelled" ? "PubPeer not checked" : available && feedback
        ? `${feedback.total_comments} ${feedback.total_comments === 1 ? "comment" : "comments"} on PubPeer`
        : answered ? "No PubPeer discussion found" : "PubPeer status unavailable";
    return buildSegment({
        attr: "data-flora-pubpeer-segment",
        iconHtml: PUBPEER_HUB_SVG.replace('width="11" height="15"', 'width="8" height="11"'),
        label: "PubPeer",
        title,
        exists: available,
        pending: answered === "pending",
        count: available && feedback ? feedback.total_comments : undefined,
    }, color);
}

interface BadgeSignal {
    available: boolean;
    href?: string;
    segmentLabel: string;
    segmentIcon: string;
    segmentCount?: number;
    segmentFill?: string;
    accent: string;      // popover row icon/action colour
    rowTitle: string;    // popover row heading
    rowSubtitle: string; // popover row status line
    rowSubtitleShort: string; // same status, trimmed to sit beside the heading
    actionLabel?: string;
}

function resolveNoticeSignal(retraction: RetractionResponse): BadgeSignal {
    const presentation = noticePresentation(retraction.kind);
    return {
        available: true,
        href: `https://doi.org/${retraction.doi}`,
        segmentLabel: presentation.label,
        segmentIcon: PILL_ALERT_SVG,
        segmentFill: presentation.pillText,
        accent: presentation.pillStroke,
        rowTitle: retraction.kind === "concern" ? "Expression of concern" : presentation.label,
        rowSubtitle: presentation.bannerCopy,
        rowSubtitleShort: "",
        actionLabel: "View notice",
    };
}

// Replications take priority over reproductions when a DOI has both — the
// badge shows one count/label, not two, to keep the pill's shape stable.
function resolveBadgeSignal(
    doi: DoiString,
    replicationsCount: number | null | undefined,
    reproductionsCount: number | null | undefined
): BadgeSignal {
    if (replicationsCount && replicationsCount > 0) {
        return {
            available: true,
            href: atlasDoiUrl([doi]),
            segmentLabel: "Reps",
            segmentIcon: PILL_REPEAT_SVG,
            segmentCount: replicationsCount,
            accent: "#0369a1",
            rowTitle: "Replications",
            rowSubtitle: `${replicationsCount} replication${replicationsCount === 1 ? "" : "s"} recorded`,
            rowSubtitleShort: `${replicationsCount}`,
            actionLabel: "View in Atlas",
        };
    }
    if (reproductionsCount && reproductionsCount > 0) {
        return {
            available: true,
            href: atlasDoiUrl([doi]),
            segmentLabel: "Reps",
            segmentIcon: PILL_REPEAT_SVG,
            segmentCount: reproductionsCount,
            accent: "#6d28d9",
            rowTitle: "Reproductions",
            rowSubtitle: `${reproductionsCount} reproduction${reproductionsCount === 1 ? "" : "s"} recorded`,
            rowSubtitleShort: `${reproductionsCount}`,
            actionLabel: "View in Atlas",
        };
    }
    return {
        available: false,
        segmentLabel: "Reps",
        segmentIcon: PILL_REPEAT_SVG,
        accent: "#8b949e",
        rowTitle: "Replication / Reproduction data",
        rowSubtitle: "No replication or reproduction data found",
        rowSubtitleShort: NO_DATA_SHORT,
    };
}

function buildBadgeSegment(
    signal: BadgeSignal,
    color = "#853953",
    attr = "data-flora-badge-segment"
): HTMLElement {
    return buildSegment({
        attr,
        iconHtml: signal.segmentIcon,
        label: signal.segmentLabel,
        title: signal.available ? `${signal.rowTitle} — ${signal.rowSubtitle}` : signal.rowSubtitle,
        exists: signal.available,
        count: signal.segmentCount,
        fill: signal.segmentFill,
    }, color);
}

function badgeFaceKey(signal: BadgeSignal, retraction: RetractionResponse | null): string {
    return `${signal.available}|${signal.segmentCount ?? ""}|${signal.accent}|${signal.rowSubtitle}|${retraction?.kind ?? ""}:${retraction?.doi ?? ""}`;
}

function buildNoticeSegment(retraction: RetractionResponse, color = "#853953"): HTMLElement {
    const signal = resolveNoticeSignal(retraction);
    const segment = buildBadgeSegment(signal, color, NOTICE_SEGMENT_ATTR);
    segment.style.setProperty("box-shadow", `inset 0 0 0 1px ${signal.accent}`);
    return segment;
}

// ──────────────────────────────────────────────
// Popover rows — the actual interactive surface for every segment.
// ──────────────────────────────────────────────

const ROW_LABEL_WRAP = "display:flex;flex-direction:column;flex:1;min-width:0;gap:1px;";
// Compact rows put the status beside the heading instead of under it, halving
// the row count's contribution to the panel's height.
const ROW_LABEL_WRAP_COMPACT = "display:flex;align-items:baseline;flex:1;min-width:0;gap:5px;";
const ROW_TITLE_STYLE = "font-size:11.5px;font-weight:600;color:#1f2328;line-height:1.3;";
const ROW_TITLE_STYLE_COMPACT = "font-size:11px;font-weight:600;color:#1f2328;line-height:1.25;";

function rowIconWrapStyle(color: string, available: boolean, compact = false): string {
    const size = compact ? 12 : 16;
    return `display:inline-flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;flex-shrink:0;color:${color};opacity:${available ? "1" : "0.4"};`;
}

function rowSubStyle(compact = false): string {
    return `font-size:${compact ? "10px" : "10.5px"};color:#57606a;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;
}

function rowActionStyle(color: string, compact = false): string {
    return `font-size:${compact ? "10px" : "10.5px"};font-weight:600;color:${color};flex-shrink:0;white-space:nowrap;`;
}

/** Build one interactive popover row. `href` present → clickable <a>; absent → inert <div>. */
export function buildRow(opts: {
    iconHtml: string;
    accent: string;
    available: boolean;
    title: string;
    subtitle: string;
    /** Status text for compact rows, where the full sentence has no room. */
    subtitleShort?: string;
    href?: string;
    onAction?: () => void;
    actionLabel?: string;
    /** Action text for compact rows; falls back to a bare arrow. */
    actionLabelShort?: string;
    attr: string;
    compact?: boolean;
}): HTMLElement {
    const useLink = opts.available && !!opts.href;
    const row = document.createElement(useLink ? "a" : "div") as HTMLElement;
    row.setAttribute(opts.attr, "");
    row.style.cssText = `display:flex;align-items:center;gap:${opts.compact ? "5px" : "8px"};padding:${opts.compact ? "1px 3px" : "5px 4px"};border-radius:6px;text-decoration:none;${useLink ? "cursor:pointer;" : "cursor:default;"}`;
    if (useLink && row instanceof HTMLAnchorElement && opts.href) {
        row.href = opts.href;
        row.target = "_blank";
        row.rel = "noopener noreferrer";
        row.addEventListener("click", (e) => e.stopPropagation());
        row.addEventListener("mouseenter", () => { row.style.background = "#f6f8fa"; });
        row.addEventListener("mouseleave", () => { row.style.background = "transparent"; });
    }
    const subtitle = opts.compact ? opts.subtitleShort ?? opts.subtitle : opts.subtitle;
    const action = opts.compact
        ? opts.actionLabelShort ?? "↗"
        : `${opts.actionLabel ?? "View"} ↗`;
    row.innerHTML = `
    <span style="${rowIconWrapStyle(opts.accent, opts.available, opts.compact)}">${opts.iconHtml}</span>
    <span style="${opts.compact ? ROW_LABEL_WRAP_COMPACT : ROW_LABEL_WRAP}">
      <span style="${opts.compact ? ROW_TITLE_STYLE_COMPACT : ROW_TITLE_STYLE}">${opts.title}</span>
      <span data-flora-row-sub style="${rowSubStyle(opts.compact)}">${subtitle}</span>
    </span>
    ${useLink ? `<span style="${rowActionStyle(opts.accent, opts.compact)}">${action}</span>` : ""}
  `;
    if (!useLink && opts.onAction) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = opts.actionLabel ?? "Settings";
        button.style.cssText =
            `all:unset;cursor:pointer;${rowActionStyle(opts.accent, opts.compact)}`;
        button.addEventListener("click", (e) => {
            e.stopPropagation();
            opts.onAction?.();
        });
        row.appendChild(button);
        row.style.cursor = "default";
    }
    return row;
}

/** Keep keyboard position when an async provider row replaces its focused control. */
function replaceIndicatorRow(previous: HTMLElement, next: HTMLElement): void {
    const focused = previous.contains((previous.getRootNode() as Document | ShadowRoot).activeElement);
    previous.replaceWith(next);
    if (focused) {
        const target = next.matches("a,button") ? next : next.querySelector<HTMLElement>("a,button") ?? next;
        if (target === next && !next.matches("a,button")) next.tabIndex = -1;
        target.focus({preventScroll: true});
    }
}

async function hasContactEmail(): Promise<boolean> {
    try {
        return (await getSettings()).email.trim().length > 0;
    } catch {
        return true;
    }
}

function openFloraOptions(): void {
    try {
        chrome.runtime.sendMessage({type: "FLORA_OPEN_OPTIONS"}).catch(() => {});
    } catch (err) {
        debugWarn("Pill: could not open the options page —", err);
    }
}

const DOT_ICON = (color: string) => `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};"></span>`;

/** Every free copy on offer, falling back to the single URL older caches stored. */
function oaLocations(oa: OpenAccessStatus | null): OpenAccessLocation[] {
    if (!oa?.isOa) return [];
    if (oa.locations?.length) return oa.locations.filter((loc) => webUrl(loc.url));
    const url = webUrl(oa.url);
    return url ? [{url, label: "Open-access version", version: null, isPdf: false}] : [];
}

/** One free copy, as a line in the chooser under the Open Access row. */
function buildOaChoice(loc: OpenAccessLocation, compact: boolean): HTMLElement {
    const item = document.createElement("a");
    item.href = loc.url;
    item.target = "_blank";
    item.rel = "noopener noreferrer";
    item.style.cssText = `display:flex;align-items:baseline;gap:6px;padding:${compact ? "1px 4px" : "3px 4px"};border-radius:5px;text-decoration:none;font-size:${compact ? "10px" : "10.5px"};line-height:1.4;`;
    item.addEventListener("click", (e) => e.stopPropagation());
    item.addEventListener("mouseenter", () => { item.style.background = "#f6f8fa"; });
    item.addEventListener("mouseleave", () => { item.style.background = "transparent"; });

    const label = document.createElement("span");
    label.textContent = loc.label;
    label.style.cssText = "flex:1;min-width:0;color:#1f2328;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";

    const meta = document.createElement("span");
    meta.textContent = [loc.isPdf ? "PDF" : null, loc.version].filter(Boolean).join(" · ");
    meta.style.cssText = "flex-shrink:0;color:#57606a;";

    item.appendChild(label);
    if (meta.textContent) item.appendChild(meta);
    return item;
}

/** "cancelled": the reader stopped the pass before the lookup landed. */
type OaState = OpenAccessStatus | null | "pending" | "no-email" | "cancelled";

function oaSubtitle(state: OaState, available: boolean): string {
    if (state === "pending") return "Checking…";
    if (state === "cancelled") return "Not checked";
    if (state === "no-email") return "Add your email in Settings to check open access";
    if (state === null) return "Unavailable";
    if (state.notIndexed) return "Not indexed by Unpaywall";
    return available ? "Free full text available" : "Not confirmed open access";
}

function buildOaRow(state: OaState, compact = false, retry?: () => void): HTMLElement {
    if (onThisPage(state)) return hiddenOaPart("data-flora-oa-row");
    const oa = typeof state === "string" ? null : state;
    const available = !!oa?.isOa;
    const locations = oaLocations(oa);

    if (locations.length <= 1) {
        return buildRow({
            iconHtml: OA_UNLOCK_SVG,
            accent: "#853953",
            available: available && locations.length === 1,
            title: "Open Access",
            subtitle: oaSubtitle(state, available),
            onAction: state === "no-email" ? openFloraOptions : state === null || state === "cancelled" ? retry : undefined,
            subtitleShort: state === null ? "Unavailable" : state === "cancelled" ? "Not checked" : state === "pending" ? "…" : oa?.notIndexed ? "Not indexed" : available ? "Free" : NO_DATA_SHORT,
            href: locations[0]?.url,
            actionLabel: state === "no-email" ? "Settings" : state === null || state === "cancelled" ? "Retry" : "View PDF",
            attr: "data-flora-oa-row",
            compact,
        });
    }

    // Several free copies — publisher, preprint server, institutional
    // repository — differ in version and licence. The row still opens the
    // best-ranked one on a plain click, which is what a reader wants nearly
    // every time; the chevron beside it folds out the rest, for when that copy
    // turns out to be dead, gated, or the wrong version.
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-flora-oa-row", "");
    wrapper.style.cssText = "display:flex;flex-direction:column;";

    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;";

    const primary = buildRow({
        iconHtml: OA_UNLOCK_SVG,
        accent: "#853953",
        available: true,
        title: "Open Access",
        subtitle: `${locations.length} open-access versions`,
        subtitleShort: `${locations.length} versions`,
        href: locations[0].url,
        actionLabel: "View PDF",
        attr: "data-flora-oa-primary",
        compact,
    });
    primary.style.flex = "1";
    primary.style.minWidth = "0";
    header.appendChild(primary);

    // The toggle is a sibling of the link, not a child: a control nested inside
    // an <a> would navigate and expand on the same click.
    let open = false;

    const toggle = document.createElement("span");
    toggle.setAttribute("data-flora-oa-choices", "");
    toggle.setAttribute("role", "button");
    toggle.tabIndex = 0;
    toggle.title = `Choose from ${locations.length} open-access versions`;
    toggle.style.cssText =
        rowActionStyle("#853953", compact)
        + `cursor:pointer;user-select:none;border-radius:5px;padding:${compact ? "1px 4px" : "3px 5px"};`;

    const list = document.createElement("div");
    list.style.cssText = `display:none;flex-direction:column;padding:0 0 ${compact ? "2px" : "4px"} ${compact ? "19px" : "24px"};`;
    for (const loc of locations) list.appendChild(buildOaChoice(loc, compact));

    const setToggle = () => {
        toggle.textContent = open ? "▴" : "▾";
        toggle.setAttribute("aria-expanded", String(open));
    };
    setToggle();

    const flip = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        open = !open;
        list.style.display = open ? "flex" : "none";
        setToggle();
    };
    toggle.addEventListener("click", flip);
    toggle.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") flip(e);
    });
    toggle.addEventListener("mouseenter", () => { toggle.style.background = "#f6f8fa"; });
    toggle.addEventListener("mouseleave", () => { toggle.style.background = "transparent"; });

    header.appendChild(toggle);
    wrapper.appendChild(header);
    wrapper.appendChild(list);
    return wrapper;
}

/** "cancelled": the reader stopped the pass before the lookup landed. */
type PubPeerState = PubPeerFeedback | null | "pending" | "unavailable" | "cancelled";

function buildPubPeerRow(state: PubPeerState, compact = false, retry?: () => void): HTMLElement {
    const feedback = typeof state === "string" ? null : state;
    const available = !!feedback && feedback.total_comments > 0;
    const retryable = state === "unavailable" || state === "cancelled";
    const subtitle = state === "pending"
        ? "Checking…"
        : state === "cancelled" ? "Not checked" : state === "unavailable" ? "Unavailable" : available && feedback
            ? `${feedback.total_comments} ${feedback.total_comments === 1 ? "comment" : "comments"}`
            : "No discussion found";
    return buildRow({
        iconHtml: PUBPEER_HUB_SVG,
        accent: "#446058",
        available,
        title: "PubPeer",
        subtitle,
        subtitleShort: state === "pending" ? "…" : state === "cancelled" ? "Not checked" : state === "unavailable" ? "Unavailable" : available && feedback ? `${feedback.total_comments}` : NO_DATA_SHORT,
        href: feedback?.url,
        onAction: retryable ? retry : undefined,
        actionLabel: retryable ? "Retry" : "View thread",
        attr: "data-flora-pubpeer-row",
        compact,
    });
}

function buildNoticeRow(retraction: RetractionResponse, compact = false): HTMLElement {
    const signal = resolveNoticeSignal(retraction);
    return buildRow({
        iconHtml: DOT_ICON(signal.accent),
        accent: signal.accent,
        available: true,
        title: signal.rowTitle,
        subtitle: signal.rowSubtitle,
        subtitleShort: signal.rowSubtitleShort,
        href: signal.href,
        actionLabel: signal.actionLabel,
        attr: "data-flora-notice-row",
        compact,
    });
}

type RegisteredReportState = RegisteredReport | null | "pending" | "unavailable";

function buildRegisteredReportRow(state: RegisteredReportState, compact = false, retry?: () => void): HTMLElement {
    const report = typeof state === "string" ? null : state;
    const detail = report ? registeredReportDetail(report) : null;
    return buildRow({
        iconHtml: DOT_ICON(report ? RR_ACCENT : "#8b949e"),
        accent: RR_ACCENT,
        available: !!report,
        title: "Registered Report",
        subtitle: detail?.subtitle ?? (state === "pending" ? "Checking…" : state === "unavailable" ? "Unavailable" : "Not in the Registered Reports database"),
        subtitleShort: detail?.subtitleShort ?? (state === "pending" ? "…" : state === "unavailable" ? "Unavailable" : NO_DATA_SHORT),
        href: detail?.href,
        onAction: state === "unavailable" ? retry : undefined,
        actionLabel: detail?.actionLabel ?? (state === "unavailable" ? "Retry" : undefined),
        attr: RR_ROW_ATTR,
        compact,
    });
}

function buildBadgeRow(signal: BadgeSignal, compact = false): HTMLElement {
    return buildRow({
        iconHtml: DOT_ICON(signal.accent),
        accent: signal.accent,
        available: signal.available,
        title: signal.rowTitle,
        subtitle: signal.rowSubtitle,
        subtitleShort: signal.rowSubtitleShort,
        href: signal.href,
        actionLabel: signal.actionLabel,
        attr: "data-flora-badge-row",
        compact,
    });
}

export interface IndicatorPillOptions {
    /** Compact Word margin trigger; retains the same paper detail popup. */
    presentation?: "pill" | "marker";
    doi: DoiString;
    /** Pill background colour — default matches confident/direct DOI extraction. */
    color?: string;
    /** True when the DOI came from Crossref/OpenAlex augmentation rather than direct extraction. */
    isAugmented?: boolean;
    /** Overrides the provenance line under the DOI (default: page vs. title match). */
    provenanceLabel?: string;
    /**
     * Open Access lookup — resolves the padlock segment/row when it lands. A
     * function defers the request until the pill nears the viewport or opens.
     */
    oaStatus?: Promise<OpenAccessStatus | null> | (() => Promise<OpenAccessStatus | null>);
    /** Already-resolved retraction/concern notice for this DOI, if any. */
    retraction?: RetractionResponse | null;
    /** PubPeer answer the caller already has (null: no thread). Undefined makes the pill look it up. */
    pubpeer?: PubPeerFeedback | null;
    /** Already-known replication count for this DOI, if any (pass only when > 0). Takes priority over reproductionsCount. */
    replicationsCount?: number | null;
    /** Already-known reproduction count for this DOI, if any (pass only when > 0). Shown only when replicationsCount is absent. */
    reproductionsCount?: number | null;
}

/** The DOI row: the DOI itself and the copy/cite/open actions. */
function buildDoiRow(
    doi: string,
    color: string,
    isAugmented: boolean,
    compact = false,
    provenanceLabel?: string
): HTMLElement {
    const contentRow = document.createElement("div");
    contentRow.style.cssText = `display: flex; align-items: center; gap: ${compact ? "5px" : "8px"}; padding: ${compact ? "1px 3px" : "5px 4px"};`;

    const doiIcon = document.createElement("span");
    doiIcon.style.cssText = rowIconWrapStyle(color, true, compact);
    doiIcon.innerHTML = DOI_LINK_SVG;
    contentRow.appendChild(doiIcon);

    const doiText = document.createElement("span");
    doiText.setAttribute("data-flora-doi-text", "");
    doiText.textContent = doi;
    doiText.title = provenanceLabel ?? (isAugmented ? SEARCH_PROVENANCE : PAGE_PROVENANCE);
    doiText.style.cssText = `
    flex: 1;
    min-width: 0;
    color: #1f2328;
    font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
    font-size: ${compact ? "11px" : "11.5px"};
    ${compact ? "" : "font-weight: 600;"}
    letter-spacing: 0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  `;
    if (isAugmented) {
        doiText.style.textDecoration = "underline dotted";
        doiText.style.textUnderlineOffset = "2px";
    }

    const copyBtn = document.createElement("button");
    copyBtn.innerHTML = CLIPBOARD_SVG;
    copyBtn.title = "Copy DOI";
    copyBtn.style.cssText = ICON_BTN_STYLE;
    let copySuccess = false;
    copyBtn.addEventListener("mouseenter", () => {
        if (!copySuccess) copyBtn.style.color = color;
    });
    copyBtn.addEventListener("mouseleave", () => {
        if (!copySuccess) copyBtn.style.color = "#656d76";
    });
    copyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        copySuccess = true;
        setSvgIcon(copyBtn, CHECK_SVG);
        copyBtn.style.color = color;
        copyBtn.title = "Copied";
        const restoreIcon = (): void => {
            copySuccess = false;
            setSvgIcon(copyBtn, CLIPBOARD_SVG);
            copyBtn.style.color = copyBtn.matches(":hover") ? color : "#656d76";
            copyBtn.title = "Copy DOI";
        };
        void writeClipboard(doi).then((ok) => {
            if (ok) {
                showToast(`DOI copied — ${doi}`);
                setTimeout(restoreIcon, 1500);
            } else {
                // The optimistic check would otherwise confirm a copy that
                // never reached the clipboard.
                showToast("Couldn't copy the DOI", {tone: "error"});
                restoreIcon();
            }
        });
    });

    const externalLinkSvg = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" style="display:block;"><path d="M3.75 2h3.5a.75.75 0 0 1 0 1.5h-3.5a.25.25 0 0 0-.25.25v8.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-3.5a.75.75 0 0 1 1.5 0v3.5A1.75 1.75 0 0 1 12.25 14h-8.5A1.75 1.75 0 0 1 2 12.25v-8.5C2 2.784 2.784 2 3.75 2Zm6.854-1h4.146a.25.25 0 0 1 .25.25v4.146a.25.25 0 0 1-.427.177L13.03 4.03 9.28 7.78a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042l3.75-3.75-1.543-1.543A.25.25 0 0 1 10.604 1Z"></path></svg>`;

    const openLink = document.createElement("a");
    openLink.innerHTML = externalLinkSvg;
    openLink.href = `https://doi.org/${doi}`;
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
    openLink.title = "Open on doi.org";
    openLink.style.cssText = ICON_BTN_STYLE;
    openLink.addEventListener("mouseenter", () => {
        openLink.style.color = color;
    });
    openLink.addEventListener("mouseleave", () => {
        openLink.style.color = "#656d76";
    });
    openLink.addEventListener("click", (e) => {
        e.stopPropagation();
    });

    const actions = document.createElement("div");
    actions.style.cssText = `display: inline-flex; align-items: center; gap: ${compact ? "8px" : "10px"}; flex-shrink: 0;`;
    actions.appendChild(copyBtn);
    actions.appendChild(buildCiteButton(doi, color));
    actions.appendChild(openLink);

    contentRow.appendChild(doiText);
    contentRow.appendChild(actions);
    // The opened popover spells out what the dotted underline means; the
    // compact search panel keeps the underline alone.
    if (!isAugmented || compact) return contentRow;
    const wrap = document.createElement("div");
    wrap.setAttribute("data-flora-doi-provenance", "");
    const matched = document.createElement("div");
    matched.textContent = "Matched by title \u2014 check it is the right paper";
    matched.title = provenanceLabel ?? SEARCH_PROVENANCE;
    matched.style.cssText = `${rowSubStyle()}margin:-4px 0 3px 28px;`;
    wrap.appendChild(contentRow);
    wrap.appendChild(matched);
    return wrap;
}

/**
 * The cite action in the DOI row: copies this reference in the style chosen in
 * settings. Nothing is fetched until it is clicked, so a page of references
 * adds no requests unless a reader asks for one. The style is reported through
 * the button's tooltip — the row has no space for a status line — while the
 * fetch/copy outcome goes to a toast, which reaches a reader who has already
 * moved the pointer off the button.
 */
function buildCiteButton(doi: string, color: string): HTMLElement {
    const btn = document.createElement("button");
    btn.setAttribute("data-flora-citation-copy", "");
    btn.innerHTML = QUOTE_SVG;
    btn.style.cssText = ICON_BTN_STYLE;

    let idleTitle = "Copy citation";
    let flashing = false;
    let loadToken = 0;
    let titleTimer: ReturnType<typeof setTimeout> | null = null;

    const restore = (): void => {
        flashing = false;
        setSvgIcon(btn, QUOTE_SVG);
        btn.style.color = btn.matches(":hover") ? color : "#656d76";
        btn.title = idleTitle;
    };

    const setTitle = (text: string): void => {
        if (titleTimer) {
            clearTimeout(titleTimer);
            titleTimer = null;
        }
        btn.title = text;
    };

    const flash = (iconHtml: string, text: string): void => {
        flashing = true;
        setSvgIcon(btn, iconHtml);
        btn.style.color = color;
        setTitle(text);
        titleTimer = setTimeout(restore, 1500);
    };

    const showStyle = (format: CitationFormat): void => {
        idleTitle = format.verbatim
            ? `Copy this reference as ${format.label} — change the style in ORE's settings`
            : `Copy this reference in ${format.label}, formatting included — change the style in ORE's settings`;
        if (!flashing) btn.title = idleTitle;
    };

    void preferredCitationFormat().then(showStyle);

    btn.addEventListener("mouseenter", () => {
        if (!flashing) btn.style.color = color;
    });
    btn.addEventListener("mouseleave", () => {
        if (!flashing) btn.style.color = "#656d76";
    });

    // Re-read the preference on every copy: the reader may have changed it in
    // settings while this page stayed open.
    const copyCitation = async (): Promise<void> => {
        const token = ++loadToken;
        const format = await preferredCitationFormat();
        if (token !== loadToken) return;
        showStyle(format);
        setTitle("Fetching…");
        // The fetch is a network round trip — say so, rather than leaving the
        // reader wondering whether the click registered.
        showToast(`Fetching ${format.label} citation…`, {tone: "pending", duration: 0});
        const {citation, reachable} = await fetchCitationDetailed(doi, format.id);
        if (token !== loadToken) return;
        if (!citation) {
            flash(QUOTE_SVG, reachable ? "Citation unavailable" : "Couldn't reach Crossref");
            showToast(
                reachable
                    ? `No ${format.label} citation available for this DOI`
                    : "Couldn't reach Crossref — check your connection and try again",
                {tone: "error"}
            );
            return;
        }
        const copied = citation.html
            ? await writeRichClipboard(citation.html, citation.text)
            : await writeClipboard(citation.text);
        if (token !== loadToken) return;
        if (!copied) {
            flash(QUOTE_SVG, "Copy failed");
            showToast("Couldn't copy the citation", {tone: "error"});
            return;
        }
        flash(CHECK_SVG, "Copied");
        showToast(`${format.label} citation copied`);
    };

    btn.addEventListener("click", (e) => {
        e.stopPropagation();
        // The "fetching" toast stays up until it is replaced, so a rejection
        // anywhere in the chain (storage, settings) must still land on a
        // terminal toast rather than leave the spinner running forever.
        void copyCitation().catch(() => {
            flash(QUOTE_SVG, "Citation unavailable");
            showToast("Couldn't fetch the citation", {tone: "error"});
        });
    });

    return btn;
}

interface IndicatorLookups {
    oa: OaState;
    pubpeer: PubPeerState;
    pubpeerRetryAfterMs: number | null;
    reviews: ReviewState;
    registeredReport: RegisteredReportState;
    retryOa(): void;
    retryPubPeer(): void;
    retryReviews(): void;
    retryRegisteredReport(): void;
    startExtras(): void;
    /** Called after every change to either lookup. */
    subscribe(listener: () => void): void;
}

/**
 * Runs a DOI's Open Access and PubPeer lookups and holds their latest state, so
 * the pill face, a popover built later and the standalone panel all read the
 * same answers. A cancelled lookup settles to "Not checked", which offers a
 * Retry; nothing re-fetches it otherwise.
 */
function startIndicatorLookups(
    doi: DoiString,
    oaStatus: Promise<OpenAccessStatus | null> | undefined,
    knownPubPeer: PubPeerFeedback | null | undefined,
    anchor: Element,
): IndicatorLookups {
    const listeners: Array<() => void> = [];
    const changed = () => { for (const listener of listeners) listener(); };
    const epoch = outageEpoch();
    // The page notice's Retry may be pressed again while these are still running.
    const retryOaOnce = () => { if (lookups.oa !== "pending") lookups.retryOa(); };
    const retryPubPeerOnce = () => { if (lookups.pubpeer !== "pending") lookups.retryPubPeer(); };
    let extrasStarted = false;
    const lookups: IndicatorLookups = {
        oa: oaStatus ? "pending" : null,
        pubpeer: "pending",
        pubpeerRetryAfterMs: null,
        reviews: "pending",
        registeredReport: "pending",
        retryOa: () => {
            lookups.oa = "pending";
            changed();
            loadOa(fetchOpenAccess(doi));
        },
        retryPubPeer: () => {
            lookups.pubpeer = "pending";
            lookups.pubpeerRetryAfterMs = null;
            changed();
            void lookupPubPeerForDoi(doi).then((feedback) => {
                lookups.pubpeer = feedback;
                noteOutage(lookups, "pubpeer", null, epoch, anchor);
                changed();
            }).catch((error) => {
                lookups.pubpeer = isAbortError(error) ? "cancelled" : "unavailable";
                lookups.pubpeerRetryAfterMs = typeof error?.retryAfterMs === "number" ? error.retryAfterMs : null;
                if (lookups.pubpeer === "unavailable") noteOutage(lookups, "pubpeer", retryPubPeerOnce, epoch, anchor);
                changed();
            });
        },
        retryReviews: () => {
            lookups.reviews = "pending";
            changed();
            void lookupReviewsForDoi(doi).then((summary) => {
                lookups.reviews = summary;
                changed();
            }).catch((error) => {
                lookups.reviews = isAbortError(error) ? "cancelled" : "unavailable";
                changed();
            });
        },
        retryRegisteredReport: () => {
            lookups.registeredReport = "pending";
            changed();
            void lookupRegisteredReport(doi)
                .catch((): RegisteredReportState => "unavailable")
                .then((state) => {
                    lookups.registeredReport = state;
                    changed();
                });
        },
        startExtras: () => {
            if (extrasStarted) return;
            extrasStarted = true;
            lookups.retryReviews();
            lookups.retryRegisteredReport();
        },
        subscribe: (listener) => { listeners.push(listener); },
    };
    const loadOa = (request: Promise<OpenAccessStatus | null>): void => {
        void request.then(async (oa) => oa ?? (await hasContactEmail() ? null : "no-email" as const))
            .catch((err): OaState => isAbortError(err) ? "cancelled" : null)
            .then((state) => {
                lookups.oa = state;
                // null after the email check is a failed lookup, not "no open-access version".
                if (state !== "cancelled") noteOutage(lookups, "oa", state === null ? retryOaOnce : null, epoch, anchor);
                changed();
            });
    };
    if (oaStatus) loadOa(oaStatus);
    if (knownPubPeer === undefined) lookups.retryPubPeer();
    else lookups.pubpeer = knownPubPeer;
    return lookups;
}

function pubPeerAnswered(state: PubPeerState): PubPeerAnswered {
    return state === "pending" || state === "cancelled" ? state : typeof state !== "string";
}

interface IndicatorRowsOptions {
    doi: DoiString;
    color: string;
    isAugmented: boolean;
    provenanceLabel?: string;
    lookups: IndicatorLookups;
    retraction: RetractionResponse | null;
    replicationsCount: number | null;
    reproductionsCount: number | null;
    /** Single-line rows and tighter metrics, for the always-visible panel. */
    compact?: boolean;
}

/**
 * The row stack shared by the pill's popover and the standalone panel: DOI,
 * Open Access, PubPeer, replication/retraction. The OA and PubPeer rows show
 * the lookups' current state and swap themselves in as it changes; the DOI
 * row's cite action fetches nothing until a reader clicks it.
 */
function buildIndicatorRows(opts: IndicatorRowsOptions): HTMLElement {
    const compact = opts.compact ?? false;
    const {lookups} = opts;
    const rows = document.createElement("div");
    rows.style.cssText = `display:flex;flex-direction:column;gap:${compact ? "0" : "2px"};`;

    rows.appendChild(buildDoiRow(opts.doi, opts.color, opts.isAugmented, compact, opts.provenanceLabel));

    const sectionDivider = document.createElement("div");
    sectionDivider.style.cssText = `height:1px;background:#eaeef2;margin:${compact ? "2px 0" : "0 0 2px"};`;
    rows.appendChild(sectionDivider);

    const buildPubPeer = (): HTMLElement => {
        const row = buildPubPeerRow(lookups.pubpeer, compact, lookups.pubpeer === "pending" ? undefined : lookups.retryPubPeer);
        const subtitle = row.querySelector("[data-flora-row-sub]");
        if (subtitle && lookups.pubpeerRetryAfterMs !== null) {
            subtitle.textContent = compact ? "Rate limited" : `Rate limited — try again in ${Math.ceil(lookups.pubpeerRetryAfterMs / 1000)} seconds`;
        }
        return row;
    };
    let oaRow = buildOaRow(lookups.oa, compact, lookups.retryOa);
    let pubpeerRow = buildPubPeer();
    let shownOa = lookups.oa;
    let shownPubPeer = lookups.pubpeer;
    let shownRetryAfterMs = lookups.pubpeerRetryAfterMs;
    lookups.startExtras();
    const buildReviews = (): HTMLElement =>
        buildReviewRow(lookups.reviews, opts.doi, compact, lookups.reviews === "pending" ? undefined : lookups.retryReviews);
    let reviewsRow = buildReviews();
    let shownReviews = lookups.reviews;
    rows.appendChild(oaRow);
    rows.appendChild(pubpeerRow);
    rows.appendChild(reviewsRow);
    lookups.subscribe(() => {
        if (lookups.oa !== shownOa) {
            shownOa = lookups.oa;
            const next = shieldFromPageCss(buildOaRow(lookups.oa, compact, lookups.retryOa));
            replaceIndicatorRow(oaRow, next);
            oaRow = next;
        }
        if (lookups.pubpeer !== shownPubPeer || lookups.pubpeerRetryAfterMs !== shownRetryAfterMs) {
            shownPubPeer = lookups.pubpeer;
            shownRetryAfterMs = lookups.pubpeerRetryAfterMs;
            const next = shieldFromPageCss(buildPubPeer());
            replaceIndicatorRow(pubpeerRow, next);
            pubpeerRow = next;
        }
        if (lookups.reviews !== shownReviews) {
            shownReviews = lookups.reviews;
            const next = shieldFromPageCss(buildReviews());
            replaceIndicatorRow(reviewsRow, next);
            reviewsRow = next;
        }
    });

    rows.appendChild(buildBadgeRow(resolveBadgeSignal(
        opts.doi, opts.replicationsCount, opts.reproductionsCount
    ), compact));

    const buildRegisteredReport = (): HTMLElement =>
        buildRegisteredReportRow(lookups.registeredReport, compact, lookups.retryRegisteredReport);
    let rrRow = buildRegisteredReport();
    let shownRegisteredReport = lookups.registeredReport;
    rows.appendChild(rrRow);
    lookups.subscribe(() => {
        if (lookups.registeredReport === shownRegisteredReport) return;
        shownRegisteredReport = lookups.registeredReport;
        const next = shieldFromPageCss(buildRegisteredReport());
        replaceIndicatorRow(rrRow, next);
        rrRow = next;
    });

    if (opts.retraction) rows.appendChild(buildNoticeRow(opts.retraction, compact));
    return shieldFromPageCss(rows);
}

/**
 * Build the merged FLoRA indicator pill: DOI content + Open Access padlock +
 * PubPeer marker + replication badge + (when present) retraction notice, each segment split by a
 * divider. Unavailable segments render dimmed rather than being removed, so
 * the pill's shape stays stable as async data lands. Hovering (or clicking,
 * to pin) the pill opens a popover with one interactive row per segment.
 */
function pillAriaLabel(
    doi: string,
    retraction: RetractionResponse | null,
    replications: number | null,
    reproductions: number | null,
    moreFindings: readonly string[] = [],
): string {
    const parts: string[] = [];
    if (retraction) {
        parts.push(retraction.kind === "concern" ? "expression of concern" : "retracted");
    }
    const studies = (replications ?? 0) + (reproductions ?? 0);
    if (studies > 0) parts.push(`${studies} replication or reproduction ${studies === 1 ? "study" : "studies"}`);
    const summary = parts.length > 0 ? parts.join(", ") : "no flags yet";
    const more = moreFindings.length > 0 ? ` ${moreFindingsPhrase(moreFindings)}.` : "";
    return `Open research details for ${doi}: ${summary}.${more} Press Enter for more.`;
}

const markerUpdates = new WeakMap<HTMLElement, (state: LookupState | undefined, notice: RetractionResponse | null) => void>();

const popoverBuilders = new WeakMap<HTMLElement, () => void>();
const latestBadgeRepaint = new WeakMap<HTMLElement, () => void>();

/** Build a pill's popover rows now, for a surface that shows the popover without opening it. */
export function ensurePopoverRows(wrapper: HTMLElement): void {
    popoverBuilders.get(wrapper)?.();
}

const popoverPins = new WeakMap<HTMLElement, (pinned: boolean) => void>();

/** Open a pill's popover and keep it open, or release it — as a click on the pill would. */
export function pinIndicatorPopover(wrapper: HTMLElement, pinned: boolean): void {
    popoverPins.get(wrapper)?.(pinned);
}

const nearViewportCallbacks = new Map<Element, () => void>();
let nearViewportObserver: IntersectionObserver | null = null;
let nextDetachedSweepAt = 64;
let detachedSweepQueued = false;

function stopWatching(el: Element): void {
    nearViewportObserver?.unobserve(el);
    nearViewportCallbacks.delete(el);
}

// An observed pill the page removes while off screen never intersects again.
function sweepDetachedPills(): void {
    detachedSweepQueued = false;
    for (const el of [...nearViewportCallbacks.keys()]) {
        if (!el.isConnected) stopWatching(el);
    }
    nextDetachedSweepAt = Math.max(64, nearViewportCallbacks.size * 2);
}

function whenNearViewport(el: Element, callback: () => void): void {
    if (typeof IntersectionObserver === "undefined") {
        callback();
        return;
    }
    nearViewportObserver ??= new IntersectionObserver((entries) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const run = nearViewportCallbacks.get(entry.target);
            stopWatching(entry.target);
            run?.();
        }
    }, {rootMargin: "300px"});
    nearViewportCallbacks.set(el, callback);
    nearViewportObserver.observe(el);
    if (nearViewportCallbacks.size >= nextDetachedSweepAt && !detachedSweepQueued) {
        detachedSweepQueued = true;
        setTimeout(sweepDetachedPills, 0);
    }
}

/** A deferred OA lookup as a promise the rows can await, plus the trigger that starts it once. */
function deferredOa(
    oaStatus: IndicatorPillOptions["oaStatus"],
): {request: Promise<OpenAccessStatus | null> | undefined; start: () => void} {
    if (typeof oaStatus !== "function") return {request: oaStatus, start: () => {}};
    let start!: () => void;
    const request = new Promise<OpenAccessStatus | null>((resolve, reject) => {
        let started = false;
        start = () => {
            if (started) return;
            started = true;
            oaStatus().then(resolve, reject);
        };
    });
    return {request, start};
}

interface StackSlot {
    rowsHost: HTMLElement;
    position: string;
    onFindings(found: readonly string[]): void;
}

const rowsHosts = new WeakMap<HTMLElement, HTMLElement>();

const PILL_ID_ATTR = "data-flora-pill-id";
const PILL_ID_PREFIX = Math.random().toString(36).slice(2, 8);
let nextPillId = 0;
const pillRebuilders = new Map<string, () => HTMLElement>();
const livePills = new WeakSet<Element>();
let cloneWatcher: MutationObserver | null = null;

// Some publishers (Silverchair's reference modals) copy a reference's markup,
// pill included; the copy has no listeners or popover shadow root, so it is inert.
function reviveWhenCopied(wrapper: HTMLElement, rebuild: () => HTMLElement): HTMLElement {
    const id = `${PILL_ID_PREFIX}-${nextPillId++}`;
    wrapper.setAttribute(PILL_ID_ATTR, id);
    pillRebuilders.set(id, rebuild);
    livePills.add(wrapper);
    if (!cloneWatcher && typeof MutationObserver !== "undefined") {
        cloneWatcher = new MutationObserver((mutations) => {
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node.nodeType === Node.ELEMENT_NODE) reviveCopiedPills(node as Element);
                }
            }
        });
        cloneWatcher.observe(document.documentElement, {childList: true, subtree: true});
    }
    return wrapper;
}

function reviveCopiedPills(root: Element): void {
    const copies = [root, ...root.querySelectorAll(`[${PILL_ID_ATTR}]`)].filter((el) =>
        el.hasAttribute(PILL_ID_ATTR) && !livePills.has(el) && pillRebuilders.has(el.getAttribute(PILL_ID_ATTR)!));
    for (const copy of copies) {
        if (!copy.isConnected) continue;
        const fresh = pillRebuilders.get(copy.getAttribute(PILL_ID_ATTR)!)!();
        for (const {name, value} of copy.attributes) {
            if (!fresh.hasAttribute(name)) fresh.setAttribute(name, value);
        }
        copy.replaceWith(fresh);
        repaintBadgesLike(fresh);
    }
}

function repaintBadgesLike(fresh: HTMLElement): void {
    const dois = new Set([fresh, ...fresh.querySelectorAll("[data-flora-doi]")].map((el) => el.getAttribute("data-flora-doi")));
    for (const doi of dois) {
        if (!doi) continue;
        const painted = [...document.querySelectorAll<HTMLElement>(`.${INDICATOR_PILL_CLASS}[data-flora-doi]`)]
            .find((el) => el.getAttribute("data-flora-doi") === doi && latestBadgeRepaint.has(el));
        if (painted) latestBadgeRepaint.get(painted)!();
    }
}

export function createIndicatorPill(options: IndicatorPillOptions): HTMLElement {
    return reviveWhenCopied(buildIndicatorPill(options), () => createIndicatorPill(options));
}

function buildIndicatorPill(options: IndicatorPillOptions, slot?: StackSlot): HTMLElement {
    ensureFocusStyle();
    const {doi, color = "#853953", isAugmented = false, provenanceLabel, retraction = null, replicationsCount = null, reproductionsCount = null} = options;
    const {request: oaStatus, start: startOa} = deferredOa(options.oaStatus);
    const markerMode = options.presentation === "marker" && !slot;
    let restingBorder = `${color}${BORDER_ALPHA}`;
    let hoverBorder = `${color}${ABSENT_ALPHA}`;

    const wrapper = document.createElement("span");
    wrapper.className = INDICATOR_PILL_CLASS;
    wrapper.setAttribute("data-flora-doi", doi);
    if (isAugmented) wrapper.setAttribute("data-flora-augmented", "");
    // The popover prints the DOI and links it to doi.org; without this marker
    // the extractor rescans that as a page occurrence and pills it again.
    wrapper.setAttribute("data-flora-ui", "");
    // Centred on the text it annotates, with a gap before it. The gap is
    // `margin-inline-start` so it mirrors on RTL pages, declared after the
    // physical margins so it wins the cascade on either side; the physical
    // zeroes are declared here (rather than left to shieldFromPageCss) so
    // that the gap survives. See PILL_WRAPPER_STYLE for the alignment.
    wrapper.style.cssText = PILL_WRAPPER_STYLE;

    const pill = document.createElement("span");
    pill.setAttribute("role", "button");
    pill.setAttribute("tabindex", "0");
    pill.setAttribute("aria-haspopup", "dialog");
    pill.setAttribute("aria-expanded", "false");
    pill.setAttribute("aria-label", pillAriaLabel(doi, retraction, replicationsCount, reproductionsCount));
    pill.setAttribute(SEGMENT_STRIP_ATTR, "");
    pill.setAttribute(SEGMENT_ACCENT_ATTR, color);
    pill.style.cssText = `
    display: inline-flex;
    align-items: stretch;
    box-sizing: border-box;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    background: #ffffff;
    padding: 2px;
    border: 1px solid ${color}${BORDER_ALPHA};
    border-radius: 9999px;
    cursor: pointer;
    user-select: none;
    line-height: 1;
    letter-spacing: 0.02em;
    box-shadow: 0 0 0 0 rgba(0,0,0,0);
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  `;
    pill.addEventListener("mouseenter", () => {
        pill.style.borderColor = hoverBorder;
        pill.style.boxShadow = "0 1px 2px rgba(27,31,36,0.10), 0 2px 6px rgba(66,74,83,0.10)";
    });
    pill.addEventListener("mouseleave", () => {
        pill.style.borderColor = restingBorder;
        pill.style.boxShadow = markerMode ? MARKER_RESTING_SHADOW : "0 0 0 0 rgba(0,0,0,0)";
    });

    // Segment 1 — DOI content.
    pill.appendChild(buildDoiSegment(isAugmented, provenanceLabel, color, slot?.position));

    // Segment 2 — Open Access padlock (async).
    let oaSegment = buildOaSegment(oaStatus ? "pending" : null, color);
    pill.appendChild(oaSegment);

    // Segment 3 — PubPeer marker. Callers that already hold the answer pass it
    // in; otherwise per-pill lookups are coalesced into one cached batch request.
    const lookups = startIndicatorLookups(doi, oaStatus, options.pubpeer, wrapper);
    const initialFeedback = typeof lookups.pubpeer === "string" ? null : lookups.pubpeer;
    let pubpeerSegment = buildPubPeerSegment(initialFeedback, pubPeerAnswered(lookups.pubpeer), color);
    pill.appendChild(pubpeerSegment);


    // Segment 4 — retraction/replication badge (already-resolved inputs).
    const badgeSignal = resolveBadgeSignal(doi, replicationsCount, reproductionsCount);
    pill.appendChild(buildBadgeSegment(badgeSignal, color));
    wrapper.dataset.floraBadgeFace = badgeFaceKey(badgeSignal, retraction);

    // Segment 5 — retraction/concern notice, present only when one exists.
    if (retraction) pill.appendChild(buildNoticeSegment(retraction, color));

    refreshSegmentStrip(pill);

    let markerState: LookupState["status"] | undefined;
    let markerStudies = (replicationsCount ?? 0) + (reproductionsCount ?? 0);
    let markerNotice = retraction;
    let markerComments = initialFeedback?.total_comments ?? 0;
    let markerAnswered: PubPeerAnswered = pubPeerAnswered(lookups.pubpeer);
    let moreFindings: string[] = [];
    const refreshMarker = () => {
        if (!markerMode) return;
        const pending = markerAnswered === "pending" || markerState === "loading" || markerState === undefined && !markerStudies;
        const unavailable = markerAnswered === false || markerAnswered === "cancelled" || markerState === "error";
        const substantial = markerStudies > 0 || markerComments > 0;
        const status = markerNotice ? "warning" : substantial ? "filled" : unavailable ? "unavailable" : pending ? "checking" : "empty";
        wrapper.dataset.floraMarkerState = status;
        restingBorder = markerNotice ? NOTICE_COLOR : substantial ? `${color}${ABSENT_ALPHA}` : `${color}${BORDER_ALPHA}`;
        hoverBorder = markerNotice ? NOTICE_COLOR : color;
        pill.style.borderColor = restingBorder;
        pill.style.borderStyle = !markerNotice && (pending || unavailable) ? "dashed" : "solid";
        const summary = [markerNotice ? (markerNotice.kind === "concern" ? "Expression of concern" : "Retracted") : "",
            markerStudies ? `${markerStudies} linked ${markerStudies === 1 ? "study" : "studies"} in the FLoRA Replication Atlas` : "",
            markerComments ? `${markerComments} PubPeer comments` : "",
            unavailable ? "Some checks unavailable" : pending ? "Checks in progress" : "",
            status === "empty" ? "No replication evidence or PubPeer comments found" : "",
            moreFindings.length > 0 ? moreFindingsPhrase(moreFindings) : ""].filter(Boolean).join(". ");
        pill.title = `${summary}. Open paper details`;
        pill.setAttribute("aria-label", `${doi}: ${pill.title}`);
    };
    if (markerMode) {
        wrapper.setAttribute("data-flora-marker", "");
        wrapper.style.margin = "0";
        wrapper.style.setProperty("margin-inline-start", "0", "important");
        wrapper.style.top = "0";
        pill.style.setProperty("background", "#fff");
        pill.style.setProperty("box-shadow", MARKER_RESTING_SHADOW);
        pill.setAttribute(MARKER_ATTR, "");
        refreshSegmentStrip(pill);
        markerUpdates.set(wrapper, (state, notice) => {
            markerState = state?.status;
            markerStudies = state?.status === "matched" ? state.result.record.stats.n_replications_total + state.result.record.stats.n_reproductions_total + state.result.record.stats.n_originals_total : 0;
            markerNotice = notice;
            refreshMarker();
        });
        refreshMarker();
    } else {
        const matchBackdrop = () => {
            const theme = themeFor(backdropColor(wrapper));
            pill.toggleAttribute(DARK_ATTR, theme.dark);
            pill.style.background = theme.fill;
            if (theme.dark) {
                pill.style.setProperty(ABSENT_TEXT_VAR, DARK_ABSENT_TEXT);
                pill.style.setProperty(ABSENT_STRIKE_VAR, DARK_ABSENT_STRIKE);
                pill.style.setProperty(MORE_FG_VAR, "#fff");
                pill.style.setProperty(MORE_BG_VAR, DARK_MORE_BG);
            } else {
                for (const prop of [ABSENT_TEXT_VAR, ABSENT_STRIKE_VAR, MORE_FG_VAR, MORE_BG_VAR]) pill.style.removeProperty(prop);
            }
            restingBorder = theme.dark ? DARK_BORDER : `${color}${BORDER_ALPHA}`;
            hoverBorder = theme.dark ? DARK_BORDER_HOVER : `${color}${ABSENT_ALPHA}`;
            pill.style.borderColor = pill.matches(":hover") ? hoverBorder : restingBorder;
        };
        requestAnimationFrame(() => {
            if (wrapper.isConnected) followPageTheme(wrapper, matchBackdrop);
        });
    }

    let faceOa = lookups.oa;
    let facePubPeer = lookups.pubpeer;
    lookups.subscribe(() => {
        const found = popoverOnlyFindings(lookups);
        if (found.join() !== moreFindings.join()) {
            moreFindings = found;
            pill.querySelector(`[${MORE_SEGMENT_ATTR}]`)?.remove();
            if (found.length > 0) pill.appendChild(buildMoreSegment(found, color));
            if (slot) slot.onFindings(found);
            else if (markerMode) refreshMarker();
            else pill.setAttribute("aria-label", pillAriaLabel(doi, retraction, replicationsCount, reproductionsCount, found));
            refreshSegmentStrip(pill);
        }
        if (lookups.oa !== faceOa) {
            faceOa = lookups.oa;
            const resolved = buildOaSegment(lookups.oa, color);
            oaSegment.replaceWith(resolved);
            oaSegment = resolved;
            refreshSegmentStrip(pill);
        }
        if (lookups.pubpeer !== facePubPeer) {
            facePubPeer = lookups.pubpeer;
            const feedback = typeof lookups.pubpeer === "string" ? null : lookups.pubpeer;
            const answered = pubPeerAnswered(lookups.pubpeer);
            markerComments = feedback?.total_comments ?? 0;
            markerAnswered = answered;
            refreshMarker();
            const resolved = buildPubPeerSegment(feedback, answered, color);
            pubpeerSegment.replaceWith(resolved);
            pubpeerSegment = resolved;
            refreshSegmentStrip(pill);
        }
    });

    const popover = slot ? null : createPopover(color, `Open research details for ${doi}`);
    const rowsHost: HTMLElement | ShadowRoot = slot?.rowsHost ?? popover!.shadowRoot!;
    if (slot) rowsHosts.set(wrapper, slot.rowsHost);
    let rowsBuilt = false;
    const ensureRows = (): void => {
        startOa();
        if (rowsBuilt) return;
        rowsBuilt = true;
        rowsHost.appendChild(buildIndicatorRows({
            doi, color, isAugmented, provenanceLabel, lookups, retraction, replicationsCount, reproductionsCount,
        }));
        latestBadgeRepaint.get(wrapper)?.();
    };
    popoverBuilders.set(wrapper, ensureRows);

    wrapper.appendChild(pill);
    if (popover) {
        wirePopover({wrapper, pill, popover, color, markerMode, ensureRows});
        wrapper.appendChild(popover);
    } else {
        for (const attr of ["role", "tabindex", "aria-haspopup", "aria-expanded", "aria-label"]) pill.removeAttribute(attr);
        pill.style.cursor = "inherit";
    }
    whenNearViewport(pill, () => {
        startOa();
        lookups.startExtras();
    });
    return shieldFromPageCss(wrapper);
}

// Page stylesheets cannot cross a shadow boundary, so this sheet replaces the
// inline shielding: unset box properties are zero and focus rings stay visible.
const POPOVER_SHADOW_CSS =
    ":host::before, :host::after { content: none !important; display: none !important; }"
    + "*, *::before, *::after { box-sizing: border-box; }"
    + "* { margin: 0; padding: 0; border-width: 0; }"
    + "svg { display: block; }"
    + ":focus-visible { outline: 2px solid #853953; outline-offset: 2px; }"
    + ":where(button, a):not(:focus-visible) { outline: none; }";

const POPOVER_HOST_GUARDS = [
    ["transform", "none"], ["translate", "none"], ["rotate", "none"], ["scale", "none"],
    ["filter", "none"], ["backdrop-filter", "none"], ["opacity", "1"], ["visibility", "visible"],
    ["clip-path", "none"], ["mix-blend-mode", "normal"], ["zoom", "1"],
    ["min-height", "0"], ["max-height", "none"], ["margin", "0"], ["animation", "none"], ["transition", "none"],
] as const;

/** Where a pill's popover rows live: inside the popover's shadow root. */
function popoverRowsRoot(wrapper: HTMLElement): ShadowRoot | null {
    return wrapper.querySelector<HTMLElement>(":scope > [data-flora-popover]")?.shadowRoot ?? null;
}

function createPopover(color: string, label: string): HTMLElement {
    // A custom tag, so a site's own div and span rules never match the host either.
    const popover = document.createElement("flora-popover");
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", label);
    popover.setAttribute("data-flora-popover", "");
    if (TOP_LAYER) popover.setAttribute("popover", "manual");
    // position:fixed (not absolute) so the popover is positioned against the
    // viewport — an ancestor with overflow:hidden (common on article content
    // columns) would otherwise clip it. Coordinates are set in show().
    popover.style.cssText = `
    display: none;
    position: fixed;
    top: 0;
    left: 0;
    min-width: 230px;
    background: #ffffff;
    border: 1px solid ${color}40;
    border-radius: 12px;
    box-shadow: 0 1px 2px rgba(27,31,36,0.08), 0 4px 16px rgba(66,74,83,0.10);
    padding: 8px;
    z-index: 2147483647;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    font-size: 12px;
    font-weight: 400;
    font-style: normal;
    line-height: 18px;
    color: #1f2328;
    text-align: left;
    white-space: normal;
    flex-direction: column;
    gap: 2px;
  `;
    // Sites style their own modals through [role="dialog"], which this host carries.
    for (const [prop, value] of POPOVER_HOST_GUARDS) popover.style.setProperty(prop, value, "important");
    const root = popover.attachShadow({mode: "open"});
    const style = document.createElement("style");
    style.textContent = POPOVER_SHADOW_CSS;
    root.appendChild(style);
    return popover;
}

interface PopoverWiring {
    wrapper: HTMLElement;
    pill: HTMLElement;
    popover: HTMLElement;
    color: string;
    markerMode: boolean;
    ensureRows: () => void;
}

export const POPOVER_REFLOW_EVENT = "flora-popover-reflow";

function wirePopover({wrapper, pill, popover, color, markerMode, ensureRows}: PopoverWiring): void {
    let hideTimeout: ReturnType<typeof setTimeout> | null = null;
    let pinned = false;
    let docClickHandler: ((e: MouseEvent) => void) | null = null;
    let collapseMarker: (() => void) | null = null;

    const show = () => {
        ensureRows();
        if (hideTimeout) {
            clearTimeout(hideTimeout);
            hideTimeout = null;
        }
        // Reveal first so the popover has measurable dimensions.
        shieldFromPageCss(popover);
        popover.style.display = "flex";
        enterTopLayer(popover);
        pill.setAttribute("aria-expanded", "true");
        place();
    };
    const place = () => {
        const gap = 8;
        const margin = 4;
        const pillRect = pill.getBoundingClientRect();
        const popRect = popover.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;

        const spaceRight = vw - pillRect.right - gap;
        const spaceLeft = pillRect.left - gap;
        const spaceBelow = vh - pillRect.bottom - gap;
        const spaceAbove = pillRect.top - gap;

        // Prefer opening to the right, then left, then below, then above —
        // falling back to whichever side has the most room.
        let left = 0;
        let top = 0;
        const placeRight = () => { left = pillRect.right + gap; top = pillRect.top; };
        const placeLeft = () => { left = pillRect.left - gap - popRect.width; top = pillRect.top; };
        const placeBelow = () => { left = pillRect.left; top = pillRect.bottom + gap; };
        const placeAbove = () => { left = pillRect.left; top = pillRect.top - gap - popRect.height; };

        if (spaceRight >= popRect.width) placeRight();
        else if (spaceLeft >= popRect.width) placeLeft();
        else if (spaceBelow >= popRect.height) placeBelow();
        else if (spaceAbove >= popRect.height) placeAbove();
        else {
            const best = Math.max(spaceRight, spaceLeft, spaceBelow, spaceAbove);
            if (best === spaceRight) placeRight();
            else if (best === spaceLeft) placeLeft();
            else if (best === spaceBelow) placeBelow();
            else placeAbove();
        }

        // Clamp into the viewport so the popover is never cut off.
        left = Math.max(margin, Math.min(left, vw - popRect.width - margin));
        top = Math.max(margin, Math.min(top, vh - popRect.height - margin));
        popover.style.left = `${left}px`;
        popover.style.top = `${top}px`;
        popover.style.right = "auto";
        popover.style.bottom = "auto";
    };
    popover.addEventListener(POPOVER_REFLOW_EVENT, () => {
        if (popover.style.display !== "none") place();
    });
    const hide = () => {
        if (pinned) return;
        hideTimeout = setTimeout(() => {
            popover.style.display = "none";
            leaveTopLayer(popover);
            pill.setAttribute("aria-expanded", "false");
        }, 200);
    };

    const unpin = () => {
        if (!pinned) return;
        pinned = false;
        pill.style.outline = "";
        pill.style.outlineOffset = "";
        if (docClickHandler) {
            document.removeEventListener("click", docClickHandler, {capture: true});
            docClickHandler = null;
        }
        if (!pill.matches(":hover")) collapseMarker?.();
        hide();
    };

    pill.addEventListener("click", (e) => {
        e.stopPropagation();
        if (pinned) {
            unpin();
            return;
        }
        pinned = true;
        pill.style.outline = `2px solid ${color}60`;
        pill.style.outlineOffset = "1px";
        show();
        // Defer so this same click doesn't immediately trigger the doc handler.
        setTimeout(() => {
            docClickHandler = (ev: MouseEvent) => {
                // isConnected: a hydrating SPA can wipe a pinned pill, stranding
                // this listener on `document` with nothing left to unpin it.
                if (!wrapper.isConnected || !wrapper.contains(ev.target as Node)) unpin();
            };
            document.addEventListener("click", docClickHandler, {capture: true});
        }, 0);
    });
    popoverPins.set(wrapper, (on) => {
        if (on && !pinned) pill.click();
        else if (!on) unpin();
    });

    if (markerMode) {
        const expand = (on: boolean) => {
            if (on) pill.dataset.floraMarkerBudget = `${markerLabelBudget(pill)}`;
            else delete pill.dataset.floraMarkerBudget;
            pill.toggleAttribute(MARKER_EXPANDED_ATTR, on);
            applyMarkerScale(pill);
        };
        collapseMarker = () => expand(false);
        pill.addEventListener("mouseenter", () => expand(true));
        pill.addEventListener("mouseleave", () => { if (!pinned) expand(false); });
        wrapper.addEventListener("focusin", () => expand(true));
        wrapper.addEventListener("focusout", (e) => {
            if (!wrapper.contains(e.relatedTarget as Node | null)) expand(false);
        });
    } else {
        pill.addEventListener("mouseenter", show);
    }
    pill.addEventListener("mouseleave", hide);
    popover.addEventListener("mouseenter", show);
    popover.addEventListener("mouseleave", hide);

    pill.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
            e.preventDefault();
            pill.click();
        } else if (e.key === "Escape" && pinned) {
            unpin();
            pill.focus();
        }
    });

    wrapper.addEventListener("focusin", show);
    wrapper.addEventListener("focusout", (e) => {
        if (!wrapper.contains(e.relatedTarget as Node | null)) hide();
    });
    popover.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        unpin();
        pill.focus();
    });
}

const PAGER_PREV_SVG =
    `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" ` +
    `stroke-linecap="round" stroke-linejoin="round" style="display:block;"><path d="M7.5 2.5 4 6l3.5 3.5"/></svg>`;
const PAGER_NEXT_SVG =
    `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" ` +
    `stroke-linecap="round" stroke-linejoin="round" style="display:block;"><path d="M4.5 2.5 8 6l-3.5 3.5"/></svg>`;

function pagerButton(svg: string, label: string, color: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.innerHTML = svg;
    button.style.cssText =
        "all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;"
        + "width:22px;height:22px;border:1px solid #d0d7de;border-radius:6px;color:#57606a;cursor:pointer;flex-shrink:0;";
    button.addEventListener("mouseenter", () => { if (!button.disabled) button.style.color = color; });
    button.addEventListener("mouseleave", () => { button.style.color = "#57606a"; });
    return button;
}

export function createStackedIndicatorPill(papers: IndicatorPillOptions[]): HTMLElement {
    if (papers.length < 2) return createIndicatorPill(papers[0]);
    ensureFocusStyle();
    const color = papers[0].color ?? "#853953";
    const total = papers.length;

    const wrapper = document.createElement("span");
    wrapper.className = INDICATOR_PILL_CLASS;
    wrapper.setAttribute("data-flora-stack", "");
    wrapper.setAttribute("data-flora-ui", "");
    wrapper.style.cssText = PILL_WRAPPER_STYLE;

    const face = document.createElement("span");
    face.setAttribute("role", "button");
    face.setAttribute("tabindex", "0");
    face.setAttribute("aria-haspopup", "dialog");
    face.setAttribute("aria-expanded", "false");
    const findingsByPaper: (readonly string[])[] = papers.map(() => []);
    const labelFace = (): void => {
        const findings = papers.flatMap((p, i) =>
            findingsByPaper[i].length > 0 ? [` ${p.doi}: ${moreFindingsPhrase(findingsByPaper[i])}.`] : []);
        face.setAttribute("aria-label",
            `${total} papers in this reference: ${papers.map((p) => p.doi).join(", ")}.${findings.join("")} Press Enter for details.`);
    };
    labelFace();
    face.style.cssText = "display:inline-block;line-height:0;cursor:pointer;border-radius:9999px;";

    const popover = createPopover(color, `Open research details for ${total} papers`);
    popover.style.width = "300px";
    popover.style.maxWidth = "calc(100vw - 8px)";
    popover.style.padding = "0";
    popover.style.gap = "0";
    popover.style.overflow = "hidden";

    const header = document.createElement("div");
    header.style.cssText =
        "display:flex;align-items:center;gap:6px;padding:6px 6px 6px 12px;border-bottom:1px solid #eaeef2;";
    const label = document.createElement("span");
    label.setAttribute("aria-live", "polite");
    label.style.cssText = "flex:1;min-width:0;font-size:11px;font-weight:600;color:#57606a;letter-spacing:0.02em;";
    const dots = document.createElement("span");
    dots.style.cssText = "display:inline-flex;align-items:center;gap:4px;margin-right:4px;";
    const prev = pagerButton(PAGER_PREV_SVG, "Previous paper", color);
    const next = pagerButton(PAGER_NEXT_SVG, "Next paper", color);
    header.append(label, dots, prev, next);

    const track = document.createElement("div");
    track.style.cssText =
        "display:flex;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scroll-behavior:smooth;scrollbar-width:none;";
    popover.shadowRoot!.append(header, track);

    const slides: HTMLElement[] = [];
    const pills = papers.map((paper, i) => {
        const slide = document.createElement("div");
        slide.setAttribute("data-flora-stack-slide", "");
        slide.style.cssText =
            "flex:0 0 100%;min-width:0;box-sizing:border-box;padding:8px;scroll-snap-align:start;display:flex;flex-direction:column;";
        track.appendChild(slide);
        slides.push(slide);
        const pill = buildIndicatorPill({...paper, presentation: "pill"}, {
            rowsHost: slide,
            position: `${i + 1}/${total}`,
            onFindings: (found) => {
                findingsByPaper[i] = found;
                labelFace();
            },
        });
        pill.style.setProperty("top", "0");
        pill.style.setProperty("margin-inline-start", "0", "important");
        face.appendChild(pill);
        return pill;
    });
    const dotEls = papers.map(() => {
        const dot = document.createElement("span");
        dots.appendChild(dot);
        return dot;
    });

    let active = -1;
    const reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const setActive = (index: number): void => {
        if (index === active) return;
        const animate = active !== -1 && !reducedMotion;
        active = index;
        pills.forEach((pill, i) => pill.style.setProperty("display", i === index ? "inline-block" : "none", "important"));
        if (animate && typeof pills[index].animate === "function") {
            pills[index].animate([{opacity: 0.4}, {opacity: 1}], {duration: 180, easing: "ease-out"});
        }
        label.textContent = `Paper ${index + 1} of ${total}`;
        dotEls.forEach((dot, i) => {
            const on = i === index;
            dot.style.cssText =
                `display:inline-block;height:6px;width:${on ? 14 : 6}px;border-radius:3px;`
                + `background:${on ? color : "#d0d7de"};transition:width 0.2s ease,background 0.2s ease;`;
        });
        for (const [button, disabled, other] of [[prev, index === 0, next], [next, index === total - 1, prev]] as const) {
            if (disabled && (button.getRootNode() as Document | ShadowRoot).activeElement === button) other.focus({preventScroll: true});
            button.disabled = disabled;
            button.style.opacity = disabled ? "0.35" : "1";
            button.style.cursor = disabled ? "default" : "pointer";
        }
    };
    let scrollingTo: number | null = null;
    const scrollTrack = (index: number, behavior: ScrollBehavior): void => {
        const left = index * track.clientWidth;
        if (track.scrollLeft === left) return;
        scrollingTo = index;
        if (typeof track.scrollTo === "function") track.scrollTo({left, behavior});
        else track.scrollLeft = left;
    };
    const goTo = (index: number): void => {
        const target = Math.max(0, Math.min(total - 1, index));
        setActive(target);
        scrollTrack(target, reducedMotion ? "instant" : "smooth");
    };
    track.addEventListener("scroll", () => {
        if (!track.clientWidth) return;
        const shown = Math.round(track.scrollLeft / track.clientWidth);
        if (scrollingTo !== null) {
            if (shown === scrollingTo) scrollingTo = null;
            return;
        }
        setActive(shown);
    }, {passive: true});
    for (const [button, step] of [[prev, -1], [next, 1]] as const) {
        button.addEventListener("click", (e) => {
            e.stopPropagation();
            pinIndicatorPopover(wrapper, true);
            goTo(active + step);
        });
    }
    const pageWithArrows = (e: KeyboardEvent): void => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        goTo(active + (e.key === "ArrowRight" ? 1 : -1));
    };
    face.addEventListener("keydown", pageWithArrows);
    popover.addEventListener("keydown", pageWithArrows);
    setActive(0);

    const ensureRows = (): void => {
        for (const pill of pills) ensurePopoverRows(pill);
        queueMicrotask(() => scrollTrack(active, "instant"));
    };
    popoverBuilders.set(wrapper, ensureRows);
    wrapper.appendChild(face);
    wirePopover({wrapper, pill: face, popover, color, markerMode: false, ensureRows});
    wrapper.appendChild(popover);
    return reviveWhenCopied(shieldFromPageCss(wrapper), () => createStackedIndicatorPill(papers));
}

/**
 * Refresh the retraction/replication badge segment and popover row on every
 * merged pill under `root` once fresher `pageState`/`redacts` data lands.
 * Idempotent — safe to call repeatedly (e.g. alongside the title pill's
 * re-placement passes).
 */
const PANEL_STYLE_ID = "flora-indicator-panel-style";

/**
 * The panel's status text sits beside its heading, so it stays on one line and
 * ellipsises rather than pushing the row taller.
 *
 * This is a stylesheet rather than inline styles because the OA, PubPeer and
 * badge rows replace themselves when their lookups land; a rule keyed on the
 * panel keeps applying to whatever is swapped in.
 */
function ensurePanelStyle(): void {
    if (document.getElementById(PANEL_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = PANEL_STYLE_ID;
    // Layout defaults live here rather than inline so a site stylesheet (see
    // content-search/sites/*.css) can override them with an ordinary selector.
    style.textContent =
        `[data-flora-panel]{max-width:260px;margin-top:4px;}` +
        `[data-flora-panel] [data-flora-row-sub]{flex-shrink:0;}`;
    (document.head ?? document.documentElement).appendChild(style);
}

/**
 * The pill's rows rendered inline as a standalone card, for surfaces with the
 * room to show them outright instead of behind a hover (Google Scholar's result
 * rows). Carries the same class, DOI attribute and badge-row marker as the
 * pill, so updateIndicatorPillBadges refreshes it identically.
 */
export function createIndicatorPanel(options: IndicatorPillOptions): HTMLElement {
    ensureFocusStyle();
    const {
        doi, color = "#853953", isAugmented = false, provenanceLabel,
        retraction = null, replicationsCount = null, reproductionsCount = null,
    } = options;
    const {request: oaStatus, start: startOa} = deferredOa(options.oaStatus);

    const wrapper = document.createElement("div");
    wrapper.className = INDICATOR_PILL_CLASS;
    wrapper.setAttribute("data-flora-doi", doi);
    if (isAugmented) wrapper.setAttribute("data-flora-augmented", "");
    wrapper.setAttribute("data-flora-ui", "");
    wrapper.setAttribute("data-flora-panel", "");
    wrapper.style.cssText = `
    display: block;
    box-sizing: border-box;
    background: #ffffff;
    border: 1px solid ${color}40;
    border-radius: 8px;
    box-shadow: 0 1px 2px rgba(27,31,36,0.08);
    padding: 4px 5px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    font-size: 12px;
    line-height: 16px;
    text-align: left;
  `;

    ensurePanelStyle();
    wrapper.appendChild(buildIndicatorRows({
        doi, color, isAugmented, provenanceLabel, lookups: startIndicatorLookups(doi, oaStatus, options.pubpeer, wrapper),
        retraction, replicationsCount, reproductionsCount, compact: true,
    }));
    if (typeof options.oaStatus === "function") whenNearViewport(wrapper, startOa);
    return resetInheritedText(wrapper);
}

export interface BadgeRetryHooks {
    /** Owning page's identity, read when a retry starts and again when it lands. */
    generation: () => unknown;
    /** Runs after a retry writes its result, so the owner can rerender dependent UI. */
    /** `ok` is false when the retried lookup failed again. */
    onResolved?: (doi: DoiString, ok: boolean) => void;
}

/** `getRedacts` is read on every repaint, so a notice found after a row failed still lands on it. */
export function updateIndicatorPillBadges(
    root: ParentNode,
    pageState: Map<DoiString, LookupState>,
    getRedacts: () => readonly RetractionResponse[],
    scope: IndicatorScope,
    onlyDoi: DoiString | undefined,
    hooks: BadgeRetryHooks
): void {
    const retractionByDoi = new Map(getRedacts().map((r) => [r.originDoi, r] as const));
    for (const wrapper of root.querySelectorAll<HTMLElement>(indicatorSelector(scope))) {
        const doi = wrapper.getAttribute("data-flora-doi") as DoiString | null;
        if (!doi || (onlyDoi && doi !== onlyDoi)) continue;
        latestBadgeRepaint.set(wrapper, () => updateIndicatorPillBadges(root, pageState, getRedacts, scope, doi, hooks));
        const rowsRoot: ParentNode = rowsHosts.get(wrapper) ?? popoverRowsRoot(wrapper) ?? wrapper;
        const badgeSegment = wrapper.querySelector<HTMLElement>("[data-flora-badge-segment]");
        const badgeRow = rowsRoot.querySelector<HTMLElement>("[data-flora-badge-row]");
        if (!badgeSegment && !badgeRow) continue;

        const retraction = retractionByDoi.get(doi) ?? null;
        const state = pageState.get(doi);
        markerUpdates.get(wrapper)?.(state, retraction);
        if (retraction) removeNoticePillsFor(doi);
        const replicationsCount = state?.status === "matched" ? state.result.record.stats.n_replications_total : null;
        const reproductionsCount = state?.status === "matched" ? state.result.record.stats.n_reproductions_total : null;
        const signal = resolveBadgeSignal(doi, replicationsCount, reproductionsCount);

        if (state?.status === "error" || state?.status === "loading") {
            signal.rowSubtitle = state.status === "loading" ? "Checking FORRT…" : "FORRT unavailable";
        }
        const strip = badgeSegment?.closest<HTMLElement>(`[${SEGMENT_STRIP_ATTR}]`) ?? null;
        const accent = strip?.getAttribute(SEGMENT_ACCENT_ATTR) ?? undefined;
        const faceKey = badgeFaceKey(signal, retraction);
        if (badgeSegment && wrapper.dataset.floraBadgeFace !== faceKey) {
            wrapper.dataset.floraBadgeFace = faceKey;
            badgeSegment.replaceWith(buildBadgeSegment(signal, accent));
            const noticeSegment = strip?.querySelector<HTMLElement>(`[${NOTICE_SEGMENT_ATTR}]`);
            if (strip && retraction) {
                const next = buildNoticeSegment(retraction, accent);
                if (noticeSegment) noticeSegment.replaceWith(next);
                else strip.insertBefore(next, strip.querySelector(`[${MORE_SEGMENT_ATTR}]`));
            } else noticeSegment?.remove();
            if (strip) refreshSegmentStrip(strip);
        }
        const compact = wrapper.hasAttribute("data-flora-panel");
        const noticeRow = rowsRoot.querySelector<HTMLElement>("[data-flora-notice-row]");
        if (badgeRow) {
            if (retraction) {
                const next = shieldFromPageCss(buildNoticeRow(retraction, compact));
                if (noticeRow) replaceIndicatorRow(noticeRow, next);
                else (rowsRoot.querySelector(`[${RR_ROW_ATTR}]`) ?? badgeRow).after(next);
            } else noticeRow?.remove();
        }
        if (badgeRow && (state?.status === "error" || state?.status === "loading")) {
            const pending = state.status === "loading";
            const retry = async () => {
                const next = pageState;
                const startedOn = hooks.generation();
                next.set(doi, {status: "loading"});
                updateIndicatorPillBadges(root, next, getRedacts, scope, doi, hooks);
                let resolved: LookupState;
                try {
                    const response = await safeSendMessage<LookupResponse>({type: "FLORA_LOOKUP", dois: [doi]});
                    if (!response || response.errors?.[doi]) throw new Error("FORRT unavailable");
                    const result = response.results[doi];
                    resolved = result ? {status: "matched", result, source: "extracted"} : {status: "no-match"};
                } catch {
                    resolved = {status: "error", message: "FORRT unavailable"};
                }
                // The page this retry belongs to is gone; its state and pills are another page's now.
                if (hooks.generation() !== startedOn) return;
                next.set(doi, resolved);
                updateIndicatorPillBadges(root, next, getRedacts, scope, doi, hooks);
                hooks.onResolved?.(doi, resolved.status !== "error");
            };
            replaceIndicatorRow(badgeRow, shieldFromPageCss(buildRow({
                iconHtml: DOT_ICON("#853953"), accent: "#853953", available: false,
                // Keep the row's usual label; the subtitle says the lookup failed.
                title: signal.rowTitle, subtitle: signal.rowSubtitle,
                actionLabel: "Retry", onAction: pending ? undefined : () => { void retry(); },
                attr: "data-flora-badge-row", compact,
            })));
        } else if (badgeRow) {
            replaceIndicatorRow(badgeRow, shieldFromPageCss(buildBadgeRow(signal, compact)));
        }
    }
}
