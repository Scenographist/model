import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Supervisor } from '../../src/orchestration/index.ts';
import type { Answer, Delivery, Lease } from '../../src/orchestration/index.ts';
import { sha256 } from '../../src/policy/index.ts';
import { git } from '../../src/product/git.ts';
import { PRODUCT_REPO, SKIP } from '../admission/helpers.ts';
import { AUDIO, AUDIO_FILE, bench, CAD, GEO, GEO2, GEO_FILE, HUMAN, MINUTE } from './helpers.ts';

type Bench = Awaited<ReturnType<typeof bench>>;
const reason = (a: Answer): string => (a.granted ? 'granted' : a.reason);
const claim = (b: Bench, key: string, id = 'doorway-2', who = GEO, ttl = 10 * MINUTE): Lease => {
  const a = b.supervisor.claim(key, id, who, ttl);
  assert.ok(a.granted, reason(a));
  return a.lease;
};
const patchOf = async (b: Bench, dir: string): Promise<Buffer> => (await b.product.load<{ patchOf(d: string, s: string): { bytes: Buffer } }>('scripts/intelligence/controlled-exec.mjs')).patchOf(dir, b.repo.head).bytes;

describe('leases', { skip: SKIP }, () => {
  it('gives one of two simultaneous claims, for at most an hour', async () => {
    const b = await bench();
    const { key } = b.register();
    const other = new Supervisor(b.options);
    const answers = [b.supervisor.claim(key, 'doorway-2', GEO, MINUTE), other.claim(key, 'doorway-2', GEO2, MINUTE)];
    assert.deepEqual(answers.map(reason), ['granted', 'held']);
    for (const ttl of [60 * MINUTE + 1, 0, 1.5]) assert.equal(reason(b.supervisor.claim(key, 'doorway-1', AUDIO, ttl)), 'ttl');
    assert.equal(reason(b.supervisor.claim(key, 'doorway-1', GEO, MINUTE)), 'wrong-role');
    assert.equal(reason(b.supervisor.claim(key, 'doorway-1', 'stranger', MINUTE)), 'unassigned');
    assert.equal(reason(b.supervisor.claim(key, 'doorway-9', GEO, MINUTE)), 'unknown-subtask');
  });

  it('fences an expired lease when somebody else takes over', async () => {
    const b = await bench();
    const { key } = b.register();
    const old = claim(b, key);
    assert.deepEqual(b.supervisor.fence(old), { granted: true });
    b.clock.advance(10 * MINUTE);
    const next = claim(b, key, 'doorway-2', GEO2);
    assert.equal(next.epoch, old.epoch + 1);
    assert.equal(old.signal.aborted, true);
    for (const a of [b.supervisor.fence(old), b.supervisor.renew(old, MINUTE), b.supervisor.use(old, 'read_repo'), b.supervisor.worktree(old, b.repo.dir)]) assert.equal(reason(a), 'stale-lease');
    b.supervisor.halt(old);
    assert.equal(reason(b.supervisor.fence(next)), 'granted', 'the old holder cannot halt the new one');
    assert.equal(reason(b.supervisor.fence({ ...next, agentId: GEO })), 'stale-lease');
  });

  it('halts on expiry and on a clock that goes back', async () => {
    const b = await bench();
    const { key } = b.register();
    const lease = claim(b, key);
    b.clock.advance(10 * MINUTE);
    assert.equal(reason(b.supervisor.renew(lease, MINUTE)), 'expired');
    assert.equal(lease.signal.aborted, true);

    let now = b.clock.now();
    const back = new Supervisor({ ...b.options, clock: { now: () => now, after: () => () => {} } });
    const a = back.claim(key, 'doorway-2', GEO, 10 * MINUTE);
    assert.ok(a.granted);
    now -= 1;
    assert.equal(reason(back.fence(a.lease)), 'clock');
    assert.equal(a.lease.signal.aborted, true);
  });

  it('halts the writer when the agent, scores, roles or whole system are withdrawn', async () => {
    const act: [string, (b: Bench) => void][] = [
      ['agent-revoked', (b) => new Supervisor(b.options).revoke(GEO)],
      ['emergency-stop', (b) => { b.s.stop = true; }],
      ['emergency-stop', (b) => { b.s.stop = undefined; }],
      ['evaluations-withdrawn', (b) => b.authority.evaluations.clear()],
      ['roles-withdrawn', (b) => b.authority.roles.clear()],
    ];
    for (const [want, withdraw] of act) {
      const b = await bench();
      const { key } = b.register();
      const lease = claim(b, key);
      const tree = b.supervisor.worktree(lease, b.repo.dir);
      assert.ok(tree.granted);
      withdraw(b);
      assert.equal(reason(b.supervisor.use(lease, 'read_repo')), want);
      assert.equal(lease.signal.aborted, true);
      assert.equal(existsSync(tree.dir), false, want);
      assert.equal(reason(b.supervisor.claim(key, 'doorway-2', GEO, MINUTE)), want, 'and it does not come back');
    }
  });

  it('remembers a revoked agent after a restart, and aborts its work at once', async () => {
    const b = await bench();
    const { key } = b.register();
    const lease = claim(b, key);
    b.supervisor.revoke(GEO);
    assert.deepEqual([lease.signal.aborted, lease.signal.reason], [true, 'agent-revoked']);
    const restarted = new Supervisor(b.options);
    assert.equal(reason(restarted.claim(key, 'doorway-2', GEO, MINUTE)), 'agent-revoked');
    assert.equal(reason(restarted.claim(key, 'doorway-2', GEO2, MINUTE)), 'granted');
  });
});

