# Changelog

## 0.4.6 — 2026-12-20

### Fixed

- The config template showed the `manual` adapter's `map` the wrong way round (`{ 'src/pages/Home.tsx': ['/'] }`). The
  adapter reads route → files, as the README and the init skill say: `{ '/': ['src/pages/Home.tsx'] }`. A test now
  runs the template's example through the adapter.

### Upgrading

- If your `adapter.map` is keyed by file, swap it to `{ '<route>': ['src/…'] }`. Such a map never skipped a spec: no page
  matched an entry, so every source change ran the app in full. `map --check` shows whether narrowing is possible.

## 0.4.5 — 2026-12-20

### Fixed

- **A repository on TypeScript 7 works.** TypeScript 7's main entry exports only its version, so e2e-rail borrowed a
  compiler without an API and `init` died with `Cannot read properties of undefined (reading 'readFile')`. A
  `typescript` without the compiler API is now skipped, and `@typescript/typescript6` is looked up next to it in the
  app, the working directory and e2e-rail's own install.
- When no usable compiler is found, the error names the package to add, and `init` says that it could not check the
  tsconfig instead of silently writing `tsconfig.json`.

### Upgrading

- Project mode on TypeScript 7: `pnpm add -D @typescript/typescript6` in the app. Its command is `tsc6`, so `tsc`
  stays 7. Personal mode and repositories on TypeScript 5 or 6 need no change. e2e-rail still has no runtime
  dependency.

## 0.4.4 — 2026-11-27

### Changed

- The React Router adapter follows a covered route table through a local or directly imported wrapper in
  `children` or a route-list spread. It recognizes identity returns, empty-list gates and one-to-one maps
  that preserve route matching fields.
- Each mount keeps the original page dependency when a wrapper converts `lazy` into an `element` or
  `Component`. Changes to a conditional replacement or guard select the wrapped routes. A dependency
  shared with the application shell can still require a full run.
- `map --check` reports path rewrites, filters and other transforms the adapter cannot prove safe as
  unresolved. List the input route tables in `adapter.routeFiles` to enable wrapper recognition.

## 0.4.3 — 2026-11-03

### Changed

- **The spec index reads data-driven tests and scoped constants, and only literals nothing can change.** A `goto` /
  `route()` argument is resolved by lexical scope: a `const` in a `describe` or test body, a `for (const … of [ … ])`
  variable (each element, destructuring included), numeric indexes, `+`, both sides of `?:`, `??` and `||`. An object
  or array literal is read only while every reference to the name holding it is followed and none can change it
  (const aliases, for-of variables, never-reassigned helpers declared in the e2e tree and the callbacks of
  `some`/`every`/`find`/`findIndex`/`forEach` are followed; any other call, a write, a return, another literal, a tag,
  `instanceof` or another method taints it). Only plain-data object literals are read (no method, accessor, function
  value, computed key, spread, `__proto__`, `toString`/`valueOf`/`toJSON`/`then`).
- **Exported constants are checked against every module one worker loads**: the spec and support dirs, the Playwright
  config and every project file they import at run time, transitively (one worker runs many spec files with the same
  support modules). Project files outside those dirs are recorded as `treeExtra` and their content is part of the cache
  key. Exports of a module taken whole (namespace, default, `require`, `import()`, re-export) are never read.
- **Builtin integrity is an allow-list over syntax.** Loops and array patterns run the array iterator, array methods
  and coercions run builtins, so they are trusted only while no module of that tree can change them: no name that
  reaches a prototype or runs code (`prototype`, `__proto__`, `constructor`, `getPrototypeOf`,
  `getOwnPropertyDescriptor(s)`, `__lookupGetter__`/`__lookupSetter__`, `eval`, `Function`) in any spelling, no key the
  index cannot work out read from a global builtin or written through, no write to the global object, `Error` or an
  undeclared name, `Object`/`Array`/`Function`/`Reflect`/`Iterator`/the global object/`require` never handed out, no
  `this` in sloppy code, no `with` statement, no `vm`-like or computed module load and no `process.getBuiltinModule`.
  A chain rooted at a browser-only global (`window`, `document`, `HTMLFormElement`, …) is exempt — that global does not
  exist in the Node test process; the name of a call (`evaluate`, `addInitScript`) proves nothing. `String(x)`,
  `JSON.stringify(x)` (one argument), `console.*` and `Object.keys` are trusted per global; `expect` only while no
  global builtin changed. A module with `eval`, `Function` or a `with` statement is never read.
