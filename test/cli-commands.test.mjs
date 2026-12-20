import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from '../src/config.mjs';
import { acquire } from '../src/lock.mjs';
import { codeIdOf, testListLines } from '../src/select.mjs';
import { sha256 } from '../src/util/hash.mjs';
import { execCapture } from '../src/util/exec.mjs';
import { GATED_STUB, makeTempRepo } from './helpers.mjs';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'e2e-rail.mjs');

// The binary as skills and CI call it, with CI removed from the environment (select and run defaults follow CI).
// `out` is stdout + stderr; assertions about which stream a line goes to use `stdout` / `stderr`.
function cli(cwd, args, env = {}, entry = bin) {
  const { CI: _ci, ...base } = process.env;
  const r = spawnSync(process.execPath, [entry, ...args], { cwd, encoding: 'utf8', env: { ...base, ...env } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, out: `${r.stdout}${r.stderr}` };
}

// A temp copy of the fixture with its own private lock dir (E2E_RAIL_LOCK_DIR): no test touches the machine lock.
function withRepo(fn) {
  const { root, cleanup } = makeTempRepo('sample-app');
  const lockRoot = mkdtempSync(path.join(tmpdir(), 'e2e-rail-cli-lock-'));
  const run = (args, env = {}) => cli(root, args, { E2E_RAIL_LOCK_DIR: lockRoot, ...env });
  try {
    return fn({ root, run, lockRoot, at: (rel) => path.join(root, rel) });
  } finally {
    rmSync(lockRoot, { recursive: true, force: true });
    cleanup();
  }
}

function withEmptyDir(fn) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'e2e-rail-cli-empty-')));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const commit = (root, files) => {
  execCapture('git', ['add', '--', ...files], { cwd: root });
  execCapture('git', ['commit', '-qm', 'change'], { cwd: root });
};
const ledgerLines = (root) => {
  const abs = path.join(root, '.e2e-rail/ledger.jsonl');
  return existsSync(abs) ? readFileSync(abs, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};
const TABLE_EDIT = 'export const Table = (rows: unknown[]) => rows.length + 1;\n';
const RUN_ID = /run-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}/;

test('dispatch: no args → usage on stderr (2); --help/-h → stdout (0); -v; prototype keys are unknown commands', () => {
  withEmptyDir((dir) => {
    const none = cli(dir, []);
    assert.equal(none.code, 2);
    assert.equal(none.stdout, '');
    assert.match(none.stderr, /usage: e2e-rail <command>/);
    for (const flag of ['--help', '-h']) {
      const r = cli(dir, [flag]);
      assert.equal(r.code, 0, flag);
      assert.equal(r.stderr, '');
      assert.match(r.stdout, /usage: e2e-rail <command>/);
      for (const name of ['init', 'map', 'select', 'run', 'verify', 'shadow', 'measure', 'shard', 'lock']) assert.match(r.stdout, new RegExp(`^ {2}${name} `, 'm'));
    }
    const v = cli(dir, ['-v']);
    assert.equal(v.code, 0);
    assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+$/);
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const r = cli(dir, [name]);
      assert.equal(r.code, 2, name);
      assert.match(r.stderr, new RegExp(`unknown command: ${name}`));
    }
    const help = cli(dir, ['run', '--help']);
    assert.equal(help.code, 0, help.out);
    assert.match(help.stdout, /^usage: e2e-rail run .*--selection \[id\]/);
  });
});

test('errors: one `e2e-rail: <message>` line on stderr with exit 1, never a stack; usage errors exit 2', () => {
  assert.equal(new ConfigError('x').name, 'ConfigError');
  withEmptyDir((dir) => {
    const r = cli(dir, ['map']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.stderr, /^e2e-rail: e2e-rail\.config\.mjs not found in .*Run `e2e-rail init` first\.\n$/);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  });
  withRepo(({ root, run }) => {
    const p = run(['run', '--full', '--no-lock', '--', '--reporter=html']);
    assert.equal(p.code, 1, p.out);
    assert.match(p.stderr, /^e2e-rail: --reporter cannot be passed through to Playwright/);
    assert.doesNotMatch(p.stderr, /e2e-rail: e2e-rail:/);
    assert.doesNotMatch(p.stderr, /\n\s+at /);
    assert.deepEqual(ledgerLines(root), []);

    const unknownApp = run(['verify', '--app', 'nope']);
    assert.equal(unknownApp.code, 1);
    assert.match(unknownApp.stderr, /^e2e-rail: unknown app nope\n$/);

    for (const args of [
      ['run'], ['run', '--full', '--selection'], ['run', '--full', '--shard', '3/2'], ['run', '--full', '--workers', 'x'],
      ['run', '--full', 'e2e/orders.spec.ts'], ['run', '--full', '--mode', 'staging'], ['run', '--test-list'],
      ['select', '--bogus'], ['select', '--add', 'e2e/cart.spec.ts'], ['select', '--reason', 'x'], ['select', '--', 'x'],
      ['verify', '--require', 'all'], ['verify', '--max-age', 'soon'], ['map', '--app'], ['init', 'extra'],
      ['shadow'], ['shadow', 'record'], ['shadow', 'status', '--run', 'x'], ['measure', 'fastest'], ['measure', 'workers', '1,x', '--test-list', 'l.txt'],
      ['shard', 'plan'], ['shard', 'merge'], ['lock'], ['lock', 'run', 'medium', '--', 'true'], ['lock', 'run', 'light'],
    ]) {
      const u = run(args);
      assert.equal(u.code, 2, `${args.join(' ')} → ${u.out}`);
      assert.match(u.stderr, /^e2e-rail: .+\nusage: e2e-rail \w+ /, args.join(' '));
    }
  });
});

