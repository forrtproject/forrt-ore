import {BlobCache} from "./blob-cache";
import {debugWarn} from "./debug";
import {expandVersions} from "./review-versions";
import {fetchCrossrefReviews, fetchZenodoReviews} from "./review-sources";
import type {ReviewLink, ReviewSource} from "./review-sources";
import {getSettings} from "./settings";
import type {DoiString} from "./types";
import {isAbortError} from "./work-cancellation";

export interface ReviewSummary {
    reviews: ReviewLink[];
    incomplete: boolean;
    disabled?: true;
}

const ABORTED = Symbol("aborted");

type Answer = ReviewLink[] | null;
type Settled = Answer | typeof ABORTED;

interface SourceState {
    cache: BlobCache<{reviews: ReviewLink[]}>;
    inflight: Map<string, Promise<Settled>>;
    chunkSize: number;
}

const TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SOURCES: Record<ReviewSource, SourceState> = {
    prereview: {
        cache: new BlobCache({storageKey: "flora_reviews_zenodo_blob", ttlMs: TTL_MS}),
        inflight: new Map(),
        chunkSize: 25,
    },
    crossref: {
        cache: new BlobCache({storageKey: "flora_reviews_crossref_blob", ttlMs: TTL_MS}),
        inflight: new Map(),
        chunkSize: 20,
    },
};

const SOURCE_ORDER: Record<ReviewSource, number> = {prereview: 0, crossref: 1};

function rejectOnAbort(signal: AbortSignal | undefined): Promise<never> | null {
    if (!signal) return null;
    return new Promise((_, reject) => {
        const fail = () => reject(signal.reason ?? new DOMException("aborted", "AbortError"));
        if (signal.aborted) fail();
        else signal.addEventListener("abort", fail, {once: true});
    });
}

async function fetchChunk(source: ReviewSource, chunk: DoiString[], email: string, signal?: AbortSignal): Promise<Map<string, Settled>> {
    const answers = new Map<string, Settled>();
    try {
        const fetched = source === "prereview"
            ? await fetchZenodoReviews(chunk, signal)
            : await fetchCrossrefReviews(chunk, email, signal);
        const toCache: Array<[string, {reviews: ReviewLink[]}]> = [];
        for (const doi of chunk) {
            const reviews = fetched.get(doi);
            if (!reviews) continue;
            answers.set(doi, reviews);
            toCache.push([doi, {reviews}]);
        }
        if (toCache.length > 0) await SOURCES[source].cache.setMany(toCache);
    } catch (err) {
        if (isAbortError(err) || signal?.aborted) {
            for (const doi of chunk) answers.set(doi, ABORTED);
            return answers;
        }
        debugWarn(`Review links: ${source} lookup failed —`, err);
    }
    return answers;
}

async function resolveSource(source: ReviewSource, dois: DoiString[], email: string, signal?: AbortSignal): Promise<Map<string, Answer>> {
    const {cache, inflight, chunkSize} = SOURCES[source];
    const result = new Map<string, Answer>();
    const cached = await cache.getMany(dois);
    const waiting: Array<Promise<void>> = [];
    const misses: DoiString[] = [];
    const retry: DoiString[] = [];

    for (const doi of dois) {
        const hit = cached.get(doi);
        if (hit) {
            result.set(doi, hit.reviews);
            continue;
        }
        const pending = inflight.get(doi);
        if (pending) {
            waiting.push(pending.then(answer => {
                if (answer === ABORTED) retry.push(doi);
                else result.set(doi, answer);
            }));
        } else misses.push(doi);
    }

    for (let i = 0; i < misses.length; i += chunkSize) {
        const chunk = misses.slice(i, i + chunkSize);
        const chunkPromise = fetchChunk(source, chunk, email, signal);
        for (const doi of chunk) {
            const own = chunkPromise.then(answers => answers.get(doi) ?? null);
            inflight.set(doi, own);
            const clear = () => {
                if (inflight.get(doi) === own) inflight.delete(doi);
            };
            own.then(clear, clear);
            waiting.push(own.then(answer => void result.set(doi, answer === ABORTED ? null : answer)));
        }
    }

    const aborted = rejectOnAbort(signal);
    const all = Promise.all(waiting);
    if (aborted) {
        aborted.catch(() => undefined);
        await Promise.race([all, aborted]);
    } else await all;
    signal?.throwIfAborted();

    if (retry.length > 0) {
        for (const [doi, answer] of await resolveSource(source, retry, email, signal)) result.set(doi, answer);
    }
    return result;
}

function compareReviews(a: ReviewLink, b: ReviewLink): number {
    const bySource = SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source];
    if (bySource !== 0) return bySource;
    if (a.date === b.date) return 0;
    if (a.date === null) return 1;
    if (b.date === null) return -1;
    return a.date < b.date ? 1 : -1;
}

export async function lookupReviewsForDois(dois: DoiString[], signal?: AbortSignal): Promise<Map<DoiString, ReviewSummary>> {
    const summaries = new Map<DoiString, ReviewSummary>();
    const unique = [...new Set(dois)];
    const settings = await getSettings();
    if (!settings.reviewLinks) {
        for (const doi of unique) summaries.set(doi, {reviews: [], incomplete: false, disabled: true});
        return summaries;
    }

    const {versions: expansion, unchecked} = await expandVersions(unique, signal);
    const versionDois = new Set<DoiString>();
    for (const doi of unique) for (const version of expansion.get(doi) ?? [doi]) versionDois.add(version);
    const all = [...versionDois];
    const email = (settings.email ?? "").trim();

    const [zenodo, crossref] = await Promise.all([
        resolveSource("prereview", all, email, signal),
        resolveSource("crossref", all, email, signal),
    ]);
    const answered = [zenodo, crossref];

    for (const doi of unique) {
        const seen = new Set<string>();
        const reviews: ReviewLink[] = [];
        let incomplete = unchecked.has(doi);
        for (const version of expansion.get(doi) ?? [doi]) {
            for (const answers of answered) {
                const found = answers.get(version);
                if (!found) {
                    incomplete = true;
                    continue;
                }
                for (const review of found) {
                    if (seen.has(review.url)) continue;
                    seen.add(review.url);
                    reviews.push(review);
                }
            }
        }
        reviews.sort(compareReviews);
        summaries.set(doi, {reviews, incomplete});
    }
    return summaries;
}

export function _resetReviewLinksForTesting(): void {
    for (const state of Object.values(SOURCES)) {
        state.cache.resetForTesting();
        state.inflight.clear();
    }
}
