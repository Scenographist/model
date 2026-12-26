import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ACTS, check, ENDS, page, PROBES, readTools, textProblems, walkThrough, type Handbook, type Runbook, type Walk } from '../../../../src/cloudflare/handbook/runbooks/index.ts';
import { CATALOG_SCHEMA } from '../../../../src/cloudflare/architecture/catalog/index.ts';
import { leaks } from '../../../../src/cloudflare/verification/simulator/index.ts';
import { loadThresholds } from '../../../../src/cloudflare/verification/scorecard/index.ts';

const K = 'contracts/cloudflare/handbook/runbooks/', json = (f: string) => JSON.parse(readFileSync(f, 'utf8')), book = (): Handbook => json(`${K}runbooks.v1.json`), walks = json(`${K}walkthroughs.json`).walks as Walk[], NOW = Date.parse('2026-12-26T00:00:00Z');
const versions = { node: readFileSync('.nvmrc', 'utf8').trim().replace(/^v/, '').split('.')[0]!, thresholds: loadThresholds('1').version, simulator: 'v1', 'provider-types': /cloudflare@([\d.]+) /.exec(readFileSync('contracts/cloudflare/verification/conformance/sample-registry.json', 'utf8'))![1]!,
  catalogue: /\/(v\d+)$/.exec(CATALOG_SCHEMA)![1]!, policy: /\/(v\d+)$/.exec(json('contracts/cloudflare/identity/policy/decision.v1.schema.json').$id)![1]! };

test('the handbook is sound, fits the versions in use, and the page is printed from it', () => {
  assert.deepEqual(check(book(), NOW, versions), []); assert.equal(readFileSync('docs/cloudflare/handbook/runbooks.md', 'utf8'), page(book()));
  for (const h of book().runbooks.filter((r) => r.impact === 'high')) assert.ok(h.owner && h.stop.length && h.recovery && h.escalation.to, h.id);
  assert.deepEqual(textProblems(page(book()).replace(/<br>|<a id="[a-z-]+">|<\/a>/g, ' ')), []); for (const f of readdirSync(`${K}templates`)) assert.deepEqual(textProblems(readFileSync(`${K}templates/${f}`, 'utf8')), [], f); assert.equal(readdirSync(`${K}templates`).length, 5);
});

test('34 walkthroughs follow the steps written by hand, with the expected number of changes', async (t) => {
  const books = book().runbooks; for (const r of books) assert.deepEqual(walks.filter((w) => w.runbook === r.id).map((w) => w.name).sort(), ['failed recovery', 'happy'], r.id);
  for (const w of walks) await t.test(`${w.runbook}: ${w.name}`, async () => {
    const r = books.find((b) => b.id === w.runbook)!, x = await walkThrough(r, w.set);
    assert.deepEqual([x.trace, x.end, x.changes], [w.trace, w.end, w.changes]); assert.equal(w.name === 'happy', w.end === 'done');
    // Changes only where a runbook has a change, all in the one development project, and few calls.
    assert.ok(x.changes <= r.steps.filter((s) => s.kind === 'effect').length); assert.ok(x.desk.sim.effects.every((e) => e.effect!.tenant === 'aurora' && e.effect!.environment === 'development')); assert.ok(x.desk.sim.attempts.length <= r.steps.length + 1);
    assert.deepEqual(leaks(x.desk.sim, { trace: x.trace, end: x.end }), []);
  });
  const used = new Set(books.flatMap((r) => r.steps.flatMap((s) => [s.run, s.act]))); assert.deepEqual([...Object.keys(PROBES), ...ACTS].filter((p) => !used.has(p)), []);
});

