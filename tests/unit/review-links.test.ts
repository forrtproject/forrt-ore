import {beforeEach, describe, expect, it, vi} from "vitest";
import type {DoiString} from "../../src/shared/types";
import type {ReviewLink} from "../../src/shared/review-sources";

const settings = vi.hoisted(() => ({email: " me@example.org ", reviewLinks: true}));

vi.mock("../../src/shared/settings", () => ({getSettings: vi.fn(async () => settings)}));
vi.mock("../../src/shared/review-versions", () => ({expandVersions: vi.fn()}));
vi.mock("../../src/shared/review-sources", () => ({
    fetchZenodoReviews: vi.fn(),
    fetchCrossrefReviews: vi.fn(),
}));

import {lookupReviewsForDois, _resetReviewLinksForTesting} from "../../src/shared/review-links";
import {getSettings} from "../../src/shared/settings";
import {expandVersions} from "../../src/shared/review-versions";
import {fetchCrossrefReviews, fetchZenodoReviews} from "../../src/shared/review-sources";

const doi = (s: string) => s as DoiString;
const pub = doi("10.1/pub");
const pre = doi("10.1/pre");

function link(partial: Partial<ReviewLink> & {url: string}): ReviewLink {
    return {source: "prereview", kind: "review", reviewedDoi: pre, date: "2024-01-01", ...partial};
}

const expansion = (versions: Map<DoiString, DoiString[]>, unchecked: DoiString[] = []) =>
    ({versions, unchecked: new Set(unchecked)});

const answerWith = (map: Record<string, ReviewLink[]>) => async (dois: DoiString[]) =>
    new Map(dois.map(d => [d, map[d] ?? []]));

