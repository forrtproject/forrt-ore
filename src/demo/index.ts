import {createIndicatorPanel, createIndicatorPill} from "@shared/indicator-pill";
import type {DoiContext, DoiString, LookupState, RetractionResponse} from "@shared/types";
import type {PubPeerFeedback} from "@shared/pubpeer-api";
import {removeSheetsModal, renderSheetsModal, renderSidePanel} from "../content-general/injector";
import {
    feedback, FEELING_FUTURE, HYDROXYCHLOROQUINE, LIGHT_OR_DARK, lookupState, paper, POWER_POSING, RECORDS,
    replicationCount, SPEECH_REPORT,
} from "./data";
import {installDemoFixtures} from "./fixtures";

const REFERENCES = [FEELING_FUTURE, LIGHT_OR_DARK, SPEECH_REPORT, HYDROXYCHLOROQUINE];

function indicatorOptions(doi: DoiString) {
    const {oa, notice} = paper(doi);
    return {doi, oaStatus: Promise.resolve(oa), retraction: notice ?? null, replicationsCount: replicationCount(doi)};
}

function notices(dois: readonly DoiString[]): RetractionResponse[] {
    return dois.flatMap((doi) => paper(doi).notice ?? []);
}

function mountArticle(view: HTMLElement): void {
    for (const slot of view.querySelectorAll<HTMLElement>("[data-pill]")) {
        slot.appendChild(createIndicatorPill(indicatorOptions(slot.dataset.pill as DoiString)));
    }
    const article = feedback(POWER_POSING);
    const pageState = new Map<DoiString, LookupState>();
    const context = new Map<DoiString, DoiContext>();
    const referenceFeedback = new Map<DoiString, PubPeerFeedback>();
    for (const doi of [POWER_POSING, ...REFERENCES]) {
        pageState.set(doi, lookupState(doi));
        context.set(doi, doi === POWER_POSING ? "article" : "reference");
        const thread = feedback(doi);
        if (thread && doi !== POWER_POSING) referenceFeedback.set(doi, thread);
    }
    renderSidePanel(
        article ? [article] : [],
        REFERENCES.map((doi) => ({doi, title: paper(doi).title})),
        pageState, context, referenceFeedback, notices(REFERENCES),
    );
    document.querySelector('#flora-pubpeer-panel [title="Download this report as a PDF"]')?.remove();
}

function mountSearch(view: HTMLElement): void {
    for (const slot of view.querySelectorAll<HTMLElement>("[data-panel]")) {
        slot.appendChild(createIndicatorPanel(indicatorOptions(slot.dataset.panel as DoiString)));
    }
}

function mountSheet(view: HTMLElement): void {
    const rows = new Map<DoiString, HTMLTableRowElement>();
    for (const row of view.querySelectorAll<HTMLTableRowElement>("tr[data-doi]")) {
        rows.set(row.dataset.doi as DoiString, row);
    }
    const reopen = view.querySelector<HTMLButtonElement>("[data-reopen]")!;
    const closed = (): void => {
        reopen.hidden = false;
        reopen.focus();
    };
    const open = (): void => {
        reopen.hidden = true;
        renderSheetsModal(
            [...rows.keys()].flatMap((doi) => {
                const result = RECORDS.get(doi);
                return result ? [{doi, result}] : [];
            }),
            notices([...rows.keys()]),
            {onDismiss: closed, onSnooze: closed},
            {gid: "0", byDoi: new Map([...rows].map(([doi, row]) => [doi, row.rowIndex]))},
        );
    };
    reopen.addEventListener("click", open);

    document.addEventListener("click", (event) => {
        const link = (event.target as Element).closest<HTMLElement>("[data-flora-sheet-row]");
        if (!link) return;
        event.preventDefault();
        event.stopPropagation();
        const index = Number(/range=A(\d+)/.exec(link.dataset.floraSheetRow ?? "")?.[1]);
        for (const row of rows.values()) row.classList.toggle("selected", row.rowIndex === index);
        const selected = view.querySelector(".selected");
        if (selected) window.scrollBy({top: selected.getBoundingClientRect().top - 60});
    }, true);

    removeSheetsModal();
    open();
}

const VIEWS: Record<string, (view: HTMLElement) => void> = {
    article: mountArticle,
    search: mountSearch,
    sheet: mountSheet,
};

function start(): void {
    const requested = new URLSearchParams(location.search).get("view") ?? "";
    const name = Object.hasOwn(VIEWS, requested) ? requested : "article";
    const view = document.getElementById(name)!;
    view.hidden = false;
    installDemoFixtures();
    VIEWS[name](view);
}

start();
