import {beforeEach, describe, expect, it, vi} from "vitest";
import {injectLooseDoiPills, resetLooseDoiPills, LOOSE_PILL_ATTR} from "../../src/content-general/loose-dois";
import {beginDomScanPass, extractDoiOccurrences} from "../../src/shared/doi-extractor";
import type {DoiContext, DoiString, LookupState} from "../../src/shared/types";

vi.mock("../../src/shared/review-client", () => ({lookupReviewsForDoi: vi.fn(() => new Promise(() => {}))}));
vi.mock("../../src/shared/pubpeer-api", () => ({lookupPubPeerForDoi: vi.fn().mockResolvedValue(null)}));
vi.mock("../../src/shared/settings", () => ({getSettings: vi.fn().mockResolvedValue({email: "test@example.com"})}));
vi.mock("../../src/shared/openaccess", () => ({fetchOpenAccess: vi.fn().mockResolvedValue(null), deferredOpenAccess: () => () => Promise.resolve(null)}));

const LOOSE = "10.1002/bdm.2178" as DoiString;
const pageState = new Map<DoiString, LookupState>();

function run(context: Map<DoiString, DoiContext>, noticed: Set<DoiString> = new Set()): number {
    beginDomScanPass();
    return injectLooseDoiPills({occurrences: extractDoiOccurrences(document), context, pageState, noticed});
}

const pills = () => document.querySelectorAll(`[${LOOSE_PILL_ATTR}]`);

beforeEach(() => {
    document.body.innerHTML = "";
    resetLooseDoiPills();
    pageState.clear();
});

