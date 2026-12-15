// Every demo in the tour is the extension's own UI, built by the same
// functions the content scripts call. Nothing here redraws the interface by
// hand, so a change to a pill or a panel reaches the tour — and the docs
// screenshots taken from it — without anyone remembering to update a mock.

import {
    createIndicatorPanel,
    createIndicatorPill,
    DOI_LINK_SVG,
    ensurePopoverRows,
    PILL_REPEAT_SVG,
    PUBPEER_HUB_SVG,
} from "@shared/indicator-pill";
import {OA_UNLOCK_SVG} from "@shared/doi-label";
import {removeSheetsModal, removeSidePanel} from "../content-general/injector";
import {noticePresentation} from "@shared/doi-retraction";
import type {DoiString, RetractionResponse} from "@shared/types";
import {TOUR_REQUEST_KEY} from "@shared/tour-sample";
import {
    FEELING_FUTURE, HYDROXYCHLOROQUINE, LIGHT_OR_DARK, POWER_POSING, SPEECH_REPORT, VISUAL_MEMORY,
} from "../demo/data";
import {answerRequest, workerAnswer} from "../demo/fixtures";
import {indicatorOptions, renderSampleReport, renderSampleSheetCard} from "../demo/views";

// ──────────────────────────────────────────────
// Offline fixtures
//
// The tour renders the real components, which means the real lookups fire. A
// tour that reached the network would be slow, would differ run to run, and
// would produce non-reproducible docs screenshots — so every request the
// components make is answered from the verified records in src/demo instead.
// ──────────────────────────────────────────────

type StorageKeys = string | string[] | Record<string, unknown> | null | undefined;

type LocalChanges = Record<string, {oldValue?: unknown; newValue?: unknown}>;
type ChangeListener = (changes: LocalChanges, area: string) => void;

function memoryLocalArea(real: chrome.storage.StorageArea | undefined, listeners: ReadonlySet<ChangeListener>) {
    const store = new Map<string, unknown>();
    const emit = (changes: LocalChanges): void => {
        if (Object.keys(changes).length === 0) return;
        queueMicrotask(() => {
            for (const listener of listeners) listener(structuredClone(changes), "local");
        });
    };
    const isReal = (key: string): boolean => real !== undefined && key === TOUR_REQUEST_KEY;
    const names = (keys: StorageKeys): string[] =>
        keys == null ? [...store.keys()] : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);

    return {
        async get(keys?: StorageKeys): Promise<Record<string, unknown>> {
            const out: Record<string, unknown> = keys && typeof keys === "object" && !Array.isArray(keys) ? {...keys} : {};
            const realKeys: string[] = [];
            for (const key of names(keys)) {
                if (isReal(key)) realKeys.push(key);
                else if (store.has(key)) out[key] = structuredClone(store.get(key));
            }
            if (realKeys.length > 0) Object.assign(out, await real!.get(realKeys));
            return out;
        },
        async set(items: Record<string, unknown>): Promise<void> {
            const realItems: Record<string, unknown> = {};
            const changes: LocalChanges = {};
            for (const [key, value] of Object.entries(items)) {
                if (isReal(key)) {
                    realItems[key] = value;
                    continue;
                }
                changes[key] = {oldValue: store.get(key), newValue: structuredClone(value)};
                store.set(key, structuredClone(value));
            }
            emit(changes);
            if (Object.keys(realItems).length > 0) await real!.set(realItems);
        },
        async remove(keys: string | string[]): Promise<void> {
            const realKeys = names(keys).filter(isReal);
            const changes: LocalChanges = {};
            for (const key of names(keys)) {
                if (!store.has(key)) continue;
                changes[key] = {oldValue: store.get(key)};
                store.delete(key);
            }
            emit(changes);
            if (realKeys.length > 0) await real!.remove(realKeys);
        },
        async getBytesInUse(): Promise<number> {
            return 0;
        },
    };
}

/**
 * Stubs must be installed before the first component is built: the pill kicks
 * off its PubPeer lookup while it is being constructed, not when it is shown.
 */
