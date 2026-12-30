// From a layout of the solver to an edit that the product shows, applies and takes back (#290).
// The numbers of the gallery were worked out by hand: contracts/native-compute/layout-cases.v1.json.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { type Cases, laterScene, openRanker, openSolver, productAt, type Ranker, readCases, root, type Solver, trace, wishOf } from '../../scripts/native-layout-replay.ts';
import { sha256 } from '../../src/core/digest.ts';
import { plannerSpec } from '../../src/native-operations/planner.ts';
import { idOf } from '../../src/spatial/alternatives/check.ts';
import { layoutQuestion, type NativeConfirmed } from '../../src/spatial/alternatives/native.ts';
import { apply, askAbout, type Brief, frameOf, type Now, type Offer, type Offered, offerOf, operationsOf, preview, type Product, type ProductScene, rankSample, type SceneObject, undo } from '../../src/spatial/alternatives/round-trip.ts';
import { productFromEnvironment } from '../../src/spatial/geometry/product-modules.ts';

const program = ['release', 'debug'].map((p) => `${root}native/target/${p}/sceno-native`).find((p) => existsSync(p) && (!process.env.SCENO_NATIVE_PROFILE || p.includes(`/${process.env.SCENO_NATIVE_PROFILE}/`)));
const python = ['/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3'].find(existsSync), noProduct = productFromEnvironment();
const noProgram = program ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/';
const skip = 'unavailable' in noProduct ? `the product was not run: ${noProduct.unavailable}` : noProgram || (python ? false : 'no python3 on this machine');
const cases: Cases = readCases(), { scene, brief } = cases, now: Now = { scene, brief };
interface FromPython { readonly byHand: Record<string, unknown>; readonly variants: readonly { readonly id: string; readonly question: string; readonly status: string; readonly open: string | null; readonly gridFeasible: number | null; readonly layouts: readonly { readonly layout: string; readonly id: string | null; readonly operations: string | null; readonly sha256: string | null; readonly witnesses: readonly string[] }[] }[] }
let said: Promise<FromPython> | undefined;
const fromPython = () => (said ??= promisify(execFile)(python!, ['-B', `${root}scripts/native-layout-roundtrip.py`, program!], { cwd: root }).then((r) => JSON.parse(r.stdout) as FromPython));

test('the solver finds what a count by hand finds, and says what it did not prove', { skip: noProgram || (python ? false : 'no python3 on this machine') }, async () => {
  const { byHand, variants } = await fromPython(), [gallery, ...rest] = variants;
  assert.deepEqual(byHand, { feasible: 4, best: [[0, -1.5], [0, 1.5]], impossible: 0, 'short-move': 0, 'route-only': 0 });
  assert.deepEqual([gallery!.status, gallery!.gridFeasible, gallery!.layouts.length], [cases.expect.status, cases.expect.gridFeasible, 2]);
  assert.deepEqual(new Set(gallery!.layouts.map((l) => (JSON.parse(l.operations!) as { position: unknown }[])[0]!.position)), new Set(cases.expect.order.map((e) => e.position)));
  assert.deepEqual(rest.map((v) => [v.id, v.status, v.open]), cases.variants.map((v) => [v.id, v.expect.status, v.expect.open]));
});

