import { describe, it, expect, beforeEach, vi } from "vitest";
import {deep} from "../helpers";

const mockGetSettings = vi.fn();
vi.mock("../../src/shared/settings", () => ({
    getSettings: (...a: unknown[]) => mockGetSettings(...a),
    isSetupComplete: vi.fn().mockResolvedValue(true),
}));

const mockLookupPubPeer = vi.fn();
vi.mock("../../src/shared/review-client", () => ({lookupReviewsForDoi: vi.fn(() => new Promise(() => {}))}));
vi.mock("../../src/shared/pubpeer-api", () => ({
    lookupPubPeerForDoi: (...a: unknown[]) => mockLookupPubPeer(...a),
}));

import {createIndicatorPill as createClosedPill, ensurePopoverRows} from "../../src/shared/indicator-pill";
import type { DoiString } from "../../src/shared/types";
import type { OpenAccessStatus } from "../../src/shared/openaccess";

function createIndicatorPill(...args: Parameters<typeof createClosedPill>): HTMLElement {
    const pill = createClosedPill(...args);
    ensurePopoverRows(pill);
    return pill;
}

const DOI = "10.1000/pending" as DoiString;

function rowText(pill: HTMLElement, attr: string): string {
    return deep(pill).querySelector(`[${attr}]`)?.textContent ?? "";
}

function oaTooltip(pill: HTMLElement): string {
    return deep(pill).querySelector<HTMLElement>("[data-flora-oa-segment]")?.title ?? "";
}

function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

