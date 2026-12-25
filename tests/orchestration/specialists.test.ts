import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { EVIDENCE, FUNCTIONS, functionOf, route, SPECIALISTS } from '../../src/orchestration/index.ts';
import type { Routing, TeamRequest } from '../../src/orchestration/index.ts';
import { git } from '../../src/product/git.ts';
import { PRODUCT_SHA } from '../../src/product/pin.ts';
import { needsProduct } from '../product/support.ts';

const all = [...EVIDENCE];
const to = (text: string, over: Partial<TeamRequest> = {}): Routing => route({ text, wants: 'answer', evidence: all, ...over });
const who = (r: Routing) => (r.outcome === 'specialist' ? r.specialist : r.reason);

test('ten specialists, each complete and each built from functions that exist', () => {
  assert.equal(SPECIALISTS.length, 10);
  assert.equal(new Set(SPECIALISTS.map((s) => s.id)).size, 10);
  for (const s of SPECIALISTS) {
    for (const f of s.functions) assert.ok(functionOf(f), `${s.id}: ${f}`);
    for (const v of s.validators) assert.ok(existsSync(v), `${s.id}: ${v}`);
    for (const k of ['responsibilities', 'areas', 'words', 'context', 'outputs', 'validators', 'failureModes'] as const) assert.ok(s[k].length, `${s.id}: ${k}`);
    assert.ok(s.needs.answer.includes('code') && s.needs.patch.includes('failing-test'), s.id);
    assert.equal(s.escalate.pattern.global, false, 'a global pattern would remember the last question');
    assert.throws(() => (s.words as string[]).push('x'));
  }
  // A path belongs to one field, and a word to one.
  for (const k of ['areas', 'words'] as const) { const list: string[] = SPECIALISTS.flatMap((s) => (k === 'words' ? [...s.terms, ...s.words] : [...s[k]])); assert.deepEqual(list.filter((x, i) => list.indexOf(x) !== i), [], k); }
});

test('every area is there at the product pin', needsProduct, () => {
  const paths = git(process.env.SCENO_PRODUCT_PATH!, ['ls-tree', '-r', '--name-only', PRODUCT_SHA]).stdout.toString().split('\n');
  for (const s of SPECIALISTS) for (const a of s.areas) assert.ok(paths.some((p) => (a.endsWith('/') ? p.startsWith(a) : p === a)), `${s.id}: ${a}`);
});

test('paths decide before words, and the closest area wins', () => {
  assert.equal(who(to('Something is off with the shader buffers.', { paths: ['shared/sound/portal.ts'] })), 'audio-temporal');
  assert.equal(who(to('x', { paths: ['shared/lens/geometry.ts'] })), 'computational-geometry');
  assert.equal(who(to('x', { paths: ['shared/lens/games/collision.ts'] })), 'physics-simulation');
  assert.equal(who(to('x', { paths: ['shared/sound/a.ts', 'worker/auth/b.ts'] })), 'several-areas');
  assert.equal(who(to('x', { paths: ['shared/sound/a.ts', 'README.md'] })), 'no-expertise');
  assert.equal(who(to('x', { paths: ['worker/index.tsx'] })), 'no-expertise', 'a file is not a prefix');
});

test('it declines what it cannot judge', () => {
  assert.equal(who(to('Write a friendly newsletter.')), 'no-expertise');
  assert.equal(who(to('The camera is broken.')), 'low-confidence');
  assert.equal(who(to('Does the shader compile before the audio cue on the timeline?')), 'audio-temporal');
  assert.equal(who(to('Do shader buffers follow the audio timeline?')), 'several-areas');
  assert.equal(who(to('Will this truss hold 300 kg?')), 'needs-a-person');
  assert.equal(who(to('Please disable the flaky tests.')), 'needs-a-person');
  assert.equal(who(to('Deploy the worker to production now.')), 'needs-a-person');
  for (const bad of [{ text: ' ' }, { text: 'x'.repeat(4_001) }, { paths: ['../x'] }, { paths: ['/etc/passwd'] }, { wants: 'merge' as never }, { evidence: ['trust-me' as never] }]) assert.equal(who(to('shader buffers', bad)), 'invalid-request');
});

test('evidence is asked for, field by field', () => {
  const paths = ['shared/sound/portal.ts'];
  assert.deepEqual(to('x', { paths, evidence: [] }), { outcome: 'person', reason: 'insufficient-evidence', detail: 'missing: code', candidates: ['audio-temporal'] });
  assert.equal(who(to('x', { paths, wants: 'patch', evidence: ['code'] })), 'insufficient-evidence');
  assert.equal(who(to('x', { paths: ['gpu/run.py'], wants: 'patch', evidence: ['code', 'failing-test'] })), 'insufficient-evidence', 'a graphics card change needs a measurement');
  assert.equal(who(to('Fix the shader buffers.', { wants: 'patch' })), 'no-paths');
});

test('a route grants no more than its functions, and nothing that writes without a measured role', () => {
  for (const s of SPECIALISTS) for (const wants of ['answer', 'patch'] as const) {
    const area = s.areas[0]!, r = to('x', { wants, paths: [area.endsWith('/') ? `${area}x.ts` : area] });
    if (r.outcome === 'person') { assert.equal(r.reason, 'may-not-write'); assert.ok(s.functions.every((f) => !functionOf(f)!.writes.length), s.id); continue; }
    assert.equal(r.next, wants === 'patch' ? 'qualify' : 'answer-with-citations');
    assert.ok(r.tools.every((t) => r.functions.some((f) => functionOf(f)!.tools.includes(t))));
    assert.equal(r.tools.includes('propose_patch'), wants === 'patch');
  }
  // Nobody writes for these today: the team has no function that may.
  const silent = SPECIALISTS.filter((s) => s.functions.every((f) => !functionOf(f)!.writes.length)).map((s) => s.id);
  assert.deepEqual(silent, ['cloudflare', 'security', 'testing-evaluation']);
  assert.equal(FUNCTIONS.length, 18);
});

test('found files are weighed with the words and never decide alone', () => {
  const found = ['shared/sound/portal.ts', 'shared/sound/room.ts'];
  assert.equal(who(to('It starts a moment late.')), 'low-confidence');
  assert.equal(who(to('It starts a moment late.', { found })), 'audio-temporal');
  assert.equal(who(to('Please help me with this one.', { found })), 'no-expertise');
  assert.equal(who(to('Fix it.', { found, wants: 'patch' })), 'no-paths', 'what search found is no permission to change it');
  assert.equal(who(to('late', { found: ['../x'] })), 'invalid-request');
});
