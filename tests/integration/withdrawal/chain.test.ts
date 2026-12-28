// One source is withdrawn while the epoch stays the same, at each step of the way (#218, #229, #240, #242, #293).
// The Python worker and the Rust search are the real programs. All data is made up, the encoder counts words,
// and the planner is a script: this shows what is still given out, and nothing about quality.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../../src/research/canonical.ts';
import { PERMISSIONS, recordsFrom, type FilePermission, type Permissions } from '../../../src/research/permissions.ts';
import { claimCandidates, encodeProjection, project, ProjectionGate, type Projection, type ProjectOptions } from '../../../src/research/projection.ts';
import { reconcile } from '../../../src/research/reconcile.ts';
import { subjectOf, symbolChunks } from '../../../src/retrieval/corpus.ts';
import { NativeRetrieval, startRetrieval } from '../../../src/retrieval/native.ts';
import { sceneContext, type ContextPorts } from '../../../src/scene/context/index.ts';
import { records } from '../../scene/graph/support.ts';
import { assistant, everything } from '../../scene/query/support.ts';
import { needsProduct } from '../../scene/support.ts';
import { manifest, reader, syntheticRow, tsv, COLUMNS } from '../../research/fixtures.ts';
import { allow, FakeAdmission, SHA } from '../../retrieval/fixtures.ts';

const python = process.env.SCENO_ML_PYTHON, searcher = process.env.SCENO_RETRIEVAL_BIN ?? fileURLToPath(new URL('../../../native/target/release/sceno-retrieval', import.meta.url));
const needsWorker = python ? needsProduct : { skip: 'blocked: set SCENO_ML_PYTHON to an interpreter with the packages of ml/uv.lock' };
const needsSearch = existsSync(searcher) ? {} : { skip: 'blocked: build native/ first (cargo build --release -p sceno-retrieval)' };
const NOW = Date.parse('2026-12-27T12:00:00Z'), code = (want: string) => (e: unknown) => (e as { code?: string }).code === want;

/** Two files. Each says one thing about plinths, so a loss is seen, and so is what stays. */
const row = (id: string, claim: string) => tsv(COLUMNS, [syntheticRow(id, { Claim: claim })]);
const files = { 'one.tsv': row('SYN-RES-001', 'A plinth needs a walkway around it.'), 'two.tsv': row('SYN-RES-002', 'A plinth is dusted before the walkway opens.') };
const [ONE, TWO] = Object.values(files).map(sha256) as [string, string];

