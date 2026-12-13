import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {deep} from "../helpers";

const reviews = vi.hoisted(() => ({lookup: vi.fn()}));
vi.mock("../../src/shared/pubpeer-api", () => ({lookupPubPeerForDoi: vi.fn(() => new Promise(() => {}))}));
vi.mock("../../src/shared/review-client", () => ({lookupReviewsForDoi: reviews.lookup}));

import {createIndicatorPanel, createIndicatorPill} from "../../src/shared/indicator-pill";
import {buildReviewRow, type ReviewState} from "../../src/shared/review-row";
import type {ReviewLink} from "../../src/shared/review-sources";
import type {DoiString} from "../../src/shared/types";

const DOI = "10.7554/elife.1" as DoiString;
const PREPRINT = "10.1101/2024.01.01.1" as DoiString;

function review(n: number, overrides: Partial<ReviewLink> = {}): ReviewLink {
    return {url: `https://zenodo.org/records/${n}`, source: "prereview", kind: "review", reviewedDoi: DOI, date: null, ...overrides};
}
const found = (...list: ReviewLink[]): ReviewState => ({reviews: list, incomplete: false});
const toggleOf = (row: ParentNode) => row.querySelector<HTMLElement>("[data-flora-reviews-toggle]");
const listOf = (row: ParentNode) => row.querySelector<HTMLElement>("[data-flora-reviews-list]");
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

describe("the pill face", () => {
    it("has no Reviews segment, even once reviews are found", async () => {
        reviews.lookup.mockResolvedValue(found(review(1), review(2), review(3)));
        const pill = createIndicatorPill({doi: DOI});
        document.body.appendChild(pill);
        deep(pill).querySelector<HTMLElement>("[role=button]")!.click();
        await vi.waitFor(() => expect(reviews.lookup).toHaveBeenCalled());
        await new Promise((r) => setTimeout(r, 0));
        const labels = [...deep(pill).querySelectorAll("[data-flora-segment-label]")].map((l) => l.textContent);
        expect(labels).not.toContain("Reviews");
        expect(deep(pill).querySelector("[data-flora-reviews-segment], [data-flora-reviews-segment-slot]")).toBeNull();
    });
});

