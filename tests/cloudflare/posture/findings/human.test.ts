// The commands for an evaluation by people work, and a set that cannot count gives no score. The people are made up.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { disagreements, type Judged, packet, problems } from './human.ts';
import type { Case } from './support.ts';

const SCRIPT = fileURLToPath(new URL('./human.ts', import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT, ...args], { encoding: 'utf8' });
const mode = (n: number): Case => ({ id: `p-${n}`, area: 'tls', change: { '/provider/ssl': n < 60 ? 'off' : 'strict', '/note': n } });
const cases = Array.from({ length: 100 }, (_, n) => mode(n));
const judged = (by: string, more: Judged['labels'] = {}): Judged => ({ by, labels: { ...Object.fromEntries(cases.map((c, n) => [c.id, n < 60 ? [['deviation', 'critical', 'tls-mode', 'site']] : []])), ...more } });

const AUTHORS = ['person:author'];

test('the packet has the current rules and no label, answer or score', () => {
  const files = packet();
  assert.deepEqual(Object.keys(files).sort(), ['examples.json', 'instructions.md', 'rules.json', 'world.json']);
  const examples = JSON.parse(files['examples.json']!) as Record<string, unknown>[];
  assert.ok(examples.length === 12 && examples.every((e) => Object.keys(e).sort().join() === 'area,change,id'));
  assert.ok(!/recall|precision|deviation/.test(files['world.json']! + files['rules.json']!));
});

test('a set needs enough cases, two people, a label for each case and nothing that was seen before', () => {
  const [a, b] = [judged('person:one'), judged('person:two')];
  assert.deepEqual(problems(cases, a, b, AUTHORS), []);
  const says = (what: RegExp, c: readonly Case[], x: Judged, y: Judged, authors: readonly string[] = AUTHORS) => { const p = problems(c, x, y, authors); assert.ok(p.some((q) => what.test(q)), `${what}: ${p.join('; ')}`); };
  says(/one person judged twice/, cases, a, judged('person:one'));
  says(/has no name/, cases, a, judged(' '));
  says(/99 cases/, cases.slice(1), a, b);
  says(/39 clean/, cases, judged('person:one', { 'p-60': [['deviation', 'low', 'tls-mode', 'site']] }), b);
  says(/no label for p-3/, cases, a, { by: 'person:x', labels: Object.fromEntries(Object.entries(b.labels).filter(([id]) => id !== 'p-3')) });
  says(/which is no case/, cases, a, judged('person:x', { other: [] }));
  says(/does not fit/, cases, a, judged('person:x', { 'p-1': [['deviation', 'not-rated', 'tls-mode', 'site']] }));
  says(/does not fit/, cases, a, judged('person:x', { 'p-1': [['deviation', 'high', 'no-such-rule', 'site']] }));
  says(/changes the same as/, [...cases, { ...mode(5), id: 'again' }], a, b);
  says(/two cases have one id/, [...cases, { ...mode(200), id: 'p-1' }], a, b);
  assert.deepEqual(disagreements(cases, a, judged('person:x', { 'p-7': [] })), ['p-7']);
});

test('two different people judge, no program does, and none of them wrote a case', () => {
  const said = (one: string, two: string, authors: readonly string[] = AUTHORS): string[] => problems(cases, judged(one), judged(two), authors);
  assert.deepEqual([said('person:ana-lima', 'person:bo'), said('person:Ana Lima', 'person:bo', ['agent:claude-3', 'person:cy'])], [[], []]);
  for (const same of ['person:ANA LIMA', ' person:ana  lima ', 'person:ana.lima', 'person:ana_lima', 'person: Ana-Lima', '\uff50erson:ana-lima', 'person:ana\u200b-lima', 'person:ana\u00a0lima']) assert.deepEqual(said('person:ana-lima', same), ['one person judged twice'], JSON.stringify(same));
  // A Cyrillic letter that looks the same is no plain letter.
  for (const no of ['person one', 'ana', 'agent:one', 'person:', 'person:\u0430na', 'session-6', 'author']) assert.match(said('person:bo', no).join(), /the second judge is not a person: id/, no);
  for (const no of ['person:claude-agent-1', 'person:Claude', 'person:GPT-5', 'person:gpt5', 'person:gemini.pro', 'person:model-a', 'person:review bot']) assert.match(said(no, 'person:bo').join(), /the first judge names a program/, no);
  for (const by of ['person:author', 'Person:AUTHOR ']) { assert.match(said(by, 'person:bo').join(), /the first judge wrote cases/); assert.match(said('person:bo', by).join(), /the second judge wrote cases/); }
  assert.match(said('person:a1', 'person:b1', []).join(), /nobody says who wrote/); assert.match(said('person:a1', 'person:b1', ['somebody']).join(), /an author has no/); assert.match(problems(cases, judged('person:a1'), judged('person:b1'), 'person:author' as never).join(), /nobody says who wrote/);
});

test('the commands write the packet once, refuse a set that cannot count, and score one that can', () => {
  const dir = mkdtempSync(join(tmpdir(), 'people-'));
  try {
    assert.equal(run('packet', dir).status, 0);
    assert.notEqual(run('packet', dir).status, 0, 'nothing is written over');
    assert.equal(run('nonsense', dir).status, 2);
    const put = (name: string, v: unknown) => writeFileSync(join(dir, name), JSON.stringify(v));
    // Each case also has a stranger's record, which must not matter.
    const set = cases.map((c, n) => ({ ...c, change: n < 60 ? { '/provider/ssl/value': n % 2 ? 'off' : 'flexible', [`/provider/otherDns/s${n}`]: { type: 'A', proxied: true } } : { [`/provider/otherDns/s${n}`]: { type: 'A', proxied: true } } }));
    put('authors.json', AUTHORS); put('cases.json', set); put('labels-first.json', judged('person:one')); put('labels-second.json', judged('person:one'));
    const refused = run('score', dir);
    assert.deepEqual([refused.status, Object.keys(JSON.parse(refused.stdout) as object).includes('byFirst')], [1, false]);
    put('labels-second.json', judged('person:two', { 'p-60': [['missing-evidence', 'not-rated', 'tls-mode', 'site']] }));
    const checked = JSON.parse(run('check', dir).stdout) as { people: object; problems: string[]; judgesDisagree: string[]; byFirst?: object };
    assert.deepEqual([checked.problems, checked.judgesDisagree, checked.byFirst], [[], ['p-60'], undefined]);
    assert.deepEqual(checked.people, { firstJudge: 'person:one', secondJudge: 'person:two', authors: ['person:author'], note: 'These ids are claimed and not proven. Nothing here checks who somebody is.' });
    const scored = run('score', dir);
    assert.match(scored.stdout, /person:one[^]*person:two[^]*claimed and not proven/);
    const { byFirst } = JSON.parse(scored.stdout) as { byFirst: { cases: object; strict: object } };
    assert.deepEqual([scored.status, byFirst.cases, byFirst.strict], [0, { answered: 100, refused: 0, clean: 40 }, { recall: 1, criticalRecall: 1 }]);
    assert.equal(readdirSync(dir).length, 8);
    assert.match(readFileSync(join(dir, 'instructions.md'), 'utf8'), /How to write a case and a label/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
