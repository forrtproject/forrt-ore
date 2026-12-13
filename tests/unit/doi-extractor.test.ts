import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { JSDOM } from "jsdom";
import {
  extractDOIs,
  extractDoiFromHref,
  extractDOIsFromText,
  findReferenceContainers,
  findReferenceEntries,
  extractDoiOccurrences,
  extractPrimaryDOI,
  containsDoiCandidate,
  classifyPageDois,
  beginDomScanPass,
} from "../../src/shared/doi-extractor";

function loadFixture(name: string): Document {
  const html = readFileSync(
    join(__dirname, "..", "fixtures", name),
    "utf-8"
  );
  return new JSDOM(html).window.document;
}

describe("extractDOIs", () => {
  it("extracts DOI from citation_doi meta tag", () => {
    const doc = loadFixture("meta-tags.html");
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1038/nature12373");
  });

  it("extracts DOI from JSON-LD @id", () => {
    const doc = loadFixture("json-ld.html");
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1126/science.1234567");
  });

  it("extracts DOI from visible body text via regex", () => {
    const doc = loadFixture("doi-in-text.html");
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1371/journal.pone.0012345");
  });

  it("extracts DOI from doi.org link with truncated visible text", () => {
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <a href="https://doi.org/10.1002/jaba.70048" class="doi-link">https://doi.org/10.1002/j...</a>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1002/jaba.70048");
  });

  it("does not extract DOIs from non-doi.org link hrefs", () => {
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <a href="https://example.com/article/10.1016/j.cell.2020.01.001">Link to paper</a>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toHaveLength(0);
  });

  it("returns empty array when no DOIs present", () => {
    const doc = loadFixture("no-dois.html");
    const dois = extractDOIs(doc);
    expect(dois).toHaveLength(0);
  });

  it("deduplicates DOIs found in multiple layers", () => {
    const html = `<!DOCTYPE html>
    <html><head>
      <meta name="citation_doi" content="10.1038/nature12373">
    </head><body>
      <p>Also see 10.1038/nature12373 in text.</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toHaveLength(1);
    expect(dois[0]).toBe("10.1038/nature12373");
  });

  it("extracts DOI from visible table cell text", () => {
    const doc = loadFixture("doi-in-table.html");
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1037/pspa0000345");
  });

  it("strips trailing punctuation from DOIs", () => {
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>See 10.1038/nature12373, and also (10.1126/science.9999999).</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1038/nature12373");
    expect(dois).toContain("10.1126/science.9999999");
    expect(dois.some(d => d.endsWith(","))).toBe(false);
    expect(dois.some(d => d.endsWith(")"))).toBe(false);
  });

  it("preserves balanced parentheses inside DOIs", () => {
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>See 10.1016/S0924-9338(98)80023-0 and 10.1016/S0924-9338(97)83297-X for details.</p>
      <p>Also (10.1016/S0924-9338(98)80023-0) in parens.</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1016/s0924-9338(98)80023-0");
    expect(dois).toContain("10.1016/s0924-9338(97)83297-x");
  });

  it("extracts DOI from full URL in body text", () => {
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>Available at https://doi.org/10.1016/j.jep.2021.114500 for review.</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1016/j.jep.2021.114500");
  });

  it("extracts DOI from page URL (e.g. SAGE journal URLs)", () => {
    const html = `<!DOCTYPE html><html><head></head><body><p>Abstract text</p></body></html>`;
    const doc = new JSDOM(html, {
      url: "https://journals.sagepub.com/doi/abs/10.1177/13634615211043764",
    }).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1177/13634615211043764");
  });

  it("rejects DOI fragments with single-character suffixes", () => {
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>10.1016/j is not a real DOI, nor is 10.1007/s</p>
      <p>But 10.1016/j.jesp.2012.11.012 and 10.1007/s11002-005-0457-y are real.</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).not.toContain("10.1016/j");
    expect(dois).not.toContain("10.1007/s");
    expect(dois).toContain("10.1016/j.jesp.2012.11.012");
    expect(dois).toContain("10.1007/s11002-005-0457-y");
  });

  it("extracts DOI broken by zero-width word-break characters", () => {
    // Sites with overflow-wrap:break-word may insert invisible chars into DOIs
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>10.1038/\u200Bnature\u00AD12373</p>
      <p>10.1016/j.cell.\u200C2020.\u200D01.001</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1038/nature12373");
    expect(dois).toContain("10.1016/j.cell.2020.01.001");
  });

  it("extracts multiple distinct DOIs from meta and text", () => {
    const html = `<!DOCTYPE html>
    <html><head>
      <meta name="citation_doi" content="10.1038/nature12373">
    </head><body>
      <p>See also 10.1126/science.9999999 in the references.</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toHaveLength(2);
    expect(dois).toContain("10.1038/nature12373");
    expect(dois).toContain("10.1126/science.9999999");
  });

  it("extracts SICI-format DOI with percent-encoded angle brackets and semicolon suffix", () => {
    // SICI DOIs (older Wiley/JSTOR) use angle brackets and the .co;2-x suffix pattern.
    // The semicolon must not truncate the match.
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>doi/10.1002/(sici)1097-0266(199704)18:4%3C303::aid-smj869%3E3.0.co;2-g</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1002/(sici)1097-0266(199704)18:4<303::aid-smj869>3.0.co;2-g");
  });

  it("extracts SICI DOI with literal angle brackets decoded from HTML entities in body text", () => {
    // Real publisher pages (e.g. Wiley) render the DOI as &lt;303::AID-SMJ869&gt;
    // in their HTML, which becomes literal < > in innerText. The extractor must
    // not truncate at '<'.
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>10.1002/(SICI)1097-0266(199704)18:4&lt;303::AID-SMJ869&gt;3.0.CO;2-G</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1002/(sici)1097-0266(199704)18:4<303::aid-smj869>3.0.co;2-g");
  });

  it("extracts SICI DOI via doi.org link with percent-encoded angle brackets in href", () => {
    // The href uses %3C/%3E; the link text shows decoded < > via HTML entities.
    // Both extractFromDoiLinks (href) and extractFromVisibleText (text) must find the full DOI.
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <a href="https://doi.org/10.1002/(SICI)1097-0266(199704)18:4%3C303::AID-SMJ869%3E3.0.CO;2-G">
        https://doi.org/10.1002/(SICI)1097-0266(199704)18:4&lt;303::AID-SMJ869&gt;3.0.CO;2-G
      </a>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1002/(sici)1097-0266(199704)18:4<303::aid-smj869>3.0.co;2-g");
    expect(dois).toHaveLength(1);
  });

  it("extracts SICI DOI when an inline anchor tag splits the %3E boundary", () => {
    // Some publisher pages hyperlink the '3E3.0.co' fragment inside the DOI,
    // leaving '%' as a bare text node and '3E3.0.co' inside an <a> tag.
    // The extractor must reassemble the full DOI from innerText.
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>10.1002/(sici)1097-0266(199704)18:4%3C303::aid-smj869%<a href="http://3e3.0.co/">3E3.0.co</a>;2-g</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1002/(sici)1097-0266(199704)18:4<303::aid-smj869>3.0.co;2-g");
  });

  it("stops extraction at extra URL path segments in body text", () => {
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>10.1287/orsc.1040.0065/asfaubsfiusf/sfaigiuebgv?query=1</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toEqual(["10.1287/orsc.1040.0065"]);
  });

  it("stops at extra path segments in the page URL (URL extraction layer)", () => {
    // Journal article pages sometimes have /references or /full appended after the DOI.
    const html = `<!DOCTYPE html><html><head></head><body></body></html>`;
    const doc = new JSDOM(html, {
      url: "https://psycnet.apa.org/doi/10.1037/a0029709/full",
    }).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toEqual(["10.1037/a0029709"]);
  });

  it("extracts SICI DOI in sentence parentheses, preserving internal balanced parens", () => {
    // Outer '()' are sentence punctuation stripped by paren balancer.
    // Inner '(sici)' and '(199704)' are part of the DOI and must survive.
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>(10.1002/(sici)1097-0266(199704)18:4%3C303::aid-smj869%3E3.0.co;2-g)</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toEqual(["10.1002/(sici)1097-0266(199704)18:4<303::aid-smj869>3.0.co;2-g"]);
  });

  it("extracts only exact DOIs, no over-capture, from a mixed reference list", () => {
    // Multiple DOIs with different trailing punctuation in one paragraph.
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>
        See (10.1037/a0029709), 10.1038/nature12373, and
        10.1016/j.cell.2020.01.001; also 10.1371/journal.pone.0033423.
      </p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toContain("10.1037/a0029709");
    expect(dois).toContain("10.1038/nature12373");
    expect(dois).toContain("10.1016/j.cell.2020.01.001");
    expect(dois).toContain("10.1371/journal.pone.0033423");
    expect(dois).toHaveLength(4);
    expect(dois.some(d => /[,;.)]+$/.test(d))).toBe(false);
  });
});

