// A question about a layout from end to end: Rust finds the alternatives, a stand-in for a model chooses one, the
// exact check reads it, and only then is it signed. The product stays the only one that could apply it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../src/core/digest.ts';
import { layoutConfirm } from '../../src/native-operations/layout.ts';
import { callNative, nativeSpec, text } from '../../src/native/program.ts';
import { type Entry, NativeRoute, type RouteOptions, type Setting } from '../../src/native/route.ts';
import { NativeWorker } from '../../src/native/worker.ts';
import { readRequest, readResponse } from '../../src/service/contract.ts';
import { layoutReview, reviews } from '../../src/service/layout-review.ts';
import { ModelService, PATHS } from '../../src/service/service.ts';
import type { Problem } from '../../src/spatial/alternatives/contract.ts';
import { layoutQuestion, type NativeResult } from '../../src/spatial/alternatives/native.ts';
import { promote } from '../../src/testing/stage-decisions.ts';
import type { P2 } from '../../src/spatial/geometry/exact.ts';
import { cases, fresh, KEY, setup } from './support.ts';

const root = fileURLToPath(new URL('../../', import.meta.url)), program = `${root}native/target/release/sceno-native`;
const skip = existsSync(program) ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/', digest = skip ? '' : createHash('sha256').update(readFileSync(program)).digest('hex');
const open: NativeRoute[] = [];
after(() => Promise.all(open.map((r) => r.close())));

const at = (JSON.parse(cases.request.text) as { scene: { sceneId: string; baseRevision: number } }).scene;
const rect = (x0: number, z0: number, x1: number, z1: number): P2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const solid = (id: string, outline: P2[], locked = false) => ({ id, role: 'object', outline, base: 0, top: 1, opaque: true, locked });
/** A plinth that stands 0.5 m from a column and has to keep 1 m. */
const problem = { scene: { schema: 'sceno.model.route-scene/v1', id: at.sceneId, revision: at.baseRevision, units: 'm', scaleSource: 'authored', rooms: [{ id: 'room', outline: rect(0, 0, 10, 8) }], portals: [], routes: [], solids: [solid('column', rect(4, 3, 5, 4), true), solid('plinth', rect(2.5, 3, 3.5, 4))] },
  revision: at.baseRevision, freedoms: [{ object: 'plinth', zone: rect(0, 0, 10, 8), maxMoveM: 6 }], limits: [{ id: 'gap', kind: 'separation', objects: ['column', 'plinth'], minM: 1 }], goals: [{ id: 'still', kind: 'movement', weight: 1, scale: 1 }], outputs: {}, seed: 1, budget: 200 } as unknown as Problem;
const pair = { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } }, closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const SCHEMA = JSON.stringify(closed({ layouts: { type: 'array', minItems: 1, maxItems: 5, items: closed({ id: { type: 'string', maxLength: 40 }, moves: { type: 'array', minItems: 1, maxItems: 9, items: closed({ object: { type: 'string', maxLength: 40 }, by: pair }) } }) } }));
const body = (): string => fresh([{ path: '/tools', value: [] }, { path: '/output/schemaText', value: SCHEMA }, { path: '/output/schemaSha256', value: sha256(SCHEMA) }, { path: '/budget/maxToolCalls', value: 0 }]);

function route(stage: Setting['stage'], more: Partial<RouteOptions> = {}): { r: NativeRoute; log: Entry[] } {
  const log: Entry[] = [], approval = { by: 'a person in a test', at: '2026-12-27', programSha256: digest, receiptSha256: 'c'.repeat(64), percent: 100 };
  const about = { settings: [{ capability: 'layout.confirm', version: 1, stage, approval: stage === 'canary' || stage === 'active' ? approval : null, blockedBy: null }], spec: nativeSpec(program, root, ['layout.confirm']), programSha256: digest }, { settings, eligibility, trips } = promote({ ...about, ...more });
  const r = new NativeRoute({ ...about, settings, eligibility, trips, log: (e) => log.push(e), ...more });
  open.push(r);
  return { r, log };
}
async function service(answer: unknown, r: NativeRoute, asked: Problem | null = problem) {
  const s = await setup(() => JSON.stringify(answer)), one = new ModelService({ gateway: s.gateway, clock: s.clock, keys: new Map([['k1', KEY]]), review: reviews(layoutReview(r, () => asked)) });
  return async (message: string) => readResponse((await one.handle({ method: 'POST', path: PATHS.request, headers: s.headers(message, PATHS.request), body: message })).body, readRequest(message), message);
}
const found = async (): Promise<NativeResult & { status: 'alternatives' }> => {
  const [a] = await callNative(program, [{ op: 'layout.solve', sections: [text(1, layoutQuestion(problem))] }]);
  const r = JSON.parse(a!.sections.get(1)!.bytes.toString('utf8')) as NativeResult;
  assert.equal(r.status, 'alternatives');
  return r as NativeResult & { status: 'alternatives' };
};

