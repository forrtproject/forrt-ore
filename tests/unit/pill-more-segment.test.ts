import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import type {ReviewState} from "../../src/shared/review-row";
import type {ReviewLink} from "../../src/shared/review-sources";
import type {RegisteredReport} from "../../src/shared/registered-reports";
import type {DoiString, LookupState, RetractionResponse} from "../../src/shared/types";

const mocks = vi.hoisted(() => ({reviews: vi.fn(), rr: vi.fn()}));
vi.mock("../../src/shared/pubpeer-api", () => ({lookupPubPeerForDoi: vi.fn(() => new Promise(() => {}))}));
vi.mock("../../src/shared/review-client", () => ({lookupReviewsForDoi: mocks.reviews}));
vi.mock("../../src/shared/registered-reports", async (importOriginal) => ({
    ...await importOriginal<typeof import("../../src/shared/registered-reports")>(),
    lookupRegisteredReport: mocks.rr,
}));

const DOI = "10.1234/more" as DoiString;
const REPORT: RegisteredReport = {key: "K1", stage: 2};
const review = (n: number): ReviewLink =>
    ({url: `https://zenodo.org/records/${n}`, source: "prereview", kind: "review", reviewedDoi: DOI, date: null});
const found = (...list: ReviewLink[]): ReviewState => ({reviews: list, incomplete: false});

let observed: Element[];
let fire: (target: Element) => void;

