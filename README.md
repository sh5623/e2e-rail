# e2e-rail

<div align="right">
  <a href="README.ko.md"><img src="https://img.shields.io/badge/lang-한국어-lightgrey?style=flat-square" alt="한국어"/></a>
  <a href="README.md"><img src="https://img.shields.io/badge/lang-English-blue?style=flat-square" alt="English"/></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT License"/></a>
</div>

Change-aware Playwright E2E for any frontend repository:

1. **Select** only the specs a change can reach, with a reason for each, and widen to the full suite whenever it cannot tell.
2. **Record** every run against a fingerprint of the code it tested, so "it passed earlier" is checked, never assumed.
3. **Split** the load: one heavy run per machine, worker counts and shards chosen from measurements.

It is a zero-dependency Node CLI (`e2e-rail`) that your scripts and CI call, plus skill layers for **Claude Code** and
**Codex** that make agents use it honestly: no selected, rerun or filtered run reported as a full pass, a selection
block with reasons for every selected run, and `verify` before any claim.

**Status:** v0.4.6 (git tag `v0.4.6`). Requires Node ≥ 20, `@playwright/test` ≥ 1.56 (selected and shard runs use
`--test-list`; e2e-rail refuses an older one) and `typescript` ≥ 5 in the host repository (borrowed, not bundled).
TypeScript 7 exports no compiler API to borrow, so a repository on 7 also adds `@typescript/typescript6`
(`pnpm add -D @typescript/typescript6`; its command is `tsc6`, so `tsc` stays 7). Personal mode needs no extra package:
the plugin's copy falls back to the TypeScript it was installed with.

## Install

### The CLI (every runtime and CI)

```sh
pnpm add -D github:sh5623/e2e-rail#v0.4.6
```

This pins one version for the team and CI (project mode): they call it as `pnpm exec e2e-rail …` (`npx e2e-rail …`
with npm or yarn), so sessions and CI run the same core and their ledgers compare. A person who runs e2e-rail alone
needs no install in the repository: see personal mode below.

### Claude Code

```text
/plugin marketplace add sh5623/guardrail
/plugin install e2e-rail@guardrail
/reload-plugins
```

