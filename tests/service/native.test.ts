// The whole chain with a stand-in for the product. The planner is a fixture in
// Python and the check is Rust, or TypeScript where the program is not built.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../src/core/digest.ts';
import { computeSpec, meshTopology } from '../../src/native-operations/mesh.ts';
import { type Entry, NativeRoute, type RouteOptions, type Setting } from '../../src/native/route.ts';
import { NativeWorker } from '../../src/native/worker.ts';
import { readRequest, readResponse, type ServiceResponse } from '../../src/service/contract.ts';
import { meshReview } from '../../src/service/mesh-review.ts';
import { ModelService, PATHS, type Review } from '../../src/service/service.ts';
import { promote } from '../../src/testing/stage-decisions.ts';
import { code, fresh, KEY, setup } from './support.ts';

const root = fileURLToPath(new URL('../../', import.meta.url)), program = `${root}native/target/release/sceno-native`;
const built = existsSync(program), digest = built ? createHash('sha256').update(readFileSync(program)).digest('hex') : 'a'.repeat(64);
const folder = mkdtempSync(join(tmpdir(), 'sceno-product-')), open: NativeRoute[] = [];
after(async () => { await Promise.all(open.map((r) => r.close())); rmSync(folder, { recursive: true }); });

const BOX = { vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], triangles: [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]] };
const OPEN = { ...BOX, triangles: BOX.triangles.slice(1) };
const triple = (type: string) => ({ type: 'array', minItems: 3, maxItems: 3, items: { type } });
const SCHEMA = JSON.stringify({ type: 'object', additionalProperties: false, required: ['id', 'mesh'], properties: { id: { type: 'string', maxLength: 50 }, mesh: { type: 'object', additionalProperties: false, required: ['vertices', 'triangles'], properties: { vertices: { type: 'array', maxItems: 100, items: triple('number') }, triangles: { type: 'array', maxItems: 200, items: triple('integer') } } } } });
const proposal = (mesh: unknown): string => JSON.stringify({ id: 'truss', mesh });
const body = (): string => fresh([{ path: '/tools', value: [] }, { path: '/output/schemaText', value: SCHEMA }, { path: '/output/schemaSha256', value: sha256(SCHEMA) }, { path: '/budget/maxToolCalls', value: 0 }]);

const approval = { by: 'a person in a test', at: '2026-12-26', programSha256: digest, receiptSha256: 'c'.repeat(64), percent: 100 };
function route(stage: Setting['stage'], more: Partial<RouteOptions> = {}): { r: NativeRoute; log: Entry[] } {
  const log: Entry[] = [], one = (capability: string, s: Setting['stage']): Setting => ({ capability, version: 1, stage: s, approval: s === 'canary' || s === 'active' ? approval : null, blockedBy: null });
  const about = { settings: [one('mesh.topology', stage), one('mesh.solid', stage === 'off' ? 'off' : 'shadow')], spec: computeSpec(program, root), programSha256: digest }, { settings, eligibility, trips } = promote({ ...about, ...more });
  const r = new NativeRoute({ ...about, settings, eligibility, trips, log: (e) => log.push(e), ...more });
  open.push(r);
  return { r, log };
}
async function start(answer: string, review: Review, memoryOf?: Awaited<ReturnType<typeof setup>>) {
  const s = memoryOf ?? await setup(() => answer);
  const service = new ModelService({ gateway: s.gateway, clock: s.clock, keys: new Map([['k1', KEY]]), review });
  const send = (text: string, path: string = PATHS.request) => service.handle({ method: 'POST', path, headers: s.headers(text, path), body: text });
  return { s, send };
}

