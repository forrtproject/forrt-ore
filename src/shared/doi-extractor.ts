import {isWordOnline} from "@shared/word-online";
import {editorReferenceElements} from "@shared/document-editor";
import type { DoiString, ClassifiedDois, PageType } from "./types";
import { normaliseDOI } from "./doi-normalise";
import { searchParamKeys } from "./search-param-keys";
import { debugLog } from "./debug";
import { FLORA_UI_SELECTOR } from "./flora-ui";
import { currentPageEntry, isSamePage, type PageEntry } from "./page-identity";
import { findArticleTitle, findMatchedArticleTitle, siteArticleTitle, titleContainsText } from "./article-title";

// DOI suffixes may contain parens, semicolons, and slashes (e.g. SICI DOIs),
// but a trailing slash followed by a bare word (e.g. /full, /abstract) is
// journal URL routing, not part of the DOI.
// "10." inside a longer number, or a signed one with a numeric tail, is a coordinate ("-10.4806/66.9"), not a DOI;
// a hyphen bullet before a DOI with a word suffix ("-10.1038/nature12373") is still one.
const NOT_MID_NUMBER = `(?<![\\d.])(?:(?<!(?:^|[^A-Za-z0-9])[-+\\u2212])|(?=10\\.\\d{4,}(?:\\.\\d+)*\\/[A-Za-z(]))`;
const SUFFIX_CHARS = `[^\\s,/\\]}>'"<#?&\\\\]`;
const EXTRA_SLASH = `(?:\\/(?![a-zA-Z-]+(?:[/\\s,#?&<>{}\\[\\]]|$))${SUFFIX_CHARS}+)*`;
const DOI_REGEX = new RegExp(`${NOT_MID_NUMBER}(10\\.\\d{4,}(?:\\.\\d+)*\\/${SUFFIX_CHARS}+${EXTRA_SLASH})`, "g");
const HREF_PATH_DOI_REGEX = new RegExp(`${NOT_MID_NUMBER}\\b(10\\.\\d{4,}(?:\\.\\d+)*\\/[^\\s&"'#?]+)`);

// innerText renders &lt;/&gt; as literal < >, which SICI DOIs use — allow them
// here so e.g. 10.1002/(SICI)...18:4<303::AID-SMJ869>3.0.CO;2-G isn't truncated.
const TEXT_SUFFIX_CHARS = `[^\\s,/\\]'"#?&\\\\]`;
const TEXT_EXTRA_SLASH = `(?:\\/(?![a-zA-Z-]+(?:[/\\s,#?&<>{}\\[\\]]|$))${TEXT_SUFFIX_CHARS}+)*`;
export const DOI_TEXT_REGEX = new RegExp(`${NOT_MID_NUMBER}(10\\.\\d{4,}(?:\\.\\d+)*\\/${TEXT_SUFFIX_CHARS}+${TEXT_EXTRA_SLASH})`, "g");

// Zero-width chars sites insert inside DOIs for line-wrapping — stripped so a
// wrapped DOI rejoins. U+FEFF stays: JAMA uses it as a separator *after* a
// DOI (no real whitespace), and stripping it would glue the DOI to "PubMed".
const WORD_BREAK_CHARS = /[\u200B\u200C\u200D\u00AD\u2060]/g;

const ENCODED_DOI_REGEX = /(?<![\d.])(10\.\d{4,}(?:\.\d+)*%2[fF][^\s,/\]}>'"<#?&\\]+)/g;

function decodeEncodedDois(text: string): string {
  return text.replace(ENCODED_DOI_REGEX, (match) => {
    try {
      return decodeURIComponent(match);
    } catch {
      return match;
    }
  });
}

// Real DOI suffixes are almost never 1 char — "10.1016/j" is HTML splitting
// a DOI across elements, not a real DOI.
function isValidDoiSuffix(doi: string): boolean {
  const slashIdx = doi.indexOf("/");
  if (slashIdx === -1) return false;
  const suffix = doi.slice(slashIdx + 1);
  return suffix.length >= 2;
}

function cleanDoiTrailing(raw: string): string {
  let cleaned = raw.replace(/[.,;:]+$/, "");
  // An unbalanced trailing ')' is sentence punctuation, not part of the DOI.
  let opens = 0;
  let lastBalanced = cleaned.length;
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === "(") opens++;
    else if (cleaned[i] === ")") {
      if (opens > 0) {
        opens--;
      } else {
        lastBalanced = i;
        break;
      }
    }
  }
  cleaned = cleaned.slice(0, lastBalanced);
  cleaned = cleaned.replace(/[.,;:]+$/, "");
  let prev: string;
  do {
    prev = cleaned;
    cleaned = cleaned.replace(/\([^()]*\)$/, "").replace(/[.,;:]+$/, "");
  } while (cleaned !== prev);
  return cleaned;
}

const CITED_DOI_PARAMS = new Set(["refdoi", "doioflink"]);