test('a chosen layout is checked in both languages, signed, and still a proposal', { skip }, async () => {
  const { alternatives } = await found(), best = { id: alternatives[0]!.id, moves: alternatives[0]!.moves };
  // By hand: 0.5 m is missing, so nothing better than a move of 0.5 m can exist.
  assert.ok(alternatives.every((a) => a.values['still']! >= 0.5 - 1e-6));
  for (const stage of ['off', 'shadow', 'canary', 'active'] as const) {
    const { r, log } = route(stage), send = await service({ layouts: [best] }, r), message = body(), answer = await send(message);
    await r.idle();
    assert.deepEqual([answer.status, answer.evidence.kind, JSON.parse(answer.output!.text)], ['completed', 'fixture', { layouts: [best] }], stage);
    assert.deepEqual(log.map((e) => [e.answeredBy, e.outcome]), { off: [], shadow: [['present', 'same']], canary: [['native', 'same']], active: [['native', 'not compared']] }[stage]);
    // The same request again is the same answer, without a second check.
    assert.deepEqual(await send(message), answer);
    await r.idle();
    assert.equal(log.length, stage === 'off' ? 0 : 1);
  }
});

test('a broken limit, changed moves, another revision and a missing question are never signed as a result', { skip }, async () => {
  const { alternatives } = await found(), best = alternatives[0]!, zero = 'alt-000000000000';
  const close = { object: 'plinth', by: [0.2, 0] as P2 }, { idOf } = await import('../../src/spatial/alternatives/check.ts');
  for (const stage of ['off', 'shadow', 'canary', 'active'] as const) {
    const code = async (layouts: unknown, asked: Problem | null = problem) => { const { r } = route(stage), a = await (await service({ layouts }, r, asked))(body()); await r.idle(); assert.equal(a.output, null); return `${a.status} ${a.error!.code}`; };
    assert.deepEqual(await Promise.all([
      code([{ id: idOf([close]), moves: [close] }]), code([{ id: best.id, moves: [close] }]), code([{ id: zero, moves: best.moves }]), code([{ id: best.id, moves: best.moves }], { ...problem, revision: problem.revision + 1 }), code([{ id: best.id, moves: best.moves }], null),
    ]), ['failed LIMIT_NOT_KEPT', 'failed LAYOUT_REFUSED', 'failed LAYOUT_REFUSED', 'failed LAYOUT_STALE', 'failed LAYOUT_NOT_ASKED'], stage);
  }
});

test('a program that dies or says something else gives way to the present check', { skip }, async () => {
  const { alternatives } = await found(), best = { id: alternatives[0]!.id, moves: alternatives[0]!.moves }, pids: number[] = [];
  const { r, log } = route('active', { start: async (spec) => { const w = await NativeWorker.start(spec); pids.push(w.pid as number); return w; } }), send = await service({ layouts: [best] }, r);
  assert.equal((await send(body())).status, 'completed');
  process.kill(pids[0]!, 'SIGKILL');
  await new Promise((go) => setTimeout(go, 100));
  assert.equal((await send(body())).status, 'completed');
  assert.ok(pids.length >= 2 || log.at(-1)!.answeredBy === 'present', 'a new process, or the present check');
  r.switchOff('layout.confirm', 'a person said so');
  const before = log.length;
  assert.equal((await send(body())).status, 'completed');
  assert.equal(log.length, before, 'nothing native is asked any more');

  // A program that says yes to everything: the canary finds it at the first broken limit, answers from the present path and stops.
  const { r: wrong, log: seen } = route('canary'), lying: typeof layoutConfirm = { ...layoutConfirm, refused: () => ({ kept: true }) }, moves = [{ object: 'plinth', by: [0.2, 0] as P2 }], { idOf } = await import('../../src/spatial/alternatives/check.ts');
  assert.deepEqual(await wrong.ask(lying, { problem, chosen: [{ id: idOf(moves), moves }] }, { accountId: 'a', projectId: null }), { kept: false });
  assert.deepEqual([seen[0]!.outcome, wrong.tripped('layout.confirm')], ['different', 'its answer differed from the present path']);
});
