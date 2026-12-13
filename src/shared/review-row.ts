import {buildRow, NO_DATA_SHORT, POPOVER_REFLOW_EVENT} from "@shared/indicator-pill";
import type {ReviewSummary} from "@shared/review-links";
import type {ReviewKind, ReviewLink, ReviewSource} from "@shared/review-sources";
import type {DoiString} from "@shared/types";

export type ReviewState = ReviewSummary | "pending" | "unavailable" | "cancelled";

const REVIEW_ACCENT = "#446058";

const REVIEW_SVG =
    `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" `
    + `stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" style="display:block;">`
    + `<path d="M2.5 1.5h5l2 2v7h-7z"/><path d="M4 6l1.3 1.3L8 4.8"/></svg>`;

const PREPRINT_DOI = /^10\.1101\/\d|^10\.(?:48550|31234|31219|21203|20944)\/|^10\.2139\/ssrn|^10\.1590\/scielopreprints/i;

const KIND_LABELS: Record<ReviewKind, string> = {
    review: "Review",
    decision: "Editor's decision",
    response: "Author response",
    other: "Review document",
};

const SOURCE_HEADINGS: Record<ReviewSource, string> = {
    prereview: "PREreview community reviews",
    crossref: "Published by the journal",
};

let dateFormat: Intl.DateTimeFormat | null = null;

function formatDate(date: string | null): string | null {
    if (!date) return null;
    const parsed = new Date(date);
    if (Number.isNaN(parsed.getTime())) return null;
    dateFormat ??= new Intl.DateTimeFormat(undefined, {year: "numeric", month: "short", day: "numeric", timeZone: "UTC"});
    return dateFormat.format(parsed);
}

function countLabel(reviews: readonly ReviewLink[]): string {
    let journal = 0;
    for (const link of reviews) if (link.source === "crossref") journal++;
    const community = reviews.length - journal;
    const parts: string[] = [];
    if (journal > 0) parts.push(journal === 1 ? "1 journal review" : `${journal} journal reviews`);
    if (community > 0) parts.push(community === 1 ? "1 PREreview" : `${community} PREreviews`);
    return parts.join(" · ");
}

const found = (state: ReviewState): ReviewSummary | null => typeof state === "string" ? null : state;

const failed = (state: ReviewState): boolean =>
    state === "unavailable" || typeof state === "object" && state.reviews.length === 0 && state.incomplete;

function subtitles(state: ReviewState): [full: string, short: string] {
    if (state === "pending") return ["Checking…", "…"];
    if (state === "cancelled") return ["Not checked", "Not checked"];
    if (state === "unavailable" || failed(state)) return ["Unavailable", "Unavailable"];
    if (state.reviews.length === 0) return ["No public reviews found", NO_DATA_SHORT];
    return [countLabel(state.reviews), `${state.reviews.length}`];
}

function versionLabel(link: ReviewLink, originalDoi: DoiString): string | null {
    if (link.reviewedDoi === originalDoi) return null;
    return PREPRINT_DOI.test(link.reviewedDoi) ? "Review of the preprint" : "Review of another version";
}

function buildReviewItem(link: ReviewLink, originalDoi: DoiString, compact: boolean): HTMLAnchorElement {
    const item = document.createElement("a");
    item.href = link.url;
    item.target = "_blank";
    item.rel = "noopener noreferrer";
    item.style.cssText = `display:flex;flex-wrap:wrap;align-items:baseline;column-gap:6px;padding:${compact ? "1px 4px" : "3px 4px"};border-radius:5px;text-decoration:none;font-size:${compact ? "10px" : "10.5px"};line-height:1.4;`;
    item.addEventListener("click", (e) => e.stopPropagation());
    item.addEventListener("mouseenter", () => { item.style.background = "#f6f8fa"; });
    item.addEventListener("mouseleave", () => { item.style.background = "transparent"; });

    const kind = document.createElement("span");
    kind.textContent = KIND_LABELS[link.kind];
    kind.style.cssText = "color:#1f2328;";
    item.appendChild(kind);

    const date = formatDate(link.date);
    if (date) {
        const time = document.createElement("span");
        time.textContent = date;
        time.style.cssText = "color:#57606a;";
        item.appendChild(time);
    }

    const version = versionLabel(link, originalDoi);
    if (version) {
        const tag = document.createElement("span");
        tag.textContent = version;
        tag.style.cssText = `color:${REVIEW_ACCENT};font-weight:600;`;
        item.appendChild(tag);
    }
    return item;
}

function buildHeading(text: string): HTMLElement {
    const heading = document.createElement("div");
    heading.textContent = text;
    heading.style.cssText = "font-size:10px;font-weight:600;color:#57606a;padding:3px 4px 1px;";
    return heading;
}

let listIds = 0;