describe('worktrees and tools', { skip: SKIP }, () => {
  it('has one writer in one worktree, and none in the product', async () => {
    const b = await bench();
    const { key } = b.register();
    const lease = claim(b, key);
    const one = b.supervisor.worktree(lease, b.repo.dir);
    assert.ok(one.granted);
    assert.equal(reason(b.supervisor.worktree(lease, b.repo.dir)), 'worktree-held');
    const audio = b.supervisor.worktree(claim(b, key, 'doorway-1', AUDIO), b.repo.dir);
    assert.ok(audio.granted && audio.dir !== one.dir);
    b.supervisor.halt(lease);
    b.supervisor.halt(lease);
    assert.equal(existsSync(one.dir), false);
    const second = claim(b, key, 'doorway-2', GEO2);
    const again = b.supervisor.worktree(second, b.repo.dir);
    assert.ok(again.granted, 'the branch of the halted writer is free again');
    assert.equal(git(b.repo.dir, ['worktree', 'list', '--porcelain']).stdout.toString().split('worktree ').length - 1, 3);
    b.supervisor.halt(second);
    const third = claim(b, key, 'doorway-2', GEO);
    assert.equal(reason(b.supervisor.worktree(third, PRODUCT_REPO!)), 'repository-not-permitted');
    assert.equal(reason(b.supervisor.worktree(third, '/nonexistent')), 'repository-not-permitted');
  });

  it('keeps a branch that has commits on it', async () => {
    const b = await bench();
    const { key } = b.register();
    const lease = claim(b, key);
    assert.ok(b.supervisor.worktree(lease, b.repo.dir).granted);
    const { branch } = b.plan.subtasks[1]!;
    const env = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((r) => [[`GIT_${r}_NAME`, 'x'], [`GIT_${r}_EMAIL`, 'x@example.invalid']]));
    const commit = git(b.repo.dir, ['commit-tree', `${b.repo.head}^{tree}`, '-p', b.repo.head], { input: 'work', env }).stdout.toString().trim();
    git(b.repo.dir, ['update-ref', `refs/heads/${branch}`, commit]);
    b.supervisor.halt(lease);
    assert.equal(git(b.repo.dir, ['rev-parse', `refs/heads/${branch}`]).stdout.toString().trim(), commit);
    assert.equal(reason(b.supervisor.worktree(claim(b, key), b.repo.dir)), 'worktree-refused');
  });

  it('allows a tool only inside its list, commands, paths and budget', async () => {
    const b = await bench();
    const { key } = b.register();
    const lease = claim(b, key);
    const use = (...a: Parameters<Supervisor['use']> extends [unknown, ...infer R] ? R : never) => reason(b.supervisor.use(lease, ...a));
    assert.equal(use('search_repo'), 'tool-not-permitted', 'not in the subtask');
    assert.equal(use('merge' as never), 'tool-not-permitted');
    assert.equal(use('run_tests', { command: 'npm run test:client; true' }), 'command-not-permitted');
    assert.equal(use('run_tests', { command: 'npm run test:client' }), 'granted');
    for (const paths of [[], [AUDIO_FILE], [GEO_FILE, 'shared/world.ts']]) assert.equal(use('propose_patch', { paths }), 'path-not-owned');
    assert.equal(use('propose_patch', { paths: [GEO_FILE] }), 'granted');
    assert.equal(use('read_repo', { outputTokens: -1 }), 'invalid-use');
    assert.equal(use('read_repo', { outputTokens: b.budget.maxOutputTokens + 1 }), 'budget-spent');
    for (let i = 2; i < b.budget.maxToolCalls; i++) assert.equal(use('read_repo'), 'granted');
    assert.equal(use('read_repo'), 'budget-spent');
    b.supervisor.halt(lease);
    const next = claim(b, key, 'doorway-2', GEO2);
    assert.equal(reason(b.supervisor.use(next, 'read_repo')), 'budget-spent', 'a takeover does not refill it');
  });

  it('counts the time since work began', async () => {
    const b = await bench();
    const { key } = b.register();
    const lease = claim(b, key, 'doorway-2', GEO, 60 * MINUTE);
    b.clock.advance(b.budget.maxWallMs + 1);
    assert.equal(reason(b.supervisor.use(lease, 'read_repo')), 'budget-spent');
  });
});