describe("extractDOIsFromText", () => {
  // ── Standard DOI set ──────────────────────────────────────────────────────
  it("extracts a standard set of real-world DOIs exactly", () => {
    const input = [
      "10.1287/orsc.1040.0065",
      "10.1002/smj.2573",
      "10.1017/s0047404500008472",
      "10.1017/cnj.2023.13",
      "10.48550/arxiv.2302.02083",
      "10.48550/arxiv.2302.08399",
      "10.1016/j.labeco.2016.04.004",
      "10.1016/j.econedurev.2020.102009",
      "10.1016/j.jbtep.2018.07.002",
      "10.1037/xap0000270",
      "10.1037/e653412011-001",
      "10.1037/a0029709",
      "10.1371/journal.pone.0033423",
    ].join("\n");
    const dois = extractDOIsFromText(input);
    expect(dois).toContain("10.1287/orsc.1040.0065");
    expect(dois).toContain("10.1002/smj.2573");
    expect(dois).toContain("10.1017/s0047404500008472");
    expect(dois).toContain("10.1017/cnj.2023.13");
    expect(dois).toContain("10.48550/arxiv.2302.02083");
    expect(dois).toContain("10.48550/arxiv.2302.08399");
    expect(dois).toContain("10.1016/j.labeco.2016.04.004");
    expect(dois).toContain("10.1016/j.econedurev.2020.102009");
    expect(dois).toContain("10.1016/j.jbtep.2018.07.002");
    expect(dois).toContain("10.1037/xap0000270");
    expect(dois).toContain("10.1037/e653412011-001");
    expect(dois).toContain("10.1037/a0029709");
    expect(dois).toContain("10.1371/journal.pone.0033423");
    expect(dois).toHaveLength(13);
  });

  it("extracts all 13 expected DOIs from a realistic reference paragraph", () => {
    // Tests extraction when DOIs appear with typical citation noise: doi: prefixes,
    // trailing commas, periods, closing parens, and other inline text.
    const text = `
      Smith et al. (doi:10.1287/orsc.1040.0065), Jones (10.1002/smj.2573),
      Williams (10.1017/s0047404500008472), Brown (10.1017/cnj.2023.13),
      Davis (10.48550/arxiv.2302.02083), Wilson (10.48550/arxiv.2302.08399),
      Taylor (10.1016/j.labeco.2016.04.004), Anderson (10.1016/j.econedurev.2020.102009),
      Thomas (10.1016/j.jbtep.2018.07.002), Jackson (10.1037/xap0000270),
      White (10.1037/e653412011-001), Harris (10.1037/a0029709),
      Martin (10.1371/journal.pone.0033423).
    `;
    const dois = extractDOIsFromText(text);
    const expected = [
      "10.1287/orsc.1040.0065",
      "10.1002/smj.2573",
      "10.1017/s0047404500008472",
      "10.1017/cnj.2023.13",
      "10.48550/arxiv.2302.02083",
      "10.48550/arxiv.2302.08399",
      "10.1016/j.labeco.2016.04.004",
      "10.1016/j.econedurev.2020.102009",
      "10.1016/j.jbtep.2018.07.002",
      "10.1037/xap0000270",
      "10.1037/e653412011-001",
      "10.1037/a0029709",
      "10.1371/journal.pone.0033423",
    ];
    for (const doi of expected) {
      expect(dois).toContain(doi);
    }
    expect(dois).toHaveLength(13);
  });

  // ── URL path segment truncation ───────────────────────────────────────────
  it("stops at extra URL path segments when followed by a query string", () => {
    const dois = extractDOIsFromText("10.1287/orsc.1040.0065/asfaubsfiusf/sfaigiuebgv?query");
    expect(dois).toEqual(["10.1287/orsc.1040.0065"]);
  });

  it("stops at extra URL path segments even without a query string", () => {
    const dois = extractDOIsFromText("10.1287/orsc.1040.0065/extra-routing-segment");
    expect(dois).toEqual(["10.1287/orsc.1040.0065"]);
  });

  it("stops at extra path segment in a full journal URL embedded in text", () => {
    // e.g. a URL like psycnet.apa.org/doi/10.1037/a0029709/summary displayed inline
    const dois = extractDOIsFromText(
      "Full text: https://psycnet.apa.org/doi/10.1037/a0029709/summary"
    );
    expect(dois).toEqual(["10.1037/a0029709"]);
  });

  // ── SICI DOI edge cases ───────────────────────────────────────────────────
  it("extracts SICI DOI with percent-encoded angle brackets and semicolon suffix", () => {
    const dois = extractDOIsFromText(
      "doi/10.1002/(sici)1097-0266(199704)18:4%3C303::aid-smj869%3E3.0.co;2-g"
    );
    expect(dois).toEqual(["10.1002/(sici)1097-0266(199704)18:4<303::aid-smj869>3.0.co;2-g"]);
  });

  it("strips trailing period from SICI DOI at sentence end, preserving internal semicolon", () => {
    // The trailing '.' is sentence punctuation; the ';2-g' inside must survive.
    const dois = extractDOIsFromText(
      "See 10.1002/(sici)1097-0266(199704)18:4%3C303::aid-smj869%3E3.0.co;2-g."
    );
    expect(dois).toEqual(["10.1002/(sici)1097-0266(199704)18:4<303::aid-smj869>3.0.co;2-g"]);
  });

  it("strips sentence-ending semicolon from SICI DOI, preserving internal semicolon", () => {
    // The '; Smith' semicolon is a list separator, not part of the DOI.
    // The earlier ';2-g' is inside the suffix and must be kept.
    const dois = extractDOIsFromText(
      "10.1002/(sici)1097-0266(199704)18:4%3C303::aid-smj869%3E3.0.co;2-g; Smith et al."
    );
    expect(dois).toEqual(["10.1002/(sici)1097-0266(199704)18:4<303::aid-smj869>3.0.co;2-g"]);
  });

  it("strips outer sentence parentheses from SICI DOI, preserving internal balanced parens", () => {
    // Outer '()' are sentence punctuation. Inner '(sici)' and '(199704)' are DOI content.
    const dois = extractDOIsFromText(
      "(10.1002/(sici)1097-0266(199704)18:4%3C303::aid-smj869%3E3.0.co;2-g)"
    );
    expect(dois).toEqual(["10.1002/(sici)1097-0266(199704)18:4<303::aid-smj869>3.0.co;2-g"]);
  });

  it("strips trailing balanced annotation like (matched) from SICI DOI in visible text", () => {
    // Sites sometimes append annotations such as "(matched)" directly after the DOI.
    // These are balanced parens so the unbalanced-paren stripper misses them.
    // Uses HTML entities so innerText exposes literal '<>' for DOI_TEXT_REGEX.
    const html = `<!DOCTYPE html>
    <html><head></head><body>
      <p>10.1002/(sici)1097-0266(199704)18:4&lt;303::aid-smj869&gt;3.0.co;2-g(matched)</p>
    </body></html>`;
    const doc = new JSDOM(html).window.document;
    const dois = extractDOIs(doc);
    expect(dois).toEqual(["10.1002/(sici)1097-0266(199704)18:4<303::aid-smj869>3.0.co;2-g"]);
  });

  // ── Trailing punctuation and parentheses ─────────────────────────────────
  it("strips trailing semicolon when DOI appears in a semicolon-separated list", () => {
    const dois = extractDOIsFromText("See 10.1037/a0029709; also 10.1038/nature12373.");
    expect(dois).toContain("10.1037/a0029709");
    expect(dois).toContain("10.1038/nature12373");
    expect(dois).toHaveLength(2);
    expect(dois.some(d => d.endsWith(";"))).toBe(false);
    expect(dois.some(d => d.endsWith("."))).toBe(false);
  });

  it("strips unbalanced trailing parenthesis when DOI is cited in text", () => {
    const dois = extractDOIsFromText("(10.1037/a0029709)");
    expect(dois).toEqual(["10.1037/a0029709"]);
  });

  it("strips multiple trailing periods", () => {
    const dois = extractDOIsFromText("10.1037/a0029709...");
    expect(dois).toEqual(["10.1037/a0029709"]);
  });

  // ── Separators and adjacency ──────────────────────────────────────────────
  it("extracts all DOIs from a comma-separated list with no spaces", () => {
    // Commas delimit DOIs cleanly even without whitespace between them.
    const dois = extractDOIsFromText(
      "10.1037/a0029709,10.1037/e653412011-001,10.1037/xap0000270"
    );
    expect(dois).toEqual([
      "10.1037/a0029709",
      "10.1037/e653412011-001",
      "10.1037/xap0000270",
    ]);
  });

  it("extracts DOI following a doi: prefix", () => {
    const dois = extractDOIsFromText("doi:10.1287/orsc.1040.0065");
    expect(dois).toEqual(["10.1287/orsc.1040.0065"]);
  });

  // ── Normalisation ─────────────────────────────────────────────────────────
  it("lowercases uppercase letters in DOI suffix", () => {
    const dois = extractDOIsFromText("10.1038/NATURE12373");
    expect(dois).toEqual(["10.1038/nature12373"]);
  });

  // ── Rejection ─────────────────────────────────────────────────────────────
  it("rejects DOI with a single-character suffix", () => {
    const dois = extractDOIsFromText("10.1234/x is too short");
    expect(dois).toHaveLength(0);
  });

  it("does not extract anything from text with no DOIs", () => {
    const dois = extractDOIsFromText("This paper has no DOI references.");
    expect(dois).toHaveLength(0);
  });

  // ── Official DOI spec examples (doi-handbook) ─────────────────────────────
  it("extracts SMPTE DOI with dot-separated suffix (spec example 1)", () => {
    const dois = extractDOIsFromText("10.5594/SMPTE.ST2067-21.2020");
    expect(dois).toEqual(["10.5594/smpte.st2067-21.2020"]);
  });

  it("extracts DOI with slash inside the suffix (spec example 2)", () => {
    // Per the DOI spec the suffix may contain a solidus: 10.NNNN/registrant/remainder
    const dois = extractDOIsFromText("10.6338/JDA.202212/SP_17(4).0000");
    expect(dois).toEqual(["10.6338/jda.202212/sp_17(4).0000"]);
  });

  it("does not over-capture URL routing segments after a slash-in-suffix DOI", () => {
    // The routing word 'abstract' is not part of the DOI suffix.
    const dois = extractDOIsFromText("10.6338/JDA.202212/SP_17(4).0000/abstract");
    expect(dois).toEqual(["10.6338/jda.202212/sp_17(4).0000"]);
  });

  it("extracts DOI with Unicode characters in the suffix (spec example 3)", () => {
    const dois = extractDOIsFromText("10.26321/Á.GUTIÉRREZ.ZARZA.02.2018.03");
    expect(dois).toEqual(["10.26321/á.gutiérrez.zarza.02.2018.03"]);
  });
});

