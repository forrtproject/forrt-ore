import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/shared/review-client", () => ({lookupReviewsForDoi: vi.fn(() => new Promise(() => {}))}));
vi.mock("../../src/shared/pubpeer-api", () => ({
  lookupPubPeerForDoi: vi.fn().mockResolvedValue(null),
}));

import { createIndicatorPanel } from "../../src/shared/indicator-pill";
import type { DoiString } from "../../src/shared/types";

const DOI = "10.1000/nothing-found" as DoiString;

function rowSub(panel: HTMLElement, attr: string): string | undefined {
  return panel.querySelector(`[${attr}] [data-flora-row-sub]`)?.textContent ?? undefined;
}

describe("search-result panel with no data", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("uses the same placeholder on every row", async () => {
    const panel = createIndicatorPanel({
      doi: DOI,
      oaStatus: Promise.resolve({ isOa: false, url: null, locations: [] }),
    });
    document.body.appendChild(panel);
    await vi.waitFor(() => {
      expect(rowSub(panel, "data-flora-oa-row")).toBe("—");
      expect(rowSub(panel, "data-flora-pubpeer-row")).toBe("—");
    });
    expect(rowSub(panel, "data-flora-badge-row")).toBe("—");
  });
});