test('a lost answer ends as pending or done, never as failed, and is sent once', async () => {
  const r = book().runbooks.find((b) => b.id === 'deployment-uncertain')!, base = { live: 'old', build: 'success' };
  const end = async (faults: any[]) => { const x = await walkThrough(r, { facts: base, faults }); return [x.end, x.changes, x.desk.sim.attempts.filter((a) => a.mutating).length]; };
  assert.deepEqual(await end([{ probe: 'deploy', fault: 'lost-after' }]), ['done', 1, 1]); assert.deepEqual(await end([{ probe: 'deploy', fault: 'lost-before' }]), ['pending', 0, 1]);
  assert.deepEqual(await end([{ probe: 'deploy', fault: 'slow-view' }]), ['pending', 1, 1]); assert.deepEqual(await end([{ probe: 'live', fault: 'unavailable' }]), ['pending', 0, 0]); assert.deepEqual(await end([{ probe: 'deploy', fault: 'denied' }]), ['stopped', 0, 1]);
  // It was live already, or an earlier try may still arrive: nothing is sent.
  const idle = async (set: object) => { const x = await walkThrough(r, set); return [x.end, x.desk.sim.attempts.filter((a) => a.mutating).length]; };
  assert.deepEqual(await idle({ facts: { build: 'success' } }), ['done', 0]); assert.deepEqual(await idle({ facts: base, no: ['none-open'] }), ['pending', 0]);
  assert.equal(new Set(Object.values(ENDS)).size, 4);
});

test('a worse version goes back, a broken new token leaves the earlier one, and tables are not contents', async () => {
  const walk = (id: string, set: object) => walkThrough(book().runbooks.find((b) => b.id === id)!, set);
  const back = await walk('partial-deployment', { facts: { live: 'mixed' }, no: ['not-worse'] }); assert.deepEqual(back.trace.slice(-3), ['approve-return:yes', 'return:sent', 'look-back:wanted']); assert.deepEqual([back.end, back.changes], ['done', 1]);
  const token = await walk('token-rotation', { faults: [{ probe: 'token', fault: 'denied', times: 2 }] }); assert.equal(token.end, 'escalated'); assert.ok(!token.trace.some((t) => t.startsWith('withdraw-old'))); assert.equal(await token.desk.probe('old-token'), 'ok');
  assert.equal((await walk('restore-failed', { no: ['contents'] })).end, 'escalated');
  const stop = await walk('emergency-stop', { facts: { jobs: 'waiting', stop: 'ignored' } }); assert.equal(await stop.desk.probe('old-token'), 'denied');
});

test('without a yes nothing changes, in any runbook', async () => {
  for (const w of walks) { const r = book().runbooks.find((b) => b.id === w.runbook)!; for (const s of r.steps.filter((x) => x.approves)) { const x = await walkThrough(r, { ...w.set, no: [s.id] }); assert.ok(!x.trace.some((t) => t.startsWith(`${s.approves}:`)), `${r.id} ${s.id}`); assert.ok(!x.trace.includes(`${s.id}:no`) || x.end !== 'done' || x.trace.includes('look-back:wanted')); } }
  const x = await walkThrough(book().runbooks.find((b) => b.id === 'throttling')!, { faults: [{ probe: 'quota', fault: 'throttled', retryAfterSeconds: 61 }] }); assert.equal(x.end, 'pending'); assert.equal(x.desk.sim.attempts.length, 1);
});