Six skills (`/e2e-rail:autopilot`, `init`, `select`, `gate`, `measure`, `shadow`), the read-only `e2e-impact-analyst`
agent, the CLI on PATH as `e2e-rail` (`bin/e2e-rail`: it runs the copy a repository pins in `node_modules` when there
is one, else the plugin's own) and four hooks. SessionStart injects the doctrine. UserPromptSubmit
(`e2e-rail hook turn-start`) notes which files the work tree holds at the start of each turn. Stop (`hook stop`) asks
the agent once per turn to run the E2E flow when the turn changed files E2E can reach and no run in the ledger passed
for that code; a second stop in the same turn goes through. PostToolUse on Bash (`hook post-bash`) says that a
direct `playwright test` is not a verification. The hooks only read and judge (about 0.2 s each on a 150-spec app);
they never start a test, and `autopilot: false` in the config turns them off.

What runs: a hook runs no repository code. A config is JavaScript, so every explicit e2e-rail command records the data
its config produced (`~/.e2e-rail/recorded-configs.json`, with the config file's sha256), and a hook rebuilds the
config from that data, only while the file still holds those bytes; after a pull that changes the config the hooks stay
silent until the next explicit command. The same command records the real path of the ledger dir, and a hook writes
there only while the ledger is still at that real path (a link that appears on the way silences it). Explicit commands do run repository code: the config, the repository's
TypeScript, Playwright and its config, and a pinned e2e-rail the PATH copy defers to (said on stderr). Run them where
you would run the repository's own tests. The PATH copy looks for a pinned copy only inside a git work tree, up to its
toplevel, where `package.json` names e2e-rail.

### Codex

```sh
codex plugin marketplace add https://github.com/sh5623/e2e-rail.git
codex plugin add e2e-rail@e2e-rail-codex
```

Start a new Codex session, open `/hooks`, review the SessionStart command (`cat "$PLUGIN_ROOT/hooks/doctrine.md"`) and
trust it; installing does not trust hooks. The same six skills are `$e2e-rail:autopilot` … `$e2e-rail:shadow`. Codex
has no agent: the `select` skill reads `references/impact-analyst.md` and runs that checklist itself. The Codex plugin
carries no CLI and no Stop hook (a plugin hook runs only after a human trusts it, and again after every change), so
the repository pins the CLI and the autopilot flow starts from the skill description and the doctrine alone.

### Personal mode

One person, nothing in the repository changes: no `package.json` entry, no config or ledger in the work tree, no
`.gitignore` line. With the Claude Code plugin installed:

```sh
e2e-rail init --personal
```

It writes `~/.e2e-rail/<repo>/e2e-rail.config.mjs` (`E2E_RAIL_HOME` moves `~/.e2e-rail`; `<repo>` is the main
worktree's directory name and a hash of the repository's git directory, so every linked worktree finds the same config
and a same-named repository elsewhere gets its own) and keeps each work tree's ledger in
`~/.e2e-rail/<repo>/ledger/<worktree>` (`main`, or `<dir>-<sha8>` for a linked worktree). Playwright run output that git
does not ignore yet goes to the repository's own `.git/info/exclude`. A config at the root of the work tree (project
mode) always wins over a personal one. A personal config may still name `ledger: { dir: '.e2e-rail' }` to keep an
existing in-repository ledger.

## Setup

About 30 minutes per repository.

1. `pnpm add -D github:sh5623/e2e-rail#v0.4.6` (personal mode: skip this and run `e2e-rail init --personal` in step 3).
   On TypeScript 7 also `pnpm add -D @typescript/typescript6` in the app.
2. Install the Claude Code or the Codex plugin (above).
3. Run the `init` skill, or by hand `pnpm exec e2e-rail init`: it writes `e2e-rail.config.mjs` (one app per
   `playwright.config.*` found), picks the tsconfig that holds your `paths`, adds `.e2e-rail/`, `test-results/`,
   `playwright-report/` and `blob-report/` to `.gitignore`, and prints three `package.json` scripts to consider.
4. `pnpm exec e2e-rail map --check`: fix what the verdict names, then give unmapped specs literal routes.
5. Make the full gate `pnpm exec e2e-rail run --full`, and close every round with the `shadow` skill. After
   `shadow.promoteAfter` hits in a row a human runs `shadow promote`; from then on, during development, `select` and
   `run --selection` replace the full suite, and the full run moves to the integration step.

## How it decides

### Selection rules

`pnpm exec e2e-rail select --base <ref>` diffs `<ref>..HEAD` (plus uncommitted and untracked files locally; not under
`CI`, and not with `--no-uncommitted`) and classifies each changed file by the first matching row. The selection
stores the commit `<ref>` named, not the name (its header reads `base <sha7> (<ref>)..HEAD`), so a later reselection
diffs from that commit even after HEAD or a branch has moved. `--base last-green` takes the base from the ledger: the
head of the app's last unfiltered passing full run, or complete shard set, of a clean tree recorded under the current
verification policy (below), in any mode; the header names that run (`base <sha7> (last-green: run <id>, <mode>)..HEAD`).
With none, there is no base. `last-green` is a keyword: pass a branch or tag literally named `last-green` as its SHA.

| # | Changed file | Result (reason) |
| --- | --- | --- |
| 1 | matches `ignore` or the app's `tiers.ignore` (never a test file under `specDir`), or lies in the ledger dir | ignored |
| 2 | matches `shared` | every app full (`shared:<file>`) |
| 3 | outside every app root, or outside the config root | every app full (`unknown-root:<file>`) |
| 4 | matches the app's `tiers.full` (always includes `supportDirs/**`, which cannot be removed, the Playwright config and `package.json`) | that app full (`tier-full:<glob>`) |
| 5 | a test file (`*.spec.*` or `*.test.*`) in `specDir` | that spec (`spec-self:<file>`); one Playwright does not list (so the index does not know it): app full (`spec-unindexed:<file>`) |
| 6 | under `srcDir` | the specs it reaches (below); a blind spot runs the app full |
| 7 | any other file of the app | that app full (`app-other:<file>`) |
| – | no base (none given, a ref that names no commit, `last-green` with no such pass), or git cannot diff | every app full (`no-base`) |
| – | `--head <ref>` names a commit other than HEAD | every app full (`head-not-HEAD:<ref>`): a run tests the work tree, commits after `<ref>` included |
| – | uncommitted work left out (`--no-uncommitted`, or under `CI`) of a tree that has some | every app full (`uncommitted-excluded`): the run tests it anyway |

For row 6 the import graph climbs from the changed files to the route entries they reach. A spec is selected when its
routes match a reached route (`route:<route> ← <file>`), its `page.route()` mocks match an API literal in the changed
files (`api:<glob> ← <literal>`), or it imports code that depends on the change (`import:<file>`). Every `unmapped`
spec and every `alwaysRun` spec ride along. The app runs in full instead when the adapter cannot read a route table
(`adapter-unresolved:…`), when a changed file is not in the graph or any internal import does not resolve
(`graph-unresolved:<file>`), or when the climb reaches the app entry through shell, stores or layout
(`graph-shell:<file>`). **Unknown is never "no change": it widens.** Exit 0 = every app partial, 10 = some app full.

### Spec index and route entries

`map` indexes each spec (cached in `.e2e-rail/map.<app>.json`): its routes (`goto` literals and templates with a
literal prefix, `basePath` removed), its API globs (`route()` mocks), the source files it imports, its support helpers
and its Playwright projects (from `playwright test --list`). The specs are exactly the test files Playwright lists,
whatever their name (`*.spec.*`, `*.test.*`, a custom `testMatch`) and whatever `tiers.ignore` says; a file it does not
list has no project to run in and is not indexed. A `goto` argument is read by lexical scope: a `const` anywhere
(module, `describe` or test body, or one import hop into the e2e tree), a static member or index of an object or array
literal, a template, `+`, and data-driven tests — a `for (const … of [ … ])` variable (destructuring included) stands
for every element of the literal array it walks, and `?:`, `??`, `||` for both sides. Parameters, `let`/`var`, call
results, spreads and destructuring defaults are never read. An object or array literal counts only while nothing can
change it: every reference to the name holding it is followed (a const alias, a for-of variable, a helper declared in
the e2e tree that receives it and whose name is never reassigned, the callback of `some`/`every`/`find`/`findIndex`/
`forEach`), and a handle that can be written, deleted, passed to any other call (`Object.assign`, `Reflect.set`, …),
returned, stored in another literal, tagged or tested with `instanceof`, or used with another method taints the literal
and everything it holds. An exported constant is checked against every module one worker loads: the spec and support dirs, the Playwright
config and every project file they import (one worker runs many spec files with the same support modules; those files
are part of the cache key). Only plain-data object literals are read (no method, accessor, function value, computed
key, spread, `__proto__`, `toString`/`valueOf`/`toJSON`/`then`). Loops, array patterns, array methods and coercions run
JavaScript's builtins, so they are read only while nothing in that tree can change them — an allow-list over syntax:
no name that reaches a prototype or runs code (`prototype`, `__proto__`, `constructor`, `getPrototypeOf`,
`getOwnPropertyDescriptor(s)`, `__lookupGetter__`/`__lookupSetter__`, `eval`, `Function`) in any spelling (a property,
a string key, a string the index can assemble); no key it cannot work out read from a global builtin or written
through; no write to the global object, `Error` or an undeclared name; `Object`, `Array`, `Function`, `Reflect`,
`Iterator`, the global object and `require` never handed out; no `this` in sloppy code or `with` statement; no `vm`-like or
computed module load, no `process.getBuiltinModule`. A chain rooted at a browser-only global (`window`, `document`, `HTMLFormElement`, …) is exempt: that global does
not exist in the Node test process. The name of a call (`evaluate`, `addInitScript`) proves nothing about where its
function runs. `String(x)`, `JSON.stringify(x)` (one argument), `console.*(x)` and `Object.keys(x)` are trusted while
their global is also never written or handed out (`.map(Number)` hands `Number` out); Playwright's `expect` while no
global builtin is changed at all and `expect` is never extended, written or renamed. `map --check` prints the first
place that breaks each layer. Outside the check: a dangerous name that exists only at run time and reaches a key
through a call or a parameter, and code outside the app root. A module that calls `eval` or `Function` or has a `with` statement,
and the exports of a module taken whole (namespace, default, `require`, `import()`, re-export), are never read. Literal `goto` calls inside the support helpers a spec
imports are merged into its routes, but they never rescue a spec whose own navigation cannot be read: that spec is
**unmapped** and runs on every src change. The unmapped share is the ceiling of what selection can save.

The `react-router-lazy` adapter reads `path` + lazy `import()` pairs from `adapter.routeFiles`. A leaf maps to its
exact path; a route with `children` is a layout and maps its module to `<path>/*` (the root layout to `*`), because a
layout affects every route below it. The `manual` adapter takes `adapter.map`, keyed by route
(`{ '/orders': ['src/pages/Orders.tsx'] }`). Either adapter narrows only when `adapter.routeFiles` lists the route-table
files: they bound the climb, otherwise every page reaches the app entry through the router. The entry is `src/main.*` or
`src/index.*`, or `main` when set.

A route table can be mounted through a local or directly imported wrapper, for example
`children: frame(pages)` or `...choose(preview, pages)`. The adapter follows a covered literal table
through identity returns and one-to-one maps that copy the matching fields. Each mount retains the
original page modules, including when a wrapper consumes `lazy` and renders a component.
Dependencies of a replacement view or guard cover the wrapped table, including both outcomes of a
conditional replacement. A dependency also used by the shell can still trigger a full run.
Filters, path rewrites and other unproven transforms appear in `map --check` as unresolved.

### Fingerprint, ledger, verify

Each run records a fingerprint: `head`, a hash of the uncommitted `diff`, a hash of the `untracked` files (minus the
ledger dir), a hash of both configs, the Playwright version and, in preview mode, a hash of the built `dist`. `id`
covers all of it; `codeId` covers head, diff and untracked files and pairs selections with runs; `clean` (not part of
`id`) says the tree was HEAD itself: no tracked change and no untracked, non-ignored file outside the ledger dir.
`.e2e-rail/ledger.jsonl` gets one append-only line per run: `policy`, `kind` (`full` · `selected` · `rerun` ·
`shard`), `mode`, fingerprint, `testListSha` (the sha256 of the test list it read), shard, workers, `project`,
`blob`, `passthrough` (the arguments after `--`, as given), `filtered`, `shadowed`, lock times, `build` (`{ ms, rc }`
of the preview build the run made, null when none), rc, `durationMs` (Playwright), `wallMs` (from the call to the line:
lock wait, build and Playwright), per-spec results, failures and flaky tests. The Playwright JSON report of each run
stays in `.e2e-rail/reports/<run-id>.json`. An unfiltered passing full run of a clean tree
(or a `shard merge` that prints `complete: yes` for shards that ran on a clean tree) is what `select --base last-green`
diffs from. It also writes its head to `.e2e-rail/last-green.<app>`, for information only: nothing e2e-rail documents
reads that file any more (0.1.0 wrote it for dirty and relaxed passes too, and a bare sha cannot say which). A pass
with uncommitted changes verifies that exact code but never its HEAD: it prints
`last-green not moved: the working tree had uncommitted changes`, and neither `verify` nor `--base last-green` ever
offers its head as a base.

`policy` is the verification policy the line was recorded under (2 since 0.2.1; it changes only when what counts as a
verification changes). `verify`, `shadow record`, `shard merge` and `select --base last-green` count only lines of the
current policy, because the fingerprint does not cover e2e-rail's own rules: a 0.1.0 line that recorded an
`--ignore-snapshots` pass as unfiltered still matches its code. When this code's only match is such a line, `verify`
prints `stale: run <id> was recorded under an older e2e-rail verification policy (<n|none> < 2); run it again`
(`--json`: `rejected: { runId, why: 'policy' }`). Upgrading e2e-rail invalidates earlier lines once: run a full pass
again. `measure` and `shard plan` still read durations from them.

`verify` answers "has exactly this code passed?" from the ledger: only runs of this app, in this mode, with this
fingerprint, that passed and were not filtered count. `--require full` wants a full run or a complete shard set;
`--require selected` also takes a selected run made by `run --selection` (it prints
`verified: selected@<run-id> (selection <id>[, shadowed]) (<age>)`) while its `selections/<id>.json` exists, was
computed for the code the run tested, names the commit the run tested as its head, and still writes the list the run
read (a `select --add` after the run needs a
new run); an ad-hoc `--test-list` run or a `measure workers` run does not count. A rerun never counts. Preview mode rebuilds a missing or stale dist
(older than any file git knows) before it runs; `--no-build` refuses instead.

## Commands

| Command | Options | Prints · exit |
| --- | --- | --- |
| `init` | `--personal` · `--force` | writes `e2e-rail.config.mjs` · `.gitignore` lines · suggested scripts · 0 (`--personal`: the config in `~/.e2e-rail/<repo>/`, `.git/info/exclude` lines) |
| `status` | `--app <name>` · `--json` | config and ledger · `code <id> · head <sha> · clean · trust <t> · streak <s>/<n>` · per app the verification per mode and `reach` (files E2E can reach since its last green) · the selection and its review · 0 |
| `map` | `--app <name>` · `--check` · `--explain <spec>` | `app <name>: <n> specs indexed · …` · with `--check`: `graph:`, `verdict:`, `unmapped: <u>/<n> (<p>%)` · 0 |
| `select` | `--app <name>` · `--base <ref>` (or `last-green`) · `--head <ref>` · `--no-uncommitted` · `--json` · `--add <spec>` · `--remove <spec>` · `--reason <text>` · `--review-done` | the table `app  mode  specs  unmapped  reasons` · `selection.json` · `test-list.<app>.txt` · 0 partial · 10 full · `--review-done --reason <text>`: `reviewed: selection <id> · <text>` · 0 |
| `run` | `--app <name>` · `--full` · `--selection [id]` · `--test-list <file>` · `--last-failed` · `--mode dev\|preview` · `--workers N` · `--project <name>` · `--shard i/n` · `--blob` · `--no-lock` · `--no-build` · `-- <playwright args>` | `run-id <id> · kind <kind> · rc <rc> · <ms>ms · failures <n>` · `failed:` lines · `filtered: …` · `shadowed: …` · `reused: run <id> — …` (nothing ran: see Locks) · Playwright's exit code (1 when a test list matched nothing) |
| `verify` | `--app <name>` · `--mode dev\|preview` · `--require full\|selected` · `--max-age <min>` · `--json` | `verified: …` 0 · `stale: …` 20 · `insufficient: …` 21 |
| `shadow` | `record --run <run-id> [--app <name>]` · `status` · `promote` · `demote` | `shadow: <run-id> hit\|miss\|trivial\|unpaired · streak <s>/<n>` · `trust <t> · streak <s>/<n> · promotable <yes\|no>` · 0 |
| `measure` | `--app <name>` · `slowest [-n N]` · `retries [--last N]` · `time [--last N]` · `workers <1,2,4> --test-list <file> [--mode dev\|preview]` | tables · `time`: `full runs: … · repeat after a pass: … · same tree, other head: …` · 0 |
| `shard` | `--app <name>` · `plan --count N [--from-run <run-id>] [--include <spec>] [--mode dev\|preview]` · `merge --dir <blob dir> [--mode dev\|preview]` | `manifest:` and `shard <i>/<n>` lines · `merge: rc <rc> · html … · complete: yes\|no` · merge-reports' exit code |
| `lock` | `status` · `reap` · `run <heavy\|light> -- <command…>` | holders · reaped locks · the command's exit code (127 if it cannot start) |
| `hook` | `turn-start` · `stop` · `post-bash` | for runtime hooks: reads the event as JSON on stdin, prints a hook decision or nothing · always 0 |

Global: `--version`, `--help`, `<command> --help`. Every error is one `e2e-rail: <message>` line on stderr: exit 2 for
bad usage, 1 for anything else. Run-shaping options are first-class flags; after `--` the CLI refuses `--shard`,
`--test-list`, `--test-list-invert`, `--last-failed`, `--last-failed-file`, `--list`, `--only-changed`, `--reporter`,
`--output`, `-c`, `--config`, `--ui`, `--debug` and `--run-agents` before anything runs. After `--` only `--headed`,
`--quiet`, `--trace <mode>`, `--repeat-each <n>`, `--fail-on-flaky-tests`, `--forbid-only`, `--fully-parallel`,
`--max-failures <n>`, `-x` and `-j`/`--workers <n>` leave a run what its kind says. Anything else there — a test
filter (`-g`, `-G`, `--grep`, `--grep-invert`, `--project`, a file), an option that skips or relaxes a check
(`--ignore-snapshots`, `-u`, `--retries`, `--timeout`, `--no-deps`, `--pass-with-no-tests`, …) or an option e2e-rail
does not know — makes the run filtered, as `--project` does: it prints `kind full (filtered)` and
`filtered: <options> narrow or relax the run; not a verification`, and never verifies or moves last-green.
`run --selection` on a selection that writes no
test-list line for the app prints `<app>: nothing selected (partial, 0 specs)` (or `…, <n> spec(s), 0 test-list lines`
when no selected spec has a Playwright project), runs nothing and records nothing. A run from a test list (a
selection, a shard plan or `--test-list <file>`) whose list matches no test is recorded as a failure (rc 1,
`failed: test list matched no tests`) although Playwright exits 0 there; so is one with a line that matches nothing
(`failed: test list line matched no tests: <line>`), unless the run is filtered (narrowed on purpose).
On Playwright 1.56–1.57, whose `--test-list` matches a line only on a whole title path, e2e-rail lists the tests
first and hands Playwright one such line per test the list covers (`.e2e-rail/reports/<run-id>.test-list.txt`, deleted after the run); the
list itself, and the check above, stay as written.
`run --selection` computes a selection again from the same base and uncommitted setting up to HEAD, and runs the new
one, when it was computed for other code (files changed since `select`:
`selection <old> was for other code — reselected as <new>`), made up to a head that is not HEAD
(`selection <old> was made up to <head>, not HEAD — reselected as <new>`), or left uncommitted work out of a tree that
has some (`selection <old> left out uncommitted work in a tree that is not clean — reselected as <new>`); it carries
over the `--add`s, not the `--remove`s, and the new selection runs; it becomes the current selection only when the run used
the current one (`run --selection <id>` of another selection writes `selections/<new>.json` alone). The same base is
the commit the selection stored; a selection written by 0.2.0 or earlier stored the name it was given (`HEAD`, a
branch), which may name a newer commit by now, so it is reselected with no base, in full
(`selection <old> stored its base by name ("<ref>"), which may have moved — reselected in full`). Each selection
run hands Playwright a list file of its own (`.e2e-rail/reports/<selection>.<app>.<pid>.test-list.txt`, deleted
afterwards). If the code changes while the run waits for the lock,
it stops with `the code changed while waiting for the lock (selection <id> no longer matches); run it again` and
records nothing.
`select --review-done --reason "<what the impact check found>"` records the check on the current selection, bound to
its code and its test list; an `--add` after it, or any code change, makes it stale. `run --selection` prints
`review: ok (<reason>)`, `review: none — …` or `review: stale (<code|list|version>) — …`, and a reselection prints
`not carried over: the review of selection <old> …`. The record says the check was made for this code, not that it
missed nothing: the shadow counts misses.

## Shadow mode

The selector earns trust before it replaces the full suite. `.e2e-rail/state.json` starts at `trust shadow`. While it
does, every selected run is recorded and printed as `shadowed`, and `select --remove` is refused.

At the end of a round: compute `select` on the exact code the integration full run tests, run the full suite, then
`pnpm exec e2e-rail shadow record --app <app> --run <run-id>`. The run is paired with the selection made for the same
`codeId`: `hit` (every failed spec was selected, so a passing run is a hit) adds one to the streak; `miss` resets it
and names the missed specs; `trivial` (the selection was full) and `unpaired` (no selection for this code) leave it
alone. Filtered, rerun, selected and shard runs are refused, and so are a failed run with no recorded failure and a
run recorded under an older verification policy (`… was recorded under an older e2e-rail verification policy …`). When
`shadow status` prints `promotable yes`, a human may run `shadow promote`; nothing promotes automatically.
`shadow demote` returns to shadow with streak 0. A `state.json` written under an older verification policy reads as
streak 0 with no records (trust is kept), and `shadow status` says
`streak reset: earlier records were made under an older verification policy` until the next `shadow record`.
Shadow mode costs nothing: the full run happens anyway.

### Seeded-failure drill

A streak counts what the selection caught; a drill shows that it catches a real break. During the shadow period, in a
scratch worktree, never in the tree you work in: a branch switch carries uncommitted edits both ways (the break stays in
your files and your own uncommitted work is overwritten), and a drill's `select` and `run` would overwrite the real
selection and ledger. Note a hash of the original state (HEAD, `git diff HEAD --binary`, the staged diff, the untracked
list), then `git worktree add --detach "$DRILL" HEAD`, apply your uncommitted work there as a patch
(`git diff HEAD --binary`) and copy the untracked files. Run every drill command there with `E2E_RAIL_LEDGER_DIR` set
to a scratch ledger (a copied config with an absolute `ledger.dir` still names the real one), and check that
`e2e-rail status` shows that ledger before anything is selected. In the scratch tree, pick a recent change and break the code it touches so that a spec that should be selected
fails. Run `select --app <app> --base <base>` and check that the spec is in the selection, with a reason naming the
broken file; then `run --app <app> --selection` must fail. A selection without the spec, or a passing run, is a
selector miss to fix like a shadow miss. Plant a failure in an UNRELATED spec as well: the full run fails and, paired
with the selection, shows as a miss. That is expected; a miss resets the streak only when the failure is genuine, so a
drill's runs are never recorded with `shadow record`. Clean up, also after a failure or an interrupt:
`git worktree remove --force "$DRILL"` and `git worktree prune`, then compare the original state with the hash from
before. The `e2e-rail:shadow` skill spells out every command.

## Locks, workers and sharding

**Lock.** One lock serves the whole machine (every repository and worktree), in a private 0700 directory under the
temp dir; `E2E_RAIL_LOCK_DIR` moves it. Full and shard runs, runs without a worker count, and `measure workers` take
the exclusive heavy lock; other runs share two light slots. Requests publish monotonic-clock tickets and enter in
ticket order. A ticket leaves the queue when its request claims a lock: consecutive lights can share the slots;
a heavy waits for earlier running lights to finish and blocks later arrivals. A heavy driver that releases and
immediately asks again queues behind requests already waiting. Existing holders are never interrupted, so wait time
depends on the work ahead and polling, not a fixed number of seconds. `timeoutMs` still bounds an acquisition when set.
Tickets are removed on acquisition, timeout, error or process exit; a killed request is reaped just like a killed
holder (an ownerless ticket gets the same 10-second grace). All contenders need 0.2.3 or newer for fairness: older
processes share the same exclusion locks but do not observe the queue. Update idle runners; do not delete live locks.
`pnpm exec e2e-rail lock status` shows the holders and waiting requests, `lock reap` removes orphan locks and tickets, and
`lock run heavy -- <command>` wraps any other command in the same lock.

**Joining an identical run (0.4.0, environment since 0.4.1).** A run that waited for the lock reads the ledger once it
holds it. When an identical request — same app, mode and kind, the same code (fingerprint), test list, selection,
shard, project, workers, `--blob` and passthrough, and the same environment — finished while it waited, it runs
nothing, prints
`reused: run <id> — an identical run (same code, mode, options and environment) finished while this one waited for the lock; nothing ran again`
above that run's summary line, and exits with that run's rc. It writes nothing: `verify` counts the one line there
is. A failure is passed on as it is. An interrupted run (rc 128 or more), a run that finished before the request was
made (running it again is the caller's choice; the ledger's order decides that, never a timestamp), a `--last-failed` rerun, a `measure workers` run and a filtered run are
never taken. A run holds the lock until its ledger line is written, so the next one finds it. Joining reads this work
tree's ledger only and needs the e2e-rail lock: `--no-lock` runs (under another lock) never join. The environment is
every variable Playwright inherits plus the app's `run.env` and mode env (also when the config computes them from the
environment) and the Node binary, compared as an HMAC under a random key kept in the private lock dir (`env.key`): no
value is written, and the digest (`envDigest`) means nothing on another machine. Without that key nothing joins. Lines
written before 0.4.1 (0.3.x, and 0.4.0, which joined across environments) record no environment and are never taken.

