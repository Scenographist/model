// The product's own client of the model service (its #1170) against the service here, over a real connection.
// The pin has no such client yet, so this runs for a candidate: docs/native-migration/product-parity.md says how.
// The model is a script. Nothing here says that an answer is good.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { installNetworkGuard } from '../../src/net/guard.ts';
import { listen } from '../../src/service/server.ts';
import { needsProduct, product } from '../product/support.ts';
import { sha256 } from '../../src/core/digest.ts';
import { HEADERS, readRequest, readResponse } from '../../src/service/contract.ts';
import { StatementFixture, verifiedUsage, type Exchange } from '../commercial/usage-fixture.ts';
import { CLIENT, clientModules, installed, NOT_INSTALLED } from './client-modules.ts';
import { cases, KEY, setup } from './support.ts';

installNetworkGuard('local-only', { relax: true });
const needsClient = 'skip' in needsProduct ? needsProduct : !installed ? { skip: `blocked: ${NOT_INSTALLED}` } : product().has(CLIENT) ? {} : { skip: 'the product has no client of the model service at this commit' };
type Service = { fetch(r: Request): Promise<Response>; keyId: string; key: Uint8Array; model: unknown; accepts: string; budget: object };
type Ask = (env: unknown, input: object, run: object) => Promise<unknown>;
interface Client { firstPartyCommandModel(s: Service): Ask; firstPartyBreakdownModel(s: Service): Ask }

const base = JSON.parse(cases.request.text) as { model: unknown; context: { text: string }[] };
const scene = JSON.parse(base.context[1]!.text) as { sceneId: string; revision: number };
const CALLS = { calls: [{ tool: 'move', input: { id: 'truss', position: { x: 0, y: 3, z: 0 } } }] };

