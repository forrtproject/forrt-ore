import {beforeEach, describe, expect, it, vi} from "vitest";
import type {DoiContext, DoiString, LookupState} from "../../src/shared/types";
import type {ReviewSummary} from "../../src/shared/review-links";
import {doi} from "../helpers";

const lookupReviewsForDoi = vi.fn<() => Promise<ReviewSummary>>();
const fetchOpenAccess = vi.fn();
vi.mock("../../src/shared/review-client", () => ({lookupReviewsForDoi: () => lookupReviewsForDoi()}));
vi.mock("../../src/shared/openaccess", async (original) => ({
    ...await original<typeof import("../../src/shared/openaccess")>(),
    fetchOpenAccess: () => fetchOpenAccess(),
}));

const ARTICLE = doi("10.1038/s41562-024-01841-8");
const NO_REVIEWS: ReviewSummary = {incomplete: false, reviews: []};
const REVIEWED: ReviewSummary = {
    incomplete: false,
    reviews: [{url: "https://zenodo.org/records/1", source: "prereview", kind: "review", reviewedDoi: ARTICLE, date: "2024-03-05"}],
};

function registeredReports(results: Record<string, unknown>, gate = Promise.resolve()): void {
    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async (msg: {type: string}) => {
        if (msg.type !== "FLORA_RR_CHECK") return undefined;
        await gate;
        return {type: "FLORA_RR_CHECK_RESULT", results};
    });
}

async function render(): Promise<HTMLElement> {
    const {renderSidePanel} = await import("../../src/content-general/injector");
    renderSidePanel([], [], new Map<DoiString, LookupState>([[ARTICLE, {status: "no-match"}]]),
        new Map<DoiString, DoiContext>([[ARTICLE, "article"]]), new Map(), [], "Article");
    return document.querySelector<HTMLElement>("[data-flora-panel-tab]")!;
}

async function finishWithNoFlags(): Promise<void> {
    const {finishTabProgress, noteNothingFound} = await import("../../src/shared/progress-tab");
    noteNothingFound([ARTICLE]);
    finishTabProgress();
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function expectColoured(tab: HTMLElement): void {
    expect(tab.style.background).toContain("#853953");
    expect(tab.hasAttribute("data-flora-tab-clear")).toBe(false);
    expect(tab.title).toBe("");
}

function expectGrey(tab: HTMLElement): void {
    expect(tab.style.background).toContain("#a8a2a6");
    expect(tab.hasAttribute("data-flora-tab-clear")).toBe(true);
}

describe("side tab colour", () => {
    beforeEach(() => {
        vi.resetModules();
        document.body.innerHTML = "";
        lookupReviewsForDoi.mockReset().mockResolvedValue(NO_REVIEWS);
        fetchOpenAccess.mockReset().mockResolvedValue(null);
        registeredReports({});
    });

    it.each([
        ["peer reviews", "review"],
        ["a Registered Report", "report"],
    ])("turns from grey to coloured when %s arrive after the page's checks finish", async (_label, kind) => {
        let release = (): void => {};
        const gate = new Promise<void>((resolve) => { release = resolve; });
        if (kind === "review") lookupReviewsForDoi.mockReturnValue(gate.then(() => REVIEWED));
        else registeredReports({[ARTICLE]: {key: "K1", stage: 2}}, gate);
        const tab = await render();
        await finishWithNoFlags();
        await settle();
        expectGrey(tab);

        release();
        await vi.waitFor(() => expectColoured(tab));
    });

    it.each([
        ["peer reviews", () => lookupReviewsForDoi.mockResolvedValue(REVIEWED)],
        ["a Registered Report", () => registeredReports({[ARTICLE]: {key: "K1", stage: 2}})],
    ])("is never greyed when %s arrive before the page's checks finish", async (_label, arrange) => {
        arrange();
        const tab = await render();
        await settle();
        await finishWithNoFlags();
        expectColoured(tab);
    });

    it("stays coloured after a later pass shows progress", async () => {
        lookupReviewsForDoi.mockResolvedValue(REVIEWED);
        const tab = await render();
        await settle();
        const {showTabProgress} = await import("../../src/shared/progress-tab");
        showTabProgress(0.5, "Checking");
        await finishWithNoFlags();
        expectColoured(tab);
    });

    it("stays grey when open access is all there is", async () => {
        fetchOpenAccess.mockResolvedValue({isOa: true, url: "https://example.org/paper.pdf"});
        const tab = await render();
        await finishWithNoFlags();
        await vi.waitFor(() => expect(document.querySelector('a[href="https://example.org/paper.pdf"]')).not.toBeNull());
        expectGrey(tab);
    });

    it("stays grey when review sources could not be checked and none were found", async () => {
        lookupReviewsForDoi.mockResolvedValue({incomplete: true, reviews: []});
        const tab = await render();
        await finishWithNoFlags();
        await vi.waitFor(() => expect(document.querySelector("[data-flora-panel-reviews]")).not.toBeNull());
        expectGrey(tab);
    });
});
