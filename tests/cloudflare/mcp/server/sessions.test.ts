// Two real server processes at the same time, each with its own client on its own pipes.
// They share this machine and nothing else.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TARGETS } from '../../../../src/cloudflare/mcp/server/fixtures.ts';

type Answer = { readonly result?: any; readonly error?: { readonly code: number; readonly message: string } };
let uuids = 0;
const requestId = (): string => `00000000-0000-4000-8000-${String(++uuids).padStart(12, '0')}`;

async function client(t: TestContext, profile: string) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/cloudflare/mcp/server/main.ts', '--profile', profile], { env: { PATH: process.env['PATH'] }, stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => { child.kill(); });
  const waiting = new Map<number, (a: Answer) => void>(), said: string[] = [], closed = new Promise<number | null>((r) => { child.on('close', r); });
  createInterface({ input: child.stdout }).on('line', (line) => { said.push(line); const m = JSON.parse(line) as Answer & { id?: number }; if (m.id !== undefined) { waiting.get(m.id)?.(m); waiting.delete(m.id); } });
  let ids = 0;
  const send = (m: object): void => { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`); };
  // Both clients use the same ids, so an answer that went to the wrong one would be taken.
  const ask = (method: string, params: object = {}): Promise<Answer> => new Promise((r) => { const id = ++ids; waiting.set(id, r); send({ id, method, params }); });
  await ask('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  send({ method: 'notifications/initialized' });
  const tools = (await ask('tools/list')).result.tools.map((x: { name: string }) => x.name) as string[];
  return { child, said, closed, tools, ask, call: (name: string, input: object) => ask('tools/call', { name, arguments: { v: 1, requestId: requestId(), ...input } }), end: () => { child.stdin.end(); return closed; } };
}

test('two clients at once see their own project, and one that ends takes nothing from the other', async (t) => {
  const [stage, gallery] = await Promise.all([client(t, 'fixture-stage'), client(t, 'fixture-gallery')]);
  assert.notEqual(stage.child.pid, gallery.child.pid);
  assert.ok(stage.tools.includes('change_plan') && !gallery.tools.includes('change_plan'), 'each list is that of its own profile');

  const list = (c: typeof stage, target: string) => c.call('inventory_list', { kind: 'all', target, page: { limit: 50 } });
  const both = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? list(stage, TARGETS.stage) : list(gallery, TARGETS.gallery))));
  both.forEach((a, i) => {
    const r = a.result.structuredContent, own = i % 2 ? 'stage' : 'gallery';
    assert.equal(r.status, 'ok', JSON.stringify(r));
    assert.ok(r.data.items.length > 0 && r.data.items.every((x: { nameAlias: string }) => x.nameAlias.startsWith(own)));
  });

  // Both know the reference of the other, as if a model had been told it.
  const [a, b] = await Promise.all([list(stage, TARGETS.gallery), list(gallery, TARGETS.stage)]);
  for (const x of [a, b]) assert.deepEqual([x.result.structuredContent.status, x.result.structuredContent.data], ['denied', undefined]);
  // A tool of the other list is unknown, and looks the same as one that never was.
  const [hidden, never] = [await gallery.call('change_plan', { target: TARGETS.gallery }), await gallery.call('no_such_tool', { target: TARGETS.gallery })];
  assert.deepEqual([hidden.error?.code, hidden.error?.message.replace('change_plan', '')], [never.error?.code, never.error?.message.replace('no_such_tool', '')]);

  // A page that one began cannot be gone on with by the other.
  const first = (await stage.call('inventory_list', { kind: 'all', target: TARGETS.stage, page: { limit: 2 } })).result.structuredContent, cursor = first.next;
  assert.equal(typeof cursor, 'string', JSON.stringify(first));
  const stolen = (await gallery.call('inventory_list', { kind: 'all', target: TARGETS.gallery, page: { limit: 2, cursor } })).result.structuredContent;
  assert.deepEqual([stolen.status === 'ok', stolen.data], [false, undefined]);

  assert.equal(await stage.end(), 0);
  assert.equal((await list(gallery, TARGETS.gallery)).result.structuredContent.status, 'ok');
  assert.ok(!gallery.said.join('').includes('stage-') && !stage.said.join('').includes('gallery-'), 'no line holds a name of the other project');
  assert.equal(await gallery.end(), 0);
});

test('permission for the connector and permission for a model runtime have no code in common', () => {
  const root = fileURLToPath(new URL('../../../../src/', import.meta.url));
  const files = (dir: string): string[] => { try { return (readdirSync(root + dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`); } catch { return []; } };
  const importers = (dirs: string[], wanted: RegExp): string[] => dirs.flatMap(files).filter((f) => [...readFileSync(root + f, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].some((m) => wanted.test(m[1]!)));
  assert.ok(files('cloudflare').length > 50 && files('runtime').length > 5);
  assert.deepEqual(importers(['cloudflare'], /\/(?:runtime|admission|models|training)\//), [], 'the connector reads no grant of a model and starts none');
  assert.deepEqual(importers(['runtime', 'admission', 'models'], /\/cloudflare\//), [], 'a model runtime reads no profile, credential or approval of the connector');
});