test('init detects the playwright config, writes config and gitignore; map --check reports unmapped; --explain', () => withRepo(({ run, at }) => {
  rmSync(at('e2e-rail.config.mjs'));
  const r = run(['init']);
  assert.equal(r.code, 0, r.out);
  assert.ok(existsSync(at('e2e-rail.config.mjs')));
  const cfg = readFileSync(at('e2e-rail.config.mjs'), 'utf8');
  assert.match(cfg, /name: 'sample-app'/);
  assert.match(cfg, /root: '\.'/);
  assert.match(cfg, /playwrightConfig: 'playwright\.config\.ts'/);
  assert.match(readFileSync(at('.gitignore'), 'utf8'), /\.e2e-rail\//);
  // J2: the base comes from the ledger, never from a bare marker file
  assert.match(r.stdout, /^ {2}"e2e:select": "e2e-rail select --base last-green"$/m);
  assert.doesNotMatch(r.stdout, /cat \.e2e-rail/);
  assert.match(r.stdout, /^ {2}"e2e:verify": "e2e-rail verify --require full"$/m, 'the template declares no preview build');
  assert.match(r.stdout, /next: e2e-rail map --check/);
  // The template's .tsx route-table globs match nothing here; left in, each would be an adapter `unresolved` (full).
  assert.match(cfg, /routeFiles: \['src\/\*\*\/routes\.ts', 'src\/router\.ts'\]/);
  assert.match(r.stdout, /adapter\.routeFiles: src\/\*\*\/routes\.ts, src\/router\.ts \(template globs that match no file were left out\)/);

  const m = run(['map', '--check']);
  assert.equal(m.code, 0, m.out);
  assert.match(m.stdout, /^app sample-app: 4 specs indexed · \d+ route entries · adapter unresolved \d+$/m);
  assert.doesNotMatch(m.stdout, /matched no file/);
  assert.match(m.stdout, /graph: \d+ files · missing 0 · opaque 0 · main src\/main\.ts/);
  // The fixture nests its routes under '/app' and the generic template has basePath '': the verdict says why.
  assert.match(m.stdout, /verdict: every src change will run full: the react-router-lazy adapter could not read 2 route definition/);
  assert.match(m.stdout, /unmapped/);
  assert.match(m.stdout, /smoke\.spec\.ts/);
  assert.match(m.stdout, /^covered apps: sample-app$/m);

  const e = run(['map', '--explain', 'e2e/cart.spec.ts']);
  assert.equal(e.code, 0, e.out);
  assert.match(e.stdout, /routes.*cart/s);
  assert.equal(JSON.parse(e.stdout).spec, 'e2e/cart.spec.ts');
  const unknown = run(['map', '--explain', 'e2e/nope.spec.ts']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /^e2e-rail: e2e\/nope\.spec\.ts is not in the spec index of app sample-app/);
}));

test('init never overwrites a config without --force; ignores the ledger and Playwright output once, by git check-ignore', () => withRepo(({ run, at }) => {
  const before = readFileSync(at('e2e-rail.config.mjs'), 'utf8');
  // `/.e2e-rail` and `**/test-results` already ignore two of the four (no line equals the pattern we would write).
  writeFileSync(at('.gitignore'), 'argv.json\n/.e2e-rail\n**/test-results');
  const r = run(['init']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, /e2e-rail\.config\.mjs exists; left unchanged \(use --force to overwrite\)/);
  assert.equal(readFileSync(at('e2e-rail.config.mjs'), 'utf8'), before);
  // I3: the fixture's app declares run.preview, so the suggested run and verify both use preview mode
  assert.match(r.stdout, /^suggested package\.json scripts \(the app declares run\.preview: run and verify in the same mode\):$/m);
  assert.match(r.stdout, /^ {2}"e2e:run": {4}"e2e-rail run --selection --mode preview"$/m);
  assert.match(r.stdout, /^ {2}"e2e:verify": "e2e-rail verify --require full --mode preview"$/m);
  const gi = readFileSync(at('.gitignore'), 'utf8');
  assert.match(gi, /^\*\*\/test-results\n/m); // the missing final newline was added before the new block
  for (const p of ['playwright-report/', 'blob-report/']) assert.equal(gi.split('\n').filter((l) => l === p).length, 1, p);
  for (const p of ['.e2e-rail/', 'test-results/']) assert.ok(!gi.split('\n').includes(p), p);
  assert.match(r.stdout, /added to \.gitignore: playwright-report\/, blob-report\//);

  const again = run(['init']);
  assert.equal(again.code, 0, again.out);
  assert.equal(readFileSync(at('.gitignore'), 'utf8'), gi);
  assert.doesNotMatch(again.stdout, /added to \.gitignore/);

  const forced = run(['init', '--force']);
  assert.equal(forced.code, 0, forced.out);
  assert.match(forced.stdout, /wrote e2e-rail\.config\.mjs/);
  assert.notEqual(readFileSync(at('e2e-rail.config.mjs'), 'utf8'), before);
}));

test('init picks the referenced tsconfig that holds compilerOptions.paths when tsconfig.json is solution-style', () => withRepo(({ run, at }) => {
  writeFileSync(at('tsconfig.app.json'), readFileSync(at('tsconfig.json'), 'utf8'));
  writeFileSync(at('tsconfig.node.json'), JSON.stringify({ compilerOptions: { module: 'ESNext', noEmit: true }, include: ['build.mjs'] }));
  writeFileSync(at('tsconfig.json'), '// solution-style, as Vite writes it\n{ "files": [], "references": [{ "path": "./tsconfig.node.json" }, { "path": "./tsconfig.app.json" }] }\n');
  rmSync(at('e2e-rail.config.mjs'));
  const r = run(['init']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, /tsconfig\.json is solution-style.*using tsconfig\.app\.json/);
  assert.match(readFileSync(at('e2e-rail.config.mjs'), 'utf8'), /tsconfig: 'tsconfig\.app\.json'/);
  const m = run(['map', '--check']);
  assert.equal(m.code, 0, m.out);
  assert.match(m.stdout, /verdict: /);
}));

// Project mode as a package manager installs it: the CLI in the repository's node_modules, with no compiler of its own.
test('a host on TypeScript 7: init and map name the package to add, and borrow @typescript/typescript6 once it is there', () => withRepo(({ root, at, lockRoot }) => {
  const source = path.join(path.dirname(bin), '..');
  for (const rel of ['bin', 'src', 'templates', 'package.json']) cpSync(path.join(source, rel), at(`node_modules/e2e-rail/${rel}`), { recursive: true });
  const install = (name, body) => {
    mkdirSync(at(`node_modules/${name}`), { recursive: true });
    writeFileSync(at(`node_modules/${name}/package.json`), JSON.stringify({ name, version: '0.0.0' }));
    writeFileSync(at(`node_modules/${name}/index.js`), body);
  };
  const run = (args) => cli(root, args, { E2E_RAIL_LOCK_DIR: lockRoot }, at('node_modules/e2e-rail/bin/e2e-rail.mjs'));
  writeFileSync(at('tsconfig.app.json'), readFileSync(at('tsconfig.json'), 'utf8'));
  writeFileSync(at('tsconfig.json'), '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }\n');
  install('typescript', "module.exports = { version: '7.0.2', versionMajorMinor: '7.0' };");

  const blind = run(['init', '--force']);
  assert.equal(blind.code, 0, blind.out);
  assert.match(blind.stdout, /tsconfig not checked: .*@typescript\/typescript6.*--force/);
  const refused = run(['map', '--check']);
  assert.notEqual(refused.code, 0, refused.out);
  assert.match(refused.out, /no TypeScript with the compiler API found.*@typescript\/typescript6/);

  const real = createRequire(import.meta.url).resolve('typescript');
  install('@typescript/typescript6', `module.exports = require(${JSON.stringify(real)});`);
  const seen = run(['init', '--force']);
  assert.equal(seen.code, 0, seen.out);
  assert.match(seen.stdout, /using tsconfig\.app\.json/);
  const mapped = run(['map', '--check']);
  assert.equal(mapped.code, 0, mapped.out);
  assert.match(mapped.stdout, /verdict: /);
}));

test('map --check: one verdict per app — narrowing possible, or why every src change runs full', () => withRepo(({ run, at }) => {
  const ok = run(['map', '--check']);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.stdout, /^ {2}verdict: narrowing possible/m);
  assert.match(ok.stdout, /^covered apps: web$/m);
  const only = run(['map', '--check', '--app', 'web']);
  assert.equal(only.code, 0, only.out);
  assert.doesNotMatch(only.stdout, /covered apps/);

  // A manual adapter without routeFiles: a page climbs past the route table to main.
  const cfg = readFileSync(at('e2e-rail.config.mjs'), 'utf8');
  const manual = cfg.replace(/adapter: \{[^}]*\},/, "adapter: { name: 'manual', map: { '/app/cart': ['src/features/cart/CartPage.ts'] }, basePath: '/app' },");
  assert.notEqual(manual, cfg);
  writeFileSync(at('e2e-rail.config.mjs'), manual);
  const coupled = run(['map', '--check']);
  assert.equal(coupled.code, 0, coupled.out);
  assert.match(coupled.stdout, /verdict: every src change will run full: every route entry file reaches src\/main\.ts.*adapter\.routeFiles is empty/);

  // A broken internal import: no edge can be trusted.
  writeFileSync(at('src/lib/broken.ts'), "import { x } from './nope';\nexport const y = x;\n");
  const broken = run(['map', '--check']);
  assert.equal(broken.code, 0, broken.out);
  assert.match(broken.stdout, /graph: \d+ files · missing 1 · opaque 0/);
  assert.match(broken.stdout, /missing: src\/lib\/broken\.ts → \.\/nope/);
  assert.match(broken.stdout, /verdict: every src change will run full: 1 internal import/);
  assert.doesNotMatch(broken.stdout, /outside specDir/);

  // M10: a test file Playwright lists outside specDir is indexed unmapped and never read: map --check says so
  mkdirSync(at('other'));
  writeFileSync(at('other/outside.spec.ts'), "import { test } from '@playwright/test';\ntest('x', async () => {});\n");
  const list = JSON.parse(readFileSync(at('stub/list.json'), 'utf8'));
  list.suites.push({ title: 'outside.spec.ts', file: '../other/outside.spec.ts', suites: [],
    specs: [{ title: 'x', file: '../other/outside.spec.ts', tests: [{ projectName: 'chromium', status: 'skipped', results: [] }] }] });
  writeFileSync(at('stub/list.json'), JSON.stringify(list));
  writeFileSync(at('playwright.config.ts'), '// a second testDir\n', { flag: 'a' }); // what makes Playwright list it (and rebuilds the index)
  const outside = run(['map', '--check']);
  assert.equal(outside.code, 0, outside.out);
  assert.match(outside.stdout, /^ {2}warning: 1 tests outside specDir — set specDir to Playwright rootDir `e2e`$/m);
  assert.match(outside.stdout, /^ {4}outside: other\/outside\.spec\.ts$/m);
}));

test('select → run --selection → verify round trip with exit codes', () => withRepo(({ root, run, at }) => {
  const full = run(['select', '--base', 'nope']);
  assert.equal(full.code, 10, full.out);
  assert.match(full.stdout, /web\s+full/);
  const bare = run(['select', '--base']); // `--base $(cat <missing last-green>)`: no base is a full selection (spec §6)
  assert.equal(bare.code, 10, bare.out);
  assert.match(bare.stdout, /no-base/);

  writeFileSync(at('src/components/Table.ts'), TABLE_EDIT);
  const s = run(['select', '--base', 'HEAD']);
  assert.equal(s.code, 0, s.out);
  assert.match(s.stdout, /partial/);
  assert.match(s.stdout, /apps: web$/m);
  assert.match(s.stdout, /^test-list web: \.e2e-rail\/test-list\.web\.txt$/m);
  assert.ok(existsSync(at('.e2e-rail/test-list.web.txt')));

  const v0 = run(['verify']);
  assert.equal(v0.code, 20, v0.out);
  assert.equal(v0.stdout, 'stale: nothing verified yet (no passing full run or shard set of app web in dev mode)\n');

  const r = run(['run', '--selection', '--workers', '1', '--no-lock']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, /^run-id run-\S+ · kind selected · rc 0 · \d+ms · failures 0$/m);
  assert.match(r.stdout, /^shadowed: a selected run does not replace a full run while trust=shadow$/m);
  assert.equal(ledgerLines(root).at(-1).shadowed, true);
  const v1 = run(['verify']);
  assert.equal(v1.code, 21, v1.out);
  assert.match(v1.stdout, /^insufficient: /);
  // I4: the selected line names the selection the run came from and whether it ran while trust=shadow
  const vs = run(['verify', '--require', 'selected']);
  assert.equal(vs.code, 0, vs.out);
  const selId = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8')).id;
  assert.equal(vs.stdout, `verified: selected@${r.stdout.match(RUN_ID)[0]} (selection ${selId}, shadowed) (just now)\n`);
  const vj = JSON.parse(run(['verify', '--require', 'selected', '--json']).stdout);
  assert.deepEqual([vj.kind, vj.selectionId, vj.shadowed], ['selected', selId, true]);

  const f = run(['run', '--full', '--no-lock']);
  assert.equal(f.code, 0, f.out);
  assert.match(f.stdout, /kind full/);
  assert.doesNotMatch(f.stdout, /shadowed/);
  const v2 = run(['verify']);
  assert.equal(v2.code, 0, v2.out);
  assert.match(v2.stdout, /^verified: full@run-/);
  assert.equal(v2.stdout.trim().split('\n').length, 1);
  const json = run(['verify', '--json']);
  assert.equal(json.code, 0);
  const j = JSON.parse(json.stdout);
  assert.equal(j.status, 'verified');
  assert.equal(j.runId, f.stdout.match(RUN_ID)[0]);
  const old = run(['verify', '--max-age', '0']);
  assert.equal(old.code, 20, old.out);
  assert.match(old.stdout, /older than --max-age 0/);

  const runId = f.stdout.match(RUN_ID)[0];
  const sh = run(['shadow', 'record', '--run', runId]);
  assert.equal(sh.code, 0, sh.out);
  assert.match(sh.stdout, /hit · streak 1\/2/);
  const st = run(['shadow', 'status']);
  assert.match(st.stdout, /streak/);
  assert.match(st.stdout, /^trust shadow · streak 1\/2 · promotable no$/m);
  assert.match(st.stdout, new RegExp(`${runId} hit`));

  writeFileSync(at('src/components/Table.ts'), 'export const Table = (rows: unknown[]) => rows.length + 2;\n');
  const v3 = run(['verify']);
  assert.equal(v3.code, 20, v3.out);
  // B: the full pass above had the Table edit uncommitted, so it vouches for that code only, never for a commit
  assert.equal(v3.stdout, 'stale: no passing run for this code · differing: diff · no full pass of a committed tree yet, so no base to narrow from\n');

  commit(root, ['src/components/Table.ts']);
  assert.equal(run(['run', '--full', '--no-lock']).code, 0);
  const head = execCapture('git', ['rev-parse', 'HEAD'], { cwd: root }).stdout.trim();
  writeFileSync(at('src/components/Table.ts'), TABLE_EDIT);
  const v4 = run(['verify']);
  assert.equal(v4.code, 20, v4.out);
  assert.equal(v4.stdout, `stale: no passing run for this code · differing: diff · last verified head ${head} · narrow with \`e2e-rail select --base ${head}\`\n`);
}));