describe("the Peer reviews row", () => {
    it.each<[ReviewState, string]>([
        ["pending", "Checking…"],
        ["cancelled", "Not checked"],
        ["unavailable", "Unavailable"],
        [found(), "No public reviews found"],
        [found(review(1)), "1 PREreview"],
        [found(review(1), review(2)), "2 PREreviews"],
        [found(review(1, {source: "crossref"})), "1 journal review"],
        [found(review(1, {source: "crossref"}), review(2, {source: "crossref"}), review(3)), "2 journal reviews · 1 PREreview"],
        [{reviews: [], incomplete: true}, "Unavailable"],
    ])("subtitles %j as %s", (state, subtitle) => {
        const row = buildReviewRow(state, DOI, false);
        expect(row.textContent).toContain("Peer reviews");
        expect(subtitleOf(row)).toBe(subtitle);
    });

    it("notes sources it could not check alongside what it found", () => {
        const row = buildReviewRow({reviews: [review(1)], incomplete: true}, DOI, false);
        expect(subtitleOf(row)).toBe("1 PREreview");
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
        expect(text.indexOf("PREreview community reviews")).toBeLessThan(text.indexOf("Published by the journal"));
    });

    it("names the source even when every review comes from the journal", () => {
        const row = buildReviewRow(found(
            review(1, {source: "crossref", url: "https://doi.org/10.1/r1"}),
            review(2, {source: "crossref", kind: "decision", url: "https://doi.org/10.1/r2"}),
        ), DOI, false);
        expect(row.textContent).toContain("Published by the journal");
        expect(row.textContent).not.toContain("PREreview");
        expect(row.querySelectorAll("a")).toHaveLength(2);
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

    it("does not call a Cold Spring Harbor journal article a preprint", () => {
        const row = buildReviewRow(found(review(1, {reviewedDoi: "10.1101/gr.277335.122" as DoiString})), DOI, false);
        expect(row.querySelector("a")!.textContent).toContain("Review of another version");
    });

    it("shows the count and keeps the list folded behind an arrow", () => {
        const row = buildReviewRow(found(...Array.from({length: 7}, (_, i) => review(i))), DOI, false);
        expect(subtitleOf(row)).toBe("7 PREreviews");
        const toggle = toggleOf(row)!;
        expect(toggle.textContent).toBe("▾");
        expect(toggle.getAttribute("role")).toBe("button");
        expect(toggle.getAttribute("aria-label")).toBe("List of reviews");
        expect(toggle.tabIndex).toBe(0);
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        expect(toggle.getAttribute("aria-controls")).toBe(listOf(row)!.id);
        expect(listOf(row)!.style.display).toBe("none");
    });

    it("unfolds every review on click and folds them again", () => {
        const row = buildReviewRow(found(...Array.from({length: 7}, (_, i) => review(i))), DOI, false);
        const toggle = toggleOf(row)!;
        toggle.click();
        expect(listOf(row)!.style.display).toBe("flex");
        expect(toggle.textContent).toBe("▴");
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
        expect(listOf(row)!.querySelectorAll("a")).toHaveLength(7);
        expect(row.textContent).not.toContain("more review");
        toggle.click();
        expect(listOf(row)!.style.display).toBe("none");
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
    });

    it.each(["Enter", " "])("unfolds from the keyboard with %j", (key) => {
        const row = buildReviewRow(found(review(1)), DOI, false);
        toggleOf(row)!.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true}));
        expect(listOf(row)!.style.display).toBe("flex");
    });

    it.each<ReviewState>(["pending", "unavailable", "cancelled", {reviews: [], incomplete: false}])("has no arrow when there is nothing to list (%j)", (state) => {
        expect(toggleOf(buildReviewRow(state, DOI, false))).toBeNull();
    });

    it("caps a long list's height with its own scroll area", () => {
        const row = buildReviewRow(found(...Array.from({length: 30}, (_, i) => review(i))), DOI, false);
        expect(listOf(row)!.style.maxHeight).toBe("240px");
        expect(listOf(row)!.style.overflowY).toBe("auto");
    });

    it("moves the popover when the opened list makes it taller", async () => {
        reviews.lookup.mockResolvedValue(found(review(1), review(2)));
        const pill = createIndicatorPill({doi: DOI});
        document.body.appendChild(pill);
        const face = deep(pill).querySelector<HTMLElement>("[role=button]")!;
        const popover = deep(pill).querySelector<HTMLElement>("[data-flora-popover]")!;
        vi.spyOn(face, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 700, 100, 20));
        let height = 50;
        vi.spyOn(popover, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 200, height));
        face.click();
        await vi.waitFor(() => expect(toggleOf(popover.shadowRoot!)).not.toBeNull());
        const before = popover.style.top;

        height = 400;
        toggleOf(popover.shadowRoot!)!.click();
        expect(popover.style.top).not.toBe(before);
        expect(parseFloat(popover.style.top) + 400).toBeLessThanOrEqual(window.innerHeight);
    });

    it("keeps focus and the card open when the arrow is used inside the popover", async () => {
        reviews.lookup.mockResolvedValue(found(review(1), review(2)));
        const pill = createIndicatorPill({doi: DOI});
        document.body.appendChild(pill);
        deep(pill).querySelector<HTMLElement>("[role=button]")!.click();
        const root = deep(pill).querySelector<HTMLElement>("[data-flora-popover]")!.shadowRoot!;
        await vi.waitFor(() => expect(toggleOf(root)).not.toBeNull());
        const toggle = toggleOf(root)!;
        toggle.focus();
        toggle.click();
        expect(listOf(root)!.style.display).toBe("flex");
        expect(root.activeElement).toBe(toggle);
        expect(deep(pill).querySelector("[role=button]")!.getAttribute("aria-expanded")).toBe("true");
    });

    it.each<ReviewState>([
        "unavailable", "cancelled", {reviews: [], incomplete: true}, {reviews: [review(1)], incomplete: true},
    ])("offers a Retry when %j", (state) => {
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
    it("waits for a pill's card to open before looking reviews up", async () => {
        const pill = createIndicatorPill({doi: DOI});
        document.body.appendChild(pill);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(reviews.lookup).not.toHaveBeenCalled();

        const face = deep(pill).querySelector<HTMLElement>("[role=button]")!;
        face.click();
        expect(reviews.lookup).toHaveBeenCalledOnce();
        face.click();
        face.click();
        expect(reviews.lookup).toHaveBeenCalledOnce();
    });

    it("looks reviews up straight away in an always-open panel", () => {
        createIndicatorPanel({doi: DOI});
        expect(reviews.lookup).toHaveBeenCalledOnce();
    });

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

    it("drops the row when review links are turned off", async () => {
        let resolve!: (summary: ReviewState) => void;
        reviews.lookup.mockReturnValue(new Promise((r) => { resolve = r; }));
        const panel = createIndicatorPanel({doi: DOI});
        const row = () => deep(panel).querySelector<HTMLElement>("[data-flora-reviews-row]")!;
        expect(row().textContent).toContain("Peer reviews");
        resolve({reviews: [], incomplete: false, disabled: true});
        await vi.waitFor(() => expect(row().style.display).toBe("none"));
        expect(row().textContent).toBe("");
    });

    it("sits after the PubPeer row", () => {
        const panel = createIndicatorPanel({doi: DOI});
        const pubpeer = deep(panel).querySelector("[data-flora-pubpeer-row]")!;
        expect(pubpeer.nextElementSibling!.hasAttribute("data-flora-reviews-row")).toBe(true);
    });
});