// Reference-list links are often publisher landing pages, not doi.org, so the
// DOI has to be dug out of a query param or the URL path.
export function extractDoiFromHref(href: string): DoiString | null {
  if (!href) return null;

  const direct = normaliseDOI(href);
  if (direct) return direct;

  try {
    const url = new URL(href);
    const params = url.searchParams;
    for (const key of searchParamKeys(params)) {
      if (CITED_DOI_PARAMS.has(key.toLowerCase())) {
        const fromCitedParam = normaliseDOI(params.get(key) ?? "");
        if (fromCitedParam) return fromCitedParam;
      }
    }
    if (url.pathname.endsWith("/servlet/linkout") && params.has("key")) return normaliseDOI(params.get("key")!);
    for (const key of searchParamKeys(params)) {
      if (key.toLowerCase() === "doi") {
        const fromParam = normaliseDOI(params.get(key) ?? "");
        if (fromParam) return fromParam;
      }
    }
    const idName = (params.get("identifierName") ?? params.get("identifier_name") ?? "").toLowerCase();
    if (idName === "doi") {
      const val = params.get("identifierValue") ?? params.get("identifier_value") ?? "";
      const fromIdParam = normaliseDOI(val);
      if (fromIdParam) return fromIdParam;
    }
  } catch {
    // invalid URL — fall through to path-embedded match
  }

  try {
    const decoded = decodeURIComponent(href);
    const m = decoded.match(HREF_PATH_DOI_REGEX);
    if (m) {
      const cleaned = cleanDoiTrailing(m[1]);
      if (isValidDoiSuffix(cleaned)) {
        const fromPath = normaliseDOI(cleaned);
        if (fromPath) return fromPath;
      }
    }
  } catch {
    // invalid percent-encoding — give up
  }

  return null;
}

export function extractDOIs(doc: Document): DoiString[] {
  const found = new Set<DoiString>();

  const sizeBefore = (layer: string) => {
    const s = found.size;
    return () => {
      if (found.size > s) debugLog(`Extractor: ${layer} added ${found.size - s} DOI(s)`);
    };
  };

  let after = sizeBefore("URL");
  extractFromUrl(doc, found);
  after();

  after = sizeBefore("meta");
  extractFromMeta(doc, found);
  after();

  after = sizeBefore("JSON-LD");
  extractFromJsonLd(doc, found);
  after();

  after = sizeBefore("DOI links");
  extractFromDoiLinks(doc, found);
  after();

  after = sizeBefore("visible text");
  extractFromVisibleText(doc, found);
  after();

  // Google Sheets renders cells on canvas — text lives only in innerHTML.
  if (isGoogleSheets(doc) && doc.body) {
    after = sizeBefore("Sheets innerHTML");
    const html = doc.body.innerHTML;
    const cleaned = decodeEncodedDois(html.replace(WORD_BREAK_CHARS, ""));
    for (const match of cleaned.matchAll(DOI_REGEX)) {
      const raw = cleanDoiTrailing(match[1]);
      if (!isValidDoiSuffix(raw)) continue;
      const doi = normaliseDOI(raw);
      if (doi) found.add(doi);
    }
    after();
  }

  const result = [...found];
  debugLog(`Extractor: ${result.length} unique DOI(s) found`, result);
  return result;
}