// Reference-section detection covers two recurring failure modes seen on
// Wiley:
//   1. Singular tokens (`citation`, `reference`, `footnote`) are used as
//      wrappers for non-list UI (e.g. the whole article body lives in
//      `<div class="citation">`); matching them mis-classifies body content.
//   2. The class `rlist` is Wiley's generic <ul> reset, used everywhere
//      (skip-links, search nav, footer, recommended sidebar) — matching it
//      pulls in dozens of non-references.
// Plural / list-only tokens, the BEM `cited-by[__suffix]` family, and the
// `cited-by` id stay matched.
describe("findReferenceContainers", () => {
  it("does not match Wiley's `<div class=\"citation\">` article wrapper (singular token)", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <div class="citation">
          <p>Article body paragraph one with 10.1111/aaa.0001.</p>
          <p>Article body paragraph two with 10.1111/bbb.0002.</p>
        </div>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    expect(findReferenceContainers(doc)).toHaveLength(0);
  });

  it("does not match `rlist` alone (Wiley's generic <ul> reset class)", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <ul class="rlist"><li>Skip to content</li><li>Skip to info</li></ul>
        <ul class="rlist tab__content"><li>Search</li><li>Browse</li></ul>
        <ul class="rlist lot"><li>Recommended A</li><li>Recommended B</li></ul>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    expect(findReferenceContainers(doc)).toHaveLength(0);
  });

  it("matches `cited-by` id and class (Wiley's citing-literature section)", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <section id="cited-by" class="article-section cited-by">
          <ul><li>Entry 1</li><li>Entry 2</li></ul>
        </section>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const containers = findReferenceContainers(doc);
    expect(containers).toHaveLength(1);
    expect((containers[0] as HTMLElement).id).toBe("cited-by");
  });

  it("matches BEM `cited-by__list` suffix token", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <ul class="rlist cited-by__list">
          <li>Entry 1</li><li>Entry 2</li>
        </ul>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const containers = findReferenceContainers(doc);
    expect(containers).toHaveLength(1);
    expect((containers[0] as HTMLElement).tagName).toBe("UL");
  });

  it("still matches traditional `references` / `bibliography` containers", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <ol class="references"><li>Ref A</li><li>Ref B</li></ol>
        <ul id="bibliography"><li>Bib A</li><li>Bib B</li></ul>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    expect(findReferenceContainers(doc)).toHaveLength(2);
  });
});

describe("findReferenceEntries on SAGE without Google Scholar DOIs", () => {
  it("takes the cited DOI from the linkout key, not the article's own DOI", () => {
    const html = readFileSync(join(__dirname, "..", "fixtures", "sagepub-article.html"), "utf8")
      .replace(/<div class="core-xlink-google-scholar">.*?<\/div>/g, "");
    const doc = new JSDOM(html, {url: "https://journals.sagepub.com/doi/10.1177/0956797611417632"}).window.document;
    beginDomScanPass();
    const dois = findReferenceEntries(doc)
      .filter((entry) => entry.text.includes("Dawson E., Gilovich T."))
      .flatMap((entry) => entry.dois);
    expect(dois).toContain("10.1177/014616702236869");
    expect(dois).not.toContain("10.1177/0956797611417632");
  });
});

describe("findReferenceEntries — once per scan pass", () => {
  const html = `<!DOCTYPE html><html><body><ol class="references">
      <li>Smith J. Title. Journal. 2020. https://doi.org/10.1234/first</li>
      <li>Jones K. Another. 2021. doi:10.5678/second</li>
    </ol></body></html>`;

  it("reuses the entries within a pass", () => {
    const doc = new JSDOM(html).window.document;
    beginDomScanPass();
    expect(findReferenceEntries(doc)).toBe(findReferenceEntries(doc));
  });

  it("rebuilds them when the next pass begins", () => {
    const doc = new JSDOM(html).window.document;
    beginDomScanPass();
    const before = findReferenceEntries(doc);
    const added = doc.createElement("li");
    added.textContent = "Lee M. Third. 2022. doi:10.9999/third";
    doc.querySelector("ol")!.appendChild(added);
    beginDomScanPass();
    const after = findReferenceEntries(doc);
    expect(after).not.toBe(before);
    expect(after.flatMap((e) => e.dois)).toContain("10.9999/third");
  });
});

