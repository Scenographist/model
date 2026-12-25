import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { admissionFrom, policyFrom, type KnowledgeReaderLike, type PolicyEngineLike } from '../../src/research/authority.ts';
import { sha256 } from '../../src/research/canonical.ts';
import { admitted, allowed, type PolicyRequest } from '../../src/research/ports.ts';
import { RightsGraph } from '../../src/production/rights/graph.ts';
import { asset, grant, use } from '../production/rights/helpers.ts';

const DIGEST = sha256('asset'), SHA = 'a'.repeat(40);
const ask = (over: Partial<PolicyRequest> = {}): PolicyRequest => ({ principal: 'agent-one', project: 'stage-one', classification: ['public'], purpose: 'retrieval', operation: 'read', origin: 'symbol', subject: DIGEST, now: 0, ...over });

test('the engine gets the digest, and none of what the caller says about the asset', () => {
  const seen: object[] = [], engine: PolicyEngineLike = { decide: (r) => { seen.push(r); return { allow: true, reason: 'allowed' }; } }, policy = policyFrom(engine, 'content');
  for (const operation of ['read', 'index', 'parse', 'decode', 'retrieve'] as const) assert.equal(allowed(policy, ask({ operation })), true);
  assert.deepEqual(seen.map((r) => (r as { operation: string }).operation), ['source-read', 'source-read', 'file-parse', 'asset-process', 'model-input']);
  assert.deepEqual(seen[0], { principal: 'agent-one', project: 'stage-one', purpose: 'retrieval', operation: 'source-read', destination: 'host-local', assets: [DIGEST], instructionOrigin: 'content' });
  // Neither an export nor an unknown operation reaches the engine.
  for (const operation of ['export', 'toString'] as never[]) assert.equal(allowed(policy, ask({ operation })), false);
  assert.equal(seen.length, 5);
});

test('a revocation raises the epoch before a cached answer could be used', () => {
  let live = 4, last = 0;
  const reader: KnowledgeReaderLike = { epoch: () => last, read: () => { last = live; }, check: () => { last = live; return { granted: true, epoch: live, reason: 'admitted' }; } };
  const port = admissionFrom(reader, { project: 'stage-one', testedSha: SHA, consumer: 'agent-one' }), query = { subjectDigest: DIGEST, project: 'stage-one', purpose: 'retrieval', now: 0 } as const;
  const epoch = port.epoch();
  assert.deepEqual([epoch, admitted(port, query, epoch)], [4, true]);
  live = 5;
  assert.equal(admitted(port, query, epoch), false);
  assert.equal(port.epoch(), 5);
});

const ENGINE = join(import.meta.dirname, '../../src/policy/index.ts');
test('with the policy engine of #5: its own record decides, not the caller', async (t) => {
  if (!existsSync(ENGINE)) return t.skip('src/policy (#5) is not on this branch yet');
  const { PolicyEngine } = await import(pathToFileURL(ENGINE).href);
  const now = 1_000, engine = new PolicyEngine({ operators: [{ id: 'registrar', kind: 'service' }], clock: () => now, isolationAvailable: () => true });
  const policy = policyFrom(engine, 'operator'), facts = { project: 'stage-one', origin: 'synthetic-fixture', synthetic: true, inspection: 'clean', rights: null }, secret = sha256('secret');
  engine.registerAsset('registrar', { ...facts, digest: DIGEST, classification: ['internal'] });
  engine.registerAsset('registrar', { ...facts, digest: secret, classification: ['confidential'] });
  assert.equal(allowed(policy, ask()), false);
  for (const purpose of ['retrieval', 'inspection']) engine.grant('registrar', { id: `grant-${purpose}`, principal: 'agent-one', project: 'stage-one', purpose, operations: ['source-read', 'model-input', 'file-parse'], expiresAt: 2_000 });
  assert.equal(allowed(policy, ask({ operation: 'retrieve' })), true);
  assert.equal(allowed(policy, ask({ operation: 'parse', purpose: 'reconciliation' })), true);
  assert.equal(allowed(policy, ask({ operation: 'retrieve', subject: secret, classification: ['public'] })), false);
  assert.equal(allowed(policy, ask({ subject: sha256('unknown') })), false);
  assert.equal(allowed(policyFrom(engine, 'content'), ask()), false);

  // The same engine behind the rights graph: policy opens the door, and the terms still decide.
  const graph = new RightsGraph({ policy, now: () => now }), preview = use({ action: 'retrieve' });
  graph.addAsset(asset('photo', { project: 'stage-one', digest: DIGEST }));
  const decide = () => graph.decide({ principal: 'agent-one', project: 'stage-one', asset: 'photo', use: preview });
  assert.deepEqual(decide().findings, [{ reason: 'no-grant', where: 'self' }]);
  graph.addGrant(grant('photo', { expiresAt: 5_000 }));
  assert.equal(decide().allow, true);
  engine.withdrawAsset('registrar', 'stage-one', DIGEST);
  assert.deepEqual(decide().findings, [{ reason: 'not-visible', where: 'self' }]);
});
