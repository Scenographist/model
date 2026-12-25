import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuditLog, CLASSIFICATIONS, DerivedCache, MAX_DECISION_MS, OPERATIONS, PolicyEngine, PolicyError, safePath, sha256, verifyAudit } from '../../src/policy/index.ts';
import type { Classification, Operation, PolicyRequest, Requirement } from '../../src/policy/index.ts';
import { A, B, facts, grant, HOUR, request, T0, world } from './helpers.ts';
import type { World } from './helpers.ts';

const code = (expected: string) => (e: unknown): boolean => e instanceof PolicyError && e.code === expected;
const reason = (w: World, r: PolicyRequest): string => w.engine.decide(r).reason;

// Written out by hand so that a change to the table in src has to be made twice.
type Row = Record<Operation, string>;
const EXPECTED: Record<Classification, Row> = {
  public: { 'source-read': '', 'file-parse': 'isolation', 'model-input': '', 'tool-exec': 'isolation', 'asset-process': 'isolation', 'worktree-write': '', 'external-action': 'human synthetic' },
  internal: { 'source-read': '', 'file-parse': 'isolation', 'model-input': '', 'tool-exec': 'isolation', 'asset-process': 'isolation', 'worktree-write': '', 'external-action': '!class-never-leaves-host' },
  confidential: { 'source-read': '', 'file-parse': 'isolation', 'model-input': '!class-not-for-model-input', 'tool-exec': '!class-not-for-tools', 'asset-process': 'isolation human', 'worktree-write': '!class-not-for-worktree', 'external-action': '!class-never-leaves-host' },
  licensed: { 'source-read': 'rights', 'file-parse': 'rights isolation', 'model-input': '!class-not-for-model-input', 'tool-exec': 'rights isolation', 'asset-process': 'rights isolation', 'worktree-write': '!class-not-for-worktree', 'external-action': '!class-never-leaves-host' },
  'safety-critical': { 'source-read': '', 'file-parse': 'isolation', 'model-input': 'human', 'tool-exec': '!class-not-for-tools', 'asset-process': 'isolation human', 'worktree-write': 'human', 'external-action': '!class-never-leaves-host' },
};

/** Everything satisfied except `missing`. */
function cell(c: Classification, op: Operation, missing: Requirement | null): string {
  const w = world();
  w.isolation = missing !== 'isolation';
  w.engine.registerAsset('registrar', facts({ classification: [c], synthetic: missing !== 'synthetic', ...(missing === 'rights' ? { rights: null } : {}) }));
  w.engine.grant('registrar', grant());
  if (missing !== 'human') w.engine.approve('human-ana', request(op), T0 + HOUR);
  return reason(w, request(op));
}
const MISSING: Record<Requirement, string> = { isolation: 'isolation-unavailable', human: 'human-approval-required', rights: 'rights-missing', synthetic: 'not-synthetic' };

describe('every class × operation', () => {
  for (const c of CLASSIFICATIONS) {
    for (const op of OPERATIONS) {
      const expected = EXPECTED[c][op];
      it(`${c} × ${op}: ${expected || 'allowed'}`, () => {
        if (expected.startsWith('!')) return assert.equal(cell(c, op, null), expected.slice(1));
        assert.equal(cell(c, op, null), 'allowed');
        const needs = expected.split(' ').filter(Boolean);
        for (const r of Object.keys(MISSING) as Requirement[]) assert.equal(cell(c, op, r), needs.includes(r) ? MISSING[r] : 'allowed', `without ${r}`);
      });
    }
  }

  it('applies the strictest class when an asset or a batch has several', () => {
    const w = world();
    w.engine.registerAsset('registrar', facts({ classification: ['public', 'confidential'] }));
    w.engine.registerAsset('registrar', facts({ digest: B }));
    w.engine.grant('registrar', grant());
    assert.equal(reason(w, request('model-input')), 'class-not-for-model-input');
    assert.equal(reason(w, request('model-input', { assets: [B] })), 'allowed');
    assert.equal(reason(w, request('model-input', { assets: [B, A] })), 'class-not-for-model-input');
  });
});

