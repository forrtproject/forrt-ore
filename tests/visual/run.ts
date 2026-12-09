// Visual-regression harness for FLoRA.
//
// Loads the REAL built extension into Chrome for Testing, renders each fixture
// page over localhost or a mocked search-site URL, screenshots it, and pixel-diffs
// against a committed baseline. Modes:
//
//   npm run test:visual          compare against baselines. On Linux, exit 1 on
//                                any diff. Elsewhere, write a report and fail
//                                only on capture errors.
//   npm run test:visual:update   regenerate baselines (Linux, or with VR_BASELINE_DIR)
//   --review                     pixel diffs are evidence, not failures (CI)
//   --partial                    with --update, keep the renders that succeed (CI base)
//
// See tests/visual/README.md for the full picture. The extension is loaded
// from the REPO ROOT (manifest.json there references dist/*), so run
// `npm run build` first.

import {
  Browser as BrowserName,
  computeExecutablePath,
  detectBrowserPlatform,
  install,
} from "@puppeteer/browsers";
import puppeteer, { type Browser, type CDPSession, type Page, type Target } from "puppeteer-core";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { startServer } from "./server.js";
import { writeReport } from "./report.js";
import {
  buildLocalSeed,
  buildSyncSeed,
  classifyPageRequest,
  isBlockedWorkerHost,
  mockWorkerRequest,
  RETRACTION_MAP,
  RET_MAP_KEY,
} from "./mocks.js";

// `chrome` is referenced only inside page/worker `evaluate` callbacks, which
// execute in the browser (not here). Declared so this Node-side script type-checks.
declare const chrome: any;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(process.env.VR_REPO_ROOT ?? path.resolve(__dirname, "../.."));
const VISUAL_DIR = __dirname;
const NEW_FIXTURES_DIR = path.join(VISUAL_DIR, "fixtures");
const REUSED_FIXTURES_DIR = path.resolve(__dirname, "../fixtures");
const BASELINE_DIR = path.resolve(process.env.VR_BASELINE_DIR ?? path.join(VISUAL_DIR, "baselines"));
const OUTPUT_DIR = path.resolve(process.env.VR_OUTPUT_DIR ?? path.join(VISUAL_DIR, "output"));

// ── Determinism knobs ───────────────────────────────────────────────────────
const VIEWPORT = { width: 1280, height: 900, deviceScaleFactor: 1 };
// pixelmatch per-pixel colour threshold, and the number of pixels allowed to
// differ before a fixture counts as a regression. The budget is an absolute
// count rather than a fraction of the page: 0.1 % of a 1280×1465 full-page shot
// is ~1,900 pixels, enough for a whole pill to move without failing. Renders
// can contain tiny raster differences; this budget applies only to local
// regression failure. PR review records every raw RGBA difference separately.
const PIXEL_THRESHOLD = 0.1;
const MAX_DIFF_PIXELS = 100;

// CSS injected once the page has loaded: kill animations/transitions/
// carets/smooth-scroll and remove the transient scanning indicators, so a
// screenshot captures a stable end state.
const DETERMINISM_CSS = `
  *, *::before, *::after {
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    transition-duration: 0s !important;
    transition-delay: 0s !important;
    caret-color: transparent !important;
    scroll-behavior: auto !important;
  }
  html { -webkit-font-smoothing: antialiased; }
  #flora-working-toast, #flora-progress-tab { display: none !important; }
`;

// ── Fixture catalogue ───────────────────────────────────────────────────────
interface Fixture {
  /** Baseline file name (without extension) and console label. */
  name: string;
  /** Saved HTML file, relative to a fixtures root. */
  urlPath: string;
  /** A mocked site URL, so Chrome injects the real host-specific content script. */
  pageUrl?: string;
  /** Exact extension UI expected in the settled screenshot. */
  expectedUi?: {selector: string; count: number};
  /** Exercise an SPA results-to-record handoff before the screenshot. */
  openRecord?: boolean;
  outage?: boolean;
  /** Fail unless every FLoRA icon renders at the size its own attributes give. */
  iconSizes?: boolean;
}

