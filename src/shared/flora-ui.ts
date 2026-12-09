// Recognising FLoRA's own injected UI.
//
// Two passes need this: DOI extraction (don't rescan the DOI our own pill
// prints) and the page's DOM listener (don't treat our own rendering as a page
// change and rescan in a loop).

export const FLORA_UI_SELECTOR = "[data-flora-ui]";

export const REFERENCE_ENTRY_ATTR = "data-flora-ref-processed";

const FLORA_OWNED_PARTS = [FLORA_UI_SELECTOR, '[id^="flora-"]'];

export const FLORA_OWNED_SELECTOR = FLORA_OWNED_PARTS.join(", ");

const FOCUS_STYLE_ID = "flora-focus-style";

// ORE's own roots: everything marked data-flora-ui, plus the injector's
// panels, which carry only an id. Listed by id, not `[id^="flora-"]`, so a
// host element that happens to use that prefix keeps its own hyphenation.
const HYPHEN_RESET_ROOTS = [
    FLORA_UI_SELECTOR,
    "#flora-banner-host",
    "#flora-setup-prompt",
    "#flora-sheets-modal",
    "#flora-pubpeer-panel",
];

export const FLORA_ROOT_SELECTOR = HYPHEN_RESET_ROOTS.join(", ");

export function ensureFocusStyle(): void {
    if (document.getElementById(FOCUS_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = FOCUS_STYLE_ID;
    const focused = FLORA_OWNED_PARTS.flatMap((part) => [
        `${part}:focus-visible`,
        `${part} :focus-visible`,
    ]);
    const suppressed = FLORA_OWNED_PARTS.map(
        (part) => `${part} :where(button, a):not(:focus-visible)`
    );
    // A host's `* { hyphens: auto }` would split words inside ORE ("open-ac-
    // cess"); shadow roots inherit the reset from their host.
    const owned = HYPHEN_RESET_ROOTS.flatMap((part) => [part, `${part} *`]);
    style.textContent =
        `${focused.join(", ")} { outline: 2px solid #853953; outline-offset: 2px; }`
        + `${suppressed.join(", ")} { outline: none !important; }`
        + `${owned.join(", ")} { hyphens: manual !important; -webkit-hyphens: manual !important; }`
        + "@keyframes flora-segment-pending { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }"
        + "@media (prefers-reduced-motion: reduce) { [data-flora-pending] * { animation: none !important; } }";
    (document.head ?? document.documentElement).appendChild(style);
}

export function owningElement(node: Node): Element | null {
    if (node.nodeType === Node.ELEMENT_NODE) return node as Element;
    if (node.nodeType === Node.TEXT_NODE) return node.parentElement;
    return null;
}

/** True for nodes FLoRA injected itself. */
export function isFloraOwnedNode(node: Node): boolean {
    const el = owningElement(node);
    if (!el) return true;
    // getAttribute, not el.id: a page can shadow that convenience property —
    // a <form> with a field named "id" exposes the field as el.id, and calling
    // startsWith on it throws. The attribute is what FLORA_OWNED_SELECTOR reads.
    if ((el.getAttribute("id") ?? "").startsWith("flora-")) return true;
    for (const c of el.classList) {
        if (c.startsWith("flora-")) return true;
    }
    // Nodes swapped into a pill when its async lookups land carry no flora-
    // class of their own — they are only identifiable by an ancestor's marker.
    return el.closest(FLORA_OWNED_SELECTOR) !== null;
}

/** True when a mutation is a real page change rather than FLoRA's own rendering. */
export function isExternalMutation(m: MutationRecord): boolean {
    if (m.addedNodes.length === 0) return false;
    if ((m.target as Element).closest?.(FLORA_OWNED_SELECTOR)) return false;
    for (const node of m.addedNodes) {
        if (!isFloraOwnedNode(node)) return true;
    }
    return false;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const SVG_PAINT = ["fill", "stroke", "stroke-width"] as const;

/**
 * Put ORE's light-DOM icons beyond the reach of page CSS.
 *
 * An svg's `width`, `height`, `fill` and `stroke` attributes are presentation
 * hints that any page rule overrides: `.chart svg { width: 760px }` or a reset
 * such as `svg { width: 100%; height: auto }` blows an 11 px pill icon up to
 * the page's size (#317), and `svg path { fill: currentColor }` fills a stroked
 * outline. Copied into important inline styles, the same values beat every
 * page rule. Children without their own paint inherit it from the icon rather
 * than from a page rule aimed at `path` or `circle`.
 *
 * Call it on anything that inserts svg markup outside a shadow root, including
 * after an icon is swapped through `innerHTML`.
 */
export function pinSvgs<T extends Element>(root: T): T {
    const nodes = [root, ...root.querySelectorAll("*")];
    for (const el of nodes) {
        if (el.namespaceURI !== SVG_NS) continue;
        const style = (el as SVGElement).style;
        const outermost = el.parentElement?.namespaceURI !== SVG_NS;
        if (el.localName === "svg") {
            for (const dim of ["width", "height"] as const) {
                const attr = el.getAttribute(dim)?.trim();
                const value = attr ? (/^\d+(\.\d+)?$/.test(attr) ? `${attr}px` : attr) : style.getPropertyValue(dim);
                if (value) style.setProperty(dim, value, "important");
            }
            if (outermost) {
                // Flex sizing stays the layout's own: the search panel's DOI icon
                // shrinks into a 12 px slot.
                for (const [prop, value] of [["min-width", "0"], ["min-height", "0"], ["max-width", "none"],
                    ["max-height", "none"]]) {
                    style.setProperty(prop, value, "important");
                }
            }
        }
        // Paint an attribute leaves unset is the svg default at the icon's
        // root and inherited below it, never a page rule's.
        for (const prop of SVG_PAINT) {
            const value = el.getAttribute(prop) ?? (style.getPropertyValue(prop) || (outermost ? "initial" : "inherit"));
            style.setProperty(prop, value, "important");
        }
        // `currentColor` follows the text colour ORE set on the icon's container.
        style.setProperty("color", style.getPropertyValue("color") || "inherit", "important");
    }
    return root;
}

/** Replace an element's content with svg markup, pinned against page CSS. */
export function setSvgIcon(el: Element, markup: string): void {
    el.innerHTML = markup;
    pinSvgs(el);
}