describe('default denial', () => {
  it('denies without a grant, an asset record, a classification, provenance or an inspection', () => {
    const w = world();
    assert.equal(reason(w, request('source-read')), 'not-visible');
    w.engine.grant('registrar', grant());
    assert.equal(reason(w, request('source-read')), 'not-visible');
    for (const [over, want] of [[{ classification: [] }, 'unclassified'], [{ origin: 'unknown' }, 'unknown-provenance'], [{ inspection: 'not-inspected' }, 'not-inspected']] as const) {
      w.engine.registerAsset('registrar', facts(over));
      assert.equal(reason(w, request('source-read')), want);
    }
  });

  it('makes a foreign asset and an unknown asset look the same to the caller', () => {
    const w = world();
    w.engine.registerAsset('registrar', facts({ project: 'stage-two' }));
    w.engine.grant('registrar', grant());
    const foreign = w.engine.decide(request('source-read'));
    const unknown = w.engine.decide(request('source-read', { assets: [B] }));
    assert.equal(foreign.reason, 'not-visible');
    assert.deepEqual(Object.keys(foreign), Object.keys(unknown));
    assert.equal(unknown.reason, foreign.reason);
    // An operator can tell them apart in the audit record.
    assert.deepEqual(w.engine.audit.entries().slice(-2).map((e) => e.code), ['cross-project', 'unknown-asset']);
  });

  it('keeps grants to one principal, project, purpose, operation, tool, path and target', () => {
    const w = world();
    w.engine.registerAsset('registrar', facts());
    w.engine.grant('registrar', grant({ operations: ['source-read', 'tool-exec', 'worktree-write', 'external-action'] }));
    assert.equal(reason(w, request('source-read')), 'allowed');
    assert.equal(reason(w, request('source-read', { principal: 'agent-two' })), 'not-visible');
    assert.equal(reason(w, request('source-read', { project: 'stage-two' })), 'not-visible');
    assert.equal(reason(w, request('source-read', { purpose: 'retrieval' })), 'not-visible');
    assert.equal(reason(w, request('model-input')), 'outside-grant');
    assert.equal(reason(w, request('tool-exec', { tool: 'shell' })), 'outside-grant');
    assert.equal(reason(w, request('worktree-write', { paths: ['src/a.ts', 'scripts/ci.ts'] })), 'outside-grant');
    assert.equal(reason(w, request('worktree-write', { paths: ['srcs/a.ts'] })), 'outside-grant');
    assert.equal(reason(w, request('external-action', { target: 'fake/other' })), 'outside-grant');
  });

  it('refuses a destination that does not fit the operation', () => {
    const w = world();
    w.engine.registerAsset('registrar', facts());
    w.engine.grant('registrar', grant());
    assert.equal(reason(w, request('model-input', { destination: 'external' })), 'wrong-destination');
  });

  it('refuses malformed, extended and path-escaping requests', () => {
    const w = world();
    w.engine.registerAsset('registrar', facts());
    w.engine.grant('registrar', grant());
    const bad: unknown[] = [
      null, 'x', [], {}, { ...request('source-read'), classification: ['public'] }, { ...request('source-read'), operation: 'shell' },
      { ...request('source-read'), assets: [] }, { ...request('source-read'), assets: [A, A] }, { ...request('source-read'), assets: ['../x'] },
      { ...request('source-read'), tool: 'unit-tests' }, { ...request('tool-exec'), tool: undefined }, { ...request('worktree-write'), paths: ['src/../.git/config'] },
    ];
    for (const r of bad) assert.equal(reason(w, r as PolicyRequest), 'malformed-request');
    for (const p of ['', '/etc/passwd', '../a', 'a/../b', 'a\\b', 'a//b', './a', '.git/config', 'src/.GIT/x', '-rf', 'a\u202eb', 'C:/x', 'con.txt', 'a.', 'a/b\0']) assert.equal(safePath(p), false, JSON.stringify(p));
    for (const p of ['src/a.ts', '.github/workflows/ci.yml', 'a']) assert.equal(safePath(p), true, p);
  });

  it('refuses an action that content asked for', () => {
    const w = world();
    w.engine.registerAsset('registrar', facts());
    w.engine.grant('registrar', grant());
    for (const op of OPERATIONS) assert.equal(reason(w, request(op, { instructionOrigin: 'content' })), 'instruction-from-content');
  });

  it('never allows training', () => {
    const w = world();
    assert.throws(() => w.engine.grant('registrar', grant({ purpose: 'training' })), code('training-denied'));
    assert.throws(() => w.engine.registerAsset('registrar', facts({ rights: { purposes: ['training'], expiresAt: T0 + HOUR } })), code('invalid-asset'));
    assert.equal(reason(w, request('source-read', { purpose: 'training' })), 'training-denied');
  });
});

