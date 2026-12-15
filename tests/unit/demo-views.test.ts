import {readFileSync} from "node:fs";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

const page = new DOMParser().parseFromString(readFileSync("docs/demo.html", "utf8"), "text/html");
for (const script of page.querySelectorAll("script")) script.remove();
const body = page.body.innerHTML;

async function open(search: string): Promise<void> {
    history.replaceState(null, "", `/demo.html${search}`);
    await import("../../src/demo/index");
}

const shown = () => [...document.querySelectorAll<HTMLElement>("main")].filter((view) => !view.hidden).map(({id}) => id);
const card = () => document.getElementById("flora-sheets-modal");
const reopen = () => document.querySelector<HTMLButtonElement>("[data-reopen]")!;
const selected = () => [...document.querySelectorAll<HTMLElement>("tr.selected")].map((row) => row.dataset.doi);

describe("the website demo's views", () => {
    const realChrome = globalThis.chrome;
    const realFetch = globalThis.fetch;
    let listeners: AbortController;

    beforeEach(() => {
        vi.resetModules();
        listeners = new AbortController();
        const add = document.addEventListener.bind(document);
        vi.spyOn(document, "addEventListener").mockImplementation((type: string, listener: never, options?: unknown) => {
            add(type, listener, options as boolean);
            listeners.signal.addEventListener("abort", () => document.removeEventListener(type, listener, options as boolean));
        });
        vi.spyOn(window, "scrollBy").mockImplementation(() => {});
        document.body.innerHTML = body;
    });

    afterEach(() => {
        listeners.abort();
        vi.restoreAllMocks();
        globalThis.chrome = realChrome;
        globalThis.fetch = realFetch;
        document.body.innerHTML = "";
        history.replaceState(null, "", "/");
    });

    it.each(["", "?view=article", "?view=unknown", "?view=toString"])("shows the article for %j", async (search) => {
        await open(search);
        expect(shown()).toEqual(["article"]);
        for (const slot of document.querySelectorAll("[data-pill]")) expect(slot.childElementCount).toBe(1);
        const report = document.getElementById("flora-pubpeer-panel")!;
        expect(report.textContent).toContain("Assessing the Robustness of Power Posing");
        expect(report.querySelector('[title="Download this report as a PDF"]')).toBeNull();
    });

    it("shows a panel beside every search result", async () => {
        await open("?view=search");
        expect(shown()).toEqual(["search"]);
        const slots = [...document.querySelectorAll("[data-panel]")];
        expect(slots).toHaveLength(3);
        for (const slot of slots) expect(slot.querySelector("[data-flora-panel]")).not.toBeNull();
    });

    it.each([".flora-modal-close", ".flora-modal-dismiss", ".flora-modal-snooze"])(
        "offers the sheet card again after %s", async (button) => {
            await open("?view=sheet");
            expect(shown()).toEqual(["sheet"]);
            expect(reopen().hidden).toBe(true);

            card()!.querySelector<HTMLElement>(button)!.click();
            expect(card()).toBeNull();
            expect(reopen().hidden).toBe(false);
            expect(document.activeElement).toBe(reopen());

            reopen().click();
            expect(card()).not.toBeNull();
            expect(reopen().hidden).toBe(true);
        });

    it("goes to the row a notice names, one at a time, without changing the address", async () => {
        await open("?view=sheet");
        const address = location.href;
        const links = [...card()!.querySelectorAll<HTMLElement>("[data-flora-sheet-row]")];
        expect(links.map((link) => link.textContent)).toEqual(["Go to row 3", "Go to row 5"]);

        links[0].click();
        expect(selected()).toEqual(["10.1016/s0140-6736(20)31180-6"]);
        links[1].click();
        expect(selected()).toEqual(["10.1177/0956797611432497"]);
        expect(window.scrollBy).toHaveBeenCalledTimes(2);
        expect(location.href).toBe(address);
    });
});
