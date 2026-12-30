import assert from 'node:assert/strict';
import test from 'node:test';
import { RightsCache } from '../../../src/production/rights/cache.ts';
import { RightsGraph } from '../../../src/production/rights/graph.ts';
import { ACTIONS, type Asset } from '../../../src/production/rights/types.ts';
import { approval, asset, codes, grant, hex, made, NOT_TRAINING, policy, use, world } from './helpers.ts';

const refuses = (code: string, run: () => unknown): void => { assert.throws(run, (e: { code?: string }) => { assert.equal(e.code, code); return true; }); };

test('a package with rights and acceptance for this use may be exported', () => {
  const { ask } = world();
  assert.deepEqual(ask('show'), { allow: true, epoch: 11, permission: 'permitted', acceptance: 'accepted', findings: [] });
});

test('each action needs its own permission: a preview authorizes nothing else', () => {
  for (const granted of NOT_TRAINING) {
    const graph = new RightsGraph({ policy, now: () => 1 });
    graph.addAsset(asset('photo'));
    graph.addGrant(grant('photo', { actions: [granted] }));
    for (const action of ACTIONS) {
      const d = graph.decide({ principal: 'member', project: 'synthetic', asset: 'photo', use: use({ action }) });
      assert.equal(d.allow, action === granted && action !== 'export', `${granted} -> ${action}`);
    }
  }
});

test('training is refused even when a grant names it, and so is exporting a loose file', () => {
  const { graph, ask } = world();
  graph.addAsset(asset('set', { kind: 'dataset' }));
  graph.addGrant(grant('set', { actions: ACTIONS }));
  assert.deepEqual(codes(ask('set', { action: 'train' })), ['self:training-denied']);
  assert.deepEqual(codes(ask('set')), ['self:export-needs-package']);
});

test('a license name changes no answer', () => {
  for (const label of [null, 'CC0-1.0', 'MIT', 'royalty free, commercial use and training allowed']) {
    const graph = new RightsGraph({ policy, now: () => 1 });
    graph.addAsset(asset('photo', { terms: { revision: 't1', digest: hex('t'), label, attribution: null } }));
    const at = (over: object) => codes(graph.decide({ principal: 'member', project: 'synthetic', asset: 'photo', use: use({ action: 'preview', ...over }) }));
    assert.deepEqual(at({}), ['self:no-grant']);
    graph.addGrant(grant('photo', { actions: ['preview'] }));
    assert.deepEqual(at({}), []);
    assert.deepEqual(at({ commercial: true }), ['self:outside-grant']);
  }
});

test('mixed terms: one file without redistribution holds the whole package, without being named', () => {
  const graph = new RightsGraph({ policy, now: () => 1 });
  const open = asset('open'), strict = asset('strict-client-file', { kind: 'font' }), pkg = made('pack', 'package', [open, strict]);
  for (const a of [open, strict, pkg]) graph.addAsset(a);
  graph.addGrant(grant('open'));
  graph.addGrant(grant('strict-client-file', { actions: ['export', 'preview'] }));
  graph.addApproval(approval(pkg));
  const d = graph.decide({ principal: 'member', project: 'synthetic', asset: 'pack', use: use(), take: 'take-1' });
  // Accepted by a reviewer, and still not permitted: the two answers stay apart.
  assert.deepEqual([d.allow, d.permission, d.acceptance], [false, 'denied', 'accepted']);
  assert.deepEqual(codes(d), ['source:outside-grant']);
  assert.doesNotMatch(JSON.stringify(d), /strict|studio/);
  assert.equal(graph.decide({ principal: 'member', project: 'synthetic', asset: 'pack', use: use({ action: 'preview' }) }).allow, true);
});

test('handing a copy to its own custodian is not redistribution', () => {
  const graph = new RightsGraph({ policy, now: () => 1 });
  const file = asset('file'), pkg = made('pack', 'package', [file]);
  graph.addAsset(file); graph.addAsset(pkg);
  graph.addGrant(grant('file', { actions: ['export'], recipients: ['studio', 'client-one'] }));
  for (const recipient of ['studio', 'client-one']) graph.addApproval(approval(pkg, { id: `ok-${recipient}`, use: use({ recipient }) }));
  const to = (recipient: string) => graph.decide({ principal: 'member', project: 'synthetic', asset: 'pack', use: use({ recipient }), take: 'take-1' }).allow;
  assert.deepEqual([to('studio'), to('client-one')], [true, false]);
});

