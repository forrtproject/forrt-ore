import {readFileSync} from "node:fs";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {feedback, PAPERS, RECORDS} from "../../src/demo/data";
import {installDemoFixtures} from "../../src/demo/fixtures";
import {isPubPeerThreadUrl} from "../../src/shared/pubpeer-comments";
import {ReplicationResultSchema} from "../../src/shared/types";

const SPEECH_REPORT = "10.1177/25152459231162567";
const POWER_POSING = "10.1177/0956797610383437";

describe("the website demo's data", () => {
    const realChrome = globalThis.chrome;
    const realFetch = globalThis.fetch;

    beforeEach(() => installDemoFixtures());
    afterEach(() => {
        globalThis.chrome = realChrome;
        globalThis.fetch = realFetch;
    });

    it("holds FLoRA records in the shape the API returns, with matching totals", () => {
        for (const [doi, record] of RECORDS) {
            const parsed = ReplicationResultSchema.parse(record);
            expect(PAPERS.has(doi)).toBe(true);
            expect(parsed.record.stats.n_replications_total).toBe(parsed.record.replications.length);
            for (const {authors, outcome_quote, outcome_quote_source} of parsed.record.replications) {
                for (const {given, family} of authors ?? []) expect(given || family).toBeTruthy();
                expect(`${outcome_quote}${outcome_quote_source}`).not.toContain("||");
            }
        }
    });

    it("has data for every paper the demo page shows", () => {
        const page = new DOMParser().parseFromString(readFileSync("docs/demo.html", "utf8"), "text/html");
        const slots = [...page.querySelectorAll<HTMLElement>("[data-pill], [data-panel], [data-doi]")];
        expect(slots.length).toBeGreaterThan(0);
        for (const {dataset} of slots) {
            expect(PAPERS.has(dataset.pill ?? dataset.panel ?? dataset.doi ?? "")).toBe(true);
        }
    });

    it("links every discussion to a PubPeer thread", () => {
        const threads = [...PAPERS.keys()].map(feedback).filter((entry) => entry !== null);
        expect(threads.length).toBeGreaterThan(0);
        for (const {url} of threads) expect(isPubPeerThreadUrl(url)).toBe(true);
    });

    it("answers each paper's citation and refuses anything else", async () => {
        for (const [doi, {citation}] of PAPERS) {
            const response = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}/transform`);
            expect(await response.text()).toBe(citation);
        }
        expect((await fetch("https://example.org/")).status).toBe(404);
    });

    it("answers review and Registered Report lookups", async () => {
        const dois = [SPEECH_REPORT, POWER_POSING];
        const reviews = await chrome.runtime.sendMessage({type: "FLORA_REVIEWS", dois});
        const reports = await chrome.runtime.sendMessage({type: "FLORA_RR_CHECK", dois});
        expect(reviews.results[SPEECH_REPORT].reviews).toHaveLength(9);
        expect(reviews.results[POWER_POSING].reviews).toHaveLength(0);
        expect(reports.results).toEqual({[SPEECH_REPORT]: {key: "QXF7ZCJ5", stage: null}, [POWER_POSING]: null});
    });
});
