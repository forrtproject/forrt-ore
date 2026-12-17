import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {latestRefreshTime} from "../../src/shared/data-extract";

const at = (day: number, hour: number, minute = 0) => new Date(2026, 5, day, hour, minute).getTime();
const retractions = {retractions: {"10.1000/paper": "10.1000/notice"}, concerns: {}};
const reports = {reports: {"10.1000/rr": {key: "K", stage: 2}}};

let store: Record<string, unknown>;
let downloads: string[];
let offline: boolean;

const listenerOf = (event: {addListener: unknown}) =>
    (event.addListener as ReturnType<typeof vi.fn>).mock.lastCall![0] as (arg?: unknown) => void;

async function settle(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
}

async function tick(time: number): Promise<void> {
    vi.setSystemTime(time);
    listenerOf(chrome.alarms.onAlarm)({name: "flora-retraction-sync"});
    await settle();
}

beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(at(10, 9));
    downloads = [];
    offline = false;
    store = {
        RetractionLookupLocal: retractions,
        flora_retraction_count: 1,
        synctime: at(10, 8),
        flora_rr_map: reports,
        flora_rr_synctime: at(10, 8),
    };
    vi.mocked(chrome.storage.local.get).mockImplementation((async (keys: string | string[]) =>
        Object.fromEntries([keys].flat().filter(key => key in store).map(key => [key, store[key]]))) as never);
    vi.mocked(chrome.storage.local.set).mockImplementation((async (items: object) => {Object.assign(store, items);}) as never);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
        downloads.push(url.split("/").pop()!);
        if (offline) throw new Error("network down");
        return new Response(JSON.stringify(url.endsWith("retractions.json") ? retractions : reports));
    }));
    await import("../../src/background/service-worker");
    await settle();
});

afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals();});

describe("daily reference data refresh", () => {
    it("places the refresh time at 6am local, today or yesterday", () => {
        expect(latestRefreshTime(at(10, 5, 59))).toBe(at(9, 6));
        expect(latestRefreshTime(at(10, 6))).toBe(at(10, 6));
        expect(latestRefreshTime(at(10, 23))).toBe(at(10, 6));
        expect(latestRefreshTime(at(1, 3))).toBe(new Date(2026, 4, 31, 6).getTime());
    });

    it("downloads both lists once each morning", async () => {
        await tick(at(10, 23));
        await tick(at(11, 5, 45));
        expect(downloads).toEqual([]);

        await tick(at(11, 6, 15));
        expect(downloads.sort()).toEqual(["registered-reports.json", "retractions.json"]);

        await tick(at(11, 6, 45));
        await tick(at(11, 20));
        expect(downloads).toHaveLength(2);

        await tick(at(12, 6, 15));
        expect(downloads).toHaveLength(4);
    });

    it("retries at the next check when the morning download fails", async () => {
        offline = true;
        await tick(at(11, 6, 15));
        expect(downloads).toHaveLength(2);

        offline = false;
        await tick(at(11, 6, 45));
        expect(downloads).toHaveLength(4);
        expect(store.synctime).toBe(at(11, 6, 45));
        expect(store.flora_rr_synctime).toBe(at(11, 6, 45));
    });

    it("catches up at browser start only when the morning refresh was missed", async () => {
        const start = listenerOf(chrome.runtime.onStartup);
        start();
        await settle();
        expect(downloads).toEqual([]);

        vi.setSystemTime(at(11, 10));
        start();
        await settle();
        expect(downloads).toHaveLength(2);
    });
});
