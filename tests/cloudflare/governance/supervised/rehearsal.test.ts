// The whole way of #107 on the real policy engine and ledger, once for each thing that can go
// wrong: evidence, cause, proposal, issue, approval, change, proof. GitHub and the provider are invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordProblems, type RepairRecord } from '../../../../src/cloudflare/governance/supervised/index.ts';
import { requestId } from '../../changes/hosted/support.ts';
import { incident } from './incident.ts';

type World = Awaited<ReturnType<typeof incident>>;
interface Path {
  readonly name: string; readonly setup?: Parameters<typeof incident>[0];
  /** From the published proposal to the end. Says how the run was answered. */
  readonly go: (x: World, id: string) => Promise<string>;
  readonly incident: RepairRecord['incident']; readonly change: RepairRecord['change']; readonly writes: number; readonly people: number; readonly answer: string;
}
const run = async (x: World, id: string, grant: string): Promise<string> => { const r = await x.work.run(x.s, id, grant, requestId(1)); return `${r.status} ${r.code}`; };
const refusal = (work: Promise<unknown>): Promise<string> => work.then(() => 'no refusal', (e: { code?: string }) => `refused ${e.code}`);

const PATHS: readonly Path[] = [
  { name: 'everything goes well', go: async (x, id) => { const a = await run(x, id, await x.signed(id)); await x.good(9, 8, 7); return a; }, incident: 'resolved', change: 'applied', writes: 1, people: 1, answer: 'ok APPLIED' },
  // The cause still follows from the change and the values, with less confidence. The issue says what was missing.
  { name: 'no logs as evidence', setup: { missing: ['logs'] }, go: async (x, id) => { const a = await run(x, id, await x.signed(id)); await x.good(9, 8, 7); return a; }, incident: 'resolved', change: 'applied', writes: 1, people: 1, answer: 'ok APPLIED' },
  { name: 'two values after the repair, where three are needed', go: async (x, id) => { const a = await run(x, id, await x.signed(id)); await x.good(9, 8); return a; }, incident: 'unresolved', change: 'applied', writes: 1, people: 1, answer: 'ok APPLIED' },
  { name: 'the metrics are gone after the repair', go: async (x, id) => { const a = await run(x, id, await x.signed(id)); await x.good(9, 8, 7); x.silence(); return a; }, incident: 'unresolved', change: 'applied', writes: 1, people: 1, answer: 'ok APPLIED' },
  { name: 'nobody approved', go: async (x, id) => { await x.work.prepare(x.s, id); return run(x, id, 'grant_none'); }, incident: 'published', change: 'none', writes: 0, people: 0, answer: 'denied APPROVAL_REQUIRED' },
  { name: 'the state changed after the approval', go: async (x, id) => { const grant = await x.signed(id); Object.assign(x.settings(), { delivery_delay: 7 }); return run(x, id, grant); }, incident: 'published', change: 'none', writes: 0, people: 0, answer: 'denied STATE_CHANGED' },
  { name: 'the session was revoked after the approval', go: async (x, id) => { const grant = await x.signed(id); x.h.p.t.authority.revokeSession(x.s); return refusal(run(x, id, grant)); }, incident: 'published', change: 'none', writes: 0, people: 0, answer: 'refused SESSION_STALE' },
  { name: 'the approver was revoked after the approval', go: async (x, id) => { const grant = await x.signed(id); x.h.p.t.authority.revokeSubject('person:owner'); return refusal(run(x, id, grant)); }, incident: 'published', change: 'none', writes: 0, people: 0, answer: 'refused SESSION_STALE' },
  { name: 'a session of another project', go: async (x, id) => { const grant = await x.signed(id); return refusal(x.work.run({ ...x.s, project: 'beta-stage' } as never, id, grant, requestId(1))); }, incident: 'published', change: 'none', writes: 0, people: 0, answer: 'refused SESSION_STALE' },
  {
    // One of two settings arrived and the answer was lost. That is neither the old state nor the new one.
    name: 'only a part of the change arrived', go: async (x, id) => {
      const grant = await x.signed(id);
      x.w.lab.faults.push({ fault: 'timeout-before' });
      const a = await run(x, id, grant); Object.assign(x.settings(), { delivery_delay: 0, message_retention_period: 60 });
      await x.good(9, 8, 7);
      return a;
    }, incident: 'published', change: 'unknown', writes: 1, people: 1, answer: 'unknown NO_ACK',
  },
];

for (const p of PATHS) test(`rehearsal: ${p.name}`, async () => {
  const x = await incident(p.setup), { incident: i, plan, packet } = await x.reported(), missing = p.setup?.missing ?? [];
  // The same evidence leads to the same proposal, and the issue holds the way back to it.
  assert.deepEqual([i.hypotheses[0]!.cause, i.missing, plan!.action, plan!.needs], ['configuration-change', missing, 'restore-configuration', 'person']);
  assert.equal(i.hypotheses[0]!.confidence, missing.length ? 'medium' : 'high');
  const answer = await p.go(x, i.id), r = await x.work.verify(x.h.session(), i.id);
  assert.deepEqual([answer, r.incident, r.change, x.w.lab.writes, r.approvers.length], [p.answer, p.incident, p.change, p.writes, p.people]);
  assert.deepEqual([r.issue, r.packetDigest, r.evidenceDigest, r.evidence, recordProblems(r, x.h.ledger)], [1, packet!.digest, i.evidenceDigest, 'simulated', []]);
  assert.deepEqual(x.github.items.map((g) => g.kind), ['issue', 'pull']);
  for (const g of x.github.items) { assert.ok(g.body.includes(plan!.ref)); assert.equal(/Not available: `logs`/.test(g.body), g.kind === 'issue' && missing.length > 0); }
  assert.equal(r.auditId === null, p.change === 'none');
});

test('rehearsal: without metrics or without the list of changes a person decides, and nothing can be prepared', async () => {
  for (const source of ['metrics', 'changes'] as const) {
    const x = await incident({ missing: [source] }), { incident: i, plan, packet } = await x.reported();
    assert.deepEqual([i.missing, plan!.action, plan!.escalation!.to, packet!.draftPr], [[source], 'none', 'service-owner', null], source);
    assert.deepEqual(x.github.items.map((g) => [g.kind, g.body.includes(`Not available: \`${source}\``)]), [['issue', true]]);
    assert.equal(await refusal(x.work.prepare(x.s, i.id)), 'refused PERSON_ONLY');
    const r = await x.work.verify(x.s, i.id);
    assert.deepEqual([r.incident, r.change, r.approvers, x.w.lab.writes, recordProblems(r, x.h.ledger)], ['published', 'none', [], 0, []]);
  }
});