/** What the product keeps on disk: requests by id, one debit for each finished one, the scene and its undo. The service sees none of it. */
class Product {
  readonly #path = join(folder, `${randomUUID()}.json`);
  state = { requests: {} as Record<string, { body: string; response: string | null }>, debits: [] as string[], commits: [] as string[], scene: { revision: 7, mesh: null as unknown }, undo: [] as unknown[], revoked: false };
  #save(): void { writeFileSync(`${this.#path}.new`, JSON.stringify(this.state)); renameSync(`${this.#path}.new`, this.#path); }
  /** As after a restart: only what is on disk is left. */
  reload(): void { this.state = JSON.parse(readFileSync(this.#path, 'utf8')) as Product['state']; }
  open(text: string): string { const { requestId } = readRequest(text); this.state.requests[requestId] ??= { body: text, response: null }; this.#save(); return requestId; }
  receive(id: string, response: string): ServiceResponse {
    const kept = this.state.requests[id];
    if (!kept) throw new Error('nobody asked');
    const r = readResponse(response, readRequest(kept.body), kept.body);
    kept.response = response;
    if (r.status === 'completed' && !this.state.debits.includes(id)) this.state.debits.push(id);
    this.#save();
    return r;
  }
  /** Only after a person said yes. The product checks the mesh again, with its own code. */
  commit(id: string, baseRevision: number): string {
    const kept = this.state.requests[id], r = kept?.response ? readResponse(kept.response, readRequest(kept.body), kept.body) : null;
    if (this.state.revoked) return 'ACCOUNT_REVOKED';
    if (this.state.commits.includes(id)) return 'ALREADY_DONE';
    if (r?.status !== 'completed' || !r.output) return 'NOTHING_TO_COMMIT';
    if (baseRevision !== this.state.scene.revision) return 'STALE_REVISION';
    const { mesh } = JSON.parse(r.output.text) as { mesh: Parameters<typeof meshTopology.present>[0] };
    if (!meshTopology.present(mesh).watertight) return 'INVALID';
    this.state.undo.push(this.state.scene.mesh);
    this.state.scene = { revision: baseRevision + 1, mesh };
    this.state.commits.push(id);
    this.#save();
    return 'COMMITTED';
  }
  undo(): void { this.state.scene = { revision: this.state.scene.revision + 1, mesh: this.state.undo.pop() ?? null }; this.#save(); }
}

test('a Python planner proposes, the check reads it, the product previews, commits and takes back', async () => {
  const worker = await NativeWorker.start({ command: '/usr/bin/python3', args: ['-s', '-B', 'tests/native/fixtures/worker.py'], cwd: root, env: { PYTHONPATH: `${root}ml/src` }, runtime: { name: 'fixture', version: '1' }, capabilities: [{ name: 'test.echo', version: 1 }], evidence: ['fixture'] });
  const zero = '0'.repeat(64), planned = await worker.ask({ caller: { accountId: 'user-1', projectId: 'project-1' }, scene: null, capability: { name: 'test.echo', version: 1 }, profile: { id: 'fixture', revision: '1', sha256: zero }, budget: { maxWallMs: 5000, maxMemoryBytes: 2 ** 30, maxOutputBytes: 2 ** 20 }, input: { schemaId: 'x', schemaSha256: zero, text: proposal(BOX) }, output: { schemaId: 'x', schemaSha256: zero } });
  await worker.close();
  assert.equal(planned.response.evidence.kind, 'fixture');
  const { r, log } = route(built ? 'canary' : 'off'), { send } = await start(planned.response.output?.text as string, meshReview(r)), product = new Product(), text = body(), id = product.open(text);
  const seen = product.receive(id, (await send(text)).body);
  assert.deepEqual([seen.status, seen.evidence.kind], ['completed', 'fixture']);
  assert.deepEqual(product.state.scene, { revision: 7, mesh: null }, 'a preview changes nothing');
  assert.equal(product.commit(id, 6), 'STALE_REVISION');
  assert.equal(product.commit(id, 7), 'COMMITTED');
  assert.equal(product.commit(id, 8), 'ALREADY_DONE');
  product.undo();
  assert.deepEqual(product.state.scene, { revision: 9, mesh: null });
  await r.idle();
  if (built) assert.deepEqual(log.map((e) => `${e.capability} ${e.stage} ${e.answeredBy} ${e.outcome}`), ['mesh.topology canary native same', 'mesh.solid shadow present same']);
});

test('with and without the native path the signed answer is the same, byte for byte', async () => {
  for (const mesh of [BOX, OPEN]) {
    const answers = await Promise.all((['off', 'shadow', ...(built ? ['active' as const] : [])] as const).map(async (stage) => { const { r, log } = route(stage), { send } = await start(proposal(mesh), meshReview(r)), a = (await send(text)).body; await r.idle(); assert.ok(!built || log.every((e) => ['same', 'not compared'].includes(e.outcome)) && log.length === (stage === 'off' ? 0 : mesh === BOX ? 2 : 1), stage); return a; }));
    assert.equal(new Set(answers).size, 1);
  }
});
const text = body();

test('a mesh with a hole or an impossible corner is no proposal, and costs nothing', async () => {
  const { r } = route('off');
  for (const [mesh, want] of [[OPEN, 'MESH_NOT_CLOSED'], [{ ...BOX, triangles: [[0, 1, 99]] }, 'MESH_REFUSED'], [{ vertices: BOX.vertices, triangles: [] }, 'MESH_NOT_CLOSED']] as const) {
    const { send } = await start(proposal(mesh), meshReview(r)), product = new Product(), t = body(), id = product.open(t), seen = product.receive(id, (await send(t)).body);
    assert.deepEqual([seen.status, seen.error?.code, seen.output], ['failed', want, null]);
    assert.deepEqual([product.state.debits, product.commit(id, 7)], [[], 'NOTHING_TO_COMMIT']);
  }
});

test('no mesh hides from the check, and what is half a mesh or none is refused', async () => {
  const { r } = route('off'), check = async (value: unknown, without?: 'refuse' | 'allow'): Promise<string | null> => (await meshReview(r, without)(value, { caller: { accountId: 'a', projectId: 'p' } } as Parameters<Review>[1], new AbortController().signal))?.code ?? null;
  const CROSSED = { vertices: [...BOX.vertices, ...BOX.vertices.map((v) => v.map((x) => x + 0.5))], triangles: [...BOX.triangles, ...BOX.triangles.map((t) => t.map((i) => i + 8))] };
  const fine = (n: number): unknown => ({ vertices: Array.from({ length: n * 8 }, (_, i) => { const v = BOX.vertices[i % 8] as number[]; return [(v[0] as number) + 2 * Math.floor(i / 8), v[1], v[2]]; }), triangles: Array.from({ length: n * 12 }, (_, i) => (BOX.triangles[i % 12] as number[]).map((k) => k + 8 * Math.floor(i / 12))) });
  assert.deepEqual([
    await check({ mesh: BOX }), await check({ mesh: { ...BOX, holes: [OPEN] } }), await check([BOX, { parts: { deep: OPEN } }]), await check(CROSSED),
    await check({ positions: BOX.vertices, indices: BOX.triangles }), await check(JSON.stringify(BOX)), await check({ cue: 1 }, 'allow'),
    await check({ vertices: BOX.vertices }), await check({ ...BOX, triangles: { 0: [0, 1, 2] } }), await check({ ...BOX, vertices: BOX.vertices.map(() => null) }), await check(fine(53)),
  ], [null, 'MESH_NOT_CLOSED', 'MESH_NOT_CLOSED', 'MESH_NOT_SOLID', 'MESH_NOT_FOUND', 'MESH_NOT_FOUND', null, 'MESH_REFUSED', 'MESH_REFUSED', 'MESH_REFUSED', 'MESH_TOO_LARGE']);
});

test('the active path refuses the same impossible meshes as the present one', async () => {
  const bad = [[0, 1.5, 2], [0, 4294967297, 2], [0, '1', 2]].map((t) => ({ ...BOX, triangles: [t, ...BOX.triangles.slice(1)] })), ragged = { ...BOX, vertices: [[0, 0, 0, 1], [0, 0], ...BOX.vertices.slice(2)] }, empty = { ...BOX, vertices: [[null, 0, 0], ...BOX.vertices.slice(1)] };
  for (const stage of built ? (['off', 'active'] as const) : (['off'] as const)) {
    const { r } = route(stage);
    for (const mesh of [...bad, ragged, empty]) assert.equal((await meshReview(r)({ mesh }, { caller: { accountId: 'a', projectId: 'p' } } as Parameters<Review>[1], new AbortController().signal))?.code, 'MESH_REFUSED', stage);
    assert.equal(r.tripped('mesh.topology'), null);
  }
});

test('a check that breaks, hangs or is cancelled never lets a proposal through', async () => {
  const outcome = async (review: Review, during?: (send: Awaited<ReturnType<typeof start>>['send'], t: string) => Promise<unknown>): Promise<string> => {
    const { send } = await start(proposal(BOX), review), t = body(), answer = send(t);
    await during?.(send, t);
    const a = JSON.parse((await answer).body) as ServiceResponse;
    assert.equal(a.output, null);
    return `${a.status} ${a.error?.code}`;
  };
  const forever: Review = (_p, _r, signal) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true }); });
  assert.equal(await outcome(() => Promise.reject(new Error('broken'))), 'failed REVIEW_FAILED');
  assert.equal(await outcome(forever, async (send, t) => {
    await new Promise((r) => { setTimeout(r, 20); });
    const q = readRequest(t);
    await send(JSON.stringify({ contract: q.contract, kind: 'cancellation', cancellationId: q.cancellationId, accountId: q.caller.accountId }), PATHS.cancel);
  }), 'cancelled CANCELLED');
});

test('a review cannot change what is signed', async () => {
  const { send } = await start(proposal(BOX), async (p) => { (p as { id: string }).id = 'other'; return null; });
  const a = JSON.parse((await send(text)).body) as ServiceResponse;
  assert.equal((JSON.parse(a.output?.text as string) as { id: string }).id, 'truss');
});

test('without the program, with another version, or after a crash the present path answers', async () => {
  const spec = computeSpec(program, root);
  for (const [name, change] of [['no program', { ...spec, command: '/nonexistent/sceno-native' }], ['another program', { ...spec, command: '/bin/true' }], ...(built ? [['another version', { ...spec, runtime: { name: 'sceno-native', version: '0.0.9' } }] as const, ['a capability it lacks', { ...spec, capabilities: [{ name: 'mesh.topology', version: 99 }] }] as const] : [])] as const) {
    const { r, log } = route('active', { spec: change }), { send } = await start(proposal(BOX), meshReview(r)), a = JSON.parse((await send(body())).body) as ServiceResponse;
    assert.equal(a.status, 'completed', name);
    assert.deepEqual([log[0]?.answeredBy, log[0]?.outcome], ['present', 'failed'], name);
  }
});

test('rollback: a lost answer is asked again under its old id, with one debit and one commit', async () => {
  const product = new Product(), t = body(), id = product.open(t);
  // The native path is in use, the service answers, and the product goes down before it has stored the answer.
  const first = route(built ? 'active' : 'off'), a = await start(proposal(BOX), meshReview(first.r)), lost = await a.send(t);
  assert.equal(lost.status, 200);
  if (built) assert.deepEqual([first.log[0]?.capability, first.log[0]?.answeredBy], ['mesh.topology', 'native']);
  product.reload();
  assert.equal(product.state.requests[id]?.response, null);
  // The rollback: the native path off, a new service process with an empty memory, the same stored request.
  first.r.switchOff('mesh.topology', 'rehearsal');
  const second = route('off'), b = await start('', meshReview(second.r), a.s), stored = product.state.requests[id]?.body as string;
  const again = await b.send(stored);
  assert.equal(product.receive(id, again.body).status, 'completed');
  product.receive(id, again.body);
  // The old answer arrives late as well. It is the same proposal, and nothing is paid or written twice.
  product.receive(id, lost.body);
  assert.equal((JSON.parse(again.body) as ServiceResponse).output?.sha256, (JSON.parse(lost.body) as ServiceResponse).output?.sha256);
  assert.deepEqual([product.commit(id, 7), product.commit(id, 7), product.commit(id, 8)], ['COMMITTED', 'ALREADY_DONE', 'ALREADY_DONE']);
  assert.deepEqual([product.state.debits, product.state.commits, product.state.scene.revision], [[id], [id], 8]);
  assert.equal(second.log.length, 0, 'the native path did not run');
  // Another request cannot use the old id.
  assert.equal(code(await b.send(stored.replace('"maxWallMs":20000', '"maxWallMs":19999'))), 'REQUEST_ID_REUSED');
});

test('an account that was revoked meanwhile commits nothing, whatever the service signed', async () => {
  const { r } = route('off'), { send } = await start(proposal(BOX), meshReview(r)), product = new Product(), t = body(), id = product.open(t);
  product.receive(id, (await send(t)).body);
  product.state.revoked = true;
  assert.equal(product.commit(id, 7), 'ACCOUNT_REVOKED');
  assert.deepEqual(product.state.scene, { revision: 7, mesh: null });
});