describe('operators', () => {
  it('gives agents no operator power, and services no human power', () => {
    const w = world();
    assert.throws(() => w.engine.grant('agent-one', grant()), code('operator-required'));
    assert.throws(() => w.engine.registerAsset('agent-one', facts()), code('operator-required'));
    assert.throws(() => w.engine.approve('registrar', request('source-read'), T0 + HOUR), code('human-operator-required'));
    assert.throws(() => w.engine.approve('agent-one', request('source-read'), T0 + HOUR), code('human-operator-required'));
    assert.throws(() => w.engine.grant('human-ana', grant({ principal: 'human-ana' })), code('self-grant'));
  });

  it('caps how long a grant or approval can last', () => {
    const w = world();
    assert.throws(() => w.engine.grant('registrar', grant({ expiresAt: T0 + 25 * HOUR })), code('invalid-expiry'));
    assert.throws(() => w.engine.grant('registrar', grant({ expiresAt: T0 })), code('invalid-expiry'));
    assert.throws(() => w.engine.approve('human-ana', request('source-read'), T0 + 2 * HOUR), code('invalid-expiry'));
  });

  it('spends an approval once, and only on the approved request', () => {
    const w = world();
    w.engine.registerAsset('registrar', facts());
    w.engine.grant('registrar', grant({ externalTargets: ['fake/target', 'fake/other'] }));
    w.engine.approve('human-ana', request('external-action'), T0 + HOUR);
    assert.equal(reason(w, request('external-action', { target: 'fake/other' })), 'human-approval-required');
    assert.equal(reason(w, request('external-action')), 'allowed');
    assert.equal(reason(w, request('external-action')), 'human-approval-required');
  });
});

