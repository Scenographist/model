// Which specialist gets which request (#16)? Prints a confusion matrix over the fixed cases, with "person" as an answer of its own.
//   node bin/run.mjs scripts/measure-routing.ts boundary
import { readFileSync } from 'node:fs';
import { route, SPECIALISTS } from '../src/orchestration/index.ts';
import { sha256 } from '../src/core/digest.ts';

const set = process.argv[2] ?? '';
if (!['dev', 'unseen', 'boundary', 'challenge', 'authority'].includes(set)) throw new Error('name a set: dev, unseen, boundary, challenge or authority');
const bytes = readFileSync(new URL(`../tests/orchestration/routing-cases.${set}.json`, import.meta.url));
const cases = JSON.parse(bytes.toString('utf8')) as { id: string; text: string; paths: string[]; expect: string }[];
const names = [...SPECIALISTS.map((s) => s.id), 'person'], counts = new Map<string, number>(), reasons = new Map<string, number>(), wrong: string[] = [];
const add = (m: Map<string, number>, k: string): void => { m.set(k, (m.get(k) ?? 0) + 1); };
for (const c of cases) {
  const r = route({ text: c.text, paths: c.paths, wants: 'answer', evidence: ['code', 'research', 'failing-test', 'receipt', 'official-documentation'] }), got = r.outcome === 'person' ? 'person' : r.specialist;
  add(counts, `${c.expect} ${got}`);
  if (r.outcome === 'person') add(reasons, r.reason);
  if (got !== c.expect && got !== 'person') wrong.push(`${c.id} ${c.expect} -> ${got}`);
}
const n = (want: string, got: string): number => counts.get(`${want} ${got}`) ?? 0, sum = (f: (name: string) => number): number => names.reduce((t, x) => t + f(x), 0), fields = names.slice(0, -1);
console.log(`set ${set}, ${cases.length} cases, sha256 ${sha256(bytes)}\n`);
console.log(`| Wanted | ${fields.map((_, i) => i + 1).join(' | ')} | person |\n| --- |${' ---: |'.repeat(names.length)}`);
names.forEach((w, i) => { console.log(`| ${i < fields.length ? `${i + 1} ` : ''}${w} | ${names.map((g) => n(w, g) || '·').join(' | ')} |`); });
const specialist = cases.filter((c) => c.expect !== 'person').length;
console.log(JSON.stringify({ right: sum((x) => n(x, x)), of: cases.length, specialistRight: fields.reduce((t, x) => t + n(x, x), 0), specialistCases: specialist, sentToAPersonNeedlessly: fields.reduce((t, x) => t + n(x, 'person'), 0),
  wrongSpecialist: fields.reduce((t, w) => t + fields.reduce((u, g) => u + (g === w ? 0 : n(w, g)), 0), 0), personRight: n('person', 'person'), personCases: cases.length - specialist, personMissed: fields.reduce((t, g) => t + n('person', g), 0), reasons: Object.fromEntries([...reasons].sort()), wrong }, null, 1));
