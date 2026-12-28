import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextWrite, type Release } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { openReleases } from './releases.ts';

test('a development release goes through under policy: one upload, one traffic change, two approvals', async () => {
  const { w, h, finish, begin } = await openReleases(), s = h.session(), { ref } = await begin(s);
  const r = await finish(h, s, ref);
  assert.deepEqual([r.status, r.phase, w.lab.count('upload'), w.lab.count('traffic'), w.lab.writes], ['done', 'healthy', 1, 1, 2]);
  assert.deepEqual(h.events().filter((e) => e.startsWith('succeeded')).length, 2);
  assert.deepEqual([...new Set(h.wire.lent)].sort(), ['read read', 'write development']);
  assert.equal(w.world.ledger.entries.size, 0, 'the stand-in ledger was not used');
});

test('twenty releases with every kind of lost answer change traffic at most once each', async () => {
  const faults = [null, 'timeout-before', 'timeout-after', 'late', 'delayed', 'garbage-after', { status: 429 }, { status: 502 }] as const;
  const runs = Array.from({ length: 20 }, (_, i) => ({ fault: faults[i % faults.length]!, on: i % 2 ? 'traffic' as const : 'upload' as const }));
  await Promise.all(runs.map(async ({ fault, on }, i) => {
    const { w, h, docsOf, step, begin } = await openReleases(), s = h.session(), { ref } = await begin(s);
    if (fault) w.lab.faults.push({ on, fault, delayMs: 60_000 });
    for (let k = 0; k < 25 && !['done', 'failed', 'held'].includes((await docsOf(h).releases.get(ref) as Release).status); k++) {
      const r = await step(h, s, ref).catch((e: { code?: string }) => { assert.ok(e.code, String(e)); return null; });
      if (r?.status !== 'ok') w.clock.advance(30_000);
    }
    assert.ok(w.lab.count('traffic') <= 1 && w.lab.count('upload') <= 1, `${i} ${JSON.stringify(fault)} ${on}`);
    const sent = h.ledger.records.filter((x) => x.event === 'started').length;
    assert.ok(w.lab.writes <= sent, 'every request has its own line in the ledger');
  }));
});

test('a new process finds the release where the old one left it, and does not send again', async () => {
  const { w, h, docsOf, restart, step, finish, begin } = await openReleases(), s = h.session(), { ref } = await begin(s);
  while (!nextWrite(await docsOf(h).releases.get(ref) as Release)) await step(h, s, ref);
  w.lab.faults.push({ on: 'upload', fault: 'late', delayMs: 60_000 });
  assert.equal((await step(h, s, ref)).status, 'pending');
  w.clock.advance(120_000);
  const next = await restart(), r = await finish(next, next.session(), ref);
  assert.deepEqual([r.status, w.lab.count('upload'), w.lab.count('traffic'), w.lab.writes], ['done', 1, 1, 2]);
});
