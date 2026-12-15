import {readFileSync} from "node:fs";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

const script = readFileSync("docs/try-it.js", "utf8");
const page = new DOMParser().parseFromString(readFileSync("docs/index.html", "utf8"), "text/html");
const section = page.getElementById("try-it")!.outerHTML;

const NAMES = ["article", "search", "sheet"];
const tab = (name: string) => document.getElementById(`demo-tab-${name}`) as HTMLButtonElement;
const view = (name: string) => document.getElementById(`demo-${name}`)!;
const frames = (name: string) => [...view(name).querySelectorAll("iframe")].map((frame) => frame.getAttribute("src"));
const press = (name: string, key: string) => {
    const event = new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true});
    tab(name).dispatchEvent(event);
    return event;
};

function expectSelected(selected: string): void {
    for (const name of NAMES) {
        expect(tab(name).getAttribute("aria-selected")).toBe(String(name === selected));
        expect(tab(name).tabIndex).toBe(name === selected ? 0 : -1);
        expect(view(name).hidden).toBe(name !== selected);
    }
    expect(frames(selected)).toEqual([`demo.html?view=${selected}`]);
}

describe("the website's Try it tabs", () => {
    let scrolledNear: (isIntersecting: boolean) => void;
    const disconnect = vi.fn();
    const observe = vi.fn();

    beforeEach(() => {
        disconnect.mockClear();
        observe.mockClear();
        vi.stubGlobal("IntersectionObserver", class {
            disconnect = disconnect;
            observe = observe;
            constructor(callback: (entries: object[], observer: object) => void) {
                scrolledNear = (isIntersecting) => callback([{isIntersecting}], this);
            }
        });
        document.body.innerHTML = section;
        new Function(script)();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        document.body.innerHTML = "";
    });

    it("replaces the still picture and loads nothing until the section is near", () => {
        expect(document.querySelector<HTMLElement>(".demo")!.hidden).toBe(false);
        expect(document.querySelector<HTMLElement>(".demo-still")!.hidden).toBe(true);
        expect(observe.mock.calls).toEqual([[document.querySelector(".demo")]]);
        scrolledNear(false);
        expect(document.querySelector("iframe")).toBeNull();
        expect(disconnect).not.toHaveBeenCalled();
        scrolledNear(true);
        expectSelected("article");
        expect(disconnect).toHaveBeenCalledOnce();
    });

    it("loads the tab chosen before the section came near", () => {
        tab("sheet").click();
        scrolledNear(true);
        expectSelected("sheet");
        expect(frames("article")).toEqual([]);
    });

    it("selects a tab on click", () => {
        tab("search").click();
        expectSelected("search");
    });

    it.each([
        ["article", "ArrowRight", "search"],
        ["sheet", "ArrowRight", "article"],
        ["article", "ArrowLeft", "sheet"],
        ["search", "ArrowLeft", "article"],
        ["sheet", "Home", "article"],
        ["article", "End", "sheet"],
    ])("moves from %s with %s to %s", (from, key, to) => {
        tab(from).click();
        expect(press(from, key).defaultPrevented).toBe(true);
        expectSelected(to);
        expect(document.activeElement).toBe(tab(to));
    });

    it("leaves other keys alone", () => {
        tab("article").click();
        expect(press("article", "Tab").defaultPrevented).toBe(false);
        expectSelected("article");
    });

    it("keeps a panel's frame when it is revisited", () => {
        tab("search").click();
        const frame = view("search").querySelector("iframe");
        tab("sheet").click();
        tab("search").click();
        expectSelected("search");
        expect(view("search").querySelector("iframe")).toBe(frame);
    });
});
