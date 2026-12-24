/**
 * Runs the calls of this issue against the simulator of #74, which another
 * session wrote. Until it is on this branch the test is skipped, visibly.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import type { ApiAnswer, Transport } from '../../../../src/cloudflare/changes/planner/index.ts';
import { applyState, planState } from '../../../../src/cloudflare/changes/state-changes/index.ts';
import { ACCOUNT, REFS, StateWorld } from '../../../../src/cloudflare/changes/state-changes/testing.ts';

const at = new URL('../../../../src/cloudflare/verification/simulator/index.ts', import.meta.url);
const skip = existsSync(at) ? false : 'the simulator of #74 is not on this branch';
interface Sim {
  readonly transport: Transport; settle<T>(p: Promise<T>): Promise<T>; readonly effects: readonly { readonly effect: { readonly kind: string } | null }[];
  credentials: { resolve(ref: string): { ref: string; secret: string } | null }; resources(filter: object): readonly { id: string; accountId: string; data: Record<string, unknown> }[];
}

test('creations and an approved deletion are accepted by the simulator of issue 74', { skip }, async () => {
  const w = new StateWorld();
  w.world.policyNow = { ...w.world.policyNow, destructive: true };
  const recoveryRef = w.world.addEvidence('restore-test', REFS.kv);
  for (const [action, ref, value, extra] of [['create', REFS.newDb, { name: 'dev-lab-extra' }, {}], ['create', REFS.newBucket, { name: 'dev-lab-more' }, {}], ['create', REFS.newKv, { title: 'dev-lab-flags' }, {}], ['create', REFS.newQueue, { name: 'dev-lab-mail' }, {}], ['delete', REFS.kv, null, { recoveryRef }]] as const) {
    const plan = await planState(await w.ask(action, ref, value, extra), w.ctx);
    assert.equal((await applyState(plan, w.approve(plan), { requestId: '00000000-0000-4000-8000-000000000001' }, w.ctx)).status, 'ok');
  }
  const { Simulator } = await import(at.href) as { Simulator: new (o: object) => Sim };
  const sim = new Simulator({ seed: 7 });
  const credential = sim.credentials.resolve('aurora-development-develop');
  assert.ok(credential);
  const account = sim.resources({ kind: 'worker', tenant: 'aurora', environment: 'development' })[0]?.accountId;
  assert.ok(account);
  const send = (method: 'GET' | 'POST' | 'DELETE', path: string, body?: object): Promise<ApiAnswer> => sim.settle(sim.transport.send({ operationId: 'conformance', method, path, ...(body ? { body: body as never } : {}) }, { credential, requestId: 'conformance', timeoutMs: 5_000 }));
  const field: Record<string, string> = { 'd1/database': 'uuid', 'r2/buckets': 'name', 'storage/kv/namespaces': 'id', queues: 'queue_id' };
  let kv = '';
  for (const l of w.lab.log.filter((x) => x.method !== 'GET')) {
    const path: string = l.path.replace(ACCOUNT, account);
    if (l.method === 'DELETE') { assert.equal((await send('DELETE', path.replace(/[^/]+$/, kv))).status, 200); continue; }
    const answer: ApiAnswer = await send('POST', path, l.body as object);
    assert.equal(answer.status, 200, `${path}: ${answer.body}`);
    const collection: string = path.replace(`/accounts/${account}/`, '');
    const id: unknown = (JSON.parse(answer.body) as { result: Record<string, unknown> }).result[field[collection] as string];
    assert.equal(typeof id, 'string', collection);
    if (collection === 'storage/kv/namespaces') kv = String(id);
    assert.equal((await send('GET', `${path}/${String(id)}`)).status, 200, 'the identifier of the answer is the one to read by');
  }
  assert.equal(sim.effects.filter((e) => e.effect).length, 5);
});