export function installOfflineFixtures(): void {
    globalThis.fetch = async (input) => answerRequest(input instanceof Request ? input.url : String(input));

    if (typeof chrome !== "undefined" && chrome.storage) {
        const send = chrome.runtime.sendMessage.bind(chrome.runtime) as (...args: unknown[]) => Promise<unknown>;
        Object.assign(chrome.runtime, {
            sendMessage: (...args: unknown[]) => {
                const answer = workerAnswer(args[0]);
                return answer ? Promise.resolve(answer) : send(...args);
            },
        });

        const {local, onChanged} = chrome.storage;
        const realLocal = {
            get: local.get.bind(local),
            set: local.set.bind(local),
            remove: local.remove.bind(local),
        } as chrome.storage.StorageArea;
        const localListeners = new Set<ChangeListener>();
        Object.assign(local, memoryLocalArea(realLocal, localListeners));

        const addListener = onChanged.addListener.bind(onChanged);
        const removeListener = onChanged.removeListener.bind(onChanged);
        const wrapped = new WeakMap<ChangeListener, ChangeListener>();
        Object.assign(onChanged, {
            addListener: (listener: ChangeListener) => {
                const nonLocal: ChangeListener = (changes, area) => {
                    if (area !== "local") {
                        listener(changes, area);
                        return;
                    }
                    if (TOUR_REQUEST_KEY in changes) listener({[TOUR_REQUEST_KEY]: changes[TOUR_REQUEST_KEY]}, area);
                };
                wrapped.set(listener, nonLocal);
                localListeners.add(listener);
                addListener(nonLocal as Parameters<typeof addListener>[0]);
            },
            removeListener: (listener: ChangeListener) => {
                localListeners.delete(listener);
                const nonLocal = wrapped.get(listener);
                if (nonLocal) removeListener(nonLocal as Parameters<typeof removeListener>[0]);
            },
        });
    } else {
        const empty = (): Promise<Record<string, unknown>> => Promise.resolve({});
        const localListeners = new Set<ChangeListener>();
        (globalThis as Record<string, unknown>).chrome = {
            storage: {
                local: memoryLocalArea(undefined, localListeners),
                sync: {get: empty, set: () => Promise.resolve()},
                onChanged: {
                    addListener: (listener: ChangeListener) => localListeners.add(listener),
                    removeListener: (listener: ChangeListener) => localListeners.delete(listener),
                },
            },
            runtime: {
                sendMessage: (message: unknown) => Promise.resolve(workerAnswer(message)),
                lastError: null,
                id: "tour",
            },
        };
    }
}

// ──────────────────────────────────────────────
// Demo builders
// ──────────────────────────────────────────────

/**
 * The pill opens its popover on hover against the real pointer. A tour has to
 * show the popover without one, so the demo pins it the way a click does.
 */
function pinnedPill(doi: DoiString): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "demo-pinned-pill";
    const pill = createIndicatorPill(indicatorOptions(doi));
    wrap.appendChild(pill);
    ensurePopoverRows(pill);
    const popover = pill.querySelector<HTMLElement>("[data-flora-popover]");
    if (popover) {
        popover.style.position = "static";
        popover.style.display = "flex";
        wrap.appendChild(popover);
    }
    return wrap;
}

function noticePill(kind: RetractionResponse["kind"]): HTMLElement {
    const {label, pillBackground, pillStroke, pillText, pillIconViewBox, pillIconColor, pillIconBody} =
        noticePresentation(kind);
    const pill = document.createElement("span");
    pill.className = "demo-notice-pill";
    pill.style.cssText =
        `display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:20px;` +
        `background:${pillBackground};border:1px solid ${pillStroke};color:${pillText};` +
        `font-size:12px;font-weight:600;font-family:var(--font-ui);`;
    pill.innerHTML =
        `<svg width="14" height="14" viewBox="${pillIconViewBox}" fill="${pillIconColor}" ` +
        `style="display:block;flex-shrink:0;">${pillIconBody}</svg><span>${label}</span>`;
    return pill;
}

// The legend's icons are the pill's own artwork, so a redrawn glyph reaches the
// explanation of it as well as the pill itself.
const LEGEND_GLYPHS: Record<string, string> = {
    doi: DOI_LINK_SVG,
    oa: OA_UNLOCK_SVG,
    pubpeer: PUBPEER_HUB_SVG,
    badge: PILL_REPEAT_SVG,
};

function legendIcon(name: string): HTMLElement {
    const el = document.createElement("span");
    el.style.cssText = "display:inline-flex;align-items:center;justify-content:center;line-height:0;color:#fff;";
    el.innerHTML = LEGEND_GLYPHS[name] ?? "";
    return el;
}

