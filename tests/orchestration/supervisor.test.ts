import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Supervisor } from '../../src/orchestration/index.ts';
import type { Answer, Delivery, Lease } from '../../src/orchestration/index.ts';
import { recordDigest, sha256 } from '../../src/policy/index.ts';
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
const WHO = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((r) => [[`GIT_${r}_NAME`, 'x'], [`GIT_${r}_EMAIL`, 'x@example.invalid']]));
/** The files of a worktree as one commit on the base, held by its branch. */
const commitOf = (b: Bench, dir: string, parent = b.repo.head): string => {
  git(dir, ['add', '-A']);
  const tree = git(dir, ['write-tree']).stdout.toString().trim();
  const sha = git(dir, ['commit-tree', tree, '-p', parent], { input: 'work', env: WHO }).stdout.toString().trim();
  git(dir, ['update-ref', 'HEAD', sha]);
  return sha;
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

  it('gives one of two claims from two processes', async () => {
    const b = await bench();
    const { key } = b.register();
    const child = fileURLToPath(new URL('./claim-child.ts', import.meta.url));
    const start = [GEO, GEO2].map((agent) => {
      const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', child, b.root, key, agent], { stdio: ['pipe', 'pipe', 'inherit'] });
      let out = '';
      const ready = new Promise<void>((r) => p.stdout.on('data', (d: Buffer) => { out += d; if (out.startsWith('ready')) r(); }));
      return { p, ready, done: new Promise<string>((r) => p.on('close', () => r(out.trim().split('\n')[1] ?? ''))) };
    });
    await Promise.all(start.map((x) => x.ready));
    for (const x of start) x.p.stdin.write('go');
    assert.deepEqual((await Promise.all(start.map((x) => x.done))).sort(), ['granted', 'held']);
  });

  it('does not let a stale supervisor touch the new holder', async () => {
    for (const act of ['fence', 'halt', 'revoke', 'sweep'] as const) {
      const b = await bench();
      const { key } = b.register();
      const old = claim(b, key);
      assert.ok(b.supervisor.worktree(old, b.repo.dir).granted);
      b.clock.advance(10 * MINUTE);
      const other = new Supervisor(b.options);
      const next = other.claim(key, 'doorway-2', GEO2, 10 * MINUTE);
      assert.ok(next.granted);
      const tree = other.worktree(next.lease, b.repo.dir);
      assert.ok(tree.granted);
      writeFileSync(join(tree.dir, GEO_FILE), 'work in progress');
      if (act === 'revoke') b.supervisor.revoke(GEO);
      else if (act === 'sweep') assert.deepEqual(b.supervisor.sweep().map((x) => x.lease), [old]);
      else b.supervisor[act](old);
      assert.equal(readFileSync(join(tree.dir, GEO_FILE), 'utf8'), 'work in progress', act);
      assert.equal(reason(other.fence(next.lease)), 'granted');
    }
  });

  it('keeps a lease of a closed run out of the next one', async () => {
    const b = await bench();
    const first = b.register();
    const other = new Supervisor(b.options);
    const [mine, theirs] = [claim(b, first.key), other.claim(first.key, 'doorway-1', AUDIO, 10 * MINUTE)];
    assert.ok(theirs.granted);
    b.supervisor.retire(first.key);
    const { key } = b.register({}, sha256('run-2'));
    assert.equal(key, first.key);
    const next = claim(b, key);
    assert.equal(next.epoch, mine.epoch, 'epochs start again');
    assert.equal(reason(b.supervisor.fence(mine)), 'stale-lease');
    assert.equal(reason(b.supervisor.use(mine, 'read_repo')), 'stale-lease');
    const audio = claim(b, key, 'doorway-1', AUDIO);
    const tree = b.supervisor.worktree(audio, b.repo.dir);
    assert.ok(tree.granted);
    assert.equal(reason(other.fence(theirs.lease)), 'stale-lease', 'the same agent, key and epoch in another run');
    assert.equal(theirs.lease.signal.aborted, true);
    assert.equal(existsSync(tree.dir), true);
    assert.equal(reason(b.supervisor.fence(audio)), 'granted');
  });

  it('reaches the work even when its record cannot be read', async () => {
    const under = async (act: (b: Bench, lease: Lease) => void): Promise<[string, boolean]> => {
      const b = await bench();
      const lease = claim(b, b.register().key);
      act(b, lease);
      const [found] = b.supervisor.sweep();
      return [found?.reason ?? 'nothing', lease.signal.aborted];
    };
    const lock = (b: Bench): void => mkdirSync(join(b.root, 'supervisor.lock'));
    assert.deepEqual(await under((b) => { lock(b); b.s.stop = true; }), ['emergency-stop', true]);
    assert.deepEqual(await under((b) => { lock(b); b.clock.advance(10 * MINUTE); }), ['expired', true]);
    assert.deepEqual(await under((b) => writeFileSync(join(b.root, 'supervisor.json'), '{')), ['invalid-supervisor-state', true]);
    assert.deepEqual(await under((b) => { b.clock.advance(5 * MINUTE); }), ['nothing', false]);
  });

  it('counts a renewal as the new end of the lease', async () => {
    const b = await bench();
    const lease = claim(b, b.register().key);
    b.clock.advance(9 * MINUTE);
    assert.ok(b.supervisor.renew(lease, 5 * MINUTE).granted);
    b.clock.advance(2 * MINUTE);
    assert.deepEqual(b.supervisor.sweep(), []);
    assert.equal(reason(b.supervisor.fence(lease)), 'granted');
  });

  it('keeps a revocation even when a worktree cannot be removed', async () => {
    const b = await bench();
    const { key } = b.register();
    const lease = claim(b, key);
    assert.ok(b.supervisor.worktree(lease, b.repo.dir).granted);
    // A record that names some other directory: never deleted, and no reason to forget the revocation.
    const file = join(b.root, 'supervisor.json');
    const doc = JSON.parse(readFileSync(file, 'utf8')) as { state: { worktrees: Record<string, { dir: string }> }; digest: string };
    Object.values(doc.state.worktrees)[0]!.dir = b.repo.dir;
    doc.digest = recordDigest(doc.state);
    writeFileSync(file, JSON.stringify(doc));
    assert.throws(() => new Supervisor(b.options).revoke(GEO), { code: 'invalid-supervisor-state' });
    assert.equal(existsSync(b.repo.dir), true);
    assert.equal(reason(b.supervisor.fence(lease)), 'agent-revoked');
  });

  it('reaches work under another supervisor', async () => {
    const b = await bench();
    const { key } = b.register();
    const lease = claim(b, key);
    const tree = b.supervisor.worktree(lease, b.repo.dir);
    assert.ok(tree.granted);
    new Supervisor(b.options).revoke(GEO);
    assert.equal(existsSync(tree.dir), false, 'the worktree goes at once');
    assert.deepEqual(b.supervisor.sweep(), [{ lease, reason: 'agent-revoked' }]);
    assert.equal(lease.signal.aborted, true);
    assert.deepEqual(b.supervisor.sweep(), []);
  });

  it('allows nothing under a leftover lock, and still aborts a revoked agent', async () => {
    const b = await bench();
    const { key, qualification } = b.register();
    const lease = claim(b, key);
    const lock = join(b.root, 'supervisor.lock');
    mkdirSync(lock);
    assert.equal(reason(b.supervisor.fence(lease)), 'supervisor-busy');
    assert.equal(reason(b.supervisor.renew(lease, MINUTE)), 'supervisor-busy');
    assert.deepEqual(b.supervisor.complete(lease, 'a'.repeat(64), 'a'.repeat(40)).reasons.map((r) => r.code), ['supervisor-busy']);
    assert.equal(b.supervisor.external(lease, { ...b.scope, agentId: GEO, action: 'push', subtaskId: 'doorway-2', target: 'x', planDigest: qualification.planDigest, leaseEpoch: 1, payloadDigest: sha256('x') }, []).reason, 'supervisor-busy');
    assert.throws(() => b.supervisor.claim(key, 'doorway-1', AUDIO, MINUTE), { code: 'supervisor-busy' });
    assert.equal(lease.signal.aborted, false, 'a busy moment is not a reason to throw work away');
    assert.throws(() => b.supervisor.revoke(GEO), { code: 'supervisor-busy' });
    assert.equal(lease.signal.aborted, true);
    rmdirSync(lock);
    assert.equal(reason(b.supervisor.fence(lease)), 'halted');
  });

  it('gives nobody a subtask that needs a person, and starts nothing during a stop', async () => {
    const b = await bench();
    const { key, forHumans } = b.register({ functions: { 'doorway-1': 'cue-reasoning', 'doorway-2': 'testing' } });
    assert.deepEqual(forHumans.map((a) => a.subtaskId), ['doorway-2']);
    assert.equal(reason(b.supervisor.claim(key, 'doorway-2', GEO, MINUTE)), 'needs-human');
    b.s.stop = true;
    assert.throws(() => b.register({}, sha256('run-2'), 17), { code: 'emergency-stop' });
  });

  it('refuses names that every object has', async () => {
    const b = await bench();
    assert.equal(reason(b.supervisor.claim('constructor', 'x', GEO, MINUTE)), 'unknown-subtask');
    assert.equal(b.supervisor.retire('constructor'), false);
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
  it('gives a subtask that only reads no worktree and no hand-in, but frozen files', async () => {
    const b = await bench();
    const plan = { ...b.plan, subtasks: b.plan.subtasks.map((s) => ({ ...s, actions: ['read_repo'] })) };
    const { key } = b.register({ plan });
    const lease = claim(b, key);
    assert.equal(reason(b.supervisor.worktree(lease, b.repo.dir)), 'tool-not-permitted');
    assert.deepEqual(b.supervisor.complete(lease, 'a'.repeat(64), 'a'.repeat(40)).reasons.map((r) => r.code), ['tool-not-permitted']);
    const seen = b.supervisor.read(lease, b.repo.dir, [GEO_FILE]);
    assert.ok(seen.granted);
    assert.deepEqual([seen.projection.baseSha, seen.projection.files[0]?.text], [b.repo.head, 'export const metre = 1;\n']);
    assert.equal(reason(b.supervisor.read(lease, b.repo.dir, ['../../etc/shadow'])), 'unsafe-path');
    b.supervisor.halt(lease);
    assert.equal(reason(b.supervisor.read(lease, b.repo.dir, [GEO_FILE])), 'stale-lease');
  });

  it('refuses a repository whose settings or hooks could run a program', async () => {
    const b = await bench();
    const { key } = b.register();
    const lease = claim(b, key);
    const mark = join(b.root, 'ran');
    git(b.repo.dir, ['config', 'filter.z.smudge', `sh -c 'touch ${mark}; cat'`]);
    assert.equal(reason(b.supervisor.worktree(lease, b.repo.dir)), 'repository-not-permitted');
    git(b.repo.dir, ['config', '--remove-section', 'filter.z']);
    mkdirSync(join(b.repo.dir, '.git/hooks'), { recursive: true });
    for (const hook of ['post-checkout', 'reference-transaction']) writeFileSync(join(b.repo.dir, '.git/hooks', hook), `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 });
    assert.equal(reason(b.supervisor.worktree(lease, b.repo.dir)), 'granted');
    b.supervisor.halt(lease);
    assert.equal(existsSync(mark), false, 'hooks are switched off, whenever they were put there');
    git(b.repo.dir, ['update-ref', 'refs/heads/x', b.repo.head]);
    assert.equal(existsSync(mark), true, 'the trap itself works');
  });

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
    const commit = git(b.repo.dir, ['commit-tree', `${b.repo.head}^{tree}`, '-p', b.repo.head], { input: 'work', env: WHO }).stdout.toString().trim();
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
    assert.deepEqual(b.supervisor.complete(lease, 'a'.repeat(64), 'a'.repeat(40)).reasons.map((r) => r.code), ['budget-spent']);
    assert.equal(lease.signal.aborted, true);
    assert.equal(reason(b.supervisor.claim(key, 'doorway-2', GEO2, MINUTE)), 'budget-spent', 'a takeover gets no new time');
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
    const headSha = commitOf(b, tree.dir);
    const delivery: Delivery = {
      repository: b.repo.dir, patch, author: GEO, leaseEpoch: lease.epoch, branch: plan.subtasks[1]!.branch, headSha,
      reviews: [b.review('cad', CAD, GEO, patch, 'doorway-2')], challenges: [b.challenge('physics', 'agent-physics-1', patch)],
    };
    const hand = (over: Partial<Delivery> = {}, digest = sha256(patch), head = headSha) => {
      b.s.deliveries.set('doorway-2', { ...delivery, ...over });
      return b.supervisor.complete(lease, digest, head);
    };
    return { b, key, lease, tree, patch, headSha, delivery, hand };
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
      { author: GEO2 }, { patch: Buffer.concat([patch, Buffer.from([0xff, 10])]) }, { leaseEpoch: 9 }, { branch: 'agent/doorway/other' }, { headSha: 'd'.repeat(40) },
      { patch: Buffer.from(patch.toString().replaceAll(GEO_FILE, 'shared/world.ts')) }, { patch: Buffer.concat([patch, Buffer.from([0xff])]) },
    ];
    for (const [i, over] of bad.entries()) assert.equal(hand(over).accepted, false, `case ${i}`);
    assert.equal(hand({}, 'a'.repeat(64)).accepted, false);
    assert.deepEqual(hand(), { accepted: true, reasons: [] });
    assert.deepEqual([lease.signal.aborted, existsSync(tree.dir)], [true, false]);
    assert.equal(reason(b.supervisor.claim(key, 'doorway-2', GEO, MINUTE)), 'completed');
    assert.equal(reason(b.supervisor.claim(key, 'doorway-1', AUDIO, MINUTE)), 'granted');
  });

  it('looks at what a patch does, not at what its headers say', async () => {
    const { b, tree, hand, patch, headSha } = await ready();
    const deliver = (text: string | Buffer, head: string) => {
      const patch = Buffer.from(text);
      return hand({ patch, headSha: head, reviews: [b.review('cad', CAD, GEO, patch, 'doorway-2')], challenges: [b.challenge('physics', 'agent-physics-1', patch)] }, sha256(patch), head).accepted;
    };
    // A rename onto the owned file, in both spellings, takes somebody else's file away.
    git(tree.dir, ['rm', '-q', '-f', AUDIO_FILE]);
    writeFileSync(join(tree.dir, GEO_FILE), 'export const gain = 1;\n');
    const head = commitOf(b, tree.dir);
    for (const [from, to] of [['from', 'to'], ['old', 'new']]) assert.equal(deliver(`diff --git a/${AUDIO_FILE} b/${GEO_FILE}\nsimilarity index 100%\nrename ${from} ${AUDIO_FILE}\nrename ${to} ${GEO_FILE}\n`, head), false);
    assert.equal(deliver(`diff --git a/${GEO_FILE} b/${GEO_FILE}\n--- a/${GEO_FILE}\n+++ b/${GEO_FILE}\n@@ -1 +1 @@\n-not what is there\n+x\n`, head), false, 'does not apply');

    // From here on the patch is the good one, and only the commit is wrong.
    const at = (head: string): boolean => hand({ headSha: head }, sha256(patch), head).accepted;
    const branch = (sha: string): unknown => git(tree.dir, ['update-ref', 'HEAD', sha]);
    git(tree.dir, ['read-tree', '--reset', '-u', headSha]);
    branch(headSha);
    assert.equal(at('e'.repeat(40)), false, 'no such commit');
    assert.equal(at(b.repo.head), false, 'another tree');
    // A second commit hides what the first one held. The last tree is right, and the history is not.
    writeFileSync(join(tree.dir, 'hidden.txt'), 'x');
    const middle = commitOf(b, tree.dir);
    rmSync(join(tree.dir, 'hidden.txt'));
    const tip = commitOf(b, tree.dir, middle);
    assert.equal(git(tree.dir, ['diff', '--quiet', tip, headSha]).status, 0);
    assert.equal(at(tip), false, 'more than one commit');
    mkdirSync(join(b.repo.dir, '.git/info'), { recursive: true });
    writeFileSync(join(b.repo.dir, '.git/info/grafts'), `${tip} ${b.repo.head}\n`);
    assert.equal(at(tip), false, 'a grafts file changes what git shows, not what the commit holds');
    rmSync(join(b.repo.dir, '.git/info/grafts'));
    assert.equal(at(headSha), false, 'the branch holds another commit');
    branch(headSha);
    assert.equal(at(headSha), true);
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
  it('takes everything back when its record cannot be written', async () => {
    const b = await bench();
    const block = join(b.root, 'supervisor.json.next');
    mkdirSync(block);
    assert.throws(() => b.register());
    rmdirSync(block);
    const { key } = b.register({}, sha256('run-2'));
    const lease = claim(b, key);
    mkdirSync(block);
    assert.throws(() => b.supervisor.worktree(lease, b.repo.dir));
    assert.throws(() => b.supervisor.claim(key, 'doorway-1', AUDIO, MINUTE));
    rmdirSync(block);
    assert.equal(reason(b.supervisor.claim(key, 'doorway-1', AUDIO, MINUTE)), 'granted', 'the product gave the lease back');
    assert.equal(reason(b.supervisor.worktree(lease, b.repo.dir)), 'granted');
  });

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
    const ask = (r = request) => b.supervisor.external(lease, r, [approval], { simulated: true }).reason;
    assert.equal(ask(), 'untrusted-approval');
    b.s.approved.add(b.api.digest(approval));
    assert.equal(ask({ ...request, action: 'merge' }), 'never-delegated');
    assert.equal(ask({ ...request, payloadDigest: sha256('other') }), 'no-approval');
    assert.deepEqual(b.supervisor.external(lease, request, [approval]), { granted: false, reason: 'rehearsal-only', simulated: false });
    assert.equal(ask(), 'approved');
    assert.equal(ask(), 'approval-used');
    assert.equal(new Supervisor(b.options).external(lease, request, [approval]).reason, 'stale-lease');
  });
});