describe("findReferenceEntries", () => {
  it("treats each body row of a tabular bibliography as its own entry", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <table class="references">
          <thead><tr><th>#</th><th>Citation</th><th>DOI</th></tr></thead>
          <tbody>
            <tr><td>1</td><td>Author, A. (2015). A replicated finding.</td>
                <td>10.5555/flora.repl.0001</td></tr>
            <tr><td>2</td><td>Author, C. (2016). A reproduced analysis.</td>
                <td>10.5555/flora.repro.0002</td></tr>
            <tr><td>3</td><td>Author, D. (2017). A retracted study.</td>
                <td>10.5555/flora.retr.0003</td></tr>
          </tbody>
        </table>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);

    expect(entries).toHaveLength(3);
    expect(entries.flatMap((e) => e.dois)).toEqual([
      "10.5555/flora.repl.0001",
      "10.5555/flora.repro.0002",
      "10.5555/flora.retr.0003",
    ]);
  });

  it("keeps every body row when a table is split across <tbody> sections", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <table class="references">
          <thead><tr><th>#</th><th>Citation</th><th>DOI</th></tr></thead>
          <tbody>
            <tr><td>1</td><td>Author, A. (2015). A replicated finding.</td>
                <td>10.5555/flora.repl.0001</td></tr>
            <tr><td>2</td><td>Author, C. (2016). A reproduced analysis.</td>
                <td>10.5555/flora.repro.0002</td></tr>
          </tbody>
          <tbody>
            <tr><td>3</td><td>Author, D. (2017). A retracted study.</td>
                <td>10.5555/flora.retr.0003</td></tr>
          </tbody>
        </table>
      </body></html>`;
    const doc = new JSDOM(html).window.document;

    expect(findReferenceEntries(doc).flatMap((e) => e.dois)).toEqual([
      "10.5555/flora.repl.0001",
      "10.5555/flora.repro.0002",
      "10.5555/flora.retr.0003",
    ]);
  });

  it("drops the screen-reader text and label of each action link", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <div id="references-Section1">
          <ul class="references">
            <li>
              <span>Adams, G. A., and J. R. Webster. 2013. Emotional regulation as a mediator.
                <div class="extra-links">
                  <a href="/servlet/linkout?refDoi=10.1080%2F1359432X.2012.698057">
                    <span>(Open in a new window)</span>Web of Science ®</a>
                  <a href="/action/getFTRLinkout?doiOfLink=10.1080%2F1359432X.2012.698057">
                    <span>(Open in a new window)</span>Google Scholar</a>
                </div>
              </span>
            </li>
            <li>
              <span>Alias, M., and B. Abu Samah. 2013. Predictors of workplace deviant behaviour.
                <div class="extra-links">
                  <a href="/action/getFTRLinkout?doiOfLink=10.1108%2F03090591311301671">
                    <span>(Open in a new window)</span>Google Scholar</a>
                </div>
              </span>
            </li>
          </ul>
        </div>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);

    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(entry.text).not.toMatch(/Open in a new window|Web of Science|Google Scholar/);
    }
    expect(entries[0].text).toBe(
      "Adams, G. A., and J. R. Webster. 2013. Emotional regulation as a mediator."
    );
  });

  it("prefers DOI written in entry text over a link href", () => {
    // Wiley cited-by rows write the citing paper's DOI in plain text but
    // their single link is a redirect URL containing the *host* article's
    // DOI as a query param. Text-first extraction is what avoids resolving
    // every row to the host paper.
    const html = `<!DOCTYPE html>
      <html><body>
        <section id="cited-by">
          <ul>
            <li class="citedByEntry">
              <span>Author A, Title, Journal, 10.1111/aaa.0001, (2025).</span>
              <a href="https://example.com/action?doi=10.9999/host.doi&doiOfLink=10.1111/aaa.0001">View</a>
            </li>
            <li class="citedByEntry">
              <span>Author B, Title, Journal, 10.2222/bbb.0002, (2024).</span>
              <a href="https://example.com/action?doi=10.9999/host.doi&doiOfLink=10.2222/bbb.0002">View</a>
            </li>
          </ul>
        </section>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries).toHaveLength(2);
    expect(entries[0].dois).toEqual(["10.1111/aaa.0001"]);
    expect(entries[1].dois).toEqual(["10.2222/bbb.0002"]);
  });

  it("skips host-article DOI in link fallback so navigation stubs resolve to null", () => {
    // Entry has no DOI in visible text and its only link is a Wiley
    // redirect whose `doi=` query param is the host article — without the
    // host-DOI guard, this would mis-resolve to the page's own DOI and
    // surface a stray pill.
    const html = `<!DOCTYPE html>
      <html>
        <head><meta name="citation_doi" content="10.9999/host.doi"></head>
        <body>
          <section id="cited-by">
            <ul>
              <li class="citedByEntry">
                <span>Long enough non-citation header text for the length gate</span>
                <a href="https://example.com/action?doi=10.9999/host.doi">More</a>
              </li>
              <li class="citedByEntry">
                <span>Another non-citation stub long enough to pass min length</span>
                <a href="https://example.com/action?doi=10.9999/host.doi">More</a>
              </li>
            </ul>
          </section>
        </body>
      </html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries).toHaveLength(2);
    expect(entries[0].dois).toEqual([]);
    expect(entries[1].dois).toEqual([]);
  });

  it("falls back to a non-host link DOI when entry text has no DOI", () => {
    // This is the legitimate hidden-DOI case (Crossref-style button URL).
    // Link fallback should fire when text yields nothing AND the link's DOI
    // is not the host's.
    const html = `<!DOCTYPE html>
      <html>
        <head><meta name="citation_doi" content="10.9999/host.doi"></head>
        <body>
          <ol class="references">
            <li>
              Smith J. Title. Journal. 2020.
              <a href="https://www.crossref.org/openurl?doi=10.1234/found.via.button">Crossref</a>
            </li>
            <li>
              Jones K. Another. 2021.
              <a href="https://www.crossref.org/openurl?doi=10.5678/also.found">Crossref</a>
            </li>
          </ol>
        </body>
      </html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries).toHaveLength(2);
    expect(entries[0].dois).toEqual(["10.1234/found.via.button"]);
    expect(entries[1].dois).toEqual(["10.5678/also.found"]);
  });

  it("reads a DOI written in entry text", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <ol class="references">
          <li>Smith J. Title. Journal. 2020. https://doi.org/10.1234/in.the.text</li>
          <li>Jones K. Another. 2021. doi:10.5678/also.text</li>
        </ol>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries).toHaveLength(2);
    expect(entries[0].dois).toEqual(["10.1234/in.the.text"]);
    expect(entries[1].dois).toEqual(["10.5678/also.text"]);
  });

  it("keeps every DOI an entry cites, once each, in reading order", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <ol class="references">
          <li>Author A (2015). Original. 10.5555/flora.repl.0001. Reanalysed by Author C (2016). 10.5555/flora.repro.0002. See also https://doi.org/10.5555/flora.repl.0001</li>
          <li>Jones K. Another. 2021. doi:10.5678/also.text</li>
        </ol>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries[0].dois).toEqual(["10.5555/flora.repl.0001", "10.5555/flora.repro.0002"]);
    expect(entries[1].dois).toEqual(["10.5678/also.text"]);
  });

  it("treats a Frontiers-style entry with a nested action-link <li> list as one entry", () => {
    // Frontiers wraps each reference in a <li class="References__item"> whose
    // <div class="References__content"> holds the citation plus a nested
    // <ul class="References__links"><li> per action button (Pubmed | CrossRef
    // | Google Scholar | View in article). Without outermost-<li> selection,
    // those four button <li>s get mistaken for four separate entries and the
    // real per-reference <li> is dropped.
    const html = `<!DOCTYPE html>
      <html><body>
        <ul class="References">
          <li class="References__item" id="ref1">
            <div class="References__label"><p>1</p></div>
            <div class="References__content">
              <p>Achenbach T. M. (2016). Internalizing/externalizing problems. J. Am. Acad. Child Adolesc. Psychiatry 55, 647-656. doi: 10.1016/j.jaac.2016.05.012</p>
              <ul class="References__links">
                <li class="References__links__item"><a href="https://pubmed.ncbi.nlm.nih.gov/27453078">Pubmed Abstract</a></li>
                <li class="References__links__item"><a href="https://doi.org/10.1016/j.jaac.2016.05.012">CrossRef</a></li>
                <li class="References__links__item"><a href="http://scholar.google.com/scholar_lookup?x=1">Google Scholar</a></li>
                <li class="References__links__item References__links__item--viewInArticle"><a href="#ref1a">View reference in article</a></li>
              </ul>
            </div>
          </li>
          <li class="References__item" id="ref2">
            <div class="References__label"><p>2</p></div>
            <div class="References__content">
              <p>Jones K. (2021). Another paper. J. Other 3, 1-2. doi: 10.5678/also.found</p>
              <ul class="References__links">
                <li class="References__links__item"><a href="https://pubmed.ncbi.nlm.nih.gov/1">Pubmed Abstract</a></li>
                <li class="References__links__item References__links__item--viewInArticle"><a href="#ref2a">View reference in article</a></li>
              </ul>
            </div>
          </li>
        </ul>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries).toHaveLength(2);
    expect(entries[0].element.className).toBe("References__item");
    expect(entries[1].element.className).toBe("References__item");
    expect(entries[0].dois).toEqual(["10.1016/j.jaac.2016.05.012"]);
    expect(entries[1].dois).toEqual(["10.5678/also.found"]);
    // The site adapter targets ".References__content" as a descendant of the
    // entry root — confirm that still holds with outermost selection.
    expect(entries[0].element.querySelector(".References__content")).not.toBeNull();
  });

  it("picks the larger per-reference <div> group over a smaller stray <p> group (Oxford Academic)", () => {
    // academic.oup.com has no <li> at all: each reference is a
    // <div class="js-splitview-ref-item"> and all of them share one parent
    // (a large div-sibling group). But one reference's link row renders three
    // separate <p class="citation-links-compatibility"> buttons (Google
    // Scholar / Google Preview / WorldCat) that also share a parent — a
    // *smaller* p-sibling group. The old first-match-wins cascade picked that
    // 3-element p-group over the real (larger) div-group, because it checked
    // <p> before <div> and stopped at the first group of size >= 2. Needs
    // more than 3 real entries here so the div-group's size genuinely beats
    // the stray p-group's, matching what happens on the real page (55 vs 3).
    const refItem = (n: number, doi: string, links = "") => `
          <div class="js-splitview-ref-item">
            <div class="ref-content">
              <div class="mixed-citation citation">
                Author ${n}. Title ${n}. Journal. 202${n}.
                ${links}
                <div class="crossref-doi"><a href="http://dx.doi.org/${doi}">Crossref</a></div>
              </div>
            </div>
          </div>`;
    const html = `<!DOCTYPE html>
      <html><body>
        <div class="ref-list js-splitview-ref-list">
          ${refItem(
            1,
            "10.1176/found.one",
            `<div class="citation-links">
                  <p class="citation-links-compatibility"><a href="https://scholar.google.com/x">Google Scholar</a></p>
                  <p class="citation-links-compatibility"><a href="https://books.google.com/x">Google Preview</a></p>
                  <p class="citation-links-compatibility"><a href="https://worldcat.org/x">WorldCat</a></p>
                </div>`
          )}
          ${refItem(2, "10.1176/found.two")}
          ${refItem(3, "10.1176/found.three")}
          ${refItem(4, "10.1176/found.four")}
        </div>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries).toHaveLength(4);
    for (const entry of entries) {
      expect(entry.element.className).toBe("js-splitview-ref-item");
    }
    expect(entries.flatMap((e) => e.dois)).toEqual([
      "10.1176/found.one",
      "10.1176/found.two",
      "10.1176/found.three",
      "10.1176/found.four",
    ]);
  });

  it("falls back to a \"References\" heading's siblings when no class/id marks the section (techscience.com)", () => {
    // techscience.com has no class or id anywhere that matches
    // REFERENCE_SECTION_RE — the whole article (intro, methods, results,
    // references) lives under one generic wrapper, and the reference
    // paragraphs (<p class="bib">) are ordinary siblings of the intro/methods
    // <p> tags in that same wrapper. findReferenceContainers finds nothing,
    // so entries must come from the "References" heading's sibling run.
    const html = `<!DOCTYPE html>
      <html><body>
        <div class="article-body">
          <p class="h1">1&nbsp;&nbsp;Introduction</p>
          <p class="indent">Some intro text, long enough to not look like a stray heading.</p>
          <p class="noindent1">Conflicts of Interest: none.</p>
          <h2 class="h1" id="sref">References</h2>
          <p class="bib" id="ref-1">1. Smith J. Title one. Journal. 2020.</p>
          <p class="bib" id="ref-2">2. Jones K. Title two. Journal. 2021.</p>
          <p class="bib" id="ref-3">3. Lee A. Title three. Journal. 2022.</p>
        </div>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    expect(findReferenceContainers(doc)).toHaveLength(0);
    const entries = findReferenceEntries(doc);
    expect(entries).toHaveLength(3);
    for (const entry of entries) {
      expect(entry.element.className).toBe("bib");
    }
  });

  it("falls back to an accordion panel when the heading has no direct siblings (researchsquare.com)", () => {
    // researchsquare.com renders every section (abstract, methods,
    // references, declarations, ...) as an accordion panel sharing the same
    // generic utility classes, with the heading buried inside a toggle
    // <button> several DOM levels above its own content panel — a cousin,
    // not a sibling, of the heading. findReferenceContainers finds nothing
    // (no class/id says "reference" anywhere) and the heading's own siblings
    // are empty, so entries must come from the ancestor-cousin fallback.
    const html = `<!DOCTYPE html>
      <html><body>
        <div class="tw-border-b-2">
          <div class="tw-flex tw-min-w-full">
            <button type="button" class="tw-group">
              <div class="tw-flex">
                <div class="tw-py-2"><h2>Methods</h2></div>
              </div>
            </button>
          </div>
          <div class="tw-pb-1">
            <div class="_fulltext-content"><p>Some methods text that is long enough.</p></div>
          </div>
        </div>
        <div class="tw-border-b-2">
          <div class="tw-flex tw-min-w-full">
            <button type="button" class="tw-group">
              <div class="tw-flex">
                <div class="tw-py-2"><h2>References</h2></div>
              </div>
            </button>
          </div>
          <div class="tw-pb-1">
            <div class="_fulltext-content">
              <ol>
                <li>Smith J. Title one. Journal. 2020.</li>
                <li>Jones K. Title two. Journal. 2021.</li>
                <li>Lee A. Title three. Journal. 2022.</li>
              </ol>
            </div>
          </div>
        </div>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    expect(findReferenceContainers(doc)).toHaveLength(0);
    const entries = findReferenceEntries(doc);
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.element.tagName)).toEqual(["LI", "LI", "LI"]);
    expect(entries[0].text).toContain("Smith J");
  });

  it("reads a PMC id from entry text when the entry has no DOI", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <ol class="references">
          <li>Smith J. Title one. Journal. 2025. PMCID: PMC12638941.</li>
          <li>Jones K. Title two. Journal. 2021. pmc1234567</li>
          <li>Lee A. Title three. Journal. 2013. PMC 3741663.</li>
        </ol>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries.map((e) => e.pmcid)).toEqual(["PMC12638941", "PMC1234567", "PMC3741663"]);
  });

  it("reads a PMC id from a PubMed Central link href", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <ol class="references">
          <li>
            Smith J. Title one. Journal. 2025.
            <a href="https://pmc.ncbi.nlm.nih.gov/articles/PMC12638941/">PubMed Central</a>
          </li>
          <li>
            Jones K. Title two. Journal. 2021.
            <a href="https://www.ncbi.nlm.nih.gov/pmc/articles/PMC1234567/">Free full text</a>
          </li>
        </ol>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries.map((e) => e.pmcid)).toEqual(["PMC12638941", "PMC1234567"]);
  });

  it("leaves pmcid null when the entry already has a DOI", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <ol class="references">
          <li>Smith J. Title. Journal. 2025. doi:10.1234/has.doi. PMCID: PMC12638941.</li>
          <li>Jones K. Title two. Journal. 2021. doi:10.5678/also.doi</li>
        </ol>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries.flatMap((e) => e.dois)).toEqual(["10.1234/has.doi", "10.5678/also.doi"]);
    expect(entries.map((e) => e.pmcid)).toEqual([null, null]);
  });

  it("ignores a trailing \"PubMed Central\" action label as a PMC id", () => {
    const html = `<!DOCTYPE html>
      <html><body>
        <ol class="references">
          <li>Smith J. Title one. Journal. 2025. | PubMed Central</li>
          <li>Jones K. Title two. Journal. 2021. | PubMed Central</li>
        </ol>
      </body></html>`;
    const doc = new JSDOM(html).window.document;
    const entries = findReferenceEntries(doc);
    expect(entries.map((e) => e.pmcid)).toEqual([null, null]);
  });
});

