import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { problemsOf, readEvents, renew, withRenderer, type Inventory, type Skip } from '../../scripts/skips.ts';

const at = (p: string): URL => new URL(`../../${p}`, import.meta.url), real = JSON.parse(readFileSync(at('contracts/testing/skips.v1.json'), 'utf8')) as Inventory;
const skip = (test: string, over: Partial<Skip> = {}): Skip => ({ test, file: 'tests/a.test.ts', reason: 'no product', group: false, ...over });
const list: Inventory = { ...real, entries: [{ file: 'tests/a.test.ts', tests: ['one', 'two'], groups: ['all'], reasons: ['no product'], needs: ['a clone'], issue: 1, status: 'passed', remedy: 'none' }] };
const three = [skip('one'), skip('two'), skip('all', { group: true })], totals = (skipped: number, over = {}) => ({ skipped, todo: 0, failed: 0, cancelled: 0, ...over });

/** Whether the source holds this name, whole or as a template such as `${kind} keeps its answers`. A template needs some fixed words, or it would fit every name. */
const names = (text: string, name: string): boolean => text.includes(name) || [...text.matchAll(/`([^`\n]*\$\{[^`\n]*)`/g)].some(([, template]) => {
  const fixed = template!.split(/\$\{[^}]*\}/);
  return fixed.join('').trim().length >= 10 && new RegExp(`^${fixed.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`).test(name);
});

test('the committed list explains every entry, and its files exist and still name the tests', () => {
  assert.ok(real.entries.length > 40);
  for (const e of real.entries) {
    assert.ok(existsSync(at(e.file)), e.file);
    assert.ok(e.needs.length && e.issue > 0 && e.status && e.remedy && e.reasons.every(Boolean) && e.tests.length + e.groups.length, e.file);
    const text = readFileSync(at(e.file), 'utf8').replaceAll("\\'", "'");
    for (const t of [...e.tests, ...e.groups]) assert.ok(names(text, t), `${e.file}: ${t}`);
  }
});

test('a name made from a template counts, and another or an empty one does not', () => {
  const text = 'describe(`${who} keeps its answers (when moved)`, () => {}); test(`${a}: ${b}`, () => {});';
  assert.ok(names(text, 'the product keeps its answers (when moved)'));
  assert.ok(!names(text, 'the product loses its answers (when moved)') && !names(text, 'the product: anything'));
});
test('a run that matches the list has no problems', () => { assert.deepEqual(problemsOf(list, three, totals(2)), []); });
test('a new skip, a vanished one, another reason, no reason and a second one of the same name are problems', () => {
  const said = (s: Skip[], n = s.filter((x) => !x.group).length) => problemsOf(list, s, totals(n)).join('\n');
  assert.match(said([...three, skip('three')]), /not on the list: tests\/a\.test\.ts: three/);
  assert.match(said(three.slice(1)), /ran or is gone: tests\/a\.test\.ts: one/);
  assert.match(said([skip('one', { reason: 'too slow' }), ...three.slice(1)]), /another reason/);
  assert.match(said([skip('one', { reason: '' }), ...three.slice(1)]), /without a reason/);
  assert.match(said([...three, skip('one')]), /twice/);
});
test('the count of the run must equal the names, and a broken run proves nothing', () => {
  assert.match(problemsOf(list, three, totals(3)).join(), /counted 3 skipped tests, but 2 were named/);
  assert.match(problemsOf(list, three, totals(2, { todo: 1 })).join(), /counted 3/);
  assert.match(problemsOf(list, three, totals(2, { failed: 1 })).join(), /proves nothing/);
  assert.deepEqual(problemsOf(list, three, null), ['The test totals are missing']);
  assert.equal(readEvents(`${JSON.stringify(three[0])}\n`).totals, null, 'cut off before the end');
});
test('new names do not come with an explanation', () => {
  const next = renew(list, [...three, skip('other', { file: 'tests/b.test.ts' })]);
  assert.equal(next.entries[0]!.issue, 1);
  assert.match(problemsOf(next, [...three, skip('other', { file: 'tests/b.test.ts' })], totals(3)).join(), /Not explained: tests\/b/);
});

test('where an offline renderer is there, what only waits for it has to run', () => {
  const none = 'SCENO_BPY_PYTHON is not set: no offline renderer was run', e = list.entries[0]!, drawn = { ...e, file: 'tests/b.test.ts', tests: ['drawn', 'against the product'], groups: [], reasons: [none] };
  const both: Inventory = { ...list, entries: [e, { ...drawn, withRenderer: { tests: ['against the product'], reasons: ['no product'] } }] }, b = (test: string, reason: string): Skip => skip(test, { file: 'tests/b.test.ts', reason });
  assert.deepEqual(problemsOf(both, [...three, b('drawn', none), b('against the product', none)], totals(4)), []);
  assert.deepEqual(problemsOf(withRenderer(both), [...three, b('against the product', 'no product')], totals(3)), []);
  // It was there and was not used, or a test that needs more was dropped from the list.
  assert.deepEqual(problemsOf(withRenderer(both), [...three, b('drawn', none), b('against the product', 'no product')], totals(4)), ['Skipped, but not on the list: tests/b.test.ts: drawn']);
  assert.deepEqual(problemsOf(withRenderer({ ...both, entries: [e, drawn] }), [...three, b('against the product', 'no product')], totals(3)), ['Skipped, but not on the list: tests/b.test.ts: against the product']);
  assert.deepEqual(renew(both, [b('drawn', none)]).entries[0]!.withRenderer, both.entries[1]!.withRenderer);
  assert.deepEqual(withRenderer(real).entries.filter((x) => x.reasons.some((r) => r.startsWith('SCENO_BPY_PYTHON'))), []);
});

test('a test that fails or is cut off is named, and the group around it is not', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skips-test-')), file = join(dir, 'x.test.mjs');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(file, "import { describe, it } from 'node:test';\ndescribe('group', () => { it('bad', () => { throw new Error('no such thing\\nmore'); }); it('good', () => {}); it('slow', { timeout: 50 }, () => new Promise((r) => setTimeout(r, 2000))); });\n");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [`--test-reporter=${fileURLToPath(new URL('../../scripts/skip-reporter.mjs', import.meta.url))}`, '--test-reporter-destination=stdout', '--test', file], { encoding: 'utf8', env });
  const { failures, skips } = readEvents(r.stdout);
  assert.deepEqual(failures.map((f) => [f.failed, f.why]), [['bad', 'no such thing'], ['slow', 'test timed out after 50ms']]);
  assert.deepEqual(skips, []);
});
