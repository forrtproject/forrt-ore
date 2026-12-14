import { describe, it, expect } from "vitest";
import { normaliseDOI } from "../../src/shared/doi-normalise";

describe("normaliseDOI", () => {
  it("returns bare DOI lowercased", () => {
    expect(normaliseDOI("10.1234/Example.Article")).toBe(
      "10.1234/example.article"
    );
  });

  it("strips https://doi.org/ prefix", () => {
    expect(normaliseDOI("https://doi.org/10.1000/test")).toBe("10.1000/test");
  });

  it("strips http://doi.org/ prefix", () => {
    expect(normaliseDOI("http://doi.org/10.1000/test")).toBe("10.1000/test");
  });

  it("strips https://dx.doi.org/ prefix", () => {
    expect(normaliseDOI("https://dx.doi.org/10.1000/test")).toBe(
      "10.1000/test"
    );
  });

  it("strips http://dx.doi.org/ prefix", () => {
    expect(normaliseDOI("http://dx.doi.org/10.1000/test")).toBe(
      "10.1000/test"
    );
  });

  it("strips doi: prefix", () => {
    expect(normaliseDOI("doi:10.1000/test")).toBe("10.1000/test");
  });

  it("handles mixed-case prefix", () => {
    expect(normaliseDOI("HTTPS://DOI.ORG/10.1000/Test")).toBe("10.1000/test");
  });

  it("trims whitespace", () => {
    expect(normaliseDOI("  10.1000/test  ")).toBe("10.1000/test");
  });

  it("lowercases the entire DOI", () => {
    expect(normaliseDOI("10.1038/Nature12373")).toBe("10.1038/nature12373");
  });

  it("handles long registrant codes", () => {
    expect(normaliseDOI("10.12345/long.path/sub")).toBe(
      "10.12345/long.path/sub"
    );
  });

  it("returns null for empty string", () => {
    expect(normaliseDOI("")).toBeNull();
  });

  it("returns null for random text", () => {
    expect(normaliseDOI("not a doi")).toBeNull();
  });

  it("returns null for DOI missing registrant (too few digits)", () => {
    expect(normaliseDOI("10.12/short")).toBeNull();
  });

  it("returns null for string starting with wrong prefix", () => {
    expect(normaliseDOI("11.1000/wrong")).toBeNull();
  });

  it("returns null for just a URL prefix with no DOI", () => {
    expect(normaliseDOI("https://doi.org/")).toBeNull();
  });

  it("collapses a doubled slash after the registrant (PubMed's legacy APA form)", () => {
    expect(normaliseDOI("10.1037//0022-3514.74.5.1252")).toBe("10.1037/0022-3514.74.5.1252");
    expect(normaliseDOI("https://doi.org/10.1037//0022-3514.74.5.1252")).toBe("10.1037/0022-3514.74.5.1252");
  });

  it("strips a publisher tracking query string", () => {
    expect(normaliseDOI("https://doi.org/10.1002/job.2278?af=R")).toBe(
      "10.1002/job.2278"
    );
  });

  it("strips a fragment anchor", () => {
    expect(normaliseDOI("https://doi.org/10.1002/job.2278#abstract")).toBe(
      "10.1002/job.2278"
    );
  });

  it("strips a share fragment appended after the DOI", () => {
    expect(
      normaliseDOI("https://doi.org/10.1080/09645292.2010.545518#.Us5z4LSsxK0")
    ).toBe("10.1080/09645292.2010.545518");
  });

  it("strips a query string that arrived percent-encoded", () => {
    expect(normaliseDOI("https://doi.org/10.1002%2Fjob.2278%3Faf%3DR")).toBe(
      "10.1002/job.2278"
    );
  });

  it("strips a query string ahead of a fragment", () => {
    expect(normaliseDOI("https://doi.org/10.1002/job.2278?af=R#abstract")).toBe(
      "10.1002/job.2278"
    );
  });

  it("keeps a trailing '#' — a SICI check character, not a fragment", () => {
    expect(
      normaliseDOI("10.1002/(SICI)1097-0142(19960101)77:1<1::AID-CNCR1>3.0.CO;2-#")
    ).toBe("10.1002/(sici)1097-0142(19960101)77:1<1::aid-cncr1>3.0.co;2-#");
  });

  it("strips an info:doi/ prefix", () => {
    expect(normaliseDOI("info:doi/10.2224/sbp.2008.36.6.753")).toBe("10.2224/sbp.2008.36.6.753");
  });

  it("returns null when the DOI is only a query string", () => {
    expect(normaliseDOI("https://doi.org/?af=R")).toBeNull();
  });

  it("rejects a coordinate pair whose second number is signed", () => {
    expect(normaliseDOI("10.4806/-66.9036")).toBeNull();
    expect(normaliseDOI("10.4806/+66.9036")).toBeNull();
    expect(normaliseDOI("10.4806/−66.9036")).toBeNull();
  });

  it("keeps real DOIs whose suffix is a plain decimal", () => {
    expect(normaliseDOI("10.1063/5.0290984")).toBe("10.1063/5.0290984");
    expect(normaliseDOI("10.1117/12.818025")).toBe("10.1117/12.818025");
  });
});

describe("normaliseDOI without a suffix", () => {
  it.each([
    "10.1177_15330338261465744",
    "10.1177",
    "10.1177/",
    "1465744",
  ])("rejects %s", (raw) => {
    expect(normaliseDOI(raw)).toBeNull();
  });

  it("keeps the slashed form SAGE lists beside the underscore one", () => {
    expect(normaliseDOI("10.1177/15330338261465744")).toBe("10.1177/15330338261465744");
  });
});