function buildReviewList(summary: ReviewSummary, originalDoi: DoiString, compact: boolean): HTMLElement {
    const outer = document.createElement("div");
    outer.setAttribute("data-flora-reviews-list", "");
    outer.id = `flora-reviews-${++listIds}`;
    outer.style.cssText = `display:none;padding:0 0 ${compact ? "2px" : "4px"};max-height:${compact ? "180px" : "240px"};overflow-y:auto;overscroll-behavior:contain;`;
    const indent = document.createElement("span");
    indent.style.cssText = `flex-shrink:0;width:${compact ? "15px" : "20px"};`;
    const column = document.createElement("div");
    column.style.cssText = "display:flex;flex-direction:column;flex:1;min-width:0;";
    if (summary.incomplete) {
        const note = document.createElement("div");
        note.textContent = "Some sources could not be checked";
        note.style.cssText = `font-size:${compact ? "10px" : "10.5px"};color:#57606a;padding:1px 4px;`;
        column.appendChild(note);
    }
    let source: ReviewSource | null = null;
    for (const link of summary.reviews) {
        if (link.source !== source) {
            source = link.source;
            column.appendChild(buildHeading(SOURCE_HEADINGS[source]));
        }
        column.appendChild(buildReviewItem(link, originalDoi, compact));
    }
    outer.append(indent, column);
    return outer;
}

function buildToggle(list: HTMLElement, count: number, compact: boolean): HTMLElement {
    const toggle = document.createElement("span");
    toggle.setAttribute("data-flora-reviews-toggle", "");
    toggle.setAttribute("role", "button");
    toggle.setAttribute("aria-label", "List of reviews");
    toggle.setAttribute("aria-controls", list.id);
    toggle.tabIndex = 0;
    toggle.style.cssText = `font-size:${compact ? "10px" : "10.5px"};font-weight:600;color:${REVIEW_ACCENT};flex-shrink:0;cursor:pointer;user-select:none;border-radius:5px;padding:${compact ? "1px 4px" : "3px 5px"};`;
    let open = false;
    const render = () => {
        toggle.textContent = open ? "▴" : "▾";
        toggle.setAttribute("aria-expanded", String(open));
        toggle.title = open ? "Hide the reviews" : count === 1 ? "Show the review" : `Show the ${count} reviews`;
        list.style.display = open ? "flex" : "none";
    };
    const flip = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
        open = !open;
        render();
        toggle.dispatchEvent(new Event(POPOVER_REFLOW_EVENT, {bubbles: true, composed: true}));
    };
    toggle.addEventListener("click", flip);
    toggle.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") flip(e);
    });
    toggle.addEventListener("mouseenter", () => { toggle.style.background = "#f6f8fa"; });
    toggle.addEventListener("mouseleave", () => { toggle.style.background = "transparent"; });
    render();
    return toggle;
}

export function buildReviewRow(state: ReviewState, originalDoi: DoiString, compact: boolean, retry?: () => void): HTMLElement {
    const summary = found(state);
    if (summary?.disabled) {
        const hidden = document.createElement("div");
        hidden.setAttribute("data-flora-reviews-row", "");
        hidden.style.display = "none";
        return hidden;
    }
    const [subtitle, subtitleShort] = subtitles(state);
    const retryable = failed(state) || state === "cancelled" || summary?.incomplete === true;
    const header = buildRow({
        iconHtml: REVIEW_SVG,
        accent: REVIEW_ACCENT,
        available: !!summary && summary.reviews.length > 0,
        title: "Peer reviews",
        subtitle,
        subtitleShort,
        onAction: retryable ? retry : undefined,
        actionLabel: retryable ? "Retry" : undefined,
        attr: "data-flora-reviews-header",
        compact,
    });

    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-flora-reviews-row", "");
    wrapper.style.cssText = "display:flex;flex-direction:column;";
    if (!summary || summary.reviews.length === 0) {
        wrapper.appendChild(header);
        return wrapper;
    }
    const list = buildReviewList(summary, originalDoi, compact);
    const line = document.createElement("div");
    line.style.cssText = "display:flex;align-items:center;";
    header.style.flex = "1";
    header.style.minWidth = "0";
    line.append(header, buildToggle(list, summary.reviews.length, compact));
    wrapper.append(line, list);
    return wrapper;
}

const KIND_ORDER: Record<ReviewKind, number> = {review: 0, decision: 1, response: 2, other: 3};

let rangeFormat: Intl.DateTimeFormat | null = null;

function dateSpan(links: readonly ReviewLink[]): string | null {
    let first = Infinity;
    let last = -Infinity;
    for (const link of links) {
        const time = link.date ? Date.parse(link.date) : NaN;
        if (Number.isNaN(time)) continue;
        first = Math.min(first, time);
        last = Math.max(last, time);
    }
    if (first === Infinity) return null;
    rangeFormat ??= new Intl.DateTimeFormat(undefined, {year: "numeric", month: "short", day: "numeric", timeZone: "UTC"});
    return first === last ? rangeFormat.format(first) : rangeFormat.formatRange(first, last);
}

