import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import type {DoiString} from "../../src/shared/types";
import {crossrefPoliteGate, crossrefPublicGate} from "../../src/shared/doi-augment";
import {fetchCrossrefReviews, fetchZenodoReviews} from "../../src/shared/review-sources";

const doi = (s: string) => s as DoiString;
const REVIEWED = "10.48550/arxiv.2607.15495";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
    return new Response(JSON.stringify(body), {status: 200, headers: {"content-type": "application/json"}, ...init});
}

function zenodoHit(related: unknown[], extra: Record<string, unknown> = {}) {
    return {
        doi: "10.5281/zenodo.25085714",
        metadata: {publication_date: "2026-07-01", communities: [{id: "prereview-reviews"}], related_identifiers: related},
        ...extra,
    };
}

const reviewsRel = (identifier: string) => ({identifier, relation: "reviews", resource_type: "publication-preprint", scheme: "doi"});
const identicalRel = (identifier: string) => ({identifier, relation: "isIdenticalTo", resource_type: "publication-peerreview", scheme: "url"});
const zenodoBody = (hits: unknown[]) => ({hits: {hits, total: hits.length}});

let clock = Date.now();
let fetchMock: ReturnType<typeof vi.fn>;

async function settle<T>(promise: Promise<T>): Promise<T> {
    const guarded = promise.then(value => ({value}), (error: unknown) => ({error}));
    await vi.advanceTimersByTimeAsync(60_000);
    const outcome = await guarded;
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
}