describe('time, revocation and stop', () => {
  const ready = (): World => {
    const w = world();
    w.engine.registerAsset('registrar', facts());
    w.engine.grant('registrar', grant());
    return w;
  };

  it('expires decisions, grants and rights', () => {
    const w = ready();
    const d = w.engine.decide(request('source-read'));
    assert.ok(w.engine.recheck(d).ok);
    w.now = T0 + MAX_DECISION_MS;
    assert.deepEqual(w.engine.recheck(d), { ok: false, reason: 'decision-expired' });
    w.now = T0 + 2 * HOUR;
    assert.equal(reason(w, request('source-read')), 'grant-expired');

    const l = world();
    l.engine.registerAsset('registrar', facts({ classification: ['licensed'], rights: { purposes: ['engineering'], expiresAt: T0 + 1000 } }));
    l.engine.grant('registrar', grant());
    const short = l.engine.decide(request('source-read'));
    assert.ok(short.allow && short.expiresAt === T0 + 1000, 'no decision outlives the rights behind it');
    l.now = T0 + 1000;
    assert.equal(reason(l, request('source-read')), 'rights-expired');
  });

  it('refuses to work when the clock goes backwards', () => {
    const w = ready();
    const d = w.engine.decide(request('source-read'));
    w.now = T0 - 1;
    assert.equal(reason(w, request('source-read')), 'clock-regressed');
    assert.deepEqual(w.engine.recheck(d), { ok: false, reason: 'clock-regressed' });
  });

  it('kills decisions when the asset, grant or project is withdrawn or changed', () => {
    const acts: ((w: World) => void)[] = [
      (w) => w.engine.withdrawAsset('registrar', 'stage-one', A),
      (w) => w.engine.revokeGrant('registrar', 'grant-one'),
      (w) => w.engine.revokeProject('registrar', 'stage-one'),
      (w) => w.engine.registerAsset('registrar', facts({ classification: ['confidential'] })),
    ];
    for (const act of acts) {
      const w = ready();
      const d = w.engine.decide(request('source-read'));
      assert.ok(w.engine.recheck(d).ok);
      act(w);
      assert.equal(w.engine.recheck(d).ok, false);
    }
  });

  it('treats an edited or invented decision as unknown, and uses the stored one', () => {
    const w = ready();
    const d = w.engine.decide(request('source-read'));
    assert.deepEqual(w.engine.recheck({ id: 'dec_00000000000000000000000000000000' }), { ok: false, reason: 'decision-unknown' });
    const edited = { ...d, project: 'stage-two', assets: [B] };
    const live = w.engine.recheck(edited);
    assert.ok(live.ok && live.decision.project === 'stage-one' && live.decision.assets[0] === A);
    assert.throws(() => Object.assign(live.decision, { project: 'x' }), TypeError);
  });

  it('stops everything, and only a human restarts it', () => {
    const w = ready();
    const d = w.engine.decide(request('source-read'));
    w.engine.approve('human-ana', request('external-action'), T0 + HOUR);
    w.engine.engageStop('registrar');
    assert.equal(reason(w, request('source-read')), 'emergency-stop');
    assert.deepEqual(w.engine.recheck(d), { ok: false, reason: 'emergency-stop' });
    assert.throws(() => w.engine.releaseStop('registrar'), code('human-operator-required'));
    w.engine.releaseStop('human-ana');
    assert.deepEqual(w.engine.recheck(d), { ok: false, reason: 'decision-unknown' }, 'old decisions stay dead');
    assert.equal(reason(w, request('external-action')), 'human-approval-required', 'old approvals stay dead');
    assert.equal(reason(w, request('source-read')), 'allowed');
  });

  it('counts an external switch in any state but false as engaged', () => {
    for (const value of [true, undefined, null, 'false', 0]) {
      const w = ready();
      const d = w.engine.decide(request('source-read'));
      w.external = value;
      assert.equal(reason(w, request('source-read')), 'emergency-stop');
      w.external = false;
      assert.equal(w.engine.recheck(d).ok, false);
    }
    const w = world({ externalStop: () => { throw new Error('unreadable'); } });
    assert.equal(reason(w, request('source-read')), 'emergency-stop');
  });

  it('counts a missing, throwing or non-boolean isolation probe as no isolation', () => {
    for (const isolationAvailable of [() => { throw new Error('x'); }, () => 'yes' as unknown as boolean]) {
      const w = world({ isolationAvailable });
      w.engine.registerAsset('registrar', facts());
      w.engine.grant('registrar', grant());
      assert.equal(reason(w, request('tool-exec')), 'isolation-unavailable');
    }
    const bare = new PolicyEngine({ operators: [{ id: 'registrar', kind: 'service' }], clock: () => T0 });
    bare.registerAsset('registrar', facts());
    bare.grant('registrar', grant());
    assert.equal(bare.decide(request('tool-exec')).reason, 'isolation-unavailable');
  });
});

