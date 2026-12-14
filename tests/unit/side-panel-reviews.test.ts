import {beforeEach, describe, expect, it, vi} from "vitest";
import type {DoiContext, DoiString, LookupState} from "../../src/shared/types";
import type {ReviewSummary} from "../../src/shared/review-links";
import type {ReviewLink} from "../../src/shared/review-sources";
import {doi, mockResult} from "../helpers";

const lookupReviewsForDoi = vi.fn<(doi: DoiString) => Promise<ReviewSummary>>();
const lookupSignals: Array<AbortSignal | null | undefined> = [];
vi.mock("../../src/shared/review-client", () => ({
    lookupReviewsForDoi: (d: DoiString, signal?: AbortSignal | null) => {
        lookupSignals.push(signal);
        return lookupReviewsForDoi(d);
    },
}));

const ARTICLE = doi("10.1038/s41562-024-01841-8");
const PREPRINT = doi("10.1101/2023.06.20.23291651");

function link(overrides: Partial<ReviewLink>): ReviewLink {
    return {url: "https://zenodo.org/records/1", source: "prereview", kind: "review", reviewedDoi: ARTICLE, date: "2024-03-05", ...overrides};
}

async function render() {
    const {renderSidePanel} = await import("../../src/content-general/injector");
    const state = new Map<DoiString, LookupState>([[ARTICLE, {status: "matched", result: mockResult(), source: "extracted"}]]);
    const context = new Map<DoiString, DoiContext>([[ARTICLE, "article"]]);
    renderSidePanel([], [], state, context, new Map(), [], "Article");
}

const section = () => document.querySelector<HTMLElement>("[data-flora-panel-reviews]");