test('a filtered full run says so: --project and --grep print kind full (filtered) and a filtered: line; a plain full run neither', () => withRepo(({ root, run }) => {
  const plain = run(['run', '--full', '--no-lock']);
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.stdout, /^run-id run-\S+ · kind full · rc 0 · \d+ms · failures 0$/m);
  assert.doesNotMatch(plain.stdout, /\(filtered\)/);
  assert.doesNotMatch(plain.stdout, /^filtered:/m);
  assert.equal(ledgerLines(root).at(-1).filtered, false);
  // A: whatever narrows or relaxes the run is named, e2e-rail's own --project included
  const cases = [
    [['--project', 'chromium'], '--project'], [['--', '--grep', 'cart'], '--grep'], [['--', '-Gcart'], '-G'],
    [['--', '--ignore-snapshots'], '--ignore-snapshots'], [['--project', 'chromium', '--', '--retries', '2', 'e2e/cart.spec.ts'], '--project --retries e2e/cart.spec.ts'],
  ];
  for (const [args, names] of cases) {
    const r = run(['run', '--full', '--no-lock', ...args]);
    assert.equal(r.code, 0, `${args.join(' ')} → ${r.out}`);
    assert.match(r.stdout, /^run-id run-\S+ · kind full \(filtered\) · rc 0 · \d+ms · failures 0$/m, args.join(' '));
    assert.ok(r.stdout.split('\n').includes(`filtered: ${names} narrow or relax the run; not a verification`), `${args.join(' ')} → ${r.stdout}`);
    assert.equal(ledgerLines(root).at(-1).filtered, true);
    assert.equal(run(['verify']).code, 0, 'the plain full run still verifies this code; the filtered ones changed nothing');
  }
  // neutral options leave a full run a full run
  const neutral = run(['run', '--full', '--no-lock', '--', '--headed', '-x', '--trace', 'on', '-j2']);
  assert.equal(neutral.code, 0, neutral.out);
  assert.match(neutral.stdout, /^run-id run-\S+ · kind full · rc 0 /m);
  assert.doesNotMatch(neutral.stdout, /^filtered:/m);
  // refused before anything runs
  const ui = run(['run', '--full', '--no-lock', '--', '--ui']);
  assert.equal(ui.code, 1, ui.out);
  assert.match(ui.stderr, /^e2e-rail: --ui cannot be passed through to Playwright/m);
}));

test('run --test-list that matches nothing is a failure (R56): rc 1, a failed: line without a test, the rootDir hint', () => withRepo(({ root, run, at }) => {
  writeFileSync(at('stub/report-empty.json'), JSON.stringify({ config: { rootDir: '<ABS_APP_DIR>/e2e' }, suites: [] }));
  writeFileSync(at('wrong.txt'), '[chromium] › e2e/orders.spec.ts\n');
  const r = run(['run', '--test-list', 'wrong.txt', '--no-lock'], { STUB_PW_REPORT: at('stub/report-empty.json') });
  assert.equal(r.code, 1, r.out);
  assert.match(r.stdout, /^run-id run-\S+ · kind selected · rc 1 · \d+ms · failures 1$/m);
  assert.match(r.stdout, /^ {2}failed: test list matched no tests$/m);
  assert.match(r.stderr, /^e2e-rail: test list matched no tests — check paths are relative to Playwright rootDir$/m);
  assert.equal(ledgerLines(root).at(-1).rc, 1);
  writeFileSync(at('lost.txt'), '[chromium] › orders.spec.ts\n[chromium] › renamed.spec.ts\n');
  const lost = run(['run', '--test-list', 'lost.txt', '--no-lock']);
  assert.equal(lost.code, 1, lost.out);
  assert.match(lost.stdout, /^ {2}failed: test list line matched no tests: \[chromium\] › renamed\.spec\.ts$/m);
  // I4: a passing ad-hoc test list is no selection's run: `verify --require selected` does not take it
  writeFileSync(at('ok.txt'), '[chromium] › orders.spec.ts\n');
  assert.equal(run(['run', '--test-list', 'ok.txt', '--no-lock']).code, 0);
  const v = run(['verify', '--require', 'selected']);
  assert.equal(v.code, 21, v.out);
  assert.equal(v.stdout, 'insufficient: this code has only selected run(s); --require selected needs a full run, a complete shard set or a selected run from `run --selection`\n');
}));

test('run --selection: test list rebuilt from the selection it reads ([id]); full selection runs full; 0 specs skips', () => withRepo(({ root, run, at }) => {
  const argvFile = at('argv.json');
  assert.equal(run(['select', '--base', 'HEAD']).code, 0); // nothing changed: partial with no spec
  const skip = run(['run', '--selection', '--no-lock'], { STUB_PW_ARGV_FILE: argvFile });
  assert.equal(skip.code, 0, skip.out);
  assert.equal(skip.stdout, 'web: nothing selected (partial, 0 specs)\n');
  assert.ok(!existsSync(argvFile), 'Playwright was not started');
  assert.deepEqual(ledgerLines(root), []);
  // I5: what counts is the test-list lines; a spec without a Playwright project writes none
  const selAbs = at('.e2e-rail/selection.json');
  const hand = JSON.parse(readFileSync(selAbs, 'utf8'));
  Object.assign(hand.apps.web, { rootDir: 'e2e', specs: [{ file: 'e2e/orders.spec.ts', projects: [], reasons: ['hand-made'] }] });
  writeFileSync(selAbs, JSON.stringify(hand));
  const noLines = run(['run', '--selection', '--no-lock'], { STUB_PW_ARGV_FILE: argvFile });
  assert.equal(noLines.code, 0, noLines.out);
  assert.equal(noLines.stdout, 'web: nothing selected (partial, 1 spec(s), 0 test-list lines)\n');
  assert.ok(!existsSync(argvFile), 'Playwright was not started');
  assert.deepEqual(ledgerLines(root), []);

  writeFileSync(at('src/components/Table.ts'), TABLE_EDIT);
  const sel1 = JSON.parse(run(['select', '--base', 'HEAD', '--json']).stdout);
  const lines1 = testListLines(sel1.apps.web);
  assert.ok(lines1.length > 0);
  // replaces selection.json; leaving the uncommitted edit out of a dirty tree runs the app full (H1), so no list
  assert.equal(run(['select', '--base', 'HEAD', '--no-uncommitted']).code, 10);
  assert.equal(existsSync(at('.e2e-rail/test-list.web.txt')), false);

  const r = run(['run', '--selection', sel1.id, '--no-lock'], { STUB_PW_ARGV_FILE: argvFile });
  assert.equal(r.code, 0, r.out);
  // G4: the run's own list file (never the shared test-list.<app>.txt another `select` may rewrite), gone afterwards
  assert.equal(existsSync(at('.e2e-rail/test-list.web.txt')), false, 'the current selection (full) still has no list');
  const argv = JSON.parse(readFileSync(argvFile, 'utf8'));
  const handed = argv[argv.indexOf('--test-list') + 1];
  assert.match(handed, new RegExp(`^${at('.e2e-rail/reports').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/${sel1.id}\\.web\\.\\d+\\.test-list\\.txt$`));
  assert.equal(existsSync(handed), false, 'deleted after the run');
  assert.equal(ledgerLines(root).at(-1).testListSha, sha256(`${lines1.join('\n')}\n`), 'it held the selection\'s list');
  const e1 = ledgerLines(root).at(-1);
  assert.equal(e1.kind, 'selected');
  assert.equal(e1.selectionId, sel1.id);

  const full = run(['select', '--base', 'nope']);
  assert.equal(full.code, 10);
  const fullId = full.stdout.match(/sel-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}/)[0];
  const rf = run(['run', '--selection', '--no-lock']);
  assert.equal(rf.code, 0, rf.out);
  assert.match(rf.stdout, new RegExp(`^web: selection ${fullId} runs this app in full \\(no-base\\); running the full suite$`, 'm'));
  assert.match(rf.stdout, /kind full/);
  const e2 = ledgerLines(root).at(-1);
  assert.equal(e2.kind, 'full');
  assert.equal(e2.selectionId, fullId);
  assert.doesNotMatch(rf.stderr, /warning/);

  writeFileSync(at('src/features/cart/services/cart.ts'), 'export const addToCart = () => 2;\n'); // edited after select
  const late = run(['run', '--selection', '--no-lock']);
  assert.equal(late.code, 0, late.out);
  // C: reselected from the same base (still none: full), and that selection is the one that ran
  const lateId = late.stdout.match(new RegExp(`^selection ${fullId} was for other code — reselected as (sel-\\S+)$`, 'm'))?.[1];
  assert.ok(lateId && lateId !== fullId, late.stdout);
  assert.match(late.stdout, new RegExp(`^web: selection ${lateId} runs this app in full \\(no-base\\); running the full suite$`, 'm'));
  assert.equal(ledgerLines(root).at(-1).selectionId, lateId);
  assert.equal(JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8')).id, lateId, 'the new selection is the current one');
}));

test('C (audit repro): run --selection on a selection made for other code reselects from the same base and runs what the newer change needs', () => withRepo(({ root, run, at }) => {
  const cartFails = { STUB_PW_FAIL_IF_LISTED: 'cart.spec.ts' }; // the stub fails a run whose test list names cart.spec.ts
  // select covers a change to the orders spec alone ...
  writeFileSync(at('e2e/orders.spec.ts'), '// touched\n', { flag: 'a' });
  const s = run(['select', '--base', 'HEAD']);
  assert.equal(s.code, 0, s.out);
  const old = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.deepEqual(old.apps.web.specs.map((x) => x.file), ['e2e/orders.spec.ts']);
  // ... then the cart service changes and breaks cart.spec.ts, which that selection never named
  writeFileSync(at('src/features/cart/services/cart.ts'), 'export const addToCart = () => 2;\n');
  const r = run(['run', '--selection', '--no-lock'], cartFails);
  assert.equal(r.code, 1, r.out);
  const fresh = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.notEqual(fresh.id, old.id);
  assert.ok(r.stdout.split('\n').includes(`selection ${old.id} was for other code — reselected as ${fresh.id}`), r.stdout);
  assert.deepEqual([fresh.base, fresh.head, fresh.includeUncommitted], [old.base, old.head, old.includeUncommitted]);
  assert.ok(fresh.apps.web.specs.some((x) => x.file === 'e2e/cart.spec.ts'));
  assert.match(readFileSync(at('.e2e-rail/test-list.web.txt'), 'utf8'), /cart\.spec\.ts/);
  const entry = ledgerLines(root).at(-1);
  assert.deepEqual([entry.kind, entry.selectionId, entry.rc], ['selected', fresh.id, 1]);
  assert.notEqual(run(['verify', '--require', 'selected']).code, 0, 'nothing verifies the current code');
  // the old selection's id still names the old code: running it by id reselects too
  const again = run(['run', '--selection', old.id, '--no-lock'], cartFails);
  assert.match(again.stdout, new RegExp(`^selection ${old.id} was for other code — reselected as sel-`, 'm'));
}));