describe("extractDoiOccurrences — FLoRA's own injected UI", () => {
  // Every pill FLoRA injects renders the DOI as plain text and links it to
  // doi.org inside its popover. Re-scanning that turns our own output into a
  // page occurrence, which gets pilled again on the next mutation pass.
  const pageHtml = `<!DOCTYPE html>
    <html><body>
      <p>Real prose citation: 10.1111/real.one</p>
      <span class="flora-indicator-pill" data-flora-ui="" data-flora-doi="10.2222/injected">
        <span>DOI</span>
        <div style="display:none">
          <span>10.2222/injected</span>
          <a href="https://doi.org/10.2222/injected">open</a>
        </div>
      </span>
    </body></html>`;

  it("ignores DOI text inside an injected pill", () => {
    const doc = new JSDOM(pageHtml).window.document;
    const dois = extractDoiOccurrences(doc).map((o) => o.doi);
    expect(dois).toContain("10.1111/real.one");
    expect(dois).not.toContain("10.2222/injected");
  });

  it("ignores the pill's own doi.org link", () => {
    const doc = new JSDOM(pageHtml).window.document;
    const fromLinks = extractDoiOccurrences(doc)
      .filter((o) => o.kind !== "text")
      .map((o) => o.doi);
    expect(fromLinks).not.toContain("10.2222/injected");
  });

  it("still extracts a genuine page DOI that sits next to a pill", () => {
    const doc = new JSDOM(`<!DOCTYPE html>
      <html><body>
        <p>
          <a href="https://doi.org/10.3333/genuine">10.3333/genuine</a>
          <span data-flora-ui=""><span>10.2222/injected</span></span>
        </p>
      </body></html>`).window.document;
    const dois = extractDoiOccurrences(doc).map((o) => o.doi);
    expect(dois).toContain("10.3333/genuine");
    expect(dois).not.toContain("10.2222/injected");
  });
});

