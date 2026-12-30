import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseMeasuredPath, dispatchReadOnly, MAX_BATCH_BYTES, measuredApproval, passesTransferGate, type DispatchOptions, type ReadOnlyQuery } from '../../src/native/buffer-dispatch.ts';

const question = (input: number, patch: Partial<ReadOnlyQuery<number>> = {}): ReadOnlyQuery<number> => ({
  scope: { accountId: 'owner', projectId: 'one', purpose: 'layout', scene: { sceneId: 'scene', baseRevision: 4, snapshotSha256: 'a'.repeat(64) } },
  epoch: 4, capability: 'boxes.ask', geometrySha256: 'b'.repeat(64), geometryBytes: 500, questionBytes: 24,
  deadlineMs: 200, input, ...patch,
});
function fixture() {
  const calls: { path: string; items: number[]; deadline: number }[] = [];
  const options: DispatchOptions<number, number> = {
    now: () => 100, authorize: () => 4,
    execute: async (path, queries, deadline) => {
      const items = queries.map((q) => q.input);
      calls.push({ path, items, deadline });
      return items.map((n) => n * 2);
    },
  };
  return { calls, options };
}

test('direct transfer is the default and an approved group retains order with its earliest deadline', async () => {
  const { calls, options } = fixture(), qs = [question(3), question(1, { deadlineMs: 150 })];
  const expected = [{ status: 'fulfilled', value: 6 }, { status: 'fulfilled', value: 2 }];
  assert.deepEqual(await dispatchReadOnly(qs, options), expected);
  assert.deepEqual(await dispatchReadOnly(qs, { ...options, approved: () => 'batch' }), expected);
  assert.deepEqual(calls, [
    { path: 'direct', items: [3], deadline: 200 }, { path: 'direct', items: [1], deadline: 150 },
    { path: 'batch', items: [3, 1], deadline: 150 },
  ]);
});

test('authorization scope, revision, capability and content separate groups', async () => {
  const same = question(1), scoped = same.scope;
  const variants = [
    { scope: { ...scoped, projectId: 'two' } },
    { scope: { ...scoped, accountId: 'two' } },
    { scope: { ...scoped, purpose: 'evidence' } },
    { scope: { ...scoped, scene: { ...scoped.scene, baseRevision: 9 } } },
    { scope: { ...scoped, scene: { ...scoped.scene, snapshotSha256: 'd'.repeat(64) } } },
    { geometrySha256: 'c'.repeat(64) }, { capability: 'scene.ask' as const }, { epoch: 5 },
    { questionBytes: MAX_BATCH_BYTES },
  ];
  for (const variant of variants) {
    const { calls, options } = fixture();
    await dispatchReadOnly([same, question(2, variant)], { ...options, authorize: (q) => q.epoch, approved: () => 'held' });
    assert.deepEqual(calls.map((c) => c.path), ['direct', 'direct']);
  }
});

test('cancellation and withdrawal are checked per item before publication', async () => {
  const { options } = fixture(), stop = new AbortController();
  let current = 4;
  const ask = dispatchReadOnly([question(1, { signal: stop.signal }), question(2), question(3)], {
    ...options, approved: () => 'batch', authorize: (q) => q.input === 2 ? current : 4,
    execute: async (_path, qs) => {
      assert.deepEqual(qs.map((q) => q.input), [1, 2, 3]);
      stop.abort(new Error('cancelled'));
      current++;
      return [2, 4, 6];
    },
  });
  const result = await ask;
  assert.equal((result[0] as PromiseRejectedResult).reason.message, 'cancelled');
  assert.equal((result[1] as PromiseRejectedResult).reason.code, 'NOT_AUTHORIZED');
  assert.deepEqual(result[2], { status: 'fulfilled', value: 6 });
});

