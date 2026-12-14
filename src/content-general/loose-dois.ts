import {createIndicatorPill, INDICATOR_PILL_CLASS} from "@shared/indicator-pill";
import {deferredOpenAccess} from "@shared/openaccess";
import type {PubPeerFeedback} from "@shared/pubpeer-api";
import {isDocumentEditor} from "@shared/document-editor";
import {findArticleTitle} from "@shared/article-title";
import {isInRelatedWorks} from "@shared/related-works";
import {REFERENCE_ENTRY_ATTR} from "@shared/flora-ui";
import {pillRow} from "@shared/pill-row";
import {debugLog} from "@shared/debug";
import {isComponentDoi, type DoiOccurrence} from "@shared/doi-extractor";
import type {DoiContext, DoiString, LookupState} from "@shared/types";

export const LOOSE_PILL_ATTR = "data-flora-loose-pill";
const PUBLISHED_VERSION_NOTE = "#pub_link.pub_jnl";

const pilled = new Set<DoiString>();

export function resetLooseDoiPills(): void {
    pilled.clear();
}

function isEditableSurface(el: HTMLElement): boolean {
    return el.isContentEditable || el.closest("textarea, input, [contenteditable]") !== null;
}

const LOOSE_ROW_ATTR = "data-flora-loose-row";

function isBlockLevel(el: Element): boolean {
    const display = getComputedStyle(el).display;
    return display !== "" && !display.startsWith("inline") && display !== "contents";
}

function mentionNode(source: HTMLElement, doi: DoiString): Node {
    for (const node of source.childNodes) {
        if (node.nodeType === Node.TEXT_NODE && (node as Text).data.toLowerCase().includes(doi.toLowerCase())) return node;
    }
    return source;
}

function lineRunEnd(start: Node): Node {
    let node = start;
    while (node.parentElement && !isBlockLevel(node.parentElement)) node = node.parentElement;
    for (let next = node.nextSibling; next; next = next.nextSibling) {
        if (next instanceof Element && isBlockLevel(next)) break;
        node = next;
        if (next instanceof HTMLBRElement) break;
    }
    return node;
}

function newLooseRow(pill: HTMLElement): HTMLElement {
    const row = pillRow(pill);
    row.setAttribute(LOOSE_ROW_ATTR, "");
    return row;
}

function isFlexOrGrid(el: Element): boolean {
    const {display} = getComputedStyle(el);
    return display.includes("flex") || display.includes("grid");
}

function placeBelowMentionLine(start: Node, pill: HTMLElement): void {
    if (start instanceof Element && isBlockLevel(start) && start.tagName !== "A" && !isFlexOrGrid(start)) {
        const last = start.lastElementChild;
        if (last?.hasAttribute(LOOSE_ROW_ATTR)) last.appendChild(pill);
        else start.appendChild(newLooseRow(pill));
        return;
    }
    let end = lineRunEnd(start);
    const body = end.ownerDocument?.body;
    while (end.parentElement && end.parentElement !== body && isFlexOrGrid(end.parentElement)) end = end.parentElement;
    const next = end.nextSibling;
    if (next instanceof Element && next.hasAttribute(LOOSE_ROW_ATTR)) next.appendChild(pill);
    else end.parentNode!.insertBefore(newLooseRow(pill), next);
}

const FALLBACK_ROW_ATTR = "data-flora-loose-fallback-row";
const CHROME_LANDMARKS = 'nav,[role="navigation"],[role="banner"],[role="contentinfo"],[role="menu"],[role="menubar"]';
const SECTIONING = 'article,aside,main,section,[role="main"]';
const PINNED_BAR_MAX_VIEWPORT_SHARE = 0.4;

function isPinnedBar(el: Element): boolean {
    const {position} = getComputedStyle(el);
    if (position !== "sticky" && position !== "fixed") return false;
    return el.getBoundingClientRect().height <= window.innerHeight * PINNED_BAR_MAX_VIEWPORT_SHARE;
}

function chromeRoot(source: Element): Element | null {
    let root: Element | null = null;
    for (let el: Element | null = source; el && el !== el.ownerDocument.body; el = el.parentElement) {
        const banner = el.matches("header, footer") && !el.parentElement?.closest(SECTIONING);
        if (banner || el.matches(CHROME_LANDMARKS) || isPinnedBar(el)) root = el;
    }
    return root;
}

function isVisible(el: Element): boolean {
    if (typeof el.checkVisibility === "function") return el.checkVisibility({visibilityProperty: true, checkVisibilityCSS: true});
    if (getComputedStyle(el).visibility === "hidden") return false;
    for (let at: Element | null = el; at; at = at.parentElement) {
        if (at.hasAttribute("hidden") || getComputedStyle(at).display === "none") return false;
    }
    return true;
}

function inContentFlow(el: Element): boolean {
    return !!el.parentElement && !isFlexOrGrid(el.parentElement) && !chromeRoot(el) && isVisible(el);
}

const CONTENT_BLOCKS = "h2,h3,h4,h5,h6,p,li,blockquote,dd,figcaption,pre";
const CHROME_CONTENT = "a,button,img,svg,span";

interface FallbackSpot {
    anchor: Element;
    before: boolean;
    insetTo?: Element;
}

