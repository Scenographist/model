// A real dossier under real rights rules, on a synthetic scene: what a withdrawal does to it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filesOf, recordHandoff, type Dossier, type RecordInput } from '../../../src/production/handoff/index.ts';
import { Downstream } from '../../../src/production/rights/downstream.ts';
import { RightsGraph } from '../../../src/production/rights/graph.ts';
import { contract, needsProduct } from '../../scene/support.ts';
import { exhibition, project, records } from '../../scene/graph/support.ts';
import { everything } from '../../scene/query/support.ts';
import { approval, asset, grant, hex, made, use } from '../rights/helpers.ts';

const PROJECT = 'project-1', A = 'users/u1/a.glb', B = 'users/u1/b.glb';
async function hall(used: readonly string[] = [A]) {
  const clock = { now: 100 }, policy = { decide: (r: { principal: string }) => ({ allow: r.principal === 'reader-1', reason: 'test' }) }, rights = new RightsGraph({ policy, now: () => clock.now });
  const [a, b] = ['a', 'b'].map((id) => asset(id, { project: PROJECT })), packs = [made('pack-a', 'package', [a!], { project: PROJECT }), made('pack-b', 'package', [b!], { project: PROJECT })];
  for (const x of [a!, b!, ...packs]) rights.addAsset(x);
  for (const x of [a!, b!]) rights.addGrant(grant(x.id));
  for (const p of packs) rights.addApproval(approval(p));
  const live = exhibition(4, (s) => { for (const [i, file] of used.entries()) (s.objects.find((o) => o.id === ['plinth-a', 'plinth-b'][i])! as unknown as { asset: string }).asset = file; });
  const graph = await project(records({ live })), c = await contract(), kept = new Downstream<Dossier>(rights, filesOf);
  const cleared = (id: string, over = {}) => ({ sha256: hex(id), rests: { asset: `pack-${id}`, digest: packs[id === 'a' ? 0 : 1]!.digest, use: use(over), take: 'take-1' } });
  const go = (over: Partial<RecordInput> = {}) => recordHandoff(c, graph, live, everything, rights, kept, { id: 'h', purpose: 'workshop', principal: 'reader-1', formats: ['glb'], files: { [A]: cleared('a'), [B]: cleared('b') }, ...over });
  return { rights, clock, policy, kept, cleared, go, read: (id = 'h', who = 'reader-1') => kept.read(PROJECT, id, who) };
}

test('a withdrawn source takes the handoff with it, and leaves another alone', needsProduct, async () => {
  const w = await hall(), d = w.go();
  assert.deepEqual([d.assets.map((a) => [a.file, a.rights]), d.status], [[[A, 'allowed']], 'for-review']);
  assert.deepEqual(w.read(), d);
  assert.equal(w.read('h', 'somebody'), null);
  const saved = w.kept.save(), backup = structuredClone(w.rights.state());
  w.rights.withdraw('b'); assert.deepEqual(w.read(), d, 'the scene does not use b');
  w.rights.withdraw('a'); assert.equal(w.read(), null);
  const back = RightsGraph.load({ policy: w.policy, now: () => w.clock.now }, backup, w.rights.denials());
  assert.equal(new Downstream(back, filesOf, saved).read(PROJECT, 'h', 'reader-1'), null, 'an old backup does not bring it back');
});

test('no handoff is recorded with a file that is not cleared', needsProduct, async () => {
  const w = await hall([A, B]), { cleared } = w, refused = (code: string, files: RecordInput['files']) => { assert.throws(() => w.go({ files }), { code }); assert.equal(w.read(), null); };
  refused('files-not-cleared', { [A]: cleared('a') });
  refused('files-not-cleared', { [A]: cleared('a'), [B]: cleared('b', { action: 'preview' }) });
  refused('files-not-cleared', { [A]: cleared('a'), [B]: cleared('b', { venue: 'v2' }) });
  // The package is cleared, but these bytes are not in it.
  refused('file-not-listed', { [A]: cleared('a'), [B]: { ...cleared('b'), sha256: hex('other') } });
  w.clock.now = 5_000; refused('files-not-cleared', { [A]: cleared('a'), [B]: cleared('b') });
  const bare = await hall([]); assert.throws(() => bare.go(), { code: 'nothing-to-record' });
});