**Time.** `measure time [--last N]` prints, per run, the lock wait, the preview build, Playwright and the total, and
`unknown` where a line does not say (written before 0.4.0, or a `--no-lock` run that may have waited under another
lock). Below the table, `full runs: <n> · repeat after a pass: <n> (<time>) · same tree, other head: <n> (<time>)`
counts full runs of code that had already passed in full (what `verify` before a run and joining save) and full runs
of a commit whose tree an earlier full pass had tested under another commit (what reusing a result across commits
would save; e2e-rail does not reuse it). Measure before you build anything that skips a run. Only ledger lines are
measured: a preview build that failed and a run that joined another write none.

**Workers.** e2e-rail never chooses a worker count. `pnpm exec e2e-rail measure workers 1,2,4 --test-list <file>`
runs the same list once per count, each under the exclusive lock, and prints wall time, failures, retries and load.
A human writes the winner into `run.workers` (`local`, `ci`; CI defaults to 1).

**Sharding.** Native: each job runs `pnpm exec e2e-rail run --app <app> --full --shard <i>/<n> --blob`. Planned:
`pnpm exec e2e-rail shard plan --app <app> --count <n>` splits the tests Playwright lists now by measured durations
(longest first, onto the lightest shard; untimed specs weigh the median) into `.e2e-rail/shards/<app>/<i>.txt` plus
a `manifest.json` holding each list's sha256; each job then runs
`run --test-list .e2e-rail/shards/<app>/<i>.txt --shard <i>/<n>`. A list run with another index or count, edited, or
from another app's plan is refused. `shard merge --dir <blob dir>` merges the blob reports into one HTML report and
prints `complete: yes` only when every shard of ONE split passed on this exact code: all native `i/n` of one `n`, or
every list of one plan made for this code. Only then does `verify` count the set as a full run.

