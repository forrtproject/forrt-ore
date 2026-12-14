import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import {http, HttpResponse} from "msw";
import {setupServer} from "msw/node";

vi.mock("../../src/shared/settings", () => ({
    getSettings: vi.fn().mockResolvedValue({email: "test@example.com", openalexKey: ""}),
}));

// Matching, not pacing, is under test.
vi.mock("../../src/shared/request-gate", () => ({
    RequestGate: class {
        fetch<T>(url: string, init: RequestInit | undefined, read: (response: Response) => Promise<T>) {
            return fetch(url, init).then(read);
        }
    },
}));

import {
    OPENALEX_RESERVE_CREDITS, _resetOpenAlexQuotaForTesting, noteOpenAlexResponse, openAlexAvailable,
    openAlexHasSpareCredits, openAlexTitleLimit, releaseTitleSearch, reserveTitleSearch, withOpenAlexKey,
} from "../../src/shared/openalex-quota";
import {_resetAugmentCachesForTesting, augmentDOIs, currentOpenAlexTitleLimit, fetchTitleByDoi} from "../../src/shared/doi-augment";
import {getSettings} from "../../src/shared/settings";
import {redactDebugText} from "../../src/shared/debug-redact";

const budget = (remaining: number, resetSeconds = 3600, status = 200) =>
    new Response(null, {status, headers: {"x-ratelimit-remaining": String(remaining), "x-ratelimit-reset": String(resetSeconds)}});

const server = setupServer();
beforeAll(() => server.listen({onUnhandledRequest: "bypass"}));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
    _resetOpenAlexQuotaForTesting();
    _resetAugmentCachesForTesting();
    vi.mocked(getSettings).mockResolvedValue({email: "test@example.com", openalexKey: ""} as any);
});

describe("OpenAlex budget", () => {
    it("sends one title search while the budget is unknown", async () => {
        expect(await reserveTitleSearch("")).toBe(true);
        expect(await reserveTitleSearch("")).toBe(false);
        releaseTitleSearch();
        expect(await reserveTitleSearch("")).toBe(true);
    });

    it("keeps the reserve for id lookups, counting searches still in flight", async () => {
        noteOpenAlexResponse(budget(OPENALEX_RESERVE_CREDITS + 20), "");
        expect(await reserveTitleSearch("")).toBe(true);
        expect(await reserveTitleSearch("")).toBe(true);
        expect(await reserveTitleSearch("")).toBe(false);
        expect(await openAlexTitleLimit("")).toBeNull();
        noteOpenAlexResponse(budget(OPENALEX_RESERVE_CREDITS + 5), "");
        expect(await openAlexTitleLimit("")).toMatchObject({keyed: false});
        expect(await openAlexAvailable("")).toBe(true);
    });

    it("treats a daily 429 as used up until the reset, and a key's budget separately", async () => {
        noteOpenAlexResponse(budget(0, 7200, 429), "");
        expect(await openAlexAvailable("")).toBe(false);
        expect(await reserveTitleSearch("")).toBe(false);
        // A newly added key has its own budget.
        expect(await openAlexAvailable("KEY-A")).toBe(true);
        expect(await openAlexTitleLimit("KEY-A")).toBeNull();
        noteOpenAlexResponse(budget(0, 7200, 429), "KEY-A");
        expect(await openAlexAvailable("KEY-A")).toBe(false);
        // Replacing a spent key starts afresh.
        expect(await openAlexAvailable("KEY-B")).toBe(true);
        // A late answer for the old key leaves the new key's budget alone.
        noteOpenAlexResponse(budget(OPENALEX_RESERVE_CREDITS + 5), "KEY-B");
        noteOpenAlexResponse(budget(9000), "KEY-A");
        expect(await reserveTitleSearch("KEY-B")).toBe(false);
    });

    it("treats a short Retry-After as a burst limit even with daily headers", async () => {
        noteOpenAlexResponse(new Response(null, {status: 429, headers: {"retry-after": "1", "x-ratelimit-remaining": "400", "x-ratelimit-reset": "7200"}}), "");
        expect(await openAlexAvailable("")).toBe(true);
    });

    it("ignores an older, higher balance that arrives late", async () => {
        noteOpenAlexResponse(budget(OPENALEX_RESERVE_CREDITS + 5), "");
        noteOpenAlexResponse(budget(OPENALEX_RESERVE_CREDITS + 15), "");
        expect(await reserveTitleSearch("")).toBe(false);
    });

    it("ignores a short per-second 429", async () => {
        noteOpenAlexResponse(new Response(null, {status: 429, headers: {"retry-after": "1"}}), "");
        expect(await openAlexAvailable("")).toBe(true);
    });

    it("forgets the budget once it has reset", async () => {
        noteOpenAlexResponse(budget(0, 0, 429), "");
        expect(await openAlexAvailable("")).toBe(true);
    });

    it("keeps other budgets a restarted worker stored when it notes a response first", async () => {
        const later = Date.now() + 3_600_000;
        vi.mocked(chrome.storage.session.get).mockResolvedValueOnce({flora_openalex_quota: {shared: {remaining: 0, resetAt: later, budget: "shared"}}} as any);
        const set = vi.mocked(chrome.storage.session.set);
        set.mockClear();
        noteOpenAlexResponse(budget(9000), "KEY-A");
        await vi.waitFor(() => expect(set).toHaveBeenCalled());
        const saved = (set.mock.calls.at(-1)![0] as any).flora_openalex_quota;
        expect(Object.keys(saved).sort()).toEqual(expect.arrayContaining(["shared"]));
        expect(Object.keys(saved)).toHaveLength(2);
        expect(await openAlexAvailable("")).toBe(false);
    });

    it("adds the key to requests and keeps it out of debug reports", () => {
        expect(withOpenAlexKey("https://api.openalex.org/works?filter=x", "")).toBe("https://api.openalex.org/works?filter=x");
        const url = withOpenAlexKey("https://api.openalex.org/works?filter=x", "SECRET1");
        expect(url).toBe("https://api.openalex.org/works?filter=x&api_key=SECRET1");
        expect(redactDebugText(`GET ${url} failed`)).not.toContain("SECRET1");
    });
});

