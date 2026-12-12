import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {deep} from "../helpers";

const reviews = vi.hoisted(() => ({lookup: vi.fn()}));
vi.mock("../../src/shared/pubpeer-api", () => ({lookupPubPeerForDoi: vi.fn(() => new Promise(() => {}))}));
vi.mock("../../src/shared/review-client", () => ({lookupReviewsForDoi: reviews.lookup}));

import {createIndicatorPanel, createIndicatorPill} from "../../src/shared/indicator-pill";
import {buildReviewRow, buildReviewSegment, type ReviewState} from "../../src/shared/review-row";
import type {ReviewLink} from "../../src/shared/review-sources";
import type {DoiString} from "../../src/shared/types";

const DOI = "10.7554/elife.1" as DoiString;
const PREPRINT = "10.1101/2024.01.01.1" as DoiString;

function review(n: number, overrides: Partial<ReviewLink> = {}): ReviewLink {
    return {url: `https://zenodo.org/records/${n}`, source: "prereview", kind: "review", reviewedDoi: DOI, date: null, ...overrides};
}
const found = (...list: ReviewLink[]): ReviewState => ({reviews: list, incomplete: false});
const segmentOf = (pill: HTMLElement) => deep(pill).querySelector<HTMLElement>("[data-flora-reviews-segment]");
const subtitleOf = (row: HTMLElement) => row.querySelector("[data-flora-row-sub]")!.textContent;

beforeEach(() => {
    reviews.lookup.mockReset();
    reviews.lookup.mockReturnValue(new Promise(() => {}));
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
});
afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
});

describe("the Reviews segment", () => {
    it("is absent unless a review was found", () => {
        expect(buildReviewSegment("pending", "#853953")).toBeNull();
        expect(buildReviewSegment("unavailable", "#853953")).toBeNull();
        expect(buildReviewSegment("cancelled", "#853953")).toBeNull();
        expect(buildReviewSegment(found(), "#853953")).toBeNull();
    });

    it("states the count in its title", () => {
        const segment = buildReviewSegment(found(review(1), review(2), review(3)), "#853953")!;
        expect(segment.title).toBe("3 public reviews");
        expect(segment.textContent).toContain("Reviews");
        expect(buildReviewSegment(found(review(1)), "#853953")!.title).toBe("1 public review");
    });

    it("stays out of the pill while pending and appears after PubPeer once reviews land", async () => {
        let resolve!: (summary: ReviewState) => void;
        reviews.lookup.mockReturnValue(new Promise((r) => { resolve = r; }));
        const pill = createIndicatorPill({doi: DOI});
        expect(segmentOf(pill)).toBeNull();

        resolve(found(review(1), review(2), review(3)));
        await vi.waitFor(() => expect(segmentOf(pill)).not.toBeNull());
        expect(segmentOf(pill)!.title).toBe("3 public reviews");
        const labels = [...deep(pill).querySelectorAll("[data-flora-segment-label]")].map((l) => l.textContent);
        expect(labels).toEqual(["DOI", "OA", "PubPeer", "Reviews", "Reps"]);
    });

    it("stays out of the pill when none are found or the lookup fails", async () => {
        reviews.lookup.mockResolvedValueOnce(found()).mockRejectedValueOnce(new Error("worker down"));
        const none = createIndicatorPill({doi: DOI});
        const failed = createIndicatorPill({doi: DOI});
        await new Promise((r) => setTimeout(r, 0));
        expect(segmentOf(none)).toBeNull();
        expect(segmentOf(failed)).toBeNull();
    });
});