function fallbackSpot(chrome: Element): FallbackSpot {
    const found = document.querySelector("main, [role=main]");
    const scope = found && !chromeRoot(found) ? found : document.body;
    const heading = scope.querySelector("h1");
    if (heading && inContentFlow(heading)) return {anchor: heading, before: false};
    for (const found of scope.querySelectorAll(CONTENT_BLOCKS)) {
        const block = found.matches("li") ? found.closest("ul, ol") ?? found : found;
        if (inContentFlow(block)) return {anchor: block, before: true};
    }
    let anchor = chrome;
    while (anchor.parentElement && anchor.parentElement !== document.body && isFlexOrGrid(anchor.parentElement)) anchor = anchor.parentElement;
    return {anchor, before: false, insetTo: chrome};
}

function chromeContentInset(chrome: Element, row: Element): number {
    const box = row.getBoundingClientRect();
    for (const el of chrome.querySelectorAll(CHROME_CONTENT)) {
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        return Math.max(0, getComputedStyle(row.parentElement ?? row).direction === "rtl" ? box.right - r.right : r.left - box.left);
    }
    return 0;
}

function placeAtFallback({anchor, before, insetTo}: FallbackSpot, pill: HTMLElement): void {
    const existing = before ? anchor.previousElementSibling : anchor.nextElementSibling;
    if (existing?.hasAttribute(FALLBACK_ROW_ATTR)) {
        existing.appendChild(pill);
        return;
    }
    const row = newLooseRow(pill);
    row.setAttribute(FALLBACK_ROW_ATTR, "");
    if (insetTo) row.style.setProperty("padding-inline-start", `${chromeContentInset(insetTo, anchor)}px`, "important");
    if (before) anchor.before(row);
    else anchor.after(row);
}

function loosePillDoisOnPage(): Set<string> {
    const dois = new Set<string>();
    for (const el of document.querySelectorAll(`.${INDICATOR_PILL_CLASS}[${LOOSE_PILL_ATTR}]`)) {
        const doi = el.getAttribute("data-flora-doi");
        if (doi) dois.add(doi);
    }
    return dois;
}

export interface LooseDoiInputs {
    occurrences: readonly DoiOccurrence[];
    context: ReadonlyMap<DoiString, DoiContext>;
    pageState: ReadonlyMap<DoiString, LookupState>;
    noticed: ReadonlySet<DoiString>;
    primary?: DoiString | null;
    pubpeer?: ReadonlyMap<DoiString, PubPeerFeedback | null>;
}

function isPrefixOfPrimary(doi: DoiString, primary: DoiString | null | undefined): boolean {
    return !!primary && primary.length > doi.length && primary.startsWith(doi) && /[./_-]/.test(primary[doi.length]);
}

export function injectLooseDoiPills({occurrences, context, pageState, noticed, primary, pubpeer}: LooseDoiInputs): number {
    if (isDocumentEditor()) return 0;
    const article = findArticleTitle(document);
    const onPage = loosePillDoisOnPage();
    const chosen = new Map<DoiString, {occ: DoiOccurrence; chrome: Element | null; rank: number}>();
    for (const occ of occurrences) {
        if (context.get(occ.doi) !== "other") continue;
        if (noticed.has(occ.doi)) continue;
        if (pilled.has(occ.doi) && onPage.has(occ.doi)) continue;
        if (!occ.source.isConnected) continue;
        if (occ.source.closest(`.${INDICATOR_PILL_CLASS}`)) continue;
        if (occ.source.closest(`[${REFERENCE_ENTRY_ATTR}]`)) continue;
        if (isEditableSurface(occ.source)) continue;
        if (isInRelatedWorks(occ.source, article)) continue;
        if (occ.doi === primary || isPrefixOfPrimary(occ.doi, primary)) continue;
        // A figure/table DOI of this article is not a separate paper to check.
        if (isComponentDoi(occ.doi, primary)) continue;
        if (occ.source.closest(PUBLISHED_VERSION_NOTE)) continue;

        const best = chosen.get(occ.doi);
        if (best?.rank === 2) continue;
        const chrome = chromeRoot(occ.source);
        const rank = chrome ? 1 : isVisible(occ.source) ? 2 : 0;
        if (!best || rank > best.rank) chosen.set(occ.doi, {occ, chrome, rank});
    }

    let placed = 0;
    let fallbackTaken = document.querySelector(`[${FALLBACK_ROW_ATTR}] .${INDICATOR_PILL_CLASS}`) !== null;
    for (const {occ, chrome} of chosen.values()) {
        if (chrome && fallbackTaken) continue;
        if (chrome) fallbackTaken = true;
        const fallback = chrome ? fallbackSpot(chrome) : null;
        const state = pageState.get(occ.doi);
        const stats = state?.status === "matched" ? state.result.record.stats : null;
        const pill = createIndicatorPill({
            doi: occ.doi,
            oaStatus: deferredOpenAccess(occ.doi),
            pubpeer: pubpeer?.get(occ.doi),
            replicationsCount: stats?.n_replications_total ?? null,
            reproductionsCount: stats?.n_reproductions_total ?? null,
        });
        pill.setAttribute(LOOSE_PILL_ATTR, "");

        if (fallback) placeAtFallback(fallback, pill);
        else placeBelowMentionLine(occ.kind === "text" ? mentionNode(occ.source, occ.doi) : occ.source, pill);

        pilled.add(occ.doi);
        onPage.add(occ.doi);
        placed++;
    }
    if (placed > 0) debugLog(`Loose DOIs: pilled ${placed} mention(s) outside an article or reference list`);
    return placed;
}