describe("pending lookups are not shown as negatives", () => {
    beforeEach(() => {
        mockLookupPubPeer.mockReset();
        mockGetSettings.mockResolvedValue({ email: "test@example.com", citationStyle: "apa" });
        mockLookupPubPeer.mockReturnValue(new Promise(() => {}));
        vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
        document.body.innerHTML = "";
    });

    it("shows Checking while the OA lookup is in flight", () => {
        const pill = createIndicatorPill({
            doi: DOI,
            oaStatus: new Promise<OpenAccessStatus | null>(() => {}),
            retraction: null,
        });

        expect(rowText(pill, "data-flora-oa-row")).toContain("Checking");
        expect(rowText(pill, "data-flora-oa-row")).not.toContain("Not confirmed");
        expect(oaTooltip(pill)).toContain("Checking");
    });

    it("shows Checking while the PubPeer lookup is in flight", () => {
        const pill = createIndicatorPill({ doi: DOI, oaStatus: null, retraction: null });

        expect(rowText(pill, "data-flora-pubpeer-row")).toContain("Checking");
        expect(rowText(pill, "data-flora-pubpeer-row")).not.toContain("No discussion");
    });

    it("settles to the negative once the OA lookup answers", async () => {
        const oa = deferred<OpenAccessStatus | null>();
        const pill = createIndicatorPill({ doi: DOI, oaStatus: oa.promise, retraction: null });

        oa.resolve({isOa: false, url: null});
        await vi.waitFor(() =>
            expect(rowText(pill, "data-flora-oa-row")).toContain("Not confirmed open access")
        );
        expect(oaTooltip(pill)).toContain("Not confirmed open access");
        expect(oaTooltip(pill)).not.toContain("Unavailable");
    });

    it("keeps a confirmed not-indexed result distinct from an outage in both views", async () => {
        const pill = createIndicatorPill({doi: DOI, oaStatus: Promise.resolve({isOa: false, url: null, notIndexed: true}), retraction: null});
        await vi.waitFor(() => expect(rowText(pill, "data-flora-oa-row")).toContain("Not indexed by Unpaywall"));
        expect(oaTooltip(pill)).toContain("Not indexed by Unpaywall");
        expect(oaTooltip(pill)).not.toContain("Unavailable");
    });

    it("settles rather than hanging on Checking when a lookup rejects", async () => {
        const oa = deferred<OpenAccessStatus | null>();
        const pill = createIndicatorPill({ doi: DOI, oaStatus: oa.promise, retraction: null });

        oa.reject(new Error("network down"));
        await vi.waitFor(() =>
            expect(rowText(pill, "data-flora-oa-row")).not.toContain("Checking")
        );
    });

    it("offers Retry after an OA outage and replaces it with the successful result", async () => {
        const pill = createIndicatorPill({doi: DOI, oaStatus: Promise.resolve(null), retraction: null});
        document.body.appendChild(pill);
        await vi.waitFor(() => expect(rowText(pill, "data-flora-oa-row")).toContain("Unavailable"));
        expect(oaTooltip(pill)).toContain("Unavailable");
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ok: true, json: async () => ({is_oa: true, best_oa_location: {url: "https://example.org/free"}})}));
        deep(pill).querySelector<HTMLButtonElement>("[data-flora-oa-row] button")!.focus();
        deep(pill).querySelector<HTMLButtonElement>("[data-flora-oa-row] button")!.click();
        await vi.waitFor(() => expect(rowText(pill, "data-flora-oa-row")).toContain("Free full text available"));
        expect(oaTooltip(pill)).toContain("Free full text available");
        expect(deep(pill).querySelector("[data-flora-oa-row] button")).toBeNull();
        const oaRow = deep(pill).querySelector("[data-flora-oa-row]")!;
        expect(oaRow.contains((oaRow.getRootNode() as ShadowRoot).activeElement)).toBe(true);
    });

    it("offers Retry for unavailable PubPeer data but treats a successful empty reply as no discussion", async () => {
        mockLookupPubPeer.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(null);
        const pill = createIndicatorPill({doi: DOI, oaStatus: null, retraction: null});
        await vi.waitFor(() => expect(rowText(pill, "data-flora-pubpeer-row")).toContain("Unavailable"));
        deep(pill).querySelector<HTMLButtonElement>("[data-flora-pubpeer-row] button")!.click();
        await vi.waitFor(() => expect(rowText(pill, "data-flora-pubpeer-row")).toContain("No discussion found"));
        expect(mockLookupPubPeer).toHaveBeenCalledTimes(2);
    });

    it("offers a retry on the PubPeer row when the pass is cancelled", async () => {
        const lookup = deferred<null>();
        mockLookupPubPeer.mockReturnValueOnce(lookup.promise);
        const pill = createIndicatorPill({doi: DOI, oaStatus: null, retraction: null});
        lookup.reject(new DOMException("Work cancelled", "AbortError"));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(rowText(pill, "data-flora-pubpeer-row")).toContain("Not checked");
        expect(rowText(pill, "data-flora-pubpeer-row")).not.toContain("Unavailable");
        expect(deep(pill).querySelector("[data-flora-pubpeer-row] button")?.textContent).toContain("Retry");
    });

    it("offers a retry on the Open Access row when the pass is cancelled", async () => {
        const oa = deferred<OpenAccessStatus | null>();
        const pill = createIndicatorPill({doi: DOI, oaStatus: oa.promise, retraction: null});
        oa.reject(new DOMException("Work cancelled", "AbortError"));
        await vi.waitFor(() => expect(rowText(pill, "data-flora-oa-row")).toContain("Not checked"));
        expect(rowText(pill, "data-flora-oa-row")).not.toContain("Unavailable");
        expect(deep(pill).querySelector("[data-flora-oa-row] button")?.textContent).toContain("Retry");
    });

    it("shows no OA row pending state when no lookup was started", () => {
        const pill = createIndicatorPill({ doi: DOI, oaStatus: null, retraction: null });

        expect(rowText(pill, "data-flora-oa-row")).not.toContain("Checking");
    });
});

describe("open access without a contact email", () => {
    beforeEach(() => {
        mockLookupPubPeer.mockReturnValue(new Promise(() => {}));
        vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
        document.body.innerHTML = "";
    });

    it("blames the missing setting, not the paper", async () => {
        mockGetSettings.mockResolvedValue({ email: "", citationStyle: "apa" });
        const oa = deferred<OpenAccessStatus | null>();
        const pill = createIndicatorPill({ doi: DOI, oaStatus: oa.promise, retraction: null });

        oa.resolve(null);

        await vi.waitFor(() => {
            const text = rowText(pill, "data-flora-oa-row");
            expect(text).toContain("Add your email in Settings");
            expect(text).not.toContain("Not confirmed open access");
            expect(oaTooltip(pill)).toContain("Add your email in Settings");
        });
    });

    it("offers a way to reach Settings", async () => {
        mockGetSettings.mockResolvedValue({ email: "", citationStyle: "apa" });
        const oa = deferred<OpenAccessStatus | null>();
        const pill = createIndicatorPill({ doi: DOI, oaStatus: oa.promise, retraction: null });

        oa.resolve(null);

        await vi.waitFor(() =>
            expect(deep(pill).querySelector("[data-flora-oa-row] button")).not.toBeNull()
        );
    });
});
