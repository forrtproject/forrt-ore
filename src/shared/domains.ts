/**
 * Disabled-domain list for FLoRA.
 *
 * FLoRA runs on ALL sites by default.  Users can disable specific domains
 * from the options page.  A disabled domain prevents the content script
 * from scanning/injecting on that hostname (exact match or subdomain).
 */

const BLACKLIST_KEY = "flora_blocked_domains";
const SNOOZE_KEY = "flora_snoozed_domains";
const DISABLED_SITES_KEY = "flora_disabled_sites";
import { debugError } from "./debug";
import { DEFAULT_DISABLED_SITES, OFF_BY_DEFAULT_CATEGORIES } from "./site-categories-off";
let cachedBlockedDomains: string[] | null = null;
let cachedSnoozes: Record<string, number> | null = null;
let cachedDisabledSites: string[] | null = null;
let domainListenerInstalled = false;

function installDomainInvalidation(): void {
  if (domainListenerInstalled) return;
  domainListenerInstalled = true;
  try {
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area === "sync" && changes[BLACKLIST_KEY]) {
        cachedBlockedDomains = (changes[BLACKLIST_KEY].newValue as string[] | undefined) ?? [];
      }
      if (area === "local" && changes[SNOOZE_KEY]) {
        cachedSnoozes = (changes[SNOOZE_KEY].newValue as Record<string, number> | undefined) ?? {};
      }
      if (area === "local" && changes[DISABLED_SITES_KEY]) {
        cachedDisabledSites = (changes[DISABLED_SITES_KEY].newValue as string[] | undefined) ?? [...DEFAULT_DISABLED_SITES];
      }
    });
  } catch {
    // Storage change events are unavailable in tests and some non-extension contexts.
  }
}

/** Read the blocked-domain list from chrome.storage.sync. */
export async function getBlockedDomains(): Promise<string[]> {
  installDomainInvalidation();
  if (cachedBlockedDomains) return cachedBlockedDomains;
  try {
    const raw = await chrome.storage.sync.get(BLACKLIST_KEY);
    cachedBlockedDomains = (raw[BLACKLIST_KEY] as string[] | undefined) ?? [];
    return cachedBlockedDomains;
  } catch (err) {
    // Silently disables the whole blocklist, so it must be visible in a report.
    debugError("Blocked domains: read failed — every domain will be treated as allowed:", err);
    cachedBlockedDomains = [];
    return cachedBlockedDomains;
  }
}

/** Persist the blocked-domain list. */
export async function saveBlockedDomains(domains: string[]): Promise<void> {
  cachedBlockedDomains = domains;
  await chrome.storage.sync.set({ [BLACKLIST_KEY]: domains });
}

/**
 * Sites from the category catalog (site-categories.ts) the user has switched
 * off. Until they choose, the off-by-default categories apply.
 */
export async function getDisabledSites(): Promise<string[]> {
  installDomainInvalidation();
  if (cachedDisabledSites) return cachedDisabledSites;
  try {
    const local = (await chrome.storage.local.get(DISABLED_SITES_KEY))[DISABLED_SITES_KEY] as string[] | undefined;
    const stored = local ?? await migrateDisabledSitesFromSync();
    cachedDisabledSites = stored ? withAliases(stored) : [...DEFAULT_DISABLED_SITES];
  } catch (err) {
    debugError("Disabled sites: read failed — falling back to the off-by-default sites:", err);
    cachedDisabledSites = [...DEFAULT_DISABLED_SITES];
  }
  return cachedDisabledSites;
}

// Earlier builds kept this list in sync storage, where its 8 KB per-item quota rejects large selections.
async function migrateDisabledSitesFromSync(): Promise<string[] | undefined> {
  const synced = (await chrome.storage.sync.get(DISABLED_SITES_KEY))[DISABLED_SITES_KEY] as string[] | undefined;
  if (synced) await chrome.storage.local.set({ [DISABLED_SITES_KEY]: synced });
  return synced;
}