function withoutNestedUrls(href: string): string {
  try {
    const url = new URL(href);
    const kept = new URLSearchParams();
    url.searchParams.forEach((value, key) => {
      if (!/^https?:\/\//i.test(value)) kept.append(key, value);
    });
    const query = kept.toString();
    return `${url.origin}${url.pathname}${query ? `?${query}` : ""}${url.hash}`;
  } catch {
    return href;
  }
}

function extractFromUrl(doc: Document, found: Set<DoiString>): void {
  const url = decodeEncodedDois(withoutNestedUrls(doc.location?.href ?? ""));
  const matches = url.matchAll(DOI_REGEX);
  for (const match of matches) {
    const cleaned = cleanDoiTrailing(match[1]);
    if (!isValidDoiSuffix(cleaned)) continue;
    const doi = normaliseDOI(cleaned);
    if (doi) found.add(doi);
  }
}

const PRIMARY_DOI_META = [
  'meta[name="citation_doi" i]',
  'meta[property="citation_doi" i]',
  'meta[name="bepress_citation_doi" i]',
  'meta[name="prism.doi" i]',
  'meta[name="dc.identifier.doi" i]',
  'meta[name="dc.identifier" i]',
  'meta[name="doi" i]',
];

function extractFromMeta(doc: Document, found: Set<DoiString>): void {
  for (const selector of PRIMARY_DOI_META) {
    for (const el of doc.querySelectorAll<HTMLMetaElement>(selector)) {
      const doi = normaliseDOI(el.content);
      if (doi) found.add(doi);
    }
  }
}

function extractFromJsonLd(doc: Document, found: Set<DoiString>): void {
  const scripts = doc.querySelectorAll<HTMLScriptElement>(
    'script[type="application/ld+json"]'
  );

  for (const script of scripts) {
    try {
      const data = JSON.parse(script.textContent ?? "");
      const items = Array.isArray(data) ? data : [data];

      for (const item of items) {
        if (typeof item?.["@id"] === "string") {
          const doi = normaliseDOI(item["@id"]);
          if (doi) found.add(doi);
        }
        if (typeof item?.doi === "string") {
          const doi = normaliseDOI(item.doi);
          if (doi) found.add(doi);
        }
      }
    } catch {
      // invalid JSON-LD
    }
  }
}

// Map widgets credit their tile data with DOI links (Copernicus land datasets); those aren't what the page is about.
const MAP_CREDITS_SELECTOR = [
  ".mapboxgl-ctrl-attrib",
  ".maplibregl-ctrl-attrib",
  ".leaflet-control-attribution",
  ".ol-attribution",
  ".gm-style-cc",
  ".esri-attribution",
].join(", ");

// ORE's own panels list the article's replications and references; reading
// them back as page DOIs would validate and look up dozens of DOIs on every
// rescan, and outvote the one DOI the page itself shows.
const NOT_PAGE_SELECTOR = `${MAP_CREDITS_SELECTOR}, #flora-pubpeer-panel, #flora-banner-host, #flora-sheets-modal`;

function extractFromDoiLinks(doc: Document, found: Set<DoiString>): void {
  const links = doc.querySelectorAll<HTMLAnchorElement>("a[href]");
  for (const link of links) {
    const href = link.href;
    if (!href || link.closest(NOT_PAGE_SELECTOR)) continue;
    const doi = normaliseDOI(href);
    if (doi) found.add(doi);
  }
}

/** Where a DOI was found on the page — drives where UI is anchored. */
export type DoiOccurrenceKind =
  | "link-text"
  | "link-doi-org"
  | "link-embedded"
  | "text";

export interface DoiOccurrence {
  doi: DoiString;
  source: HTMLElement;
  /** UI anchor: the containing reference entry when there is one, else `source`. */
  anchor: HTMLElement;
  kind: DoiOccurrenceKind;
}

export function extractDoiOccurrences(doc: Document): DoiOccurrence[] {
  const occurrences: DoiOccurrence[] = [];
  if (!doc.body || !pageMightContainDoi(doc)) return occurrences;
  const word = isWordOnline(doc.URL);

  // Anchor DOIs to their reference entry, not a per-link "Crossref" button.
  const entrySet = new Set<HTMLElement>(
    findReferenceEntries(doc).map((e) => e.element)
  );
  const pickAnchor = (el: HTMLElement): HTMLElement => {
    let cur: HTMLElement | null = el;
    while (cur) {
      if (entrySet.has(cur)) return cur;
      cur = cur.parentElement;
    }
    return el;
  };

  for (const link of doc.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (link.closest(FLORA_UI_SELECTOR) || link.closest(MAP_CREDITS_SELECTOR)) continue;
    if (word && link.closest('[aria-hidden="true"]')) continue;
    const textDois = new Set<DoiString>();
    const linkText = link.innerText || link.textContent || "";
    const cleaned = decodeEncodedDois(linkText.replace(WORD_BREAK_CHARS, ""));
    for (const match of cleaned.matchAll(DOI_TEXT_REGEX)) {
      const raw = cleanDoiTrailing(match[1]);
      if (!isValidDoiSuffix(raw)) continue;
      const doi = normaliseDOI(raw);
      if (doi) textDois.add(doi);
    }
    for (const doi of textDois) {
      occurrences.push({ doi, source: link, anchor: pickAnchor(link), kind: "link-text" });
    }

    const direct = normaliseDOI(link.href);
    if (direct && !textDois.has(direct)) {
      occurrences.push({ doi: direct, source: link, anchor: pickAnchor(link), kind: "link-doi-org" });
    } else if (!direct) {
      const embedded = extractDoiFromHref(link.href);
      if (embedded && !textDois.has(embedded)) {
        occurrences.push({ doi: embedded, source: link, anchor: pickAnchor(link), kind: "link-embedded" });
      }
    }
  }

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      const el = node as Element;
      const tag = el.localName;
      if (tag === "script" || tag === "style" || tag === "noscript" || tag === "a") {
        return NodeFilter.FILTER_REJECT;
      }
      if (el.matches(FLORA_UI_SELECTOR) || el.matches(MAP_CREDITS_SELECTOR)) return NodeFilter.FILTER_REJECT;
      if (word && el.getAttribute("aria-hidden") === "true") return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_SKIP;
    },
  });

  let node: Node | null;
  while ((node = walker.nextNode())) {
    const raw = (node as Text).data;
    if (!raw || raw.length < 12) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    const cleaned = decodeEncodedDois(raw.replace(WORD_BREAK_CHARS, ""));
    const seen = new Set<DoiString>();
    for (const match of cleaned.matchAll(DOI_TEXT_REGEX)) {
      const trimmed = cleanDoiTrailing(match[1]);
      if (!isValidDoiSuffix(trimmed)) continue;
      const doi = normaliseDOI(trimmed);
      if (!doi || seen.has(doi)) continue;
      seen.add(doi);
      occurrences.push({ doi, source: parent, anchor: pickAnchor(parent), kind: "text" });
    }
  }

  return occurrences;
}

