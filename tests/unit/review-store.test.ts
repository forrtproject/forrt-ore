import { beforeEach, describe, expect, it } from "vitest";
import { ReviewStore, type LocalEntry } from "../../src/review-page/store";

const KEY = "ore-translation-review-de";
const entry = (message: string): LocalEntry => ({ message, source: "Close", approved: true });
const stored = () => JSON.parse(localStorage.getItem(KEY)!) as { entries: Record<string, LocalEntry>; sendFailed?: string };

describe("review autosave", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(KEY, JSON.stringify({ reviewer: "Ada", entries: { a: entry("A"), b: entry("B") } }));
  });

  it("keeps stored work when the page saves before loading it", () => {
    new ReviewStore(KEY).save({ reviewer: "", entries: {} });
    expect(stored()).toMatchObject({ reviewer: "Ada", entries: { a: entry("A"), b: entry("B") } });
  });

  it("keeps work from another tab, and applies this tab's edits and undos", () => {
    const first = new ReviewStore(KEY), second = new ReviewStore(KEY);
    const one = first.load(), two = second.load();
    two.entries.c = entry("C");
    second.save(two);
    one.entries.a = entry("A2");
    delete one.entries.b;
    first.save(one);
    expect(stored().entries).toEqual({ a: entry("A2"), c: entry("C") });
  });

  it("remembers a failed send until it succeeds", () => {
    const state = new ReviewStore(KEY).load();
    const store = new ReviewStore(KEY);
    store.load();
    const failed = store.save({ ...state, sendFailed: "2026-12-14T09:26:56Z" })!;
    expect(new ReviewStore(KEY).load().sendFailed).toBe("2026-12-14T09:26:56Z");
    delete failed.sendFailed;
    store.save(failed);
    expect(stored().sendFailed).toBeUndefined();
  });

  it("reports when the browser can't store the work", () => {
    const blocked = { getItem: () => null, setItem: () => { throw new Error("quota"); } } as unknown as Storage;
    expect(new ReviewStore(KEY, () => blocked).save({ reviewer: "", entries: { a: entry("A") } })).toBeNull();
  });
});