describe("title matching with the OpenAlex budget", () => {
    const crossrefHit = (doi: string, title: string) => HttpResponse.json({message: {items: [{DOI: doi, title: [title]}]}});

    it("sends the key, not an email, to OpenAlex", async () => {
        vi.mocked(getSettings).mockResolvedValue({email: "test@example.com", openalexKey: "KEY123"} as any);
        const urls: string[] = [];
        server.use(
            http.get("https://api.openalex.org/works", ({request}) => {
                urls.push(request.url);
                return HttpResponse.json({results: []}, {headers: {"x-ratelimit-remaining": "9000", "x-ratelimit-reset": "3600"}});
            }),
            http.get("https://api.crossref.org/works", () => HttpResponse.json({message: {items: []}})),
        );
        await augmentDOIs(["Some Paper About Something Specific"]);
        expect(urls).toHaveLength(1);
        expect(urls[0]).toContain("api_key=KEY123");
        expect(urls[0]).not.toMatch(/mailto=/);
    });

    it("matches with Crossref alone once OpenAlex is down to its reserve, and reports it", async () => {
        noteOpenAlexResponse(budget(OPENALEX_RESERVE_CREDITS + 5), "");
        let openalexHits = 0;
        server.use(
            http.get("https://api.openalex.org/works", () => {
                openalexHits++;
                return HttpResponse.json({results: []});
            }),
            http.get("https://api.crossref.org/works", ({request}) => {
                const q = new URL(request.url).searchParams.get("query.title") ?? "";
                return q.includes("Second") ? crossrefHit("10.1000/two", "Second Paper On Memory Effects") : crossrefHit("10.1000/one", "First Paper On Memory Effects");
            }),
        );
        const results = await augmentDOIs(["First Paper On Memory Effects", "Second Paper On Memory Effects"]);
        expect(openalexHits).toBe(0);
        expect(results.get("First Paper On Memory Effects")).toBe("10.1000/one");
        expect(results.get("Second Paper On Memory Effects")).toBe("10.1000/two");
        expect(await currentOpenAlexTitleLimit()).toMatchObject({keyed: false});
    });

    it("does not cache a Crossref miss while OpenAlex is held back", async () => {
        noteOpenAlexResponse(budget(OPENALEX_RESERVE_CREDITS + 5), "");
        let crossrefHits = 0;
        server.use(http.get("https://api.crossref.org/works", () => {
            crossrefHits++;
            return HttpResponse.json({message: {items: []}});
        }));
        expect((await augmentDOIs(["An Obscure Paper Crossref Lacks"])).get("An Obscure Paper Crossref Lacks")).toBeNull();
        await augmentDOIs(["An Obscure Paper Crossref Lacks"]);
        expect(crossrefHits).toBe(2);
    });

    it("skips OpenAlex for a DOI's title once the budget is used up", async () => {
        noteOpenAlexResponse(budget(0, 7200, 429), "");
        let openalexHits = 0;
        server.use(
            http.get("https://api.crossref.org/works/*", () => new HttpResponse(null, {status: 503})),
            http.get("https://api.openalex.org/works/*", () => {
                openalexHits++;
                return HttpResponse.json({title: "x"});
            }),
        );
        expect(await fetchTitleByDoi("10.1000/xyz", null)).toBeNull();
        expect(openalexHits).toBe(0);
    });
});

describe("openAlexHasSpareCredits", () => {
    beforeEach(() => _resetOpenAlexQuotaForTesting());

    it("is true while the budget is unknown", async () => {
        expect(await openAlexHasSpareCredits("")).toBe(true);
    });

    it("keeps the shared budget's last credits for other lookups", async () => {
        noteOpenAlexResponse(budget(200), "");
        expect(await openAlexHasSpareCredits("")).toBe(false);
        _resetOpenAlexQuotaForTesting();
        noteOpenAlexResponse(budget(201), "");
        expect(await openAlexHasSpareCredits("")).toBe(true);
    });

    it("counts title searches still in flight against the spare credits", async () => {
        noteOpenAlexResponse(budget(205), "");
        expect(await openAlexHasSpareCredits("")).toBe(true);
        expect(await reserveTitleSearch("")).toBe(true);
        expect(await openAlexHasSpareCredits("")).toBe(false);
        releaseTitleSearch();
        expect(await openAlexHasSpareCredits("")).toBe(true);
    });

    it("lets a keyed budget spend down to zero", async () => {
        noteOpenAlexResponse(budget(5), "k");
        expect(await openAlexHasSpareCredits("k")).toBe(true);
        noteOpenAlexResponse(budget(0), "k");
        expect(await openAlexHasSpareCredits("k")).toBe(false);
    });
});