describe('taking rights away', () => {
  const ready = (over: Parameters<typeof world>[0] = {}): World => {
    const w = world(over);
    w.engine.registerAsset('registrar', facts());
    w.engine.grant('registrar', grant());
    return w;
  };

  it('ends an approval with the facts it was given for', () => {
    const send = request('external-action');
    const cases: ((w: World) => void)[] = [
      (w) => { w.engine.revokeProject('registrar', 'stage-one'); w.engine.registerAsset('registrar', facts()); w.engine.grant('registrar', grant()); },
      (w) => { w.engine.withdrawAsset('registrar', 'stage-one', A); w.engine.registerAsset('registrar', facts()); },
      (w) => { w.engine.revokeGrant('registrar', 'grant-one'); w.engine.grant('registrar', grant()); },
      (w) => w.engine.registerAsset('registrar', facts({ origin: 'tool-output' })),
    ];
    for (const act of cases) {
      const w = ready();
      w.engine.approve('human-ana', send, T0 + HOUR / 4);
      act(w);
      assert.equal(reason(w, send), 'human-approval-required');
    }
    const w = ready();
    w.engine.approve('human-ana', send, T0 + HOUR / 4);
    assert.equal(reason(w, send), 'allowed');
  });

  it('gives no approval during a stop', () => {
    const w = ready();
    w.external = true;
    assert.throws(() => w.engine.approve('human-ana', request('external-action'), T0 + HOUR / 4), code('emergency-stop'));
    w.external = false;
    w.engine.engageStop('registrar');
    assert.throws(() => w.engine.approve('human-ana', request('external-action'), T0 + HOUR / 4), code('emergency-stop'));
  });

  it('works while the clock runs backwards', () => {
    const acts: ((w: World) => void)[] = [(w) => w.engine.revokeGrant('registrar', 'grant-one'), (w) => w.engine.withdrawAsset('registrar', 'stage-one', A), (w) => w.engine.revokeProject('registrar', 'stage-one')];
    for (const act of acts) {
      const w = ready();
      const d = w.engine.decide(request('source-read'));
      w.now = T0 - 1;
      act(w);
      w.now = T0;
      assert.equal(w.engine.recheck(d).ok, false);
      assert.equal(reason(w, request('source-read')), 'not-visible');
    }
  });

  it('holds and is on record even when a listener fails', () => {
    const w = ready();
    w.engine.onInvalidate(() => { throw new Error('listener'); });
    assert.throws(() => w.engine.registerAsset('registrar', facts({ classification: ['confidential'] })), /listener/);
    assert.notEqual(reason(w, request('model-input')), 'allowed');
    assert.throws(() => w.engine.engageStop('registrar'), /listener/);
    assert.ok(w.engine.audit.entries().some((e) => e.event === 'stop-engaged'));
  });

  it('gives an id that cannot be guessed, and says what was allowed', () => {
    const [one, two] = [ready(), ready()].map((w) => w.engine.decide(request('tool-exec')));
    assert.ok(one?.allow && two?.allow);
    assert.notEqual(one.id, two.id);
    assert.deepEqual([one.principal, one.tool, one.paths, one.target], ['agent-one', 'unit-tests', null, null]);
    assert.deepEqual([one.destination, one.classification, one.origins], [request('tool-exec').destination, facts().classification, [facts().origin]]);
    // Of every asset, and not only of the first.
    const both = ready();
    both.engine.registerAsset('registrar', facts({ digest: B, classification: ['confidential'], origin: 'product-git', synthetic: false }));
    for (const assets of [[A, B], [B, A]]) {
      const two = both.engine.decide(request('source-read', { assets }));
      assert.ok(two.allow, JSON.stringify(two));
      assert.deepEqual([two.classification.includes('confidential'), two.classification.includes(facts().classification[0]!), two.origins.length], [true, true, 2]);
    }
    const w = ready();
    w.engine.approve('human-ana', request('external-action'), T0 + HOUR / 4);
    const d = w.engine.decide(request('external-action'));
    assert.ok(d.allow && d.target === 'fake/target');
    assert.deepEqual([w.engine.consume(d).ok, w.engine.consume(d).ok, w.engine.recheck(d).ok], [true, false, false]);
  });

  it('denies a request with holes or undefined fields instead of failing', () => {
    const w = ready();
    for (const bad of [{ ...request('source-read'), tool: undefined }, { ...request('source-read'), assets: new Array(1) }]) assert.equal(w.engine.decide(bad as never).reason, 'malformed-request');
  });
});