test('J1 (audit repro moving-base-ref): a reselection diffs from the commit `--base HEAD` named, not from where HEAD moved since', () => withRepo(({ root, run, at }) => {
  const initial = execCapture('git', ['rev-parse', 'HEAD'], { cwd: root }).stdout.trim();
  writeFileSync(at('e2e/orders.spec.ts'), '// a changed\n', { flag: 'a' });
  const s = run(['select', '--base', 'HEAD']);
  assert.equal(s.code, 0, s.out);
  const old = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.deepEqual([old.base, old.baseRef], [initial, 'HEAD']);
  assert.ok(s.stdout.split('\n').includes(`selection ${old.id} · base ${initial.slice(0, 7)} (HEAD)..HEAD + uncommitted · apps: web`), s.stdout);
  // a, and a change that breaks b, committed on top of the base; then a changed again
  writeFileSync(at('e2e/cart.spec.ts'), '// b broken\n', { flag: 'a' });
  commit(root, ['e2e/orders.spec.ts', 'e2e/cart.spec.ts']);
  writeFileSync(at('e2e/orders.spec.ts'), '// another a edit\n', { flag: 'a' });
  const r = run(['run', '--selection', '--no-lock'], { STUB_PW_FAIL_IF_LISTED: 'cart.spec.ts' });
  assert.equal(r.code, 1, r.out);
  const fresh = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.ok(r.stdout.split('\n').includes(`selection ${old.id} was for other code — reselected as ${fresh.id}`), r.stdout);
  assert.equal(fresh.base, initial, 'the commit the selection was made from, not the HEAD of now');
  const picked = fresh.apps.web.specs.map((x) => x.file);
  assert.ok(picked.includes('e2e/cart.spec.ts') && picked.includes('e2e/orders.spec.ts'), picked.join(' '));
  const entry = ledgerLines(root).at(-1);
  assert.deepEqual([entry.kind, entry.selectionId, entry.rc], ['selected', fresh.id, 1]);
  assert.notEqual(run(['verify', '--require', 'selected']).code, 0);
}));

