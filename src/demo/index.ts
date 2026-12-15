import {createIndicatorPanel, createIndicatorPill} from "@shared/indicator-pill";
import type {DoiString} from "@shared/types";
import {removeSheetsModal} from "../content-general/injector";
import {installDemoFixtures} from "./fixtures";
import {indicatorOptions, renderSampleReport, renderSampleSheetCard} from "./views";

function mountArticle(view: HTMLElement): void {
    for (const slot of view.querySelectorAll<HTMLElement>("[data-pill]")) {
        slot.appendChild(createIndicatorPill(indicatorOptions(slot.dataset.pill as DoiString)));
    }
    renderSampleReport();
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
        renderSampleSheetCard(
            new Map([...rows].map(([doi, row]) => [doi, row.rowIndex])),
            {onDismiss: closed, onSnooze: closed},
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
