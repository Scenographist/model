/**
 * Compares `product.ts` with the product's own code at the pinned commit. The
 * code is read from Git objects of the clone in SCENO_PRODUCT_PATH, compiled into
 * a temporary folder and imported. Nothing in the product is changed, and its
 * modules open no connection. Without a clone the test is skipped, visibly.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { sha256 } from '../../../../src/core/digest.ts';
import { git, requireCommit } from '../../../../src/product/git.ts';
import { PRODUCT_SHA } from '../../../../src/product/pin.ts';
import { canonical, HEALTH_CODES, isReceipt, migrationState, qualify, receiptDigest, releasePair, sealReceipt, simulatedEvidence, type Receipt, type ReleaseRecord } from '../../../../src/cloudflare/changes/dev-release/index.ts';
import { D1, DURABLE_OBJECTS, health, identity, record } from '../../../../src/cloudflare/changes/dev-release/testing.ts';

const product = process.env['SCENO_PRODUCT_PATH'];
const skip = product ? false : 'set SCENO_PRODUCT_PATH to a clone of the product';
const dir = mkdtempSync(join(tmpdir(), 'sceno-conformance-'));
after(() => rmSync(dir, { recursive: true, force: true }));

interface ProductReceipts {
  validateReceipt(v: unknown): string[]; receiptDigest(v: unknown): string; canonical(v: unknown): string; HEALTH_CODES: readonly string[]; migrationState(a: unknown, b: unknown): unknown;
  identityReceipt(commit: string, build: unknown, history: unknown): Receipt; rollbackReceipt(a: unknown, b: unknown): Receipt;
}
const FILES = ['scripts/deployment/receipt.ts', 'scripts/deployment/release-evidence.ts', 'scripts/deployment/history.ts', 'scripts/deployment/smoke.ts', 'scripts/deployment/build-manifest.ts', 'scripts/deployment/release-build.ts', 'scripts/deployment/release-probe.ts', 'shared/release.ts'];

async function load(): Promise<{ receipt: ProductReceipts; evidence: { simulatedReleaseEvidence(r: unknown): unknown }; release: { releasePair(a: unknown, b: unknown): { state: string; reason: string } } }> {
  requireCommit(product as string, PRODUCT_SHA);
  for (const f of FILES) {
    const blob = git(product as string, ['cat-file', 'blob', `${PRODUCT_SHA}:${f}`]);
    assert.equal(blob.status, 0, `${f} is at the pin`);
    const js = ts.transpileModule(blob.stdout.toString('utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText
      // Only what these files need to load. The parser of TOML and the CI member check are not called.
      .replace(/from (["'])(\.[^"']*?)(?:\.mjs)?\1/g, (_m, _q, path: string) => `from "${path}.mjs"`).replace(/from "smol-toml"/, 'from "./absent.mjs"');
    const at = join(dir, f.replace(/\.ts$/, '.mjs'));
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, js);
  }
  mkdirSync(join(dir, 'scripts/intelligence'), { recursive: true });
  const absent = 'const no = () => { throw new Error("not part of this test"); };\n';
  writeFileSync(join(dir, 'scripts/deployment/absent.mjs'), `${absent}export const parse = no;`);
  writeFileSync(join(dir, 'scripts/intelligence/verified-member.mjs'), `${absent}export const verifiedJsonMember = no;`);
  const from = (f: string): Promise<unknown> => import(pathToFileURL(join(dir, f)).href);
  return { receipt: await from('scripts/deployment/receipt.mjs') as never, evidence: await from('scripts/deployment/release-evidence.mjs') as never, release: await from('shared/release.mjs') as never };
}

/** Every single change of a document: another value, a missing field, an extra field, each sealed again and not. */
function variants(doc: Receipt): unknown[] {
  const out: unknown[] = [null, [], 'x', doc, { ...doc, extra: 1 }];
  const odd = [null, '', 'x', -1, 1.5, 0, 3, true, false, [], {}, ['same-release'], ['x', 'a'], 'blocked', 'code-only', 'passed', 'failed', 'unknown', 'incompatible', 'SMOKE_HEALTH', 'not-run', 'a'.repeat(64), 'live', '0001_a.sql', ['0001_a.sql']];
  const walk = (path: readonly string[], value: unknown): void => {
    const set = (next: unknown): unknown => {
      const copy = structuredClone(doc) as unknown as Record<string, unknown>;
      let at = copy;
      for (const p of path.slice(0, -1)) at = at[p] as Record<string, unknown>;
      const key = path.at(-1) as string;
      if (next === undefined) delete at[key]; else at[key] = next;
      return copy;
    };
    if (path.length) for (const v of [undefined, ...odd]) { const x = set(v) as Record<string, unknown>; out.push(x, { ...x, digest: receiptDigest(x) }); }
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) for (const [k, v] of Object.entries(value)) walk([...path, k], v);
  };
  walk([], doc);
  return out;
}