describe("Peer reviews in the side panel", () => {
    beforeEach(() => {
        vi.resetModules();
        document.body.innerHTML = "";
        lookupReviewsForDoi.mockReset();
        (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockReset();
    });

    it("lists every review of the article, grouped by source, with links", async () => {
        lookupReviewsForDoi.mockResolvedValue({
            incomplete: false,
            reviews: [
                link({url: "https://zenodo.org/records/1", reviewedDoi: PREPRINT}),
                link({url: "https://zenodo.org/records/2"}),
                link({url: "https://doi.org/10.1/r3", source: "crossref", kind: "decision"}),
            ],
        });
        await render();

        await vi.waitFor(() => expect(section()).not.toBeNull());
        expect(lookupReviewsForDoi).toHaveBeenCalledWith(ARTICLE);
        expect(lookupSignals.at(-1), "independent of the page scan's cancellation").toBeNull();
        const text = section()!.textContent!;
        expect(text).toContain("Peer reviews (3)");
        expect(text.indexOf("PREreview community reviews")).toBeLessThan(text.indexOf("Published by the journal"));
        const tallies = [...section()!.querySelectorAll("[data-flora-review-source]")]
            .map((h) => [h.getAttribute("data-flora-review-source"), h.querySelector("[data-flora-review-tally]")?.textContent]);
        expect(tallies).toEqual([["prereview", "· 2"], ["crossref", "· 1"]]);
        expect(text).toContain("Review of the preprint");
        expect(text).toContain("Editor's decision");
        const links = [...section()!.querySelectorAll("a")];
        expect(links.map((a) => a.href)).toEqual([
            "https://zenodo.org/records/1",
            "https://zenodo.org/records/2",
            "https://doi.org/10.1/r3",
        ]);
        expect(links.every((a) => a.target === "_blank" && a.rel.includes("noopener"))).toBe(true);
    });

    it("numbers a kind only when it appears more than once, and names the version once", async () => {
        lookupReviewsForDoi.mockResolvedValue({
            incomplete: false,
            reviews: [
                link({url: "https://zenodo.org/records/1", reviewedDoi: PREPRINT}),
                link({url: "https://zenodo.org/records/2", reviewedDoi: PREPRINT}),
                link({url: "https://doi.org/10.1/r3", source: "crossref"}),
            ],
        });
        await render();

        await vi.waitFor(() => expect(section()).not.toBeNull());
        const labels = [...section()!.querySelectorAll("a")].map((a) => a.textContent);
        expect(labels.map((l) => l!.replace(/ ↗.*/, ""))).toEqual(["Review 1", "Review 2", "Review"]);
        expect(section()!.textContent!.match(/Review of the preprint/g)).toHaveLength(1);
        expect(section()!.textContent).toContain(PREPRINT);
    });

    it("names the journal as the source even when it is the only one", async () => {
        lookupReviewsForDoi.mockResolvedValue({
            incomplete: false,
            reviews: [link({source: "crossref", url: "https://doi.org/10.1/r1"}), link({source: "crossref", kind: "decision", url: "https://doi.org/10.1/r2"})],
        });
        await render();

        await vi.waitFor(() => expect(section()).not.toBeNull());
        expect(section()!.textContent).toContain("Published by the journal");
        expect(section()!.textContent).not.toContain("PREreview");
        expect(section()!.querySelectorAll("a")).toHaveLength(2);
        expect(section()!.querySelector("[data-flora-review-tally]")).toBeNull();
    });

    it("orders a journal's records by kind, shows every one, and gives the shared date once", async () => {
        const record = (n: number, kind: ReviewLink["kind"]) =>
            link({source: "crossref", kind, url: `https://doi.org/10.1/r${n}`, date: "2026-07-03"});
        lookupReviewsForDoi.mockResolvedValue({
            incomplete: false,
            reviews: [record(1, "review"), record(2, "review"), record(3, "decision"), record(4, "decision"),
                record(5, "review"), record(6, "review"), record(7, "response")],
        });
        await render();

        await vi.waitFor(() => expect(section()).not.toBeNull());
        const chips = [...section()!.querySelectorAll("a")];
        expect(chips.map((a) => a.textContent!.replace(/ ↗.*/, ""))).toEqual([
            "Review 1", "Review 2", "Review 3", "Review 4", "Editor's decision 1", "Editor's decision 2", "Author response",
        ]);
        expect(chips.map((a) => a.href.slice(-2))).toEqual(["r1", "r2", "r5", "r6", "r3", "r4", "r7"]);
        expect(section()!.querySelector("button")).toBeNull();
        const date = new Intl.DateTimeFormat(undefined, {year: "numeric", month: "short", day: "numeric", timeZone: "UTC"})
            .format(new Date("2026-07-03"));
        expect(section()!.textContent!.split(date)).toHaveLength(2);
        expect(chips.every((a) => a.title === date)).toBe(true);
    });

    it("keeps an empty but incomplete result apart from a confirmed no-match", async () => {
        lookupReviewsForDoi.mockResolvedValue({incomplete: true, reviews: []});
        await render();

        await vi.waitFor(() => expect(section()).not.toBeNull());
        expect(section()!.textContent).toContain("Peer reviews");
        expect(section()!.textContent).not.toContain("(0)");
        expect(section()!.textContent).toContain("Some sources could not be checked, so reviews may be missing");
        expect(section()!.querySelectorAll("a")).toHaveLength(0);
    });

    it("says when some sources could not be checked", async () => {
        lookupReviewsForDoi.mockResolvedValue({incomplete: true, reviews: [link({})]});
        await render();

        await vi.waitFor(() => expect(section()).not.toBeNull());
        expect(section()!.textContent).toContain("Some sources could not be checked");
    });

    it.each([
        ["no reviews", () => Promise.resolve<ReviewSummary>({incomplete: false, reviews: []})],
        ["the setting off", () => Promise.resolve<ReviewSummary>({incomplete: false, reviews: [], disabled: true})],
        ["a failed lookup", () => Promise.reject(new Error("offline"))],
    ])("adds no section with %s", async (_label, result: () => Promise<ReviewSummary>) => {
        lookupReviewsForDoi.mockImplementation(result);
        await render();

        await vi.waitFor(() => expect(lookupReviewsForDoi).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(section()).toBeNull();
    });

    it("does not look anything up without an article DOI", async () => {
        const {renderSidePanel} = await import("../../src/content-general/injector");
        renderSidePanel([], [{doi: doi("10.1/ref"), title: "Ref"}], new Map(), new Map(), new Map(), [], "Article");
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(lookupReviewsForDoi).not.toHaveBeenCalled();
    });
});