describe('hand-in', { skip: SKIP }, () => {
  const ready = async () => {
    const b = await bench();
    const plan = { ...b.plan, subtasks: b.plan.subtasks.map((s) => (s.id === 'doorway-1' ? { ...s, dependsOn: ['doorway-2'] } : s)) };
    const { key } = b.register({ plan });
    const lease = claim(b, key);
    const tree = b.supervisor.worktree(lease, b.repo.dir);
    assert.ok(tree.granted);
    writeFileSync(join(tree.dir, GEO_FILE), 'export const metre = 1000;\n');
    const patch = await patchOf(b, tree.dir);
    const delivery: Delivery = {
      repository: b.repo.dir, patch, author: GEO, leaseEpoch: lease.epoch, branch: plan.subtasks[1]!.branch, headSha: 'e'.repeat(40),
      reviews: [b.review('cad', CAD, GEO, patch, 'doorway-2')], challenges: [b.challenge('physics', 'agent-physics-1', patch)],
    };
    const hand = (over: Partial<Delivery> = {}, digest = sha256(patch)) => {
      b.s.deliveries.set('doorway-2', { ...delivery, ...over });
      return b.supervisor.complete(lease, digest, delivery.headSha);
    };
    return { b, key, lease, tree, patch, delivery, hand };
  };

  it('needs an independent review and challenge of exactly these bytes', async () => {
    const { b, key, lease, tree, patch, hand } = await ready();
    assert.equal(reason(b.supervisor.claim(key, 'doorway-1', AUDIO, MINUTE)), 'waiting');
    const r = b.review('cad', CAD, GEO, patch, 'doorway-2');
    const c = b.challenge('physics', 'agent-physics-1', patch);
    const bad: Partial<Delivery>[] = [
      { reviews: [] }, { challenges: [] }, { reviews: [{ ...r, reviewerIdentity: GEO }] }, { reviews: [{ ...r, reviewerRole: 'geometry', reviewerIdentity: GEO2 }] },
      { reviews: [{ ...r, reviewerIdentity: 'agent-physics-1' }] }, { reviews: [{ ...r, reviewerIdentity: 'invented' }] }, { reviews: [{ ...r, verdict: 'reject' }] },
      { reviews: [r, { ...r, verdict: 'reject' }] }, { reviews: [{ ...r, baseSha: 'f'.repeat(40) }] }, { reviews: [{ ...r, patchDigest: 'f'.repeat(64) }] },
      { challenges: [{ ...c, reproduced: true }] }, { challenges: [{ ...c, challengerIdentity: GEO }] },
      { author: GEO2 }, { leaseEpoch: 9 }, { branch: 'agent/doorway/other' }, { headSha: 'd'.repeat(40) },
      { patch: Buffer.from(patch.toString().replaceAll(GEO_FILE, 'shared/world.ts')) }, { patch: Buffer.concat([patch, Buffer.from([0xff])]) },
    ];
    for (const [i, over] of bad.entries()) assert.equal(hand(over).accepted, false, `case ${i}`);
    assert.equal(hand({}, 'a'.repeat(64)).accepted, false);
    assert.deepEqual(hand(), { accepted: true, reasons: [] });
    assert.deepEqual([lease.signal.aborted, existsSync(tree.dir)], [true, false]);
    assert.equal(reason(b.supervisor.claim(key, 'doorway-2', GEO, MINUTE)), 'completed');
    assert.equal(reason(b.supervisor.claim(key, 'doorway-1', AUDIO, MINUTE)), 'granted');
  });

  it('does not count a reviewer who was revoked', async () => {
    const { b, hand } = await ready();
    b.supervisor.revoke(CAD);
    assert.equal(hand().accepted, false);
  });

  it('reopens a subtask and everything after it, under a new epoch', async () => {
    const { b, key, hand } = await ready();
    assert.equal(hand().accepted, true);
    const audio = claim(b, key, 'doorway-1', AUDIO);
    assert.deepEqual(b.supervisor.invalidate(key, 'doorway-2'), ['doorway-2', 'doorway-1']);
    assert.equal(audio.signal.aborted, true);
    assert.equal(reason(b.supervisor.claim(key, 'doorway-1', AUDIO, MINUTE)), 'waiting');
    assert.equal(claim(b, key).epoch, 2);
  });

  it('starts a changed plan as a new run', async () => {
    const { b, key, lease } = await ready();
    const plan = { ...b.plan, subtasks: [b.plan.subtasks[1]!] };
    assert.throws(() => b.register({ plan }, sha256('run-2')), { code: 'registration-refused' });
    assert.equal(b.supervisor.retire(key), true);
    assert.equal(lease.signal.aborted, true);
    assert.throws(() => b.register({ plan }), { code: 'registration-refused' }, 'a run ID is used once');
    const next = b.register({ plan }, sha256('run-2'));
    assert.equal(reason(b.supervisor.fence(lease)), 'stale-lease');
    assert.ok(claim(b, next.key));
  });
});