## CI templates

In `templates/ci/` (copy them; e2e-rail does not install them):

- `github-actions-shard.yml` — build once, a matrix of native shards (`run --full --shard <i>/<n> --blob`), then a
  merge job that appends the shards' ledger lines and runs `shard merge` and `verify --require full`. A commented
  variant plans the shards in a job of its own and hands `.e2e-rail/shards/<app>/` to the matrix.
- `codebuild-batch.yml` — the same shape as a CodeBuild batch `build-graph`, handing dist, blob reports and ledger
  lines over through S3.
- `buildspec-snippet.yml` — the shadow-period gate: `select --base last-green` (or `$E2E_BASE`), then
  `run --full --mode preview`, then `shadow record --run <run-id>` with the run id taken from the summary line;
  `.e2e-rail/` stays in the build cache.

A file downloaded into the work tree changes the fingerprint, so the templates put downloads under `$RUNNER_TEMP` or a
temp dir and ledger lines into `.e2e-rail/`, which the fingerprint ignores.

## Configuration

`e2e-rail.config.mjs` at the repository root. Paths are relative to the app root unless noted; unknown keys warn.

| Key | Default | Meaning |
| --- | --- | --- |
| `apps[].name` · `root` · `playwrightConfig` | required | app name, its directory (repo-relative), its Playwright config (must exist) |
| `specDir` · `supportDirs` | `e2e` · `[<specDir>/support]` | specs; helpers the specs import (a change there runs the app in full) |
| `srcDir` · `tsconfig` · `main` | `src` · `tsconfig.json` · detected | source root; the tsconfig whose `paths` resolve aliases; the app entry when not `src/main.*` or `src/index.*` |
| `adapter.name` | required | `react-router-lazy` or `manual` |
| `adapter.routeFiles` · `basePath` · `map` | `[]` · `''` · `{}` | route-table globs (needed to narrow); the prefix the router adds; for `manual`: `{ '<route>': ['src/…'] }` |
| `adapter.unreadable` | `[]` | route modules (app-relative files) the adapter must not read: a spread or identifier from one passes unread and yields no entry; each must be matched by a `tiers.full` glob, so an edit to it runs the app in full (`map --check` lists them as `~`) |
| `apiPrefix` · `alwaysRun` | `/api` · `[]` | API URL prefix read from source literals; spec slugs that run in every selection |
| `tiers.full` · `tiers.ignore` | support dirs, Playwright config, `package.json` · unit tests under `srcDir` (`<srcDir>/**/*.test.ts`, `*.test.tsx`, `*.spec.ts`, `*.spec.tsx`) and `**/*.md` | globs that run the app in full · that never trigger a run (a test file under `specDir` is never ignored: Playwright runs `*.test.*` too) |
| `run.preview` | none | `{ build: '<command>', dist: '<dir>' }` for `--mode preview` |
| `run.workers` · `run.modeEnv` · `run.env` · `run.port` | `{ ci: 1 }` · `{}` · `{}` · none | measured worker counts; env per mode; env for every run (e2e-rail injects none); informational |
| `shared` · `ignore` | `[]` · `['**/*.md', 'docs/**']` | repo-relative globs that run every app in full · that never trigger a run |
| `shadow.promoteAfter` · `ledger.dir` | `3` · `.e2e-rail` | hits in a row before `promotable yes`; the ledger directory (gitignored) |

