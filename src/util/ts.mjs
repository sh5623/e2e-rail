import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// e2e-rail ships no compiler of its own: it borrows the host's TypeScript. TypeScript 7's main entry exports only its
// version, no compiler API, so a copy without the API is skipped and a host on 7 also installs `@typescript/typescript6`.
// Lookup order: the app (and its ancestors) -> the directory the CLI runs from -> e2e-rail's own install; at each one
// `typescript` first, then `@typescript/typescript6`.
const hasCompilerApi = (ts) => Boolean(ts?.sys) && typeof ts.createSourceFile === 'function';
export async function loadTypeScript(appDirAbs) {
  for (const from of [appDirAbs, process.cwd(), path.dirname(fileURLToPath(import.meta.url))]) {
    const require = createRequire(path.join(from, 'package.json'));
    for (const id of ['typescript', '@typescript/typescript6']) {
      try {
        const ts = require(id);
        if (hasCompilerApi(ts)) return ts;
      } catch { /* try the next one */ }
    }
  }
  throw new Error('no TypeScript with the compiler API found. e2e-rail borrows the host compiler, and TypeScript 7 does not export its API: install @typescript/typescript6 (or typescript 5 or 6) in the app as a devDependency.');
}

export function readCompilerOptions(ts, appDirAbs, tsconfigRel) {
  const cfgPath = path.join(appDirAbs, tsconfigRel);
  const { config, error } = ts.readConfigFile(cfgPath, (p) => readFileSync(p, 'utf8'));
  if (error) throw new Error(`tsconfig: ${ts.flattenDiagnosticMessageText(error.messageText, '\n')}`);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, path.dirname(cfgPath), undefined, cfgPath);
  // A solution-style config (Vite's default: no files of its own, only `references`) carries no `paths`, so every
  // alias import would silently stop resolving. Refuse it and name the referenced configs instead.
  const refs = parsed.projectReferences ?? [];
  const noInputs = parsed.fileNames.length === 0 || parsed.errors.some((e) => e.code === 18002 || e.code === 18003);
  if (refs.length > 0 && noInputs && !parsed.options.paths) {
    const names = refs.map((r) => path.relative(appDirAbs, r.path).split(path.sep).join('/')).join(', ');
    throw new Error(`tsconfig ${tsconfigRel} is solution-style (no files of its own, only "references": ${names}) and has no compilerOptions.paths. Set the app's \`tsconfig\` to the referenced config that holds compilerOptions.paths (e.g. tsconfig.app.json).`);
  }
  return { options: parsed.options, fileNames: parsed.fileNames };
}

export function parseFile(ts, abs) {
  const kind = /\.[jt]sx$/.test(abs) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(abs, readFileSync(abs, 'utf8'), ts.ScriptTarget.Latest, true, kind);
}
