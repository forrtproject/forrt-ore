/** Centralised extension settings stored in chrome.storage.sync. */

import { debugError } from "./debug";

export interface FloraSettings {
  /** Optional API contact email for Crossref, Unpaywall and NCBI. Unpaywall
   * (open-access) lookups require it; with it, Crossref allows faster title matching. */
  email: string;
  /** Optional free OpenAlex API key: the user's own daily budget instead of the
   * small one everyone on their network shares (see openalex-quota.ts). */
  openalexKey: string;
  /** Citation format id used by the pill's Copy citation row (see citation.ts). */
  citationStyle: string;
  /**
   * Shared soft cap on disposable provider caches in MB. 0 = unlimited, any
   * other value is raised to MIN_CACHE_QUOTA_MB. With the "unlimitedStorage"
   * permission the browser lifts the ~10 MB hard cap, so this is a housekeeping
   * bound: provider data is evicted in batches by write age. Settings,
   * diagnostic logs and the retraction map are outside it; blobs are evicted as
   * a unit.
   */
  cacheQuotaMb: number;
  /**
   * With debug mode on, keep a one-line "Done in … · Copy log" toast up after
   * each pass so the log for a slow or wrong pass is one click away.
   */
  offerLogCopyAfterPass: boolean;
  /** Re-download the retraction and Registered Reports data every time the browser starts. */
  refreshDataOnStartup: boolean;
  /** Opted in to attaching a screenshot of the page to issue reports. */
  attachScreenshot: boolean;
  reviewLinks: boolean;
}

/** Floor for a non-zero cache budget, so a sweep can never squeeze out the
 * working set of provider caches. */
export const MIN_CACHE_QUOTA_MB = 10;

/** Apply the floor to a stored or entered quota; 0 stays unlimited. */
export function effectiveCacheQuotaMb(mb: number): number {
  return mb === 0 ? 0 : Math.max(mb, MIN_CACHE_QUOTA_MB);
}

const STORAGE_KEY = "flora_settings";

const DEFAULTS: FloraSettings = {
  email: "",
  openalexKey: "",
  citationStyle: "apa",
  cacheQuotaMb: 50,
  offerLogCopyAfterPass: false,
  refreshDataOnStartup: false,
  attachScreenshot: false,
  reviewLinks: true,
};

let cachedSettings: FloraSettings | null = null;
let settingsListenerInstalled = false;

function installSettingsInvalidation(): void {
  if (settingsListenerInstalled) return;
  settingsListenerInstalled = true;
  try {
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area === "sync" && changes[STORAGE_KEY]) {
        const stored = changes[STORAGE_KEY].newValue as Partial<FloraSettings> | undefined;
        cachedSettings = { ...DEFAULTS, ...stored };
      }
    });
  } catch {
    // Storage change events are unavailable in tests and some non-extension contexts.
  }
}

/** Read current settings (returns defaults for any missing keys). */
export async function getSettings(): Promise<FloraSettings> {
  installSettingsInvalidation();
  if (cachedSettings) return cachedSettings;
  try {
    const raw = await chrome.storage.sync.get(STORAGE_KEY);
    const stored = raw[STORAGE_KEY] as Partial<FloraSettings> | undefined;
    cachedSettings = { ...DEFAULTS, ...stored };
    return cachedSettings;
  } catch (err) {
    debugError("Settings: read failed — falling back to defaults:", err);
    cachedSettings = { ...DEFAULTS };
    return cachedSettings;
  }
}

let saving: Promise<void> = Promise.resolve();

/** Persist settings (merges with existing). */
export function saveSettings(
  partial: Partial<FloraSettings>
): Promise<void> {
  const save = saving.then(async () => {
    const next = { ...(await getSettings()), ...partial };
    await chrome.storage.sync.set({ [STORAGE_KEY]: next });
    cachedSettings = next;
  });
  saving = save.catch((err) => debugError("Saving settings failed —", err));
  return save;
}

/** Test-only: drop the cached settings so the next read hits storage again. */
export function _resetSettingsCacheForTesting(): void {
  cachedSettings = null;
  saving = Promise.resolve();
}

/** Returns true if the user has completed initial setup (email provided). */
export async function isSetupComplete(): Promise<boolean> {
  const { email } = await getSettings();
  return email.trim().length > 0;
}
