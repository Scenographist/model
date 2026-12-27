// Sends proposals through the pinned product's own route, with a bucket and a database in memory.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { propose, SERVER_OWNED, type Current, type Designer } from '../../src/multimodal/decision.ts';
import { draft, type Draft } from '../../src/multimodal/draft.ts';
import { measure } from '../../src/multimodal/measure.ts';
import { observe } from '../../src/multimodal/observe.ts';
import { ocr } from '../../src/multimodal/synthetic.ts';
import { productModules } from '../../src/product/index.ts';
import { needsProduct, product } from '../product/support.ts';
import { Desk, line, PLAN, type Picture } from './helpers.ts';

const refuses = (code: string, run: () => unknown): void => { assert.throws(run, { code }); };
const RISER = { target: 'riser', axis: 'width' } as const;
function scene(over: Partial<Picture> = {}) {
  const desk = new Desk(), request = desk.add('drawing', { marks: PLAN, page: 2, ...over }), found = observe(desk.graph, ocr, request);
  const d = draft('width', measure(RISER, found), found), pdf = request.reference.page !== null;
  const current: Current = { version: 3, file: { id: request.reference.digest, contentType: pdf ? 'application/pdf' : 'image/png', pages: pdf ? 4 : null } };
  const designer: Designer = { view: 'plan', id: 'riser-width', outputIds: ['riser'], baseVersion: 3, mutationId: '00000000-0000-4000-8000-000000000001' };
  return { desk, request, found, d, current, designer };
}
type Scene = ReturnType<typeof scene>;
const go = (s: Scene, over: { d?: unknown; designer?: unknown; current?: unknown; request?: Scene['request'] } = {}) =>
  propose(RISER, ('d' in over ? over.d : s.d) as Draft, ('designer' in over ? over.designer : s.designer) as Designer, ('current' in over ? over.current : s.current) as Current, { rights: s.desk.graph, reader: ocr, request: over.request ?? s.request });

test('a proposal needs the designer, and nobody may set what the product sets', () => {
  const s = scene(), p = go(s);
  assert.deepEqual([p.confirmable, p.edit.change.decision.confidence, p.edit.change.decision.intent.metres.toFixed(3), p.evidence.length], [true, 'unverified', '3.000', 3]);
  assert.ok(!('status' in p.edit.change.decision) && !('digest' in p.edit.change.decision));
  for (const k of SERVER_OWNED) refuses('server-owned-field', () => go(s, { designer: { ...s.designer, [k]: 'confirmed' } }));
  for (const k of ['view', 'id', 'outputIds', 'baseVersion', 'mutationId'] as const) { const { [k]: _, ...rest } = s.designer; refuses('designer-field-missing', () => go(s, { designer: rest })); }
  for (const designer of [null, undefined, 'x']) refuses('designer-field-missing', () => go(s, { designer }));
  for (const bad of [{ id: '' }, { outputIds: [] }, { outputIds: ['a', 'a'] }, { mutationId: '1' }, { more: 1 }]) refuses('designer-field-missing', () => go(s, { designer: { ...s.designer, ...bad } }));
});

test('it is bound to the revision, the file, its kind and its page', () => {
  const s = scene(), file = (over: object): Current => ({ ...s.current, file: { ...s.current.file, ...over } });
  refuses('draft-revision-changed', () => go(s, { current: { ...s.current, version: 4 } }));
  refuses('source-replaced', () => go(s, { current: file({ id: 'a'.repeat(64) }) }));
  for (const contentType of ['image/png', 'model/gltf-binary', '']) refuses('file-kind-mismatch', () => go(s, { current: file({ contentType }) }));
  for (const pages of [1, null]) refuses('page-not-in-file', () => go(s, { current: file({ pages }) }));
  for (const current of [null, {}, { version: 3 }]) refuses('current-draft-malformed', () => go(s, { current }));
  const picture = scene({ page: null });
  assert.equal(go(picture).confirmable, false, 'a picture sets no length in the product');
  refuses('file-kind-mismatch', () => go(picture, { current: { ...picture.current, file: { ...picture.current.file, contentType: 'application/pdf', pages: 4 } } }));
});

test('a crop hides no contradiction, and the designer says what the page shows', () => {
  const torn = scene({ marks: [...PLAN, line('width 9 m', 100, 760, 500, 760)] }), ref = torn.request.reference;
  const request = { ...torn.request, reference: { ...ref, crops: [{ x: 0, y: 0, width: 1_000, height: 755 }] } } as Scene['request'];
  refuses('cropped-view', () => go(torn, { request }));
  refuses('nothing-to-propose', () => go(torn));
  const s = scene();
  refuses('view-not-confirmed', () => go(s, { designer: { ...s.designer, view: 'elevation' } }));
  refuses('designer-field-missing', () => go(s, { designer: { ...s.designer, view: 'perspective' } }));
});