const DOI_PROBE_REGEX = /10\.\d{4,}/;

/** Cheap, over-inclusive test for whether a subtree could contain a DOI. */
export function containsDoiCandidate(el: Element): boolean {
  const text = el.textContent ?? "";
  if (text.length >= 12 && DOI_PROBE_REGEX.test(text)) return true;
  if (el.matches?.('a[href*="10."]')) return true;
  return el.querySelector?.('a[href*="10."]') !== null;
}

function extractFromVisibleText(doc: Document, found: Set<DoiString>): void {
  if (!pageMightContainDoi(doc)) return;
  let rawText = doc.body?.innerText || doc.body?.textContent || "";
  for (const credits of doc.querySelectorAll<HTMLElement>(NOT_PAGE_SELECTOR)) {
    const creditsText = credits.innerText || credits.textContent;
    if (creditsText) rawText = rawText.replace(creditsText, " ");
  }
  const bodyText = decodeEncodedDois(rawText.replace(WORD_BREAK_CHARS, ""));
  const matches = bodyText.matchAll(DOI_TEXT_REGEX);
  for (const match of matches) {
    const cleaned = cleanDoiTrailing(match[1]);
    if (!isValidDoiSuffix(cleaned)) continue;
    const doi = normaliseDOI(cleaned);
    if (doi) found.add(doi);
  }
}

// Authoritative sources only — body text/links would pick up cited DOIs.
let _primaryDoiCache: { epoch: number; doc: Document; result: DoiString | null } | null = null;
let _adoptedPrimary: { doc: Document; entry: PageEntry; doi: DoiString; title: HTMLElement; titleText: string } | null = null;

let _awaitingTitle = false;
export const awaitingArticleTitle = () => _awaitingTitle;

const pageEntry = (doc: Document): PageEntry => ({ href: doc.location?.href ?? "", key: currentPageEntry().key });

const headingText = (title: HTMLElement) => ownText(title).replace(/\s+/g, " ").trim();

// An adopted DOI rests on the title that confirmed it. A page that swaps its
// content in place keeps its URL, so a changed or replaced title ends it.
function adoptedPrimaryDoi(doc: Document): DoiString | null {
  const adopted = _adoptedPrimary;
  if (adopted?.doc !== doc || !isSamePage(adopted.entry, pageEntry(doc))) return null;
  return adopted.title.isConnected && headingText(adopted.title) === adopted.titleText ? adopted.doi : null;
}

const VERSION_SUFFIX = /^[._-]v?\d+$/i;

const extendsAt = (d: DoiString, base: DoiString) => d.length > base.length && d.startsWith(base) && /[./_-]/.test(d[base.length]);

function mostSpecificDoi(dois: DoiString[]): DoiString {
  const deepest = dois
    .filter((d) => dois.some((b) => extendsAt(d, b) && !VERSION_SUFFIX.test(d.slice(b.length))))
    .sort((a, b) => b.length - a.length)[0];
  return deepest ?? dois.find((d) => !dois.some((b) => extendsAt(d, b))) ?? dois[0];
}

/** The page's own metadata, JSON-LD or URL names `doi`, not just a DOI ORE adopted for it. */
export function pageNamesDoi(doc: Document, doi: string): boolean {
  const found = new Set<DoiString>();
  extractFromMeta(doc, found);
  extractFromJsonLd(doc, found);
  extractFromUrl(doc, found);
  const wanted = doi.toLowerCase();
  return [...found].some((d) => d.toLowerCase() === wanted);
}

export function extractPrimaryDOI(doc: Document): DoiString | null {
  if (
    _primaryDoiCache &&
    _primaryDoiCache.epoch === _scanEpoch &&
    _primaryDoiCache.doc === doc
  ) {
    return _primaryDoiCache.result;
  }
  const found = new Set<DoiString>();
  extractFromMeta(doc, found);
  extractFromJsonLd(doc, found);
  extractFromUrl(doc, found);
  const result = found.size > 0 ? mostSpecificDoi([...found]) : adoptedPrimaryDoi(doc);
  _primaryDoiCache = { epoch: _scanEpoch, doc, result };
  return result;
}

// Figure, table and supplement DOIs: the article DOI plus a component tail
// (PLOS ".g001"/".t002"/".s001"/".sd001", "/fig-1", "/figures/3", "/table-2",
// "/supp-1"). They name parts of the article, not separate papers.
const COMPONENT_TAIL = /^[./](?:(?:g|t|s|sd)\d{3}|(?:fig(?:ure)?s?|tables?|supp[a-z]*)(?:[-_./]?\w+)?)$/i;
const PLOS_COMPONENT = /^10\.1371\/journal\.[a-z]+\.\d{7}\.(?:g|t|s|sd)\d{3}$/i;