describe('derived cache', () => {
  const ready = (): { w: World; cache: DerivedCache<string> } => {
    const w = world();
    w.engine.registerAsset('registrar', facts());
    w.engine.registerAsset('registrar', facts({ digest: B }));
    w.engine.grant('registrar', grant());
    return { w, cache: new DerivedCache(w.engine) };
  };
  const decide = (w: World, ...assets: string[]) => w.engine.decide(request('source-read', { assets }));

  it('needs a live decision that covers every source on every read', () => {
    const { w, cache } = ready();
    const both = decide(w, A, B);
    cache.put(both, 'k', 'v');
    assert.equal(cache.get(both, 'k'), 'v');
    assert.equal(cache.get(decide(w, A), 'k'), null);
    assert.equal(cache.get({ ...both, id: 'dec_x' }, 'k'), null);
    w.now += MAX_DECISION_MS;
    assert.equal(cache.get(both, 'k'), null);
    assert.throws(() => cache.put(both, 'k2', 'v'), code('decision-expired'));
  });

  it('keeps projects apart even when they use the same key', () => {
    const { w, cache } = ready();
    w.engine.registerAsset('registrar', facts({ project: 'stage-two' }));
    w.engine.grant('registrar', grant({ id: 'grant-two', project: 'stage-two' }));
    const one = decide(w, A);
    const two = w.engine.decide(request('source-read', { project: 'stage-two' }));
    cache.put(one, 'k', 'one');
    assert.equal(cache.get(two, 'k'), null);
    cache.put(two, 'k', 'two');
    assert.equal(cache.get(one, 'k'), 'one');
  });

  it('purges an entry and everything built on it when a source goes', () => {
    const { w, cache } = ready();
    const both = decide(w, A, B);
    cache.put(decide(w, A), 'embedding', 'e');
    cache.put(both, 'index', 'i', ['embedding']);
    cache.put(both, 'summary', 's', ['index']);
    cache.put(decide(w, B), 'other', 'o');
    assert.throws(() => cache.put(decide(w, B), 'leak', 'x', ['embedding']), code('parent-source-not-covered'));
    w.engine.withdrawAsset('registrar', 'stage-one', A);
    assert.equal(cache.size, 1);
    assert.equal(cache.get(decide(w, B), 'other'), 'o');
  });

  it('purges on project revocation, stop, and replacement of a parent', () => {
    const { w, cache } = ready();
    const d = decide(w, A);
    cache.put(d, 'parent', 'p1');
    cache.put(d, 'child', 'c', ['parent']);
    cache.put(d, 'parent', 'p2');
    assert.equal(cache.get(d, 'child'), null);
    w.engine.engageStop('registrar');
    assert.equal(cache.size, 0);
    w.engine.releaseStop('human-ana');
    cache.put(decide(w, A), 'k', 'v');
    w.engine.revokeProject('registrar', 'stage-one');
    assert.equal(cache.size, 0);
  });

  it('purges every cache even when one listener throws', () => {
    const { w } = ready();
    w.engine.onInvalidate(() => { throw new Error('broken listener'); });
    const cache = new DerivedCache<string>(w.engine);
    cache.put(decide(w, A), 'k', 'v');
    assert.throws(() => w.engine.engageStop('registrar'), /broken listener/);
    assert.equal(cache.size, 0);
    assert.equal(reason(w, request('source-read')), 'emergency-stop');
  });
});

describe('audit', () => {
  it('records codes and keyed tags, never names, digests or caller text', () => {
    const w = world({ audit: new AuditLog(Buffer.alloc(32, 7)) });
    w.engine.registerAsset('registrar', facts());
    w.engine.grant('registrar', grant());
    w.engine.decide(request('source-read'));
    w.engine.decide({ secret: 'hunter2' } as unknown as PolicyRequest);
    const text = JSON.stringify(w.engine.audit.entries());
    for (const s of ['agent-one', 'registrar', 'stage-one', A, sha256('stage-one'), 'hunter2']) assert.ok(!text.includes(s), s);
    assert.ok(text.includes(w.engine.audit.tag('project', 'stage-one')), 'the key holder can still find a project');
  });

  it('shows an edited, removed or reordered entry', () => {
    const w = world();
    for (let i = 0; i < 4; i++) w.engine.decide(request('source-read'));
    const log = w.engine.audit.entries();
    assert.equal(verifyAudit(log), -1);
    assert.equal(verifyAudit(log.map((e, i) => (i === 1 ? { ...e, allow: true } : e))), 1);
    assert.equal(verifyAudit(log.filter((_, i) => i !== 1)), 1);
    assert.equal(verifyAudit([log[1]!, log[0]!]), 0);
  });
});