- `map --check` prints `builtins: intact`, or the first place in the tree that breaks each layer.
- Motivation: 22 of 247 specs were unmapped in an adopting app, most only because a test table drove `goto`; now 0 of
  247. Four independent counter-example reviews (18 + 13 + 14 + 7 cases, each run against real visits) are safe, and a
  mutation check shows every one of 35 guards is load-bearing.

### Upgrading

- The index cache key moves to version 6 and covers the project files the e2e tree imports: the first `map` /
  `select` after the update rebuilds `.e2e-rail/map.<app>.json`. Ledger lines, the verification policy (2) and the
  shadow state are untouched.
- A spec that was unmapped may now be mapped and drop out of selections it was only in for being unmapped — that is the
  point. If a data-driven spec stays unmapped, `map --explain <spec>` and the `builtins:` line of `map --check` say why.

## 0.4.2 — 2026-10-26

### Added

- **`adapter.unreadable`** (react-router-lazy): route modules the adapter must not read. A spread or identifier the
  router takes from one passes without being read and yields no entry; the module is never parsed even when a
  `routeFiles` glob covers it. The config is refused unless a `tiers.full` glob matches each listed file, because that
  is what keeps its routes from vanishing: an edit to it, or to anything only it reaches, climbs to the app entry and
  runs the app in full, while every other change narrows as before. `map --check` lists them as `~ unreadable: …`.
  Motivation: a router that spreads a group built by a helper (`table.map(…)` under a shell gate) made the adapter
  report `adapter-unresolved` and every change in the app ran in full; listing the files in `routeFiles` only moved
  the problem into the helper.

## 0.4.1 — 2026-10-14

### Fixes

- **A run under another environment no longer joins the run it waited behind.** 0.4.0 compared the code, the options
  and the test list, not the environment Playwright inherits: a request with another target server, account or feature
  flag took a pass made under the first one and ran nothing (reproduced with the real runner: the joined request
  reported rc 0, the same request alone rc 1; found by a Codex cross-review). The request now also covers every
  inherited variable, the app's `run.env` and mode env (also when the config computes them from the environment) and
  the Node binary, compared as an HMAC under a random key kept in the private lock dir (`<lock dir>/env.key`, 0600): no
  value reaches the ledger, and the digest means nothing on another machine. Without a usable key nothing joins. The
  message reads `… an identical run (same code, mode, options and environment) …`.
- Ledger lines carry `envDigest` and `joinPolicy: 1`. A line without them (0.3.x, 0.4.0) is never joined.

### Documentation

- README Limits: the fingerprint, and so `verify`, does not cover the process environment; run the suite again after
  changing a target, an account or a flag. `measure time` counts ledger lines only (a failed preview build and a joined
  run write none).
- The integration-gate review's Q3 ruling (the environment as "the same limit as verify, over a short window") was
  wrong for joining, which skips a run that was asked for; the review records the correction.

### Upgrading

- Verification policy stays 2. A 0.4.1 run never joins a 0.4.0 line; a 0.4.0 run waiting behind a 0.4.1 run still
  joins without comparing the environment, so update every e2e-rail that shares a machine and work tree.

## 0.4.0 — 2026-10-14

### Features

- **A run that waited for the lock behind an identical run takes its result.** Once it holds the lock, a run reads the
  ledger: when a request with the same app, mode, kind, code (fingerprint), test list, selection, shard, project,
  workers, `--blob` and passthrough finished while it waited, it runs nothing, prints
  `reused: run <id> — an identical run (same code, mode and options) finished while this one waited for the lock; nothing ran again`
  above that run's summary and exits with its rc (a failure is passed on as it is). Nothing is written; `verify` counts
  the line that is there. "Finished while it waited" is read from the ledger's own order (lines appended after the
  request), never from timestamps. An interrupted run (rc 128 or more), a run that finished before the request, a
  rerun, a worker measurement and a filtered run are never taken. It needs the e2e-rail lock (`--no-lock` never joins) and reads
  this work tree's ledger only.
- **`measure time [--last N]`** prints, per run, the lock wait, the preview build, Playwright and the total time
  (`unknown` where a line does not say), then `full runs: <n> · repeat after a pass: <n> (<time>) · same tree, other
  head: <n> (<time>)`: full runs of code that had already passed in full, and of a commit whose tree an earlier full
  pass had tested under another commit. It measures what a reuse could save before anything skips a run.