test('receipts, evidence and the release pair agree with the product at the pin', { skip }, async () => {
  const p = await load();
  assert.deepEqual([...HEALTH_CODES].sort(), [...p.receipt.HEALTH_CODES].sort());
  const mine = identity();
  assert.deepEqual(p.receipt.identityReceipt(mine.commit, mine.build, { d1: D1, durableObjects: DURABLE_OBJECTS }), mine);
  assert.deepEqual(p.receipt.migrationState(D1, DURABLE_OBJECTS), migrationState(D1, DURABLE_OBJECTS));
  assert.equal(p.receipt.canonical({ 10: 1, 9: [null, { b: 1, a: 'é' }] }), canonical({ 10: 1, 9: [null, { b: 1, a: 'é' }] }));

  const old = { identity: identity('1'.repeat(40), D1.slice(0, 1)), d1: D1.slice(0, 1), durableObjects: DURABLE_OBJECTS };
  const now = { identity: mine, d1: D1, durableObjects: DURABLE_OBJECTS };
  const docs = [mine, health(mine.digest), health(mine.digest, { outcome: 'failed', code: 'SMOKE_HEALTH' }), p.receipt.rollbackReceipt(now, old), p.receipt.rollbackReceipt(now, now)];
  let [accepted, refused] = [0, 0];
  for (const doc of docs) for (const v of variants(doc)) {
    const kind = (v as { kind?: Receipt['kind'] } | null)?.kind as Receipt['kind'];
    const theirs = p.receipt.validateReceipt(v).length === 0;
    assert.equal(isReceipt(v, kind), theirs, `${JSON.stringify(v)} ${p.receipt.validateReceipt(v).join()}`);
    if (theirs) accepted += 1; else refused += 1;
  }
  assert.ok(accepted > 20 && refused > 1000, `${accepted} accepted, ${refused} refused`);
  for (const doc of docs) assert.deepEqual(p.evidence.simulatedReleaseEvidence(doc), simulatedEvidence(doc));

  const values: Partial<ReleaseRecord>[] = [{}, { artifactId: null }, { revision: null }, { builtAt: null }, { apiContract: null }, { apiContract: 'scenographist.api/v2' }, { capabilityContract: null }, { capabilityContract: 'scenographist.capabilities/v2' }, { apiContract: '' }, { revision: undefined as never }, { capabilityContract: undefined as never, builtAt: '' }];
  for (const a of values) for (const b of values) {
    const [f, x] = [record('frontend', undefined, a), record('api', undefined, b)];
    const { state, reason } = p.release.releasePair(f, x);
    assert.deepEqual(releasePair(f, x), { state, reason });
  }
});

test('the verdict on a health result is never better than the evidence', () => {
  const h = health(sha256('x'));
  assert.equal(qualify(h), 'verified');
  for (const change of [{ releasePair: 'unknown' as const }, { releasePair: null }, { checks: { ...h.checks, hydration: 'not-run' as const } }]) assert.equal(qualify(health(h.release, change)), 'inconclusive');
  assert.equal(qualify(health(h.release, { releasePair: 'incompatible' })), 'failed');
  assert.ok(!isReceipt(sealReceipt({ ...h, origin: 'https://live.example' }), 'health'), 'a receipt about a live origin is not accepted');
});