/** True for a DOI naming a figure/table/supplement of `primary` (or a PLOS component DOI). */
export function isComponentDoi(doi: string, primary?: string | null): boolean {
  if (PLOS_COMPONENT.test(doi)) return true;
  if (!primary) return false;
  const d = doi.toLowerCase();
  const p = primary.toLowerCase();
  return d.length > p.length && d.startsWith(p) && COMPONENT_TAIL.test(d.slice(p.length));
}

export function extractDOIsFromText(text: string): DoiString[] {
  const found = findDOIsInText(text);
  debugLog(`extractDOIsFromText: ${found.length} DOI(s) from ${text.length} chars`);
  return found;
}

/** extractDOIsFromText without the debug line, for callers that scan many small chunks. */
export function findDOIsInText(text: string): DoiString[] {
  const found = new Set<DoiString>();
  const cleaned = decodeEncodedDois(text.replace(WORD_BREAK_CHARS, ""));
  for (const match of cleaned.matchAll(DOI_REGEX)) {
    const raw = cleanDoiTrailing(match[1]);
    if (!isValidDoiSuffix(raw)) continue;
    const doi = normaliseDOI(raw);
    if (doi) found.add(doi);
  }
  return [...found];
}

// Plural/list forms only: singular `citation`/`reference` is also Wiley's
// whole-article-body class, and matching it would treat the entire article
// as one giant reference list. `rlist` is excluded too — it's Wiley's generic
// <ul> reset, used for nav/footer lists having nothing to do with citations.
const REFERENCE_SECTION_RE = /(?:^|[-_\s])(?:cites|citations|bibliograph(?:y|ies)|references|reflist|ref-list|works-cited|footnotes|cited-by)(?:$|[-_\s])/i;

// For publishers (e.g. techscience.com) with no reference-section class/id at
// all — just a plain "References" heading among the article's other headings.
const REFERENCE_HEADING_RE = /^(?:\d+\.?\s*)?(?:references|bibliography|works\s+cited|literature\s+cited)\s*:?$/i;

function pageElementsWithin(root: Element): Element[] {
  const elements: Element[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) => (node as Element).matches(FLORA_UI_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) elements.push(node as Element);
  return elements;
}

function isReferenceContainer(el: Element): boolean {
  const cls = typeof el.className === "string" ? el.className : "";
  if (cls && REFERENCE_SECTION_RE.test(cls)) return true;
  if (el.id && REFERENCE_SECTION_RE.test(el.id)) return true;
  return false;
}

/** True when `el` sits inside, is, or contains a reference section. */
export function touchesReferenceSection(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (isReferenceContainer(node)) return true;
  }
  for (const descendant of el.querySelectorAll("[class],[id]")) {
    if (isReferenceContainer(descendant)) return true;
  }
  return false;
}

// Per-pass memo: findReferenceContainers runs several times per handler pass
// and a full-document scan is expensive. beginDomScanPass() bumps the epoch.
let _scanEpoch = 0;
let _refContainerCache: { epoch: number; doc: Document; result: Element[] } | null = null;
let _refEntryCache: { epoch: number; doc: Document; result: ReferenceEntry[] } | null = null;
let _doiProbeCache: { epoch: number; doc: Document; result: boolean } | null = null;

export function pageMightContainDoi(doc: Document): boolean {
  if (
    _doiProbeCache &&
    _doiProbeCache.epoch === _scanEpoch &&
    _doiProbeCache.doc === doc
  ) {
    return _doiProbeCache.result;
  }
  const result = !!doc.body && containsDoiCandidate(doc.body);
  _doiProbeCache = { epoch: _scanEpoch, doc, result };
  return result;
}

export function beginDomScanPass(): void {
  _scanEpoch++;
}

export function findReferenceContainers(doc: Document): Element[] {
  if (
    _refContainerCache &&
    _refContainerCache.epoch === _scanEpoch &&
    _refContainerCache.doc === doc
  ) {
    return _refContainerCache.result;
  }

  const matched = doc.body ? pageElementsWithin(doc.body).filter(isReferenceContainer) : [];
  const result = matched.filter(
    (el) => !matched.some((other) => other !== el && other.contains(el))
  );

  _refContainerCache = { epoch: _scanEpoch, doc, result };
  return result;
}

export interface ReferenceEntry {
  element: HTMLElement;
  /** Empty when the entry needs DOI augmentation. */
  dois: DoiString[];
  /** Canonical `PMC…` id, set only when the entry cites one and has no DOI. */
  pmcid: string | null;
  text: string;
}

// Trailing action-link labels publishers glue after a citation (Crossref |
// PubMed | Google Scholar | ...) — stripped so they don't pollute augmentation
// queries or the rendered panel.
const REFERENCE_BUTTON_LABEL_RE =
  /[\s|·•,]+(?:Cross\s?Ref|PubMed(?:\s+Central)?|Web\s+of\s+Science|Google\s+Scholar|ISI|Medline|Scopus|CAS|View\s+(?:Article|in\s+Article|on\s+Publisher\s+Site)|Full[\s-]?Text|PDF|Free\s+Article|Open\s+Access|Find\s+in\s+Worldcat|ChemPort|Bing(?:\s+Scholar)?|OpenURL|DOI|Direct\s+Link|ADS|ProQuest|Show\s+Abstract|Read\s+(?:Article|Abstract))\b[\s.,;|·•®™]*$/i;

