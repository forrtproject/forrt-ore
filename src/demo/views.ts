import type {DoiContext, DoiString, LookupState, RetractionResponse} from "@shared/types";
import type {PubPeerFeedback} from "@shared/pubpeer-api";
import {renderSheetsModal, renderSidePanel, type SheetsModalCallbacks} from "../content-general/injector";
import {
    feedback, FEELING_FUTURE, HYDROXYCHLOROQUINE, LIGHT_OR_DARK, lookupState, paper, POWER_POSING, RECORDS,
    replicationCount, SPEECH_REPORT,
} from "./data";

const REFERENCES = [FEELING_FUTURE, LIGHT_OR_DARK, SPEECH_REPORT, HYDROXYCHLOROQUINE];

export function indicatorOptions(doi: DoiString) {
    const {oa, notice} = paper(doi);
    return {doi, oaStatus: Promise.resolve(oa), retraction: notice ?? null, replicationsCount: replicationCount(doi)};
}

function notices(dois: readonly DoiString[]): RetractionResponse[] {
    return dois.flatMap((doi) => paper(doi).notice ?? []);
}

export function renderSampleReport(): void {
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
}

export function renderSampleSheetCard(rows: ReadonlyMap<DoiString, number>, callbacks?: SheetsModalCallbacks): void {
    const dois = [...rows.keys()];
    renderSheetsModal(
        dois.flatMap((doi) => {
            const result = RECORDS.get(doi);
            return result ? [{doi, result}] : [];
        }),
        notices(dois),
        callbacks,
        {gid: "0", byDoi: new Map(rows)},
    );
}