test('a lost worker or wrong witness count publishes nothing and rejects invalid input before execution', async () => {
  const { calls, options } = fixture();
  for (const execute of [async () => { throw new Error('worker ended'); }, async () => [1]]) {
    const result = await dispatchReadOnly([question(1), question(2)], { ...options, approved: () => 'held', execute });
    assert.deepEqual(result.map((r) => r.status), ['rejected', 'rejected']);
  }
  const expired = await dispatchReadOnly([question(1, { deadlineMs: 99 }), question(2, { geometrySha256: 'invalid' })], options);
  assert.deepEqual(expired.map((r) => (r as PromiseRejectedResult).reason.code), ['DEADLINE_EXCEEDED', 'MALFORMED_INPUT']);
  assert.deepEqual(calls, []);
});

test('a reviewed table requires the exact workload, size, capability and group length for every item', async () => {
  const { calls, options } = fixture();
  const table = [{ workload: 'overlap', size: 10_000, capability: 'boxes.ask' as const, count: 2, path: 'batch' as const }];
  const approved = measuredApproval<number>(table, (q) => ({ workload: q.input > 0 ? 'overlap' : 'closest', size: q.geometryBytes * 20 }));
  await dispatchReadOnly([question(1), question(2)], { ...options, approved });
  await dispatchReadOnly([question(1), question(-2)], { ...options, approved });
  await dispatchReadOnly([question(1), question(2), question(3)], { ...options, approved });
  assert.deepEqual(calls.map((r) => r.path), ['batch', 'direct', 'direct', 'direct', 'direct', 'direct']);
  assert.equal(approved(question(1, { geometryBytes: 501 }), 2), undefined);
  assert.equal(approved(question(1, { capability: 'scene.ask' }), 2), undefined);
});

test('submission pins the binding and only batchable operations can share a request', async () => {
  const { calls, options } = fixture(), scope = { ...question(0).scope };
  const expected = await dispatchReadOnly([question(2, { scope, capability: 'mesh.topology' })], {
    ...options,
    approved: () => 'batch',
    execute: async (path, qs, deadline) => {
      scope.projectId = 'changed-after-submission';
      assert.equal(qs[0]!.scope.projectId, 'one');
      return options.execute(path, qs, deadline);
    },
  });
  assert.deepEqual(expected, [{ status: 'fulfilled', value: 4 }]);
  assert.equal(calls[0]?.path, 'direct');
});

test('the frozen adoption thresholds reject unknown tails, stale answers and small gains', () => {
  const limits = { singleP95Ratio: 1.05, minExecutionSavings: 0.05, wrongAnswers: 0 };
  const measure = { count: 10, p95: 25, directP95: 30, directMedianMs: 21, pairedMedianRatio: 0.90, wrongAnswers: 0 };
  assert.ok(passesTransferGate(measure, limits));
  assert.ok(!passesTransferGate({ ...measure, pairedMedianRatio: 0.96 }, limits));
  assert.ok(!passesTransferGate({ ...measure, p95: null }, limits));
  assert.ok(!passesTransferGate({ ...measure, directP95: Infinity }, limits));
  assert.ok(!passesTransferGate({ ...measure, wrongAnswers: 1 }, limits));
  assert.ok(!passesTransferGate({ ...measure, count: 1, p95: 32 }, limits));
});

test('the development table picks the fastest qualified path and the verification seed can veto it', () => {
  const limits = { singleP95Ratio: 1.05, minExecutionSavings: 0.05, wrongAnswers: 0 };
  const measure = { count: 10, p95: 25, directP95: 30, directMedianMs: 21, pairedMedianRatio: 0.90, wrongAnswers: 0 };
  const held = { ...measure, path: 'held' as const, medianMs: 20 };
  const batch = { ...measure, path: 'batch' as const, medianMs: 15 };
  assert.equal(chooseMeasuredPath([held, batch], [held, batch], 10, limits), 'batch');
  assert.equal(chooseMeasuredPath([held, batch], [held, { ...batch, wrongAnswers: 1 }], 10, limits), 'direct');
  assert.equal(chooseMeasuredPath([held, batch], [held], 10, limits), 'direct');
  assert.equal(chooseMeasuredPath([{ ...batch, count: 1 }], [{ ...batch, count: 1 }], 1, limits), 'direct');
  assert.equal(chooseMeasuredPath([{ ...held, medianMs: 22 }], [held], 10, limits), 'direct');
});
