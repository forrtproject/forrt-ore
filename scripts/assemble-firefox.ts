import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toFirefoxManifest, type FirefoxChannel } from "./firefox-manifest";
import { stampTestingManifest } from "./stamp-testing-manifest";

const outDir = "build/firefox";
const channel: FirefoxChannel = process.argv.includes("--testing") ? "testing" : process.argv.includes("--listed") ? "listed" : "stable";
rmSync(outDir, { recursive: true, force: true });
cpSync("dist", join(outDir, "dist"), { recursive: true });
const manifest = JSON.parse(readFileSync("manifest.json", "utf-8"));
const firefoxManifest = toFirefoxManifest(channel === "testing" ? stampTestingManifest(manifest) : manifest, channel);
writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(firefoxManifest, null, 2)}\n`);
console.log(`Firefox ${channel} build in ${outDir}: load ${join(outDir, "manifest.json")} from about:debugging`);