describe("lookupReviewsForDois", () => {
    const zenodo = vi.mocked(fetchZenodoReviews);
    const crossref = vi.mocked(fetchCrossrefReviews);
    const expand = vi.mocked(expandVersions);

    beforeEach(() => {
        const store: Record<string, unknown> = {};
        chrome.storage.local.get = vi.fn(async (key: string | string[] | null) => {
            if (key === null) return {...store};
            const k = Array.isArray(key) ? key[0] : key;
            return k in store ? {[k]: store[k]} : {};
        });
        chrome.storage.local.set = vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(store, items);
        });
        settings.reviewLinks = true;
        _resetReviewLinksForTesting();
        vi.resetAllMocks();
        vi.mocked(getSettings).mockImplementation(async () => settings as never);
        expand.mockImplementation(async dois => expansion(new Map(dois.map(d => [d, d === pub ? [pub, pre] : [d]]))));
        zenodo.mockImplementation(answerWith({}));
        crossref.mockImplementation(answerWith({}));
    });

    it("marks a DOI incomplete when its other versions could not be looked up", async () => {
        expand.mockImplementation(async dois => expansion(new Map(dois.map(d => [d, [d]])), [pub]));
        const result = await lookupReviewsForDois([pub, pre]);
        expect(result.get(pub)!.incomplete).toBe(true);
        expect(result.get(pre)!.incomplete).toBe(false);
    });

    it("marks a DOI a source did not answer as incomplete and does not throw", async () => {
        const odd = doi("10.1/a,b");
        crossref.mockImplementation(async dois => new Map(dois.filter(d => d !== odd).map(d => [d, [] as ReviewLink[]])));
        const result = await lookupReviewsForDois([odd, pre]);
        expect(result.get(odd)).toEqual({reviews: [], incomplete: true});
        expect(result.get(pre)).toEqual({reviews: [], incomplete: false});
    });

    it("attaches reviews of a preprint version to the published DOI", async () => {
        const review = link({url: "https://prereview.org/reviews/1"});
        zenodo.mockImplementation(answerWith({[pre]: [review]}));
        const result = await lookupReviewsForDois([pub]);
        expect(result.get(pub)).toEqual({reviews: [review], incomplete: false});
    });

    it("shows a review reached through two versions once", async () => {
        const review = link({url: "https://prereview.org/reviews/1"});
        zenodo.mockImplementation(answerWith({[pub]: [review], [pre]: [review]}));
        const result = await lookupReviewsForDois([pub]);
        expect(result.get(pub)!.reviews).toEqual([review]);
    });

    it("sorts prereview first, then newest date first", async () => {
        const old = link({url: "https://p/old", date: "2020-01-01"});
        const recent = link({url: "https://p/new", date: "2024-01-01"});
        const cr = link({url: "https://c/1", source: "crossref", date: "2025-01-01"});
        zenodo.mockImplementation(answerWith({[pre]: [old, recent]}));
        crossref.mockImplementation(answerWith({[pub]: [cr]}));
        const result = await lookupReviewsForDois([pub]);
        expect(result.get(pub)!.reviews.map(r => r.url)).toEqual(["https://p/new", "https://p/old", "https://c/1"]);
    });

    describe("when Zenodo fails", () => {
        const cr = link({url: "https://c/1", source: "crossref", reviewedDoi: pub});

        beforeEach(() => {
            zenodo.mockRejectedValue(new Error("Zenodo rate limited"));
            crossref.mockImplementation(answerWith({[pub]: [cr]}));
        });

        it("marks the summary incomplete and keeps the other source's reviews", async () => {
            const result = await lookupReviewsForDois([pub]);
            expect(result.get(pub)).toEqual({reviews: [cr], incomplete: true});
        });

        it("caches each source separately", async () => {
            await lookupReviewsForDois([pub]);
            zenodo.mockClear();
            crossref.mockClear();
            await lookupReviewsForDois([pub]);
            expect(zenodo).toHaveBeenCalledTimes(1);
            expect(crossref).not.toHaveBeenCalled();
        });
    });

    it("queries each source once for the union of version DOIs", async () => {
        const other = doi("10.1/other");
        expand.mockImplementation(async () => expansion(new Map([[pub, [pub, pre]], [other, [other, pre]]])));
        await lookupReviewsForDois([pub, other]);
        for (const source of [zenodo, crossref]) {
            expect(source).toHaveBeenCalledTimes(1);
            expect([...source.mock.calls[0][0]].sort()).toEqual([other, pre, pub].sort());
        }
        expect(crossref.mock.calls[0][1]).toBe("me@example.org");
    });

    it("returns disabled summaries and makes no requests when the setting is off", async () => {
        settings.reviewLinks = false;
        const result = await lookupReviewsForDois([pub]);
        expect(result.get(pub)).toEqual({reviews: [], incomplete: false, disabled: true});
        expect(expand).not.toHaveBeenCalled();
        expect(zenodo).not.toHaveBeenCalled();
        expect(crossref).not.toHaveBeenCalled();
    });

    it("stops requesting once the setting is turned off", async () => {
        await lookupReviewsForDois([pub]);
        expect(zenodo).toHaveBeenCalledTimes(1);
        settings.reviewLinks = false;
        const other = doi("10.1/other");
        const result = await lookupReviewsForDois([other]);
        expect(result.get(other)).toEqual({reviews: [], incomplete: false, disabled: true});
        expect(zenodo).toHaveBeenCalledTimes(1);
        expect(crossref).toHaveBeenCalledTimes(1);
    });

    it("rejects with the abort error when cancelled mid-flight and caches nothing for the aborted source", async () => {
        const controller = new AbortController();
        zenodo.mockImplementation(async () => {
            controller.abort();
            throw new DOMException("aborted", "AbortError");
        });
        await expect(lookupReviewsForDois([pub], controller.signal)).rejects.toMatchObject({name: "AbortError"});
        zenodo.mockClear();
        zenodo.mockImplementation(answerWith({}));
        await lookupReviewsForDois([pub]);
        expect(zenodo).toHaveBeenCalledTimes(1);
        expect(crossref).toHaveBeenCalledTimes(1);
    });

    describe("two callers sharing a DOI", () => {
        const review = link({url: "https://prereview.org/reviews/1", reviewedDoi: pub});

        function holdZenodoUntilAborted(a: AbortController) {
            zenodo.mockImplementationOnce(async () => {
                await new Promise<void>(resolve => a.signal.addEventListener("abort", () => resolve()));
                throw new DOMException("aborted", "AbortError");
            });
            zenodo.mockImplementation(answerWith({[pub]: [review]}));
        }

        it("does not cancel the second caller when only the first is aborted", async () => {
            const a = new AbortController();
            holdZenodoUntilAborted(a);
            const first = lookupReviewsForDois([pub], a.signal);
            const firstOutcome = first.catch(e => e);
            await vi.waitFor(() => expect(zenodo).toHaveBeenCalledTimes(1));
            const second = lookupReviewsForDois([pub], new AbortController().signal);
            await new Promise(r => setTimeout(r, 20));
            a.abort();
            expect(await firstOutcome).toMatchObject({name: "AbortError"});
            expect((await second).get(pub)).toEqual({reviews: [review], incomplete: false});
        });

        it("rejects promptly for a joiner that is cancelled while waiting", async () => {
            const a = new AbortController();
            const b = new AbortController();
            zenodo.mockImplementation(() => new Promise(() => undefined));
            void lookupReviewsForDois([pub], a.signal).catch(() => undefined);
            await vi.waitFor(() => expect(zenodo).toHaveBeenCalledTimes(1));
            const second = lookupReviewsForDois([pub], b.signal);
            const outcome = second.catch(e => e);
            await new Promise(r => setTimeout(r, 20));
            b.abort();
            expect(await outcome).toMatchObject({name: "AbortError"});
        });
    });

    it("settles a long list as incomplete instead of waiting when Zenodo is paused", async () => {
        const many = Array.from({length: 300}, (_, i) => doi(`10.9/p${i}`));
        expand.mockImplementation(async dois => expansion(new Map(dois.map(d => [d, [d]]))));
        let calls = 0;
        zenodo.mockImplementation(async dois => {
            if (calls++ > 0) throw new Error("Zenodo rate limited (paused 60s)");
            return new Map(dois.map(d => [d, []]));
        });
        const cr = link({url: "https://c/1", source: "crossref", reviewedDoi: many[299]});
        crossref.mockImplementation(answerWith({[many[299]]: [cr]}));
        const result = await lookupReviewsForDois(many);
        expect(result.size).toBe(300);
        expect(result.get(many[0])!.incomplete).toBe(false);
        expect(result.get(many[299])).toEqual({reviews: [cr], incomplete: true});
    });
});