const LINK_ANNOTATION_RE = /\(\s*Open(?:s)?\s+in\s+a\s+new\s+(?:window|tab)\s*\)/gi;

function cleanReferenceText(text: string): string {
  let cleaned = text.replace(LINK_ANNOTATION_RE, " ").replace(/[^\S\n]+/g, " ").trim();
  let prev: string;
  do {
    prev = cleaned;
    cleaned = cleaned.replace(REFERENCE_BUTTON_LABEL_RE, "").trim();
  } while (cleaned !== prev);
  return cleaned;
}

function extractDoisFromEntry(
  entry: HTMLElement,
  text: string,
  hostDoi: DoiString | null
): DoiString[] {
  // Text wins over links: an entry's links are often "View"/"Cite" buttons
  // pointing at the *host* article, not the cited paper — using them first
  // made every Wiley cited-by row resolve to the host's own DOI.
  const cleaned = decodeEncodedDois(text.replace(WORD_BREAK_CHARS, ""));
  const inText = new Set<DoiString>();
  for (const match of cleaned.matchAll(DOI_TEXT_REGEX)) {
    const raw = cleanDoiTrailing(match[1]);
    if (!isValidDoiSuffix(raw)) continue;
    const doi = normaliseDOI(raw);
    if (doi) inText.add(doi);
  }
  if (inText.size > 0) return [...inText];
  for (const link of entry.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const doi = extractDoiFromHref(link.href);
    if (doi && doi !== hostDoi) return [doi];
  }
  return [];
}

// Entries that cite a PubMed Central id and no DOI — either spelled out
// ("PMCID: PMC12638941") or only as the href of a "PubMed Central" link.
// Wikipedia's citation template and several publishers render the id as
// "PMC 3741663", so the separator has to be optional.
const PMCID_TEXT_REGEX = /\bPMC[:\s]{0,2}(\d{3,9})\b/i;
const PMCID_HREF_REGEX = /ncbi\.nlm\.nih\.gov\/(?:pmc\/)?articles\/PMC(\d{3,9})/i;

function extractPmcIdFromEntry(entry: HTMLElement, text: string): string | null {
  const inText = PMCID_TEXT_REGEX.exec(text);
  if (inText) return `PMC${inText[1]}`;
  for (const link of entry.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const inHref = PMCID_HREF_REGEX.exec(link.href);
    if (inHref) return `PMC${inHref[1]}`;
  }
  return null;
}

// Reference lists almost always render as a sibling group of one tag
// (<li>, <p>, or <div>); the biggest such group is the entry list. `owner`
// says which element a node belongs to — its parent for ordinary siblings,
// its table for rows, whose entries are split across <tbody> sections.
function findLargestGroup(
  elements: readonly Element[],
  selector: string | null,
  owner: (node: HTMLElement) => Element | null = (node) => node.parentElement,
): HTMLElement[] {
  const byOwner = new Map<Element, HTMLElement[]>();
  for (const element of elements) {
    if (selector && !element.matches(selector)) continue;
    const node = element as HTMLElement;
    const key = owner(node);
    if (!key || !node.textContent?.trim()) continue;
    const group = byOwner.get(key) ?? [];
    group.push(node);
    byOwner.set(key, group);
  }
  let best: HTMLElement[] = [];
  for (const group of byOwner.values()) {
    if (group.length > best.length) best = group;
  }
  return best;
}

function entriesFromContainer(container: Element): HTMLElement[] {
  // Outermost <li>s only: a reference <li> can wrap its own nested action-link
  // <li>s (e.g. Frontiers' "Pubmed | CrossRef | ..."), which must not be
  // mistaken for separate entries.
  const elements = pageElementsWithin(container);
  const lis = elements.filter((el): el is HTMLElement => {
    if (el.localName !== "li") return false;
    const outer = el.parentElement?.closest("li");
    return !outer || outer === container || !container.contains(outer);
  });
  const pGroup = findLargestGroup(elements, "p");
  const divGroup = findLargestGroup(elements, "div");
  // A tabular bibliography: one citation per body row. Without this the only
  // children of the <table> are <thead>/<tbody>, so the whole table counts as
  // a single entry — one DOI gets a pill and every later row is skipped.
  // Rows group by their own table, so a table split across several <tbody>
  // sections keeps all its entries and a nested table stays separate.
  const rowGroup = findLargestGroup(elements, "tbody > tr, table > tr", (row) =>
    row.closest("table")
  );

  // Largest group wins, not just the first past the threshold: Oxford
  // Academic's per-reference <div> group otherwise loses to a single
  // reference's own 2-3 <p> link buttons.
  const componentGroup = findLargestGroup(elements, null, (node) =>
    node.tagName.includes("-") || node.constructor.name === "HTMLUnknownElement" ? node.parentElement : null
  );
  const best = [lis, pGroup, divGroup, rowGroup, componentGroup].reduce((a, b) => (b.length > a.length ? b : a));
  if (best.length >= 2) return best;

  let scope: Element = container;
  while (
    scope.children.length === 1 &&
    scope.firstElementChild &&
    /^(div|section|article)$/i.test(scope.firstElementChild.tagName)
  ) {
    scope = scope.firstElementChild;
  }
  const result: HTMLElement[] = [];
  for (const child of scope.children) {
    if (child instanceof HTMLElement && !child.closest(FLORA_UI_SELECTOR) && (child.textContent ?? "").trim().length > 0) {
      result.push(child);
    }
  }
  return result;
}

