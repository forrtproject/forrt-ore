import {readFileSync} from "node:fs";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {installOfflineFixtures} from "../../src/walkthrough/demos";
import {PAPERS} from "../../src/demo/data";
import {lookupPubPeerForDoi, _resetPubPeerCacheForTesting} from "../../src/shared/pubpeer-api";
import {isPubPeerThreadUrl} from "../../src/shared/pubpeer-comments";
import {TOUR_REQUEST_KEY} from "../../src/shared/tour-sample";

describe("the walkthrough's offline fixtures", () => {
    const realLocal = chrome.storage.local;
    const realSync = chrome.storage.sync;
    const realFetch = globalThis.fetch;
    const realSendMessage = chrome.runtime.sendMessage;
    let sendMessage: ReturnType<typeof vi.fn>;
    let local: {get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn>};
    let sync: {get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn>};

    beforeEach(() => {
        local = {get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined)};
        sync = {get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined)};
        chrome.storage.local = {...local} as never;
        chrome.storage.sync = sync as never;
        sendMessage = vi.fn().mockResolvedValue("from the worker");
        chrome.runtime.sendMessage = sendMessage as never;
        _resetPubPeerCacheForTesting();
        installOfflineFixtures();
    });

    afterEach(() => {
        chrome.storage.local = realLocal;
        chrome.storage.sync = realSync;
        globalThis.fetch = realFetch;
        chrome.runtime.sendMessage = realSendMessage;
        _resetPubPeerCacheForTesting();
    });

    it("keeps demo PubPeer results out of the extension's real cache", async () => {
        const feedback = await lookupPubPeerForDoi("10.1177/0956797610383437");
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(feedback).not.toBeNull();
        expect(local.set).not.toHaveBeenCalled();
        expect(await chrome.storage.local.get("flora_pubpeer_blob")).toHaveProperty("flora_pubpeer_blob");
    });

    it("links every demo result to a real PubPeer thread", async () => {
        const response = await fetch("https://pubpeer.com/v3/publications");
        const {feedbacks} = await response.json() as {feedbacks: Array<{url: string}>};
        expect(feedbacks.length).toBeGreaterThan(0);
        for (const {url} of feedbacks) expect(isPubPeerThreadUrl(url)).toBe(true);
    });

    it("shows only papers with verified records", () => {
        const page = new DOMParser().parseFromString(readFileSync("src/walkthrough/index.html", "utf8"), "text/html");
        const dois = [...page.querySelectorAll(".mock-browser")]
            .flatMap((mock) => mock.textContent!.match(/10\.\d{4,9}\/[^\s<]+?(?=yes|no|\s|$)/g) ?? []);
        expect(dois.length).toBeGreaterThan(5);
        for (const doi of dois) expect([...PAPERS.keys()]).toContain(doi.toLowerCase());
    });

    it("answers each paper with its own citation", async () => {
        for (const [doi, {citation}] of PAPERS) {
            const response = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}/transform`);
            expect(await response.text()).toBe(citation);
        }
    });

    it("answers review and Registered Report lookups without reaching the worker", async () => {
        const reviewed = "10.1177/25152459231162567";
        const other = "10.1177/0956797610383437";
        const reviews = await chrome.runtime.sendMessage({type: "FLORA_REVIEWS", dois: [reviewed, other]});
        const reports = await chrome.runtime.sendMessage({type: "FLORA_RR_CHECK", dois: [reviewed, other]});
        expect(reviews.results[reviewed].reviews).toHaveLength(9);
        expect(reviews.results[other].reviews).toHaveLength(0);
        expect(reports.results).toEqual({[reviewed]: {key: "QXF7ZCJ5", stage: null}, [other]: null});
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it("passes every other message on to the worker", async () => {
        const message = {type: "FLORA_OTHER"};
        expect(await chrome.runtime.sendMessage(message)).toBe("from the worker");
        expect(sendMessage).toHaveBeenCalledWith(message);
    });

    it("tells local listeners about its own writes, as Chrome would", async () => {
        const listener = vi.fn();
        chrome.storage.onChanged.addListener(listener);
        await chrome.storage.local.set({flora_pubpeer_blob: {a: 1}});
        await chrome.storage.local.remove("flora_pubpeer_blob");
        await Promise.resolve();
        expect(listener).toHaveBeenCalledWith({flora_pubpeer_blob: {oldValue: undefined, newValue: {a: 1}}}, "local");
        expect(listener).toHaveBeenCalledWith({flora_pubpeer_blob: {oldValue: {a: 1}}}, "local");
        chrome.storage.onChanged.removeListener(listener);
    });

    it("reports the value as it was written, even if the caller changes it straight after", async () => {
        const listener = vi.fn();
        chrome.storage.onChanged.addListener(listener);
        const value = {count: 1};
        const write = chrome.storage.local.set({flora_doival_blob: value});
        value.count = 2;
        await write;
        await Promise.resolve();
        expect(listener).toHaveBeenCalledWith({flora_doival_blob: {oldValue: undefined, newValue: {count: 1}}}, "local");
        expect(await chrome.storage.local.get("flora_doival_blob")).toEqual({flora_doival_blob: {count: 1}});
        chrome.storage.onChanged.removeListener(listener);
    });

    it("passes real changes to the sample-tour request on, and keeps real cache changes out", () => {
        const realAdd = vi.fn();
        chrome.storage.onChanged.addListener = realAdd as never;
        installOfflineFixtures();
        const listener = vi.fn();
        chrome.storage.onChanged.addListener(listener);
        const fromChrome = realAdd.mock.calls.at(-1)![0] as (changes: object, area: string) => void;
        fromChrome({[TOUR_REQUEST_KEY]: {newValue: 1}, flora_pubpeer_blob: {newValue: {}}}, "local");
        fromChrome({flora_pubpeer_blob: {newValue: {}}}, "local");
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith({[TOUR_REQUEST_KEY]: {newValue: 1}}, "local");
    });

    it("still writes the sample-tour request and settings to real storage", async () => {
        await chrome.storage.local.set({[TOUR_REQUEST_KEY]: 1, other: 2});
        expect(local.set).toHaveBeenCalledWith({[TOUR_REQUEST_KEY]: 1});
        await chrome.storage.sync.set({flora_settings: {}});
        expect(sync.set).toHaveBeenCalledWith({flora_settings: {}});
    });
});