test('broken runbooks and other versions are refused', async () => {
  const id = 'deployment-uncertain', broken = (change: (r: any) => void, part: RegExp) => { const h = structuredClone(book()) as any; change(h.runbooks.find((r: Runbook) => r.id === id)); const p = check(h, NOW, versions).filter((x) => x.startsWith(id)); assert.ok(p.some((x) => part.test(x)), `${part}: ${p.join('; ')}`); }, step = (r: any, s: string) => r.steps.find((x: any) => x.id === s);
  broken((r) => { delete step(r, 'deploy').next.unknown; }, /the outcomes are/); broken((r) => { step(r, 'look').next.wanted = 'nowhere'; }, /leads to nothing/); broken((r) => { step(r, 'look').next.wanted = 'end:great'; }, /leads to nothing/); broken((r) => { step(r, 'look').next.other = 'look'; }, /circle/);
  broken((r) => { step(r, 'build').next.success = 'deploy'; }, /without its approval/); broken((r) => { step(r, 'deploy').next.unknown = 'end:stopped'; }, /has to look/); broken((r) => { step(r, 'deploy').next.sent = 'end:done'; }, /has to be checked/); broken((r) => { step(r, 'deploy').kind = 'read'; }, /no read probe/); broken((r) => { step(r, 'approve').act = 'deploy-to-production'; }, /no such act/);
  // One yes does not pay for two changes.
  broken((r) => { step(r, 'look-after-loss').next.other = 'deploy-2'; r.steps.push({ ...step(r, 'deploy'), id: 'deploy-2', next: { sent: 'look', denied: 'end:stopped', unknown: 'end:pending' } }); }, /deploy-2: can be reached without/);
  for (const k of ['owner', 'recovery']) broken((r) => { r[k] = ''; }, new RegExp(`${k} is empty`)); broken((r) => { r.stop = []; }, /stop condition/); broken((r) => { r.status = 'live'; }, /status/); broken((r) => { r.steps.push({ ...step(r, 'look'), id: 'alone' }); }, /cannot be reached/);
  for (const [text, part] of [['Set <account id>', /placeholder/], ['TODO: write', /placeholder/], ['Run wrangler deploy', /command/], ['curl the endpoint', /command/], ['Use wget', /command/], ['Run npx wrangler d1 execute', /command/], ['Run wrangler --config x deploy', /command/], ['Set CF_API_KEY', /credential/], ['Use 0123456789abcdef0123456789abcdef', /identifier/], ['Export CLOUDFLARE_API_TOKEN', /credential/], ['Open /etc/key', /private path/]] as const) broken((r) => { step(r, 'look').say = text; }, part);
  assert.match(check(book(), NOW, { ...versions, node: '24' }).join(), /version of node/); assert.match(check(book(), NOW, { node: versions.node }).join(), /version of simulator: nobody said/); assert.match(check(book(), NOW, { ...versions, other: '1' }).join(), /not in the handbook/); assert.match(check(book(), Date.parse('2027-06-01T00:00:00Z'), versions).join(), /expired/);
  const h = structuredClone(book()) as any; h.runbooks[0].steps[0].next = {}; await assert.rejects(walkThrough(h.runbooks[0], {}), (e: any) => e.code === 'BROKEN_RUNBOOK');
});

const CATALOGUE = new URL('../../../../src/cloudflare/architecture/catalog/index.ts', import.meta.url);
test('every probe names its tool or says why there is none', () => {
  const tools = readTools();
  assert.deepEqual(Object.keys(tools).sort(), Object.keys(PROBES).sort());
  for (const [k, t] of Object.entries(tools)) assert.ok(t.operation ?? t.note, k);
});
test('the tools exist in the catalogue, and only a changing step has a changing tool', { skip: existsSync(CATALOGUE) ? false : 'needs the branch of #73 and the tools of the other issues' }, async () => {
  const lib = await import(CATALOGUE.href), catalog = lib.compileCatalog(await lib.loadFragments(), { ungated: true }) as { operations: readonly { tool: string; variant: string; effect: string }[] };
  const known = new Map(catalog.operations.map((o) => [`${o.tool}/${o.variant}`, o.effect])), missing: string[] = [];
  for (const [k, { operation }] of Object.entries(readTools())) {
    if (operation === null) continue;
    if (!known.has(operation)) { missing.push(operation); continue; }
    assert.equal(known.get(operation) === 'write', PROBES[k]!.kind === 'effect', operation);
  }
  // These are on branches whose fragments are not published yet.
  assert.deepEqual(missing.filter((m) => !['job.get/default', 'usage.inspect/anomaly'].includes(m)), []);
});