- **The ledger line records the request and its time**: `blob`, `passthrough` (as given), `build` (`{ ms, rc }` of the
  preview build the run made, null when none) and `wallMs` (from the call to the line).

### Changes

- **A run holds the lock until its ledger line is written.** It gave the lock back before reading the report and
  writing the line, so the next run could start before the result existed. `lock.releasedAt` is now the time the line
  is written; the lock is released right after.

### Upgrading

- Verification policy stays 2: nothing that verified stops verifying, and no line is invalidated. Lines written before
  0.4.0 have no passthrough, so a 0.4.0 run never joins one, and `measure time` shows their build and total as
  `unknown`. A 0.3.x run waiting behind a 0.4.0 run still runs again.
- Decisions on the 2026-10-14 integration-gate handoff (what was built, held and why):
  `docs/superpowers/specs/2026-10-14-integration-gate-reuse-review.md`.

## 0.3.3 — 2026-10-12

### Security

- **A hook touches the ledger only at the real path the recording command used.** 0.3.2 checked the real path of a
  relative ledger dir only; an absolute one inside the work tree could still be reached through a directory a later
  pull turns into a link, and the hook wrote and pruned there. Every explicit command now records the real path of the
  ledger dir with the config data (per config root), and a hook leaves the ledger alone unless it is still there.
- **Reading the Playwright version runs no dependency code.** It was `require('@playwright/test/package.json')`, which
  follows the package's `exports`: an entry mapping `./package.json` to JavaScript ran that code, and once the Stop
  check called `verify`, a hook could run it too. The version is now read from the package's own package.json as a
  file (looked for in `node_modules` of the app dir and its parents); one that is not JSON with a string `version`
  cannot be read, and nothing is verified.

### Fixes

- **The Stop check credits what verify credits.** It took any passing run of the code (one shard of several, an
  ad-hoc `--test-list` run, a worker measurement, a run of an older policy) as covering it. It now asks
  `verify --require selected` in each mode the code ran in: a full run, a complete shard set, or a run from a
  selection computed for this code.
- **Same-named repositories no longer share a personal config and ledger.** The personal dir is
  `<main worktree dir name>-<sha8 of the repository's real git directory>`. A config left at the 0.3.0–0.3.2 place
  (`~/.e2e-rail/<name>/`) is never read; the not-found error names it and the `mv` that moves it.
- **The machine lock works where the boot clock is denied.** In a macOS sandbox (Codex workspace-write) `os.uptime()`
  throws `uv_uptime returned EPERM`, and every locked run stopped before Playwright started. A lock record now carries
  the monotonic clock too, and a lock's age comes from the boot clock when both sides have it, else from the monotonic
  clock, else from the pid alone. Exclusion is unchanged; an orphan of a killed holder is still reaped there.
- **Codex shows the default prompts again.** Codex reads at most 3 (`ignoring interface.defaultPrompt: maximum of 3
  prompts is supported`); the list is autopilot, init and gate.
- **The seeded-failure drill forces its own ledger.** A copied config with an absolute `ledger.dir` named the real
  ledger, so the drill's `select` overwrote the real selection. `E2E_RAIL_LEDGER_DIR` moves the ledger for the commands
  it is set for; the drill exports it in every block and checks `e2e-rail status` before anything is selected.

### Upgrading

- Verification policy stays 2. Records made by 0.3.1–0.3.2 have no ledger path: run any e2e-rail command once per
  config and work tree, and the hooks work again. Personal configs: move `~/.e2e-rail/<name>/` as the error says.

## 0.3.2 — 2026-10-12

### Security

- **No link on the way out of the work tree.** 0.3.1 refused a ledger or turns dir that is itself a link, but a
  relative ledger dir (`ledger: { dir: 'state/.e2e-rail' }`) could still be reached through a directory that a later
  pull turns into a link elsewhere, and the hook wrote and pruned there (reproduced in a test). A hook now leaves the
  turns dir alone unless its real path lies inside the work tree's (an absolute ledger dir is the user's own choice and
  only gets the link checks).
- **A snapshot names only paths inside the work tree.** A snapshot listing an absolute path or a `..` segment is not
  read.

### Upgrading

- Verification policy stays 2; recorded configs from 0.3.1 stay valid.

## 0.3.1 — 2026-10-12

### Security

