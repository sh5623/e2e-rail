---
name: init
description: Use when a repository with Playwright E2E tests does not use e2e-rail yet (no e2e-rail.config.mjs, or `e2e-rail` is missing), or when its config needs review after adding an app, a route table, a monorepo package or a new tsconfig. Installs the CLI, writes the config, checks how well specs map to source with `map --check`, and reports what keeps selections wide. Do NOT load for: deciding a change's scope (select), running and reporting tests (gate), speed, workers or sharding (measure), shadow pairing or promotion (shadow).
---

# e2e-rail:init — install, configure, check the mapping

From the repository root. The CLI: `e2e-rail` (Claude Code puts the plugin's copy on PATH; it runs the copy the repository pins in
`node_modules` when there is one). Not on PATH (Codex, CI): `pnpm exec e2e-rail`, or `npx e2e-rail` in npm and yarn
repositories.

## 1. Pick the mode, check the CLI
- **Personal** — one person runs it and nothing in the repository changes: the CLI is the plugin's `e2e-rail` on PATH,
  the config and the ledger live in `~/.e2e-rail/<repo>/` (`E2E_RAIL_HOME` moves it; `<repo>` is the main worktree's
  directory name and a hash of the repository's git directory, so every linked worktree finds the same config and gets
  a ledger of its own, and a same-named repository elsewhere does not share it). Take it unless the
  human says the team or CI runs e2e-rail.
- **Project** — the team and CI run one pinned version: a devDependency, the config at the repository root, the ledger
  in `.e2e-rail/`. Only after the human's yes: it edits `package.json` and the lockfile.

```sh
e2e-rail --version
```
A version (`0.4.6`) → installed. Not found and the repository pins it: `pnpm exec e2e-rail --version`. For project
mode, ask the human first; on a yes:
```sh
pnpm add -D github:sh5623/e2e-rail#v0.4.6
```
It needs Node ≥ 20 and borrows the repo's own `@playwright/test` 1.56 or newer and `typescript`; an older
Playwright is refused (`@playwright/test 1.56.0 or newer is required (found <x>)`): ask the human to upgrade it.
TypeScript 7 exports no compiler API. When a command says `no TypeScript with the compiler API found`, ask the human,
then `pnpm add -D @typescript/typescript6` in the app (`tsc` stays 7) and run `init --force` if init had already written
the config with a `tsconfig not checked` note. Personal mode falls back to the plugin's own TypeScript.

## 2. Write the config
```sh
e2e-rail init --personal   # personal mode
e2e-rail init              # project mode
```
Both find every `playwright.config.*` below the root and write `e2e-rail.config.mjs` for the first one; the others are
listed in a comment at the end of the file (add the ones that are apps to `apps[]`). They pick the tsconfig that holds
`compilerOptions.paths` (a solution-style `tsconfig.json` with only `references` is replaced by the referenced config
that has `paths`) and keep only the `adapter.routeFiles` globs that match a file. Quote their notes (lines about
`tsconfig.json is solution-style …`, `tsconfig not checked: …` or `adapter.routeFiles: …`) in your report.
- `--personal` writes `~/.e2e-rail/<repo>/e2e-rail.config.mjs` without a `ledger` line (the ledger stays there too),
  appends `test-results/`, `playwright-report/` and `blob-report/` to the repository's own `.git/info/exclude` where git
  does not ignore them yet (never committed), and edits nothing in the work tree. A project config at the root wins
  over a personal one, so it refuses while one exists (`a project config at … wins over a personal one`).
- Project mode writes the config at the root and appends `.e2e-rail/`, `test-results/`, `playwright-report/` and
  `blob-report/` to `.gitignore` where git does not ignore them yet. It then prints three `package.json` scripts;
  `e2e:select` takes its base from the ledger (`--base last-green`), and when the app's config declares `run.preview`,
  the `e2e:run` and `e2e:verify` scripts carry `--mode preview` (verify only matches runs of its own mode).

