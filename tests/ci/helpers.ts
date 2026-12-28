import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProductCi } from '../../src/ci/index.ts';
import type { BundleInput, ExpectedRun, ProductCi } from '../../src/ci/index.ts';
import { sha256 } from '../../src/policy/index.ts';
import { load } from '../admission/helpers.ts';
import { zip } from '../policy/helpers.ts';

export const REPO = 'Scenographist/scenographist';
export const SHA = 'a'.repeat(40);
const DEFAULT_SHA = SHA;
export const RUN = '4242424242';
export const WORKFLOW = '.github/workflows/ci.yml';

interface Raw {
  assertionId(suite: string, file: string, titlePath: readonly string[], occurrence?: number): string;
  assignmentDigest(total: number, assignment: readonly (readonly string[])[]): string;
  collectRun(transport: object, request: object): Promise<object>;
  writeCollection(dir: string, collection: object): string[];
}
type Json = Record<string, unknown>;
export type Outcome = 'passed' | 'skipped' | 'assertion-failure';

export interface Artifact { readonly name: string; readonly job: string; readonly members: Readonly<Record<string, Json | string>> }

/** `SHA` in here is the commit the evidence is about. */
export async function kit(SHA = DEFAULT_SHA) {
  const { product } = await load();
  const ci: ProductCi = await loadProductCi(product, (p) => readFileSync(p, 'utf8'));
  const raw: Raw = {
    ...(await product.load<Raw>('scripts/intelligence/schemas.mjs')), ...(await product.load<Raw>('scripts/ci/shards.mjs')), ...(await product.load<Raw>('scripts/intelligence/collector.mjs')),
  };
  const base = mkdtempSync(join(tmpdir(), 'sceno-ci-test-'));
  process.once('exit', () => rmSync(base, { recursive: true, force: true }));

  /** A test-events document whose tests are named t0, t1, … */
  const events = (suite: 'worker' | 'client', outcomes: readonly Outcome[], over: Json = {}, attempt = 1): Json => {
    const file = `${suite}/test/fixture/a.test.ts`;
    const list = outcomes.map((outcome, i) => ({ id: raw.assertionId(suite, file, [`t${i}`]), file, titlePath: [`t${i}`], occurrence: 1, outcome, durationMs: outcome === 'skipped' ? null : 1 })).sort((a, b) => (a.id < b.id ? -1 : 1));
    const n = (o: Outcome): number => outcomes.filter((x) => x === o).length;
    const state = n('assertion-failure') ? 'failed' : n('passed') ? 'passed' : 'skipped';
    return {
      schema: 'sceno.intelligence.test-events/v1', repository: REPO, testedSha: SHA, suite, run: { id: RUN, attempt, job: 'validate' },
      counts: { files: 1, assertions: outcomes.length, passed: n('passed'), skipped: n('skipped'), todo: 0, assertionFailures: n('assertion-failure'), setupFailures: 0, setupBlocked: 0 },
      files: [{ file, outcome: state }], events: list, check: { ok: true, problems: [] }, ...over,
    };
  };
  // As many parts as the product's own workflow has: two at the pin, and three on its main since then.
  const slots = Array.from({ length: ci.shardTotal }, (_, i) => i + 1), planned = slots.map((s) => (s === 1 ? ['aa-01|', 'bb-02|'] : [`cc-0${s + 1}|`]));
  const receipt = (slot: number, kind: 'passed' | 'skipped' | 'failed' = 'passed', over: Json = {}, attempt = 1): Json => {
    const ids = planned[slot - 1]!;
    const n = (k: typeof kind): number => (k === kind ? ids.length : 0);
    return {
      schema: 'sceno.intelligence.browser-receipt/v1', repository: REPO, testedSha: SHA, run: { id: RUN, attempt, job: 'studio-e2e-shard' },
      shard: { slot, total: slots.length, planDigest: raw.assignmentDigest(slots.length, planned) }, outcome: kind === 'failed' ? 'failed' : 'passed',
      counts: { tests: ids.length, results: ids.length, retries: 0, passed: n('passed'), failed: n('failed'), timedOut: 0, skipped: n('skipped'), interrupted: 0, unknown: 0, notRun: 0, expectedFailed: 0 },
      flaky: 0, check: kind === 'failed' ? { ok: false, problems: [{ code: 'outcome-failed', id: ids[0] }] } : { ok: true, problems: [] }, planned: ids, completed: ids, ...over,
    };
  };

  const good = (attempt = 1): Artifact[] => [
    { name: 'intelligence-tests', job: 'validate', members: { 'test-events-worker.json': events('worker', ['passed', 'skipped'], {}, attempt), 'test-events-client.json': events('client', ['passed'], {}, attempt) } },
    ...slots.map((s) => ({ name: `intelligence-e2e-${s}`, job: 'studio-e2e-shard', members: { [`browser-receipt-${s}.json`]: receipt(s, 'passed', {}, attempt) } })),
  ];

  let seq = 0;
  /**
   * Runs the product's real collector and writer over in-memory artifacts.
   * Returns the delivery directory and the manifest digests a trusted source would hold.
   */
  const deliver = async (artifacts: readonly Artifact[], o: { attempt?: number; root?: string; expected?: readonly Artifact[]; event?: string; headRepository?: string; status?: string; conclusion?: string | null } = {}) => {
    const attempt = o.attempt ?? 1;
    const root = o.root ?? join(base, `d${seq++}`);
    const build = (a: Artifact) => {
      const members = Object.entries(a.members).map(([path, v]) => ({ name: path, data: Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)) })).sort((x, y) => (x.name < y.name ? -1 : 1));
      const manifest = {
        schema: 'sceno.intelligence.manifest/v1', repository: REPO, testedSha: SHA, workflow: { path: WORKFLOW, runId: RUN, runAttempt: attempt, job: a.job }, artifact: { name: a.name },
        members: members.map((m) => ({ path: m.name, size: m.data.length, sha256: sha256(m.data) })),
      };
      return { bytes: zip([...members, { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }]), digest: ci.recordDigest(manifest) };
    };
    const built = artifacts.map((a) => ({ a, ...build(a) }));
    const trusted = Object.fromEntries((o.expected ?? artifacts).map((a) => [a.name, { manifestDigest: build(a).digest, job: a.job }]));
    const meta = { id: Number(RUN), run_attempt: attempt, path: WORKFLOW, head_sha: SHA, event: o.event ?? 'push', status: o.status ?? 'completed', conclusion: o.conclusion === undefined ? 'success' : o.conclusion, repository: { full_name: REPO }, head_repository: { full_name: o.headRepository ?? REPO } };
    const transport = {
      getJson: async (path: string) => (path.includes('/artifacts?') ? { total_count: built.length, artifacts: built.map((b, i) => ({ id: i + 1, name: b.a.name, size_in_bytes: b.bytes.length, expired: false, digest: `sha256:${sha256(b.bytes)}`, workflow_run: { id: Number(RUN), head_sha: SHA } })) } : meta),
      getZip: async (path: string) => built[Number(/artifacts\/(\d+)\/zip/.exec(path)![1]) - 1]!.bytes,
    };
    raw.writeCollection(root, await raw.collectRun(transport, { repository: REPO, runId: RUN, attempt, expect: trusted }));
    return { root, dir: join(root, RUN, String(attempt)), digests: Object.fromEntries(Object.entries(trusted).map(([k, v]) => [k, v.manifestDigest])) };
  };

  const needs: Json = Object.fromEntries([...ci.gate({}, 'push').rows].filter((r) => r.job !== '(route)').map((r) => [r.job, { result: 'success', outputs: r.job === 'changes' ? { full: 'true' } : {} }]));
  const input = (digests: Readonly<Record<string, string>>, deliveries: readonly string[], over: Partial<ExpectedRun> = {}, more: Partial<BundleInput> = {}): BundleInput => ({
    expected: {
      repository: REPO, headSha: SHA, testedSha: SHA, workflow: WORKFLOW, runId: RUN, attempt: 1, synthetic: false, event: 'push',
      artifacts: [
        { name: 'intelligence-tests', job: 'validate', kind: 'vitest', manifestDigest: digests['intelligence-tests'] ?? 'f'.repeat(64) },
        ...slots.map((shard) => ({ name: `intelligence-e2e-${shard}`, job: 'studio-e2e-shard', kind: 'browser' as const, shard, manifestDigest: digests[`intelligence-e2e-${shard}`] ?? 'f'.repeat(64) })),
      ], ...over,
    },
    deliveries, gateNeeds: { runId: over.runId ?? RUN, attempt: over.attempt ?? 1, testedSha: over.testedSha ?? SHA, needs }, sideRecords: [], ...more,
  });
  return { ci, events, receipt, good, deliver, input, needs, base, browserTests: planned.flat().length };
}