A monorepo app as adopted (184 route entries, 0 unresolved):

```js
export default {
  apps: [
    {
      name: 'bfm',
      root: 'apps/bfm',
      playwrightConfig: 'playwright.config.ts',
      tsconfig: 'tsconfig.app.json',            // the referenced config with `paths`; tsconfig.json is solution-style
      adapter: {
        name: 'react-router-lazy',
        routeFiles: ['src/features/**/routes.tsx', 'src/routes/router.tsx'],
        basePath: '/app',
        // a route group the router spreads but a helper builds (`table.map(…)`): not read, and under tiers.full
        unreadable: ['src/routes/mps-shell-switch.tsx'],
      },
      tiers: {
        full: ['src/routes/**', 'src/components/layout/**', 'src/stores/**', 'src/lib/api/**'],
      },
      run: {
        preview: { build: 'pnpm -F bfm build', dist: 'dist' },
        modeEnv: { preview: { E2E_PREVIEW: '1' } },
      },
    },
  ],
  shared: ['packages/**', 'pnpm-lock.yaml', 'tsconfig*.json'],
};
```

## Limits

Static analysis can still narrow wrongly in these cases. Each has a mitigation, and shadow mode counts what slips
through before anyone trusts a selection.

- **Autopilot is a request, not a guarantee.** The Stop hook asks once per turn; whether the agent then runs the flow
  is up to the model, and the hook does not run a test itself. Codex has no such hook. What is enforced is that no
  run outside the ledger counts and that `verify` decides what passed.
