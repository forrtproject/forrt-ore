import type { DoiString } from "./types";

const URL_QUERY_OR_FRAGMENT = /\?.*$|#.+$/s;

const DOI_PREFIXES = [
  "https://doi.org/",
  "http://doi.org/",
  "https://dx.doi.org/",
  "http://dx.doi.org/",
  "doi:",
  "info:doi/",
];

/**
 * Normalise a raw DOI string by stripping known prefixes and lowercasing.
 * Returns null if the input is not a valid DOI.
 *
 * Accepts `unknown` rather than `string` because callers feed values out of
 * JSON.parse (Crossref/OpenAlex/JSON-LD/cached storage) where the runtime
 * value can be a number, array, null, etc. even when typed as string.
 */
export function normaliseDOI(raw: unknown): DoiString | null {
  if (typeof raw !== "string") return null;
  let doi = raw.trim();

  // Decode percent-encoded DOIs (e.g. 10.1088%2F0960-1317%2F16%2F3%2F007)
  if (doi.includes("%")) {
    try {
      doi = decodeURIComponent(doi);
    } catch {
      // Invalid encoding — continue with raw value
    }
  }

  for (const prefix of DOI_PREFIXES) {
    if (doi.toLowerCase().startsWith(prefix)) {
      doi = doi.slice(prefix.length);
      break;
    }
  }

  doi = doi.replace(URL_QUERY_OR_FRAGMENT, "");

  // A valid DOI starts with "10." followed by a registrant code
  if (!/^10\.\d{4,}/.test(doi)) {
    return null;
  }

  // PubMed prints some legacy APA DOIs with a doubled slash after the
  // registrant ("10.1037//0022-3514.74.5.1252"); doi.org resolves both forms
  // to the same work, and every lookup keys the single-slash one.
  doi = doi.replace(/^(10\.\d{4,})\/{2,}/, "$1/");

  if (!/^10\.\d{4,}(?:\.\d+)*\/\S/.test(doi)) return null;

  // A signed number after the slash is a coordinate pair ("10.4806/-66.9036"); no registered DOI suffix starts with one.
  if (/^10\.\d{4,}(?:\.\d+)*\/[-+−]\d/.test(doi)) return null;

  return doi.toLowerCase() as DoiString;
}
