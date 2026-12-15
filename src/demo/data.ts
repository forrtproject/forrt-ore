import type {DoiString, LookupState, ReplicationResult, RetractionResponse} from "@shared/types";
import type {OpenAccessStatus} from "@shared/openaccess";
import type {PubPeerFeedback} from "@shared/pubpeer-api";
import type {RegisteredReport} from "@shared/registered-reports";
import type {ReviewLink} from "@shared/review-sources";
import records from "./records.json";

export const POWER_POSING = "10.1177/0956797610383437" as DoiString;
export const FEELING_FUTURE = "10.1037/a0021524" as DoiString;
export const LIGHT_OR_DARK = "10.1177/0956797611432497" as DoiString;
export const SPEECH_REPORT = "10.1177/25152459231162567" as DoiString;
export const VISUAL_MEMORY = "10.1111/j.1467-9280.2005.01612.x" as DoiString;
export const HYDROXYCHLOROQUINE = "10.1016/s0140-6736(20)31180-6" as DoiString;

export interface DemoPaper {
    title: string;
    citation: string;
    oa: OpenAccessStatus;
    pubpeer?: {comments: number; lastCommentedAt: string; thread: string};
    notice?: RetractionResponse;
    registeredReport?: RegisteredReport;
    reviews?: ReviewLink[];
}

const CLOSED: OpenAccessStatus = {isOa: false, url: null, locations: []};

const REVIEW_DOCUMENTS: Array<[path: string, kind: ReviewLink["kind"]]> = [
    ["v1/review1", "review"], ["v1/review2", "review"], ["v1/decision1", "decision"],
    ["v2/decision1", "decision"],
    ["v3/review1", "review"], ["v3/review2", "review"], ["v3/response1", "response"], ["v3/decision1", "decision"],
    ["v4/decision1", "decision"],
];

export const PAPERS: ReadonlyMap<string, DemoPaper> = new Map<string, DemoPaper>([
    [POWER_POSING, {
        title: "Power Posing: Brief Nonverbal Displays Affect Neuroendocrine Levels and Risk Tolerance",
        citation: "Carney, D. R., Cuddy, A. J. C., & Yap, A. J. (2010). Power Posing. Psychological Science, 21(10), 1363–1368. https://doi.org/10.1177/0956797610383437",
        oa: CLOSED,
        pubpeer: {comments: 13, lastCommentedAt: "2017-06-15 00:00:00", thread: "69477CA2ACFC09B9239A8A256F143C"},
    }],
    [FEELING_FUTURE, {
        title: "Feeling the future: Experimental evidence for anomalous retroactive influences on cognition and affect",
        citation: "Bem, D. J. (2011). Feeling the future: Experimental evidence for anomalous retroactive influences on cognition and affect. Journal of Personality and Social Psychology, 100(3), 407–425. https://doi.org/10.1037/a0021524",
        oa: CLOSED,
        pubpeer: {comments: 8, lastCommentedAt: "2021-04-01 00:00:00", thread: "68F1DE328BCBA966D3F495EC7045B0"},
    }],
    [LIGHT_OR_DARK, {
        title: "Is It Light or Dark? Recalling Moral Behavior Changes Perception of Brightness",
        citation: "Banerjee, P., Chatterjee, P., & Sinha, J. (2012). Is It Light or Dark? Recalling Moral Behavior Changes Perception of Brightness. Psychological Science, 23(4), 407–409. https://doi.org/10.1177/0956797611432497",
        oa: CLOSED,
        pubpeer: {comments: 3, lastCommentedAt: "2021-11-09 00:00:00", thread: "2DEBD2B0284D6F35886962D0D081AB"},
        notice: {originDoi: LIGHT_OR_DARK, doi: "10.1177/09567976211058727", kind: "concern"},
    }],
    [SPEECH_REPORT, {
        title: "Multidimensional Signals and Analytic Flexibility: Estimating Degrees of Freedom in Human-Speech Analyses",
        citation: "Coretta, S., Casillas, J. V., Roessig, S., et al. (2023). Multidimensional Signals and Analytic Flexibility: Estimating Degrees of Freedom in Human-Speech Analyses. Advances in Methods and Practices in Psychological Science, 6(3). https://doi.org/10.1177/25152459231162567",
        oa: {
            isOa: true,
            url: "https://journals.sagepub.com/doi/pdf/10.1177/25152459231162567",
            locations: [
                {url: "https://journals.sagepub.com/doi/pdf/10.1177/25152459231162567", label: "Publisher", version: "published", isPdf: true},
                {url: "https://osf.io/q8t2k", label: "PsyArXiv", version: "submitted", isPdf: false},
            ],
        },
        registeredReport: {key: "QXF7ZCJ5", stage: null},
        reviews: REVIEW_DOCUMENTS.map(([path, kind]) => ({
            url: `https://doi.org/${SPEECH_REPORT}/${path}`,
            source: "crossref",
            kind,
            reviewedDoi: SPEECH_REPORT,
            date: "2023-07-21",
        })),
    }],
    [VISUAL_MEMORY, {
        title: "Visual Memory Decay Is Deterministic",
        citation: "Gold, J. M., Murray, R. F., Sekuler, A. B., Bennett, P. J., & Sekuler, R. (2005). Visual Memory Decay Is Deterministic. Psychological Science. https://doi.org/10.1111/j.1467-9280.2005.01612.x",
        oa: CLOSED,
    }],
    [HYDROXYCHLOROQUINE, {
        title: "Hydroxychloroquine or chloroquine with or without a macrolide for treatment of COVID-19: a multinational registry analysis",
        citation: "Mehra, M. R., Desai, S. S., Ruschitzka, F., & Patel, A. N. (2020). RETRACTED: Hydroxychloroquine or chloroquine with or without a macrolide for treatment of COVID-19: a multinational registry analysis. The Lancet. https://doi.org/10.1016/s0140-6736(20)31180-6",
        oa: {
            isOa: true,
            url: "https://www.thelancet.com/article/S0140673620311806/pdf",
            locations: [
                {url: "https://www.thelancet.com/article/S0140673620311806/pdf", label: "Publisher", version: "published", isPdf: true},
                {url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC7255293/", label: "PubMed Central", version: "published", isPdf: false},
            ],
        },
        pubpeer: {comments: 34, lastCommentedAt: "2020-12-19 00:00:00", thread: "71DA593B9943638F1ADE6F80696914"},
        notice: {originDoi: HYDROXYCHLOROQUINE, doi: "10.1016/s0140-6736(20)31324-6", kind: "retraction"},
    }],
]);

export const RECORDS: ReadonlyMap<string, ReplicationResult> =
    new Map(Object.entries(records as Record<string, unknown> as Record<string, ReplicationResult>));

export function paper(doi: DoiString): DemoPaper {
    return PAPERS.get(doi)!;
}

export function replicationCount(doi: DoiString): number {
    return RECORDS.get(doi)?.record.stats.n_replications_total ?? 0;
}

export function lookupState(doi: DoiString): LookupState {
    const result = RECORDS.get(doi);
    return result ? {status: "matched", source: "extracted", result} : {status: "no-match"};
}

export function feedback(doi: string): PubPeerFeedback | null {
    const entry = PAPERS.get(doi);
    if (!entry?.pubpeer) return null;
    return {
        id: doi,
        title: entry.title,
        total_comments: entry.pubpeer.comments,
        total_peeriodical_comments: 0,
        last_commented_at: entry.pubpeer.lastCommentedAt,
        users: "",
        url: `https://pubpeer.com/publications/${entry.pubpeer.thread}`,
    };
}