describe("DOIs loose on a page, outside an article or reference list", () => {
    it("pills a DOI mentioned in ordinary prose", () => {
        document.body.innerHTML = `<p>See ${LOOSE} for the replication.</p>`;
        expect(run(new Map([[LOOSE, "other"]]))).toBe(1);
        expect(pills()[0].getAttribute("data-flora-doi")).toBe(LOOSE);
    });

    it("sits on its own row at the end of the paragraph, leaving the text unsplit", () => {
        document.body.innerHTML = `<p>See ${LOOSE} for the replication.</p>`;
        run(new Map([[LOOSE, "other"]]));
        const p = document.querySelector("p")!;
        const row = p.lastElementChild!;
        expect(row.classList.contains("flora-pill-row")).toBe(true);
        expect(row.contains(pills()[0])).toBe(true);
        expect(p.childNodes).toHaveLength(2);
        expect(p.firstChild!.textContent).toBe(`See ${LOOSE} for the replication.`);
    });

    it("puts a mention on a <br>-separated line right after that <br>", () => {
        document.body.innerHTML = `<p>Journal X<br>doi: ${LOOSE}<br>Next line</p>`;
        run(new Map([[LOOSE, "other"]]));
        const brs = document.querySelectorAll("br");
        expect(brs[1].nextElementSibling!.classList.contains("flora-pill-row")).toBe(true);
        expect(brs[0].nextSibling!.textContent).toBe(`doi: ${LOOSE}`);
    });

    it("keeps the pill out of a block-styled DOI link", () => {
        document.body.innerHTML = `<div><a href="https://doi.org/${LOOSE}" style="display:block">${LOOSE}</a></div>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.querySelector("a")!.contains(pills()[0])).toBe(false);
    });

    it("places the row after a flex container instead of inside it", () => {
        document.body.innerHTML = `<div id="wrap"><div style="display:flex"><span>Cite ${LOOSE}</span></div></div>`;
        run(new Map([[LOOSE, "other"]]));
        const flex = document.querySelector<HTMLElement>("[style]")!;
        expect(flex.querySelector(".flora-pill-row")).toBeNull();
        expect(flex.nextElementSibling!.classList.contains("flora-pill-row")).toBe(true);
    });

    it("keeps the row inside the body when the body itself is a flex container", () => {
        document.body.style.display = "flex";
        try {
            document.body.innerHTML = `<div style="display:flex"><span>Cite ${LOOSE}</span></div>`;
            run(new Map([[LOOSE, "other"]]));
            const row = document.querySelector(".flora-pill-row")!;
            expect(row.parentElement).toBe(document.body);
            expect(row.previousElementSibling).toBe(document.querySelector("body > div"));
        } finally {
            document.body.style.display = "";
        }
    });

    it("stops the line run at a block sibling", () => {
        document.body.innerHTML = `<div>Cite ${LOOSE} <span>inline</span><div>block</div>tail</div>`;
        run(new Map([[LOOSE, "other"]]));
        const outer = document.querySelector("div")!;
        const row = outer.querySelector(".flora-pill-row")!;
        expect(row.previousElementSibling!.tagName).toBe("SPAN");
        expect(row.nextElementSibling!.tagName).toBe("DIV");
    });

    it("shares one row between two DOIs in a paragraph", () => {
        const OTHER = "10.1002/other.9" as DoiString;
        document.body.innerHTML = `<p>See ${LOOSE} and ${OTHER} here.</p>`;
        run(new Map<DoiString, DoiContext>([[LOOSE, "other"], [OTHER, "other"]]));
        const rows = document.querySelectorAll(".flora-pill-row");
        expect(rows).toHaveLength(1);
        expect(rows[0].querySelectorAll(`[${LOOSE_PILL_ATTR}]`)).toHaveLength(2);
    });

    it("puts the pill below an arXiv-style link, after its inline-block tooltip", () => {
        document.body.innerHTML =
            `<table><tbody><tr><td>Cite as: <a href="https://doi.org/${LOOSE}">doi</a>` +
            `<span style="display:inline-block" class="tip">?</span></td></tr></tbody></table>`;
        run(new Map([[LOOSE, "other"]]));
        const td = document.querySelector("td")!;
        expect(td.lastElementChild!.classList.contains("flora-pill-row")).toBe(true);
        expect(td.querySelector("a")!.nextElementSibling!.className).toBe("tip");
    });

    it("keeps a trailing doi link at the end of a <br>-separated paragraph", () => {
        document.body.innerHTML =
            `<p>Title<br>Journal 2020<br>doi: <a href="https://doi.org/${LOOSE}">${LOOSE}</a></p>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.querySelector("p")!.lastElementChild!.classList.contains("flora-pill-row")).toBe(true);
    });

    it("places a flat [n] entry's pill after its <br>, before the next anchor", () => {
        document.body.innerHTML =
            `<div><a id="intRef1">[1]</a> Author. Title. ${LOOSE}<br><a id="intRef2">[2]</a> Next.</div>`;
        run(new Map([[LOOSE, "other"]]));
        const br = document.querySelector("br")!;
        expect(br.nextElementSibling!.classList.contains("flora-pill-row")).toBe(true);
        expect(br.nextElementSibling!.nextElementSibling!.id).toBe("intRef2");
    });

    it("skips an occurrence inside an entry the reference renderer owns", () => {
        document.body.innerHTML = `<ol><li data-flora-ref-processed="true">See ${LOOSE}</li></ol>`;
        expect(run(new Map([[LOOSE, "other"]]))).toBe(0);
    });

    it("leaves article and reference DOIs to their own renderers", () => {
        document.body.innerHTML = `<p>See ${LOOSE} here.</p>`;
        expect(run(new Map([[LOOSE, "article"]]))).toBe(0);
        expect(run(new Map([[LOOSE, "reference"]]))).toBe(0);
        expect(pills()).toHaveLength(0);
    });

    it("stands aside for a DOI that already carries a notice", () => {
        document.body.innerHTML = `<p>See ${LOOSE} here.</p>`;
        expect(run(new Map([[LOOSE, "other"]]), new Set([LOOSE]))).toBe(0);
    });

    it("never writes into a draft the reader is editing", () => {
        document.body.innerHTML =
            `<div contenteditable="true"><p>Citing ${LOOSE} in my draft.</p></div>` +
            `<textarea>Bibliography: ${LOOSE}</textarea>`;
        expect(run(new Map([[LOOSE, "other"]]))).toBe(0);
        expect(document.querySelector("textarea")!.value).toBe(`Bibliography: ${LOOSE}`);
    });

    it("pills each DOI once, however many passes run", () => {
        document.body.innerHTML = `<p>${LOOSE} and again ${LOOSE}.</p>`;
        const context = new Map<DoiString, DoiContext>([[LOOSE, "other"]]);
        expect(run(context)).toBe(1);
        expect(run(context)).toBe(0);
        expect(pills()).toHaveLength(1);
    });

    it("puts the pill back after an SPA wipes it", () => {
        document.body.innerHTML = `<p>See ${LOOSE} here.</p>`;
        const context = new Map<DoiString, DoiContext>([[LOOSE, "other"]]);
        run(context);
        document.body.innerHTML = `<p>See ${LOOSE} here.</p>`;
        expect(run(context), "the marker must not outlive the pill it tracked").toBe(1);
    });
});

