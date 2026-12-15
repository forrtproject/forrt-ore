import {readFileSync} from "node:fs";
import {afterEach, expect, it, vi} from "vitest";

const script = readFileSync("docs/references.js", "utf8");

afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "clipboard");
    document.body.innerHTML = "";
});

it("copies a reference with its italics and DOI link", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {configurable: true, value: {write}});
    vi.stubGlobal("ClipboardItem", class { constructor(readonly parts: Record<string, Blob>) {} });
    vi.stubGlobal("Blob", class { constructor(readonly content: string[]) {} });
    document.body.innerHTML = `<h3 class="references-title">References</h3><ul class="references">
      <li>Doe, J. &amp; Roe, R. <cite>A title</cite>. <a href="https://doi.org/10.1/a?b=1&amp;c=2">https://doi.org/10.1/a</a></li></ul>`;
    new Function(script)();

    document.querySelector<HTMLButtonElement>('[aria-label="Copy reference: A title"]')!.click();
    await vi.waitFor(() => expect(write).toHaveBeenCalled());

    const {parts} = write.mock.calls[0][0][0];
    expect(parts["text/html"].content[0]).toBe(
        '<p>Doe, J. &amp; Roe, R. <i>A title</i>. <a href="https://doi.org/10.1/a?b=1&amp;c=2">https://doi.org/10.1/a</a></p>');
    expect(parts["text/plain"].content[0]).toBe("Doe, J. & Roe, R. A title. https://doi.org/10.1/a");
});
