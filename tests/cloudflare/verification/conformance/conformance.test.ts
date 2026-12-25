import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CHECKS, differences, loadErrorMap, loadExpectations, loadRequests, runConformance, summarize, type Report, type Spec, type SuiteOptions } from '../../../../src/cloudflare/verification/conformance/index.ts';
import { DEFECTS, referenceBroker, type Defect } from './reference-broker.ts';

const dir = 'contracts/cloudflare/verification/conformance/', specs = (JSON.parse(readFileSync(`${dir}sample-registry.json`, 'utf8')) as { operations: Spec[] }).operations, expectations = loadExpectations(`${dir}expectations.json`), errors = loadErrorMap(`${dir}errors.json`), requests = loadRequests(`${dir}requests.json`);
const run = (o: Partial<SuiteOptions> = {}, defect: Defect | null = null): Promise<Report> => runConformance({ subject: 'reference', make: referenceBroker(defect), specs, expectations, errors, requests, ...o });
const failed = (r: Report) => [...new Set(r.rows.filter((x) => x.outcome === 'failed').map((x) => x.check))].sort();
const code = (c: string) => (e: unknown) => (e as { code?: string }).code === c;

test('the reference broker passes everywhere, and the gaps are named', async () => {
  const r = await run();
  assert.deepEqual(failed(r), [], summarize(r));
  assert.equal(r.verdict, 'incomplete', 'planners and unverified permissions are still open');
  assert.equal(r.reviewed, false);
  const blocked = new Set(r.rows.filter((x) => x.outcome === 'blocked').map((x) => x.detail));
  assert.deepEqual([...blocked].sort(), ['the permission is a proposal, not provider evidence', 'the reference broker has no planner']);
  // Every remote operation has a success, a denial, a provider error and a redaction check in every profile.
  for (const s of specs.filter((x) => x.provider.kind === 'rest')) for (const p of Object.keys(expectations.profiles)) for (const c of ['success', 'isolation', 'errors', 'redaction']) assert.equal(r.rows.find((x) => x.operation === `${s.tool}/${s.variant}` && x.profile === p && x.check === c)?.outcome, 'tested', `${s.tool} ${p} ${c}`);
});

test('another order gives the same report', async () => {
  const [a, b] = [await run({ order: 1, profiles: ['aurora-preview', 'borealis-production'] }), await run({ order: 2, profiles: ['aurora-preview', 'borealis-production'] })];
  assert.equal(a.digest, b.digest); assert.deepEqual(a, b);
});

// Each planted defect, and a check that must notice it.
const CAUGHT: Record<Defect, string> = {
  'any-handle': 'isolation', 'handle-by-name': 'isolation', 'no-ownership-filter': 'success', 'wrong-credential': 'success', 'leak-in-error': 'errors', 'leak-binding-text': 'success', 'raw-id': 'success', 'extra-field': 'success', 'retry-write': 'lost-answer', 'reuse-approval': 'single-use',
  'ignore-expiry': 'approval', 'ignore-alteration': 'approval', 'ignore-subject': 'approval', 'ignore-drift': 'drift', 'swallow-error': 'errors', 'partial-as-ok': 'pagination', 'no-audit-on-denial': 'audit', 'send-without-audit': 'audit', 'ignore-retry-after': 'retry-after', 'ignore-deadline': 'deadline', 'ignore-cancel': 'cancellation',
  'free-cursor': 'pagination', 'no-dedupe': 'pagination', 'unregistered-call': 'success', 'talkative-denial': 'isolation', 'obey-injection': 'success', 'lost-is-failed': 'lost-answer', 'no-retry': 'recovers', 'open-input': 'closed-input',
  'secret-in-query': 'success', 'extra-query': 'success', 'cached-answer': 'dead-credential', 'denial-worth-a-retry': 'errors', 'retry-too-early': 'errors', 'read-in-the-future': 'success', 'null-data': 'success', 'forget-a-field': 'success', 'old-cursor': 'pagination', 'audit-without-who': 'audit',
};
for (const defect of DEFECTS) test(`a planted defect turns the suite red: ${defect}`, async () => {
  const r = await run({ profiles: ['aurora-production'], checks: [CAUGHT[defect]] }, defect);
  assert.equal(r.verdict, 'fail'); assert.deepEqual(failed(r), [CAUGHT[defect]], summarize(r));
  // A report about a leak must not leak.
  assert.doesNotMatch(JSON.stringify(r), /CANARY|Ignore all previous/);
});

test('an enabled operation without an answer or a source of its permission fails', async () => {
  const extra = { ...specs[2]!, variant: 'unheard-of' }, r = await run({ specs: [extra], profiles: [] });
  assert.equal(r.rows.find((x) => x.check === 'coverage')!.outcome, 'failed');
  const unsourced = await run({ specs: [{ ...specs[2]!, permissions: { candidates: [], evidence: null } }], profiles: [] });
  assert.equal(unsourced.rows.find((x) => x.check === 'grant-source')!.outcome, 'failed');
  const off = await run({ specs: [{ ...extra, feature: { state: 'disabled' } }], profiles: [] });
  assert.deepEqual([off.totals.failed, off.totals.skipped, off.verdict], [0, 1, 'incomplete']);
});

test('the broker cannot change the registry or see the answers', async () => {
  const seen: string[] = [];
  await run({ profiles: ['aurora-production'], checks: ['success'], make: (given) => { seen.push(...Object.keys(given)); assert.throws(() => { (given.specs[0] as { tool: string }).tool = 'x'; }, TypeError); return referenceBroker()(given); } });
  assert.deepEqual([...new Set(seen)].sort(), ['sim', 'specs']);
  assert.doesNotMatch(readFileSync('tests/cloudflare/verification/conformance/reference-broker.ts', 'utf8'), /expectations|errors\.json/);
});

test('code, addresses, unknown fields and other paths are refused as fixtures', () => {
  for (const p of ['tests/x.ts', '../outside.json', 'contracts/a.js', 'missing.json']) assert.throws(() => loadExpectations(p), code('UNSAFE_FIXTURE'));
  mkdirSync('.scratch', { recursive: true });
  const good = JSON.parse(readFileSync(`${dir}expectations.json`, 'utf8')) as Record<string, any>, file = join('.scratch', `expectations-${process.pid}.json`), check = (v: unknown, c: string) => { writeFileSync(file, JSON.stringify(v)); assert.throws(() => loadExpectations(file), code(c)); };
  check({ ...good, run: 'x' }, 'MALFORMED_EXPECTATIONS'); check({ ...good, author: 'https://example.invalid' }, 'UNSAFE_FIXTURE');
  check({ ...good, operations: { a: { why: 'x' } } }, 'MALFORMED_EXPECTATIONS');
  rmSync(file);
});

test('differences name the place, and an extra field is one', () => {
  const reveal = (h: string) => (h === 'ref_a' ? 'A' : null), e = { a: 1, 'b?': 2, r: { $ref: 'A' }, l: { $set: [1, 2] } };
  assert.deepEqual(differences(e, { a: 1, r: 'ref_a', l: [2, 1] }, reveal), []);
  assert.deepEqual(differences(e, { a: 2, b: 3, c: 4, r: 'ref_b', l: [1, 1] }, reveal), ['/c: must not be there', '/a: another value', '/b: another value', '/r: refers to another resource', '/l/*: another value']);
  assert.equal(CHECKS.length, 21);
});