- **Hooks run no repository code.** In 0.3.0 a hook imported a project config once an explicit command had run the
  same bytes, and with it whatever the config imports, which those bytes do not cover. Every explicit command now
  records the data its config produced (`~/.e2e-rail/recorded-configs.json`: per config path, the file's sha256 and the
  data), and a hook rebuilds the config from that data without importing anything, only while the file still holds
  those bytes. Personal configs go the same way.
- **Turn snapshots never follow a link.** A repository could ship `.e2e-rail/turns` as a link to another directory,
  and 0.3.0's weekly prune deleted old files there. A hook now does nothing when the ledger or turns dir is a link,
  prunes only its own regular files, removes a planted link instead of writing through it, hashes no work-tree file
  through a link, and reads only a snapshot whose HEAD is a full commit id (HEAD reaches git as an argument).
- **The PATH copy says when it runs a repository's pinned copy** (one stderr line). Every e2e-rail command runs
  repository code by design (its config, TypeScript, Playwright and its config), so this adds no capability; it is no
  longer silent. The READMEs now say what runs.

### Upgrading

- Verification policy stays 2. 0.3.0's `trusted-configs.json` is no longer read: run any e2e-rail command once per
  config (`e2e-rail status` will do) and the hooks have recorded data again.

## 0.3.0 — 2026-10-12

### Autopilot (Claude Code)

- **A development request alone now leads to the E2E flow.** The new `e2e-rail:autopilot` skill walks status →
  select with the impact check → run → at most two diagnose-and-fix rounds that keep the evidence → verify → report,
  or ends the reply with `E2E: not verified — <why>`. The doctrine's first rule points there after any code change.
- **Hooks that judge, never run.** UserPromptSubmit (`e2e-rail hook turn-start`) snapshots the work tree per session
  as git blob ids; Stop (`hook stop`) asks once per turn when this turn changed files E2E can reach and no run in the
  ledger passed for the code the work tree holds (`stop_hook_active` lets the second stop through); PostToolUse on
  Bash (`hook post-bash`) notes that a direct `playwright test` is not a verification. A hook always exits 0 and stays
  silent in a repository without e2e-rail; `autopilot: false` in the config turns them off. A config is JavaScript:
  a hook loads a project config only when an explicit e2e-rail command already ran those exact bytes on this machine
  (`~/.e2e-rail/trusted-configs.json`, written by every explicit command), so opening a repository never runs it.
  About 0.2 s per hook on a 150-spec app. The Codex package keeps SessionStart only (it ships no CLI, and Codex runs a
  plugin hook only after a human trusts it).
- **`e2e-rail status`** (read-only, `--json`): config and ledger, the code id, per app the verification per mode and
  `reach` (the changed files E2E can reach since its last green), the current selection and its review.
- **`select --review-done --reason <text>`** records the impact check on the current selection, bound to its code
  and test list. An `--add`, any code change or another e2e-rail version makes it stale; `run --selection` prints
  `review: …`; a reselection says the review was not carried over.

### Personal mode

