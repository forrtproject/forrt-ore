import {afterEach, describe, expect, it, vi} from "vitest";

// getSettings()/getBlockedDomains() cache their first read and invalidate via a
// storage.onChanged listener, so repeated reads (hot paths like augmentation
// and per-row Scholar checks) don't hit chrome.storage every time.
const FULL_SETTINGS = {
  email: "test@example.com",
  openalexKey: "",
  citationStyle: "apa",
  cacheQuotaMb: 50,
  offerLogCopyAfterPass: false,
  refreshDataOnStartup: false,
  attachScreenshot: false,
  reviewLinks: true,
};

describe("settings/domain storage caches", () => {
  afterEach(() => {
    vi.resetModules();
    (chrome.storage.sync.get as ReturnType<typeof vi.fn>).mockReset();
    (chrome.storage.sync.set as ReturnType<typeof vi.fn>).mockReset();
  });

  it("caches settings reads within a module lifecycle", async () => {
    (chrome.storage.sync.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      flora_settings: {email: "test@example.com"},
    });

    const {getSettings, isSetupComplete} = await import("../../src/shared/settings");

    await expect(getSettings()).resolves.toEqual(FULL_SETTINGS);
    await expect(isSetupComplete()).resolves.toBe(true);
    expect(chrome.storage.sync.get).toHaveBeenCalledTimes(1);
  });

  it("updates the settings cache when settings are saved", async () => {
    (chrome.storage.sync.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      flora_settings: {email: "old@example.com"},
    });
    (chrome.storage.sync.set as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

    const {getSettings, saveSettings} = await import("../../src/shared/settings");

    await saveSettings({email: "new@example.com"});
    await expect(getSettings()).resolves.toEqual({...FULL_SETTINGS, email: "new@example.com"});
    expect(chrome.storage.sync.get).toHaveBeenCalledTimes(1);
    expect(chrome.storage.sync.set).toHaveBeenCalledWith({
      flora_settings: {...FULL_SETTINGS, email: "new@example.com"},
    });
  });

  it("keeps the last saved settings in the cache when a save is rejected", async () => {
    (chrome.storage.sync.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      flora_settings: {email: "test@example.com"},
    });
    (chrome.storage.sync.set as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("quota"));

    const {getSettings, saveSettings} = await import("../../src/shared/settings");

    await expect(saveSettings({reviewLinks: false})).rejects.toThrow("quota");
    await expect(getSettings()).resolves.toMatchObject({reviewLinks: true});
  });

  it("reports a failed save that nobody awaits", async () => {
    (chrome.storage.sync.get as ReturnType<typeof vi.fn>).mockResolvedValue({flora_settings: {}});
    (chrome.storage.sync.set as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("quota"));
    const debugError = vi.fn();
    vi.doMock("../../src/shared/debug", () => ({debugError}));

    const {saveSettings} = await import("../../src/shared/settings");
    void saveSettings({attachScreenshot: true}).catch(() => undefined);

    await vi.waitFor(() => expect(debugError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({message: "quota"})));
    vi.doUnmock("../../src/shared/debug");
  });

  it("does not persist a rejected preference through a save that overlaps it", async () => {
    (chrome.storage.sync.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      flora_settings: {email: "test@example.com"},
    });
    let rejectFirst: (err: Error) => void = () => {};
    const set = chrome.storage.sync.set as ReturnType<typeof vi.fn>;
    set.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
    set.mockResolvedValue(undefined);

    const {getSettings, saveSettings} = await import("../../src/shared/settings");

    const reviews = saveSettings({reviewLinks: false});
    const email = saveSettings({email: "new@example.com"});
    await vi.waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    rejectFirst(new Error("quota"));
    await expect(reviews).rejects.toThrow("quota");
    await email;

    const written = set.mock.calls.at(-1)![0].flora_settings;
    expect(written).toMatchObject({email: "new@example.com", reviewLinks: true});
    await expect(getSettings()).resolves.toMatchObject({email: "new@example.com", reviewLinks: true});
  });

  it("caches blocked-domain reads within a module lifecycle", async () => {
    (chrome.storage.sync.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      flora_blocked_domains: ["example.com"],
    });

    const {getBlockedDomains, isDomainBlocked} = await import("../../src/shared/domains");

    await expect(getBlockedDomains()).resolves.toEqual(["example.com"]);
    await expect(isDomainBlocked("sub.example.com")).resolves.toBe(true);
    await expect(isDomainBlocked("other.org")).resolves.toBe(false);
    expect(chrome.storage.sync.get).toHaveBeenCalledWith("flora_blocked_domains");
    expect(chrome.storage.local.get).toHaveBeenCalledWith("flora_disabled_sites");
    expect(chrome.storage.sync.get).toHaveBeenCalledTimes(2);
  });

  it("updates the blocked-domain cache when domains are saved", async () => {
    (chrome.storage.sync.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      flora_blocked_domains: ["old.example"],
    });
    (chrome.storage.sync.set as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

    const {getBlockedDomains, saveBlockedDomains} = await import("../../src/shared/domains");

    await saveBlockedDomains(["new.example"]);
    await expect(getBlockedDomains()).resolves.toEqual(["new.example"]);
    expect(chrome.storage.sync.get).not.toHaveBeenCalled();
    expect(chrome.storage.sync.set).toHaveBeenCalledWith({
      flora_blocked_domains: ["new.example"],
    });
  });
});
