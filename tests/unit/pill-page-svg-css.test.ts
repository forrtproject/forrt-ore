import {describe, it, expect, vi, beforeEach, afterEach} from "vitest";
import {createIndicatorPanel, createIndicatorPill} from "../../src/shared/indicator-pill";
import {pinSvgs} from "../../src/shared/flora-ui";
import type {DoiString} from "../../src/shared/types";

// Issue #317: an svg's width/height/fill attributes lose to any page rule, so
// `.chart svg { width: 760px }` blew the pill's 11 px icons up to 760 × 400.
// jsdom has no layout; the browser check is the `page-css-svg` visual fixture.

const DOI = "10.1234/x" as DoiString;
const SVG_NS = "http://www.w3.org/2000/svg";

function expectPinned(root: Element): void {
    const svgs = [...root.querySelectorAll("svg")];
    expect(svgs.length).toBeGreaterThan(0);
    for (const svg of svgs) {
        for (const dim of ["width", "height"] as const) {
            expect(svg.style.getPropertyValue(dim), `${dim} of ${svg.outerHTML.slice(0, 60)}`)
                .toBe(`${svg.getAttribute(dim)}px`);
            expect(svg.style.getPropertyPriority(dim)).toBe("important");
        }
    }
}

describe("light-DOM icons under page svg rules", () => {
    beforeEach(() => {
        vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        document.body.innerHTML = "";
    });

    it("sizes every pill icon inline, beyond the reach of page rules", () => {
        const pill = createIndicatorPill({doi: DOI});
        expectPinned(pill.querySelector('[role="button"]')!);
    });

    it("keeps the panel's copy icon pinned after it swaps to the check mark", () => {
        const panel = createIndicatorPanel({doi: DOI});
        document.body.appendChild(panel);
        expectPinned(panel);

        const copy = [...panel.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.title === "Copy DOI")!;
        copy.click();
        expect(copy.title).toBe("Copied");
        expectPinned(copy);
    });

    it("pins size, bounds and paint from the icon's own attributes", () => {
        const host = document.createElement("span");
        host.innerHTML =
            `<svg width="11" height="15" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6">` +
            `<path d="M0 0h12"/><circle cx="6" cy="6" r="2" fill="currentColor" stroke="none"/></svg>`;
        pinSvgs(host);
        const svg = host.querySelector("svg")!;
        const [path, circle] = svg.children as unknown as SVGElement[];

        expect(svg.namespaceURI).toBe(SVG_NS);
        for (const [prop, value] of [["width", "11px"], ["height", "15px"], ["min-width", "0"], ["max-width", "none"],
            ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.6"]]) {
            expect(svg.style.getPropertyValue(prop), prop).toBe(value);
            expect(svg.style.getPropertyPriority(prop), prop).toBe("important");
        }
        expect(path.style.getPropertyValue("fill"), "inherits the icon's paint, not a `svg path` rule").toBe("inherit");
        expect(circle.style.getPropertyValue("fill")).toBe("currentColor");
        expect(circle.style.getPropertyValue("stroke")).toBe("none");
        for (const el of [svg, path, circle]) expect(el.style.getPropertyValue("color"), "currentColor follows ORE's container").toBe("inherit");

        const filled = document.createElement("span");
        filled.innerHTML = `<svg width="14" height="14" fill="currentColor"><path d="M0 0h14"/></svg>`;
        const root = pinSvgs(filled).querySelector("svg")!;
        expect(root.style.getPropertyValue("stroke"), "no page `svg { stroke }` outline").toBe("initial");
    });
});