const FIXTURES: Fixture[] = [
  {name: "provider-unavailable", urlPath: "provider-unavailable.html", outage: true},
  {name: "pubmed-results", urlPath: "pubmed-results.html",
    pageUrl: "https://pubmed.ncbi.nlm.nih.gov/?term=flora-visual",
    expectedUi: {selector: "article.full-docsum [data-flora-panel]", count: 2}},
  {name: "openalex-results", urlPath: "openalex-results.html",
    pageUrl: "https://openalex.org/works?filter=default.search:flora-visual",
    expectedUi: {selector: ".result-item [data-flora-panel]", count: 2}},
  {name: "openalex-record-after-results", urlPath: "openalex-results.html",
    pageUrl: "https://openalex.org/works?filter=default.search:flora-visual",
    openRecord: true,
    expectedUi: {selector: "[data-flora-title-pill]", count: 1}},
  // Visual fixtures saved in tests/visual/fixtures.
  { name: "ref-list-flex", urlPath: "ref-list-flex.html" },
  { name: "ref-list-grid", urlPath: "ref-list-grid.html" },
  { name: "table-bibliography", urlPath: "table-bibliography.html" },
  { name: "rtl-article", urlPath: "rtl-article.html" },
  { name: "editor-textarea", urlPath: "editor-textarea.html" },
  { name: "long-article-sticky", urlPath: "long-article-sticky.html" },
  { name: "shared-block-anchor", urlPath: "shared-block-anchor.html" },
  { name: "publisher-styled-link-row", urlPath: "publisher-styled-link-row.html" },
  { name: "page-css-svg", urlPath: "page-css-svg.html", iconSizes: true },
  { name: "doi-in-href", urlPath: "doi-in-href-reflist.html" },
  { name: "doi-in-text", urlPath: "doi-in-text-reflist.html" },
  // Reused unit-test fixtures (served from tests/fixtures).
  { name: "article-with-dois", urlPath: "article-with-dois.html" },
  { name: "doi-in-table", urlPath: "doi-in-table.html" },
  { name: "retracted", urlPath: "retracted.html" },
];

// FLoRA-injected elements we wait to settle before capturing.
const FLORA_SELECTOR =
  ".flora-indicator-pill, .flora-notice-pill, #flora-pubpeer-panel";

const UPDATE = process.argv.includes("--update");
// Baselines are Ubuntu renders from CI. Other systems rasterise text
// differently, so a local compare there reports differences without failing.
const LOCAL_REPORT = process.platform !== "linux" && !UPDATE;
const REVIEW = process.argv.includes("--review") || LOCAL_REPORT;
// Base capture in CI: keep every render that succeeds. A fixture the base
// build cannot render is then reported as missing on base instead of
// failing the whole capture.
const PARTIAL = process.argv.includes("--partial");
// Base-side context for describing a missing base image (CI only).
const BASE_ROOT = process.env.VR_BASE_ROOT;
const BASE_RESULTS = process.env.VR_BASE_RESULTS;

if (UPDATE && process.platform !== "linux" && !process.env.VR_BASELINE_DIR) {
  console.error("Baselines are rendered on Ubuntu by CI. Run the 'Visual baselines' workflow instead of a local update.");
  process.exit(1);
}

// A fixture that fails mid-run must not leave a baseline set that mixes old and
// new renders, so `--update` stages every render outside the repository and
// copies it into the baseline directory only once all fixtures have succeeded
// (with `--partial`, it copies the renders that succeeded).
const STAGING_DIR = UPDATE ? mkdtempSync(path.join(os.tmpdir(), "flora-visual-baselines-")) : "";
// Covers every way the run can end, including a capture that throws before the
// baselines are copied across.
if (STAGING_DIR) {
  process.on("exit", () => rmSync(STAGING_DIR, { recursive: true, force: true }));
  // A signal ends the process without firing `exit`, so ask for it explicitly.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));
}