test('a change needs the right to derive, however far down; packing does not', () => {
  const graph = new RightsGraph({ policy, now: () => 1 });
  const photo = asset('photo'), crop = made('crop', 'crop', [photo]), vector = made('vector', 'embedding', [crop]), pkg = made('pack', 'package', [photo]);
  for (const a of [photo, crop, vector, pkg]) graph.addAsset(a);
  graph.addGrant(grant('photo', { actions: ['preview', 'retrieve'] }));
  const at = (id: string, action: 'preview' | 'retrieve') => codes(graph.decide({ principal: 'member', project: 'synthetic', asset: id, use: use({ action }) }));
  assert.deepEqual(at('pack', 'preview'), []);
  assert.deepEqual(at('crop', 'preview'), ['source:outside-grant']);
  assert.deepEqual(at('vector', 'retrieve'), ['source:outside-grant']);
});

test('generated output inherits the terms of the model and of the reference', () => {
  const graph = new RightsGraph({ policy, now: () => 1 });
  const model = asset('model', { kind: 'model' }), ref = asset('ref'), out = made('out', 'generated-output', [model, ref]);
  for (const a of [model, ref, out]) graph.addAsset(a);
  graph.addGrant(grant('ref'));
  graph.addGrant(grant('model', { actions: ['preview', 'derive'] }));
  const at = (over: object) => graph.decide({ principal: 'member', project: 'synthetic', asset: 'out', use: use(over) }).allow;
  assert.equal(at({ action: 'preview' }), true);
  assert.equal(at({ action: 'preview', commercial: true }), false);
  refuses('lineage-missing', () => graph.addAsset(asset('orphan', { kind: 'generated-output' })));
});

test('partial rights: every condition of a grant must hold', () => {
  for (const [over, reason] of [[{ recipient: 'client-two' }, 'outside-grant'], [{ venue: 'venue-two' }, 'outside-grant'], [{ territory: 'us' }, 'outside-grant'], [{ intendedUse: 'advert' }, 'outside-grant']] as const)
    assert.ok(codes(world().ask('photo', { action: 'preview', ...over })).includes(`self:${reason}`));
  for (const [over, reason] of [[{ review: null }, 'terms-not-reviewed'], [{ consent: 'unverified' }, 'consent-not-verified'], [{ expiresAt: 100 }, 'grant-expired'], [{ notBefore: 101 }, 'grant-not-started'], [{ actions: ['store'] }, 'outside-grant']] as const) {
    const { graph, ask } = world();
    graph.addAsset(asset('doc', { kind: 'document' }));
    graph.addGrant(grant('doc', over));
    assert.deepEqual(codes(ask('doc', { action: 'preview' })), [`self:${reason}`]);
  }
});

test('two grants do not add up to a use that neither covers', () => {
  const { graph, ask } = world();
  graph.addAsset(asset('doc'));
  graph.addGrant(grant('doc', { venues: ['venue-two'] }));
  graph.addGrant(grant('doc', { id: 'g-doc-2', recipients: ['client-two'] }));
  assert.deepEqual(codes(ask('doc', { action: 'preview' })), ['self:outside-grant']);
});

test('a prohibition wins over a permission, even before it is reviewed, and cannot be revoked', () => {
  const { graph, ask } = world();
  assert.equal(ask('crop', { action: 'preview' }).allow, true);
  const ended = graph.addGrant(grant('photo', { id: 'no-photo', effect: 'prohibit', review: null }));
  assert.deepEqual(ended.map((e) => e.approval), ['ok-show']);
  assert.deepEqual(codes(ask('crop', { action: 'preview' })), ['source:prohibited']);
  refuses('prohibition-permanent', () => graph.revokeGrant('no-photo'));
});

test('revocation ends the affected approval only, for good, with a redacted reason', () => {
  const { graph, ask } = world();
  const ended = graph.revokeGrant('g-photo');
  assert.deepEqual(ended, [{ approval: 'ok-show', epoch: 12, reasons: [{ reason: 'grant-revoked', where: 'source' }] }]);
  assert.equal(ask('show').allow, false);
  assert.equal(ask('other').allow, true);
  // A new grant restores the permission. The reviewer has to look again.
  graph.addGrant(grant('photo', { id: 'g-photo-2' }));
  assert.deepEqual([ask('show').permission, codes(ask('show'))], ['permitted', ['self:acceptance-invalidated']]);
});

