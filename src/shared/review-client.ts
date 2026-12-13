import {activeWorkSignal} from "./work-cancellation";
import {lookupReviewsViaWorker} from "./messages";
import type {DoiString} from "./types";
import type {ReviewSummary} from "./review-links";

const BATCH_WINDOW_MS = 50;

type Waiter = {resolve: (summary: ReviewSummary) => void; reject: (reason: unknown) => void};
const pending = new Map<AbortSignal | null, Map<DoiString, Waiter[]>>();
let flushHandle: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
    flushHandle = null;
    const batches = new Map(pending);
    pending.clear();
    for (const [signal, batch] of batches) {
        if (signal?.aborted) {
            for (const waiters of batch.values()) for (const w of waiters) w.reject(signal.reason);
            continue;
        }
        lookupReviewsViaWorker([...batch.keys()], signal ?? new AbortController().signal).then(
            summaries => {
                for (const [doi, waiters] of batch) {
                    const summary = summaries.get(doi);
                    for (const w of waiters) {
                        if (summary) w.resolve(summary);
                        else w.reject(new Error("Review lookup returned no result"));
                    }
                }
            },
            err => {
                for (const waiters of batch.values()) for (const w of waiters) w.reject(err);
            }
        );
    }
}

export function lookupReviewsForDoi(doi: DoiString, signal: AbortSignal | null = activeWorkSignal() ?? null): Promise<ReviewSummary> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(signal.reason); return; }
        let batch = pending.get(signal);
        if (!batch) { batch = new Map(); pending.set(signal, batch); }
        const waiters = batch.get(doi);
        if (waiters) waiters.push({resolve, reject});
        else batch.set(doi, [{resolve, reject}]);
        if (flushHandle === null) flushHandle = setTimeout(flush, BATCH_WINDOW_MS);
    });
}

export function _resetReviewClientForTesting(): void {
    pending.clear();
    if (flushHandle !== null) clearTimeout(flushHandle);
    flushHandle = null;
}