test('no number passes without its scale and witness, and none after rights ended', () => {
  const s = scene(), edited = (metres: number): Draft => ({ ...s.d, suggestion: { ...s.d.suggestion!, intent: { ...s.d.suggestion!.intent, metres } } });
  for (const d of [edited(3.5), null, {}, undefined, 'x']) refuses('measurement-not-recoverable', () => go(s, { d }));
  // The drawing has no second length. A draft made from an added mark, or without the mark that disagrees, changes nothing.
  const lone = scene({ marks: PLAN.filter((m) => m.label !== 'width 4 m') }), torn = scene({ marks: [...PLAN, line('width 9 m', 100, 760, 500, 760)] });
  const made = [...lone.found, { ...lone.found[0]!, id: 'invented', label: { untrusted: true as const, text: 'width 4 m' }, points: [{ x: 100, y: 650 }, { x: 500, y: 650 }] }], hidden = torn.found.filter((o) => o.label.text !== 'width 9 m');
  for (const [x, list] of [[lone, made], [torn, hidden]] as const) { const d = draft('width', measure(RISER, list), list); assert.ok(d.suggestion); refuses('nothing-to-propose', () => go(x, { d })); }
  refuses('nothing-to-propose', () => go(scene({ marks: [line('riser', 200, 300, 500, 300)] })));
  // Another page than the one that was reviewed, other bytes, and lengths the product does not take.
  refuses('measurement-not-recoverable', () => go(s, { request: { ...s.request, reference: { ...s.request.reference, page: 3 } } }));
  refuses('source-digest-mismatch', () => go(s, { request: { ...s.request, load: () => new Uint8Array(3) } }));
  const huge = scene({ marks: [line('width 800 m', 100, 700, 500, 700), line('width 400 m', 100, 650, 300, 650), line('riser', 100, 300, 900, 300)] });
  refuses('outside-product-limits', () => go(huge));
  for (const page of [2.5, 0, 10_001]) refuses('page-not-in-file', () => { const x = scene({ page }); go(x, { current: { ...x.current, file: { ...x.current.file, pages: 20_000 } } }); });
  // Something unrelated changes nothing. A withdrawal does, before the file is opened again.
  s.desk.add('unrelated', { marks: [] }); assert.ok(go(s));
  const loads = s.desk.loads;
  s.desk.graph.withdraw('drawing');
  refuses('reference-not-authorized', () => go(s));
  assert.equal(s.desk.loads, loads);
});

// ------------------------------------------------------------------ the product's own route