- **No file in the repository.** Without a config in the directory, e2e-rail reads
  `$E2E_RAIL_HOME/<repo>/e2e-rail.config.mjs` (default `~/.e2e-rail`; `<repo>` is the main worktree's directory name)
  with the work tree's toplevel as root, and keeps the ledger in `~/.e2e-rail/<repo>/ledger/<worktree>`, one per work
  tree. A project config always wins. `init --personal` writes that config and puts Playwright run output into
  `.git/info/exclude`, never `package.json` or `.gitignore`. The fingerprint hashes the config wherever it was found.
- **`e2e-rail` on PATH.** The Claude Code plugin's `bin/e2e-rail` runs the copy a repository pins in `node_modules`
  only inside a git work tree, up to its toplevel, where `package.json` names e2e-rail; elsewhere it runs its own
  (`E2E_RAIL_SHIM=plugin` skips the lookup). Skills now write commands as `e2e-rail <command>`, with
  `pnpm exec e2e-rail` where it is not on PATH (Codex, CI).

### Fixes

- **The seeded-failure drill could lose uncommitted work.** Its branch switch carried uncommitted edits both ways:
  the planted break stayed in the work tree and overwrote the user's own uncommitted change to the same file, and the
  drill's `select` and `run` overwrote the real selection and ledger. The drill now runs in a scratch worktree
  (`git worktree add --detach`), copies uncommitted work there as a patch, hashes the original state before and
  compares it after `git worktree remove --force`, and finds a scratch tree an interrupted session left behind.

### Upgrading

- Verification policy stays 2: no ledger or shadow reset. What a passing run verifies is unchanged.
- A project config keeps working as before. To move a personal setup out of the repository, put the config in
  `~/.e2e-rail/<repo>/` and remove the copy at the root; keep `ledger: { dir: '.e2e-rail' }` in it to go on using the
  in-repository ledger, or drop the line to start one in `~/.e2e-rail/<repo>/ledger/`.

## 0.2.3 — 2026-10-12

### Fixes

- **Queued light work could starve behind a zero-gap heavy chain.** Every acquisition now publishes an owned,
  monotonic-clock ticket before competing for the existing heavy/light locks. Admission follows ticket order;
  tickets leave on admission, so consecutive lights still share the configured slots. A later heavy cannot pass a
  queued light, and later lights cannot pass a queued heavy (or an earlier light). Heavy exclusion and light-slot
  limits are unchanged, including for `run`, `measure workers`, and `lock run`.
- Waiting tickets use the existing private-directory, owner identity, process-exit and orphan-grace protections.
  Timeout and callback errors remove them too; `lock status` shows waiting requests and `lock reap` removes orphan
  tickets. The optional `waiting` array in `lockStatus` is present only while requests are queued.

### Upgrading

- Verification policy stays 2: no ledger or shadow reset. Scheduling changes, not what a passing run verifies.
- Fairness requires every contender to use 0.2.3 or newer. Older runners still preserve exclusion through the same
  heavy/light lock paths but may overtake queue tickets. Do not remove live locks to upgrade.
- Waits are bounded by earlier work and polling, not a fixed duration: running tasks are never preempted.

Decision and reproduction: `docs/superpowers/decisions/2026-10-12-lock-fairness.md`.

## 0.2.2 — 2026-10-09

### Upgrading

- No ledger line, selection or shadow record is invalidated (the verification policy stays 2). The selector can now
  narrow an app that 0.2.1 ran in full because of the route shape below; every shadow record of such an app was
  `trivial` under 0.2.1, so no streak was earned on the old behaviour.

### Fixes

- **An env-gated route list made the whole app run in full (adapter, P2).** A route file that builds its list with a
  function and exports the call (`export const guideRoutes = guideRoutesFor(env.APP_ENV)`, where the function returns
  `[]` outside one environment) was spread into the router as an unresolved reference, and one unresolved reference
  widens every src change to the whole app, so every shadow record was `trivial` (found adopting a 149-spec app:
  `adapter unresolved 1`, `verdict: every src change will run full`). `react-router-lazy` now reads a const set to a
  call of a function declared at the top of the same file (a function declaration, or a const arrow or function
  expression; not async, not a generator) when every `return` of that function, ignoring nested functions, is an
  array of route object literals or a `?:` of such arrays, `[]` included. Those arrays are walked like any route
  list in the file, so their union covers whatever the call yields for any argument. A return of an identifier, a
  spread element, an async or generator function, a function from another module and a method call stay
  unresolved. The README's Limits entry, which said listing such files in `tiers.full` was enough (it did not clear
  the unresolved reference), says this now.

## 0.2.1 — 2026-10-08

Fixes from a second external audit of 0.2.0 (both reproduced with real Playwright 1.63).

### Upgrading

- **Upgrading invalidates every earlier ledger line once.** Lines now carry the verification policy they were
  recorded under (`policy`, 2), and only current-policy lines verify, pair in `shadow record`, complete a shard set or
  serve as `--base last-green`. After upgrading, `verify` says
  `stale: run <id> was recorded under an older e2e-rail verification policy (none < 2); run it again`: re-run a full
  pass. `measure` and `shard plan` still read durations from the older lines.
- Replace `--base $(cat .e2e-rail/last-green.<app>)` with `--base last-green` in scripts and CI (init's suggested
  `e2e:select` script and `templates/ci/buildspec-snippet.yml` now do). The `last-green.<app>` file is still written,
  for information only; nothing e2e-rail documents reads it any more.
- **The shadow streak restarts once.** `state.json` now records its policy; one written under an older policy reads
  as streak 0 with no records (trust is kept: promotion was a human decision), and `shadow status` prints
  `streak reset: earlier records were made under an older verification policy` until the next `shadow record`.

### Fixes