function world() {
  const m = { ...manifest(Object.entries(files).map(([path, bytes], i) => ({ id: `s${i}`, bytes, over: { path } }))), project: 'project-1' };
  const report = reconcile(m, { policy: { decide: () => ({ allow: true, reason: 'ok' }) }, principal: 'p', now: NOW, read: reader(files) });
  const candidates = claimCandidates(report, { domain: 'research', classification: ['public'] }), withdrawn = new Set<string>(), dropped: string[] = [];
  const answers = Object.fromEntries(PERMISSIONS.map((k) => [k, 'granted'])) as FilePermission['answers'];
  const permissions = (): Permissions => ({ schema: 'sceno.model.research-permissions/v1', project: 'project-1', files: [ONE, TWO].map((s) => ({ sha256: s, answers, basis: 'CC0-1.0', decidedBy: 'person:someone', decidedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-03-01T00:00:00Z', withdrawnAt: withdrawn.has(s) ? '2026-12-27T11:00:00Z' : null })) });
  const admission = { epoch: () => 4, check: () => ({ granted: true, epoch: 4, reason: 'ok' }) };
  const make = (use: 'cite' | 'embed', over: Partial<ProjectOptions> = {}): Projection => project(candidates, { project: 'project-1', principal: 'p', use, fixture: true, policy: { decide: () => ({ allow: true, reason: 'ok' }) }, admission, records: recordsFrom(permissions, candidates, () => NOW), clock: () => NOW, ...over }).projection;
  return { make, withdrawn, dropped, gate: () => new ProjectionGate({ admission, clock: () => NOW, drop: (p) => dropped.push(p.digest) }) };
}
type Said = Record<string, unknown>;
/** The real worker. `on` answers what it asks while it works. */
function worker() {
  const child = spawn(python!, ['-m', 'tests.ingest.worker'], { cwd: fileURLToPath(new URL('../../../ml', import.meta.url)), env: { ...process.env, PYTHONPATH: fileURLToPath(new URL('../../../ml/src', import.meta.url)) }, stdio: ['pipe', 'pipe', 'inherit'] }), lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    async ask(message: Said, on: (asked: Said) => Said = () => ({})): Promise<Said> {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      for (;;) {
        const { value, done } = await lines.next();
        assert.ok(!done, 'the worker is gone');
        const said = JSON.parse(value) as Said;
        if (said['done']) return said['done'] as Said;
        child.stdin.write(`${JSON.stringify(on(said))}\n`);
      }
    },
    close: () => { child.stdin.end(); },
  };
}

test('one withdrawn file leaves the worker, survives its restart, and takes nothing else along', needsWorker, async () => {
  const w = world(), first = worker(), gate = w.gate(), all = w.make('embed'), about = { project: 'project-1', epoch: 4, now: NOW };
  try {
    await gate.send(all, (bytes) => first.ask({ op: 'receive', bytes: bytes.toString(), ...about }));
    assert.deepEqual(await first.ask({ op: 'embed', ...about }), { ids: all.items.map((i) => i.id), computed: 2, reused: 0 });
    assert.deepEqual((await first.ask({ op: 'embed', ...about }))['reused'], 2);
    w.withdrawn.add(ONE);
    // The answer is no at once, before the worker has dropped anything.
    assert.deepEqual([gate.live(all.digest), w.dropped], [false, [all.digest]]);
    assert.deepEqual(await first.ask({ op: 'drop', digest: all.digest, ...about }), { gone: 2, held: 0 });
    assert.deepEqual(await first.ask({ op: 'embed', ...about }), { refused: 'NOT_HELD' });
    // The same bytes a second time, after the drop and in the wrong order.
    assert.deepEqual(await first.ask({ op: 'receive', bytes: encodeProjection(all).toString(), ...about }), { refused: 'ACCESS_WITHDRAWN' });
    const left = w.make('embed');
    await gate.send(left, (bytes) => first.ask({ op: 'receive', bytes: bytes.toString(), ...about }));
    const again = await first.ask({ op: 'embed', ...about });
    assert.deepEqual([(again['ids'] as string[]).length, left.items[0]!.sources], [1, [TWO]]);
    // A worker that starts again remembers no withdrawal. The gate does, also a new one, because it asks the permission itself.
    const second = worker();
    try {
      assert.throws(() => w.gate().send(all, () => assert.fail('it was sent')), code('access-withdrawn'));
      await w.gate().send(left, (bytes) => second.ask({ op: 'receive', bytes: bytes.toString(), ...about }));
      assert.deepEqual((await second.ask({ op: 'embed', ...about }))['ids'], again['ids']);
    } finally { second.close(); }
  } finally { first.close(); }
});

test('a withdrawal while a plan is made leaves no plan', needsWorker, async () => {
  const child = worker(), about = { project: 'project-1', epoch: 4, now: NOW };
  try {
    for (const when of ['never', 'before', 'thinking'] as const) {
      const w = world(), gate = w.gate(), story = w.make('cite');
      gate.send(story, () => null);
      const ports: ContextPorts = { scene: (await assistant(records(), everything)).engine, epoch: () => 4, now: () => NOW, research: { projection: story, partly: new Set(), live: (d) => gate.live(d) } };
      const built = await sceneContext(ports, { principal: 'reader-1', projectId: 'project-1', sceneId: 'scene-1', revision: { of: 'live', number: null }, purpose: 'plan', text: 'Does a plinth need a walkway?', locale: 'en' });
      assert.equal(built.status, 'ready');
      const { context } = built as Extract<typeof built, { status: 'ready' }>, seen: Said[] = [];
      assert.equal(context.items.length, 2);
      if (when === 'before') w.withdrawn.add(ONE);
      const plan = await child.ask({ op: 'plan', bytes: JSON.stringify(context), scene: 'scene-1', revision: context.scene.revision, sceneSha256: context.scene.sha256, ...about }, (asked) => {
        seen.push(asked);
        if (asked['ask'] === 'live') return { live: gate.live(story.digest) };
        if (when === 'thinking') w.withdrawn.add(ONE);
        return {};
      });
      if (when === 'never') assert.deepEqual([plan['status'], typeof plan['choice']], ['proposed', 'string'], JSON.stringify(plan));
      else assert.deepEqual(plan, { refused: 'CONTEXT_WITHDRAWN' }, when);
      assert.equal(seen.some((s) => s['now'] === 'thinking'), when !== 'before', 'after a withdrawal the model is not asked');
      // A new context has what is left, and no word, count or place of the other.
      if (when === 'never') continue;
      const rest = w.make('cite');
      gate.send(rest, () => null);
      const after = await sceneContext({ ...ports, research: { projection: rest, partly: new Set(), live: (d) => gate.live(d) } }, { principal: 'reader-1', projectId: 'project-1', sceneId: 'scene-1', revision: { of: 'live', number: null }, purpose: 'plan', text: 'Does a plinth need a walkway?', locale: 'en' });
      assert.deepEqual([after.status, (after as typeof built & { context: typeof context }).context.items.length, JSON.stringify(after).includes('around it'), JSON.stringify(after).includes('001')], ['ready', 1, false, false]);
    }
  } finally { child.close(); }
});

test('a text that is withdrawn from the search takes its weight along', needsSearch, async () => {
  const make = (names: string[]) => symbolChunks(names.map((name, i) => ({ symbol: name, kind: 'function', signature: `export function ${name}()`, path: `src/${name}.ts`, startLine: 1, endLine: 3, blob: SHA, commit: SHA, text: `export function ${name}() {\n  return "plinth ${i}";\n}`, stale: false, note: '', header: '' })), { project: 'p', license: null, classification: ['public'], context: true });
  const chunks = make(['dustPlinth', 'movePlinth', 'lightPlinth']), rights = { principal: 'me', project: 'p', commit: SHA, policy: allow, admission: new FakeAdmission(chunks), now: () => 0 }, program = await startRetrieval(searcher);
  try {
    const open = await NativeRetrieval.open(program, chunks, rights), other = await NativeRetrieval.open(program, chunks.slice(1), rights), event = { kind: 'asset', project: 'p', digest: subjectOf(chunks[0]!), withdrawn: true } as const;
    const running = open.search('How is a plinth moved?');
    assert.deepEqual([open.invalidate({ ...event, project: 'q' }), open.invalidate({ ...event, digest: 'a'.repeat(64) }), other.invalidate(event)], [false, false, false]);
    assert.equal(open.invalidate(event), true);
    // What was asked before the withdrawal is not answered after it, though its first hit is another text.
    await assert.rejects(running, code('access-withdrawn'));
    await assert.rejects(open.search('movePlinth'), code('access-withdrawn'));
    assert.equal(open.invalidate(event), true, 'a second event changes nothing');
    const again = await NativeRetrieval.open(program, chunks.slice(1), rights);
    assert.deepEqual(await again.search('How is a plinth moved?'), await other.search('How is a plinth moved?'));
  } finally { await program.close(); }
});
