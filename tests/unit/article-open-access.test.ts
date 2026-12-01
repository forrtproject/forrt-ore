import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {_resetArticleOpenAccessForTesting, articleOpenAccess} from "../../src/shared/article-open-access";
import type {OpenAccessStatus} from "../../src/shared/openaccess";

const DOI = "10.1073/pnas.1211645109";
const DOI_LINK = {url: `https://doi.org/${DOI}`, label: "Publisher", version: "published", isPdf: false};
const REPO = {url: "https://europepmc.org/articles/pmc123.pdf", label: "Europe PMC", version: "accepted", isPdf: true};

function status(...locations: typeof DOI_LINK[]): Promise<OpenAccessStatus> {
    return Promise.resolve({isOa: true, url: locations[0]?.url ?? null, locations});
}

function page(doi: string | null = DOI): Document {
    const doc = document.implementation.createHTMLDocument("article");
    if (doi) {
        const meta = doc.createElement("meta");
        meta.name = "citation_doi";
        meta.content = doi;
        doc.head.appendChild(meta);
    }
    return doc;
}

function doiOrgSends(target: string | null): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
        responseCode: 1,
        values: target ? [{type: "URL", data: {value: target}}] : [],
    })));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
}

describe("main-article open access", () => {
    beforeEach(() => _resetArticleOpenAccessForTesting());
    afterEach(() => vi.unstubAllGlobals());

    it("drops a doi.org link that leads back to the site the reader is on", async () => {
        const fetchMock = doiOrgSends(`https://www.pnas.org/doi/full/${DOI}`);

        const oa = await articleOpenAccess(DOI, `https://www.pnas.org/doi/10.1073/${DOI.split("/")[1]}`, status(DOI_LINK, REPO), page());

        expect(oa?.locations).toEqual([REPO]);
        expect(oa?.url).toBe(REPO.url);
        expect(oa?.onThisPage).toBeUndefined();
        expect(String(fetchMock.mock.calls[0][0])).toBe(`https://doi.org/api/handles/${DOI}?type=URL`);
    });

    it("says the article is free on this page when that link was the only copy", async () => {
        doiOrgSends(`https://pnas.org/doi/${DOI}`);

        const oa = await articleOpenAccess(DOI, "https://www.pnas.org/doi/abs/x", status(DOI_LINK), page());

        expect(oa).toMatchObject({isOa: true, url: null, locations: [], onThisPage: true});
    });

    it("keeps a doi.org link that leads somewhere else", async () => {
        doiOrgSends(`https://www.pnas.org/doi/${DOI}`);

        const oa = await articleOpenAccess(DOI, `https://pubmed.ncbi.nlm.nih.gov/23129631/`, status(DOI_LINK, REPO), page());

        expect(oa?.locations).toEqual([DOI_LINK, REPO]);
    });

    it("keeps a doi.org link to another article on the same publisher", async () => {
        const fetchMock = doiOrgSends(`https://www.pnas.org/doi/${DOI}`);

        const oa = await articleOpenAccess(DOI, "https://www.pnas.org/doi/10.1073/pnas.0000000000", status(DOI_LINK, REPO),
            page("10.1073/pnas.0000000000"));

        expect(oa?.locations).toEqual([DOI_LINK, REPO]);
        expect(fetchMock, "no doi.org lookup for a page that names another DOI").not.toHaveBeenCalled();
    });

    it("keeps the link on a page that names no DOI, such as a title-search match", async () => {
        doiOrgSends(`https://www.pnas.org/doi/${DOI}`);

        const oa = await articleOpenAccess(DOI, "https://www.pnas.org/toc/pnas/109/45", status(DOI_LINK), page(null));

        expect(oa?.locations).toEqual([DOI_LINK]);
    });

    it("keeps the link when doi.org can't be asked", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));

        const oa = await articleOpenAccess(DOI, "https://www.pnas.org/doi/x", status(DOI_LINK), page());

        expect(oa?.locations).toEqual([DOI_LINK]);
    });

    it("asks doi.org nothing when no listed copy is a doi.org link", async () => {
        const fetchMock = doiOrgSends("https://www.pnas.org/");

        const oa = await articleOpenAccess(DOI, "https://www.pnas.org/doi/x", status(REPO), page());

        expect(oa?.locations).toEqual([REPO]);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