describe("the Peer reviews row", () => {
    it.each<[ReviewState, string]>([
        ["pending", "Checking…"],
        ["cancelled", "Not checked"],
        ["unavailable", "Unavailable"],
        [found(), "No public reviews found"],
        [found(review(1)), "1 public review"],
        [found(review(1), review(2)), "2 public reviews"],
        [{reviews: [], incomplete: true}, "Unavailable"],
    ])("subtitles %j as %s", (state, subtitle) => {
        const row = buildReviewRow(state, DOI, false);
        expect(row.textContent).toContain("Peer reviews");
        expect(subtitleOf(row)).toBe(subtitle);
    });

    it("notes sources it could not check alongside what it found", () => {
        const row = buildReviewRow({reviews: [review(1)], incomplete: true}, DOI, false);
        expect(subtitleOf(row)).toBe("1 public review");
        expect(row.textContent).toContain("Some sources could not be checked");
        expect(buildReviewRow(found(review(1)), DOI, false).textContent).not.toContain("Some sources could not be checked");
    });

    it("links each review in a new tab, grouped by source, with kind and date", () => {
        const row = buildReviewRow(found(
            review(1, {date: "2024-03-05"}),
            review(2, {source: "crossref", kind: "decision", url: "https://doi.org/10.7554/elife.1.sa0"}),
            review(3, {source: "crossref", kind: "response", url: "https://doi.org/10.7554/elife.1.sa1"}),
            review(4, {source: "crossref", kind: "other", url: "https://doi.org/10.7554/elife.1.sa2"}),
        ), DOI, false);
        const links = [...row.querySelectorAll("a")];
        expect(links.map((a) => a.getAttribute("href"))).toEqual([
            "https://zenodo.org/records/1",
            "https://doi.org/10.7554/elife.1.sa0",
            "https://doi.org/10.7554/elife.1.sa1",
            "https://doi.org/10.7554/elife.1.sa2",
        ]);
        for (const a of links) {
            expect(a.target).toBe("_blank");
            expect(a.rel).toBe("noopener noreferrer");
        }
        const date = new Intl.DateTimeFormat(undefined, {year: "numeric", month: "short", day: "numeric", timeZone: "UTC"})
            .format(new Date("2024-03-05"));
        expect(links[0].textContent).toContain("Review");
        expect(links[0].textContent).toContain(date);
        expect(links[1].textContent).toContain("Editor's decision");
        expect(links[2].textContent).toContain("Author response");
        expect(links[3].textContent).toContain("Review document");
        const text = row.textContent!;
        expect(text.indexOf("PREreview")).toBeLessThan(text.indexOf("Journal peer review"));
    });

    it("labels a review of another version of the paper", () => {
        const row = buildReviewRow(found(
            review(1, {reviewedDoi: PREPRINT}),
            review(2, {reviewedDoi: "10.7554/elife.1.2" as DoiString}),
            review(3),
        ), DOI, false);
        const [preprint, other, same] = [...row.querySelectorAll("a")];
        expect(preprint.textContent).toContain("Review of the preprint");
        expect(other.textContent).toContain("Review of another version");
        expect(same.textContent).not.toContain("Review of");
    });

    it("shows five reviews and reveals the rest on request", () => {
        const row = buildReviewRow(found(...Array.from({length: 7}, (_, i) => review(i))), DOI, false);
        expect(row.querySelectorAll("a")).toHaveLength(5);
        const more = [...row.querySelectorAll("button")].find((b) => b.textContent === "Show 2 more reviews")!;
        expect(more).toBeDefined();
        more.click();
        expect(row.querySelectorAll("a")).toHaveLength(7);
        expect(row.textContent).not.toContain("more review");

        const six = buildReviewRow(found(...Array.from({length: 6}, (_, i) => review(i))), DOI, false);
        expect(six.querySelector("button")!.textContent).toBe("Show 1 more review");
    });

    it("keeps focus in the card when revealing more reviews", async () => {
        reviews.lookup.mockResolvedValue(found(...Array.from({length: 7}, (_, i) => review(i))));
        const pill = createIndicatorPill({doi: DOI});
        document.body.appendChild(pill);
        await vi.waitFor(() => expect(segmentOf(pill)).not.toBeNull());
        deep(pill).querySelector<HTMLElement>("[role=button]")!.click();
        const root = deep(pill).querySelector<HTMLElement>("[data-flora-popover]")!.shadowRoot!;
        const more = [...root.querySelectorAll("button")].find((b) => b.textContent === "Show 2 more reviews")!;
        more.focus();
        more.click();
        const links = root.querySelectorAll("[data-flora-reviews-row] a");
        expect(links).toHaveLength(7);
        expect(root.activeElement).toBe(links[5]);
        expect(root.querySelector("[data-flora-reviews-row]")!.isConnected).toBe(true);
        expect(deep(pill).querySelector("[role=button]")!.getAttribute("aria-expanded")).toBe("true");
    });

    it.each<ReviewState>(["unavailable", "cancelled", {reviews: [], incomplete: true}])("offers a Retry when %j", (state) => {
        const retry = vi.fn();
        const button = buildReviewRow(state, DOI, false, retry).querySelector("button")!;
        expect(button.textContent).toBe("Retry");
        button.click();
        expect(retry).toHaveBeenCalledOnce();
    });

    it("lays out with logical properties only", () => {
        const row = buildReviewRow({reviews: Array.from({length: 7}, (_, i) => review(i, {reviewedDoi: PREPRINT, date: "2024-01-01"})), incomplete: true}, DOI, false);
        for (const el of [row, ...row.querySelectorAll<HTMLElement>("*")]) {
            expect(el.style?.cssText ?? "").not.toMatch(/(^|[\s;-])(left|right)\s*:|margin-left|margin-right|padding-left|padding-right/);
        }
    });
});

describe("the reviews lookup in the card", () => {
    it("retries a failed lookup from the row", async () => {
        reviews.lookup.mockRejectedValueOnce(new Error("worker down")).mockResolvedValueOnce(found(review(1)));
        const panel = createIndicatorPanel({doi: DOI});
        const row = () => deep(panel).querySelector<HTMLElement>("[data-flora-reviews-row]")!;
        await vi.waitFor(() => expect(row().querySelector("button")?.textContent).toBe("Retry"));
        row().querySelector("button")!.click();
        await vi.waitFor(() => expect(row().querySelectorAll("a")).toHaveLength(1));
        expect(reviews.lookup).toHaveBeenCalledTimes(2);
    });

    it("maps a cancelled lookup to Not checked", async () => {
        reviews.lookup.mockRejectedValueOnce(new DOMException("stopped", "AbortError"));
        const panel = createIndicatorPanel({doi: DOI});
        await vi.waitFor(() => expect(deep(panel).querySelector("[data-flora-reviews-row]")!.textContent).toContain("Not checked"));
    });

    it("drops the row and segment when review links are turned off", async () => {
        let resolve!: (summary: ReviewState) => void;
        reviews.lookup.mockReturnValue(new Promise((r) => { resolve = r; }));
        const panel = createIndicatorPanel({doi: DOI});
        const row = () => deep(panel).querySelector<HTMLElement>("[data-flora-reviews-row]")!;
        expect(row().textContent).toContain("Peer reviews");
        resolve({reviews: [], incomplete: false, disabled: true});
        await vi.waitFor(() => expect(row().style.display).toBe("none"));
        expect(row().textContent).toBe("");
        expect(buildReviewSegment({reviews: [], incomplete: false, disabled: true}, "#853953")).toBeNull();
    });

    it("sits after the PubPeer row", () => {
        const panel = createIndicatorPanel({doi: DOI});
        const pubpeer = deep(panel).querySelector("[data-flora-pubpeer-row]")!;
        expect(pubpeer.nextElementSibling!.hasAttribute("data-flora-reviews-row")).toBe(true);
    });
});
