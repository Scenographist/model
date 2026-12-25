/**
 * Runs the calls of this issue against the simulator of #74, which another
 * session wrote. Until it is on this branch the test is skipped, visibly.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import type { Action, ApiRequest, Transport, Value } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyState, planState, type StateEntry } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { ACCOUNT, consumerValue, REFS, StateWorld } from '../../../../src/cloudflare/changes/state-changes/testing.ts';

const at = new URL('../../../../src/cloudflare/verification/simulator/index.ts', import.meta.url);
const skip = existsSync(at) ? false : 'the simulator of #74 is not on this branch';
interface Sim {
  readonly transport: Transport; settle<T>(p: Promise<T>): Promise<T>; readonly effects: readonly { readonly effect: { readonly kind: string } | null }[];
  credentials: { resolve(ref: string): { ref: string; secret: string } | null }; resources(filter: object): readonly { id: string; accountId: string; data: Record<string, unknown> }[];
}

test('every call of this issue is accepted by the simulator of issue 74', { skip }, async () => {
  const w = new StateWorld();
  w.world.policyNow = { ...w.world.policyNow, destructive: true };
  const recoveryRef = w.world.addEvidence('restore-test', REFS.newKv);
  const settings = { deliveryDelaySeconds: 30, messageRetentionSeconds: 345_600 };
  const consumer = consumerValue({ queueRef: REFS.newQueue, deadLetterQueueRef: REFS.newDead });
  const steps: readonly [Action, string, Value | null][] = [
    ['create', REFS.newDb, { name: 'dev-lab-extra' }], ['create', REFS.newBucket, { name: 'dev-lab-more' }], ['create', REFS.newKv, { title: 'dev-lab-flags' }], ['create', REFS.newQueue, { name: 'dev-lab-mail' }], ['create', REFS.newDead, { name: 'dev-lab-mail-dead' }], ['create', REFS.newConsumer, consumer],
    ['configure', REFS.newDb, { name: 'dev-lab-extra', readReplication: 'auto' }], ['configure', REFS.newQueue, { name: 'dev-lab-mail', ...settings }], ['configure', REFS.newConsumer, { ...consumer, maxRetries: 5 }], ['delete', REFS.newKv, null],
  ];
  w.entries.set(REFS.newKv, { ...w.entries.get(REFS.newKv) as StateEntry, disposable: true });
  for (const [action, ref, value] of steps) {
    const plan = await planState(await w.ask(action, ref, value, action === 'delete' ? { recoveryRef } : {}), w.ctx);
    assert.equal((await applyState(plan, w.approve(plan), { requestId: '00000000-0000-4000-8000-000000000001' }, w.ctx)).status, 'ok', `${action} ${ref}`);
  }
  const { Simulator } = await import(at.href) as { Simulator: new (o: object) => Sim };
  const sim = new Simulator({ seed: 7 });
  const credential = sim.credentials.resolve('aurora-development-develop');
  const worker = sim.resources({ kind: 'worker', tenant: 'aurora', environment: 'development' })[0];
  assert.ok(credential && worker);
  // The same calls, with the identifiers that the other simulator gives.
  const ids = new Map([[ACCOUNT, worker.accountId], ['dev-lab', String(worker.data['name'])]]);
  const send = async (method: ApiRequest['method'], path: string, body?: object): Promise<Record<string, unknown>> => {
    const answer = await sim.settle(sim.transport.send({ operationId: 'conformance', method, path, ...(body ? { body: body as never } : {}) }, { credential, requestId: 'conformance', timeoutMs: 5_000 }));
    assert.equal(answer.status, 200, `${method} ${path}: ${answer.body}`);
    return ((JSON.parse(answer.body) as { result: Record<string, unknown> | null }).result ?? {});
  };
  const mine = [REFS.newDb, REFS.newBucket, REFS.newKv, REFS.newQueue, REFS.newDead, REFS.newConsumer].map((r) => w.ids.get(r)?.id ?? '');
  for (const l of w.lab.log.filter((x) => x.method !== 'GET')) {
    const path = l.path.split('/').map((s) => ids.get(s) ?? s).join('/');
    const body = l.body && 'script_name' in l.body ? { ...l.body, script_name: worker.data['name'] } : l.body;
    const result = await send(l.method as ApiRequest['method'], path, body ?? undefined);
    if (l.method !== 'POST') continue;
    const id = result[path.endsWith('/consumers') ? 'consumer_id' : ({ database: 'uuid', buckets: 'name', namespaces: 'id', queues: 'queue_id' } as Record<string, string>)[path.split('/').at(-1) ?? ''] ?? ''];
    assert.equal(typeof id, 'string', path);
    ids.set(mine.shift() ?? '', String(id));
    if (!path.endsWith('/consumers')) await send('GET', `${path}/${String(id)}`);
  }
  assert.equal(sim.effects.filter((e) => e.effect).length, steps.length);
});