/** The scanning indicator, drawn with the same mark the popup and panel use. */
function scanIndicator(): HTMLElement {
    const el = document.createElement("div");
    el.className = "demo-scan";
    el.innerHTML =
        `<span class="demo-scan-spinner"></span>` +
        `<span>ORE is looking up the papers on this page…</span>`;
    return el;
}

/**
 * Both the Sheets popup and the Meta Report pin themselves to the viewport and
 * mount on document.body. Inside a page-sized mock they have to be moved into
 * the frame and re-anchored to it.
 */
function reanchor(node: HTMLElement, frame: HTMLElement): void {
    frame.appendChild(node);
    for (const el of [node, ...node.querySelectorAll<HTMLElement>("*")]) {
        if (el.style.position === "fixed") el.style.position = "absolute";
        if (el.style.height === "100vh") el.style.height = "100%";
    }
}

function sheetsPopup(frame: HTMLElement): void {
    removeSheetsModal();
    renderSampleSheetCard(new Map([
        [POWER_POSING, 2], [HYDROXYCHLOROQUINE, 3], [LIGHT_OR_DARK, 4], [FEELING_FUTURE, 5], [SPEECH_REPORT, 6],
    ]));
    const popup = document.getElementById("flora-sheets-modal");
    if (popup) reanchor(popup, frame);
}

function metaReport(frame: HTMLElement): void {
    removeSidePanel();

    renderSampleReport();

    const host = document.getElementById("flora-pubpeer-panel");
    if (!host) return;
    reanchor(host, frame);
    const panel = host.querySelector<HTMLElement>(".flora-sliding-panel");
    if (panel) panel.style.width = "100%";
    const tab = host.querySelector<HTMLElement>("[data-flora-panel-tab]");
    tab?.click();
    tab?.style.setProperty("display", "none");
}

// ──────────────────────────────────────────────
// Mounting
// ──────────────────────────────────────────────

type DemoBuilder = (slot: HTMLElement) => void;

const DEMOS: Record<string, DemoBuilder> = {
    "scholar-panel": (slot) => slot.appendChild(createIndicatorPanel(indicatorOptions(POWER_POSING))),
    "scholar-panel-searched": (slot) => slot.appendChild(
        createIndicatorPanel({...indicatorOptions(FEELING_FUTURE), isAugmented: true})),
    "article-pill": (slot) => slot.appendChild(createIndicatorPill(indicatorOptions(POWER_POSING))),
    "pill-pinned": (slot) => slot.appendChild(pinnedPill(SPEECH_REPORT)),
    "pill-more": (slot) => slot.appendChild(createIndicatorPill(indicatorOptions(SPEECH_REPORT))),
    "pill-no-signals": (slot) => slot.appendChild(createIndicatorPill(indicatorOptions(VISUAL_MEMORY))),
    "pill-retracted": (slot) => slot.appendChild(createIndicatorPill(indicatorOptions(HYDROXYCHLOROQUINE))),
    "pill-concern": (slot) => slot.appendChild(createIndicatorPill(indicatorOptions(LIGHT_OR_DARK))),
    "icon-doi": (slot) => slot.appendChild(legendIcon("doi")),
    "icon-oa": (slot) => slot.appendChild(legendIcon("oa")),
    "icon-pubpeer": (slot) => slot.appendChild(legendIcon("pubpeer")),
    "icon-badge": (slot) => slot.appendChild(legendIcon("badge")),
    "notice-pill-retraction": (slot) => slot.appendChild(noticePill("retraction")),
    "notice-pill-concern": (slot) => slot.appendChild(noticePill("concern")),
    "scan-indicator": (slot) => slot.appendChild(scanIndicator()),
    "sheets-popup": (slot) => sheetsPopup(slot),
    "meta-report": (slot) => metaReport(slot),
};

const mounted = new Set<string>();

/** Build the demos for one step, once. */
export function mountDemos(step: HTMLElement): void {
    for (const slot of step.querySelectorAll<HTMLElement>("[data-demo]")) {
        const name = slot.dataset.demo ?? "";
        const key = `${step.id}:${name}`;
        if (mounted.has(key)) continue;
        const build = DEMOS[name];
        if (!build) continue;
        mounted.add(key);
        build(slot);
    }
}