describe('the gallery with the product', { skip }, () => {
  let product: Product, solver: Solver, ranker: Ranker, offer: Offer, best: string;
  const offerFor = async (s: ProductScene, b: Brief) => offerOf(s, b, await solver.solve(layoutQuestion(askAbout(s, b, product))), product);
  const show = (o: Offer, id: string, n: Now = now) => preview(o, id, n, product, solver.confirm);
  const code = async (o: Offer, id: string, n: Now = now) => { const p = await show(o, id, n); return p.status === 'refused' ? p.code : p.status; };
  const same = (a: unknown, b: unknown) => product.canonical(a) === product.canonical(b);
  before(async () => {
    [product, solver, ranker] = await Promise.all([productAt(process.env.SCENO_PRODUCT_COMMIT), openSolver(program!), openRanker(plannerSpec(python!, root))]);
    offer = await offerFor(scene, brief);
    best = (await ranker.rank(rankSample(scene, brief, offer, wishOf(cases), product))).order[0]!;
  });
  after(() => Promise.all([solver?.close(), ranker?.close()]));

  test('three programs give the same question, places, bytes and ids', async () => {
    const { variants } = await fromPython();
    for (const [i, v] of [{ brief: {} }, ...cases.variants].entries()) {
      const b = { ...brief, ...v.brief }, theirs = variants[i]!, o = await offerFor(scene, b);
      assert.equal(sha256(product.canonical(askAbout(scene, b, product))), theirs.question);
      assert.deepEqual([o.status, o.open], [theirs.status, theirs.open]);
      const edits = theirs.layouts.filter((l) => l.id);
      assert.deepEqual(o.offers.map((x) => [x.id, x.layouts[0]!.id, product.canonical(x.ops), x.operationSha256, x.layouts[0]!.witnesses]), edits.map((l) => [l.id, l.layout, l.operations, l.sha256, l.witnesses]));
      assert.equal(o.manual.length, theirs.layouts.length - edits.length);
    }
  });

  test('the ranker sees ids and edits only, and its first is the one that was worked out', async () => {
    const sample = rankSample(scene, brief, offer, wishOf(cases), product), sent = JSON.stringify(sample);
    for (const hidden of ['project-1', 'alt-', 'loss', 'targets', 'provenance']) assert.ok(!sent.includes(hidden), hidden);
    const { order } = await ranker.rank(sample);
    assert.deepEqual(order.map((id) => offer.offers.find((o) => o.id === id)!.ops), cases.expect.order.map((e) => [{ type: 'move', id: 'plinth', position: e.position }]));
    assert.deepEqual(offer.offers.map((o) => o.layouts[0]!.witnesses), [cases.expect.witnesses, cases.expect.witnesses]);
  });

  test('a preview changes nothing, a cancel changes nothing, and an undo gives the content back', async () => {
    const bytes = product.canonical(scene), p = await show(offer, best);
    assert.ok(p.status === 'preview');
    assert.deepEqual(p.diff, [{ id: 'plinth', field: 'position', before: { x: 1, y: 0.5, z: 2 }, after: { x: 2.5, y: 0.5, z: 2 } }]);
    assert.deepEqual([p.bound.projectId, p.bound.id, p.bound.revision, p.bound.problem, p.bound.operationSha256.slice(0, 16)], ['project-1', 'gallery', 7, offer.problem, best.slice(5)]);
    assert.equal(product.decide(scene, p.ops, 'cancel').scene, scene);
    assert.equal((await apply(offer, best, now, null, product, solver.confirm) as { code: string }).code, 'NOT_ASSESSED');
    const done = await apply(offer, best, now, { status: 'completed', by: 'fixture', reviewed: [] }, product, solver.confirm);
    assert.ok(done.status === 'applied');
    assert.equal(product.canonical(scene), bytes);
    assert.equal(done.scene.revision, 8);
    const others = (s: ProductScene) => s.objects.filter((o) => o.id !== 'plinth');
    assert.ok(same(others(done.scene), others(scene)));
    // The offer was for revision 7. A second click does nothing.
    assert.equal(await code(offer, best, { scene: done.scene, brief }), 'STALE');
    const back = undo(done, done.scene, product);
    assert.ok(back.status === 'applied' && same({ ...back.scene, revision: 7 }, scene) && back.scene.revision === 9);
    assert.equal(undo(done, back.scene, product).status, 'refused', 'an undo is for one revision');
  });

  test('gives the committed replay again, byte for byte', async () => {
    const saved = readFileSync(`${root}docs/native/evidence/layout-roundtrip.v1.json`, 'utf8'), pin = (JSON.parse(saved) as { product: string }).product;
    assert.equal(`${JSON.stringify(await trace(product, solver, ranker), null, 1)}\n`.replaceAll(product.commit, pin), saved);
  });

  test('only layouts with the same operations become one edit', async () => {
    const r = await solver.solve(layoutQuestion(askAbout(scene, brief, product))), alternatives = 'alternatives' in r ? r.alternatives : [], first = alternatives[0]!;
    const near = [{ object: 'plinth', by: [0, 1.500001] as [number, number] }], o = await offerOf(scene, brief, { ...r, alternatives: [...alternatives, first, { ...first, id: idOf(near), moves: near }] } as typeof r, product);
    assert.deepEqual(o.offers.map((x) => x.layouts.length), [2, 1, 1], 'a micrometre apart is another place');
    await assert.rejects(offerOf(scene, brief, { ...r, problem: '0'.repeat(64) }, product), /another question/);
  });

  test('nothing that was changed on the way gets a preview', async () => {
    const it = offer.offers.find((o) => o.id === best)!, other = offer.offers.find((o) => o.id !== best)!, layout = it.layouts[0]!;
    const put = (change: Partial<Offered>, id = best): Offer => ({ ...offer, offers: offer.offers.map((o) => (o === it ? { ...o, ...change, id: change.id ?? id } : o)) });
    const moves = [{ object: 'plinth', by: [0, 1.2] as [number, number] }], near = [{ type: 'move' as const, id: 'plinth', position: { x: 2.2, y: 0.5, z: 2 } }], nearId = await product.candidateId(near);
    const with_ = (id: string, change: Partial<SceneObject>): ProductScene => ({ ...scene, objects: scene.objects.map((o) => (o.id === id ? { ...o, ...change } : o)) });
    // A place that is too near the lamp, with every id and digest made to fit it.
    const forged = put({ id: nearId, ops: near, operationSha256: sha256(product.canonical(near)), layouts: [{ ...layout, id: idOf(moves), moves }] });
    const rows: [string, Offer, string, Now, string][] = [
      ['an id that nobody offered', offer, 'cand-0123456789abcdef', now, 'UNKNOWN_CANDIDATE'],
      ['an edit twice', { ...offer, offers: [...offer.offers, it] }, best, now, 'DUPLICATE_CANDIDATE'],
      ['another edit twice', { ...offer, offers: [...offer.offers, other] }, best, now, 'DUPLICATE_CANDIDATE'],
      ['other moves', put({ layouts: [{ ...layout, moves }] }), best, now, 'MOVES_CHANGED'],
      ['no layout', put({ layouts: [] }), best, now, 'MOVES_CHANGED'],
      ['other operations', put({ ops: near }), best, now, 'OPERATIONS_CHANGED'],
      ['the operations of another edit', put({ ops: other.ops, operationSha256: other.operationSha256 }), best, now, 'OPERATIONS_CHANGED'],
      ['another digest', put({ operationSha256: other.operationSha256 }), best, now, 'OPERATIONS_CHANGED'],
      ['a forbidden place that fits together', forged, nearId, now, 'NOT_CONFIRMED'],
      ['another fingerprint', put({ targets: { plinth: '00000000' } }), best, now, 'TARGET_CHANGED'],
      ['no fingerprint', put({ targets: {} }), best, now, 'TARGET_CHANGED'],
      ['no witness', put({ layouts: [{ ...layout, witnesses: [] }] }), best, now, 'WITNESSES_CHANGED'],
      ['another revision', offer, best, { scene: laterScene(cases), brief }, 'STALE'],
      ['the same revision with another desk', offer, best, { scene: { ...laterScene(cases), revision: 7 }, brief }, 'STALE'],
      ['the plinth is locked now', offer, best, { scene: with_('plinth', { locked: true }), brief }, 'STALE'],
      ['the wall is free now', offer, best, { scene: with_('wall-far', { locked: false }), brief }, 'STALE'],
      ['another project', offer, best, { scene: { ...scene, projectId: 'project-2' }, brief }, 'FOREIGN_SCENE'],
      ['another scene', offer, best, { scene: { ...scene, id: 'foyer' }, brief }, 'FOREIGN_SCENE'],
      ['an offer that names another project', { ...offer, scene: { ...offer.scene, projectId: 'project-2' } }, best, now, 'FOREIGN_SCENE'],
      ['an offer that names another revision', { ...offer, scene: { ...offer.scene, revision: 6 } }, best, now, 'STALE'],
      ['another commit of the product', { ...offer, product: '0'.repeat(40) }, best, now, 'STALE'],
      ['other limits', offer, best, { scene, brief: { ...brief, limits: brief.limits.slice(1) } }, 'QUESTION_CHANGED'],
      ['a scale that nobody vouches for', offer, best, { scene, brief: { ...brief, scale: null } }, 'QUESTION_CHANGED'],
      ['a height that is not known', offer, best, { scene, brief: { ...brief, unmeasured: [{ target: 'plinth', axis: 'height', value: null }] } }, 'QUESTION_CHANGED'],
    ];
    for (const [name, o, id, n, want] of rows) assert.equal(await code(o, id, n), want, name);
    assert.equal(await code(offer, best), 'preview', 'the true one still passes');
    // A rule of the product that the solver was not asked about.
    const tight: Brief = { ...brief, constraints: [{ kind: 'min-clearance', between: ['plinth', 'wall-far'], metres: 2 }] };
    assert.equal(await code(offer, best, { scene, brief: tight }), 'PRODUCT_REFUSED');
  });

  test('each part stands alone: a wrong solver, a wrong product check and a hurried caller are stopped too', async () => {
    const it = offer.offers.find((o) => o.id === best)!, layout = it.layouts[0]!;
    const told = async (change: (c: NativeConfirmed) => NativeConfirmed, o = offer, id = best) => { const p = await preview(o, id, now, product, async (q, order) => change(await solver.confirm(q, order))); return p.status === 'refused' ? p.code : p.status; };
    assert.equal(await told((c) => c), 'preview');
    assert.equal(await told((c) => ({ ...c, problem: '0'.repeat(64) })), 'NOT_CONFIRMED');
    assert.equal(await told((c) => ({ ...c, order: [] })), 'NOT_CONFIRMED');
    assert.equal(await told((c) => ({ ...c, order: [{ ...c.order[0]!, id: 'alt-000000000000' }] })), 'NOT_CONFIRMED');
    assert.equal(await told((c) => ({ ...c, order: [{ ...c.order[0]!, failures: [{ limit: 'visit-free', answer: 'unknown', why: 'UNKNOWN', gotAndNeed: null, witnesses: [], unknowns: [] }] }] })), 'NOT_CONFIRMED');
    // A solver that permits a place too near the lamp. The product has no rule against 0.85 m here, and the reference has.
    const moves = [{ object: 'plinth', by: [0, 1.45] as [number, number] }], ops = [{ type: 'move' as const, id: 'plinth', position: { x: 2.45, y: 0.5, z: 2 } }], id = await product.candidateId(ops), free = { scene, brief: { ...brief, constraints: [] } };
    const forged: Offer = { ...offer, offers: [{ ...it, id, ops, operationSha256: sha256(product.canonical(ops)), layouts: [{ ...layout, id: idOf(moves), moves }] }] }, checked = (await solver.confirm(layoutQuestion(askAbout(scene, brief, product)), JSON.stringify({ problem: offer.problem, order: [{ id: layout.id, moves: layout.moves }] }))).order[0]!;
    const lied = await preview(forged, id, free, product, async () => ({ problem: offer.problem, order: [{ ...checked, id: idOf(moves), moves }] }) as unknown as NativeConfirmed);
    assert.deepEqual([lied.status, ...(lied.status === 'refused' ? [lied.code, lied.reasons] : [])], ['refused', 'REFERENCE_REFUSED', ['lamp-heat: no']]);
    const strict: Product = { ...product, checkCandidate: () => ({ ok: false, problems: [{ code: 'x', message: 'the product says no' }] }) };
    assert.deepEqual(await preview(offer, best, now, strict, solver.confirm), { status: 'refused', code: 'PRODUCT_REFUSED', reasons: ['the product says no'] });
    assert.equal((await apply(offer, 'cand-0123456789abcdef', now, { status: 'completed', by: 'fixture', reviewed: [] }, product, solver.confirm) as { code: string }).code, 'UNKNOWN_CANDIDATE');
    // An offer that was made by hand for a plinth with something on it.
    const cup: SceneObject = { ...scene.objects.find((o) => o.id === 'desk')!, id: 'cup', parentId: 'plinth' }, loaded = { ...scene, objects: [...scene.objects, cup] }, none = await offerFor(loaded, brief);
    assert.equal(none.offers.length, 0);
    assert.equal(await code({ ...none, offers: offer.offers }, best, { scene: loaded, brief }), 'OPERATIONS_CHANGED');
  });

  test('what nobody measured is sent as not known', () => {
    const at = (axis: 'height' | 'width') => askAbout(scene, { ...brief, unmeasured: [{ target: 'plinth', axis, value: null }] }, product).scene.solids.find((s) => s.id === 'plinth')!;
    assert.deepEqual([at('height').base, at('height').top, at('height').measured, at('width').base, at('width').top, at('width').measured], [null, null, undefined, 0, 1, false]);
  });

  test('stale, locked and unmeasured scenes give no edit at all', async () => {
    for (const v of cases.variants) {
      const o = await offerFor(scene, { ...brief, ...v.brief });
      assert.deepEqual([o.status, o.open, o.offers.length], [v.expect.status, v.expect.open, 0], v.id);
      assert.deepEqual([...new Set(o.manual.map((m) => m.reason))], v.expect.manual ? [v.expect.manual] : [], v.id);
    }
    const locked = await offerFor({ ...scene, objects: scene.objects.map((o) => (o.id === 'plinth' ? { ...o, locked: true } : o)) }, brief);
    assert.deepEqual([locked.status, locked.offers.length], ['infeasible', 0]);
    // The product does not carry what stands on a plinth, so a person has to.
    const cup: SceneObject = { ...scene.objects.find((o) => o.id === 'desk')!, id: 'cup', parentId: 'plinth', position: { x: 1, y: 1.1, z: 2 }, size: { width: 0.2, depth: 0.2, height: 0.2 }, locked: false };
    assert.deepEqual(operationsOf({ ...scene, objects: [...scene.objects, cup] }, brief, offer.offers[0]!.layouts[0]!.moves), { manual: 'OTHERS_STAND_ON_IT' });
    // An offer never becomes one for the later revision. A new question does.
    const later = laterScene(cases), again = await offerFor(later, brief);
    assert.equal(again.offers.length, 2);
    assert.equal(await code(again, best, { scene: later, brief }), 'preview');
  });

  test('a ranker that means harm changes the order at most', async () => {
    const sample = rankSample(scene, brief, offer, wishOf(cases), product), spec = plannerSpec(python!, root);
    const ask = async (how: string) => {
      const r = await openRanker({ ...spec, args: ['-s', '-B', `${root}tests/native/fixtures/hostile_ranker.py`, how] });
      try { return await r.rank(sample); } finally { await r.close(); }
    };
    // Each one is refused for its own lie, and not for something else that this test forgot.
    const refused = {
      'foreign-id': /nobody offered/, twice: /there twice/, 'not-passed': /did not pass/, 'no-number': /did not pass/,
      learned: /no learned ranker/, 'not-a-proposal': /no learned ranker/, 'other-revision': /another question/,
    };
    await Promise.all(Object.entries(refused).map(([how, why]) => assert.rejects(ask(how), why, how)));
    const [worst, moved] = await Promise.all([ask('worst-first'), ask('other-moves')]);
    assert.deepEqual(worst.order, [...moved.order].reverse());
    // Moves that come back with an id go nowhere: the edit is the one of the offer.
    const p = await show(offer, moved.order[0]!);
    assert.ok(p.status === 'preview' && p.ops[0]!.id === 'plinth');
    assert.equal(await code(offer, worst.order[0]!), 'preview');
  });

  test('a parent that is turned, resized or has a parent of its own moves nothing below it', async () => {
    // The product keeps every place in the coordinates of the scene. So neither the size of the wing nor a hall around
    // it, turned by 30 degrees, may be multiplied into the plinth.
    const wing = scene.objects.find((o) => o.id === 'wing')!, hall: SceneObject = { ...wing, id: 'hall', position: { x: 0, y: 1.5, z: 0 }, size: { width: 9, depth: 9, height: 3 }, rotation: { x: 0, y: 30, z: 0 } };
    const nested: ProductScene = { ...scene, objects: [hall, ...scene.objects.map((o) => (o.id === 'wing' ? { ...o, parentId: 'hall', size: { width: 8, depth: 3.1, height: 2 } } : o))] };
    const o = await offerFor(nested, brief);
    assert.deepEqual([o.problem, o.offers.map((x) => [x.id, x.ops])], [offer.problem, offer.offers.map((x) => [x.id, x.ops])]);
    assert.equal(await code(o, best, { scene: nested, brief }), 'preview');
    assert.equal(await code(offer, best, { scene: nested, brief }), 'STALE', 'though the question is the same');
    // A hall that sticks out of the scene is a fault of the scene, and the product says so before anything is shown.
    const large = { ...nested, objects: nested.objects.map((x) => (x.id === 'hall' ? { ...x, size: { ...x.size, width: 18 } } : x)) };
    assert.equal(await code(await offerFor(large, brief), best, { scene: large, brief }), 'PRODUCT_REFUSED');
  });

  test('a room of twice the size gives places of twice the distance', async () => {
    const twice = <T>(x: T, key = ''): T => (typeof x === 'number' ? (['width', 'depth', 'height', 'x', 'y', 'z', 'maxMoveM', 'minM', 'metres', 'diameterM', 'marginM', 'heightM', 'points', 'zone'].includes(key) ? x * 2 : x) : Array.isArray(x) ? x.map((v) => twice(v, key)) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'rotation' ? v : twice(v, k)])) : x) as T;
    const large = twice(scene), rules = twice(brief), o = await offerFor(large, rules);
    // By hand: 1.5 m become 3 m, so from x 1 · 2 to 5 or to -1, at z 4 and with the middle 1 m high.
    assert.deepEqual(new Set(o.offers.map((x) => x.ops[0]!.position)), new Set([{ x: 5, y: 1, z: 4 }, { x: -1, y: 1, z: 4 }]));
    for (const x of o.offers) assert.equal(await code(o, x.id, { scene: large, brief: rules }), 'preview');
  });

  test('two objects under four rules become one edit with two operations, which is applied and taken back as one', async () => {
    // The desk stands at (2.4, 2.4) in the wing. It is free now, and slides across only. The plinth may only go towards it.
    // Both have to be 2 m apart, and the desk at 2.4 is on the route too, which ends at 3. Along the wing they are
    // 2.4 - 0.5 - 0.3 = 1.6 m apart, so across it they need 1.2 m.
    // The plinth goes 1.5 m, because of the lamp, and then begins at 1. The desk has to end at -0.2 or before, so its
    // middle at -0.5; and to leave the route free at -0.3 - 0.45 = -0.75. That is 3.15 m. Together 4.65 m.
    const free: ProductScene = { ...scene, objects: scene.objects.map((o) => (o.id === 'desk' ? { ...o, locked: false } : o)) };
    const slide = (object: string, [x0, z0, x1, z1]: readonly [number, number, number, number], maxMoveM: number) => ({ object, zone: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as [number, number][], maxMoveM });
    const both: Brief = {
      ...brief, freedoms: [slide('plinth', [-0.5, -0.5, 0.5, 2.5], 3), slide('desk', [2.1, -2.7, 2.7, 2.7], 6)], budget: 5000, grid: 41,
      limits: [...brief.limits, { id: 'apart', kind: 'separation', objects: ['plinth', 'desk'], minM: 2 }, { id: 'half', kind: 'zone', object: 'plinth', zone: slide('', [-0.5, -0.5, 0.5, 2.5], 0).zone }],
      constraints: [...brief.constraints, { kind: 'min-clearance', between: ['plinth', 'desk'], metres: 2 }],
    };
    const o = await offerFor(free, both), first = [...o.offers].sort((a, b) => a.layouts[0]!.loss - b.layouts[0]!.loss)[0]!, loss = first.layouts[0]!.loss;
    assert.equal(o.status, 'alternatives');
    assert.ok(loss >= 4.65 - 1e-6 && loss < 4.8, `${loss}`);
    assert.deepEqual(first.ops.map((x) => x.id).sort(), ['desk', 'plinth']);
    // A step b across the wing is b along x in the scene.
    const at = Object.fromEntries(first.ops.map((x) => [x.id, x.position])) as Record<string, { x: number; y: number; z: number }>;
    assert.ok(at.plinth!.x >= 2.5 - 1e-6 && at.desk!.x <= 1 - 0.75 + 1e-6 && at.desk!.y === 0.5, JSON.stringify(at));
    // The same rules in another order: the same edits with the same ids.
    const mixed = await offerFor(free, { ...both, limits: [...both.limits].reverse() });
    assert.deepEqual([mixed.offers.map((x) => [x.id, x.operationSha256]), mixed.problem === o.problem], [o.offers.map((x) => [x.id, x.operationSha256]), false]);
    const here = { scene: free, brief: both }, done = await apply(o, first.id, here, { status: 'completed', by: 'fixture', reviewed: [] }, product, solver.confirm);
    assert.ok(done.status === 'applied', JSON.stringify(done));
    assert.deepEqual([done.scene.revision, done.undo.length], [8, 2]);
    const back = undo(done, done.scene, product);
    assert.ok(back.status === 'applied' && same(back.scene.objects, free.objects));
    // Half of it is no edit of the offer.
    const half: Offer = { ...o, offers: o.offers.map((x) => (x === first ? { ...x, ops: x.ops.slice(0, 1) } : x)) };
    assert.equal(await code(half, first.id, here), 'OPERATIONS_CHANGED');
  });

  test('a width that nobody measured and a cue that waits for a person give no edit', async () => {
    // Nobody measured the desk, and with it nobody knows whether the plinth stands in it.
    for (const axis of ['width', 'depth'] as const) {
      const o = await offerFor(scene, { ...brief, unmeasured: [{ target: 'desk', axis, value: null }] });
      assert.deepEqual([o.status, o.open, o.offers.length], ['exhausted', 'unmeasured', 0], axis);
    }
    const waits = brief.cues.map((c) => ({ ...c, startTick: null })), window = { id: 'late', kind: 'window' as const, cue: 'lamp-up', fromTick: 0, toTick: 9 * 705_600_000 };
    const o = await offerFor(scene, { ...brief, cues: waits, limits: [...brief.limits, window] as Brief['limits'] });
    assert.deepEqual([o.status, o.open, o.offers.length], ['exhausted', 'unmeasured', 0]);
  });

  test('the wing in other places and turns gives the same two layouts', async () => {
    const wing = frameOf(scene, 'wing'), free: Brief = { ...brief, constraints: [] };
    for (const [turn, x, z] of [[0, 0, 0], [180, -1, 0.5], [270, 0.25, -1.5], [-90, 2, 1], [37, -0.75, 0.3], [450, 1, 2]] as const) {
      const c = Math.cos((turn * Math.PI) / 180), s = Math.sin((turn * Math.PI) / 180);
      const placed: ProductScene = { ...scene, objects: scene.objects.map((o) => {
        const u = o.position.x - wing.at[0], w = o.position.z - wing.at[1], a = u * wing.cos - w * wing.sin, b = u * wing.sin + w * wing.cos;
        return { ...o, position: { x: x + a * c + b * s, y: o.position.y, z: z + b * c - a * s }, rotation: { ...o.rotation, y: turn }, ...(turn === 37 && o.kind === 'wall' ? { group: `alone-${o.id}` } : {}) };
      }) };
      const o = await offerFor(placed, free);
      assert.equal(o.offers.length, 2, `${turn}`);
      for (const one of o.offers) {
        const [, by] = one.layouts[0]!.moves[0]!.by, at = one.ops[0]!.position;
        assert.ok(Math.abs(Math.abs(by) - 1.5) <= 1e-6, `${turn}: ${by}`);
        // The second axis of the wing is (sin, cos) in the scene.
        assert.ok(Math.hypot(at.x - (x + by * s), at.z - (z + by * c)) < 1e-6 && at.y === 0.5, `${turn}`);
        assert.equal(await code(o, one.id, { scene: placed, brief: free }), 'preview', `${turn}`);
      }
      // The product checks overlaps with upright boxes around turned things. In one group, a slanting wall then covers
      // things that it does not touch, and the product refuses. Its answer counts, though the exact reference finds no overlap.
      if (turn === 37) {
        const together = { ...placed, objects: placed.objects.map((o) => (o.kind === 'wall' ? { ...o, group: 'set' } : o)) }, refused = await offerFor(together, free);
        assert.equal(await code(refused, refused.offers[0]!.id, { scene: together, brief: free }), 'PRODUCT_REFUSED');
      }
    }
    // A parent of the parent changes nothing: the product keeps all places in the coordinates of the scene.
    const hall: SceneObject = { ...scene.objects[0]!, id: 'hall', position: { x: 0, y: 2, z: 0 }, size: { width: 15, depth: 13, height: 4 }, rotation: { x: 0, y: 30, z: 0 } };
    const deep = { ...scene, objects: [hall, ...scene.objects.map((o) => (o.id === 'wing' ? { ...o, parentId: 'hall' } : o))] };
    assert.deepEqual((await offerFor(deep, brief)).offers.map((o) => o.id), offer.offers.map((o) => o.id));
    assert.throws(() => frameOf({ ...scene, objects: [{ ...hall, rotation: { x: 5, y: 0, z: 0 } }] }, 'hall'), { code: 'FRAME_TILTED' });
    assert.throws(() => frameOf(scene, 'attic'), { code: 'FRAME_MISSING' });
  });
});
