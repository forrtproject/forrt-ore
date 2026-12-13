import {describe, it, expect, vi, beforeEach, afterEach} from "vitest";
import {lookupReviewsForDoi, _resetReviewClientForTesting} from "../../src/shared/review-client";
import {beginCancellableWork, endCancellableWork, abortWorkForNavigation, cancelWork} from "../../src/shared/work-cancellation";
import {doi} from "../helpers";

const summary = (id: string) => ({
    reviews: [{source: "prereview", url: `https://example.org/${id}`}],
    incomplete: false,
});

describe("lookupReviewsForDoi", () => {
    let send: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.useFakeTimers();
        _resetReviewClientForTesting();
        send = vi.fn();
        chrome.runtime.sendMessage = send as unknown as typeof chrome.runtime.sendMessage;
    });

    afterEach(() => {
        endCancellableWork();
        vi.useRealTimers();
    });

    it("sends one message with deduplicated DOIs for calls in the same window", async () => {
        const dois = Array.from({length: 30}, (_, i) => doi(`10.1234/r${i}`));
        send.mockImplementation(async (msg: {dois: string[]}) => ({
            type: "FLORA_REVIEWS_RESULT",
            results: Object.fromEntries(msg.dois.map(d => [d, summary(d)])),
        }));

        const lookups = [...dois, dois[0]].map(d => lookupReviewsForDoi(d));
        await vi.advanceTimersByTimeAsync(60);
        const results = await Promise.all(lookups);

        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toMatchObject({type: "FLORA_REVIEWS"});
        expect(send.mock.calls[0][0].dois).toEqual(dois);
        expect(results[5]).toEqual(summary(dois[5]));
        expect(results[30]).toEqual(summary(dois[0]));
    });

    it("rejects every waiter when the worker reports failure", async () => {
        send.mockResolvedValue({type: "FLORA_REVIEWS_RESULT", results: {}, failed: true});

        const a = lookupReviewsForDoi(doi("10.1234/a"));
        const b = lookupReviewsForDoi(doi("10.1234/b"));
        const settled = Promise.allSettled([a, b]);
        await vi.advanceTimersByTimeAsync(60);

        expect((await settled).map(r => r.status)).toEqual(["rejected", "rejected"]);
    });

    it("rejects with the signal's reason when the work is cancelled before the flush", async () => {
        beginCancellableWork();
        const lookup = lookupReviewsForDoi(doi("10.1234/a"));
        const outcome = lookup.catch(e => e);
        abortWorkForNavigation();
        await vi.advanceTimersByTimeAsync(60);

        expect(((await outcome) as DOMException).name).toBe("AbortError");
        expect(send).not.toHaveBeenCalled();
    });

    it("rejects immediately when the signal is already aborted", async () => {
        beginCancellableWork();
        cancelWork();
        await expect(lookupReviewsForDoi(doi("10.1234/a"))).rejects.toMatchObject({name: "AbortError"});
    });

    it("keeps a batch under a live signal when another signal's batch is aborted", async () => {
        beginCancellableWork();
        const stale = lookupReviewsForDoi(doi("10.1234/stale")).catch(e => e);
        abortWorkForNavigation();
        const live = lookupReviewsForDoi(doi("10.1234/live"));
        send.mockImplementation(async (msg: {dois: string[]}) => ({
            type: "FLORA_REVIEWS_RESULT",
            results: Object.fromEntries(msg.dois.map(d => [d, summary(d)])),
        }));
        await vi.advanceTimersByTimeAsync(60);

        expect(((await stale) as DOMException).name).toBe("AbortError");
        expect(await live).toEqual(summary("10.1234/live"));
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0].dois).toEqual(["10.1234/live"]);
    });

    it("rejects every waiter with the abort reason when cancelled while the message is in flight", async () => {
        beginCancellableWork();
        send.mockImplementation(() => new Promise(() => {}));
        const a = lookupReviewsForDoi(doi("10.1234/a")).catch(e => e);
        const b = lookupReviewsForDoi(doi("10.1234/b")).catch(e => e);
        await vi.advanceTimersByTimeAsync(60);
        expect(send.mock.calls[0][0].type).toBe("FLORA_REVIEWS");

        cancelWork();

        expect(((await a) as DOMException).name).toBe("AbortError");
        expect(((await b) as DOMException).name).toBe("AbortError");
    });

    it("rejects only the waiter whose DOI the worker left out", async () => {
        send.mockResolvedValue({type: "FLORA_REVIEWS_RESULT", results: {"10.1234/a": summary("10.1234/a")}});

        const a = lookupReviewsForDoi(doi("10.1234/a"));
        const b = lookupReviewsForDoi(doi("10.1234/b"));
        const settled = Promise.allSettled([a, b]);
        await vi.advanceTimersByTimeAsync(60);

        const [first, second] = await settled;
        expect(first).toEqual({status: "fulfilled", value: summary("10.1234/a")});
        expect(second.status).toBe("rejected");
    });

    it("keeps a batch queued outside any scan alive when a later scan is cancelled", async () => {
        send.mockImplementation(() => new Promise(() => {}));
        const outside = lookupReviewsForDoi(doi("10.1234/a"));
        let settled = false;
        outside.then(() => { settled = true; }, () => { settled = true; });
        beginCancellableWork();
        await vi.advanceTimersByTimeAsync(60);
        cancelWork();
        await vi.advanceTimersByTimeAsync(0);

        expect(send).toHaveBeenCalledTimes(1);
        expect(settled).toBe(false);
    });

    it("lets a caller opt out of the scan's cancellation", async () => {
        beginCancellableWork();
        send.mockImplementation(async (msg: {dois: string[]}) => ({
            type: "FLORA_REVIEWS_RESULT",
            results: Object.fromEntries(msg.dois.map(d => [d, summary(d)])),
        }));
        const independent = lookupReviewsForDoi(doi("10.1234/a"), null);
        cancelWork();
        await vi.advanceTimersByTimeAsync(60);

        expect(await independent).toEqual(summary("10.1234/a"));
    });
});