- **A moving ref changed the base of an automatic reselection (J1, P1).** `select` stored `--base` as the string it
  was given (`HEAD`, a branch), and `run --selection` reselected from that string again: after new commits it named a
  newer commit, so the commits in between dropped out of the diff (audit scenario `moving-base-ref`: a change that
  broke b was committed after `select --base HEAD`; the reselection ran a alone and verified as selected). `select`
  now stores `base` as the full commit id the ref resolves to and `baseRef` as given; a ref that names no commit is no
  base (full). The header reads `base <sha7> (<ref>)..HEAD`. A reselection diffs from the stored commit; a selection
  whose base is not a full commit id (0.2.0 and earlier) is reselected with no base, in full:
  `selection <id> stored its base by name ("<ref>"), which may have moved — reselected in full`.
- **Ledger lines written under an older verification policy still verified (J2, P2).** The fingerprint covers code,
  configs, Playwright and dist, but not e2e-rail's own rules: after upgrading only the CLI, a 0.1.0 line that recorded
  an `--ignore-snapshots` pass as `filtered: false` matched its code and `verify` credited it. `appendRun` stamps
  `policy: VERIFY_POLICY` (2) on every line, and shadow records carry it. `verify` (full runs, shard sets, selected
  runs, and the `differing` / `lastVerifiedHead` / `passedBefore` baselines), `shard merge`'s completeness and
  last-green, and `shadow record` count only lines with `policy` ≥ 2; `verify --json` names the older match as
  `rejected: { runId, why: 'policy' }`, and `shadow record` refuses it with
  `run <id> was recorded under an older e2e-rail verification policy (<n|none> < 2); …`.
- **The last-green file could not tell an old pass from a current one (J2).** 0.1.0 wrote
  `.e2e-rail/last-green.<app>` for dirty and relaxed passes too, and scripts read that bare sha with `cat`.
  `select --base last-green` resolves the base from the ledger instead: the head of the app's newest current-policy,
  unfiltered, passing full run (or complete shard set) of a clean tree, in any mode; the header names that run
  (`base <sha7> (last-green: run <id>, <mode>)..HEAD`). None, or a commit the clone does not have, is no base
  (`no base (last-green: …)`, full). It needs `--app` where several apps are configured. `last-green` is a keyword: a
  branch or tag of that name is passed as its SHA. Limit: a dev pass can be the base of a selection run in preview;
  to diff from a commit verified in preview, pass its SHA. A pass whose commit the clone does not have (a shallow
  clone, a ledger cached from another branch) says so:
  `no base (last-green: run <id> passed <sha7>, which this clone does not have)` (M1).
- **Shards of different modes completed one set (I1).** Shard runs were grouped by count and plan only. For an app
  without `run.preview`, dev and preview runs share a fingerprint, so dev `--shard 1/2` plus preview `--shard 2/2`
  "completed" a set in which no mode ran every test, and `--base last-green` took it as a full pass. Shard runs are
  now grouped by mode too wherever completeness is decided (`verify`, `shard merge`, `--base last-green`, `measure`).
- **The older-policy line hid a failure (M3).** `verify` names an older-policy match only while this version has
  recorded no run of that code in that mode; once one exists (a failed one included), it reports as usual.

## 0.2.0 — 2026-10-08

Fixes from an external audit (each P1 reproduced with real Playwright 1.63). The invariant they restore: a run is
never presented as a verification it is not, and nothing narrows by guessing.

### Breaking

- `@playwright/test` ≥ 1.56 (peer dependency; was ≥ 1.44). Selected and shard runs use `--test-list`, which
  Playwright has from 1.56.0. `run`, `map`, `select` and `shard plan` refuse an older one:
  `@playwright/test 1.56.0 or newer is required (found <x>): selected and shard runs use --test-list`.
- Arguments after `--` are classified by an allow-list. Only `--headed`, `--quiet`, `--trace <mode>`,
  `--repeat-each <n>`, `--fail-on-flaky-tests`, `--forbid-only`, `--fully-parallel`, `--max-failures <n>`, `-x` and
  `-j`/`--workers <n>` leave a run what its kind says; every other argument, an unknown one included, makes it
  `filtered`. A run that passed `--retries`, `--timeout` or `-u` used to verify and no longer does. `--ui`, `--debug`,
  `--run-agents` and `--last-failed-file` are refused. The `filtered:` line now reads
  `filtered: <options> narrow or relax the run; not a verification`.
