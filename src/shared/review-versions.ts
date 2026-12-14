import {BlobCache} from "./blob-cache";
import {debugWarn} from "./debug";
import {openalexGate} from "./doi-augment";
import {normaliseDOI} from "./doi-normalise";
import {noteOpenAlexResponse, openAlexHasSpareCredits, withOpenAlexKey} from "./openalex-quota";
import {getSettings} from "./settings";
import type {DoiString} from "./types";

const OPENALEX_WORKS = "https://api.openalex.org/works";
const BATCH_SIZE = 50;

const CACHE = new BlobCache<{versions: string[]}>({
    storageKey: "flora_review_versions_blob",
    ttlMs: 30 * 24 * 60 * 60 * 1000,
});

interface OpenAlexWork {
    doi?: string | null;
    locations?: Array<{doi?: string | null} | null> | null;
}

function doisOf(work: OpenAlexWork): DoiString[] {
    const out = new Set<DoiString>();
    const own = normaliseDOI(work.doi);
    if (own) out.add(own);
    for (const location of work.locations ?? []) {
        const doi = normaliseDOI(location?.doi);
        if (doi) out.add(doi);
    }
    return [...out];
}

async function fetchBatch(batch: DoiString[], key: string, signal?: AbortSignal): Promise<Map<DoiString, DoiString[]> | null> {
    const filter = batch.map(encodeURIComponent).join("|");
    const url = withOpenAlexKey(`${OPENALEX_WORKS}?filter=doi:${filter}&select=doi,locations&per-page=${BATCH_SIZE}`, key);
    try {
        const works = await openalexGate.fetch(url, {signal: signal ?? null}, async (response) => {
            noteOpenAlexResponse(response, key);
            if (!response.ok) throw new Error(`OpenAlex versions HTTP ${response.status}`);
            const body = await response.json() as {results?: OpenAlexWork[]};
            if (!Array.isArray(body.results)) throw new Error("OpenAlex versions: response has no results");
            return body.results;
        }, "low");
        const byDoi = new Map<DoiString, Set<DoiString>>();
        for (const work of works) {
            const merged = new Set(doisOf(work));
            for (const doi of [...merged]) for (const linked of byDoi.get(doi) ?? []) merged.add(linked);
            for (const doi of merged) byDoi.set(doi, merged);
        }
        const out = new Map<DoiString, DoiString[]>();
        for (const doi of batch) out.set(doi, [...new Set([doi, ...(byDoi.get(doi) ?? [])])]);
        return out;
    } catch (err) {
        if (signal?.aborted) throw err;
        debugWarn("Review versions: OpenAlex lookup failed —", err);
        return null;
    }
}

export interface VersionExpansion {
    versions: Map<DoiString, DoiString[]>;
    unchecked: Set<DoiString>;
}

export async function expandVersions(dois: DoiString[], signal?: AbortSignal): Promise<VersionExpansion> {
    const result = new Map<DoiString, DoiString[]>();
    const unchecked = new Set<DoiString>();
    const unique = [...new Set(dois)];
    const cached = await CACHE.getMany(unique);
    const missing: DoiString[] = [];
    for (const doi of unique) {
        const hit = cached.get(doi);
        if (hit) result.set(doi, hit.versions as DoiString[]);
        else missing.push(doi);
    }
    if (missing.length === 0) return {versions: result, unchecked};

    const key = ((await getSettings()).openalexKey ?? "").trim();
    if (!(await openAlexHasSpareCredits(key))) {
        for (const doi of missing) {
            result.set(doi, [doi]);
            unchecked.add(doi);
        }
        return {versions: result, unchecked};
    }

    const batches: DoiString[][] = [];
    for (let i = 0; i < missing.length; i += BATCH_SIZE) batches.push(missing.slice(i, i + BATCH_SIZE));
    const answers = await Promise.all(batches.map((batch) => fetchBatch(batch, key, signal)));

    const toCache: Array<[string, {versions: string[]}]> = [];
    answers.forEach((answer, i) => {
        for (const doi of batches[i]) {
            if (answer) {
                const versions = answer.get(doi)!;
                result.set(doi, versions);
                toCache.push([doi, {versions}]);
            } else {
                result.set(doi, [doi]);
                unchecked.add(doi);
            }
        }
    });
    if (toCache.length > 0) await CACHE.setMany(toCache);
    return {versions: result, unchecked};
}

export function _resetReviewVersionsForTesting(): void {
    CACHE.resetForTesting();
}