- **Runtime string navigation and click-only flows** (`navigate('/x')`, a page reached only by clicking): the import
  graph does not follow them. Put the shell and router in `tiers.full`; the impact-analyst checklist looks for them.
- **`import.meta.glob(…, { base })` and `(import.meta as any).glob`**: not resolved as edges. Add the globbing
  module's directory to `tiers.full`; the impact-analyst checklist asks about them.
- **A Vite `resolve.alias` that tsconfig `paths` does not mirror**: imports through it are invisible. Mirror every
  alias in `paths`; the impact-analyst checklist asks about them.
- **Route arrays built by helper calls** and **modules used as `errorElement`**: the adapter may not read them as
  route entries. A const set to a call of a function declared in the same route file is read when every `return` of
  that function is an array of route object literals or a `?:` of them, `[]` included (an env gate); any other
  helper-built list is unresolved and runs the app in full until it is a const array literal, or until its module is
  listed in `adapter.unreadable` (then nothing in it is read: the module must be under `tiers.full`, which is what
  keeps its routes from vanishing, and `select` narrows every other change as usual). List the modules used
  as `errorElement` in `tiers.full`.
- **API globs that only constrain a URL tail** (`**/items`): a source literal with a dynamic tail
  (`/api/orders/${id}/items` is read as `/api/orders/*`) is not matched against them, so a spec that mocks only the
  tail is not selected on the API axis. Write mock globs with the path prefix (`**/api/orders/**`); the
  impact-analyst checks services and their mocks.
