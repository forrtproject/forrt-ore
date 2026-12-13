import {crossrefPoliteGate, crossrefPublicGate} from "./doi-augment";
import {normaliseDOI} from "./doi-normalise";
import {RequestGate} from "./request-gate";
import type {DoiString} from "./types";

export type ReviewSource = "prereview" | "crossref";
export type ReviewKind = "review" | "decision" | "response" | "other";

export interface ReviewLink {
    url: string;
    source: ReviewSource;
    kind: ReviewKind;
    reviewedDoi: DoiString;
    date: string | null;
}

const ZENODO_RECORDS = "https://zenodo.org/api/records";
const CROSSREF_WORKS = "https://api.crossref.org/works";
const ZENODO_BATCH = 25;
const ZENODO_PAGE_SIZE = 25;
const ZENODO_MAX_PAGES = 4;
const CROSSREF_BATCH = 20;
const CROSSREF_ROWS = 1000;
const CROSSREF_MAX_PAGES = 3;

const zenodoGate = new RequestGate("Zenodo", 1, 2_100);

const CROSSREF_KINDS: Record<string, ReviewKind> = {
    "referee-report": "review",
    "editor-report": "decision",
    "author-comment": "response",
};

function chunks<T>(items: T[], size: number): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}

function emptyResult(dois: DoiString[]): Map<DoiString, ReviewLink[]> {
    return new Map(dois.map(doi => [doi, [] as ReviewLink[]]));
}

function httpsUrl(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    try {
        return new URL(raw).protocol === "https:" ? raw : null;
    } catch {
        return null;
    }
}

function addLink(result: Map<DoiString, ReviewLink[]>, link: ReviewLink): void {
    const list = result.get(link.reviewedDoi);
    if (list && !list.some(existing => existing.url === link.url)) list.push(link);
}

interface ZenodoHit {
    doi?: string;
    metadata?: {
        publication_date?: string;
        related_identifiers?: Array<{identifier?: string; relation?: string; scheme?: string}>;
    };
}

function zenodoUrl(hit: ZenodoHit): string | null {
    for (const related of hit.metadata?.related_identifiers ?? []) {
        if (related.relation !== "isIdenticalTo") continue;
        const url = httpsUrl(related.identifier);
        if (url) return url;
    }
    return hit.doi ? httpsUrl(`https://doi.org/${hit.doi}`) : null;
}

const escapeLucene = (value: string): string => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

async function fetchZenodoPage(query: string, page: number, signal?: AbortSignal): Promise<{hits: ZenodoHit[]; total: number}> {
    const params = new URLSearchParams({
        q: query,
        communities: "prereview-reviews",
        size: String(ZENODO_PAGE_SIZE),
        page: String(page),
    });
    return zenodoGate.fetch(`${ZENODO_RECORDS}?${params}`, {signal: signal ?? null}, async (response) => {
        if (!response.ok) throw new Error(`Zenodo HTTP ${response.status}`);
        const body = await response.json() as {hits?: {hits?: ZenodoHit[]; total?: number}};
        const hits = body.hits?.hits ?? [];
        return {hits, total: body.hits?.total ?? hits.length};
    }, "low");
}

async function fetchZenodoBatch(batch: DoiString[], result: Map<DoiString, ReviewLink[]>, signal?: AbortSignal): Promise<void> {
    const query = `metadata.related_identifiers.identifier:(${batch.map(doi => `"${escapeLucene(doi)}"`).join(" OR ")}) AND metadata.related_identifiers.relation_type.id:reviews`;
    const hits: ZenodoHit[] = [];
    for (let page = 1; ; page++) {
        const answer = await fetchZenodoPage(query, page, signal);
        hits.push(...answer.hits);
        if (hits.length >= answer.total || answer.hits.length < ZENODO_PAGE_SIZE) break;
        if (page === ZENODO_MAX_PAGES) throw new Error(`Zenodo: more than ${ZENODO_MAX_PAGES * ZENODO_PAGE_SIZE} reviews in one batch`);
    }

    for (const hit of hits) {
        const url = zenodoUrl(hit);
        if (!url) continue;
        for (const related of hit.metadata?.related_identifiers ?? []) {
            if (related.relation !== "reviews") continue;
            const reviewedDoi = normaliseDOI(related.identifier);
            if (!reviewedDoi || !result.has(reviewedDoi)) continue;
            addLink(result, {url, source: "prereview", kind: "review", reviewedDoi, date: hit.metadata?.publication_date ?? null});
        }
    }
}

export async function fetchZenodoReviews(dois: DoiString[], signal?: AbortSignal): Promise<Map<DoiString, ReviewLink[]>> {
    const unique = [...new Set(dois)];
    const result = emptyResult(unique);
    for (const batch of chunks(unique, ZENODO_BATCH)) {
        await fetchZenodoBatch(batch, result, signal);
    }
    return result;
}

interface CrossrefItem {
    URL?: string;
    review?: {type?: string};
    created?: {"date-time"?: string};
    relation?: {"is-review-of"?: Array<{id?: string; "id-type"?: string}>};
}

async function fetchCrossrefBatch(
    batch: DoiString[],
    email: string,
    result: Map<DoiString, ReviewLink[]>,
    signal?: AbortSignal,
): Promise<void> {
    const filter = ["type:peer-review", ...batch.map(doi => `relation.object:${encodeURIComponent(doi)}`)].join(",");
    const mailto = email ? `&mailto=${encodeURIComponent(email)}` : "";
    const gate = email ? crossrefPoliteGate : crossrefPublicGate;
    const items: CrossrefItem[] = [];
    for (let page = 0; ; page++) {
        if (page === CROSSREF_MAX_PAGES) throw new Error(`Crossref: more than ${CROSSREF_MAX_PAGES * CROSSREF_ROWS} reviews in one batch`);
        const url = `${CROSSREF_WORKS}?filter=${filter}&rows=${CROSSREF_ROWS}&offset=${page * CROSSREF_ROWS}${mailto}`;
        const {pageItems, total} = await gate.fetch(url, {signal: signal ?? null}, async (response) => {
            if (!response.ok) throw new Error(`Crossref reviews HTTP ${response.status}`);
            const body = await response.json() as {message?: {items?: CrossrefItem[]; "total-results"?: number}};
            const pageItems = body.message?.items ?? [];
            return {pageItems, total: body.message?.["total-results"] ?? pageItems.length};
        }, "low");
        items.push(...pageItems);
        if (items.length >= total || pageItems.length < CROSSREF_ROWS) break;
    }

    for (const item of items) {
        const url = httpsUrl(item.URL);
        if (!url) continue;
        const kind = CROSSREF_KINDS[item.review?.type ?? ""] ?? "other";
        const date = item.created?.["date-time"] ?? null;
        for (const target of item.relation?.["is-review-of"] ?? []) {
            if (target["id-type"] !== "doi") continue;
            const reviewedDoi = normaliseDOI(target.id);
            if (!reviewedDoi || !result.has(reviewedDoi)) continue;
            addLink(result, {url, source: "crossref", kind, reviewedDoi, date});
        }
    }
}

export async function fetchCrossrefReviews(dois: DoiString[], email: string, signal?: AbortSignal): Promise<Map<DoiString, ReviewLink[]>> {
    const unique = [...new Set(dois)].filter(doi => !doi.includes(","));
    const result = emptyResult(unique);
    for (const batch of chunks(unique, CROSSREF_BATCH)) {
        await fetchCrossrefBatch(batch, email, result, signal);
    }
    return result;
}
