/**
 * Runs calls of this issue against the simulator of #74, which another session
 * wrote. It has DNS records, zone settings and secrets, but no way to change a
 * route, a single rule, a reusable policy or Worker settings.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import type { Action, ApiAnswer, ApiRequest, Transport, Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyEdge, planEdge } from '../../../../src/cloudflare/changes/edge-changes/index.ts';
import { EdgeWorld, REFS, ZONE_ID } from '../../../../src/cloudflare/changes/edge-changes/testing.ts';

const at = new URL('../../../../src/cloudflare/verification/simulator/index.ts', import.meta.url);
const skip = existsSync(at) ? false : 'the simulator of #74 is not on this branch';
interface Sim {
  readonly transport: Transport; settle<T>(p: Promise<T>): Promise<T>; readonly effects: readonly { readonly effect: object | null }[];
  credentials: { resolve(ref: string): { ref: string; secret: string } | null }; resources(filter: object): readonly { id: string; data: Record<string, unknown> }[];
}

test('DNS and TLS changes are accepted by the simulator of issue 74', { skip }, async () => {
  const w = new EdgeWorld();
  const steps: readonly [Action, string, Value][] = [
    ['create', REFS.newRecord, { zoneRef: REFS.zone, name: 'new.lab.example', type: 'A', content: '192.0.2.20', proxied: true }], ['update', REFS.newRecord, { zoneRef: REFS.zone, name: 'new.lab.example', type: 'A', content: '192.0.2.21', proxied: false, ttlSeconds: 600 }],
    ['configure', REFS.tls, await w.value(REFS.tls, { value: '1.3' })],
  ];
  for (const [action, ref, value] of steps) {
    const { plan } = await planEdge(await w.ask(action, ref, value), w.ctx);
    assert.equal((await applyEdge(plan, w.approve(plan.ref), { requestId: '00000000-0000-4000-8000-000000000001' }, w.ctx)).status, 'ok');
  }
  const { Simulator } = await import(at.href) as { Simulator: new (o: object) => Sim };
  const sim = new Simulator({ seed: 7 });
  const credential = sim.credentials.resolve('aurora-development-write');
  const zone = sim.resources({ kind: 'zone', tenant: 'aurora', environment: 'development' })[0];
  assert.ok(credential && zone);
  const send = async (method: ApiRequest['method'], path: string, body?: object): Promise<Record<string, unknown>> => {
    const answer: ApiAnswer = await sim.settle(sim.transport.send({ operationId: 'conformance', method, path, ...(body ? { body: body as never } : {}) }, { credential, requestId: 'conformance', timeoutMs: 5_000 }));
    assert.equal(answer.status, 200, `${method} ${path}: ${answer.body}`);
    return (JSON.parse(answer.body) as { result: Record<string, unknown> }).result;
  };
  let record = '';
  for (const l of w.lab.log.filter((x) => x.method !== 'GET')) {
    const path = l.path.replace(ZONE_ID, zone.id).replace(/dns_records\/.*/, `dns_records/${record}`);
    const result = await send(l.method as ApiRequest['method'], path, l.body ?? undefined);
    if (l.method === 'POST') record = String(result['id']);
    const now = await send('GET', l.method === 'POST' ? `${path}/${record}` : path);
    for (const [k, v] of Object.entries(l.body ?? {})) assert.deepEqual(now[k], v, k);
  }
  assert.equal(sim.effects.filter((e) => e.effect).length, 3);
});