// ── Chrome for Testing bootstrap ────────────────────────────────────────────
async function ensureChrome(): Promise<string> {
  const platform = detectBrowserPlatform();
  if (!platform) throw new Error("Unsupported platform for Chrome for Testing");
  const cacheDir = path.join(os.homedir(), ".cache", "puppeteer");
  // Update deliberately, alongside a review of the resulting screenshots.
  const buildId = "152.0.7977.75";

  const execPath = computeExecutablePath({ browser: BrowserName.CHROME, buildId, cacheDir });
  if (!existsSync(execPath)) {
    console.log(`Installing Chrome for Testing (${buildId}) into ${cacheDir} …`);
    await install({ browser: BrowserName.CHROME, buildId, cacheDir });
  }
  return execPath;
}

// ── Worker: seed storage + block external fetches ───────────────────────────
async function attachWorkerFetchBlock(target: Target): Promise<CDPSession> {
  const cdp = await target.createCDPSession();
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  cdp.on("Fetch.requestPaused", (event) => {
    const { requestId, request } = event as { requestId: string; request: { url: string } };
    const mocked = mockWorkerRequest(request.url);
    if (mocked) {
      cdp.send("Fetch.fulfillRequest", {
        requestId, responseCode: mocked.status,
        responseHeaders: [{name: "Content-Type", value: mocked.contentType}],
        body: Buffer.from(mocked.body).toString("base64"),
      }).catch(() => {});
    } else if (isBlockedWorkerHost(request.url)) {
      cdp.send("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => {});
    } else {
      cdp.send("Fetch.continueRequest", { requestId }).catch(() => {});
    }
  });
  return cdp;
}

async function seedStorage(target: Target): Promise<void> {
  const worker = await target.worker();
  if (!worker) throw new Error("service worker not available for seeding");
  await worker.evaluate(
    async (local: Record<string, unknown>, sync: Record<string, unknown>) => {
      await chrome.storage.local.set(local);
      await chrome.storage.sync.set(sync);
    },
    buildLocalSeed(),
    buildSyncSeed(),
  );
}

/**
 * Re-seed the retraction map + settings right before a fixture renders. Cheap
 * insurance against a stray install-time sync having overwritten the map: this
 * write is the last one before the page's retraction check runs.
 */
async function reseedBeforeFixture(target: Target): Promise<void> {
  const worker = await target.worker();
  if (!worker) return;
  await worker.evaluate(
    async (retKey: string, retMap: unknown, sync: Record<string, unknown>) => {
      await chrome.storage.local.set({ [retKey]: retMap, synctime: Date.now() });
      await chrome.storage.sync.set(sync);
    },
    RET_MAP_KEY,
    RETRACTION_MAP,
    buildSyncSeed(),
  );
}

// ── Per-page request interception (page context) ────────────────────────────
async function installPageInterception(page: Page, fixture: Fixture): Promise<void> {
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    if (fixture.pageUrl && req.isNavigationRequest() && req.frame() === page.mainFrame()
        && req.url() === fixture.pageUrl) {
      void req.respond({status: 200, contentType: "text/html; charset=utf-8",
        body: readFileSync(path.join(NEW_FIXTURES_DIR, fixture.urlPath))}).catch(() => {});
      return;
    }
    if (fixture.outage && ["pubpeer.com", "api.unpaywall.org"].includes(new URL(req.url()).hostname)) {
      void req.respond({status: 503, body: "Provider unavailable"}).catch(() => {});
      return;
    }
    const verdict = classifyPageRequest(req.url());
    if (verdict === "allow") {
      req.continue().catch(() => {});
    } else if (verdict === "abort") {
      req.abort().catch(() => {});
    } else {
      req
        .respond({ status: verdict.status, contentType: verdict.contentType, body: verdict.body })
        .catch(() => {});
    }
  });
}