test('J1: a branch-name base is pinned to the commit it named; the summary names both; a sha base prints the sha alone', () => withRepo(({ root, run, at }) => {
  const git = (...args) => { const r = execCapture('git', args, { cwd: root }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const initial = git('rev-parse', 'HEAD');
  git('branch', 'base-branch');
  writeFileSync(at('e2e/orders.spec.ts'), '// a changed\n', { flag: 'a' });
  const s = run(['select', '--base', 'base-branch']);
  assert.equal(s.code, 0, s.out);
  const old = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.deepEqual([old.base, old.baseRef], [initial, 'base-branch']);
  assert.ok(s.stdout.split('\n').includes(`selection ${old.id} · base ${initial.slice(0, 7)} (base-branch)..HEAD + uncommitted · apps: web`), s.stdout);
  // the branch moves past a commit that breaks b; a changes again
  writeFileSync(at('e2e/cart.spec.ts'), '// b broken\n', { flag: 'a' });
  commit(root, ['e2e/orders.spec.ts', 'e2e/cart.spec.ts']);
  git('branch', '-f', 'base-branch', 'HEAD');
  writeFileSync(at('e2e/orders.spec.ts'), '// another a edit\n', { flag: 'a' });
  const r = run(['run', '--selection', '--no-lock'], { STUB_PW_FAIL_IF_LISTED: 'cart.spec.ts' });
  assert.equal(r.code, 1, r.out);
  const fresh = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.equal(fresh.base, initial);
  assert.ok(fresh.apps.web.specs.some((x) => x.file === 'e2e/cart.spec.ts'), 'the commit between the pinned base and HEAD is selected for');
  // a base given as its sha has nothing to name beside it; a ref that names no commit is no base, and says so
  const bySha = run(['select', '--base', initial]);
  assert.match(bySha.stdout, new RegExp(`^selection sel-\\S+ · base ${initial.slice(0, 7)}\\.\\.HEAD \\+ uncommitted · apps: web$`, 'm'));
  const nope = run(['select', '--base', 'nope']);
  assert.match(nope.stdout, /^selection sel-\S+ · no base \("nope" names no commit\) \+ uncommitted · apps: web$/m);
}));

test('J1: a selection that stored its base by name (0.2.0 or earlier) is reselected in full, never from where the name points now', () => withRepo(({ root, run, at }) => {
  writeFileSync(at('e2e/orders.spec.ts'), '// a changed\n', { flag: 'a' });
  assert.equal(run(['select', '--base', 'HEAD']).code, 0);
  const made = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  const { baseRef: _ref, ...legacy } = { ...made, base: 'HEAD' }; // what 0.2.0 `select --base HEAD` wrote
  for (const f of ['.e2e-rail/selection.json', `.e2e-rail/selections/${made.id}.json`]) writeFileSync(at(f), JSON.stringify(legacy));
  writeFileSync(at('e2e/cart.spec.ts'), '// b broken\n', { flag: 'a' });
  commit(root, ['e2e/orders.spec.ts', 'e2e/cart.spec.ts']);
  writeFileSync(at('e2e/orders.spec.ts'), '// another a edit\n', { flag: 'a' });
  const r = run(['run', '--selection', '--no-lock'], { STUB_PW_RC: '1', STUB_PW_REPORT: at('stub/report-fail.json') });
  assert.equal(r.code, 1, r.out);
  const fresh = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  const lines = r.stdout.split('\n');
  assert.ok(lines.includes(`selection ${made.id} was for other code — reselected as ${fresh.id}`), r.stdout);
  assert.ok(lines.includes(`selection ${made.id} stored its base by name ("HEAD"), which may have moved — reselected in full`), r.stdout);
  assert.deepEqual([fresh.base, fresh.apps.web.mode, fresh.apps.web.reasons], [null, 'full', ['no-base']]);
  assert.match(r.stdout, /kind full/);
  assert.deepEqual([ledgerLines(root).at(-1).kind, ledgerLines(root).at(-1).selectionId], ['full', fresh.id]);
}));

test('H2: run --selection reselects up to HEAD when the stored head is not HEAD, even for this very code (a 0.1.0 --head selection)', () => withRepo(({ root, run, at }) => {
  const older = execCapture('git', ['rev-parse', 'HEAD'], { cwd: root }).stdout.trim();
  writeFileSync(at('e2e/orders.spec.ts'), '// committed\n', { flag: 'a' });
  commit(root, ['e2e/orders.spec.ts']);
  writeFileSync(at('e2e/cart.spec.ts'), '// touched\n', { flag: 'a' });
  assert.equal(run(['select', '--base', 'HEAD']).code, 0);
  const sel = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  for (const head of [older, 'nope']) {
    const hand = JSON.stringify({ ...sel, head }); // same codeId, as an old e2e-rail wrote a `--head <sha>` selection
    writeFileSync(at('.e2e-rail/selection.json'), hand);
    writeFileSync(at(`.e2e-rail/selections/${sel.id}.json`), hand);
    const r = run(['run', '--selection', '--no-lock']);
    assert.equal(r.code, 0, r.out);
    const freshId = r.stdout.match(new RegExp(`^selection ${sel.id} was made up to ${head}, not HEAD — reselected as (sel-\\S+)$`, 'm'))?.[1];
    assert.ok(freshId, r.stdout);
    const fresh = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
    assert.deepEqual([fresh.id, fresh.head], [freshId, 'HEAD']);
    assert.equal(ledgerLines(root).at(-1).selectionId, freshId);
  }
  // a selection of HEAD by sha is HEAD: no reselection
  const bySha = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  const hand = JSON.stringify({ ...bySha, head: execCapture('git', ['rev-parse', 'HEAD'], { cwd: root }).stdout.trim() });
  writeFileSync(at('.e2e-rail/selection.json'), hand);
  writeFileSync(at(`.e2e-rail/selections/${bySha.id}.json`), hand);
  const same = run(['run', '--selection', '--no-lock']);
  assert.doesNotMatch(same.stdout, /reselected/);
  assert.equal(run(['verify', '--require', 'selected']).code, 0);
}));

test('H3: a signal while run --selection waits for the lock still deletes the run\'s own list file', { skip: process.platform === 'win32' }, async () => {
  const { root, cleanup } = makeTempRepo('sample-app');
  const lockRoot = mkdtempSync(path.join(tmpdir(), 'e2e-rail-cli-lock-'));
  const held = await acquire({ dir: lockRoot, cls: 'heavy', pollMs: 20, purpose: 'test' }); // the run waits behind it
  const lists = () => { try { return readdirSync(path.join(root, '.e2e-rail/reports')).filter((f) => f.endsWith('.test-list.txt')); } catch { return []; } };
  let child;
  try {
    writeFileSync(path.join(root, 'e2e/orders.spec.ts'), '// touched\n', { flag: 'a' });
    assert.equal(cli(root, ['select', '--base', 'HEAD'], { E2E_RAIL_LOCK_DIR: lockRoot }).code, 0);
    const { CI: _ci, ...base } = process.env;
    child = spawn(process.execPath, [bin, 'run', '--selection'], { cwd: root, env: { ...base, E2E_RAIL_LOCK_DIR: lockRoot }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
    for (const t0 = Date.now(); !/waiting for the light lock/.test(err);) {
      if (Date.now() - t0 > 15_000) throw new Error(`never waited for the lock:\n${err}`);
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(lists().length, 1, 'its list file exists while it waits');
    child.kill('SIGINT');
    assert.equal(await exited, 130, err);
    assert.deepEqual(lists(), [], 'deleted on the way out');
    assert.deepEqual(ledgerLines(root), [], 'nothing ran');
  } finally {
    child?.kill('SIGKILL');
    held.release();
    rmSync(lockRoot, { recursive: true, force: true });
    cleanup();
  }
});

test('I1 (review repro): a selection file that left uncommitted work out of a dirty tree is reselected by run --selection, never run as is', () => withRepo(({ root, run, at }) => {
  writeFileSync(at('e2e/orders.spec.ts'), '// a changed\n', { flag: 'a' });
  commit(root, ['e2e/orders.spec.ts']);
  writeFileSync(at('src/features/cart/services/cart.ts'), 'export const addToCart = () => 2;\n'); // b broken, uncommitted
  // what 0.1.0 `select --base HEAD~1 --no-uncommitted` wrote: the commit only, partial, and this very code's codeId
  assert.equal(run(['select', '--base', 'HEAD~1']).code, 0);
  const made = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  const legacy = { ...made, includeUncommitted: false, changedFiles: ['e2e/orders.spec.ts'] };
  legacy.apps.web = { ...legacy.apps.web, mode: 'partial', specs: made.apps.web.specs.filter((x) => x.file === 'e2e/orders.spec.ts'), reasons: [] };
  for (const f of ['.e2e-rail/selection.json', `.e2e-rail/selections/${made.id}.json`]) writeFileSync(at(f), JSON.stringify(legacy));
  const r = run(['run', '--selection', '--no-lock'], { STUB_PW_RC: '1', STUB_PW_REPORT: at('stub/report-fail.json') });
  assert.equal(r.code, 1, r.out);
  const freshId = r.stdout.match(new RegExp(`^selection ${made.id} left out uncommitted work in a tree that is not clean — reselected as (sel-\\S+)$`, 'm'))?.[1];
  assert.ok(freshId, r.stdout);
  const fresh = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.deepEqual([fresh.id, fresh.apps.web.mode, fresh.apps.web.reasons], [freshId, 'full', ['uncommitted-excluded']]);
  assert.match(r.stdout, /kind full/);
  assert.notEqual(run(['verify', '--require', 'selected']).code, 0);
}));

test('verify names why its own selection no longer vouches for a selection run: another head, or uncommitted work left out', () => withRepo(({ root, run, at }) => {
  writeFileSync(at('e2e/orders.spec.ts'), '// touched\n', { flag: 'a' }); // dirty
  assert.equal(run(['select', '--base', 'HEAD']).code, 0);
  assert.equal(run(['run', '--selection', '--no-lock']).code, 0);
  const id = ledgerLines(root).at(-1).id;
  const sel = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  const rewrite = (over) => writeFileSync(at(`.e2e-rail/selections/${sel.id}.json`), JSON.stringify({ ...sel, ...over }));
  rewrite({ includeUncommitted: false });
  const u = run(['verify', '--require', 'selected']);
  assert.equal(u.code, 21, u.out);
  assert.equal(u.stdout, `insufficient: the selection run ${id} left out uncommitted work the run included; run --selection again\n`);
  rewrite({ head: 'nope' });
  const h = run(['verify', '--require', 'selected']);
  assert.equal(h.stdout, `insufficient: the selection run ${id} was made up to a head other than the one it ran; run --selection again\n`);
  assert.deepEqual(JSON.parse(run(['verify', '--require', 'selected', '--json']).stdout).rejected, { runId: id, why: 'head' });
}));

test('run --selection before the first commit: the readable repo error, not a head-mismatch reselection', async () => {
  const { root, cleanup } = makeTempRepo('sample-app');
  const lockRoot = mkdtempSync(path.join(tmpdir(), 'e2e-rail-cli-lock-'));
  try {
    rmSync(path.join(root, '.git'), { recursive: true, force: true });
    execCapture('git', ['init', '-q'], { cwd: root }); // HEAD is unborn
    const config = await loadConfig(root);
    const sel = {
      id: 'sel-unborn', head: 'HEAD', base: null, includeUncommitted: true, codeId: codeIdOf(config), changedFiles: [],
      apps: { web: { mode: 'partial', rootDir: 'e2e', specs: [{ file: 'e2e/orders.spec.ts', projects: ['chromium'], reasons: ['hand-made'] }], reasons: [], added: [], removed: [] } },
    };
    mkdirSync(path.join(root, '.e2e-rail/selections'), { recursive: true });
    for (const f of ['.e2e-rail/selection.json', '.e2e-rail/selections/sel-unborn.json']) writeFileSync(path.join(root, f), JSON.stringify(sel));
    const r = cli(root, ['run', '--selection', '--no-lock'], { E2E_RAIL_LOCK_DIR: lockRoot });
    assert.equal(r.code, 1, r.out);
    assert.doesNotMatch(r.out, /made up to|reselected/);
    assert.match(r.stderr, /^e2e-rail: the git repository at .* has no commits yet \(HEAD is unborn\)/m);
  } finally { rmSync(lockRoot, { recursive: true, force: true }); cleanup(); }
});

test('G3: run --selection <older id> reselects into selections/<new>.json only; the current selection and its decisions stay', () => withRepo(({ root, run, at }) => {
  writeFileSync(at('e2e/orders.spec.ts'), '// touched\n', { flag: 'a' });
  const older = JSON.parse(run(['select', '--base', 'HEAD', '--json']).stdout);
  writeFileSync(at('src/features/cart/services/cart.ts'), 'export const addToCart = () => 2;\n');
  assert.equal(run(['select', '--base', 'HEAD']).code, 0);
  assert.equal(run(['select', '--add', 'e2e/order-detail.spec.ts', '--reason', 'kept decision']).code, 0);
  const current = readFileSync(at('.e2e-rail/selection.json'), 'utf8');
  const currentList = readFileSync(at('.e2e-rail/test-list.web.txt'), 'utf8');
  const r = run(['run', '--selection', older.id, '--no-lock']);
  assert.equal(r.code, 0, r.out);
  const freshId = r.stdout.match(new RegExp(`^selection ${older.id} was for other code — reselected as (sel-\\S+)$`, 'm'))?.[1];
  assert.ok(freshId, r.stdout);
  assert.ok(existsSync(at(`.e2e-rail/selections/${freshId}.json`)));
  assert.equal(readFileSync(at('.e2e-rail/selection.json'), 'utf8'), current, 'selection.json is still the current selection');
  assert.equal(readFileSync(at('.e2e-rail/test-list.web.txt'), 'utf8'), currentList);
  assert.equal(ledgerLines(root).at(-1).selectionId, freshId);
  assert.equal(run(['verify', '--require', 'selected']).code, 0, 'the new selection file vouches for the run');
  // run with the current selection (bare): a reselection of it does become the current one
  writeFileSync(at('e2e/smoke.spec.ts'), '// touched\n', { flag: 'a' });
  const bare = run(['run', '--selection', '--no-lock']);
  const bareId = bare.stdout.match(/reselected as (sel-\S+)$/m)?.[1];
  assert.equal(JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8')).id, bareId);
}));

test('G2 (review repro): select --add after a run amends the selection in place; the earlier run no longer verifies it, a run of the amended list does', () => withRepo(({ root, run, at }) => {
  writeFileSync(at('e2e/orders.spec.ts'), '// touched\n', { flag: 'a' });
  assert.equal(run(['select', '--base', 'HEAD']).code, 0);
  assert.equal(run(['run', '--selection', '--no-lock']).code, 0);
  assert.equal(run(['verify', '--require', 'selected']).code, 0);
  const add = run(['select', '--add', 'e2e/order-detail.spec.ts', '--reason', 'opens the detail modal by string']);
  assert.equal(add.code, 0, add.out);
  const v = run(['verify', '--require', 'selected']);
  assert.equal(v.code, 21, v.out);
  // H5: the run was a `run --selection` run; what moved is the selection's list
  const first = ledgerLines(root).at(-1).id;
  assert.equal(v.stdout, `insufficient: the selection's list changed since run ${first} (select --add/--remove); run --selection again\n`);
  assert.equal(JSON.parse(run(['verify', '--require', 'selected', '--json']).stdout).listChanged, first);
  const again = run(['run', '--selection', '--no-lock'], { STUB_PW_ARGV_FILE: at('argv.json') });
  assert.equal(again.code, 0, again.out);
  assert.doesNotMatch(again.stdout, /reselected/, 'same code: the amended selection itself ran');
  const ok = run(['verify', '--require', 'selected']);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.stdout, new RegExp(`^verified: selected@${ledgerLines(root).at(-1).id} `));
}));

test('C: reselecting keeps the additions recorded with --add (they only widen), not the removals', () => withRepo(({ root, run, at }) => {
  writeFileSync(at('e2e/orders.spec.ts'), '// touched\n', { flag: 'a' });
  assert.equal(run(['select', '--base', 'HEAD']).code, 0);
  assert.equal(run(['select', '--add', 'e2e/order-detail.spec.ts', '--reason', 'opens the detail modal by string']).code, 0);
  writeFileSync(at('src/features/cart/services/cart.ts'), 'export const addToCart = () => 2;\n');
  const r = run(['run', '--selection', '--no-lock']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, /^carried over 1 --add spec\(s\) from selection sel-\S+$/m);
  const fresh = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.deepEqual(fresh.apps.web.added, [{ spec: 'e2e/order-detail.spec.ts', reason: 'opens the detail modal by string' }]);
  assert.ok(fresh.apps.web.specs.some((x) => x.file === 'e2e/order-detail.spec.ts'));
  assert.match(readFileSync(at('.e2e-rail/test-list.web.txt'), 'utf8'), /order-detail\.spec\.ts/);
  assert.equal(ledgerLines(root).at(-1).selectionId, fresh.id);
}));

test('H1 (review repro): select --no-uncommitted, or select under CI, on a dirty tree runs full, so the uncommitted breakage is run', () => withRepo(({ root, run, at }) => {
  const head = () => execCapture('git', ['rev-parse', 'HEAD'], { cwd: root }).stdout.trim();
  const x = head();
  writeFileSync(at('e2e/orders.spec.ts'), '// Y: orders changed\n', { flag: 'a' });
  commit(root, ['e2e/orders.spec.ts']);
  writeFileSync(at('src/features/cart/services/cart.ts'), 'export const addToCart = () => 2;\n'); // b broken, not committed
  for (const [args, env] of [[['--no-uncommitted'], {}], [[], { CI: 'true' }]]) {
    const s = run(['select', '--base', x, ...args], env);
    assert.equal(s.code, 10, s.out);
    assert.match(s.stdout, /uncommitted-excluded/);
    const r = run(['run', '--selection', '--no-lock'], { STUB_PW_RC: '1', STUB_PW_REPORT: at('stub/report-fail.json') });
    assert.equal(r.code, 1, r.out);
    assert.match(r.stdout, /kind full/);
    assert.notEqual(run(['verify', '--require', 'selected']).code, 0);
  }
  // committed, the same selection narrows
  commit(root, ['src/features/cart/services/cart.ts']);
  const s = run(['select', '--base', x, '--no-uncommitted']);
  assert.equal(s.code, 0, s.out);
  assert.match(s.stdout, /web\s+partial/);
}));

test('G1 (review repro): select --head <older commit> runs full, so a later breakage between it and HEAD is run; a reselection diffs to HEAD', () => withRepo(({ root, run, at }) => {
  const head = () => execCapture('git', ['rev-parse', 'HEAD'], { cwd: root }).stdout.trim();
  const x = head(); // X: everything passes
  writeFileSync(at('e2e/orders.spec.ts'), '// Y: orders changed\n', { flag: 'a' });
  commit(root, ['e2e/orders.spec.ts']);
  const y = head();
  writeFileSync(at('src/features/cart/services/cart.ts'), 'export const addToCart = () => 2;\n'); // Z = HEAD: cart broken
  commit(root, ['src/features/cart/services/cart.ts']);
  const s = run(['select', '--base', x, '--head', y]);
  assert.equal(s.code, 10, s.out);
  assert.match(s.stdout, new RegExp(`head-not-HEAD:${y}`));
  const sel = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.deepEqual([sel.apps.web.mode, sel.head], ['full', y]);
  // run --selection does not run a selection made up to another head (H2): it reselects base..HEAD, which takes Z in
  const r = run(['run', '--selection', '--no-lock'], { STUB_PW_FAIL_IF_LISTED: 'cart.spec.ts' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.stdout, new RegExp(`^selection ${sel.id} was made up to ${y}, not HEAD — reselected as sel-`, 'm'));
  const fresh = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.deepEqual([fresh.head, fresh.base, fresh.apps.web.mode], ['HEAD', x, 'partial']);
  assert.ok(fresh.apps.web.specs.some((f) => f.file === 'e2e/cart.spec.ts'), 'Z is inside base..HEAD');
  assert.deepEqual([ledgerLines(root).at(-1).kind, ledgerLines(root).at(-1).rc], ['selected', 1]);
  assert.notEqual(run(['verify', '--require', 'selected']).code, 0);
}));

test('select --app writes only that app and drops other test lists; --app is required where several apps are configured', () => withRepo(({ root, run, at }) => {
  writeFileSync(at('e2e-rail.config.mjs'), `export default {
  apps: ['web', 'admin'].map((name) => ({
    name, root: '.', playwrightConfig: 'playwright.config.ts',
    adapter: { name: 'react-router-lazy', routeFiles: ['src/features/*/routes.ts', 'src/router.ts'], basePath: '/app' },
    tiers: { full: ['src/main.ts', 'src/router.ts', 'src/shell/**'] },
  })),
  shadow: { promoteAfter: 2 },
};
`);
  commit(root, ['e2e-rail.config.mjs']);
  writeFileSync(at('src/components/Table.ts'), TABLE_EDIT);
  const all = run(['select', '--base', 'HEAD']);
  assert.equal(all.code, 0, all.out);
  assert.match(all.stdout, /apps: web, admin$/m);
  assert.ok(existsSync(at('.e2e-rail/test-list.admin.txt')));

  const one = run(['select', '--base', 'HEAD', '--app', 'web']);
  assert.equal(one.code, 0, one.out);
  assert.match(one.stdout, /apps: web$/m);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8')).apps), ['web']);
  assert.ok(existsSync(at('.e2e-rail/test-list.web.txt')));
  assert.ok(!existsSync(at('.e2e-rail/test-list.admin.txt')), 'a list of an app absent from the selection is removed');

  const noApp = run(['run', '--selection', '--no-lock']);
  assert.equal(noApp.code, 1);
  assert.match(noApp.stderr, /^e2e-rail: several apps configured \(web, admin\); pass --app <name>\n$/);
  const other = run(['run', '--selection', '--app', 'admin', '--no-lock']);
  assert.equal(other.code, 1);
  assert.match(other.stderr, /has no entry for app admin/);
  assert.match(run(['map', '--check']).stdout, /^covered apps: web, admin$/m);
  // J2: last-green is one app's, so it needs --app here
  const lastGreen = run(['select', '--base', 'last-green']);
  assert.equal(lastGreen.code, 1, lastGreen.out);
  assert.match(lastGreen.stderr, /^e2e-rail: several apps configured \(web, admin\); pass --app <name>\n$/);
  assert.equal(run(['select', '--base', 'last-green', '--app', 'admin']).code, 10, 'no pass yet: no base, full');
}));

test('select --add/--remove amend the current selection with a reason; removing only after shadow promote', () => withRepo(({ run, at }) => {
  assert.equal(run(['map']).code, 0);
  assert.equal(run(['select', '--base', 'HEAD']).code, 0);
  const add = run(['select', '--add', 'e2e/cart.spec.ts', '--reason', 'the cart badge reads the changed store']);
  assert.equal(add.code, 0, add.out);
  assert.match(add.stdout, /^added web: e2e\/cart\.spec\.ts \(the cart badge reads the changed store\)$/m);
  assert.equal(readFileSync(at('.e2e-rail/test-list.web.txt'), 'utf8'), '[chromium] › cart.spec.ts\n[mobile-chrome] › cart.spec.ts\n');

  const refused = run(['select', '--remove', 'e2e/cart.spec.ts', '--reason', 'not affected']);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /only allowed after `shadow promote`/);
  const promoted = run(['shadow', 'promote']);
  assert.equal(promoted.code, 0, promoted.out);
  assert.match(promoted.stdout, /^trust selected/);
  const removed = run(['select', '--remove', 'e2e/cart.spec.ts', '--reason', 'not affected']);
  assert.equal(removed.code, 0, removed.out);
  assert.match(removed.stdout, /^removed web: e2e\/cart\.spec\.ts \(not affected\)$/m);
  assert.equal(readFileSync(at('.e2e-rail/test-list.web.txt'), 'utf8'), '');
  const demoted = run(['shadow', 'demote']);
  assert.match(demoted.stdout, /^trust shadow/);
  assert.match(run(['shadow', 'status']).stdout, /^trust shadow · streak 0\/2 · promotable no$/m);

  const mixed = run(['select', '--base', 'HEAD', '--add', 'e2e/cart.spec.ts', '--reason', 'x']);
  assert.equal(mixed.code, 2, mixed.out);
}));

test('J2 (audit repro legacy-ledger): verify names a matching run recorded under an older verification policy instead of crediting it; shadow record refuses it', () => withRepo(({ root, run, at }) => {
  assert.equal(run(['run', '--full', '--no-lock']).code, 0);
  const { policy, ...older } = ledgerLines(root).at(-1); // the same line as 0.2.0 wrote it: no policy
  assert.equal(policy, 2);
  writeFileSync(at('.e2e-rail/ledger.jsonl'), `${JSON.stringify(older)}\n`);
  const v = run(['verify']);
  assert.equal(v.code, 20, v.out);
  assert.equal(v.stdout, `stale: run ${older.id} was recorded under an older e2e-rail verification policy (none < 2); run it again\n`);
  assert.deepEqual(JSON.parse(run(['verify', '--json']).stdout).rejected, { runId: older.id, why: 'policy' });
  writeFileSync(at('.e2e-rail/ledger.jsonl'), `${JSON.stringify({ ...older, policy: 1 })}\n`);
  assert.equal(run(['verify']).stdout, `stale: run ${older.id} was recorded under an older e2e-rail verification policy (1 < 2); run it again\n`);
  const sh = run(['shadow', 'record', '--run', older.id]);
  assert.equal(sh.code, 1, sh.out);
  assert.match(sh.stderr, /^e2e-rail: run \S+ was recorded under an older e2e-rail verification policy \(1 < 2\); shadow record needs a full run recorded by this version, so run it again$/m);
  // M3: once this version has run the code and it FAILED, the failure is the news, not the older pass
  const failed = run(['run', '--full', '--no-lock'], { STUB_PW_RC: '1', STUB_PW_REPORT: at('stub/report-fail.json') });
  assert.equal(failed.code, 1, failed.out);
  const afterFail = run(['verify']);
  assert.equal(afterFail.code, 20, afterFail.out);
  assert.equal(afterFail.stdout, 'stale: nothing verified yet (no passing full run or shard set of app web in dev mode)\n');
  assert.equal(JSON.parse(run(['verify', '--json']).stdout).rejected, null);
  // run it again: verified
  assert.equal(run(['run', '--full', '--no-lock']).code, 0);
  assert.match(run(['verify']).stdout, /^verified: full@run-/);
}));

test('I1: dev shard 1/2 and preview shard 2/2 of one fingerprint never make a last-green base; dev 1/2 and dev 2/2 do', () => withRepo(({ root, run, at }) => {
  // an app without a preview build: its dev and preview runs share the fingerprint id
  const cfg = readFileSync(at('e2e-rail.config.mjs'), 'utf8');
  writeFileSync(at('e2e-rail.config.mjs'), cfg.replace("preview: { build: 'node build.mjs', dist: 'dist' }, ", ''));
  assert.notEqual(readFileSync(at('e2e-rail.config.mjs'), 'utf8'), cfg);
  commit(root, ['e2e-rail.config.mjs']);
  const head = execCapture('git', ['rev-parse', 'HEAD'], { cwd: root }).stdout.trim();
  assert.equal(run(['run', '--full', '--shard', '1/2', '--no-lock']).code, 0);
  assert.equal(run(['run', '--full', '--shard', '2/2', '--mode', 'preview', '--no-lock']).code, 0);
  assert.equal(ledgerLines(root)[0].fingerprint.id, ledgerLines(root)[1].fingerprint.id, 'one fingerprint');
  const mixed = run(['select', '--base', 'last-green']);
  assert.equal(mixed.code, 10, mixed.out);
  assert.match(mixed.stdout, /^selection sel-\S+ · no base \(last-green: no full pass of a clean tree under the current verification policy\) \+ uncommitted · apps: web$/m);
  assert.equal(run(['verify']).code, 21, 'dev alone has half a set');
  assert.equal(run(['run', '--full', '--shard', '2/2', '--no-lock']).code, 0);
  const s = run(['select', '--base', 'last-green']);
  assert.equal(s.code, 0, s.out);
  const id = ledgerLines(root).at(-1).id;
  assert.match(s.stdout, new RegExp(`^selection sel-\\S+ · base ${head.slice(0, 7)} \\(last-green: run ${id}, dev\\)\\.\\.HEAD \\+ uncommitted · apps: web$`, 'm'));
}));

test('M1: a last-green run whose commit this clone does not have is no base, and the header says so', () => withRepo(({ root, run, at }) => {
  assert.equal(run(['run', '--full', '--no-lock']).code, 0);
  const line = ledgerLines(root).at(-1);
  const gone = 'f'.repeat(40); // a commit from a branch or a deeper history this clone never fetched
  writeFileSync(at('.e2e-rail/ledger.jsonl'), `${JSON.stringify({ ...line, fingerprint: { ...line.fingerprint, head: gone } })}\n`);
  const s = run(['select', '--base', 'last-green']);
  assert.equal(s.code, 10, s.out);
  assert.match(s.stdout, new RegExp(`^selection sel-\\S+ · no base \\(last-green: run ${line.id} passed ${gone.slice(0, 7)}, which this clone does not have\\) \\+ uncommitted · apps: web$`, 'm'));
  const sel = JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  assert.deepEqual([sel.base, sel.apps.web.reasons], [null, ['no-base']]);
}));

test('J2: shadow status reads a streak built under an older verification policy as 0 and says so; trust stays', () => withRepo(({ run, at }) => {
  const RESET = 'streak reset: earlier records were made under an older verification policy';
  mkdirSync(at('.e2e-rail'), { recursive: true });
  writeFileSync(at('.e2e-rail/state.json'), JSON.stringify({ trust: 'selected', streak: 7, window: [{ ts: 't', runId: 'run-old', hit: true }] }));
  const older = run(['shadow', 'status']);
  assert.equal(older.code, 0, older.out);
  assert.equal(older.stdout, `trust selected · streak 0/2 · promotable no\n${RESET}\n`);
  assert.equal(older.stderr, '');
  // a policy-current state: no line, nothing reset
  writeFileSync(at('.e2e-rail/state.json'), JSON.stringify({ trust: 'shadow', streak: 1, window: [], policy: 2 }));
  assert.equal(run(['shadow', 'status']).stdout, 'trust shadow · streak 1/2 · promotable no\n');
}));

test('J2: select --base last-green takes the base from the ledger (last clean full pass under the current policy); a bare marker file is no base', () => withRepo(({ root, run, at }) => {
  const h0 = execCapture('git', ['rev-parse', 'HEAD'], { cwd: root }).stdout.trim();
  const current = () => JSON.parse(readFileSync(at('.e2e-rail/selection.json'), 'utf8'));
  // only the marker file, as 0.1.0 also wrote it for a dirty or relaxed pass: nothing reads it any more
  mkdirSync(at('.e2e-rail'), { recursive: true });
  writeFileSync(at('.e2e-rail/last-green.web'), `${h0}\n`);
  const none = run(['select', '--base', 'last-green']);
  assert.equal(none.code, 10, none.out);
  assert.match(none.stdout, /^selection sel-\S+ · no base \(last-green: no full pass of a clean tree under the current verification policy\) \+ uncommitted · apps: web$/m);
  assert.deepEqual([current().base, current().baseRef, current().apps.web.reasons], [null, 'last-green', ['no-base']]);
  // a clean full pass recorded under an older policy is no base either
  assert.equal(run(['run', '--full', '--no-lock']).code, 0);
  const { policy: _p, ...older } = ledgerLines(root).at(-1);
  writeFileSync(at('.e2e-rail/ledger.jsonl'), `${JSON.stringify(older)}\n`);
  assert.equal(run(['select', '--base', 'last-green']).code, 10);
  assert.equal(current().base, null);
  // the same pass recorded now is the base; a later pass of a newer commit with uncommitted changes does not move it
  assert.equal(run(['run', '--full', '--no-lock']).code, 0);
  const green = ledgerLines(root).at(-1).id;
  writeFileSync(at('e2e/cart.spec.ts'), '// b changed\n', { flag: 'a' });
  commit(root, ['e2e/cart.spec.ts']);
  writeFileSync(at('e2e/orders.spec.ts'), '// a changed\n', { flag: 'a' });
  assert.equal(run(['run', '--full', '--no-lock']).code, 0);
  const s = run(['select', '--base', 'last-green']);
  assert.equal(s.code, 0, s.out);
  // the header names the run the base came from, and its mode
  assert.ok(s.stdout.split('\n').includes(`selection ${current().id} · base ${h0.slice(0, 7)} (last-green: run ${green}, dev)..HEAD + uncommitted · apps: web`), s.stdout);
  assert.deepEqual([current().base, current().baseRef, current().baseRun], [h0, 'last-green', { id: green, mode: 'dev', head: h0 }]);
  assert.deepEqual(current().apps.web.specs.map((x) => x.file), ['e2e/cart.spec.ts', 'e2e/orders.spec.ts']);
  // any mode: a clean preview pass of a newer commit becomes the base, and the header says preview
  commit(root, ['e2e/orders.spec.ts']);
  const h1 = execCapture('git', ['rev-parse', 'HEAD'], { cwd: root }).stdout.trim();
  assert.equal(run(['run', '--full', '--mode', 'preview', '--no-lock']).code, 0);
  const previewRun = ledgerLines(root).at(-1).id;
  const p = run(['select', '--base', 'last-green']);
  assert.ok(p.stdout.split('\n').includes(`selection ${current().id} · base ${h1.slice(0, 7)} (last-green: run ${previewRun}, preview)..HEAD + uncommitted · apps: web`), p.stdout);
}));

test('B: a full pass or a complete shard merge on a dirty tree says last-green did not move; on a clean tree it moves', () => withRepo(({ root, run, at }) => {
  const DIRTY = 'last-green not moved: the working tree had uncommitted changes';
  const lastGreen = () => (existsSync(at('.e2e-rail/last-green.web')) ? readFileSync(at('.e2e-rail/last-green.web'), 'utf8').trim() : null);
  const head = () => execCapture('git', ['rev-parse', 'HEAD'], { cwd: root }).stdout.trim();
  writeFileSync(at('src/components/Table.ts'), TABLE_EDIT);
  const dirty = run(['run', '--full', '--no-lock']);
  assert.equal(dirty.code, 0, dirty.out);
  assert.ok(dirty.stdout.split('\n').includes(DIRTY), dirty.stdout);
  assert.equal(lastGreen(), null);
  assert.equal(run(['verify']).code, 0, 'the dirty pass still verifies its own code');
  writeFileSync(at('src/components/Table.ts'), 'export const Table = (rows: unknown[]) => rows.length + 3;\n');
  const stale = run(['verify']);
  assert.equal(stale.code, 20, stale.out);
  assert.equal(stale.stdout, 'stale: no passing run for this code · differing: diff · no full pass of a committed tree yet, so no base to narrow from\n');
  writeFileSync(at('src/components/Table.ts'), TABLE_EDIT);
  // a complete shard set of the same dirty code
  assert.equal(run(['shard', 'plan', '--count', '1']).code, 0);
  assert.equal(run(['run', '--test-list', '.e2e-rail/shards/web/1.txt', '--shard', '1/1', '--no-lock']).code, 0);
  mkdirSync(at('blob-report'));
  const merged = run(['shard', 'merge', '--dir', 'blob-report']);
  assert.match(merged.stdout, /complete: yes/);
  assert.ok(merged.stdout.split('\n').includes(DIRTY), merged.stdout);
  assert.equal(lastGreen(), null);
  // committed: the same runs move it, and say nothing
  commit(root, ['src/components/Table.ts']);
  const clean = run(['run', '--full', '--no-lock']);
  assert.equal(clean.code, 0, clean.out);
  assert.doesNotMatch(clean.out, /last-green not moved/);
  assert.equal(lastGreen(), head());
  rmSync(at('.e2e-rail/last-green.web'));
  assert.equal(run(['shard', 'plan', '--count', '1']).code, 0);
  assert.equal(run(['run', '--test-list', '.e2e-rail/shards/web/1.txt', '--shard', '1/1', '--no-lock']).code, 0);
  const cleanMerge = run(['shard', 'merge', '--dir', 'blob-report']);
  assert.match(cleanMerge.stdout, /complete: yes/);
  assert.doesNotMatch(cleanMerge.out, /last-green not moved/);
  assert.equal(lastGreen(), head());
}));

test('shard plan → each list run as its shard → merge reports complete; a list without a plan is noted as adhoc', () => withRepo(({ root, run, at }) => {
  const p = run(['shard', 'plan', '--count', '2']);
  assert.equal(p.code, 0, p.out);
  assert.match(p.stdout, /^manifest: \.e2e-rail\/shards\/web\/manifest\.json$/m);
  assert.match(p.stdout, /^shard 1\/2 · /m);
  for (const i of [1, 2]) {
    const r = run(['run', '--test-list', `.e2e-rail/shards/web/${i}.txt`, '--shard', `${i}/2`, '--no-lock']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.stdout, /kind shard/);
    assert.doesNotMatch(r.stdout, /adhoc/);
  }
  const plan = JSON.parse(readFileSync(at('.e2e-rail/shards/web/manifest.json'), 'utf8'));
  assert.ok(ledgerLines(root).every((e) => e.shard.plan === plan.planId));
  mkdirSync(at('blob-report'));
  const m = run(['shard', 'merge', '--dir', 'blob-report']);
  assert.equal(m.code, 0, m.out);
  assert.match(m.stdout, /complete: yes/);
  assert.equal(run(['verify']).code, 0);

  const wrong = run(['run', '--test-list', '.e2e-rail/shards/web/1.txt', '--shard', '1/3', '--no-lock']);
  assert.equal(wrong.code, 1, wrong.out);
  assert.match(wrong.stderr, /^e2e-rail: \S+1\.txt is shard 1\/2 of plan plan-\S+, not 1\/3/);
  const missing = run(['run', '--test-list', 'nope.txt', '--no-lock']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /^e2e-rail: test list not found: /);

  writeFileSync(at('mine.txt'), '[chromium] › orders.spec.ts\n');
  const adhoc = run(['run', '--test-list', 'mine.txt', '--shard', '1/2', '--no-lock']);
  assert.equal(adhoc.code, 0, adhoc.out);
  assert.match(adhoc.stdout, /^note: .*adhoc/m);
  assert.match(ledgerLines(root).at(-1).shard.plan, /^adhoc:/);

  // I6: a plan lists the tests in the env of the mode its shards run in, and says how to run them
  const preview = run(['shard', 'plan', '--count', '2', '--mode', 'preview']);
  assert.equal(preview.code, 0, preview.out);
  assert.match(preview.stdout, /^plan plan-\S+ · app web · mode preview · 2 shard\(s\)/m);
  assert.match(preview.stdout, /^run each: e2e-rail run --app web --test-list \.e2e-rail\/shards\/web\/<i>\.txt --shard <i>\/2 --mode preview$/m);
  assert.equal(JSON.parse(readFileSync(at('.e2e-rail/shards/web/manifest.json'), 'utf8')).mode, 'preview');
  assert.equal(run(['shard', 'plan', '--count', '2', '--mode', 'staging']).code, 2);
}));

test('measure slowest / retries / workers print tables from the ledger', () => withRepo(({ run, at }) => {
  const none = run(['measure', 'slowest']);
  assert.equal(none.code, 0, none.out);
  assert.match(none.stdout, /no whole-suite run of app web in the ledger yet/);
  assert.equal(run(['run', '--full', '--no-lock']).code, 0);
  const s = run(['measure', 'slowest', '-n', '2']);
  assert.equal(s.code, 0, s.out);
  const rows = s.stdout.trim().split('\n');
  assert.equal(rows.length, 3); // header + 2
  assert.match(rows[0], /^file\s+project\s+duration$/);
  assert.match(rows[1], /^e2e\/cart\.spec\.ts\s+mobile-chrome\s+1\.5s$/);
  const r = run(['measure', 'retries', '--last', '5']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, /^file\s+project\s+runs\s+retried\s+rate$/m);
  assert.match(r.stdout, /^e2e\/cart\.spec\.ts\s+chromium\s+1\s+0\s+0%$/m);

  writeFileSync(at('list.txt'), '[chromium] › orders.spec.ts\n');
  const w = run(['measure', 'workers', '1,2', '--test-list', 'list.txt']);
  assert.equal(w.code, 0, w.out);
  assert.match(w.stdout, /^workers\s+rc\s+duration\s+failures\s+retried\s+load$/m);
  assert.match(w.stdout, /^1\s+0\s+\S+\s+0\s+0\s+\S+$/m);
  assert.match(w.stdout, /^2\s+0\s+\S+\s+0\s+0\s+\S+$/m);
  const missing = run(['measure', 'workers', '1', '--test-list', 'nope.txt']);
  assert.equal(missing.code, 1, missing.out);
  assert.match(missing.stderr, /^e2e-rail: test list not found: /);
}));

test('measure time (0.4.0) prints where each run spent its time and the full runs a reuse could have saved', () => withRepo(({ run }) => {
  const none = run(['measure', 'time']);
  assert.equal(none.code, 0, none.out);
  assert.match(none.stdout, /no run of app web in the ledger yet/);
  assert.equal(run(['run', '--full', '--no-lock', '--workers', '1']).code, 0);
  assert.equal(run(['run', '--full', '--workers', '1']).code, 0);
  const t = run(['measure', 'time', '--last', '5']);
  assert.equal(t.code, 0, t.out);
  assert.match(t.stdout, /^run\s+kind\s+mode\s+rc\s+wait\s+build\s+playwright\s+total$/m);
  assert.match(t.stdout, /^run-\S+\s+full\s+dev\s+0\s+unknown\s+none\s+\S+\s+\S+$/m, 'no e2e-rail lock: the wait is unknown');
  assert.match(t.stdout, /^run-\S+\s+full\s+dev\s+0\s+\d\S*\s+none\s+\S+\s+\S+$/m);
  assert.match(t.stdout, /^full runs: 2 · repeat after a pass: 1 \(\S+\) · same tree, other head: 0 \(0ms\)$/m);
  assert.doesNotMatch(t.stdout, /not in this clone/);
  const stray = run(['measure', 'time', '-n', '3']);
  assert.equal(stray.code, 2);
  assert.match(stray.out, /-n does not go with measure time/);
}));

// W1: two (or more) `run --full --workers 1` CLI processes over the gated stub (helpers GATED_STUB), each with its own
// extra environment; `config` rewrites the fixture's e2e-rail.config.mjs first. Cleans up after.
async function withGatedCli(fn, { config } = {}) {
  const { root, cleanup } = makeTempRepo('sample-app');
  const lockRoot = mkdtempSync(path.join(tmpdir(), 'e2e-rail-cli-lock-'));
  const markers = mkdtempSync(path.join(tmpdir(), 'e2e-rail-cli-markers-'));
  writeFileSync(path.join(root, 'node_modules/@playwright/test/cli.js'), GATED_STUB);
  if (config) writeFileSync(path.join(root, 'e2e-rail.config.mjs'), config(readFileSync(path.join(root, 'e2e-rail.config.mjs'), 'utf8')));
  const { CI: _ci, ...base } = process.env;
  const children = [];
  const start = (env = {}) => {
    const child = spawn(process.execPath, [bin, 'run', '--full', '--workers', '1'], {
      cwd: root, env: { ...base, E2E_RAIL_LOCK_DIR: lockRoot, STUB_MARKERS: markers, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    const r = { out: '', err: '' };
    child.stdout.on('data', (d) => { r.out += d; });
    child.stderr.on('data', (d) => { r.err += d; });
    r.closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
    return r;
  };
  const waitFor = async (cond, what) => {
    for (const t0 = Date.now(); !cond();) {
      if (Date.now() - t0 > 15_000) throw new Error(`timed out: ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const starts = () => (existsSync(path.join(markers, 'runs')) ? readFileSync(path.join(markers, 'runs'), 'utf8').length : 0);
  try {
    await fn({
      root, start, waitFor, starts,
      open: () => writeFileSync(path.join(markers, 'open'), '0'),
      shut: () => rmSync(path.join(markers, 'open'), { force: true }),
    });
  } finally {
    writeFileSync(path.join(markers, 'open'), '0');
    for (const c of children) c.kill('SIGKILL');
    rmSync(markers, { recursive: true, force: true });
    rmSync(lockRoot, { recursive: true, force: true });
    cleanup();
  }
}

test('W1 (0.4.0): a run that waited behind an identical run prints reused and the run it took, and exits with its rc', () => withGatedCli(async ({ root, start, waitFor, starts, open }) => {
  const first = start();
  await waitFor(() => starts() === 1, 'the first run starts Playwright');
  const second = start();
  await waitFor(() => /waiting for the heavy lock/.test(second.err), 'the second run waits');
  open();
  assert.equal(await first.closed, 0, first.err);
  assert.equal(await second.closed, 0, second.err);
  const lines = ledgerLines(root);
  assert.equal(lines.length, 1);
  assert.equal(starts(), 1, 'Playwright ran once');
  assert.match(second.out, new RegExp(`^reused: run ${lines[0].id} — `, 'm'));
  assert.match(second.out, new RegExp(`^run-id ${lines[0].id} · kind full · rc 0 `, 'm'));
  assert.doesNotMatch(first.out, /reused:/);
}));

test('map --check: a module listed in adapter.unreadable is reported with ~, counts as no unresolved, and the config is refused when tiers.full does not cover it', () => withRepo(({ run, at }) => {
  // A helper-built route group the adapter cannot read, spread from the router.
  mkdirSync(at('src/shell'), { recursive: true });
  writeFileSync(at('src/shell/group.ts'), "const leaves = [{ path: 'mps' }].map((r) => ({ path: r.path, element: null }));\nexport const groupRoutes = [{ element: null, children: leaves }];\n");
  const router = readFileSync(at('src/router.ts'), 'utf8');
  writeFileSync(at('src/router.ts'), `import { groupRoutes } from '@/shell/group';\n${router.replace('children: [', 'children: [...groupRoutes, ')}`);
  const cfg = readFileSync(at('e2e-rail.config.mjs'), 'utf8');
  assert.match(cfg, /basePath: '\/app' \}/);
  const before = run(['map', '--check']);
  assert.equal(before.code, 0, before.out);
  assert.match(before.stdout, /adapter unresolved 1$/m);
  assert.match(before.stdout, /! src\/router\.ts:\d+: spread of 'groupRoutes' is not a const array literal/);
  // Listed, and src/shell/** is in the fixture's tiers.full: read nothing, unresolved 0, the ~ line says so.
  writeFileSync(at('e2e-rail.config.mjs'), cfg.replace("basePath: '/app' }", "basePath: '/app', unreadable: ['src/shell/group.ts'] }"));
  const after = run(['map', '--check']);
  assert.equal(after.code, 0, after.out);
  assert.match(after.stdout, /adapter unresolved 0$/m);
  assert.match(after.stdout, /^ {2}~ unreadable: src\/shell\/group\.ts \(adapter\.unreadable: not read, no entries; tiers\.full runs the app in full when it changes\)$/m);
  assert.doesNotMatch(after.stdout, /could not read/);
  assert.doesNotMatch(after.out, /unknown config key/);
  // Not under tiers.full: refused before anything runs.
  writeFileSync(at('e2e-rail.config.mjs'), cfg.replace("basePath: '/app' }", "basePath: '/app', unreadable: ['src/lib/dead.ts'] }"));
  const refused = run(['map', '--check']);
  assert.notEqual(refused.code, 0);
  assert.match(refused.out, /adapter\.unreadable lists 'src\/lib\/dead\.ts', which no tiers\.full glob matches/);
}));

test('W1 (0.4.1): a run whose environment differs runs itself, also when the config computes run.env from it; the same environment joins', () => withGatedCli(async ({ root, start, waitFor, starts, open, shut }) => {
  const healthy = start({ E2E_RAIL_PROBE: 'healthy' });
  await waitFor(() => starts() === 1, 'the healthy run starts Playwright');
  const broken = start({ E2E_RAIL_PROBE: 'broken' });
  await waitFor(() => /waiting for the heavy lock/.test(broken.err), 'the broken run waits');
  open();
  assert.equal(await healthy.closed, 0, healthy.err);
  assert.equal(await broken.closed, 0, broken.err);
  assert.doesNotMatch(broken.out, /reused:/);
  assert.equal(starts(), 2, 'both ran');
  const [h, b] = ledgerLines(root);
  assert.notEqual(h.envDigest, b.envDigest);

  shut();
  const one = start({ E2E_RAIL_PROBE: 'broken' });
  await waitFor(() => starts() === 3, 'a third run starts Playwright');
  const same = start({ E2E_RAIL_PROBE: 'broken' });
  await waitFor(() => /waiting for the heavy lock/.test(same.err), 'the same environment waits');
  open();
  assert.equal(await one.closed, 0, one.err);
  assert.equal(await same.closed, 0, same.err);
  assert.match(same.out, /^reused: run /m);
  assert.equal(starts(), 3, 'the same environment joined');
  assert.equal(ledgerLines(root).at(-1).envDigest, b.envDigest, 'a digest is stable for one environment');
}, { config: (text) => text.replace('run: { port: 5999,', "run: { env: { TARGET: process.env.E2E_RAIL_PROBE ?? '' }, port: 5999,") }));

test('D: an app on @playwright/test older than 1.56 is refused by map, select, run and shard plan, with the version found', () => withRepo(({ root, run, at }) => {
  const pkg = at('node_modules/@playwright/test/package.json');
  writeFileSync(pkg, readFileSync(pkg, 'utf8').replace('"1.61.0"', '"1.52.0"'));
  const why = '@playwright/test 1.56.0 or newer is required (found 1.52.0): selected and shard runs use --test-list';
  const map = run(['map']);
  assert.equal(map.code, 1, map.out);
  assert.ok(map.stderr.split('\n').includes(`e2e-rail: app web: ${why}`), map.stderr);
  writeFileSync(at('src/components/Table.ts'), TABLE_EDIT); // a change select has to narrow, so it needs the spec index
  for (const args of [['select', '--base', 'HEAD'], ['run', '--full', '--no-lock'], ['shard', 'plan', '--count', '1']]) {
    const r = run(args);
    assert.equal(r.code, 1, `${args.join(' ')} → ${r.out}`);
    assert.equal(r.stderr, `e2e-rail: ${why}\n`, args.join(' '));
  }
  assert.deepEqual(ledgerLines(root), []);
}));

test('lock run holds the lock around a command and passes its rc through; status and reap need no config', () => withRepo(({ run, lockRoot }) => {
  assert.equal(run(['lock', 'run', 'light', '--', process.execPath, '-e', 'process.exit(3)']).code, 3);
  const missing = run(['lock', 'run', 'light', '--', 'e2e-rail-no-such-command', 'x']);
  assert.equal(missing.code, 127, missing.out);
  assert.equal(missing.stderr, 'e2e-rail: cannot run e2e-rail-no-such-command: command not found (ENOENT)\n');
  const nested = run(['lock', 'run', 'heavy', '--', process.execPath, bin, 'lock', 'status']);
  assert.equal(nested.code, 0, nested.out);
  assert.match(nested.stdout, /^heavy: pid \d+ lock run: .* since \S+/m);
  const st = run(['lock', 'status']);
  assert.equal(st.code, 0, st.out);
  assert.match(st.stdout, /heavy/);
  assert.match(st.stdout, /^heavy: free$/m);
  assert.match(st.stdout, /^light: free$/m);
  withEmptyDir((dir) => {
    const reap = cli(dir, ['lock', 'reap'], { E2E_RAIL_LOCK_DIR: lockRoot });
    assert.equal(reap.code, 0, reap.out);
    assert.match(reap.stdout, /^reaped: none$/m);
  });
}));

// Codex workspace-write on macOS denies the boot clock (os.uptime throws EPERM). A run there takes the machine lock
// like anywhere else and records its result; the lock is not skipped.
test('run under a sandbox that denies os.uptime takes the lock, runs and records', { skip: process.platform === 'win32' }, () => withRepo(({ root, lockRoot }) => {
  const preload = path.join(lockRoot, '..', `no-uptime-${process.pid}.mjs`);
  writeFileSync(preload, `import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
os.uptime = () => { const e = new Error('A system error occurred: uv_uptime returned EPERM (operation not permitted)'); e.code = 'ERR_SYSTEM_ERROR'; throw e; };
syncBuiltinESMExports();
`);
  try {
    const { CI: _ci, ...base } = process.env;
    const r = spawnSync(process.execPath, ['--import', preload, bin, 'run', '--full'], { cwd: root, encoding: 'utf8', env: { ...base, E2E_RAIL_LOCK_DIR: lockRoot } });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stderr, /uv_uptime/);
    assert.match(r.stdout, /^run-id run-\S+ · kind full · rc 0/m);
    assert.equal(ledgerLines(root).at(-1).kind, 'full');
    assert.equal(ledgerLines(root).at(-1).lock?.class, 'heavy', 'the machine lock was taken');
  } finally { rmSync(preload, { force: true }); }
}));