describe("a mention that is a prefix of the primary DOI", () => {
    function runWithPrimary(doi: DoiString, primary: DoiString): number {
        document.body.innerHTML = `<p>Cited ${doi} here.</p>`;
        beginDomScanPass();
        return injectLooseDoiPills({
            occurrences: extractDoiOccurrences(document),
            context: new Map([[doi, "other"]]),
            pageState,
            noticed: new Set(),
            primary,
        });
    }

    it("skips a journal prefix of the primary", () => {
        expect(runWithPrimary("10.18559/ebr" as DoiString, "10.18559/ebr.2021.2.2" as DoiString)).toBe(0);
    });

    it("skips a versionless form of the primary", () => {
        expect(runWithPrimary("10.6084/m9.figshare.29863007" as DoiString, "10.6084/m9.figshare.29863007.v1" as DoiString)).toBe(0);
    });

    it("still pills an unrelated DOI", () => {
        expect(runWithPrimary(LOOSE, "10.18559/ebr.2021.2.2" as DoiString)).toBe(1);
    });

    it("does not skip a DOI that merely shares leading characters", () => {
        expect(runWithPrimary("10.1234/abc" as DoiString, "10.1234/abcd" as DoiString)).toBe(1);
    });

    it("skips the journal version in a medRxiv or bioRxiv Now published in note", () => {
        const published = "10.1038/s41562-024-01841-8";
        document.body.innerHTML = `<div id="pub_link" class="pub_jnl">Now published in <i>Nature Human Behaviour</i> doi: `
            + `<a href="https://doi.org/${published}" target="_blank">${published}</a></div>`;
        expect(run(new Map([[published as DoiString, "other"]]))).toBe(0);
    });
});

describe("related-works widgets", () => {
    const TITLE = "Replication of a seminal study on memory";
    const OTHER = "10.1111/other.2020.1" as DoiString;
    const withContext = (dois: DoiString[]) => new Map<DoiString, DoiContext>(dois.map((d) => [d, "other"]));

    beforeEach(() => {
        document.head.innerHTML = "";
    });

    function runOn(html: string, primary: DoiString | null = null): number {
        document.body.innerHTML = html;
        beginDomScanPass();
        return injectLooseDoiPills({
            occurrences: extractDoiOccurrences(document),
            context: withContext([OTHER, LOOSE]),
            pageState,
            noticed: new Set(),
            primary,
        });
    }

    it("skips a Wiley show-recommended list", () => {
        expect(runOn(`<div class="show-recommended"><ul><li><a href="https://doi.org/${OTHER}">Another paper</a></li></ul></div>`)).toBe(0);
    });

    it("skips a list under a Recommended Preprints label", () => {
        expect(runOn(`<section><h3>Recommended Preprints</h3><ul><li>Paper doi: ${OTHER}</li></ul></section>`)).toBe(0);
    });

    it("skips PubMed similar-articles and cited-by lists, also inside main", () => {
        const widgets = `<div id="similar-articles"><ul><li>${OTHER}</li></ul></div>
            <div class="citedby-articles"><ul><li>doi: ${LOOSE}</li></ul></div>`;
        expect(runOn(widgets)).toBe(0);
        expect(runOn(`<main>${widgets}</main>`)).toBe(0);
    });

    it("recognises a camelCase id", () => {
        expect(runOn(`<div id="relatedArticles"><p>${OTHER}</p></div>`)).toBe(0);
    });

    it("does not treat a related-class ancestor of the article title as a widget", () => {
        document.head.innerHTML = `<meta name="citation_title" content="${TITLE}">`;
        expect(runOn(`<div class="related-layout"><h1>${TITLE}</h1><p>See ${OTHER} for more.</p></div>`)).toBe(1);
    });

    it("pills a mention under a Related research data heading", () => {
        expect(runOn(`<section><h3>Related research data</h3><p>${OTHER}</p></section>`)).toBe(1);
    });

    it("keeps a reference list that sits inside a related container", () => {
        expect(runOn(`<div class="related-content"><ol class="references"><li>${OTHER}</li></ol></div>`)).toBe(1);
    });

    it("skips the primary DOI itself", () => {
        expect(runOn(`<p>Cite as ${OTHER}</p>`, OTHER)).toBe(0);
    });

    it("skips the OJS citations plugin list", () => {
        expect(runOn(`<div id="citation-plugin"><ul><li>${OTHER}</li></ul></div>`)).toBe(0);
    });
});