describe("extractDoiOccurrences — text the prose walk skips", () => {
  it("leaves DOI text in HTML and SVG links and in scripts out of the prose occurrences", () => {
    const doc = new JSDOM(`<!DOCTYPE html>
      <html><body>
        <p>Prose cites 10.1111/in.prose here.</p>
        <p><a href="/x"><span>10.1111/in.html.link</span></a></p>
        <svg><a href="/y"><text>10.1111/in.svg.link</text></a></svg>
        <script>var cited = "10.1111/in.script";</script>
      </body></html>`).window.document;
    const prose = extractDoiOccurrences(doc).filter((o) => o.kind === "text").map((o) => o.doi);
    expect(prose).toEqual(["10.1111/in.prose"]);
  });
});

describe("findReferenceContainers — FLoRA's own UI", () => {
  it("never treats an element inside an injected pill as a reference section", () => {
    const doc = new JSDOM(`<!DOCTYPE html>
      <html><body>
        <span data-flora-ui=""><div class="references"><p>10.1111/a</p><p>10.1111/b</p></div></span>
        <ol class="references"><li>10.2222/c</li><li>10.2222/d</li></ol>
      </body></html>`).window.document;
    expect(findReferenceContainers(doc).map((el) => el.tagName)).toEqual(["OL"]);
  });
});

describe("extractPrimaryDOI", () => {
  it("ignores SAGE's underscore dc.Identifier and keeps the real DOI", () => {
    const doc = new JSDOM(`<!DOCTYPE html>
      <html><head>
        <meta name="dc.Identifier" content="1465744">
        <meta name="dc.Identifier" content="10.1177_15330338261465744">
        <meta name="dc.Identifier" content="10.1177/15330338261465744">
        <meta name="publication_doi" content="10.1177/15330338261465744">
      </head><body></body></html>`).window.document;
    expect(extractPrimaryDOI(doc)).toBe("10.1177/15330338261465744");
  });

  it("reads the DOI from citation meta tags", () => {
    const doc = new JSDOM(`<!DOCTYPE html>
      <html><head><meta name="citation_doi" content="10.1038/nature12373"></head>
      <body></body></html>`).window.document;
    expect(extractPrimaryDOI(doc)).toBe("10.1038/nature12373");
  });

  it("reads the DOI from JSON-LD", () => {
    const doc = new JSDOM(`<!DOCTYPE html>
      <html><head><script type="application/ld+json">
        {"@type":"ScholarlyArticle","doi":"10.1371/journal.pone.0012345"}
      </script></head><body></body></html>`).window.document;
    expect(extractPrimaryDOI(doc)).toBe("10.1371/journal.pone.0012345");
  });

  it("prefers the publisher's citation_doi over a versioned URL path", () => {
    const doc = new JSDOM(`<!DOCTYPE html>
      <html><head><meta name="citation_doi" content="10.64898/2026.09.02.748865"></head>
      <body></body></html>`,
      {url: "https://www.biorxiv.org/content/10.64898/2026.09.02.748865v1"}).window.document;

    expect(extractPrimaryDOI(doc)).toBe("10.64898/2026.09.02.748865");
  });

  it("still falls back to the URL when a page declares no DOI of its own", () => {
    const doc = new JSDOM(`<!DOCTYPE html><html><head></head><body></body></html>`,
      {url: "https://example.org/articles/10.1038/nature12373"}).window.document;

    expect(extractPrimaryDOI(doc)).toBe("10.1038/nature12373");
  });

  it("ignores DOIs that only appear in body text or reference links", () => {
    const doc = new JSDOM(`<!DOCTYPE html>
      <html><head></head><body>
        <p>See also 10.5555/cited.in.prose</p>
        <a href="https://doi.org/10.5555/cited.in.link">Reference</a>
      </body></html>`).window.document;
    expect(extractPrimaryDOI(doc)).toBeNull();
  });
});

describe("containsDoiCandidate", () => {
  function el(html: string): Element {
    const doc = new JSDOM(`<!DOCTYPE html><html><body>${html}</body></html>`).window.document;
    return doc.body.firstElementChild!;
  }

  it("is false for markup with no DOI-like content", () => {
    expect(containsDoiCandidate(el(`<div><p>Accept cookies?</p><button>OK</button></div>`))).toBe(false);
  });

  it("is true when a DOI appears in text", () => {
    expect(containsDoiCandidate(el(`<div><p>doi:10.1038/nature12373</p></div>`))).toBe(true);
  });

  it("is true when a DOI only appears in an href", () => {
    expect(containsDoiCandidate(el(`<div><a href="https://doi.org/10.1038/nature12373">Full text</a></div>`))).toBe(true);
  });

  it("is true for the anchor itself carrying the DOI href", () => {
    expect(containsDoiCandidate(el(`<a href="https://doi.org/10.1038/nature12373">Full text</a>`))).toBe(true);
  });

  it("is false for a bare year or version number that is not a DOI prefix", () => {
    expect(containsDoiCandidate(el(`<div><span>Published 2019, v10.2 of the toolkit</span></div>`))).toBe(false);
  });
});

describe("extractDoiFromHref", () => {
  it("reads the cited DOI from an Atypon linkout's key, not the citing article's doi param", () => {
    const href = "https://journals.sagepub.com/servlet/linkout?suffix=e_1_3_4_3_1&dbid=4&doi=10.1177%2F15330338261465744&key=10.1002%2Fcncr.34479&site=sage";
    expect(extractDoiFromHref(href)).toBe("10.1002/cncr.34479");
  });

  it("finds no DOI in an Atypon linkout whose key is not a DOI", () => {
    const href = "https://journals.sagepub.com/servlet/linkout?suffix=e_1_3_4_3_1&dbid=8&doi=10.1177%2F15330338261465744&key=35020204&site=sage";
    expect(extractDoiFromHref(href)).toBeNull();
  });

  it("keeps the doi param of a linkout that carries no key", () => {
    expect(extractDoiFromHref("https://example.org/servlet/linkout?doi=10.1177%2F0956797610383437")).toBe("10.1177/0956797610383437");
  });

  it("drops a tracking query string on a doi.org link", () => {
    expect(extractDoiFromHref("https://doi.org/10.1002/job.2278?af=R")).toBe(
      "10.1002/job.2278"
    );
  });

  it("drops a fragment anchor on a doi.org link", () => {
    expect(extractDoiFromHref("https://doi.org/10.1002/job.2278#abstract")).toBe(
      "10.1002/job.2278"
    );
  });

  it("drops a tracking query string on a publisher landing page", () => {
    expect(
      extractDoiFromHref("https://onlinelibrary.wiley.com/doi/full/10.1002/job.2278?af=R")
    ).toBe("10.1002/job.2278");
  });

  it("still reads a DOI out of a doi query param", () => {
    expect(
      extractDoiFromHref("https://example.com/article?doi=10.1002/job.2278&src=feed")
    ).toBe("10.1002/job.2278");
  });

  it.each(["refDoi", "doiOfLink"])(
    "prefers the cited work in %s over the citing article's doi param",
    (key) => {
      expect(
        extractDoiFromHref(
          `https://www.tandfonline.com/servlet/linkout?doi=10.1080%2F13678868.2017.1336692`
          + `&doiForPubOfPage=10.1080%2F13678868.2017.1336692`
          + `&${key}=10.1080%2F1359432X.2012.698057&linkType=ISI`
        )
      ).toBe("10.1080/1359432x.2012.698057");
    }
  );
});