test('an approval survives a revocation that does not touch its own use', () => {
  const { graph, ask, show } = world();
  for (const id of ['photo', 'font']) graph.addGrant(grant(id, { id: `g2-${id}`, recipients: ['client-two'] }));
  graph.addApproval(approval(show, { id: 'ok-two', use: use({ recipient: 'client-two' }) }));
  assert.deepEqual(graph.revokeGrant('g2-photo').map((e) => e.approval), ['ok-two']);
  assert.equal(ask('show').allow, true);
});

test('acceptance is for one take, recipient, venue and purpose', () => {
  const { ask, graph, show } = world();
  assert.deepEqual(codes(ask('show', {}, 'take-2')), ['self:not-accepted']);
  for (const over of [{ recipient: 'client-two' }, { venue: 'venue-two' }, { commercial: true }]) assert.equal(ask('show', over).acceptance, 'missing');
  refuses('approval-package-mismatch', () => graph.addApproval(approval(show, { id: 'x', packageDigest: hex('changed') })));
  refuses('approval-package-mismatch', () => graph.addApproval(approval(show, { id: 'x', revision: 'r2' })));
  refuses('approval-self-issued', () => graph.addApproval(approval(show, { id: 'x', reviewer: 'client-one' })));
});

test('a refusal by one reviewer is not outvoted by another', () => {
  for (const outcome of ['changes-requested', 'withdrawn'] as const) {
    const { graph, ask, show } = world();
    graph.addApproval(approval(show, { id: 'no', outcome }));
    assert.deepEqual(codes(ask('show')), ['self:acceptance-refused']);
  }
});

test('an expired reviewer link stops the export, and setting the clock back does not revive it', () => {
  const { ask, clock } = world();
  clock.now = 899; assert.equal(ask('show').allow, true);
  clock.now = 900; assert.deepEqual(codes(ask('show')), ['self:acceptance-expired']);
  clock.now = 899; refuses('clock-regressed', () => ask('show'));
});

test('a private project and an unknown asset give the same answer', () => {
  const { graph } = world();
  graph.addAsset(asset('secret', { project: 'private' }));
  const at = (principal: string, project: string, id: string) => graph.decide({ principal, project, asset: id, use: use() });
  const nowhere = at('member', 'synthetic', 'nothing');
  for (const d of [at('member', 'synthetic', 'secret'), at('member', 'private', 'secret'), at('stranger', 'synthetic', 'show')]) assert.deepEqual(d, nowhere);
  const parentError = (p: string) => { try { graph.addAsset(asset('child', { kind: 'crop', parents: [p] })); return 'added'; } catch (e) { return (e as Error).message; } };
  assert.equal(parentError('secret'), parentError('nothing'));
});

test('the same bytes cannot be recorded again without what they inherit', () => {
  const { graph } = world();
  refuses('digest-already-recorded', () => graph.addAsset(asset('fresh', { digest: hex('crop') })));
  refuses('package-digest-mismatch', () => graph.addAsset(made('pack', 'package', [asset('photo')], { digest: hex('pack') })));
});

test('new terms end every grant that was given under the old ones', () => {
  const { graph, ask } = world();
  const t2 = { revision: 't2', digest: hex('t2'), label: null, attribution: null };
  assert.deepEqual(graph.replaceTerms('photo', t2).map((e) => e.approval), ['ok-show']);
  assert.deepEqual(codes(ask('photo', { action: 'preview' })), ['self:grant-revoked']);
  refuses('grant-terms-mismatch', () => graph.addGrant(grant('photo', { id: 'g-old' })));
  refuses('terms-superseded', () => graph.replaceTerms('photo', { ...t2, revision: 't1', digest: hex('photo terms') }));
  graph.addGrant(grant('photo', { id: 'g-new', termsRevision: 't2' }));
  assert.equal(ask('photo', { action: 'preview' }).allow, true);
});

test('a withdrawn source stops all that was made from it, and its bytes cannot return', () => {
  const { graph, ask } = world();
  graph.withdraw('photo');
  for (const id of ['photo', 'crop', 'show']) assert.equal(ask(id, { action: 'preview' }).allow, false);
  assert.equal(ask('font', { action: 'preview' }).allow, true);
  refuses('asset-withdrawn', () => graph.addAsset(asset('photo-again', { digest: hex('photo') })));
});

