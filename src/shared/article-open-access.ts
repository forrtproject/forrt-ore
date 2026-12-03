import {fetchWithDeadline} from "@shared/work-cancellation";
import {debugLog, debugWarn} from "./debug";
import {fetchOpenAccess, type OpenAccessStatus} from "./openaccess";
import {pageNamesDoi} from "./doi-extractor";

const HANDLE_API = "https://doi.org/api/handles/";
const DOI_HOSTS = new Set(["doi.org", "dx.doi.org"]);

const targets = new Map<string, Promise<string | null>>();

function doiLinkTarget(url: string): string | null {
    try {
        const parsed = new URL(url);
        if (!DOI_HOSTS.has(parsed.hostname.replace(/^www\./, ""))) return null;
        return decodeURIComponent(parsed.pathname.replace(/^\/+/, "")).toLowerCase() || null;
    } catch {
        return null;
    }
}

async function requestTarget(doi: string): Promise<string | null> {
    const handle = doi.split("/").map(encodeURIComponent).join("/");
    const response = await fetchWithDeadline(`${HANDLE_API}${handle}?type=URL`, {signal: null});
    if (!response.ok) return null;
    const data = await response.json() as {values?: Array<{type?: string; data?: {value?: unknown}}>};
    const value = data.values?.find((v) => v.type === "URL")?.data?.value;
    return typeof value === "string" ? value : null;
}

/** Where doi.org sends `doi`, once per page load. */
export function doiTarget(doi: string): Promise<string | null> {
    const key = doi.toLowerCase();
    let target = targets.get(key);
    if (!target) {
        target = requestTarget(key).catch((err) => {
            debugWarn(`Open access: could not resolve ${key} on doi.org —`, err);
            targets.delete(key);
            return null;
        });
        targets.set(key, target);
    }
    return target;
}

function siteOf(url: string): string | null {
    try {
        return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
        return null;
    }
}

function sameSite(a: string, b: string): boolean {
    return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/**
 * The main article's open-access status without free copies that are only a
 * doi.org link back to the page the reader is already on: the page must name
 * the DOI itself, and doi.org must send it to this site.
 */
export async function articleOpenAccess(
    doi: string,
    pageUrl: string = location.href,
    status: Promise<OpenAccessStatus | null> = fetchOpenAccess(doi),
    doc: Document = document,
): Promise<OpenAccessStatus | null> {
    const oa = await status;
    if (!oa?.isOa) return oa;
    const page = siteOf(pageUrl);
    const locations = oa.locations ?? (oa.url ? [{url: oa.url, label: "Open-access version", version: null, isPdf: false}] : []);
    if (!page || !locations.some((loc) => doiLinkTarget(loc.url) === doi.toLowerCase())) return oa;
    if (!pageNamesDoi(doc, doi)) return oa;

    const target = await doiTarget(doi);
    const targetSite = target ? siteOf(target) : null;
    if (!targetSite || !sameSite(targetSite, page)) return oa;

    const kept = locations.filter((loc) => doiLinkTarget(loc.url) !== doi.toLowerCase());
    debugLog(`Open access: dropped the doi.org link for ${doi}, it leads back to this page`);
    return {...oa, url: kept[0]?.url ?? null, locations: kept, onThisPage: kept.length === 0 ? true : undefined};
}

export function _resetArticleOpenAccessForTesting(): void {
    targets.clear();
}