- `verify --require selected` counts a selected run only while `selections/<id>.json` exists, was computed for the
  code the run tested and still writes the test list the run read (ledger `testListSha`). Selected runs recorded by
  0.1.0 have no list hash and no longer count.

### Fixes

- **Passthrough that skips or relaxes checks verified as full (A, P1).** `-G` (`--grep-invert`) and its attached form
  `-Gpattern`, `--ignore-snapshots`, `-u`/`--update-snapshots`, `--update-source-method`, `--no-deps`,
  `--pass-with-no-tests`, `--retries`, `--timeout`, `--global-timeout`, `--tsconfig`, `--browser` and `--add-reporter`
  were neutral: a full run that ignored a failing snapshot or left a failing test out verified and moved last-green.
  They now make the run `filtered`. Short clusters are read as commander reads them (`-xc file` holds `-c`: refused).
- **A dirty-tree pass moved last-green to HEAD (B, P1).** The fingerprint gains `clean` (no tracked change against
  HEAD, no untracked non-ignored file outside the ledger dir; not part of `id`). last-green moves only for a full pass,
  or a complete `shard merge`, of a clean tree; otherwise the run prints
  `last-green not moved: the working tree had uncommitted changes`. A dirty pass still verifies its own code. `verify`
  offers only a clean pass's head as `last verified head`, and says
  `no full pass of a committed tree yet, so no base to narrow from` when every pass had uncommitted changes.
- **A stale selection ran and verified (C, P1).** `run --selection` on a selection computed for other code computes it
  again from the same base and uncommitted setting up to HEAD (same apps), prints
  `selection <old> was for other code — reselected as <new>`, carries over its `--add` entries (not its `--remove`
  entries) and runs the new one; the reselection replaces `selection.json` only when the run used the current
  selection (`run --selection <id>` of another one writes `selections/<new>.json` alone). A selection run hands
  Playwright a list file of its own (`.e2e-rail/reports/<selection>.<app>.<pid>.test-list.txt`, deleted afterwards),
  so another `select` during a long lock wait cannot swap it. When the code changes while a selection run waits for the lock, the run stops under
  the lock with `the code changed while waiting for the lock (selection <id> no longer matches); run it again`, writes
  no ledger line and releases the lock.
- **A selection made with `--head` other than HEAD verified code it never looked at (G1).** A run always tests the
  work tree, so the commits between that head and HEAD were run but never selected for. `select --head <ref>` with a
  `<ref>` that resolves to a commit other than HEAD now runs every app in full (`head-not-HEAD:<ref>`), and a
  reselection always diffs up to HEAD.
- **Uncommitted work left out of a selection still ran and verified (H1).** With `--no-uncommitted`, or under `CI`
  where it is the default, the selection ignored the uncommitted diff while its codeId, and the run, included it.
  On a tree with uncommitted or untracked (non-ignored, outside the ledger dir) changes such a selection now runs
  every app in full (`uncommitted-excluded`); a clean tree narrows as before.
- **A selection made up to another head still ran and verified when its codeId matched (H2).** A selection file
  whose `head` does not resolve to HEAD (as 0.1.0 wrote one for `select --head <sha>`) is now reselected up to HEAD
  by `run --selection` (`selection <old> was made up to <head>, not HEAD — reselected as <new>`), and
  `verify --require selected` no longer credits a run whose selection's head is not the commit the run tested.
- **A selection file that left uncommitted work out of a dirty tree still ran and verified (I1).** Whoever wrote it
  (0.1.0 `select --no-uncommitted`, or any producer), a selection with `includeUncommitted: false` kept its codeId and
  head, so it narrowed and its run verified although the uncommitted work ran unselected. `run --selection` now
  reselects such a selection while the tree is not clean
  (`selection <old> left out uncommitted work in a tree that is not clean — reselected as <new>`), and
  `verify --require selected` never credits its run on a tree the run found dirty. verify names why a selection run
  no longer counts (`… was made up to a head other than the one it ran` / `… left out uncommitted work the run
  included`, next to the H5 list line).
- **`select --add` after a run verified the amended selection with the earlier run (G2).** `select --add` rewrites
  the selection under the same id and code, so a run that never ran the added spec counted. Each run from a test list
  now records `testListSha` (the sha256 of the list as read under the lock, before any 1.56–1.57 spelling-out), and
  `verify --require selected` compares it with the list the selection writes now.