// A list saved before a site gained aliases (Google Search's country hosts) names only its main domain.
function withAliases(domains: string[]): string[] {
  const listed = new Set(domains);
  const missing = OFF_BY_DEFAULT_CATEGORIES.flatMap((category) => category.sites)
    .filter((site) => site.aliases && listed.has(site.domain))
    .flatMap((site) => site.aliases!.filter((alias) => !listed.has(alias)));
  return missing.length === 0 ? domains : [...domains, ...missing];
}

export async function saveDisabledSites(domains: string[]): Promise<void> {
  await chrome.storage.local.set({ [DISABLED_SITES_KEY]: domains });
  cachedDisabledSites = domains;
}

const CUSTOM_SITES_KEY = "flora_custom_sites";

/** Domains the user added to the site picker themselves. */
export async function getCustomSites(): Promise<string[]> {
  try {
    const raw = await chrome.storage.sync.get(CUSTOM_SITES_KEY);
    return (raw[CUSTOM_SITES_KEY] as string[] | undefined) ?? [];
  } catch (err) {
    debugError("Custom sites: read failed —", err);
    return [];
  }
}

export async function saveCustomSites(domains: string[]): Promise<void> {
  await chrome.storage.sync.set({ [CUSTOM_SITES_KEY]: domains });
}

/** Lower-cased host from what a user typed, or null when it is not a domain. */
export function normaliseSiteInput(input: string): string | null {
  const host = input.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#:].*$/, "");
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host) ? host : null;
}

/**
 * Check whether a hostname is blocked.
 *
 * Returns `true` if `hostname` equals a blocked domain or is a
 * subdomain of one (e.g. blocking `example.com` also blocks
 * `sub.example.com`).
 */
export async function isDomainBlocked(hostname: string): Promise<boolean> {
  const [blocked, disabled] = await Promise.all([getBlockedDomains(), getDisabledSites()]);
  const host = hostname.toLowerCase();
  return [...blocked, ...disabled].some((domain) => matchesDomain(host, domain));
}

/** Add a hostname to the blocked-domain list. */
export async function blockDomain(hostname: string): Promise<void> {
  const domains = await getBlockedDomains();
  if (domains.includes(hostname)) return;
  await saveBlockedDomains([...domains, hostname]);
}

/** `host` equals `domain` or is a subdomain of it. Both lower-case. */
function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** Snooze-map key for a pause that covers every site. */
const ALL_SITES = "*";

function snoozeCovers(host: string, domain: string): boolean {
  return domain === ALL_SITES || matchesDomain(host, domain);
}

/**
 * Temporary per-site pause.
 *
 * Snoozes live in chrome.storage.local as hostname → expiry epoch (ms).  They
 * are deliberately device-local: a pause is about the session in front of the
 * user, not a preference worth syncing.
 */
async function getSnoozes(): Promise<Record<string, number>> {
  installDomainInvalidation();
  if (cachedSnoozes) return cachedSnoozes;
  try {
    const raw = await chrome.storage.local.get(SNOOZE_KEY);
    cachedSnoozes = (raw[SNOOZE_KEY] as Record<string, number> | undefined) ?? {};
  } catch (err) {
    debugError("Snoozed domains: read failed — no site will be treated as paused:", err);
    cachedSnoozes = {};
  }
  return cachedSnoozes;
}

async function saveSnoozes(snoozes: Record<string, number>): Promise<void> {
  cachedSnoozes = snoozes;
  await chrome.storage.local.set({ [SNOOZE_KEY]: snoozes });
}

/** Pause FLoRA on `hostname` for `durationMs`. Returns the expiry epoch (ms). */
export async function snoozeDomain(hostname: string, durationMs: number): Promise<number> {
  const until = Date.now() + durationMs;
  const snoozes = await getSnoozes();
  await saveSnoozes({ ...snoozes, [hostname.toLowerCase()]: until });
  return until;
}