describe('state and authority', { skip: SKIP }, () => {
  it('stops on a missing or damaged record', async () => {
    const b = await bench();
    const { key } = b.register();
    const file = join(b.root, 'supervisor.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"revoked":[]', '"revoked":["x"]'));
    assert.throws(() => b.supervisor.claim(key, 'doorway-2', GEO, MINUTE), { code: 'invalid-supervisor-state' });
    assert.equal(existsSync(join(b.root, 'supervisor.lock')), false);
    assert.throws(() => b.supervisor.create());
  });

  it('takes approvals from named people, once', async () => {
    const b = await bench();
    assert.throws(() => b.supervisor.register({ ...b.input(), scope: b.scope, humans: [GEO] }), { code: 'invalid-humans' });
    assert.throws(() => b.supervisor.register({ ...b.input(), scope: b.scope, humans: [] }), { code: 'invalid-humans' });
    const { key, qualification } = b.register();
    const lease = claim(b, key);
    const request = { ...b.scope, agentId: GEO, action: 'open_pr', subtaskId: 'doorway-2', target: b.plan.subtasks[1]!.branch, planDigest: qualification.planDigest, leaseEpoch: lease.epoch, payloadDigest: sha256('body'), draft: true };
    const approval = { schema: b.api.APPROVAL_SCHEMA, approver: HUMAN, requestDigest: b.api.requestDigest(request), expiresAt: b.clock.now() + MINUTE };
    const ask = (r = request) => b.supervisor.external(lease, r, [approval]).reason;
    assert.equal(ask(), 'untrusted-approval');
    b.s.approved.add(b.api.digest(approval));
    assert.equal(ask({ ...request, action: 'merge' }), 'never-delegated');
    assert.equal(ask({ ...request, payloadDigest: sha256('other') }), 'no-approval');
    assert.equal(ask(), 'approved');
    assert.equal(ask(), 'approval-used');
    assert.equal(new Supervisor(b.options).external(lease, request, [approval]).reason, 'stale-lease');
  });
});