- **Gitignored build inputs** (e.g. `.env.local`) and **already-committed deletions** do not mark `dist` stale.
  Rebuild after changing them (or delete `dist`), so preview mode builds again.
- **Projects chosen by environment**: the spec index lists tests in the dev environment (`run.env` + `run.modeEnv.dev`).
  A Playwright config whose projects or `testDir` depend on the env (for example on `run.modeEnv.preview`) can list
  other projects in preview, so a selection run with `--mode preview` may miss a preview-only project (a line for a
  project preview does not have fails the run instead). `shard plan --mode preview` lists in the preview env. Keep the
  project set independent of the mode, or gate preview with `run --full`.
- **A result is never reused across commits.** A commit whose tree is the one an earlier full pass tested (an empty
  commit, a rebase that changed nothing) still needs its own run, and a selection from that pass selects nothing, which
  verifies nothing. `measure time` counts how often that happens (`same tree, other head`).
- **`--base last-green` takes the newest clean full pass in ANY mode**: a commit that passed in dev but would fail in
  preview can become the base of a selection you then run with `--mode preview`. The header names the run and its
  mode (`base <sha7> (last-green: run <id>, <mode>)`). To diff from a commit verified in preview, pass that commit's
  SHA (`verify --mode preview` prints it as `last verified head`).