async function connect(t: TestContext, respond: Parameters<typeof setup>[0], over: Partial<Service> & { change?: (r: Response) => Promise<Response> | Response; wallMs?: number; epoch?: () => number } = {}) {
  const { firstPartyCommandModel, firstPartyBreakdownModel } = await clientModules().load<Client>(CLIENT);
  // The client reads the real time, so the service has to stand there too.
  const s = await setup(respond, { now: Date.now(), ...(over.epoch && { epoch: over.epoch }) });
  const server = await listen(s.service, 'http://127.0.0.1:0');
  t.after(() => server.close());
  const seen: string[] = [], wire: Exchange[] = [], { change, wallMs, epoch: _, ...more } = over;
  const service: Service = {
    keyId: 'k1', key: KEY, model: base.model, accepts: 'fixture', budget: { maxInputTokens: 8000, maxOutputTokens: 512, maxWallMs: wallMs ?? 10_000, maxMemoryBytes: 8192 },
    fetch: async (r) => { const url = new URL(r.url); seen.push(url.pathname); const asked = await r.clone().text(), out = await fetch(new Request(`${server.endpoint}${url.pathname}`, r)); wire.push({ asked, answered: await out.clone().text(), requestEnvelope: {
      keyId: r.headers.get(HEADERS.keyId) ?? '', timestampMs: r.headers.get(HEADERS.timestampMs) ?? '',
      nonce: r.headers.get(HEADERS.nonce) ?? '', signature: r.headers.get(HEADERS.signature) ?? '',
    }, responseSignature: out.headers.get(HEADERS.signature) ?? '' }); return change ? change(out) : out; }, ...more,
  };
  const run = (signal?: AbortSignal) => ({ userId: 'user-1', projectId: 'project-1', sceneId: scene.sceneId, baseRevision: scene.revision, ...(signal && { signal }) });
  const command = (signal?: AbortSignal) => firstPartyCommandModel(service)({}, { instruction: 'lower the ring truss by 1.5 m', mentions: [], scene, tools: [] }, run(signal));
  return { s, seen, wire, command, breakdown: firstPartyBreakdownModel(service) };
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

test('each answer names the exact request, model and work, and the same request again costs nothing', needsClient, async (t) => {
  const c = await connect(t, ({ prompt }) => (JSON.parse(prompt) as { toolResults: unknown[] }).toolResults.length ? JSON.stringify({ answer: CALLS }) : '{"tool":"scene.find","input":{"text":"ring"}}');
  await c.command();
  const { asked, answered } = c.wire[0]!, q = readRequest(asked), r = readResponse(answered, q, asked);
  assert.deepEqual([r.requestId, r.requestSha256, r.model, r.evidence.kind, r.evidence.profileSha256], [q.requestId, sha256(asked), base.model, 'fixture', c.s.gateway.profileDigest]);
  assert.deepEqual([q.caller.accountId, q.caller.projectId, q.scene?.baseRevision], ['user-1', 'project-1', scene.revision]);
  assert.deepEqual(r.evidence.contextSha256, q.context.map((x) => sha256(x.text)));
  // The script counts words, so the usage can be counted again here. Both steps of the run are in it.
  const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;
  assert.deepEqual([c.s.prompts.length, r.usage.inputTokens, r.usage.toolCalls, r.evidence.tools.map((x) => x.tool)], [2, c.s.prompts.reduce((n, p) => n + words(p), 0), 1, ['scene.find']]);
  assert.ok(r.usage.outputTokens > 0);
  const again = await c.s.send(asked);
  assert.deepEqual([again.status, c.s.prompts.length], [again.body === answered ? 200 : 409, 2]);
  await c.command();
  assert.notEqual(readRequest(c.wire[1]!.asked).requestId, q.requestId, 'the client makes a new id for each call, so its caller has to keep one to repeat a request');
});

test('a permission that ends during the run gives the product nothing, and the next request does not run', needsClient, async (t) => {
  let epoch = 1;
  const c = await connect(t, () => { epoch = 2; return JSON.stringify({ answer: CALLS }); }, { epoch: () => epoch });
  await assert.rejects(c.command(), status(503));
  const { asked, answered } = c.wire[0]!, r = readResponse(answered, readRequest(asked), asked);
  assert.deepEqual([r.status, r.output, r.error?.code], ['failed', null, 'ADMISSION_STALE']);
  await assert.rejects(c.command(), status(503));
  assert.equal(c.s.prompts.length, 1);
});


test('the verified usage handoff can observe both consumers without turning fixture output into a debit', needsClient, async (t) => {
  const table = { header: { period: '', mood: '', palette: [], performerCount: 0 }, rows: [], missing: [] };
  const command = await connect(t, () => JSON.stringify({ answer: CALLS }));
  const breakdown = await connect(t, () => JSON.stringify(table));
  assert.deepEqual(await command.command(), CALLS);
  assert.deepEqual(await breakdown.breakdown({}, { projectId: 'project-1', brief: 'A quiet gallery.', discipline: 'exhibition', fixedDimensions: [] },
    { accountId: 'user-1', images: [] }), table);
  const statements = new StatementFixture();
  const tariff = { version: 'fixture-only', approved: true, inputCredit: 1, outputCredit: 1 };
  for (const [operation, connected] of [['command', command], ['breakdown', breakdown]] as const) {
    const exchange = connected.wire.find(x => x.asked.includes('"kind":"request"'))!;
    const receipt = verifiedUsage(exchange, { keyId: 'k1', key: KEY });
    assert.ok(receipt);
    assert.deepEqual([receipt.account, receipt.project, receipt.evidence, receipt.status],
      ['user-1', 'project-1', 'fixture', 'completed']);
    assert.ok(receipt.measured.inputTokens > 0 && receipt.measured.outputTokens > 0);
    const { account, project, requestId, requestSha256, model, profile, context } = receipt;
    const reservation = { operation, attempt: 'first', reservationId: `reserved-${operation}`, account, project, requestId, requestSha256, model, profile, context,
      price: tariff, ceiling: 8192, permissionEpoch: 1, purpose: 'customer-simulation' } as const;
    assert.deepEqual(statements.settle(reservation, receipt, tariff, 1), { kind: 'unbilled', reason: 'fixture' });
    const tampered = { ...exchange, answered: exchange.answered.replace(/"inputTokens":(\d+)/, (_, n) => `"inputTokens":${Number(n) + 1}`) };
    assert.notEqual(tampered.answered, exchange.answered);
    assert.equal(verifiedUsage(tampered, { keyId: 'k1', key: KEY }), null);
  }
  assert.deepEqual(statements.snapshot(), []);
});