beforeEach(() => {
    vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout", "Date"]});
    clock += 3_600_000;
    vi.setSystemTime(clock);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("fetchZenodoReviews", () => {
    it("maps a PREreview record to the reviewed DOI", async () => {
        fetchMock.mockResolvedValue(jsonResponse(zenodoBody([
            zenodoHit([reviewsRel(REVIEWED), identicalRel("https://prereview.org/reviews/25085714")]),
        ])));
        const out = await settle(fetchZenodoReviews([doi(REVIEWED)]));
        expect(out.get(doi(REVIEWED))).toEqual([{
            url: "https://prereview.org/reviews/25085714",
            source: "prereview",
            kind: "review",
            reviewedDoi: REVIEWED,
            date: "2026-07-01",
        }]);
    });

    it("matches identifiers regardless of case and doi.org prefix", async () => {
        fetchMock.mockResolvedValue(jsonResponse(zenodoBody([
            zenodoHit([reviewsRel("https://doi.org/10.48550/ARXIV.2607.15495"), identicalRel("https://prereview.org/reviews/1")]),
        ])));
        const out = await settle(fetchZenodoReviews([doi(REVIEWED)]));
        expect(out.get(doi(REVIEWED))).toHaveLength(1);
    });

    it("falls back to the Zenodo DOI link when there is no prereview.org URL", async () => {
        fetchMock.mockResolvedValue(jsonResponse(zenodoBody([zenodoHit([reviewsRel(REVIEWED)])])));
        const out = await settle(fetchZenodoReviews([doi(REVIEWED)]));
        expect(out.get(doi(REVIEWED))?.[0].url).toBe("https://doi.org/10.5281/zenodo.25085714");
    });

    it("drops non-https links", async () => {
        fetchMock.mockResolvedValue(jsonResponse(zenodoBody([
            zenodoHit([reviewsRel(REVIEWED), identicalRel("http://prereview.org/reviews/1")], {doi: undefined}),
        ])));
        const out = await settle(fetchZenodoReviews([doi(REVIEWED)]));
        expect(out.get(doi(REVIEWED))).toEqual([]);
    });

    it("ignores reviews of DOIs that were not queried", async () => {
        fetchMock.mockResolvedValue(jsonResponse(zenodoBody([
            zenodoHit([reviewsRel("10.1/other"), identicalRel("https://prereview.org/reviews/1")]),
        ])));
        const out = await settle(fetchZenodoReviews([doi(REVIEWED)]));
        expect([...out.keys()]).toEqual([REVIEWED]);
        expect(out.get(doi(REVIEWED))).toEqual([]);
    });

    it("queries all DOIs in one request", async () => {
        fetchMock.mockResolvedValue(jsonResponse(zenodoBody([])));
        const out = await settle(fetchZenodoReviews([doi("10.1/a"), doi("10.1/b"), doi("10.1/c")]));
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const url = new URL(fetchMock.mock.calls[0][0] as string);
        expect(url.searchParams.get("q")).toBe(
            'metadata.related_identifiers.identifier:("10.1/a" OR "10.1/b" OR "10.1/c") AND metadata.related_identifiers.relation_type.id:reviews',
        );
        expect(url.searchParams.get("communities")).toBe("prereview-reviews");
        expect(url.searchParams.get("size")).toBe("25");
        expect(out.size).toBe(3);
    });

    it("throws on 429", async () => {
        fetchMock.mockResolvedValue(new Response("", {status: 429, headers: {"retry-after": "60"}}));
        await expect(settle(fetchZenodoReviews([doi(REVIEWED)]))).rejects.toThrow();
    });
});

function crossrefItem(id: string, reviewType: string | undefined, reviewed: string) {
    return {
        DOI: id,
        URL: `https://doi.org/${id}`,
        ...(reviewType ? {review: {type: reviewType, stage: "pre-publication"}} : {}),
        created: {"date-time": "2026-07-03T21:08:28Z"},
        relation: {"is-review-of": [{id: reviewed, "id-type": "doi", "asserted-by": "subject"}]},
    };
}

const crossrefBody = (items: unknown[]) => ({message: {items, "total-results": items.length}});

describe("fetchZenodoReviews paging", () => {
    const pageOf = (n: number, total: number, start: number) => ({
        hits: {
            total,
            hits: Array.from({length: n}, (_, i) => zenodoHit(
                [reviewsRel(REVIEWED), identicalRel(`https://prereview.org/reviews/${start + i}`)],
                {doi: `10.5281/zenodo.${start + i}`},
            )),
        },
    });

    it("fetches the next page when Zenodo reports more hits than one page holds", async () => {
        fetchMock
            .mockResolvedValueOnce(jsonResponse(pageOf(25, 30, 0)))
            .mockResolvedValueOnce(jsonResponse(pageOf(5, 30, 25)));
        const out = await settle(fetchZenodoReviews([doi(REVIEWED)]));
        expect(fetchMock).toHaveBeenCalledTimes(2);
        const pages = fetchMock.mock.calls.map(call => new URL(String(call[0])).searchParams.get("page"));
        expect(pages).toEqual(["1", "2"]);
        expect(out.get(doi(REVIEWED))).toHaveLength(30);
    });

    it("throws instead of answering incompletely when the hits exceed the page cap", async () => {
        fetchMock.mockImplementation(async (url: string) => {
            const page = Number(new URL(url).searchParams.get("page"));
            return jsonResponse(pageOf(25, 500, (page - 1) * 25));
        });
        await expect(settle(fetchZenodoReviews([doi(REVIEWED)]))).rejects.toThrow(/Zenodo/);
        expect(fetchMock).toHaveBeenCalledTimes(4);
    });
});

describe("fetchCrossrefReviews paging", () => {
    const pageOf = (n: number, total: number, start: number) => ({
        message: {
            "total-results": total,
            items: Array.from({length: n}, (_, i) => crossrefItem(`10.1177/x/review${start + i}`, "referee-report", "10.1177/x")),
        },
    });

    it("fetches the next page by offset when Crossref reports more records than one page holds", async () => {
        fetchMock
            .mockResolvedValueOnce(jsonResponse(pageOf(1000, 1002, 0)))
            .mockResolvedValueOnce(jsonResponse(pageOf(2, 1002, 1000)));
        const out = await settle(fetchCrossrefReviews([doi("10.1177/x")], "me@example.org"));
        const offsets = fetchMock.mock.calls.map(call => new URL(String(call[0])).searchParams.get("offset"));
        expect(offsets).toEqual(["0", "1000"]);
        expect(out.get(doi("10.1177/x"))).toHaveLength(1002);
    });

    it("throws instead of answering incompletely when the records exceed the page cap", async () => {
        fetchMock.mockImplementation(async (url: string) => {
            const offset = Number(new URL(url).searchParams.get("offset"));
            return jsonResponse(pageOf(1000, 50_000, offset));
        });
        await expect(settle(fetchCrossrefReviews([doi("10.1177/x")], "me@example.org"))).rejects.toThrow(/Crossref/);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });
});

describe("review source query safety", () => {
    it("escapes quotes and backslashes in the Zenodo phrase query", async () => {
        fetchMock.mockResolvedValue(jsonResponse(zenodoBody([])));
        await settle(fetchZenodoReviews([doi('10.1/a"b\\c')]));
        const q = new URL(fetchMock.mock.calls[0][0] as string).searchParams.get("q")!;
        expect(q).toContain('"10.1/a\\"b\\\\c"');
    });

    it("leaves comma DOIs out of Crossref requests and out of the answered set", async () => {
        fetchMock.mockResolvedValue(jsonResponse(crossrefBody([])));
        const out = await settle(fetchCrossrefReviews([doi("10.1/a"), doi("10.1/b,c"), doi("10.1/d")], "me@example.org"));
        const url = decodeURIComponent(fetchMock.mock.calls[0][0] as string);
        expect(url).not.toContain("b,c");
        expect(url).toContain("relation.object:10.1/a,relation.object:10.1/d");
        expect(out.get(doi("10.1/a"))).toEqual([]);
        expect(out.get(doi("10.1/d"))).toEqual([]);
        expect(out.has(doi("10.1/b,c"))).toBe(false);
    });
});

describe("fetchCrossrefReviews", () => {
    it.each([
        ["referee-report", "review"],
        ["editor-report", "decision"],
        ["author-comment", "response"],
        ["recommendation", "other"],
        [undefined, "other"],
    ])("maps review type %s to %s", async (type, kind) => {
        fetchMock.mockResolvedValue(jsonResponse(crossrefBody([crossrefItem("10.1177/x/v2/review2", type, "10.1177/x")])));
        const out = await settle(fetchCrossrefReviews([doi("10.1177/x")], "me@example.org"));
        expect(out.get(doi("10.1177/x"))).toEqual([{
            url: "https://doi.org/10.1177/x/v2/review2",
            source: "crossref",
            kind,
            reviewedDoi: "10.1177/x",
            date: "2026-07-03T21:08:28Z",
        }]);
    });

    it("queries with repeated relation.object filters", async () => {
        fetchMock.mockResolvedValue(jsonResponse(crossrefBody([])));
        await settle(fetchCrossrefReviews([doi("a"), doi("b")], "me@example.org"));
        const url = fetchMock.mock.calls[0][0] as string;
        expect(url).toContain("filter=type:peer-review,relation.object:a,relation.object:b");
        expect(url).toContain("rows=1000");
        expect(url).toContain("mailto=me%40example.org");
    });

    it("omits mailto without an email", async () => {
        fetchMock.mockResolvedValue(jsonResponse(crossrefBody([])));
        await settle(fetchCrossrefReviews([doi("a")], ""));
        expect(fetchMock.mock.calls[0][0] as string).not.toContain("mailto");
    });

    it("uses the low-priority lane", async () => {
        const spy = vi.spyOn(crossrefPoliteGate, "fetch");
        const publicSpy = vi.spyOn(crossrefPublicGate, "fetch");
        fetchMock.mockImplementation(async () => jsonResponse(crossrefBody([])));
        await settle(fetchCrossrefReviews([doi("a")], "me@example.org"));
        expect(spy.mock.calls[0][3]).toBe("low");
        await settle(fetchCrossrefReviews([doi("a")], ""));
        expect(publicSpy.mock.calls[0][3]).toBe("low");
    });

    it("splits more than 20 DOIs into several requests", async () => {
        fetchMock.mockImplementation(async () => jsonResponse(crossrefBody([])));
        const dois = Array.from({length: 45}, (_, i) => doi(`10.1/${i}`));
        const out = await settle(fetchCrossrefReviews(dois, "me@example.org"));
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(out.size).toBe(45);
    });

    it("throws on a non-OK response", async () => {
        fetchMock.mockResolvedValue(new Response("", {status: 500}));
        await expect(settle(fetchCrossrefReviews([doi("a")], "me@example.org"))).rejects.toThrow();
    });
});