function collectSiblingsUntilHeading(heading: HTMLElement): HTMLElement[] {
  const siblings: HTMLElement[] = [];
  for (
    let node = heading.nextElementSibling as HTMLElement | null;
    node;
    node = node.nextElementSibling as HTMLElement | null
  ) {
    if (/^H[1-6]$/.test(node.tagName)) break;
    if (node.matches(FLORA_UI_SELECTOR)) continue;
    if ((node.textContent ?? "").trim().length > 0) {
      siblings.push(node);
    }
  }
  return siblings;
}

// Some SPA templates (researchsquare.com) render every section as an
// accordion with identical utility classes; the content panel is a cousin of
// the heading, not a sibling. Walk up looking for that cousin.
const MIN_ACCORDION_PANEL_TEXT = 100;
const MAX_ACCORDION_ANCESTOR_HOPS = 8;
function findAccordionPanel(heading: HTMLElement): Element | null {
  let node: Element | null = heading;
  for (let hop = 0; hop < MAX_ACCORDION_ANCESTOR_HOPS && node; hop++) {
    const sibling = node.nextElementSibling;
    if (sibling && (sibling.textContent ?? "").trim().length >= MIN_ACCORDION_PANEL_TEXT) {
      return sibling;
    }
    node = node.parentElement;
  }
  return null;
}

// Last resort, only when findReferenceContainers finds nothing: locate a
// "References" heading and use its siblings, or (accordion layouts) an
// ancestor's content-bearing cousin.
function findHeadingReferenceSiblings(doc: Document): HTMLElement[] {
  const headings = doc.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6");
  for (const heading of headings) {
    const text = (heading.textContent ?? "").trim();
    if (!REFERENCE_HEADING_RE.test(text)) continue;

    const siblings = collectSiblingsUntilHeading(heading);
    if (siblings.length >= 2) return siblings;

    const panel = findAccordionPanel(heading);
    if (panel) {
      const entries = entriesFromContainer(panel);
      if (entries.length >= 2) return entries;
    }
  }
  return [];
}

export function findReferenceEntries(doc: Document): ReferenceEntry[] {
  if (_refEntryCache && _refEntryCache.epoch === _scanEpoch && _refEntryCache.doc === doc) {
    return _refEntryCache.result;
  }
  const elements: HTMLElement[] = editorReferenceElements(doc);

  for (const container of findReferenceContainers(doc)) {
    elements.push(...entriesFromContainer(container));
  }

  if (elements.length === 0) {
    elements.push(...findHeadingReferenceSiblings(doc));
  }

  const hostDoi = extractPrimaryDOI(doc);
  const result = elements.map((element) => {
    const rendered = element.innerText ?? element.textContent ?? "";
    const dois = extractDoisFromEntry(element, rendered, hostDoi);
    const text = cleanReferenceText(rendered);
    return {
      element,
      dois,
      pmcid: dois.length === 0 ? extractPmcIdFromEntry(element, text) : null,
      text,
    };
  });
  _refEntryCache = { epoch: _scanEpoch, doc, result };
  return result;
}

function addDoisWithin(container: Element, found: Set<DoiString>): void {
  for (const link of container.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const doi = extractDoiFromHref(link.href);
    if (doi) found.add(doi);
  }
  const text = (container as HTMLElement).innerText ?? container.textContent ?? "";
  const cleaned = decodeEncodedDois(text.replace(WORD_BREAK_CHARS, ""));
  for (const match of cleaned.matchAll(DOI_TEXT_REGEX)) {
    const raw = cleanDoiTrailing(match[1]);
    if (!isValidDoiSuffix(raw)) continue;
    const doi = normaliseDOI(raw);
    if (doi) found.add(doi);
  }
}

function extractFromReferenceContainers(doc: Document, found: Set<DoiString>): void {
  const containers = findReferenceContainers(doc);
  for (const container of containers) addDoisWithin(container, found);
  if (containers.some((container) => entriesFromContainer(container).length > 0)) return;
  for (const sibling of findHeadingReferenceSiblings(doc)) addDoisWithin(sibling, found);
}

