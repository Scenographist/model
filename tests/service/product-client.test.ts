// The product's own client of the model service (its #1170) against the service here, over a real connection.
// The pin has no such client yet, so this runs for a candidate: docs/native-migration/product-parity.md says how.
// The model is a script. Nothing here says that an answer is good.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { installNetworkGuard } from '../../src/net/guard.ts';
import { listen } from '../../src/service/server.ts';
import { productModules } from '../../src/product/index.ts';
import { needsProduct, product } from '../product/support.ts';
import { cases, KEY, setup } from './support.ts';

installNetworkGuard('local-only', { relax: true });
const CLIENT = 'worker/services/modelService.ts';
// The client loads the error log of the worker, and that cleans its text with a module that also belongs to a
// program which writes files. It may load, with a file system that refuses every call.
const PACKAGES = ['zod', 'hono', 'fflate', 'hono/cookie', 'node:crypto', 'node:path', 'node:zlib'];
const CLOSED = ['chmodSync', 'closeSync', 'constants', 'existsSync', 'fchmodSync', 'fstatSync', 'fsyncSync', 'linkSync', 'lstatSync', 'mkdirSync', 'openSync', 'readFileSync', 'readSync', 'readdirSync', 'realpathSync', 'renameSync', 'rmSync', 'statSync', 'unlinkSync', 'writeFileSync', 'writeSync'];
const STAND_INS = { 'cloudflare:workers': 'export class DurableObject {}', 'node:fs': CLOSED.map((f) => `export const ${f} = () => { throw new Error('the client used ${f}'); };`).join('\n') };
const root = process.env['SCENO_PRODUCT_MODULES'] ?? '', installed = root !== '' && existsSync(join(root, 'node_modules/hono/package.json'));
if (installed) registerHooks({ resolve: (s, c, next) => next(s, PACKAGES.includes(s) && s !== 'zod' ? { ...c, parentURL: pathToFileURL(join(root, 'x.mjs')).href } : c) });
const needsClient = 'skip' in needsProduct ? needsProduct : !installed ? { skip: 'blocked: set SCENO_PRODUCT_MODULES to an install of the product with hono' } : product().has(CLIENT) ? {} : { skip: 'the product has no client of the model service at this commit' };
type Service = { fetch(r: Request): Promise<Response>; keyId: string; key: Uint8Array; model: unknown; accepts: string; budget: object };
type Ask = (env: unknown, input: object, run: object) => Promise<unknown>;
interface Client { firstPartyCommandModel(s: Service): Ask; firstPartyBreakdownModel(s: Service): Ask }

const base = JSON.parse(cases.request.text) as { model: unknown; context: { text: string }[] };
const scene = JSON.parse(base.context[1]!.text) as { sceneId: string; revision: number };
const CALLS = { calls: [{ tool: 'move', input: { id: 'truss', position: { x: 0, y: 3, z: 0 } } }] };

async function connect(t: TestContext, respond: Parameters<typeof setup>[0], over: Partial<Service> & { change?: (r: Response) => Promise<Response> | Response; wallMs?: number } = {}) {
  const { firstPartyCommandModel, firstPartyBreakdownModel } = await productModules(product(), PACKAGES, undefined, STAND_INS).load<Client>(CLIENT);
  // The client reads the real time, so the service has to stand there too.
  const s = await setup(respond, { now: Date.now() });
  const server = await listen(s.service, 'http://127.0.0.1:0');
  t.after(() => server.close());
  const seen: string[] = [], { change, wallMs, ...more } = over;
  const service: Service = {
    keyId: 'k1', key: KEY, model: base.model, accepts: 'fixture', budget: { maxInputTokens: 8000, maxOutputTokens: 512, maxWallMs: wallMs ?? 10_000, maxMemoryBytes: 8192 },
    fetch: async (r) => { const url = new URL(r.url); seen.push(url.pathname); const out = await fetch(new Request(`${server.endpoint}${url.pathname}`, r)); return change ? change(out) : out; }, ...more,
  };
  const run = (signal?: AbortSignal) => ({ userId: 'user-1', projectId: 'project-1', sceneId: scene.sceneId, baseRevision: scene.revision, ...(signal && { signal }) });
  const command = (signal?: AbortSignal) => firstPartyCommandModel(service)({}, { instruction: 'lower the ring truss by 1.5 m', mentions: [], scene, tools: [] }, run(signal));
  return { s, seen, command, breakdown: firstPartyBreakdownModel(service) };
}
const status = (n: number) => (e: unknown) => (e as { status?: number }).status === n;

test('the product takes a signed proposal, also after the model looked at the scene', needsClient, async (t) => {
  const plain = await connect(t, () => JSON.stringify({ answer: CALLS }));
  assert.deepEqual(await plain.command(), CALLS);
  const looked = await connect(t, ({ prompt }) => (JSON.parse(prompt) as { toolResults: unknown[] }).toolResults.length ? JSON.stringify({ answer: CALLS }) : '{"tool":"scene.find","input":{"text":"ring"}}');
  assert.deepEqual(await looked.command(), CALLS);
  assert.equal(looked.s.prompts.length, 2);
});

test('a brief becomes the table that the product asks for, and nothing beside it', needsClient, async (t) => {
  const row = { element: 'Plinth', type: 'prop', quantity: 2, size: { width: 0.8, depth: 0.8, height: 1 }, material: 'oak', sourcePhrase: 'two oak plinths' };
  const table = { header: { period: '', mood: '', palette: [], performerCount: 0 }, rows: [row], missing: [] };
  const ask = async (answer: unknown) => (await connect(t, () => JSON.stringify(answer))).breakdown({}, { projectId: 'project-1', brief: 'Two oak plinths, 80 cm wide.', discipline: 'exhibition', fixedDimensions: [] }, { accountId: 'user-1', images: [] });
  assert.deepEqual(await ask(table), table);
  await assert.rejects(ask({ ...table, rows: [{ ...row, quantity: 0 }] }), status(502));
  await assert.rejects(ask({ ...table, price: 12 }), status(502));
});

test('the product takes nothing that is altered, unsigned, of another key, off its schema or made by a script', needsClient, async (t) => {
  const good = () => JSON.stringify({ answer: CALLS }), refused = async (n: number, respond: () => string, over: Parameters<typeof connect>[2]) => assert.rejects((await connect(t, respond, over)).command(), status(n));
  await refused(502, good, { change: async (r) => new Response((await r.text()).replace('"y\\":3', '"y\\":2'), r) });
  await refused(502, good, { change: async (r) => new Response(await r.text(), { status: r.status }) });
  await refused(502, good, { accepts: 'model' });
  await refused(503, good, { key: new Uint8Array(32) });
  await refused(502, () => '{"answer":{"calls":[{"tool":"launch","input":{}}]}}', {});
  await refused(503, good, { model: { id: 'another', revision: 'a'.repeat(64) } });
});

test('a caller who stops waiting ends the run in the service', needsClient, async (t) => {
  const stop = new AbortController(), c = await connect(t, () => { stop.abort(); return JSON.stringify({ answer: CALLS }); });
  await assert.rejects(c.command(stop.signal), status(503));
  assert.deepEqual(c.seen, ['/v1/requests', '/v1/cancellations']);
});
