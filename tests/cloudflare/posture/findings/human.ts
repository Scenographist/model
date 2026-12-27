// An evaluation by people: `packet <folder>` writes what authors and judges get, `check <folder>` says whether
// a set can be frozen, and `score <folder>` runs it. See docs/cloudflare/verification/human-evaluation.md.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256 } from '../../../../src/core/digest.ts';
import { RULES } from '../../../../src/cloudflare/posture/findings/index.ts';
import { casesOf, fileOf, measure, outcomes, sameAs } from './evaluation.ts';
import { type Case, CASES, worldOf } from './support.ts';

export type Label = readonly string[];
/** One person's labels. */
export interface Judged { readonly by: string; readonly labels: Readonly<Record<string, readonly Label[]>> }
/** Words that name a program and no person. Somebody who is really called so uses initials. */
const PROGRAMS = new Set(['agent', 'ai', 'anthropic', 'assistant', 'bot', 'chatgpt', 'claude', 'codex', 'copilot', 'deepseek', 'gemini', 'gemma', 'gpt', 'grok', 'haiku', 'llama', 'llm', 'mistral', 'model', 'openai', 'opus', 'qwen', 'robot', 'session', 'sonnet', 'subagent', 'system']);
/** One spelling for one id: width, case, spaces, dots and invisible characters make no other person. */
export const personOf = (id: unknown): string => (typeof id === 'string' ? id.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '').trim().replace(/[\s._-]+/gu, '-').replace(/^person-?:-?/, 'person:') : '');
/** Why this is no id of a person, or null. Only plain letters, so that a look-alike of another alphabet is no second person. */
function notPerson(id: unknown): string | null {
  const known = personOf(id);
  if (!/^person:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(known)) return 'is not a person: id with plain letters and digits';
  return known.slice(7).split(/-|(?<=[a-z])(?=[0-9])/).some((w) => PROGRAMS.has(w)) ? 'names a program' : null;
}
const CLAIMED = 'These ids are claimed and not proven. Nothing here checks who somebody is.';
const NEEDED = { cases: 100, clean: 40 } as const;

/** The files for people who write or judge cases. None shows what the tool says, or a label. */
export function packet(): Readonly<Record<string, string>> {
  const instructions = fileOf(5)('instructions.md');
  const old = RULES.filter((r) => !instructions.includes(`\`${r.id}\` ${r.version}`)).map((r) => r.id);
  // Texts about another version would make people judge something else.
  if (old.length) throw new Error(`the instructions are about other versions of: ${old.join(', ')}`);
  return {
    'instructions.md': instructions, 'world.json': `${JSON.stringify(worldOf(), null, 1)}\n`, 'rules.json': `${JSON.stringify(RULES.map(({ id, version }) => ({ id, version })), null, 1)}\n`,
    'examples.json': `${JSON.stringify(CASES.filter((_, n) => n % Math.ceil(CASES.length / 12) === 0).slice(0, 12), null, 1)}\n`,
  };
}