function pageTypeFromPath(doc: Document): PageType {
  const path = doc.location?.pathname?.toLowerCase() ?? "";
  if (/\/(toc|issues?|volumes?|search|browse|list|results?|catalog|archive|index)(\/|$)/.test(path)) {
    return "listing";
  }
  return "unknown";
}

const MAX_SELF_CITATION_CHARS = 600;

function ownText(el: HTMLElement): string {
  const clone = el.cloneNode(true) as HTMLElement;
  for (const ui of clone.querySelectorAll(FLORA_UI_SELECTOR)) ui.remove();
  return clone.textContent ?? "";
}

function headingCitedWithDoi(doc: Document, doi: DoiString): HTMLElement | null {
  const heading = findArticleTitle(doc);
  if (!heading || !doc.body) return null;
  for (const block of doc.body.querySelectorAll<HTMLElement>("p, li, dd, td, blockquote")) {
    if (block.contains(heading) || block.closest(FLORA_UI_SELECTOR)) continue;
    const text = ownText(block);
    if (text.length > MAX_SELF_CITATION_CHARS || !titleContainsText(heading, text)) continue;
    const linked = Array.from(block.querySelectorAll<HTMLAnchorElement>("a[href]")).some(
      (a) => extractDoiFromHref(a.href) === doi
    );
    if (linked || text.toLowerCase().includes(doi)) return heading;
  }
  return null;
}

function ownReferenceDoi(doc: Document, title: HTMLElement, referenceFound: Set<DoiString>): DoiString | null {
  const own = findReferenceEntries(doc).filter(
    (entry) => entry.dois.some((doi) => referenceFound.has(doi)) && titleContainsText(title, entry.text)
  );
  return own.length === 1 ? own[0].dois.find((doi) => referenceFound.has(doi))! : null;
}

export function classifyPageDois(doc: Document): ClassifiedDois {
  const authoritative = new Set<DoiString>();
  extractFromUrl(doc, authoritative);
  extractFromMeta(doc, authoritative);
  extractFromJsonLd(doc, authoritative);
  const articleFound = new Set<DoiString>(authoritative.size > 1 ? [mostSpecificDoi([...authoritative]), ...authoritative] : authoritative);
  const referenceFound = new Set<DoiString>();
  extractFromReferenceContainers(doc, referenceFound);
  const shown = new Set<DoiString>();
  extractFromDoiLinks(doc, shown);
  extractFromVisibleText(doc, shown);

  // ...and on the DOI still being on the page.
  const adopted = adoptedPrimaryDoi(doc);
  if (adopted && (shown.has(adopted) || referenceFound.has(adopted))) {
    if (articleFound.size === 0) articleFound.add(adopted);
  } else if (_adoptedPrimary?.doc === doc) {
    _adoptedPrimary = null;
    _primaryDoiCache = null;
  }
  for (const doi of articleFound) referenceFound.delete(doi);

  const pageWide = new Set<DoiString>([...articleFound, ...shown]);

  const otherFound = new Set<DoiString>();
  for (const doi of pageWide) {
    if (!articleFound.has(doi) && !referenceFound.has(doi)) otherFound.add(doi);
  }

  _awaitingTitle = false;
  const roots = [...otherFound].filter((doi) => ![...otherFound].some((o) => o !== doi && doi.startsWith(o)));
  if (articleFound.size === 0 && roots.length <= 1 && otherFound.size + referenceFound.size > 0) {
    const title = findMatchedArticleTitle(doc) ?? siteArticleTitle(doc) ?? (roots.length === 1 ? headingCitedWithDoi(doc, roots[0]) : null);
    _awaitingTitle = !title && roots.length === 1;
    const lone = !title ? null : roots.length === 1 ? roots[0] : roots.length === 0 ? ownReferenceDoi(doc, title, referenceFound) : null;
    if (lone) {
      for (const doi of [...otherFound]) if (doi.startsWith(lone)) otherFound.delete(doi);
      referenceFound.delete(lone);
      articleFound.add(lone);
      _adoptedPrimary = { doc, entry: pageEntry(doc), doi: lone, title: title!, titleText: headingText(title!) };
      _primaryDoiCache = { epoch: _scanEpoch, doc, result: lone };
    }
  }

  const pageType: PageType = articleFound.size > 0 ? "article" : pageTypeFromPath(doc);

  debugLog(
    `classifyPageDois: pageType=${pageType}`,
    `article=${articleFound.size}`,
    `references=${referenceFound.size}`,
    `other=${otherFound.size}`
  );

  return {
    pageType,
    articleDois: [...articleFound],
    referenceDois: [...referenceFound],
    otherDois: [...otherFound],
    allDois: [...new Set([...articleFound, ...referenceFound, ...otherFound])],
  };
}

function isGoogleSheets(doc: Document): boolean {
  try {
    const url = (doc.location?.href ?? "");
    return url.includes("docs.google.com/spreadsheets") ||
      doc.querySelector('meta[name="google"]')?.getAttribute("content") === "notranslate" &&
      !!doc.querySelector('[role="grid"]');
  } catch {
    return false;
  }
}