describe("extractPrimaryDOI — alternative meta tags", () => {
  const withMeta = (meta: string) =>
    new JSDOM(`<!DOCTYPE html><html><head>${meta}</head><body></body></html>`).window.document;

  it("reads bepress_citation_doi with a doi.org prefix", () => {
    expect(extractPrimaryDOI(withMeta('<meta name="bepress_citation_doi" content="https://doi.org/10.5555/bepress.1">')))
      .toBe("10.5555/bepress.1");
  });

  it("reads DC.Identifier.DOI", () => {
    expect(extractPrimaryDOI(withMeta('<meta name="DC.Identifier.DOI" content="10.5555/dc.1">')))
      .toBe("10.5555/dc.1");
  });

  it("reads DC.identifier carrying an info:doi/ prefix", () => {
    expect(extractPrimaryDOI(withMeta('<meta name="DC.identifier" content="info:doi/10.5555/ingenta.1">')))
      .toBe("10.5555/ingenta.1");
  });

  it("reads the DOI from a later DC.identifier when the first is a handle", () => {
    expect(extractPrimaryDOI(withMeta(
      '<meta name="DC.identifier" content="http://hdl.handle.net/1234/5678"><meta name="DC.identifier" content="10.5555/second.1">')))
      .toBe("10.5555/second.1");
  });
});

describe("lone DOI adoption", () => {
  const TITLE = "A distinctive article title about replication";
  const page = (meta: string, body: string) =>
    new JSDOM(`<!DOCTYPE html><html><head><meta name="citation_title" content="${TITLE}">${meta}</head><body>${body}</body></html>`,
      {url: "https://example.org/article"}).window.document;

  it("adopts the only DOI as the article's when the title is confirmed", () => {
    const doc = page("", `<h1>${TITLE}</h1><a href="https://doi.org/10.5555/lone.1">doi</a>`);
    beginDomScanPass();
    const result = classifyPageDois(doc);
    expect(result.articleDois).toEqual(["10.5555/lone.1"]);
    expect(result.otherDois).toEqual([]);
    expect(extractPrimaryDOI(doc)).toBe("10.5555/lone.1");
    beginDomScanPass();
    expect(extractPrimaryDOI(doc)).toBe("10.5555/lone.1");
  });

  it("does not adopt when two distinct DOIs are present", () => {
    const doc = page("", `<h1>${TITLE}</h1><a href="https://doi.org/10.5555/one.1">a</a><a href="https://doi.org/10.5555/two.2">b</a>`);
    beginDomScanPass();
    expect(classifyPageDois(doc).articleDois).toEqual([]);
    expect(extractPrimaryDOI(doc)).toBeNull();
  });

  it("does not adopt without a title matching the page metadata", () => {
    const doc = new JSDOM(`<!DOCTYPE html><html><head></head><body><h1>An unrelated heading here</h1><a href="https://doi.org/10.5555/lone.2">doi</a></body></html>`,
      {url: "https://example.org/other"}).window.document;
    beginDomScanPass();
    expect(classifyPageDois(doc).articleDois).toEqual([]);
    expect(extractPrimaryDOI(doc)).toBeNull();
  });
});

describe("lone DOI adoption — extensions and self-references", () => {
  const TITLE = "A distinctive article title about replication";
  const page = (body: string) =>
    new JSDOM(`<!DOCTYPE html><html><head><meta name="citation_title" content="${TITLE}"></head><body>${body}</body></html>`,
      {url: "https://example.org/preprint"}).window.document;

  it("treats DOI text glued to neighbouring words as the same DOI", () => {
    const doc = page(`<h1>${TITLE}</h1><a href="https://doi.org/10.5555/lone.1">doi</a>
      <div>Cite: https://doi.org/10.5555/lone.1Chicago Manual of Style https://doi.org/10.5555/lone.1.Modern</div>`);
    beginDomScanPass();
    const result = classifyPageDois(doc);
    expect(result.articleDois).toEqual(["10.5555/lone.1"]);
    expect(result.otherDois).toEqual([]);
  });

  it("adopts a DOI from a reference entry that cites the page's own title", () => {
    document.head.innerHTML = `<meta name="citation_title" content="${TITLE}">`;
    document.body.innerHTML = `<h1>${TITLE}</h1>
      <div class="references citations"><ul>
        <li><p>Smith, J. 2018. "${TITLE}." Working Paper. <a href="https://doi.org/10.5555/self.1">https://doi.org/10.5555/self.1</a></p></li>
      </ul></div>`;
    beginDomScanPass();
    const result = classifyPageDois(document);
    expect(result.articleDois).toEqual(["10.5555/self.1"]);
    expect(result.referenceDois).toEqual([]);
    expect(extractPrimaryDOI(document)).toBe("10.5555/self.1");
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  it("does not adopt a reference whose entry is about something else", () => {
    history.pushState({}, "", "/other-page");
    document.head.innerHTML = `<meta name="citation_title" content="${TITLE}">`;
    document.body.innerHTML = `<h1>${TITLE}</h1><div class="references citations"><ul>
      <li><p>Smith, J. 2018. "Something else entirely." <a href="https://doi.org/10.5555/other.1">https://doi.org/10.5555/other.1</a></p></li>
    </ul></div>`;
    beginDomScanPass();
    expect(classifyPageDois(document).articleDois).toEqual([]);
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });
});

describe("findReferenceEntries — ignores FLoRA's own UI and empty wrappers", () => {
  const docOf = (body: string) => new JSDOM(`<!DOCTYPE html><html><body>${body}</body></html>`).window.document;
  const entry = (n: number) => `Author ${n}. A cited article number ${n}. Journal 20${10 + n}.`;

  it("skips flora UI spans after a References heading", () => {
    const doc = docOf(`<h2>References</h2><p>${entry(1)}</p><p>${entry(2)}</p>
      <span class="flora-pill-row" data-flora-ui><span class="flora-indicator-pill">10.1234/abc</span></span>`);
    expect(findReferenceEntries(doc)).toHaveLength(2);
  });

  it("skips pill popover rows nested in a reference list", () => {
    const doc = docOf(`<div class="references"><div>${entry(1)}</div><div>${entry(2)}</div>
      <div data-flora-ui><div>a</div><div>b</div><div>c</div></div></div>`);
    const entries = findReferenceEntries(doc);
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => !e.element.hasAttribute("data-flora-ui"))).toBe(true);
  });

  it("does not let empty sibling wrappers outvote the real entries", () => {
    const doc = docOf(`<div class="references"><p></p><p></p><p></p>
      <div class="ref">${entry(1)}</div><div class="ref">${entry(2)}</div></div>`);
    const entries = findReferenceEntries(doc);
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.element.classList.contains("ref"))).toBe(true);
  });
});

describe("lone DOI adoption — heading cited with the DOI", () => {
  const TITLE = "A distinctive article title about replication";
  const DOI = "10.5555/self.cited";
  const page = (body: string) =>
    new JSDOM(`<!DOCTYPE html><html><head><title>Journal of Examples</title></head><body>${body}</body></html>`,
      {url: "https://example.org/article"}).window.document;

  it("adopts a DOI cited in a how-to-cite paragraph that names the heading's title", () => {
    const doc = page(`<h1>${TITLE}</h1><p>How to cite: Smith J. (2020). ${TITLE}. Journal of Examples. <a href="https://doi.org/${DOI}">https://doi.org/${DOI}</a></p>`);
    beginDomScanPass();
    const result = classifyPageDois(doc);
    expect(result.articleDois).toEqual([DOI]);
    expect(result.otherDois).toEqual([]);
  });

  it("does not adopt when the citation names a different title", () => {
    const doc = page(`<h1>${TITLE}</h1><p>See Smith J. (2020). A completely different paper on another subject. <a href="https://doi.org/${DOI}">https://doi.org/${DOI}</a></p>`);
    beginDomScanPass();
    expect(classifyPageDois(doc).articleDois).toEqual([]);
  });

  it("does not adopt when one block wraps both the heading and the DOI", () => {
    const doc = page(`<blockquote><h1>${TITLE}</h1> <a href="https://doi.org/${DOI}">https://doi.org/${DOI}</a></blockquote>`);
    beginDomScanPass();
    expect(classifyPageDois(doc).articleDois).toEqual([]);
  });
});