/** What is wrong with a set. An empty list means that it can be frozen. */
export function problems(cases: readonly Case[], first: Judged, second: Judged, authors: readonly string[]): string[] {
  const out: string[] = [], ids = new Set(cases.map((c) => c.id)), seen = new Map([...CASES, ...[2, 3, 4, 5].flatMap(casesOf)].map((c) => [sameAs(c), c.id]));
  const listed: readonly unknown[] = Array.isArray(authors) ? authors : [], wrote = new Set(listed.map(personOf));
  // An author who is a program may have written the cases. It has to be named all the same, as a person would.
  if (!listed.length) out.push('nobody says who wrote the cases');
  for (const a of listed) if (typeof a !== 'string' || !/^(?:person|agent):[a-z0-9]+(?:-[a-z0-9]+)*$/.test(personOf(a).replace(/^agent-?:-?/, 'agent:'))) out.push(`an author has no person: or agent: id: ${JSON.stringify(a)}`);
  if (ids.size !== cases.length) out.push('two cases have one id');
  for (const c of cases) {
    const earlier = seen.get(sameAs(c));
    if (earlier) out.push(`${c.id} changes the same as ${earlier}`);
    seen.set(sameAs(c), c.id);
  }
  for (const [who, j] of [['first', first], ['second', second]] as const) {
    if (typeof j.by !== 'string' || !j.by.trim()) out.push(`the ${who} judge has no name`);
    else if (notPerson(j.by) !== null) out.push(`the ${who} judge ${notPerson(j.by)}: ${JSON.stringify(j.by)}`);
    else if (wrote.has(personOf(j.by))) out.push(`the ${who} judge wrote cases: ${personOf(j.by)}`);
    for (const id of ids) if (!Array.isArray(j.labels[id])) out.push(`the ${who} judge has no label for ${id}`);
    for (const [id, labels] of Object.entries(j.labels)) {
      if (!ids.has(id)) out.push(`the ${who} judge has a label for ${id}, which is no case`);
      for (const l of labels) if (!['deviation', 'missing-evidence'].includes(l[0]!) || !RULES.some((r) => r.id === l[2]) || l.length < 4 || l.length > 5 || (l[0] === 'missing-evidence') !== (l[1] === 'not-rated')) out.push(`the ${who} judge has a label for ${id} that does not fit: ${JSON.stringify(l)}`);
    }
  }
  if (personOf(first.by) === personOf(second.by)) out.push('one person judged twice');
  if (cases.length < NEEDED.cases) out.push(`${cases.length} cases, and ${NEEDED.cases} are needed`);
  const clean = cases.filter((c) => first.labels[c.id]?.length === 0).length;
  if (clean < NEEDED.clean) out.push(`${clean} clean cases, and ${NEEDED.clean} are needed`);
  return out;
}
const lines = (l: readonly Label[] | undefined): string => JSON.stringify([...(l ?? [])].map((x) => x.join('|')).sort());
export const disagreements = (cases: readonly Case[], first: Judged, second: Judged): string[] => cases.filter((c) => lines(first.labels[c.id]) !== lines(second.labels[c.id])).map((c) => c.id);

async function main([what, folder]: readonly string[]): Promise<number> {
  if (!folder || !['packet', 'check', 'score'].includes(what!)) { console.error('usage: human.ts packet|check|score <folder>'); return 2; }
  const dir = resolve(folder);
  if (what === 'packet') {
    mkdirSync(dir, { recursive: true });
    // It never writes over the work of a person.
    for (const [name, text] of Object.entries(packet())) writeFileSync(join(dir, name), text, { flag: 'wx' });
    return 0;
  }
  const names = ['cases.json', 'labels-first.json', 'labels-second.json', 'authors.json'], texts = names.map((n) => readFileSync(join(dir, n), 'utf8'));
  const cases = JSON.parse(texts[0]!) as Case[], first = JSON.parse(texts[1]!) as Judged, second = JSON.parse(texts[2]!) as Judged, authors = JSON.parse(texts[3]!) as string[];
  const wrong = problems(cases, first, second, authors);
  const about = {
    people: { firstJudge: personOf(first.by), secondJudge: personOf(second.by), authors: Array.isArray(authors) ? authors.map(personOf) : [], note: CLAIMED },
    digests: Object.fromEntries(names.map((n, i) => [n, sha256(texts[i]!)])), rules: RULES.map((r) => `${r.id}@${r.version}`), judgesDisagree: disagreements(cases, first, second), problems: wrong };
  // The numbers are not shown for a set that cannot count. Whoever saw them could still change it.
  if (what === 'check' || wrong.length) { console.log(JSON.stringify(about, null, 1)); return wrong.length ? 1 : 0; }
  const found = await outcomes(cases);
  console.log(JSON.stringify({ ...about, byFirst: measure(found, first.labels), bySecond: measure(found, second.labels), found }, null, 1));
  return 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