test('a cached preview is gone after a revocation, also when the cache was saved before it', () => {
  const { graph } = world();
  const r = { principal: 'member', project: 'synthetic', asset: 'crop', use: use({ action: 'preview' }) }, o = { ...r, asset: 'other' };
  const cache = new RightsCache<string>(graph);
  cache.put(r, 'pixels'); cache.put(o, 'other pixels');
  assert.equal(cache.get({ ...r, use: use({ action: 'third-party-inference' }) }), null);
  const saved = JSON.parse(JSON.stringify(cache.save()));
  graph.revokeGrant('g-photo');
  for (const c of [cache, new RightsCache<string>(graph, saved)]) {
    // A stranger gets nothing, and cannot empty the cache either.
    assert.equal(c.get({ ...o, principal: 'stranger' }), null);
    assert.deepEqual([c.get(r), c.get(o), c.size], [null, 'other pixels', 1]);
  }
  assert.equal(cache.put(r, 'again').allow, false);
  assert.equal(cache.size, 1);
});

test('a new grant cannot revive a preview made under a withdrawn grant', () => {
  const { graph } = world();
  const r = { principal: 'member', project: 'synthetic', asset: 'crop', use: use({ action: 'preview' }) };
  const unrelated = { ...r, asset: 'other' };
  const cache = new RightsCache<string>(graph);
  assert.equal(cache.put(r, 'old preview').allow, true);
  assert.equal(cache.put(unrelated, 'other preview').allow, true);
  const saved = cache.save();
  graph.revokeGrant('g-photo');
  graph.addGrant(grant('photo', { id: 'g-photo-new' }));
  assert.equal(graph.decide(r).allow, true);
  for (const c of [cache, new RightsCache(graph, saved)]) {
    assert.equal(c.get(r), null);
    assert.equal(c.get(unrelated), 'other preview');
    assert.equal(c.put(r, 'new preview').allow, true);
    assert.equal(c.get(r), 'new preview');
  }
});

const json = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

test('a restored backup honors everything denied since', () => {
  const { graph, clock } = world();
  const backup = json(graph.state());
  const late = made('late', 'crop', [asset('texture')]);
  graph.addAsset(late);
  graph.withdraw('photo');
  graph.replaceTerms('font', { revision: 't2', digest: hex('t2'), label: null, attribution: null });
  graph.addGrant(grant('texture', { id: 'no-texture', effect: 'prohibit', actions: ['commercial-use'] }));
  const back = RightsGraph.load({ policy, now: () => clock.now }, backup, json(graph.denials()));
  const at = (id: string, over = {}) => codes(back.decide({ principal: 'member', project: 'synthetic', asset: id, use: use({ action: 'preview', ...over }), take: 'take-1' }));
  assert.deepEqual(at('photo'), ['self:withdrawn']);
  assert.deepEqual(at('font'), ['self:grant-revoked']);
  assert.deepEqual(at('texture', { commercial: true }), ['self:prohibited']);
  assert.ok(at('show', { action: 'export' }).includes('self:acceptance-invalidated'));
  assert.deepEqual(at('other', { action: 'export' }), []);
  assert.equal(back.epoch, graph.epoch);
  refuses('terms-superseded', () => back.addGrant(grant('font', { id: 'g-old-text' })));
  refuses('grant-exists', () => back.addGrant(grant('photo', { id: 'no-texture' })));
  // The crop was recorded after the backup. It cannot come back as if it had no source.
  refuses('digest-already-recorded', () => back.addAsset(asset('late', { digest: late.digest })));
  back.addAsset(late);
});

test('old denials and damaged files are refused', () => {
  const { graph, clock } = world(), load = (s: unknown, d: unknown) => () => RightsGraph.load({ policy, now: () => clock.now }, s as never, d as never);
  const early = json(graph.denials());
  graph.revokeGrant('g-photo');
  const state = json(graph.state()), denials = json(graph.denials());
  refuses('denials-stale', load(state, early));
  refuses('rights-state-damaged', load({ ...state, epoch: 0 }, denials));
  refuses('rights-state-damaged', load(state, { ...denials, revokedGrants: [] }));
  refuses('rights-state-damaged', load(state, null));
  assert.doesNotThrow(load(state, denials));
});