- **The declared minimum Playwright could not run selected runs (D, P2).** Besides the floor above: running the
  contract suite on 1.56.0 showed that 1.56.x and 1.57.x match a `--test-list` line only on a test's whole title path
  (1.58.0 made it a prefix), so the file-level lines e2e-rail writes matched nothing there. On those versions a run
  lists the tests under the lock and hands Playwright one whole-title line per test the list covers
  (`.e2e-rail/reports/<run-id>.test-list.txt`, deleted after the run); the list, the ledger's `command` and the empty-list check stay as
  written. CI runs the contract suite on 1.56.0 too. Limit: there a title that holds `›` or a line break, starts or
  ends with whitespace, or is empty cannot be spelled as a line, so a spec with such a test fails every list run and a shard plan holding it
  never completes; Playwright ≥ 1.58 is recommended.

### Docs

- A seeded-failure drill for the shadow period (E): in the shadow skill and both READMEs — break a selected spec on a
  scratch branch, check that `select` names it and `run --selection` fails, see a planted unrelated failure fail the
  full run, never `shadow record` a drill, revert.

## 0.1.0 — 2026-10-07

First release.

### CLI (`e2e-rail`, zero runtime dependencies, Node ≥ 20)

- `init` writes `e2e-rail.config.mjs` from the Playwright configs it finds, picks the tsconfig that holds `paths`
  (solution-style configs resolved to the referenced one), keeps only route-file globs that match, adds the ledger and
  Playwright output dirs to `.gitignore`, and suggests `package.json` scripts.
- `map` indexes exactly the test files Playwright lists, in the run env (routes, API mocks, imports, support helpers,
  projects) and, with `--check`, reports adapter and graph blind spots, tests outside `specDir`, a narrowing verdict
  and the unmapped share; `--explain <spec>` shows one spec.
- `select` turns a diff into a per-app selection with a reason per spec and widens to full whenever it cannot
  attribute a change (`no-base`, `shared`, `unknown-root`, `tier-full`, `support`, `app-other`, `spec-unindexed`,
  `adapter-unresolved`, `graph-unresolved`, `graph-shell`). `--add`/`--remove` amend it with a recorded reason;
  removal only after `shadow promote`. Exit 10 when any app runs in full.
- `run` wraps `playwright test` under a machine-wide heavy/light lock, rebuilds a stale preview dist, records one
  ledger line per run against a code fingerprint, refuses run-shaping options after `--`, marks `--project`/`--grep`
  runs `filtered` and selected runs in shadow mode `shadowed`, and returns Playwright's exit code; a test list that
  matches no test, or has a line that matches none, is recorded and returned as a failure (rc 1) although Playwright
  exits 0 there.
- `verify` answers from the ledger whether exactly this code passed (0 verified, 20 stale, 21 insufficient);
  `--require selected` counts only runs made by `run --selection`.
- `shadow record|status|promote|demote` pairs full runs with the selection for the same code and keeps a streak;
  promotion is a human decision.
- `measure slowest|retries|workers`, `shard plan|merge` (duration-balanced test lists bound to a hashed manifest, or
  native `--shard i/n`; a set verifies only when every shard of one split passed, and a complete merge moves
  last-green), and `lock status|reap|run`.

### Plugin layer

- Claude Code plugin: skills `init`, `select`, `gate`, `measure`, `shadow`; the read-only `e2e-impact-analyst`
  agent; a SessionStart hook injecting `hooks/doctrine.md`.
- Codex package in `plugins/e2e-rail/` (`.agents/plugins/marketplace.json`): the same skills, doctrine and the
  impact-analyst checklist as `references/impact-analyst.md`, mirrored by `npm run sync:codex`.
- CI templates: GitHub Actions shard matrix, CodeBuild batch build-graph, shadow-period buildspec snippet.
- README in English and Korean.

### Tests

- `npm test` runs the whole suite against a stub Playwright (`test/fixtures/sample-app`), with no network and no
  browser.
- `npm run test:contract` (opt-in, `E2E_RAIL_CONTRACT=1`) runs the real `@playwright/test` devDependency on a minimal
  app: `--list --reporter=json` paths and `config.rootDir`, the `--test-list` line format
  (`[project] › <path relative to rootDir>`), the JSON report fields the ledger parses, a ledger line that
  `verify --require selected` accepts, and that a wrong-base, empty or partly unmatched list fails the run. Its specs
  use no browser fixtures, so no browser download is needed.