// ── Settle: wait for FLoRA UI to stop changing ──────────────────────────────
async function waitForSettle(page: Page): Promise<void> {
  const maxMs = 12000;
  const minMs = 800;
  const stableMs = 700;
  const pollMs = 200;
  const start = Date.now();
  let lastSnapshot = "";
  let stableSince = Date.now();

  for (;;) {
    const snapshot = await page.evaluate((sel) => {
      const elements = [...document.querySelectorAll(sel)];
      return {
        count: elements.length,
        busy: !!document.querySelector("#flora-working-toast, [data-flora-tab-busy]"),
        content: JSON.stringify(elements.map((el) => [
          el.outerHTML, el.shadowRoot?.innerHTML, el.getBoundingClientRect().toJSON(),
        ])),
      };
    }, FLORA_SELECTOR);
    const elapsed = Date.now() - start;
    if (snapshot.content !== lastSnapshot || snapshot.busy) {
      lastSnapshot = snapshot.content;
      stableSince = Date.now();
    }
    const stable = Date.now() - stableSince >= stableMs;
    if (snapshot.count > 0 && !snapshot.busy && elapsed >= minMs && stable) break;
    if (elapsed >= maxMs) throw new Error("Extension UI did not appear and settle within 12 seconds");
    await new Promise((r) => setTimeout(r, pollMs));
  }
  // Final short settle so any last paint/layout lands before capture.
  await new Promise((r) => setTimeout(r, 300));
}

// ── Capture one fixture ─────────────────────────────────────────────────────
interface FixtureResult {
  name: string;
  status: "pass" | "fail" | "written";
  detail?: string;
  changed?: boolean;
  /** CI only: an existing fixture whose base capture failed. */
  baseFailed?: boolean;
}