describe("lone DOI adoption on a page that swaps its paper in place", () => {
  const A = "A distinctive article title about replication";
  const B = "Another paper entirely about false positives";
  const cite = (title: string, doi: string) =>
    `<p id="cite">Smith J. (2020). ${title}. Journal of Examples. <a href="https://doi.org/${doi}">https://doi.org/${doi}</a></p>`;
  const page = () =>
    new JSDOM(`<!DOCTYPE html><html><head><title>Paper viewer</title></head><body><main id="viewer"><h1 id="t">${A}</h1>${cite(A, "10.5555/paper.a")}</main></body></html>`,
      {url: "https://example.org/viewer"}).window.document;
  const adopt = (doc: Document) => {
    beginDomScanPass();
    return classifyPageDois(doc).articleDois;
  };

  it("adopts the new paper's DOI when the heading and citation change in place", () => {
    const doc = page();
    expect(adopt(doc)).toEqual(["10.5555/paper.a"]);
    doc.getElementById("t")!.textContent = B;
    doc.getElementById("cite")!.outerHTML = cite(B, "10.5555/paper.b");
    expect(adopt(doc)).toEqual(["10.5555/paper.b"]);
    expect(extractPrimaryDOI(doc)).toBe("10.5555/paper.b");
  });

  it("adopts the new paper's DOI when the old title pill stays inside the heading", () => {
    const doc = page();
    expect(adopt(doc)).toEqual(["10.5555/paper.a"]);
    const heading = doc.getElementById("t")!;
    heading.insertAdjacentHTML("beforeend", `<span class="flora-indicator-pill" data-flora-ui="">DOI OA PubPeer Reps</span>`);
    heading.firstChild!.textContent = B;
    doc.getElementById("cite")!.outerHTML = cite(B, "10.5555/paper.b");
    expect(adopt(doc)).toEqual(["10.5555/paper.b"]);
  });

  it("adopts the new paper's DOI when the whole block is replaced", () => {
    const doc = page();
    expect(adopt(doc)).toEqual(["10.5555/paper.a"]);
    doc.getElementById("viewer")!.innerHTML = `<h1>${B}</h1>${cite(B, "10.5555/paper.b")}`;
    expect(adopt(doc)).toEqual(["10.5555/paper.b"]);
  });

  it("drops the adopted DOI once the page no longer shows it", () => {
    const doc = page();
    expect(adopt(doc)).toEqual(["10.5555/paper.a"]);
    doc.getElementById("cite")!.outerHTML = `<p>See also Jones K. (2019). Unrelated work on memory. <a href="https://doi.org/10.5555/paper.c">https://doi.org/10.5555/paper.c</a></p>`;
    expect(adopt(doc)).toEqual([]);
    expect(extractPrimaryDOI(doc)).toBeNull();
  });

  it("keeps the adoption while the page is unchanged", () => {
    const doc = page();
    expect(adopt(doc)).toEqual(["10.5555/paper.a"]);
    expect(adopt(doc)).toEqual(["10.5555/paper.a"]);
  });
});

describe("classifyPageDois — ORE's own panels", () => {
  it("does not read the side panel's DOIs as the page's", () => {
    const doc = new JSDOM(`<!DOCTYPE html><html><body><h1>Some page about things</h1><p>https://doi.org/10.5555/page.1</p>
      <div id="flora-pubpeer-panel"><a href="https://doi.org/10.5555/panel.1">Replication</a> https://doi.org/10.5555/panel.2</div></body></html>`).window.document;
    beginDomScanPass();
    expect(classifyPageDois(doc).allDois).toEqual(["10.5555/page.1"]);
  });
});

describe("classifyPageDois — heading-fallback reference lists", () => {
  it("classes DOIs under a References heading as references", () => {
    const doc = new JSDOM(`<!DOCTYPE html><html><body><h1>Some page</h1><h2>References</h2>
      <div>Author 1. First cited article. Journal 2011. https://doi.org/10.5555/one.1</div>
      <div>Author 2. Second cited article. Journal 2012. https://doi.org/10.5555/two.2</div></body></html>`).window.document;
    beginDomScanPass();
    const result = classifyPageDois(doc);
    expect(result.referenceDois.sort()).toEqual(["10.5555/one.1", "10.5555/two.2"]);
    expect(result.otherDois).toEqual([]);
  });
});

describe("lone DOI adoption across history entries", () => {
  const TITLE = "A distinctive article title about replication";

  it("drops the adopted DOI after a same-URL navigation to a new history entry", () => {
    const dom = new JSDOM(`<!DOCTYPE html><html><head><meta name="citation_title" content="${TITLE}"></head><body><h1>${TITLE}</h1><a href="https://doi.org/10.5555/lone.9">doi</a></body></html>`,
      {url: "https://example.org/spa"});
    const nav = {currentEntry: {key: "a"}};
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    (globalThis as {window?: unknown}).window = {navigation: nav};
    try {
      beginDomScanPass();
      expect(classifyPageDois(dom.window.document).articleDois).toEqual(["10.5555/lone.9"]);
      nav.currentEntry.key = "b";
      dom.window.document.body.innerHTML = "<p>Different page</p>";
      beginDomScanPass();
      expect(extractPrimaryDOI(dom.window.document)).toBeNull();
    } finally {
      if (original) Object.defineProperty(globalThis, "window", original);
      else delete (globalThis as {window?: unknown}).window;
    }
  });
});

describe("coordinates and other numbers", () => {
  it("does not read coordinates as DOIs", () => {
    expect(extractDOIsFromText("Site A: 10.4806/-66.9036, elevation 900 m")).toEqual([]);
    expect(extractDOIsFromText("Site B: -10.48061/66.9036")).toEqual([]);
    expect(extractDOIsFromText("Site C: -110.12345/32.1234")).toEqual([]);
    expect(extractDOIsFromText("Grid 2010.12345/7.5 and 3.10.4567/8")).toEqual([]);
  });

  it("still finds DOIs after the usual separators", () => {
    expect(extractDOIsFromText("doi:10.1063/5.0290984 (2021)")).toEqual(["10.1063/5.0290984"]);
    expect(extractDOIsFromText("See https://doi.org/10.1117/12.818025.")).toEqual(["10.1117/12.818025"]);
    expect(extractDOIsFromText("(10.1038/nature12373)")).toEqual(["10.1038/nature12373"]);
    expect(extractDOIsFromText("id=doi-10.1371/journal.pone.0012345")).toEqual(["10.1371/journal.pone.0012345"]);
  });

  it("still finds a DOI after a hyphen bullet, with or without a space", () => {
    expect(extractDOIsFromText("- 10.1038/nature12373")).toEqual(["10.1038/nature12373"]);
    expect(extractDOIsFromText(["-10.1038/nature12373", "-10.1371/journal.pone.0012345"].join("\n")))
      .toEqual(["10.1038/nature12373", "10.1371/journal.pone.0012345"]);
    expect(extractDOIsFromText("− 10.1002/(SICI)1097-4679")).toEqual(["10.1002/(sici)1097-4679"]);
    expect(extractDOIsFromText("-10.48061/66.9036")).toEqual([]);
  });

  it("does not take a signed coordinate from a link's path", () => {
    expect(extractDoiFromHref("https://maps.example/place/-10.4806/66.9036/")).toBeNull();
    expect(extractDoiFromHref("https://maps.example/at/10.12345/-33.1")).toBeNull();
    expect(extractDoiFromHref("https://journal.example/article/10.1038/nature12373")).toBe("10.1038/nature12373");
  });

  it("does not link a coordinate written in page text", () => {
    const doc = new JSDOM("<body><p>Sampled at 10.4806/-66.9036 and -110.12345/32.1234.</p><p>Cite doi:10.1038/nature12373.</p></body>").window.document;
    expect(extractDOIs(doc)).toEqual(["10.1038/nature12373"]);
  });
});

describe("map credits", () => {
  const page = () => new JSDOM(`<body>
    <main><p>Post office opening hours.</p>
      <div class="mapboxgl-ctrl mapboxgl-ctrl-attrib"><div class="mapboxgl-ctrl-attrib-inner">
        <a href="https://www.openstreetmap.org/copyright">&copy; OpenStreetMap contributors</a>
        <a href="https://doi.org/10.2909/602507b2-96c7-47bb-b79d-7ba25e97d0a9">&copy; Copernicus</a>
      </div></div>
      <div class="leaflet-control-attribution">Land cover doi:10.2909/71c95a07-e296-44fc-b22b-415f42acfdf0</div>
      <p>Cite <a href="https://doi.org/10.1038/nature12373">this paper</a>.</p>
    </main></body>`).window.document;

  it("ignores DOIs a map widget uses to credit its tile data", () => {
    expect(extractDOIs(page())).toEqual(["10.1038/nature12373"]);
    expect(extractDoiOccurrences(page()).map((o) => o.doi)).toEqual(["10.1038/nature12373"]);
  });
});
