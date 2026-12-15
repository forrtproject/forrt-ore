import * as esbuild from "esbuild";
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "fs";
import { jsPdfOfflineOnly } from "./scripts/jspdf-offline-only";

const isWatch = process.argv.includes("--watch");

const sharedOptions: esbuild.BuildOptions = {
  bundle: true,
  minify: !isWatch,
  sourcemap: isWatch ? "inline" : false,
  target: ["chrome116", "firefox140"],
  logLevel: "info",
  loader: { ".css": "text" },
  // Testing builds store every log line and show a testing banner; release builds store only warnings and errors.
  define: { __ORE_TESTING_BUILD__: JSON.stringify(!process.argv.includes("--release")) },
  plugins: [jsPdfOfflineOnly],
};

const configs: esbuild.BuildOptions[] = [
  {
    ...sharedOptions,
    entryPoints: ["src/content-docs/index.ts"],
    outfile: "dist/content-docs.js",
  },
  {
    ...sharedOptions,
    entryPoints: ["src/content-excel/index.ts"],
    outfile: "dist/content-excel.js",
  },
  {
    ...sharedOptions,
    entryPoints: ["src/content-general/index.ts"],
    outfile: "dist/content-general.js",
  },
  {
    ...sharedOptions,
    entryPoints: ["src/content-search/index.ts"],
    outfile: "dist/content-search.js",
  },
  {
    ...sharedOptions,
    entryPoints: ["src/content-forrt/index.ts"],
    outfile: "dist/content-forrt.js",
  },
  {
    ...sharedOptions,
    entryPoints: ["src/content-github/index.ts"],
    outfile: "dist/content-github.js",
  },
  {
    ...sharedOptions,
    entryPoints: ["src/background/service-worker.ts"],
    outfile: "dist/background.js",
    // jsPDF loads these only for .html() and SVG drawing, which the report PDF never calls.
    external: ["html2canvas", "canvg", "dompurify", "core-js", "core-js/*"],
  },
  {
    ...sharedOptions,
    entryPoints: ["src/options/options.ts"],
    outfile: "dist/options.js",
  },
  {
    ...sharedOptions,
    entryPoints: ["src/popup/popup.ts"],
    outfile: "dist/popup.js",
  },
  {
    ...sharedOptions,
    entryPoints: ["src/walkthrough/walkthrough.ts"],
    outfile: "dist/walkthrough.js",
  },
  // Ships with the docs site, not the extension: it renders a shared Meta
  // Report from the link's fragment for readers who don't have ORE installed.
  {
    ...sharedOptions,
    entryPoints: ["src/report-page/index.ts"],
    outfile: "docs/report.js",
  },
  {
    ...sharedOptions,
    entryPoints: ["src/demo/index.ts"],
    outfile: "docs/demo.js",
    define: { __ORE_TESTING_BUILD__: "false" },
  },
];

function copyStaticAssets() {
  rmSync("dist", { recursive: true, force: true });
  mkdirSync("dist", { recursive: true });
  copyFileSync("src/options/index.html", "dist/options.html");
  copyFileSync("src/options/styles.css", "dist/styles.css");
  copyFileSync("src/popup/popup.html", "dist/popup.html");
  copyFileSync("src/popup/popup.css", "dist/popup.css");
  copyFileSync("src/walkthrough/index.html", "dist/walkthrough.html");
  copyFileSync("src/walkthrough/walkthrough.css", "dist/walkthrough.css");
  copyFileSync("assets/forrt-logo.svg", "dist/forrt-logo.svg");
  mkdirSync("dist/icons", { recursive: true });
  for (const f of readdirSync("assets/icons")) copyFileSync(`assets/icons/${f}`, `dist/icons/${f}`);
  copyFileSync("assets/fonts/fonts.css", "dist/fonts.css");
  mkdirSync("dist/fonts", { recursive: true });
  for (const font of readdirSync("assets/fonts").filter((f) => f.endsWith(".woff2"))) {
    copyFileSync(`assets/fonts/${font}`, `dist/fonts/${font}`);
  }
  // The service worker fetches this at runtime as the retraction fallback, so
  // it ships as a static asset instead of being bundled into any script.
  copyFileSync("src/retractions.json", "dist/retractions.json");
  copyFileSync("src/registered-reports.json", "dist/registered-reports.json");
}

async function build() {
  copyStaticAssets();
  if (isWatch) {
    const contexts = await Promise.all(
      configs.map((config) => esbuild.context(config))
    );
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log("Watching for changes...");
  } else {
    await Promise.all(configs.map((config) => esbuild.build(config)));
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
