import {buildRow, buildSegment, NO_DATA_SHORT} from "@shared/indicator-pill";
import type {ReviewSummary} from "@shared/review-links";
import type {ReviewKind, ReviewLink, ReviewSource} from "@shared/review-sources";
import type {DoiString} from "@shared/types";

export type ReviewState = ReviewSummary | "pending" | "unavailable" | "cancelled";

const REVIEW_ACCENT = "#446058";
const VISIBLE_REVIEWS = 5;

const REVIEW_SVG =
    `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" `
    + `stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" style="display:block;">`
    + `<path d="M2.5 1.5h5l2 2v7h-7z"/><path d="M4 6l1.3 1.3L8 4.8"/></svg>`;

const PREPRINT_DOI = /^10\.(?:1101|48550|31234|31219|21203|20944)\/|^10\.2139\/ssrn|^10\.1590\/scielopreprints/i;

const KIND_LABELS: Record<ReviewKind, string> = {
    review: "Review",
    decision: "Editor's decision",
    response: "Author response",
    other: "Review document",
};

const SOURCE_HEADINGS: Record<ReviewSource, string> = {
    prereview: "PREreview",
    crossref: "Journal peer review",
};

let dateFormat: Intl.DateTimeFormat | null = null;

function formatDate(date: string | null): string | null {
    if (!date) return null;
    const parsed = new Date(date);
    if (Number.isNaN(parsed.getTime())) return null;
    dateFormat ??= new Intl.DateTimeFormat(undefined, {year: "numeric", month: "short", day: "numeric", timeZone: "UTC"});
    return dateFormat.format(parsed);
}

function countLabel(n: number): string {
    return n === 1 ? "1 public review" : `${n} public reviews`;
}

function moreLabel(n: number): string {
    return n === 1 ? "Show 1 more review" : `Show ${n} more reviews`;
}

const found = (state: ReviewState): ReviewSummary | null => typeof state === "string" ? null : state;

export function buildReviewSegment(state: ReviewState, color: string): HTMLElement | null {
    const count = found(state)?.reviews.length ?? 0;
    if (count === 0) return null;
    return buildSegment({
        attr: "data-flora-reviews-segment",
        iconHtml: REVIEW_SVG.replace('width="12" height="12"', 'width="11" height="11"'),
        label: "Reviews",
        title: countLabel(count),
        exists: true,
        count,
    }, color);
}

const failed = (state: ReviewState): boolean =>
    state === "unavailable" || typeof state === "object" && state.reviews.length === 0 && state.incomplete;

function subtitles(state: ReviewState): [full: string, short: string] {
    if (state === "pending") return ["Checking…", "…"];
    if (state === "cancelled") return ["Not checked", "Not checked"];
    if (state === "unavailable" || failed(state)) return ["Unavailable", "Unavailable"];
    if (state.reviews.length === 0) return ["No public reviews found", NO_DATA_SHORT];
    return [countLabel(state.reviews.length), `${state.reviews.length}`];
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

function buildReviewList(summary: ReviewSummary, originalDoi: DoiString, compact: boolean): HTMLElement {
    const outer = document.createElement("div");
    outer.style.cssText = `display:flex;padding:0 0 ${compact ? "2px" : "4px"};`;
    const indent = document.createElement("span");
    indent.style.cssText = `flex-shrink:0;width:${compact ? "15px" : "20px"};`;
    const list = document.createElement("div");
    const column = document.createElement("div");
    column.style.cssText = "display:flex;flex-direction:column;flex:1;min-width:0;";
    if (summary.incomplete) {
        const note = document.createElement("div");
        note.textContent = "Some sources could not be checked";
        note.style.cssText = `font-size:${compact ? "10px" : "10.5px"};color:#57606a;padding:1px 4px;`;
        column.appendChild(note);
    }
    list.style.cssText = "display:flex;flex-direction:column;";
    column.appendChild(list);
    outer.append(indent, column);

    let source: ReviewSource | null = null;
    const append = (from: number, to: number): HTMLAnchorElement | null => {
        let first: HTMLAnchorElement | null = null;
        for (const link of summary.reviews.slice(from, to)) {
            if (link.source !== source) {
                source = link.source;
                list.appendChild(buildHeading(SOURCE_HEADINGS[source]));
            }
            const item = buildReviewItem(link, originalDoi, compact);
            first ??= item;
            list.appendChild(item);
        }
        return first;
    };
    append(0, VISIBLE_REVIEWS);
    const hidden = summary.reviews.length - VISIBLE_REVIEWS;
    if (hidden > 0) {
        const more = document.createElement("button");
        more.type = "button";
        more.textContent = moreLabel(hidden);
        more.style.cssText = `all:unset;cursor:pointer;align-self:flex-start;padding:3px 4px;font-size:${compact ? "10px" : "10.5px"};font-weight:600;color:${REVIEW_ACCENT};`;
        more.addEventListener("click", (e) => {
            e.stopPropagation();
            const revealed = append(VISIBLE_REVIEWS, summary.reviews.length);
            revealed?.focus({preventScroll: true});
            more.remove();
        });
        list.appendChild(more);
    }
    return outer;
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
    const retryable = failed(state) || state === "cancelled";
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
    wrapper.appendChild(header);
    if (summary && summary.reviews.length > 0) wrapper.appendChild(buildReviewList(summary, originalDoi, compact));
    return wrapper;
}