/** What the route and the services it imports need from npm. Only the route itself is called. */
const PACKAGES = ['hono', 'hono/body-limit', 'hono/cookie', 'zod', 'pdf-lib'];
const root = process.env['SCENO_PRODUCT_MODULES'] ?? '', installed = root !== '' && existsSync(join(root, 'node_modules/hono/package.json'));
if (installed) registerHooks({ resolve: (s, c, next) => next(s, PACKAGES.includes(s) && s !== 'zod' ? { ...c, parentURL: pathToFileURL(join(root, 'x.mjs')).href } : c) });
const needsRoute = 'skip' in needsProduct ? needsProduct : installed ? {} : { skip: 'blocked: set SCENO_PRODUCT_MODULES to an install of the product with hono' };
interface Held { text: string; etag: string; type: string }
interface Stored { version: number; assertions: { id: string; status: string; confidence: string; digest: string; draftRevision: number; intent: { metres: number } }[] }
class Bucket {
  readonly held = new Map<string, Held>(); #n = 0;
  put(key: string, text: string, o: { httpMetadata?: { contentType: string }; onlyIf?: { etagMatches?: string } } = {}) {
    if (o.onlyIf?.etagMatches !== undefined && this.held.get(key)?.etag !== o.onlyIf.etagMatches) return Promise.resolve(null);
    const h = { text, etag: String(++this.#n), type: o.httpMetadata?.contentType ?? '' }; this.held.set(key, h); return Promise.resolve(h);
  }
  get(key: string) { const h = this.held.get(key); return Promise.resolve(h ? { etag: h.etag, json: () => Promise.resolve(JSON.parse(h.text)) } : null); }
  head(key: string) { const h = this.held.get(key); return Promise.resolve(h ? { size: h.text.length, httpMetadata: { contentType: h.type } } : null); }
}

/** Newer products keep withdrawals in a Durable Object, and import its class. The route never makes one here. */
const CLOSED = ['closeSync', 'existsSync', 'fstatSync', 'fsyncSync', 'lstatSync', 'openSync', 'readFileSync', 'readSync', 'renameSync', 'rmSync', 'statSync', 'writeSync'];
/** The cleaning of their error log shares a module with a program that writes files. The route never writes one, and here it can't. */
const STAND_INS = { 'cloudflare:workers': 'export class DurableObject {}', 'node:fs': CLOSED.map((f) => `export const ${f} = () => { throw new Error('the route used ${f}'); };`).join('\n') };

test("the pinned product's route takes the proposal as a suggestion and keeps its own rules", needsRoute, async () => {
  type Handler = (c: { set(k: string, v: string): void }, next: () => Promise<void>) => Promise<void>;
  interface App { use(p: string, h: Handler): void; route(p: string, r: unknown): void; onError(h: (e: Error & { status?: number }) => Response): void; request(p: string, i: object, env: object): Promise<Response> }
  const { Hono } = (await import(pathToFileURL(join(root, 'node_modules/hono/dist/index.js')).href)) as { Hono: new () => App };
  const { default: drafts } = await productModules(product(), [...PACKAGES, 'node:crypto', 'node:path', 'node:zlib'], undefined, STAND_INS).load<{ default: unknown }>('worker/routes/briefDrafts.ts');
  const app = new Hono(), bucket = new Bucket(), base = 'users/u1/projects/p1/';
  app.use('*', async (c, next) => { c.set('userId', 'u1'); await next(); });
  app.route('/', drafts);
  app.onError((e) => new Response(e.message, { status: e.status ?? 500 }));
  const media = { withdrawn: false, asked: false };
  // Newer products also ask whether the check of a file was withdrawn.
  const row = (sql: string, id: string, user: string) => { const files = sql.includes('project_media_versions'); media.asked ||= files; return id === 'p1' && user === 'u1' && (!files || media.withdrawn) ? { id, user_id: user } : null; };
  const DB = { prepare: (sql: string) => ({ bind: (id: string, user: string) => ({ first: () => Promise.resolve(row(sql, id, user)) }) }) };
  const send = async (body: object, project = 'p1') => { const r = await app.request(`/api/projects/${project}/brief-draft/assertions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { DB, BUCKET: bucket }); return { status: r.status, text: await r.text() }; };
  const stored = (): Stored => JSON.parse(bucket.held.get(`${base}brief-draft.json`)!.text) as Stored;
  const reset = (s: Scene): void => {
    bucket.held.clear();
    void bucket.put(`${base}brief-draft.json`, JSON.stringify({ version: 3, brief: 'A riser.', discipline: null, references: [], fields: {}, mutationId: '', updatedAt: '' }));
    void bucket.put(`${base}files/${s.current.file.id}`, 'x', { httpMetadata: { contentType: s.current.file.contentType } });
  };
  const review = (n: number) => ({ baseVersion: 4, mutationId: `00000000-0000-4000-8000-00000000000${n}`, change: { kind: 'review', id: 'riser-width', decision: 'confirm', rationale: 'Checked on site.' } });

  const s = scene(), p = go(s);
  reset(s);
  const first = await send(p.edit);
  assert.equal(first.status, 200, first.text);
  const [a] = stored().assertions;
  assert.deepEqual([a!.status, a!.confidence, a!.digest, a!.draftRevision, stored().version], ['suggested', 'unverified', s.current.file.id, 4, 4]);
  // The same request again changes nothing, and another one against the old version is refused.
  assert.deepEqual([(await send(p.edit)).status, stored().version], [200, 4]);
  assert.equal((await send(go(s, { designer: { ...s.designer, id: 'other', mutationId: '00000000-0000-4000-8000-000000000002' } }).edit)).status, 409);
  assert.equal((await send(p.edit, 'p2')).status, 404);
  assert.deepEqual([(await send(review(3))).status, stored().assertions[0]!.status], [200, 'confirmed']);

  for (const k of SERVER_OWNED.filter((x) => x !== 'confidence')) { reset(s); assert.equal((await send({ ...p.edit, change: { ...p.edit.change, decision: { ...p.edit.change.decision, [k]: 'x' } } })).status, 400, k); }
  // Even a claim of being attested is stored as unverified.
  reset(s); await send({ ...p.edit, change: { ...p.edit.change, decision: { ...p.edit.change.decision, confidence: 'designer-attested' } } });
  assert.equal(stored().assertions[0]!.confidence, 'unverified');
  // The file is gone, or is of another kind.
  reset(s); bucket.held.delete(`${base}files/${s.current.file.id}`); assert.equal((await send(p.edit)).status, 404);
  reset(s); await bucket.put(`${base}files/${s.current.file.id}`, 'x', { httpMetadata: { contentType: 'image/png' } }); assert.equal((await send(p.edit)).status, 400);
  if (media.asked) { reset(s); media.withdrawn = true; assert.equal((await send(p.edit)).status, 404); media.withdrawn = false; }
  // A picture is taken as a suggestion, and nobody can confirm it. That is what `confirmable` says.
  const picture = scene({ page: null }), q = go(picture);
  reset(picture); assert.equal((await send(q.edit)).status, 200);
  assert.deepEqual([(await send(review(4))).status, stored().assertions[0]!.status, q.confirmable], [400, 'suggested', false]);
});