These shapes never narrow wrongly, but they always run the app in full (measured on the sample app):

- **A route table written as `export default [...]` and spread from another route file**
  (`import cartRoutes from './routes'` … `children: [...cartRoutes]`): the adapter follows only `const` arrays.
  `map --check` prints `! src/router.ts:6: spread of 'cartRoutes' is not a const array literal declared in this file or
  in a file routeFiles covers (imported from '@/features/cart/routes')` and
  `verdict: every src change will run full: the react-router-lazy adapter could not read 1 route definition(s) …`;
  `select` prints `adapter-unresolved:…`. Export it as `export const cartRoutes = [...]`.
- **A leaf whose page is a local `lazy()` const or an arrow**: `const Page = lazy(() => import('./Page'))` used as
  `Component: Page` or `element: <Page />`, and `Component: () => <Page …/>`. The route gets no entry. `map --check`
  prints no `!` line (the `route entries` count is one short of the routes, and the verdict can still say
  `narrowing possible`); an edit to that page climbs through the route table to the app entry, so `select` prints
  `graph-shell:<page file>`. Use the route's `lazy` field or `Component:` with an imported page.
- **Non-code files under `srcDir`** (`.css`, `.svg`, `.json`, …): they are not in the import graph. `map --check` says
  nothing about them; an edit makes `select` print `graph-unresolved:<file>`.

The fingerprint's `config` field hashes `e2e-rail.config.mjs` and the app's Playwright config only, not the local
modules `playwright.config.ts` imports. An edit to such a module still moves `head`, `diff` or `untracked` (so
`verify` is stale, and `differing` names those, not `config`). A gitignored file it reads (an env file, for example) is not covered at all:
run the suite again after changing one, since `verify` cannot see it. Nor does the fingerprint cover the process
environment: a pass under one target server, account or feature flag verifies the same code under another. Run the
suite again after changing them. (Joining a waiting run does compare the environment, since it skips a run that was
asked for.)

On Playwright 1.56–1.57 a `--test-list` line has to spell a test's whole title path, and a title that holds `›` or a
line break, starts or ends with whitespace, or is empty cannot be spelled. A spec with such a test never runs from a list: every selected run of
it fails (`failed: test list line matched no tests: <line>`), and a shard plan that holds it never completes. Use
Playwright ≥ 1.58, where a line names the file, or rename the test.

## Plugin layer

| Skill | When | What it enforces |
| --- | --- | --- |
| `e2e-rail:autopilot` | after a code change, unasked (or when the Stop hook asks) | `status`, then select with the impact check and `--review-done`, `run --selection`, at most two diagnose-and-fix rounds that keep the evidence, `verify`, the report; or one line `E2E: not verified — <why>` |
| `e2e-rail:init` | a repo without e2e-rail | personal or project mode, `init`, a config review, `map --check`, the unmapped share |
| `e2e-rail:select` | before running E2E on a change | `select`, the impact-analyst check, `--add` with `--reason`, the selection block |
| `e2e-rail:gate` | running and reporting | `run`, then `verify` in the same mode; the fixed report; reruns and filtered runs are never a full pass |
| `e2e-rail:measure` | slow or flaky suites | slowest and retries, a trace split, `measure workers`, then shards |
| `e2e-rail:shadow` | the end of a round | `shadow record`, `shadow status`, promotion proposed to a human, never automatic |

The selection block every selected run carries:

```text
change:   order search filter (src/features/orders/OrderSearchFilter.tsx +2 more)
selected: orders · order-detail (reasons: route:orders ← OrdersPage.tsx · api:**/api/orders/** ← /api/orders/list)
added:    none      removed: none
mobile:   orders
review:   ok (impact-analyst: no additions)
unmapped: 1 (map --check lists them)
final:    full run in the integration step · trust shadow
```

`e2e-impact-analyst` (Claude Code, read-only: Read, Grep, Glob, Bash) checks what the graph cannot see — string
navigation, modal openers, services without API literals, fixtures outside `supportDirs`, runtime routes, URL state,
mobile branches — and returns only `--add` candidates with reasons, never removals. Codex runs the same checklist
from `references/impact-analyst.md`. The SessionStart doctrine (`hooks/doctrine.md`) keeps seven rules in every
session, the first of which starts the autopilot flow after a code change.

## Development

```sh
npm test               # node:test, no dependencies; includes the plugin-layer checks
npm run test:contract  # against real Playwright (E2E_RAIL_CONTRACT=1)
npm run sync:codex     # mirror skills/, references/ and hooks/doctrine.md into plugins/e2e-rail/
```

`skills/` is canonical; the Codex package copy must match it (a test fails otherwise). The design and the plans are in
`docs/superpowers/`.

## License

MIT © 2026 Seungho
