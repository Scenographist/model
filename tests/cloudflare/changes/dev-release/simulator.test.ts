/**
 * Runs the adapter's calls against the simulator of #74, which another session
 * wrote. It keeps no bindings or content of a version, so only the calls
 * themselves are compared. Until it is on this branch the test is skipped.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import type { ApiAnswer, Transport } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { ACCOUNT, ReleaseWorld, SCRIPT, TAG } from '../../../../src/cloudflare/changes/dev-release/testing.ts';
import { advance, nextWrite, prepare, type Release } from '../../../../src/cloudflare/changes/dev-release/index.ts';

const at = new URL('../../../../src/cloudflare/verification/simulator/index.ts', import.meta.url);
const skip = existsSync(at) ? false : 'the simulator of #74 is not on this branch';
interface Sim {
  readonly transport: Transport; settle<T>(p: Promise<T>): Promise<T>; readonly effects: readonly { readonly effect: { readonly kind: string } | null }[];
  credentials: { resolve(ref: string): { ref: string; secret: string } | null }; resources(filter: object): readonly { id: string; accountId: string; data: Record<string, unknown> }[];
}

test('the version and deployment calls are accepted by the simulator of issue 74', { skip }, async () => {
  const w = new ReleaseWorld();
  const { ref } = await prepare(w.input(), w.ports);
  for (let i = 0; i < 5; i++) {
    const write = nextWrite(await w.releases.get(ref) as Release);
    const p = write ? await w.approved(write.kind, write.value) : null;
    await advance(ref, p ? { requestId: '00000000-0000-4000-8000-000000000001', projectRef: 'ref_project-synthetic01', actorRef: 'ref_agent-executor01', planRef: p.planRef, grantRef: p.grantRef } : null, w.ports);
  }
  const { Simulator } = await import(at.href) as { Simulator: new (o: object) => Sim };
  const sim = new Simulator({ seed: 7 });
  const credential = sim.credentials.resolve('aurora-development-develop');
  assert.ok(credential);
  const worker = sim.resources({ kind: 'worker', tenant: 'aurora', environment: 'development' })[0];
  assert.ok(worker);
  // The same calls, with the simulator's names in place of the lab's.
  const ids = new Map<string, string>([[ACCOUNT, worker.accountId], [SCRIPT, String(worker.data['name'])], [TAG, worker.id]]);
  const swap = (text: string): string => [...ids].reduce((t, [a, b]) => t.replaceAll(a, b), text);
  let sent = 0;
  for (const l of w.lab.log.filter((x) => x.path.includes('/workers/scripts/'))) {
    if (l.method === 'GET' && /\/versions\/./.test(l.path) && !ids.has(l.path.split('/').at(-1) ?? '')) continue;
    const answer: ApiAnswer = await sim.settle(sim.transport.send({ operationId: l.operationId, method: l.method as 'GET', path: swap(l.path), ...(l.body ? { body: JSON.parse(swap(JSON.stringify(l.body))) } : {}) }, { credential, requestId: 'conformance', timeoutMs: 5_000 }));
    assert.equal(answer.status, 200, `${l.method} ${l.path}: ${answer.body}`);
    const result = (JSON.parse(answer.body) as { result: Record<string, unknown> }).result;
    if (l.method === 'POST' && l.path.endsWith('/versions')) ids.set(w.lab.effects.find((e) => e.what === 'upload')?.id ?? '', String(result['id']));
    if (l.method === 'GET' && l.path.endsWith('/versions')) assert.ok(Array.isArray(result['items']));
    if (l.method === 'GET' && l.path.endsWith('/deployments')) assert.ok(Array.isArray(result['deployments']));
    sent += 1;
  }
  assert.ok(sent > 6);
  assert.deepEqual(sim.effects.map((e) => e.effect?.kind), ['version', 'deployment']);
});
