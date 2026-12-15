import {feedback, PAPERS} from "./data";

type ChangeListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;

function memoryArea(area: string, listeners: ReadonlySet<ChangeListener>) {
    const store = new Map<string, unknown>();
    const emit = (changes: Record<string, chrome.storage.StorageChange>): void =>
        queueMicrotask(() => { for (const listener of listeners) listener(changes, area); });
    return {
        async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
            const defaults = keys && typeof keys === "object" && !Array.isArray(keys) ? keys : {};
            const names = keys == null ? [...store.keys()]
                : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
            const found = names.filter((name) => store.has(name)).map((name) => [name, structuredClone(store.get(name))]);
            return {...defaults, ...Object.fromEntries(found)};
        },
        async set(items: Record<string, unknown>): Promise<void> {
            const entries = Object.entries(structuredClone(items));
            emit(Object.fromEntries(entries.map(([key, newValue]) => [key, {oldValue: store.get(key), newValue}])));
            for (const [key, value] of entries) store.set(key, value);
        },
        async remove(keys: string | string[]): Promise<void> {
            for (const key of [keys].flat()) store.delete(key);
        },
        getBytesInUse: async (): Promise<number> => 0,
    };
}

export function workerAnswer(message: unknown): unknown {
    const {type, dois = []} = (message ?? {}) as {type?: string; dois?: string[]};
    const byDoi = <T>(value: (doi: string) => T): Record<string, T> =>
        Object.fromEntries(dois.map((doi) => [doi, value(doi)]));
    switch (type) {
        case "FLORA_REVIEWS":
            return {type: "FLORA_REVIEWS_RESULT", results: byDoi((doi) => ({reviews: PAPERS.get(doi)?.reviews ?? [], incomplete: false}))};
        case "FLORA_RR_CHECK":
            return {type: "FLORA_RR_CHECK_RESULT", results: byDoi((doi) => PAPERS.get(doi)?.registeredReport ?? null)};
        case "FLORA_PUBPEER_COMMENTS":
            return {type: "FLORA_PUBPEER_COMMENTS_RESULT", comments: [], error: null};
        default:
            return undefined;
    }
}

export function answerRequest(url: string): Response {
    if (url.startsWith("https://pubpeer.com/")) {
        return Response.json({status: "success", feedbacks: [...PAPERS.keys()].map(feedback).filter(Boolean)});
    }
    const decoded = decodeURIComponent(url).toLowerCase();
    if (/^https:\/\/(api\.crossref\.org|doi\.org)\//.test(decoded)) {
        for (const [doi, {citation}] of PAPERS) {
            if (decoded.includes(doi)) return new Response(citation);
        }
    }
    return new Response(null, {status: 404});
}

export function installDemoFixtures(): void {
    globalThis.fetch = async (input) => answerRequest(input instanceof Request ? input.url : String(input));

    const listeners = new Set<ChangeListener>();
    (globalThis as Record<string, unknown>).chrome = {
        storage: {
            local: memoryArea("local", listeners),
            sync: memoryArea("sync", listeners),
            onChanged: {
                addListener: (listener: ChangeListener) => listeners.add(listener),
                removeListener: (listener: ChangeListener) => listeners.delete(listener),
            },
        },
        runtime: {
            id: "demo",
            sendMessage: async (message: unknown) => workerAnswer(message),
        },
    };
}