describe("DOIs mentioned only in page chrome", () => {
    const link = `<a href="https://doi.org/${LOOSE}">Paper (v1)</a>`;
    const rowOf = () => pills()[0].closest(".flora-pill-row")!;

    it("keeps the pill out of a sticky site nav and puts it above the first paragraph's column", () => {
        document.body.innerHTML =
            `<div class="nav-wrap" style="position:sticky;top:0"><nav style="display:flex"><div class="ext" style="display:flex">${link}</div></nav></div>`
            + `<main><div class="w"><p id="intro">Intro</p></div></main>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.querySelector(".nav-wrap")!.contains(pills()[0])).toBe(false);
        expect(document.getElementById("intro")!.previousElementSibling).toBe(rowOf());
    });

    it("never pins the row to the bare start of main", () => {
        document.body.innerHTML = `<nav>${link}</nav><main><div class="w"><h2 id="first">Section</h2></div></main>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.querySelector("main")!.firstElementChild!.classList.contains("flora-pill-row")).toBe(false);
        expect(document.getElementById("first")!.previousElementSibling).toBe(rowOf());
    });

    it("still places the pill below the nav, lined up with its content, when the page has no text block", () => {
        document.body.innerHTML = `<div id="bar" style="position:sticky;top:0"><nav>${link}</nav></div><div style="display:grid"><canvas></canvas></div>`;
        const bar = document.getElementById("bar")!;
        const logo = bar.querySelector("a")!;
        vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1200, 50));
        vi.spyOn(logo, "getBoundingClientRect").mockReturnValue(new DOMRect(235, 10, 80, 20));
        expect(run(new Map([[LOOSE, "other"]]))).toBe(1);
        expect(bar.nextElementSibling).toBe(rowOf());
        expect(bar.contains(pills()[0])).toBe(false);
        expect((rowOf() as HTMLElement).style.getPropertyValue("padding-inline-start")).toBe("235px");
    });

    it("prefers a list item in the content over falling back to the nav", () => {
        document.body.innerHTML = `<nav>${link}</nav><main><ul id="list"><li>Thing</li></ul></main>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.getElementById("list")!.previousElementSibling).toBe(rowOf());
    });

    it("puts the fallback row under the page heading, inside the content column", () => {
        document.body.innerHTML =
            `<header><nav>${link}</nav></header>`
            + `<main><div class="w"><p>Eyebrow</p><h1>Page title</h1><p>Lede</p></div></main>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.querySelector("h1")!.nextElementSibling).toBe(rowOf());
    });

    it("ignores a logo heading inside the site header", () => {
        document.body.innerHTML = `<header><h1>Site</h1><nav>${link}</nav></header><main><p id="body">Body</p></main>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.getElementById("body")!.previousElementSibling).toBe(rowOf());
    });

    it("pills the mention in the content when the nav links the same DOI", () => {
        document.body.innerHTML = `<nav>${link}</nav><main><h1>T</h1><p id="cite">Cite ${LOOSE} here.</p></main>`;
        run(new Map([[LOOSE, "other"]]));
        expect(pills()).toHaveLength(1);
        expect(document.getElementById("cite")!.contains(pills()[0])).toBe(true);
    });

    it("skips a site footer and the menu roles too", () => {
        document.body.innerHTML = `<div role="menubar">${link}</div><main><p id="body">Body</p></main><footer>${link}</footer>`;
        run(new Map([[LOOSE, "other"]]));
        expect(pills()).toHaveLength(1);
        expect(document.getElementById("body")!.previousElementSibling).toBe(rowOf());
    });

    it("leaves a fixed bar alone even without landmarks", () => {
        document.body.innerHTML = `<div id="bar" style="position:fixed;top:0"><span>${link}</span></div><div id="content"><p id="body">Body</p></div>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.getElementById("bar")!.contains(pills()[0])).toBe(false);
        expect(document.getElementById("body")!.previousElementSibling).toBe(rowOf());
    });

    it("gives only the first chrome-only DOI a fallback pill", () => {
        const older = "10.5281/zenodo.24766459" as DoiString;
        document.body.innerHTML =
            `<nav>${link}</nav><main><h1>Title</h1></main>`
            + `<footer>${link}<a href="https://doi.org/${older}">Preprint (v1)</a></footer>`;
        expect(run(new Map([[LOOSE, "other"], [older, "other"]]))).toBe(1);
        expect(pills()).toHaveLength(1);
        expect(pills()[0].getAttribute("data-flora-doi")).toBe(LOOSE);
    });

    it("keeps a single fallback pill across later scan passes", () => {
        const older = "10.5281/zenodo.24766459" as DoiString;
        document.body.innerHTML = `<nav>${link}</nav><main><h1>Title</h1></main><footer><a href="https://doi.org/${older}">v1</a></footer>`;
        const context = new Map<DoiString, DoiContext>([[LOOSE, "other"], [older, "other"]]);
        run(context);
        run(context);
        expect(pills()).toHaveLength(1);
    });

    it("still pills a content mention next to the fallback pill", () => {
        const cited = "10.1038/s41562-024-01841-8" as DoiString;
        document.body.innerHTML = `<nav>${link}</nav><main><h1>Title</h1><p id="cite">See ${cited}.</p></main>`;
        expect(run(new Map([[LOOSE, "other"], [cited, "other"]]))).toBe(2);
        expect(document.getElementById("cite")!.querySelector(`[data-flora-doi="${cited}"]`)).not.toBeNull();
    });

    it("drops below a flex row that holds the nav instead of becoming a flex item beside it", () => {
        document.body.innerHTML = `<div id="top" style="display:flex"><nav>${link}</nav><div>Search</div></div><div style="display:grid"><canvas></canvas></div>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.getElementById("top")!.nextElementSibling).toBe(rowOf());
    });

    it("lines the row up with the nav's content when the nav is not the first item of its flex row", () => {
        document.body.innerHTML = `<div id="top" style="display:flex"><div>Logo</div><nav>${link}</nav></div><div style="display:grid"><canvas></canvas></div>`;
        const top = document.getElementById("top")!;
        const nav = top.querySelector("nav")!;
        vi.spyOn(top, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1200, 50));
        vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 0, 900, 50));
        vi.spyOn(nav.querySelector("a")!, "getBoundingClientRect").mockReturnValue(new DOMRect(335, 10, 80, 20));
        run(new Map([[LOOSE, "other"]]));
        expect((rowOf() as HTMLElement).style.getPropertyValue("padding-inline-start")).toBe("335px");
    });

    it("measures the inset from the edge the row's own direction starts at, not the nav bar's", () => {
        document.body.innerHTML = `<div id="top" style="display:flex;direction:rtl"><nav>${link}</nav></div><div style="display:grid"><canvas></canvas></div>`;
        const top = document.getElementById("top")!;
        vi.spyOn(top, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1200, 50));
        vi.spyOn(top.querySelector("a")!, "getBoundingClientRect").mockReturnValue(new DOMRect(335, 10, 80, 20));
        run(new Map([[LOOSE, "other"]]));
        expect((rowOf() as HTMLElement).style.getPropertyValue("padding-inline-start")).toBe("335px");
    });

    it("keeps the visible nav fallback over a hidden mention in the content", () => {
        document.body.innerHTML = `<nav>${link}</nav><main><h1>T</h1><div id="tab" hidden><p id="cite">Cite ${LOOSE}.</p></div></main>`;
        run(new Map([[LOOSE, "other"]]));
        expect(pills()).toHaveLength(1);
        expect(document.getElementById("tab")!.contains(pills()[0])).toBe(false);
        expect(document.querySelector("h1")!.nextElementSibling).toBe(rowOf());
    });

    it("passes over hidden headings and blocks when choosing the fallback spot", () => {
        document.body.innerHTML =
            `<nav>${link}</nav><main><div style="display:none"><h1>Old</h1><p>Old</p></div>`
            + `<p style="visibility:hidden">Ghost</p><p id="body">Body</p></main>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.getElementById("body")!.previousElementSibling).toBe(rowOf());
    });

    it("still pills a DOI in a header that belongs to an article", () => {
        document.body.innerHTML = `<article><header><p id="cite">Cite ${LOOSE}</p></header></article>`;
        run(new Map([[LOOSE, "other"]]));
        expect(document.getElementById("cite")!.contains(pills()[0])).toBe(true);
    });
});