test('malformed records and uses are refused', () => {
  const { graph, ask, show } = world(), photo = asset('x');
  for (const bad of [{ ...photo, extra: 1 }, { ...photo, digest: 'abc' }, { ...photo, classification: [] }, { ...photo, parents: ['a', 'a'] }]) refuses('asset-malformed', () => graph.addAsset(bad as Asset));
  refuses('terms-missing', () => graph.addAsset(asset('x', { terms: null })));
  refuses('grant-malformed', () => graph.addGrant(grant('photo', { id: 'x', recipients: ['*'] })));
  refuses('grant-malformed', () => graph.addGrant(grant('photo', { id: 'x', notBefore: 5, expiresAt: 5 })));
  refuses('grant-self-reviewed', () => graph.addGrant(grant('photo', { id: 'x', recordedBy: 'rights-reviewer' })));
  refuses('approval-malformed', () => graph.addApproval(approval(show, { id: 'x', expiresAt: Number.NaN })));
  assert.deepEqual(codes(ask('show', { recipient: '' })), ['self:malformed-use']);
});

test('attribution travels with everything made from the source', () => {
  const graph = new RightsGraph({ policy, now: () => 1 });
  const photo = asset('photo', { terms: { revision: 't1', digest: hex('t'), label: null, attribution: 'Photo: Example' } }), crop = made('crop', 'crop', [photo]), pkg = made('pack', 'package', [crop]);
  for (const a of [photo, crop, pkg]) graph.addAsset(a);
  assert.deepEqual(graph.attributions('pack'), ['Photo: Example']);
});

test('a source that is both packed as it is and cropped still needs the right to derive', () => {
  for (const first of ['photo', 'crop'] as const) {
    const graph = new RightsGraph({ policy, now: () => 1 }), photo = asset('photo'), crop = made('crop', 'crop', [photo]);
    const pkg = made('pack', 'package', first === 'photo' ? [photo, crop] : [crop, photo]), sheet = made('sheet', 'conversion', [pkg]);
    for (const a of [photo, crop, pkg, sheet]) graph.addAsset(a);
    graph.addGrant(grant('photo', { actions: ['preview'] }));
    for (const id of ['pack', 'sheet']) assert.deepEqual(codes(graph.decide({ principal: 'member', project: 'synthetic', asset: id, use: use({ action: 'preview' }) })), ['source:outside-grant']);
  }
  // Changed after it was packed: the change reaches through the package.
  const graph = new RightsGraph({ policy, now: () => 1 }), photo = asset('photo'), pkg = made('pack', 'package', [photo]), sheet = made('sheet', 'conversion', [pkg]);
  for (const a of [photo, pkg, sheet]) graph.addAsset(a);
  graph.addGrant(grant('photo', { actions: ['preview'] }));
  assert.equal(graph.decide({ principal: 'member', project: 'synthetic', asset: 'sheet', use: use({ action: 'preview' }) }).allow, false);
});

test('a prohibition lasts until its own end date', () => {
  const { graph, ask, clock } = world();
  graph.addGrant(grant('photo', { id: 'embargo', effect: 'prohibit', expiresAt: 200 }));
  assert.equal(ask('photo', { action: 'preview' }).allow, false);
  clock.now = 200;
  assert.equal(ask('photo', { action: 'preview' }).allow, true);
});

test('an event reports only approvals downstream of it, not others that lapsed for their own reasons', () => {
  const { graph, other } = world();
  graph.addApproval(approval(other, { id: 'ok-never-permitted', use: use({ venue: 'venue-nine' }) }));
  assert.deepEqual(graph.revokeGrant('g-photo').map((e) => e.approval), ['ok-show']);
});

test('naming the wrong project finds nothing, even for someone who may see both', () => {
  const graph = new RightsGraph({ policy: { decide: () => ({ allow: true, reason: 'test' }) }, now: () => 1 });
  graph.addAsset(asset('photo'));
  graph.addGrant(grant('photo'));
  assert.deepEqual(codes(graph.decide({ principal: 'member', project: 'private', asset: 'photo', use: use({ action: 'preview' }) })), ['self:not-visible']);
});

test('a revoked grant and a refused package stay so in a backup from before', () => {
  const { graph, clock, other } = world(), backup = json(graph.state());
  graph.revokeGrant('g-font');
  graph.addApproval(approval(other, { id: 'no', outcome: 'withdrawn' }));
  const back = RightsGraph.load({ policy, now: () => clock.now }, backup, json(graph.denials()));
  const at = (id: string, action: 'preview' | 'export') => codes(back.decide({ principal: 'member', project: 'synthetic', asset: id, use: use({ action }), take: 'take-1' }));
  assert.deepEqual(at('font', 'preview'), ['self:grant-revoked']);
  assert.deepEqual(at('other', 'export'), ['self:acceptance-refused']);
});
