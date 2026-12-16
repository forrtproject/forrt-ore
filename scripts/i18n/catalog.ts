/** Shared helpers for the i18n scripts: catalog file formats and extraction. */

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { JSDOM } from "jsdom";
import { parseMessage, styleIssues, translationIssues, type StyleRule } from "../../src/shared/i18n-format";

/** Project root; the scripts and tests run from there. */
export const ROOT = process.cwd();
if (!existsSync(join(ROOT, "manifest.json"))) throw new Error("Run the i18n scripts from the project root");
export const EN_FILE = join(ROOT, "src/locales/en.json");
export const localeFile = (lang: string): string => join(ROOT, `src/locales/${lang}.json`);
export const GLOSSARY_FILE = join(ROOT, "src/locales/glossary.json");
export const STYLE_FILE = join(ROOT, "src/locales/style.json");
export const AUTO_ACCEPT_FILE = join(ROOT, "src/locales/auto-accept.json");
export const US_SPELLING_FILE = join(ROOT, "src/locales/en-US-spelling.json");

/** US English catalog: only the messages whose British spelling changes. */
export function usEnglishCatalog(en: SourceCatalog, spelling: Record<string, string>): Record<string, string> {
  const words = Object.keys(spelling).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`\\b(${words.join("|")})`, "gi");
  const out: Record<string, string> = {};
  for (const [id, src] of Object.entries(en)) {
    const us = src.message.replace(pattern, (uk) => {
      const word = spelling[uk.toLowerCase()];
      return uk[0] === uk[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word;
    });
    if (us !== src.message && !translationIssues(src.message, us, "en-US").length) out[id] = us;
  }
  return out;
}

export interface LanguageStyle {
  name: string;
  nativeName: string;
  rules: string[];
  /** Approved translations of a few English messages, by message id. */
  examples: Record<string, string>;
  avoid?: StyleRule[];
}

export function styleWarnings(tr: TranslationCatalog, style: LanguageStyle | undefined): string[] {
  return Object.entries(tr).flatMap(([id, e]) => styleIssues(e.message, style?.avoid).map((w) => `${id}: ${w}`));
}

/** One English message as extracted from the code. */
export interface SourceEntry {
  message: string;
  /** Translator notes from `// i18n:` comments. */
  context?: string;
  /** Files that use the message (no line numbers, so unrelated edits don't churn en.json). */
  where: string[];
  /** Message is inserted as HTML; translations must keep the same tags. */
  html?: boolean;
}

/** One translated message. */
export interface TranslationEntry {
  message: string;
  /** The English message this translation was made from; differs from en.json when stale. */
  source: string;
  status: "machine" | "auto" | "reviewed";
  /** Engine id for machine translations, reviewer name for reviewed ones. */
  by?: string;
  /** Note from the translator or reviewer. */
  note?: string;
  /** How much human attention the translation needs: 1 quick check, 2 read it, 3 review carefully. */
  review?: 1 | 2 | 3;
  /** Why it got that level (levels 2 and 3). */
  reviewReason?: string;
}

export type SourceCatalog = Record<string, SourceEntry>;

/**
 * Messages under `debug.` (the debug-mode progress panel, testing-build
 * banners) stay English, like debug logs: only maintainers and bug reporters
 * see them, so they are not translated or reviewed.
 */
export const isEnglishOnly = (id: string): boolean => id.startsWith("debug.");

/** The source catalog without English-only messages. */
export function forTranslation(en: SourceCatalog): SourceCatalog {
  return Object.fromEntries(Object.entries(en).filter(([id]) => !isEnglishOnly(id)));
}
export type TranslationCatalog = Record<string, TranslationEntry>;

export function readJson<T>(file: string, fallback: T): T {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf-8")) as T) : fallback;
}

export function writeSortedJson(file: string, data: Record<string, unknown>): void {
  const sorted = Object.fromEntries(Object.keys(data).sort().map((k) => [k, data[k]]));
  writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
}

export function applyAutoAccept(en: SourceCatalog, tr: TranslationCatalog, labels: Record<string, string>): number {
  let accepted = 0;
  for (const [id, entry] of Object.entries(tr)) {
    if (entry.status === "reviewed") continue;
    const eligible = en[id] != null && labels[id] === en[id].message && entry.source === en[id].message && entry.review === 1 && !entry.note;
    entry.status = eligible ? "auto" : "machine";
    if (eligible) accepted++;
  }
  return accepted;
}

/** Translations that still match the current English, flattened for shipping. */
export function shippableCatalog(en: SourceCatalog, tr: TranslationCatalog): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, entry] of Object.entries(tr)) {
    if (en[id] && entry.source === en[id].message) out[id] = entry.message;
  }
  return out;
}

