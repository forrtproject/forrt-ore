# AGENTS.md

Rules for AI coding agents (and humans) working on **FORRT ORE**, the Open Research Extension. Read this file before you change anything. If something here conflicts with what you assume, this file wins. If you cannot verify a fact from the repo, say so: do not guess.

For architecture and site-adapter conventions, see [README.md](README.md#development). For the contributor workflow, see [CONTRIBUTING.md](CONTRIBUTING.md).

---

## 1. Ground truth: check, don't hallucinate

- Do not invent npm scripts, files, APIs, settings keys, or translation ids. Look them up in `package.json`, `src/`, and `tests/` first.
- Do not assume an API exists in every browser. Check MDN compatibility tables for Chrome, Edge, and Firefox before using it.
- Edit source under `src/`. Never hand-edit generated output in `dist/` or `build/`.
- `src/retractions.json` and `src/registered-reports.json` are refreshed by bots. Do not edit them by hand.
- If you are unsure about the right behaviour, stop and ask the user rather than picking one.

## 2. Supported browsers

Every feature must work in all of these:

| Browser | Minimum version | Where it's set |
| --- | --- | --- |
| Chrome | 116 | `minimum_chrome_version` in `manifest.json` |
| Microsoft Edge | 116 (Chromium) | same build as Chrome |
| Firefox (desktop) | 140 | `FIREFOX_MIN_VERSION` in `scripts/firefox-manifest.ts` |
| Firefox for Android | 142 | `FIREFOX_ANDROID_MIN_VERSION` in `scripts/firefox-manifest.ts` |

Things to keep in mind:

- The extension is Manifest V3. Chrome runs `src/background/service-worker.ts` as a service worker; Firefox runs the same file as a background script (`scripts/firefox-manifest.ts` rewrites the manifest). Code there must work in both: no DOM in the background, and no state that is lost when the Chrome worker is suspended.
- Do not use a `chrome.*` API, manifest key, or permission without confirming Firefox supports it. New permissions or host permissions need a privacy explanation in the PR.
- Layouts must work on a small Firefox for Android screen as well as on desktop.
- Test in every browser before opening a PR:
  - Chrome or Edge: `npm run build`, then **Load unpacked** at the repo root from `chrome://extensions` or `edge://extensions`.
  - Firefox: `npm run build:firefox`, then **Load Temporary Add-on** at `build/firefox/manifest.json` from `about:debugging#/runtime/this-firefox`.

## 3. Translations

The UI is translated into 23 locales: `en` (UK, the source), `en-US`, `de`, `fr`, `es`, `pt-BR`, `pt-PT`, `ro`, `hu`, `ar`, `ko`, `zh-CN`, `pl`, `nl`, `cs`, `sk`, `ru`, `fi`, `sv`, `nb`, `it`, `ja`, `tr`.

> The translation system (`src/shared/i18n.ts`, `src/locales/`, `scripts/i18n/`) is being merged from the `staging/i18n-german` branch. If those files are not on your branch yet, check with the user before adding user-facing text, so it does not need reworking later.

Every user-facing string, new or changed, must go through translation:

- Wrap it in `t("area.key", "English default")`. The id and the English text must be string literals.
- One `t()` call per complete sentence or label. Never join translated fragments, because word order differs between languages. Use ICU placeholders and plurals instead: `t("refs.more", "Show {count} more {count, plural, one {reference} other {references}}", { count })`.
- Never call `t()` at module scope; it would run before `initI18n()`.
- A `// i18n:` comment directly above a call is shown to translators. Use it when the meaning is ambiguous.
- Then run `npm run i18n -- extract`, `npm run i18n -- lint` and `npm run i18n -- check`, and make sure every locale file in `src/locales/` has the new keys.
- Respect `src/locales/glossary.json` and `src/locales/style.json` (terms such as Registered Report, PubPeer, and FORRT stay consistent).
- Arabic (`ar`) is right-to-left. Use logical CSS properties (`margin-inline-start`, not `margin-left`) and check the layout with `uiDirection()` set to `rtl`.
- Format dates, numbers, and lists with `Intl` and `intlLocale()`, never by hand.
- Allow for longer text: German and Finnish labels can be 30–40% longer than English. Never use a fixed width that cuts them off.

## 4. Colour scheme: do not change it

The FORRT palette is fixed. Do not add new colours, change these values, or bring in a framework theme. Use the CSS variables in `src/popup/popup.css`, `src/options/styles.css`, and `src/walkthrough/walkthrough.css` rather than raw hex values.

| Token | Value | Use |
| --- | --- | --- |
| `--primary` | `#853953` | brand maroon, primary actions, focus outlines |
| `--primary-dark` | `#612D53` | hover/pressed states |
| `--primary-light` | `#a04d6b` | accents |
| `--primary-faint` | `#f9f0f4` | tinted backgrounds |
| `--success-border` | `#d4a5b8` | tinted borders |
| `--neutral` / `--text` | `#2C2C2C` | body text, dark header |
| `--text-secondary` | `#4a4a4a` | secondary text |
| `--text-muted` | `#57606a` (popup), `#888` (options, walkthrough) | muted text |
| `--warning` | `#ea580c` | warnings |
| `--warning-faint` | `#fff7ed` | warning backgrounds |
| `--surface` | `#F3F4F4` | panels |
| `--surface-alt` | `#e8e9e9` | alternate panels |
| `--border` | `#d0d1d1` | borders |
| `--border-light` | `#e0e1e1` | subtle borders |
| `--white` | `#fff` | backgrounds |
| `--error` | `#b42318` | errors and retractions |
| `--error-bg` | `#fef0ee` | error backgrounds |

Fonts: `--font-display` is `"Domine", Georgia, serif` and `--font-body` is `"Source Sans 3", "Segoe UI", sans-serif`.

If a design truly needs a colour that is not listed, stop and ask the user. Do not pick one yourself. Text must meet WCAG AA contrast against its background.

## 5. Code comments

Write no comments that restate what the code does. Add a comment only for:

- an edge case,
- a non-obvious constraint (browser quirks, publisher DOM oddities, API limits), or
- something a future reader must keep in mind.

When a comment is needed, keep it to one line. No file headers, essays, or commented-out code. Prefer a clear name or a test over a comment. This applies to test files too. Before you finish, grep your diff for `//` and `/*` and delete anything that doesn't meet this bar.

## 6. Performance: aim for O(1)

Content scripts run on every page the user visits, so cost matters.

- Make hot paths (per DOI, per DOM mutation, per search result) as close to O(1) as you can: use `Map` and `Set` lookups, cache results (`src/shared/cache.ts`), and index once instead of scanning repeatedly.
- No nested loops over DOM nodes or reference lists. No `Array.includes` / `find` inside a loop when a `Set` or `Map` would do.
- Do not re-query or re-scan the whole document on every mutation. Handle only the nodes that changed.
- Group network requests into batches and remove duplicates (see `src/shared/shared-request.ts` and `src/shared/request-gate.ts`).
- If O(1) is not possible, use the lowest complexity you can and state it in the PR description.

## 7. Testing

Nothing is done until it is tested. Before you report a task as finished, run the same checks as CI:

```bash
npm run typecheck
node --test tests/visual/publisher.test.cjs
npm test
npm run build
npm run build:firefox
```

- Add or update a focused unit test in `tests/unit/` for every behaviour change. Mock provider responses; do not call live APIs in ordinary tests.
- For changes to publisher placement or search-result UI, add an HTML fixture under `tests/fixtures/` and run `npm run test:visual` (see [tests/visual/README.md](tests/visual/README.md)).
- When translations are involved, also run `npm run i18n -- check`.
- Report real results. If a check fails or you could not run it, say so with the output.
- **Always end your report by reminding the user to test the change by hand in Chrome, Edge, and Firefox**, in at least one non-English locale and in Arabic (RTL) if UI changed.

## 8. Branches: never commit to `main`

- Never commit or push directly to `main`. All work goes through a pull request into `main`.
- Do not commit, push, or tag unless the user explicitly asks you to.
- Create a branch with a meaningful name before you change anything:

  ```bash
  git switch main
  git pull
  git switch -c <type>/<short-description>
  ```

  | Prefix | For | Example |
  | --- | --- | --- |
  | `feat/` | new features | `feat/pubpeer-comment-count` |
  | `fix/` | bug fixes (add the issue number if there is one) | `fix/pill-svg-sizing-317` |
  | `i18n/` | translation work | `i18n/add-japanese-glossary` |
  | `refactor/` | internal changes with no behaviour change | `refactor/doi-extractor-sets` |
  | `test/` | tests only | `test/scopus-fixture` |
  | `docs/` | documentation only | `docs/firefox-install-steps` |
  | `chore/` | tooling, dependencies, CI | `chore/bump-esbuild` |

  Use lowercase and hyphens, and describe the change. Names like `test-branch`, `fixes`, or `my-work` are not acceptable.
- Commit messages: short imperative sentence describing the user-visible effect, e.g. `Keep the title pill on the paper a page currently shows`.

## 9. Deploying (release tags)

A release is made by pushing a version tag on `main`. The [Release workflow](.github/workflows/release.yml) then runs typecheck and tests, builds the Chrome and Firefox zips, signs the Firefox add-on, and publishes the GitHub release.

Rules the workflow enforces:

- The tagged commit must already be on `main` (merged through a PR).
- The tag must be `v` + the exact `version` in `manifest.json`. If `manifest.json` says `1.0.6`, the tag is `v1.0.6`. A mismatch fails the release.
- `testing-v<version>` tags release to the testing channel instead, and must be on the `testing` branch.

### How to create a release tag

1. Bump `version` in `manifest.json` on a branch, open a PR, and merge it into `main`.
2. Update your local `main` and confirm the version:

   ```bash
   git switch main
   git pull origin main
   node -p "require('./manifest.json').version"
   git tag --sort=-creatordate | head -5
   ```

   The version printed must be newer than the latest existing tag.
3. Create an annotated tag on the latest `main` commit and push it:

   ```bash
   git tag -a v1.0.6 -m "Release v1.0.6"
   git push origin v1.0.6
   ```

4. Watch the **Release** run in the repository's **Actions** tab (or `gh run watch`). When it succeeds, the release appears under **Releases** with `flora-extension-chromium.zip`, `flora-extension-firefox.zip`, `flora-extension-firefox.xpi`, and `updates.json`.

If you tagged the wrong commit and the release has **not** been published yet, delete the tag and try again:

```bash
git tag -d v1.0.6
git push origin :refs/tags/v1.0.6
```

Agents: creating and pushing a tag publishes a release to users. Never do it unless the user explicitly asks, and confirm the version and commit with them first.
