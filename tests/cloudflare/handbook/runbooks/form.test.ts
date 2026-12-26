import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Handbook } from '../../../../src/cloudflare/handbook/runbooks/index.ts';
import { walk } from '../../../../scripts/walk-runbooks.ts';

const root = new URL('../../../../', import.meta.url), file = (f: string): string => readFileSync(new URL(f, root), 'utf8');
const form = file('docs/cloudflare/handbook/walkthrough-form.md'), book = JSON.parse(file('contracts/cloudflare/handbook/runbooks/runbooks.v1.json')) as Handbook;
const commands = [...form.matchAll(/```bash\n([^`]+)\n```/g)].map((m) => m[1]!), run = (c: string) => { const [cmd, ...args] = c.split(' '); return spawnSync(cmd!, args, { cwd: fileURLToPath(root), encoding: 'utf8' }); };

test('every command of the form runs offline and shows what the form says', async (t) => {
  assert.ok(commands.length >= 9);
  for (const c of commands) await t.test(c, () => {
    assert.match(c, /^(git rev-parse HEAD|node --version|node bin\/run(-tests)?\.mjs (scripts\/walk-runbooks\.ts|tests\/)[\w\/. -]*)$/);
    const r = run(c); assert.equal(r.status, 0, r.stdout + r.stderr);
  });
  assert.ok(run('node bin/run.mjs scripts/walk-runbooks.ts').stdout.endsWith('34 of 34 walkthroughs went as written\n'));
  const client = run('node bin/run.mjs scripts/walk-runbooks.ts --client').stdout; for (const s of ['denied, INVALID', 'denied, DENIED', 'refused, Unknown tool', '7 of 7 requests ended as written']) assert.ok(client.includes(s), s);
});

test('the parts of the form cover every runbook', () => {
  const named = new Set(commands.flatMap((c) => c.split(' ').slice(3)));
  assert.deepEqual(book.runbooks.map((r) => r.id).filter((id) => !named.has(id)), []);
});

test('nobody has signed the form', () => {
  const result = form.slice(form.indexOf('## Result'), form.indexOf('A "no" or "unsure"')), rows = result.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| ---') && !/^\| (\||Part \||Role \|)/.test(l));
  assert.equal(rows.length, 13);
  for (const r of rows) assert.ok(r.split('|').slice(2).every((c) => c.trim() === ''), r);
});

test('an unknown runbook is refused, and a walkthrough that goes another way is told', async () => {
  const lines: string[] = []; assert.equal(await walk(['token-rotation', 'nothing'], (l) => lines.push(l)), 2); assert.match(lines.join(), /called nothing/);
  assert.equal(await walk(['throttling'], () => {}), 0);
});