/** Pause FLoRA on every site for `durationMs`. Returns the expiry epoch (ms). */
export async function snoozeEverywhere(durationMs: number): Promise<number> {
  return snoozeDomain(ALL_SITES, durationMs);
}

/** Expiry epoch of the all-sites pause, or `null` when none is running. */
export async function getGlobalSnooze(): Promise<number | null> {
  const until = (await getSnoozes())[ALL_SITES];
  return until !== undefined && until > Date.now() ? until : null;
}

/**
 * End the pause on `hostname`, dropping every entry that covers it (the host
 * itself, any snoozed parent domain and the all-sites pause) so a resume
 * actually resumes.
 */
export async function clearSnooze(hostname: string): Promise<void> {
  const snoozes = await getSnoozes();
  const host = hostname.toLowerCase();
  const kept = Object.entries(snoozes).filter(([domain]) => !snoozeCovers(host, domain));
  if (kept.length === Object.keys(snoozes).length) return;
  await saveSnoozes(Object.fromEntries(kept));
}

/**
 * Expiry epoch of the pause covering `hostname` — exact host, a snoozed
 * parent domain or the all-sites pause, whichever runs longest — or `null`
 * when nothing covers it.
 * Expired entries are dropped from storage on the way past.
 */
export async function getSnooze(hostname: string): Promise<number | null> {
  const snoozes = await getSnoozes();
  const host = hostname.toLowerCase();
  const now = Date.now();

  let until: number | null = null;
  let expired = false;
  for (const [domain, expiry] of Object.entries(snoozes)) {
    if (expiry <= now) {
      expired = true;
      continue;
    }
    if (snoozeCovers(host, domain) && (until === null || expiry > until)) until = expiry;
  }

  if (expired) {
    const live = Object.fromEntries(Object.entries(snoozes).filter(([, e]) => e > now));
    await saveSnoozes(live);
  }
  return until;
}

/** Whether FLoRA is paused on `hostname`. */
export async function isDomainSnoozed(hostname: string): Promise<boolean> {
  return (await getSnooze(hostname)) !== null;
}

export interface DomainPause {
  blocked: boolean;
  snoozedUntil: number | null;
}

export async function getDomainPause(hostnames: string[]): Promise<DomainPause> {
  let blocked = false;
  let snoozedUntil: number | null = null;
  for (const host of hostnames) {
    blocked ||= await isDomainBlocked(host);
    const until = await getSnooze(host);
    if (until !== null && (snoozedUntil === null || until > snoozedUntil)) snoozedUntil = until;
  }
  return { blocked, snoozedUntil };
}

const MAX_TIMER_MS = 2_147_483_647;

export function onDomainPauseChange(
  hostnames: () => string[],
  listener: (pause: DomainPause) => void,
  current: DomainPause = { blocked: false, snoozedUntil: null },
): void {
  installDomainInvalidation();
  let last = current;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  const recheckAt = (until: number | null): void => {
    if (expiryTimer) clearTimeout(expiryTimer);
    expiryTimer = until === null ? null
      : setTimeout(emit, Math.min(Math.max(0, until - Date.now()) + 1000, MAX_TIMER_MS));
  };
  const emit = (): void => {
    void Promise.resolve()
      .then(() => getDomainPause(hostnames()))
      .then((pause) => {
        recheckAt(pause.snoozedUntil);
        if (pause.blocked === last.blocked && pause.snoozedUntil === last.snoozedUntil) return;
        last = pause;
        listener(pause);
      })
      .catch((err) => debugError("Domain pause: re-check failed —", err));
  };
  recheckAt(current.snoozedUntil);
  try {
    chrome.storage.onChanged?.addListener((changes, area) => {
      const blocklistChanged = area === "sync" && changes[BLACKLIST_KEY];
      if (!blocklistChanged && !(area === "local" && (changes[SNOOZE_KEY] || changes[DISABLED_SITES_KEY]))) return;
      emit();
    });
  } catch {
    return;
  }
}
