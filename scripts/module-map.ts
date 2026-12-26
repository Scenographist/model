// Reads docs/native-migration/module-map.json against the Git tree.
//   node bin/run.mjs scripts/module-map.ts           what each part holds, as a table
//   node bin/run.mjs scripts/module-map.ts --files   every file with its part, class, lines and SHA-256, as JSON
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../src/core/digest.ts';

export interface Part { readonly id: string; readonly title: string; readonly system: string; readonly kind: 'control' | 'compute'; readonly class: string; readonly paths: readonly string[]; readonly now: string; readonly target: string; readonly ownerIssue: number; readonly tests: readonly string[]; readonly dataSize: string; readonly why: string; readonly oracle?: string; readonly gate?: string }
export interface Planned { readonly id: string; readonly title: string; readonly system: string; readonly language: string; readonly path: string; readonly ownerIssue: number; readonly oracle: string; readonly why: string }
export interface Rule { readonly from: string; readonly never: readonly string[]; readonly except?: readonly string[]; readonly why: string }
export interface ModuleMap {
  readonly schema: string; readonly audited: Readonly<Record<string, string>>; readonly classes: Readonly<Record<string, string>>; readonly systems: Readonly<Record<string, string>>;
  readonly responsibilities: readonly Part[]; readonly planned: readonly Planned[]; readonly pendingPaths: readonly string[];
  readonly sessions: Readonly<Record<string, readonly number[]>>; readonly dependencyRules: readonly Rule[];
}

const root = fileURLToPath(new URL('../', import.meta.url));
export const readMap = (): ModuleMap => JSON.parse(readFileSync(`${root}docs/native-migration/module-map.json`, 'utf8')) as ModuleMap;
export const tracked = (...paths: string[]): string[] => execFileSync('git', ['-C', root, 'ls-files', '-z', '--', ...paths], { encoding: 'utf8' }).split('\0').filter(Boolean);
export const under = (file: string, path: string): boolean => file === path || file.startsWith(`${path}/`);

/** The part that a file belongs to: the one with the longest matching path. */
export function partOf(map: ModuleMap, file: string): Part | undefined {
  let best: { part: Part; length: number } | undefined;
  for (const part of map.responsibilities) for (const path of part.paths) if (under(file, path) && path.length > (best?.length ?? -1)) best = { part, length: path.length };
  return best?.part;
}

/** Files of this repository that a source file imports, also for types only. */
export function importsOf(file: string, text: string): string[] {
  const found = text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.[^'"]+)['"]/g);
  return [...found].map((m) => posix.normalize(posix.join(dirname(file), m[1] as string)));
}
export function ruleProblems(rules: readonly Rule[], file: string, imports: readonly string[]): string[] {
  return rules.filter((r) => under(file, r.from)).flatMap((r) => imports
    .filter((i) => r.never.some((n) => under(i, n)) && !(r.except ?? []).some((e) => under(i, e))).map((i) => `${file} imports ${i}: ${r.why}`));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const map = readMap(), files = tracked('src').map((path) => {
    const text = readFileSync(root + path, 'utf8'), part = partOf(map, path);
    return { path, part: part?.id ?? null, class: part?.class ?? null, lines: text.split('\n').length - 1, sha256: sha256(text) };
  });
  if (process.argv.includes('--files')) console.log(JSON.stringify(files, null, 1));
  else for (const p of map.responsibilities) {
    const own = files.filter((f) => f.part === p.id);
    console.log([p.id.padEnd(20), String(own.length).padStart(4), 'files', String(own.reduce((n, f) => n + f.lines, 0)).padStart(6), 'lines ', p.class].join(' '));
  }
}