function panelSourceHeader(source: ReviewSource, links: readonly ReviewLink[], showCount: boolean): HTMLElement {
    const header = document.createElement("div");
    header.setAttribute("data-flora-review-source", source);
    header.style.cssText = "display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;padding:12px 16px 6px;";
    const name = document.createElement("span");
    name.style.cssText = "font-size:12px;font-weight:600;color:#2C2C2C;";
    name.textContent = SOURCE_HEADINGS[source];
    header.appendChild(name);
    if (showCount) {
        const tally = document.createElement("span");
        tally.setAttribute("data-flora-review-tally", "");
        tally.style.cssText = "font-size:11px;color:#5f6368;";
        tally.textContent = `· ${links.length}`;
        header.appendChild(tally);
    }
    const span = dateSpan(links);
    if (span) {
        const when = document.createElement("span");
        when.style.cssText = "margin-inline-start:auto;font-size:11px;color:#5f6368;white-space:nowrap;";
        when.textContent = span;
        header.appendChild(when);
    }
    return header;
}

function panelVersionLine(version: string, reviewedDoi: DoiString): HTMLElement {
    const line = document.createElement("div");
    line.style.cssText = "font-size:11px;color:#5f6368;padding:0 16px 6px;overflow-wrap:anywhere;";
    line.textContent = `${version} · ${reviewedDoi}`;
    return line;
}

function panelReviewChip(label: string, link: ReviewLink): HTMLElement {
    const chip = document.createElement("a");
    chip.href = link.url;
    chip.target = "_blank";
    chip.rel = "noopener noreferrer";
    const date = formatDate(link.date);
    if (date) chip.title = date;
    chip.style.cssText =
        "display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:600;color:#853953;" +
        "background:#f9f0f4;border:1px solid #d4a5b8;border-radius:12px;padding:3px 10px;" +
        "text-decoration:none;white-space:nowrap;line-height:1.4;transition:background 0.15s,border-color 0.15s;";
    chip.addEventListener("mouseenter", () => { chip.style.background = "#f1dde5"; chip.style.borderColor = "#a04d6b"; });
    chip.addEventListener("mouseleave", () => { chip.style.background = "#f9f0f4"; chip.style.borderColor = "#d4a5b8"; });
    chip.textContent = `${label} ↗`;
    return chip;
}

function panelChips(links: readonly ReviewLink[]): HTMLElement {
    const wrap = document.createElement("div");
    wrap.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;padding:0 16px 8px;";
    const ordered = [...links].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
    const totals = new Map<ReviewKind, number>();
    for (const link of ordered) totals.set(link.kind, (totals.get(link.kind) ?? 0) + 1);
    const seen = new Map<ReviewKind, number>();
    for (const link of ordered) {
        const n = (seen.get(link.kind) ?? 0) + 1;
        seen.set(link.kind, n);
        const label = totals.get(link.kind)! > 1 ? `${KIND_LABELS[link.kind]} ${n}` : KIND_LABELS[link.kind];
        wrap.appendChild(panelReviewChip(label, link));
    }
    return wrap;
}

export function buildReviewPanelSection(summary: ReviewSummary, originalDoi: DoiString): HTMLElement {
    const section = document.createElement("div");
    section.setAttribute("data-flora-panel-reviews", "");
    section.style.cssText = "border-top:1px solid #e8e8e8;padding-bottom:6px;";
    const label = document.createElement("div");
    label.style.cssText =
        "font-size:14px;font-weight:600;color:#5f6368;text-transform:uppercase;letter-spacing:0.5px;" +
        "border-bottom:1px solid #e8e8e8;padding:10px 16px;";
    const empty = summary.reviews.length === 0;
    label.textContent = empty ? "Peer reviews" : `Peer reviews (${summary.reviews.length})`;
    section.appendChild(label);
    if (summary.incomplete) {
        const note = document.createElement("div");
        note.style.cssText = `font-size:11px;color:#5f6368;padding:${empty ? "10px 16px 4px" : "8px 16px 0"};`;
        note.textContent = empty ? "Some sources could not be checked, so reviews may be missing" : "Some sources could not be checked";
        section.appendChild(note);
    }

    const sources = new Map<ReviewSource, Map<DoiString, ReviewLink[]>>();
    for (const link of summary.reviews) {
        let versions = sources.get(link.source);
        if (!versions) {
            versions = new Map();
            sources.set(link.source, versions);
        }
        const links = versions.get(link.reviewedDoi);
        if (links) links.push(link);
        else versions.set(link.reviewedDoi, [link]);
    }
    for (const [source, versions] of sources) {
        section.appendChild(panelSourceHeader(source, [...versions.values()].flat(), sources.size > 1));
        for (const [reviewedDoi, links] of versions) {
            const version = versionLabel(links[0], originalDoi);
            if (version) section.appendChild(panelVersionLine(version, reviewedDoi));
            section.appendChild(panelChips(links));
        }
    }
    return section;
}