async function captureFixture(
  browser: Browser,
  swTarget: Target,
  origin: string,
  fixture: Fixture,
): Promise<FixtureResult> {
  const page = await browser.newPage();
  try {
    await page.setViewport(VIEWPORT);
    await installPageInterception(page, fixture);

    // The content script defers all work until the tab is visible — make it the
    // foreground tab (the extension opens a walkthrough tab on install).
    await page.bringToFront();
    await reseedBeforeFixture(swTarget);

    if (process.env.VR_DEBUG) {
      page.on("requestfailed", (r) => console.log(`   reqfail ${r.url()} ${r.failure()?.errorText}`));
      page.on("pageerror", (e) => console.log(`   pageerror ${(e as Error).message}`));
    }
    const resp = await page.goto(fixture.pageUrl ?? `${origin}/${fixture.urlPath}`, { waitUntil: "load", timeout: 30000 });
    if (process.env.VR_DEBUG) console.log(`   goto ${fixture.urlPath}: status=${resp?.status()} ok=${resp?.ok()}`);
    // A fixture registered without its HTML serves a 404 page. Refuse any
    // non-OK response rather than blessing an error screen as a baseline,
    // which would turn a broken fixture permanently green.
    if (resp && !resp.ok()) {
      const why = resp.status() === 404 ? "fixture file missing" : "non-OK fixture response";
      return {
        name: fixture.name,
        status: "fail",
        detail: `${fixture.urlPath} returned ${resp.status()} — ${why}`,
      };
    }
    await page.bringToFront();
    // Determinism CSS injected as a plain string (no function serialization):
    // kills animations/transitions/carets and hides the transient scanning toast.
    await page.addStyleTag({ content: DETERMINISM_CSS });
    // All fonts fully loaded before capture — a late font swap re-rasterises
    // every glyph on the page.
    await page.evaluate(() => (document as Document).fonts.ready.then(() => undefined));
    await waitForSettle(page);
    if (fixture.openRecord) {
      await page.evaluate(() => {
        const main = document.querySelector("main");
        const record = document.querySelector<HTMLTemplateElement>("#record-page");
        if (!main || !record) throw new Error("OpenAlex record fixture is missing its template");
        history.pushState(null, "", "/works/W2142773608");
        main.replaceChildren(record.content.cloneNode(true));
        const doi = document.createElement("meta");
        doi.name = "citation_doi";
        doi.content = "10.5555/flora.article.0006";
        document.head.append(doi);
      });
      await waitForSettle(page);
    }
    if (fixture.expectedUi) {
      const found = await page.evaluate(selector => document.querySelectorAll(selector).length,
        fixture.expectedUi.selector);
      if (found !== fixture.expectedUi.count) throw new Error(
        `Expected ${fixture.expectedUi.count} ${fixture.expectedUi.selector} elements, found ${found}`);
    }
    if (fixture.iconSizes) {
      const wrong = await page.evaluate((sel) => {
        const out: string[] = [];
        for (const el of document.querySelectorAll(sel)) {
          for (const svg of el.querySelectorAll("svg")) {
            // A nested svg's client rect is its drawing's bounds, so its
            // used size is read from the computed style instead.
            const nested = svg.parentElement?.namespaceURI === svg.namespaceURI;
            const box = getComputedStyle(svg);
            const {width, height} = nested
              ? {width: parseFloat(box.width), height: parseFloat(box.height)}
              : svg.getBoundingClientRect();
            const want = [Number(svg.getAttribute("width")), Number(svg.getAttribute("height"))];
            if (Math.abs(width - want[0]) > 0.5 || Math.abs(height - want[1]) > 0.5) {
              out.push(`${Math.round(width)}x${Math.round(height)} instead of ${want.join("x")}`);
            }
          }
        }
        return out;
      }, FLORA_SELECTOR);
      if (wrong.length) throw new Error(`Page CSS resized ${wrong.length} FLoRA icon(s): ${wrong.slice(0, 3).join(", ")}`);
    }
    if (fixture.outage) {
      await page.waitForSelector(".flora-indicator-pill", {timeout: 12000});
      await page.click(".flora-indicator-pill");
      await page.waitForFunction(() => {
        const popover = [...document.querySelectorAll<HTMLElement>("[data-flora-popover]")]
          .find(el => getComputedStyle(el).display !== "none");
        return !!popover && ["data-flora-oa-row", "data-flora-pubpeer-row"].every(attr => {
          const row = (popover.shadowRoot ?? popover).querySelector(`[${attr}]`);
          const subtitle = row?.querySelector("[data-flora-row-sub]")?.textContent?.trim();
          // Capture both the base UI and the changed UI once their provider
          // results settle; requiring Retry here would reject older versions.
          return !!subtitle && !/^(?:Checking(?:…|\.\.\.)?|…|\.\.\.)$/.test(subtitle);
        });
      }, {timeout: 12000});
    }

    if (process.env.VR_DEBUG) {
      const dbg = await page.evaluate(() => ({
        title: document.title,
        textLen: document.body ? document.body.innerText.length : 0,
        scrollH: document.body ? document.body.scrollHeight : 0,
        flora: document.querySelectorAll(
          ".flora-indicator-pill, .flora-notice-pill, #flora-pubpeer-panel",
        ).length,
        vis: document.visibilityState,
      }));
      console.log(`   dbg ${fixture.name}: ${JSON.stringify(dbg)}`);
    }

    // `fullPage` on a dir="rtl" document captures from the wrong horizontal
    // origin: content comes out shifted right and clipped at the right edge,
    // even though nothing overflows the viewport. Capture the viewport
    // directly whenever the page already fits in it, which is every fixture
    // but `long-article-sticky`. Both dimensions must fit — a viewport
    // capture of a horizontally overflowing page clips the overflow away.
    const fitsViewport = await page.evaluate(
      ({ width, height }) =>
        document.documentElement.scrollWidth <= width &&
        document.documentElement.scrollHeight <= height,
      VIEWPORT,
    );
    const shot = await page.screenshot({ fullPage: !fitsViewport, type: "png" });
    const actual = PNG.sync.read(Buffer.from(shot));
    const baselinePath = path.join(BASELINE_DIR, `${fixture.name}.png`);

    if (UPDATE) {
      writeFileSync(path.join(STAGING_DIR, `${fixture.name}.png`), PNG.sync.write(actual));
      return { name: fixture.name, status: "written", detail: `${actual.width}x${actual.height}` };
    }

    mkdirSync(OUTPUT_DIR, { recursive: true });
    writeFileSync(path.join(OUTPUT_DIR, `${fixture.name}.actual.png`), PNG.sync.write(actual));

    if (!existsSync(baselinePath)) {
      if (BASE_ROOT) return { name: fixture.name, status: "fail", changed: true, ...describeMissingBase(fixture.name) };
      if (REVIEW) return { name: fixture.name, status: "fail", changed: true, detail: "No baseline yet" };
      return { name: fixture.name, status: "fail", detail: "no baseline (run test:visual:update)" };
    }

    writeFileSync(path.join(OUTPUT_DIR, `${fixture.name}.before.png`), readFileSync(baselinePath));
    const baseline = PNG.sync.read(readFileSync(baselinePath));
    if (baseline.width !== actual.width || baseline.height !== actual.height) {
      mkdirSync(OUTPUT_DIR, { recursive: true });
      return {
        name: fixture.name,
        status: "fail",
        detail: `size ${actual.width}x${actual.height} != baseline ${baseline.width}x${baseline.height}`,
        changed: true,
      };
    }

    const changed = !baseline.data.equals(actual.data);
    const { width, height } = baseline;
    const diff = new PNG({ width, height });
    const diffPixels = pixelmatch(baseline.data, actual.data, diff.data, width, height, {
      threshold: PIXEL_THRESHOLD,
    });
    if (changed) writeFileSync(path.join(OUTPUT_DIR, `${fixture.name}.diff.png`), PNG.sync.write(diff));
    if (diffPixels > MAX_DIFF_PIXELS) {
      return {
        name: fixture.name,
        status: "fail",
        detail: `${diffPixels} px differ (budget ${MAX_DIFF_PIXELS})`,
        changed: true,
      };
    }

    return { name: fixture.name, status: "pass", changed,
      detail: changed ? `Raw pixels changed; ${diffPixels} perceptual px differ (local budget ${MAX_DIFF_PIXELS})` : "0 px differ" };
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Explain why CI has no base image for a fixture. A fixture with a committed
 * baseline on the base branch rendered before, so its failure points at the
 * base build or the capture. A fixture without one is new in this PR.
 */
function describeMissingBase(name: string): Pick<FixtureResult, "detail" | "baseFailed"> {
  let reason = "unknown error";
  try {
    const base: FixtureResult[] = JSON.parse(readFileSync(BASE_RESULTS ?? "", "utf8"));
    reason = base.find((r) => r.name === name)?.detail ?? reason;
  } catch {
    // Base results unavailable; keep the generic reason.
  }
  return existsSync(path.join(BASE_ROOT!, "tests", "visual", "baselines", `${name}.png`))
    ? { baseFailed: true, detail: `No base image: the base capture failed on this existing fixture (${reason})` }
    : { detail: `New fixture: no baseline on the base branch; the base capture failed (${reason})` };
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  if (!existsSync(path.join(REPO_ROOT, "dist", "background.js"))) {
    throw new Error("dist/ missing — run `npm run build` before the visual tests");
  }

  // Fresh output dir each compare run.
  if (!UPDATE && existsSync(OUTPUT_DIR)) rmSync(OUTPUT_DIR, { recursive: true, force: true });

  const execPath = await ensureChrome();
  const server = await startServer([NEW_FIXTURES_DIR, REUSED_FIXTURES_DIR]);
  console.log(`Static server on ${server.origin}`);

  const browser = await puppeteer.launch({
    executablePath: execPath,
    // Chrome's current headless mode loads MV3 extensions, so no window opens.
    headless: true,
    args: [
      ...(process.env.CI ? ["--no-sandbox"] : []),
      `--disable-extensions-except=${REPO_ROOT}`,
      `--load-extension=${REPO_ROOT}`,
      "--force-color-profile=srgb",
      "--hide-scrollbars",
      "--disable-lcd-text",
      "--font-render-hinting=none",
      // One deterministic raster path. Without --disable-gpu, macOS Chrome
      // flaps between GPU and software rasterisation across page loads,
      // shifting anti-aliasing on every glyph (whole-page pixel drift).
      "--disable-gpu",
      "--disable-gpu-compositing",
      "--force-device-scale-factor=1",
      "--disable-font-subpixel-positioning",
      "--disable-partial-raster",
      "--disable-skia-runtime-opts",
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      "--no-first-run",
      "--no-default-browser-check",
    ],
  });

  const results: FixtureResult[] = [];
  try {
    const swTarget = await browser.waitForTarget((t) =>
      t.type() === "service_worker" && /^chrome-extension:\/\/[^/]+\/dist\/background\.js$/.test(t.url()), {
      timeout: 20000,
    });
    // Block worker-context external fetches FIRST, then seed storage.
    await attachWorkerFetchBlock(swTarget);
    // Target discovery can precede extension API initialization. An arbitrary
    // service worker (including Chrome's own workers) cannot seed our storage.
    const worker = await swTarget.worker();
    if (!worker) throw new Error(`Extension worker unavailable: ${swTarget.url()}`);
    const readyBy = Date.now() + 20000;
    while (!(await worker.evaluate(() =>
      typeof chrome !== "undefined" && !!chrome.runtime?.id &&
      typeof chrome.storage?.local?.set === "function"
    ))) {
      if (Date.now() >= readyBy) throw new Error(`Extension storage did not initialize: ${swTarget.url()}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    await seedStorage(swTarget);
    console.log("Service worker ready — storage seeded, external fetches blocked.");

    for (const fixture of FIXTURES) {
      let result: FixtureResult;
      try {
        result = await captureFixture(browser, swTarget, server.origin, fixture);
      } catch (err) {
        result = { name: fixture.name, status: "fail", detail: String(err) };
      }
      results.push(result);
      const icon = result.status === "pass" ? "✓" : result.status === "written" ? "◆" : "✗";
      console.log(`  ${icon} ${result.name}${result.detail ? ` — ${result.detail}` : ""}`);
    }
  } finally {
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }

  const failures = results.filter((r) => r.status === "fail");
  console.log("");
  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(path.join(OUTPUT_DIR, "results.json"), JSON.stringify(results, null, 2));
  if (UPDATE) {
    // A partial capture still needs at least one base image to compare with.
    if (failures.length === 0 || (PARTIAL && results.some((r) => r.status === "written"))) {
      const rendered = results.filter((r) => r.status === "written");
      const missing = rendered.filter((r) => !existsSync(path.join(STAGING_DIR, `${r.name}.png`)));
      if (missing.length > 0) {
        console.log(`FAILED: staged render missing for ${missing.map((r) => r.name).join(", ")}. Baselines left unchanged.`);
        process.exit(1);
      }
      mkdirSync(BASELINE_DIR, { recursive: true });
      const written: string[] = [];
      try {
        for (const r of rendered) {
          copyFileSync(path.join(STAGING_DIR, `${r.name}.png`), path.join(BASELINE_DIR, `${r.name}.png`));
          written.push(r.name);
        }
      } catch (err) {
        console.log(`FAILED: copying baselines stopped at ${written.length}/${rendered.length} — ${String(err)}`);
        console.log(`Baselines already replaced: ${written.join(", ") || "none"}. Re-run to finish.`);
        process.exit(1);
      }
      console.log(`Baselines written: ${rendered.length}.`);
      for (const f of failures) console.log(`  not captured: ${f.name}: ${f.detail}`);
      return;
    }
    console.log(`FAILED: ${failures.length}/${results.length} fixture(s) could not be captured. Baselines left unchanged.`);
    for (const f of failures) console.log(`  ✗ ${f.name}: ${f.detail}`);
    process.exit(1);
  }
  if (LOCAL_REPORT) {
    writeReport(OUTPUT_DIR);
    console.log(`Compared with the Ubuntu baselines from CI. Text renders differently on ${process.platform}, ` +
      `so pixel differences here are expected and do not fail the run.`);
    console.log(`Report: ${path.join(OUTPUT_DIR, "index.html")}`);
  }
  if (REVIEW && failures.every((r) => r.changed)) {
    console.log(`Visual review: ${results.filter(r => r.changed).length} changed fixture(s).`);
    return;
  }
  if (failures.length > 0) {
    console.log(`FAILED: ${failures.length}/${results.length} fixture(s) differ. See ${OUTPUT_DIR}/`);
    for (const f of failures) console.log(`  ✗ ${f.name}: ${f.detail}`);
    process.exit(1);
  }
  console.log(`PASSED: all ${results.length} fixtures match baselines.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