beforeEach(() => {
    vi.resetModules();
    document.body.innerHTML = "";
    observed = [];
    mocks.reviews.mockReset().mockReturnValue(new Promise(() => {}));
    mocks.rr.mockReset().mockReturnValue(new Promise(() => {}));
    vi.stubGlobal("IntersectionObserver", class {
        constructor(private callback: IntersectionObserverCallback) {
            fire = (target) => this.callback([{target, isIntersecting: true} as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        }
        observe(el: Element) { observed.push(el); }
        unobserve(el: Element) { observed = observed.filter((o) => o !== el); }
        disconnect() {}
    });
});
afterEach(async () => {
    document.body.innerHTML = "";
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    vi.unstubAllGlobals();
});

async function pill(options: {retraction?: RetractionResponse; presentation?: "marker"} = {}) {
    const module = await import("../../src/shared/indicator-pill");
    const wrapper = module.createIndicatorPill({doi: DOI, ...options});
    document.body.appendChild(wrapper);
    return {wrapper, module};
}

const face = (wrapper: HTMLElement) => wrapper.querySelector<HTMLElement>("[data-flora-segments]")!;
const more = (wrapper: HTMLElement) => wrapper.querySelector<HTMLElement>("[data-flora-more-segment]");

describe("lazy reviews and Registered Report lookups", () => {
    it("waits until the pill nears the viewport", async () => {
        const {wrapper} = await pill();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(mocks.reviews).not.toHaveBeenCalled();
        expect(mocks.rr).not.toHaveBeenCalled();

        fire(face(wrapper));
        expect(mocks.reviews).toHaveBeenCalledOnce();
        expect(mocks.rr).toHaveBeenCalledOnce();
    });

    it("starts on opening a pill never seen, and only once", async () => {
        const {wrapper} = await pill();
        face(wrapper).click();
        fire(face(wrapper));
        face(wrapper).click();
        expect(mocks.reviews).toHaveBeenCalledOnce();
        expect(mocks.rr).toHaveBeenCalledOnce();
    });

    it("shares one Registered Report answer between the face and the popover row", async () => {
        mocks.rr.mockResolvedValue(REPORT);
        const {wrapper} = await pill();
        fire(face(wrapper));
        await vi.waitFor(() => expect(more(wrapper)).not.toBeNull());
        face(wrapper).click();
        const root = wrapper.querySelector<HTMLElement>("[data-flora-popover]")!.shadowRoot!;
        expect(root.querySelector("[data-flora-rr-row]")!.textContent).not.toContain("Checking");
        expect(mocks.rr).toHaveBeenCalledOnce();
    });
});

describe("the +N segment", () => {
    it.each<[string, ReviewState, RegisteredReport | null, string | null]>([
        ["nothing extra", found(), null, null],
        ["peer reviews only", found(review(1), review(2), review(3)), null, "+1"],
        ["a Registered Report only", found(), REPORT, "+1"],
        ["both", found(review(1)), REPORT, "+2"],
        ["review links turned off", {reviews: [review(1)], incomplete: false, disabled: true}, null, null],
    ])("counts popover-only findings: %s", async (_, reviews, report, text) => {
        mocks.reviews.mockResolvedValue(reviews);
        mocks.rr.mockResolvedValue(report);
        const {wrapper} = await pill();
        fire(face(wrapper));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(more(wrapper)?.textContent ?? null).toBe(text);
    });

    it("sits last, after a 3px gap, with a squared start and round end", async () => {
        mocks.rr.mockResolvedValue(REPORT);
        const {wrapper} = await pill();
        fire(face(wrapper));
        await vi.waitFor(() => expect(more(wrapper)).not.toBeNull());
        const tail = more(wrapper)!;
        expect(face(wrapper).lastElementChild).toBe(tail);
        expect(tail.style.marginInlineStart).toBe("3px");
        expect(tail.style.borderStartStartRadius).toBe("4px");
        expect(tail.style.borderEndEndRadius).toBe("9999px");
    });

    it("names what it stands for to screen readers and on hover", async () => {
        mocks.reviews.mockResolvedValue(found(review(1)));
        mocks.rr.mockResolvedValue(REPORT);
        const {wrapper} = await pill();
        fire(face(wrapper));
        await vi.waitFor(() => expect(more(wrapper)).not.toBeNull());
        const phrase = "2 more findings in details: peer reviews, Registered Report";
        expect(face(wrapper).getAttribute("aria-label")).toContain(phrase);
        expect(more(wrapper)!.title).toBe(phrase);
        expect(more(wrapper)!.getAttribute("aria-hidden")).toBe("true");
    });

    it("names it in the marker's label too", async () => {
        mocks.rr.mockResolvedValue(REPORT);
        const {wrapper} = await pill({presentation: "marker"});
        fire(face(wrapper));
        await vi.waitFor(() => expect(more(wrapper)).not.toBeNull());
        expect(face(wrapper).getAttribute("aria-label")).toContain("1 more finding in details: Registered Report");
    });

    it("stays after a retraction notice that lands later", async () => {
        mocks.rr.mockResolvedValue(REPORT);
        const {wrapper, module} = await pill();
        fire(face(wrapper));
        await vi.waitFor(() => expect(more(wrapper)).not.toBeNull());
        const notice = {kind: "retraction", doi: "10.1234/notice", originDoi: DOI} as unknown as RetractionResponse;
        module.updateIndicatorPillBadges(document, new Map<DoiString, LookupState>(), () => [notice], "pills", undefined, {generation: () => 1});
        expect(wrapper.querySelector("[data-flora-notice-segment]")).not.toBeNull();
        expect(face(wrapper).lastElementChild).toBe(more(wrapper));
    });
});

describe("a stack of papers in one reference", () => {
    const OTHER = "10.1234/other" as DoiString;

    it("names the findings on the stack button, keeping its DOI list, and not on the inner pills", async () => {
        mocks.rr.mockImplementation(async (doi: DoiString) => doi === OTHER ? REPORT : null);
        const {createStackedIndicatorPill} = await import("../../src/shared/indicator-pill");
        const wrapper = createStackedIndicatorPill([{doi: DOI}, {doi: OTHER}]);
        document.body.appendChild(wrapper);
        const button = wrapper.querySelector<HTMLElement>("[role=button]")!;
        for (const strip of wrapper.querySelectorAll<HTMLElement>("[data-flora-segments]")) fire(strip);
        await vi.waitFor(() => expect(button.getAttribute("aria-label")).toContain("Registered Report"));

        expect(button.getAttribute("aria-label")).toBe(
            `2 papers in this reference: ${DOI}, ${OTHER}. ${OTHER}: 1 more finding in details: Registered Report. Press Enter for details.`);
        for (const strip of wrapper.querySelectorAll("[data-flora-segments]")) expect(strip.hasAttribute("aria-label")).toBe(false);
    });
});
