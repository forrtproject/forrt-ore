import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
    offerErrorReport,
    reportCodeError,
    installErrorReporting,
    _resetErrorReportingForTesting,
} from "../../src/shared/error-report";
import { dismissToast } from "../../src/shared/toast";
import { _resetDebugForTesting, recentDebugEntries, setDebug } from "../../src/shared/debug";
import { _resetToolbarScanForTesting } from "../../src/shared/toolbar-scan";
import { issueUrl, collectDebugReport, isIssueFormUrl } from "../../src/shared/debug-report";

function toast(): HTMLElement | null {
    return document.getElementById("flora-alert-toast");
}

function actionButton(): HTMLButtonElement | null {
    return [...(toast()?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent === "Report it"
    ) as HTMLButtonElement | undefined ?? null;
}

describe("offering to report a crash", () => {
    beforeEach(() => {
        _resetErrorReportingForTesting();
        _resetToolbarScanForTesting();
        _resetDebugForTesting();
        dismissToast();
        document.body.innerHTML = "";
    });
    afterEach(() => {
        dismissToast();
        vi.unstubAllGlobals();
    });

    it("shows a toast with a report action that stays up", () => {
        offerErrorReport({ message: "TypeError: x is not a function", where: "references.ts" });

        expect(toast()?.textContent).toContain("ORE hit an error on this page.");
        expect(actionButton()).not.toBeNull();
        expect(toast()!.style.pointerEvents).toBe("auto");
    });

    it("offers the same crash only once", () => {
        const crash = { message: "TypeError: x is not a function", where: "references.ts" };

        offerErrorReport(crash);
        dismissToast();
        offerErrorReport(crash);

        expect(toast()).toBeNull();
    });

    it("stops offering after a handful of distinct crashes", () => {
        for (let i = 0; i < 5; i++) {
            offerErrorReport({ message: `Error ${i}` });
            dismissToast();
        }
        offerErrorReport({ message: "Error 99" });

        expect(toast()).toBeNull();
    });

    it("opens the prefilled issue form on click", async () => {
        const open = vi.fn().mockReturnValue({});
        vi.stubGlobal("open", open);

        offerErrorReport({ message: "TypeError: x is not a function", where: "references.ts" });
        actionButton()!.click();
        await vi.waitFor(() => expect(open).toHaveBeenCalled());

        const url = new URL(open.mock.calls[0][0] as string);
        expect(url.origin + url.pathname).toBe("https://github.com/forrtproject/forrt-ore/issues/new");
        expect(url.searchParams.get("title")).toContain("TypeError: x is not a function");
        expect(url.searchParams.get("body")).toContain("references.ts");
        expect(url.searchParams.get("labels")).toBe("bug");
    });

    it("logs the failure and offers it in one call", () => {
        setDebug(true);
        reportCodeError("Rendering replication results failed", new Error("boom"));

        expect(toast()).not.toBeNull();
        expect(recentDebugEntries().at(-1)?.msg).toContain("Rendering replication results failed");
    });

    it("routes uncaught errors through the same offer", () => {
        installErrorReporting();

        offerErrorReport({ message: "Uncaught ReferenceError: nope" });

        expect(toast()?.textContent).toContain("ORE hit an error");
    });
});

describe("the report a crash carries", () => {
    beforeEach(() => {
        _resetDebugForTesting();
    });

    it("titles the issue with the error and labels it a bug", () => {
        const link = issueUrl({ error: { message: "TypeError: x is not a function" } });
        const params = new URL(link.url).searchParams;

        expect(params.get("title")).toBe("TypeError: x is not a function");
        expect(params.get("labels")).toBe("bug");
    });

    it("says Error only when the message does not name one", () => {
        const named = issueUrl({ error: { message: "Error: boom" } });
        const bare = issueUrl({ error: { message: "the pass gave up" } });

        expect(new URL(named.url).searchParams.get("title")).toBe("Error: boom");
        expect(new URL(bare.url).searchParams.get("title")).toBe("Error: the pass gave up");
    });

    it("trims a stack-length message out of the title", () => {
        const link = issueUrl({ error: { message: "E".repeat(200) } });

        expect(new URL(link.url).searchParams.get("title")!.length).toBeLessThan(100);
    });

    it("puts the error and the log tail in the issue body", () => {
        const entries = Array.from({ length: 8 }, (_, i) => ({
            t: 1_700_000_000_000 + i,
            level: "log" as const,
            ctx: "example.com",
            msg: `step ${i}`,
        }));
        const link = issueUrl({
            domain: "example.com",
            report: { environment: ["Extension: ORE 1.0"], settings: [], entries },
            error: { message: "TypeError: x is not a function", stack: "at renderResolvedReferences" },
        });
        const body = new URL(link.url).searchParams.get("body")!;

        expect(link.embedded).toBe(true);
        expect(body).toContain("ORE hit an error");
        expect(body).toContain("### Error");
        expect(body).toContain("renderResolvedReferences");
        expect(body).toContain("step 7");
    });

    it("falls back to the page's recent entries when no log was stored", async () => {
        setDebug(false);
        reportCodeError("References: marking up failed", new Error("boom"));

        const data = await collectDebugReport({ error: { message: "boom" } });

        expect(data.entries.map((e) => e.msg).join("\n")).toContain("References: marking up failed");
        expect(data.environment.join("\n")).toContain("Detailed logging: off");
        expect(data.error?.message).toBe("boom");
    });
});

describe("reporting from the error toast", () => {
    beforeEach(() => {
        _resetErrorReportingForTesting();
        _resetToolbarScanForTesting();
        _resetDebugForTesting();
        document.body.innerHTML = "";
        (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockReset();
        (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    });

    afterEach(() => {
        setDebug(false);
        _resetDebugForTesting();
    });

    for (const debug of [false, true]) {
        it(`waits for a click with debug mode ${debug ? "on" : "off"}`, async () => {
            setDebug(debug);

            offerErrorReport({message: "TypeError: boom", where: "scan"});
            await vi.waitFor(() => expect(document.body.textContent).toContain("ORE hit an error"));

            expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(
                expect.objectContaining({type: "FLORA_OPEN_ISSUE"})
            );
        });
    }

    it("asks the worker to open the prefilled form", async () => {
        offerErrorReport({message: "TypeError: boom", where: "scan"});
        actionButton()!.click();

        await vi.waitFor(() =>
            expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
                expect.objectContaining({type: "FLORA_OPEN_ISSUE"})
            )
        );
        const call = (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mock.calls
            .find(([msg]) => (msg as {type?: string}).type === "FLORA_OPEN_ISSUE")!;
        expect(isIssueFormUrl((call[0] as {url: string}).url)).toBe(true);
    });

    it("falls back to window.open when the worker did not open the tab", async () => {
        const open = vi.fn().mockReturnValue({});
        vi.stubGlobal("open", open);
        (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValue({opened: false});

        offerErrorReport({message: "TypeError: boom", where: "scan"});
        actionButton()!.click();

        await vi.waitFor(() => expect(open).toHaveBeenCalled());
        expect(isIssueFormUrl(open.mock.calls[0][0] as string)).toBe(true);
    });

    it("does not open a second tab when the worker reports success", async () => {
        const open = vi.fn().mockReturnValue({});
        vi.stubGlobal("open", open);
        (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockResolvedValue({opened: true});

        offerErrorReport({message: "TypeError: boom", where: "scan"});
        actionButton()!.click();

        await vi.waitFor(() =>
            expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
                expect.objectContaining({type: "FLORA_OPEN_ISSUE"})
            )
        );
        expect(open, "the worker already opened it").not.toHaveBeenCalled();
    });

    it("tells the toolbar about the error once", () => {
        (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockClear();

        offerErrorReport({message: "TypeError: boom", where: "scan"});
        offerErrorReport({message: "TypeError: boom again", where: "scan"});

        const states = (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mock.calls
            .map(([msg]) => msg as {type?: string; state?: {phase?: string}})
            .filter((msg) => msg.type === "FLORA_SCAN_STATE");
        expect(states).toHaveLength(1);
        expect(states[0].state?.phase).toBe("error");
    });

    it("does not tell the toolbar about a reload-page error", () => {
        (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockClear();

        reportCodeError("x", new Error("Extension context invalidated."));

        const states = (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mock.calls
            .filter(([msg]) => (msg as {type?: string}).type === "FLORA_SCAN_STATE");
        expect(states).toHaveLength(0);
    });
});