function walk(dir: string, ext: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, ext, out);
    else if (p.endsWith(ext) && !p.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

const normaliseSpace = (s: string): string => s.replace(/\s+/g, " ").trim();

export interface ExtractResult {
  catalog: SourceCatalog;
  errors: string[];
}

export function extract(): ExtractResult {
  const catalog: SourceCatalog = {};
  const errors: string[] = [];

  const add = (id: string, message: string, where: string, extra: { context?: string; html?: boolean }): void => {
    try {
      parseMessage(message);
    } catch (err) {
      errors.push(`${where}: ${(err as Error).message}`);
    }
    if (!/^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)+$/.test(id)) errors.push(`${where}: id ${JSON.stringify(id)} should look like area.name`);
    const prev = catalog[id];
    if (prev) {
      if (prev.message !== message) errors.push(`${where}: id ${id} reused with a different message (also at ${prev.where[0]})`);
      const file = where.replace(/:\d+$/, "");
      if (!prev.where.includes(file)) prev.where.push(file);
      if (extra.context && !prev.context?.includes(extra.context)) prev.context = prev.context ? `${prev.context} ${extra.context}` : extra.context;
      if (extra.html) prev.html = true;
      return;
    }
    catalog[id] = { message, where: [where.replace(/:\d+$/, "")], ...(extra.context ? { context: extra.context } : {}), ...(extra.html ? { html: true } : {}) };
  };

  for (const file of walk(join(ROOT, "src"), ".ts")) {
    const rel = relative(ROOT, file);
    if (rel === "src/shared/i18n.ts") continue;
    const text = readFileSync(file, "utf-8");
    if (!/\bt(Html)?\(/.test(text)) continue;
    const lines = text.split("\n");
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
    const visit = (node: ts.Node, inFunction: boolean): void => {
      // Instance property initializers run per construction; static ones and
      // static blocks run while the module loads, before initI18n().
      const fnLike =
        ts.isFunctionLike(node) ||
        (ts.isPropertyDeclaration(node) && !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword));
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === "t" || node.expression.text === "tHtml")) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart()).line;
        const where = `${rel}:${line + 1}`;
        const [idArg, msgArg] = node.arguments;
        const literal = (a: ts.Expression | undefined): string | null =>
          a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) ? a.text : null;
        const id = literal(idArg);
        const message = literal(msgArg);
        if (id == null || message == null) {
          errors.push(`${where}: ${node.expression.text}() needs a literal id and English message`);
        } else {
          if (!inFunction) errors.push(`${where}: ${id} is translated at module scope, before initI18n() runs`);
          const notes: string[] = [];
          for (let i = line - 1; i >= 0 && /^\s*\/\//.test(lines[i]); i--) {
            const m = /^\s*\/\/\s*i18n:\s*(.*)$/.exec(lines[i]);
            if (m) notes.unshift(m[1].trim());
          }
          add(id, message, where, { context: notes.join(" ") || undefined, html: node.expression.text === "tHtml" || undefined });
        }
      }
      ts.forEachChild(node, (child) => visit(child, inFunction || fnLike));
    };
    visit(sf, false);
  }

  for (const file of walk(join(ROOT, "src"), ".html")) {
    const rel = relative(ROOT, file);
    const text = readFileSync(file, "utf-8");
    const doc = new JSDOM(text).window.document;
    const lineOf = (needle: string): number => text.slice(0, Math.max(0, text.indexOf(needle))).split("\n").length;
    for (const el of doc.querySelectorAll<HTMLElement>("[data-i18n]")) {
      const id = el.dataset.i18n!;
      const html = normaliseSpace(el.innerHTML);
      add(id, html, `${rel}:${lineOf(`data-i18n="${id}"`)}`, { html: /</.test(html) || undefined, context: el.dataset.i18nNote });
    }
    for (const el of doc.querySelectorAll<HTMLElement>("[data-i18n-attr]")) {
      for (const pair of el.dataset.i18nAttr!.split(";")) {
        const [attr, id] = pair.split(":").map((s) => s.trim());
        if (!attr || !id) continue;
        const value = el.getAttribute(attr);
        const where = `${rel}:${lineOf(id)}`;
        if (value == null) errors.push(`${where}: ${id} names attribute ${attr}, which the element lacks`);
        else add(id, normaliseSpace(value), where, { context: `The ${attr} attribute.` });
      }
    }
  }

  return { catalog, errors };
}

export function writeIfChanged(file: string, data: Record<string, unknown>): boolean {
  const before = existsSync(file) ? readFileSync(file, "utf-8") : "";
  writeSortedJson(file, data);
  return before !== readFileSync(file, "utf-8");
}

/** Problems that make a translation unusable or unsafe to ship. */
export function translationProblems(en: SourceCatalog, tr: TranslationCatalog, locale: string): string[] {
  const problems: string[] = [];
  for (const [id, entry] of Object.entries(tr)) {
    const src = en[id];
    if (!src) continue;
    for (const issue of translationIssues(src.message, entry.message, locale)) problems.push(`${id}: ${issue}`);
  }
  return problems;
}