An existing config is left alone (`… exists; left unchanged`). `--force` overwrites it: only when a human asks.

## 3. Review the config with a human
- `adapter.routeFiles` — the files that hold the route tables. Narrowing needs them with either adapter: without them
  a page change climbs through the router up to the app entry and the app runs in full. The `manual` adapter also
  takes `adapter.map = { '<route>': ['src/…'] }`.
- `adapter.basePath` — the prefix the router puts in front of every route (for example `/app`).
- `tsconfig` — the config whose `paths` resolve your import aliases. `main` — the app entry, when it is not
  `src/main.*` or `src/index.*`.
- `tiers.full` — shell code whose change must run the whole app: router, layout, stores, auth, API client, styles.
- `run.preview` (`build`, `dist`) and `run.modeEnv` — what the repo's preview E2E needs. e2e-rail injects no env.
- `alwaysRun` — smoke spec slugs that ride along with every selection.

## 4. Check the mapping
```sh
e2e-rail map --check
```
Per app, read:
- `app <name>: <n> specs indexed · <m> route entries · adapter unresolved <k>` and its `! …` lines — fix
  `adapter.routeFiles` until `adapter unresolved 0`.
- `graph: <files> files · missing <x> · opaque <y> · main <entry>` — `missing` above 0 means imports that do not
  resolve (fix `tsconfig`/`paths`); while it is, every src change runs the app in full. `main none` → set `main`.
- `warning: <n> tests outside specDir — set specDir to Playwright rootDir …` and its `outside:` lines — those test
  files are indexed `unmapped` (they run on every src change) and never read: point `specDir` at that rootDir.
- `verdict: narrowing possible (…)` or `verdict: every src change will run full: <why>` — fix what it names.
- `unmapped: <u>/<n> (<p>%) — these run on every src change`, then the list.

Why one spec maps as it does: `e2e-rail map --app <app> --explain e2e/<spec>.spec.ts` prints its routes,
apis, imports, supports, projects and `unmapped`. A spec is unmapped when its own `goto` calls cannot be read as a
literal route (a call result, a helper parameter, a `let`, a bare `goto(…)` helper) or it has none, or when it or a
helper it imports has an import inside the app that does not resolve. Loop variables over literal arrays, scoped consts
and both sides of `?:` / `??` are read (README «Spec index»), so a data-driven test needs no unrolling — unless the
array or an element is handed to code the index cannot follow (then it stays unmapped, by design).
`map --check` also prints `builtins:` — `intact`, or the first place in the e2e tree that could change JavaScript's
builtins; then loops over literal arrays are not read and every data-driven spec is unmapped, so report that line and
the file it names. `global changed:` lines (a builtin like `Number` handed out, a global written) only stop trusting
that global's read-only calls and `expect`.

## 5. Report
```
e2e-rail init — <app>
mode:     personal (config and ledger in ~/.e2e-rail/<repo>/) | project (pinned, config at the root)
config:   <the config path> (apps: <names>) · notes: <init's notes> | none
map:      <n> specs · <m> route entries · adapter unresolved <k> · graph missing <x>
verdict:  <the verdict line, verbatim>
unmapped: <u>/<n> (<p>%) — top 5: <spec — why it cannot be mapped>
proposal: <per top unmapped spec: the literal route constant to goto, e.g. ROUTES.orders = '/app/orders'>
scripts:  project mode: <the three package.json scripts init suggested (run and verify with `--mode preview` when the
          app declares run.preview)> — add them? | personal mode: none
next:     gate the full suite with `run --full`; trust starts as shadow (e2e-rail:shadow)
```
Project mode: ask before adding the suggested `package.json` scripts; never edit `package.json` without a yes. Do not
commit the config for the human: the repo's git rules decide that. Personal mode: report where the config and the
ledger are (`personal mode: nothing in … was edited; the ledger is …`).
