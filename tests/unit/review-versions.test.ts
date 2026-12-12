import {beforeEach, describe, expect, it, vi} from "vitest";
import type {DoiString} from "../../src/shared/types";

vi.mock("../../src/shared/settings", () => ({
    getSettings: vi.fn().mockResolvedValue({email: "", openalexKey: ""}),
}));

import {expandVersions, _resetReviewVersionsForTesting} from "../../src/shared/review-versions";
import {openalexGate} from "../../src/shared/doi-augment";
import {_resetOpenAlexQuotaForTesting, noteOpenAlexResponse} from "../../src/shared/openalex-quota";

const doi = (s: string) => s as DoiString;

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
    return new Response(JSON.stringify(body), {status: 200, headers: {"content-type": "application/json"}, ...init});
}

describe("expandVersions", () => {
    let store: Record<string, unknown>;
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        store = {};
        chrome.storage.local.get = vi.fn(async (key: string | string[] | null) => {
            if (key === null) return {...store};
            const k = Array.isArray(key) ? key[0] : key;
            return k in store ? {[k]: store[k]} : {};
        });
        chrome.storage.local.set = vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(store, items);
        });
        _resetReviewVersionsForTesting();
        _resetOpenAlexQuotaForTesting();
        fetchMock = vi.fn(async () => jsonResponse({results: []}));
        vi.stubGlobal("fetch", fetchMock);
    });

    it("maps OpenAlex locations back to the queried DOI", async () => {
        fetchMock.mockResolvedValue(jsonResponse({results: [{
            doi: "https://doi.org/10.7554/elife.84141.3",
            locations: [
                {doi: "https://doi.org/10.7554/elife.84141.3"},
                {doi: "https://doi.org/10.7554/elife.84141"},
                {doi: "https://doi.org/10.1101/2021.09.24.461751"},
                {doi: null},
            ],
        }]}));
        const out = await expandVersions([doi("10.7554/elife.84141")]);
        expect(out.get(doi("10.7554/elife.84141"))).toEqual([
            "10.7554/elife.84141", "10.7554/elife.84141.3", "10.1101/2021.09.24.461751",
        ]);
    });

    it("goes through the shared OpenAlex gate in the low lane", async () => {
        const spy = vi.spyOn(openalexGate, "fetch");
        await expandVersions([doi("10.1234/a")]);
        expect(spy.mock.calls[0][3]).toBe("low");
        spy.mockRestore();
    });

    it("batches 50 DOIs per request", async () => {
        const dois = Array.from({length: 120}, (_, i) => doi(`10.1234/a${i}`));
        await expandVersions(dois);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        const url = String(fetchMock.mock.calls[0][0]);
        expect(url).toContain("filter=doi:");
        expect(url).toContain("select=doi,locations");
        expect(decodeURIComponent(url.split("filter=doi:")[1].split("&")[0]).split("|")).toHaveLength(50);
    });

    it("returns each DOI alone when spare credits are gone", async () => {
        noteOpenAlexResponse(new Response("{}", {headers: {"x-ratelimit-remaining": "150", "x-ratelimit-reset": "3600"}}), "");
        const out = await expandVersions([doi("10.1234/a"), doi("10.1234/b")]);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(out.get(doi("10.1234/a"))).toEqual(["10.1234/a"]);
        expect(out.get(doi("10.1234/b"))).toEqual(["10.1234/b"]);
    });

    it("returns each DOI alone when OpenAlex fails", async () => {
        fetchMock.mockImplementation(async () => new Response("boom", {status: 500}));
        const out = await expandVersions([doi("10.1234/a")]);
        expect(out.get(doi("10.1234/a"))).toEqual(["10.1234/a"]);
        await expandVersions([doi("10.1234/a")]);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("serves cached expansions without fetching", async () => {
        fetchMock.mockResolvedValue(jsonResponse({results: [{doi: "https://doi.org/10.1234/a.v2", locations: [{doi: "10.1234/a"}]}]}));
        await expandVersions([doi("10.1234/a")]);
        const again = await expandVersions([doi("10.1234/a")]);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(again.get(doi("10.1234/a"))).toEqual(["10.1234/a", "10.1234/a.v2"]);
    });
});
