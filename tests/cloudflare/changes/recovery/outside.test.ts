/**
 * Two comparisons with code that this issue did not write: `rollbackReceipt` of
 * the product at the pinned commit, read from Git objects in SCENO_PRODUCT_PATH,
 * and the simulator of #74. Each is skipped, visibly, when its other side is absent.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { sha256 } from '../../../../src/core/digest.ts';
import { git, requireCommit } from '../../../../src/product/git.ts';
import { PRODUCT_SHA } from '../../../../src/product/pin.ts';
import { D1, DURABLE_OBJECTS } from '../../../../src/cloudflare/changes/dev-release/testing.ts';
import type { ApiAnswer, Transport } from '../../../../src/cloudflare/changes/planner/index.ts';
import { rollbackReceipt } from '../../../../src/cloudflare/changes/recovery/index.ts';
import { ACCOUNT, pack, PROJECT_NAME, RecoveryWorld, SCRIPT } from '../../../../src/cloudflare/changes/recovery/testing.ts';
import { again, baseline, release, rollback, run } from './helpers.ts';

const product = process.env['SCENO_PRODUCT_PATH'];
const dir = mkdtempSync(join(tmpdir(), 'sceno-recovery-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('a rollback receipt is the one the product writes', { skip: product ? false : 'set SCENO_PRODUCT_PATH to a clone of the product' }, async () => {
  requireCommit(product as string, PRODUCT_SHA);
  for (const f of ['receipt', 'history', 'build-manifest']) {
    const blob = git(product as string, ['cat-file', 'blob', `${PRODUCT_SHA}:scripts/deployment/${f}.ts`]);
    assert.equal(blob.status, 0);
    const js = ts.transpileModule(blob.stdout.toString('utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    // The smoke test and the parser of TOML are not called here.
    writeFileSync(join(dir, `${f}.mjs`), js.replace(/from "\.\/(history|build-manifest)"/g, 'from "./$1.mjs"').replace(/from "(\.\/smoke|\.\/release-build|\.\.\/\.\.\/shared\/release|smol-toml)"/g, 'from "./absent.mjs"'));
  }
  writeFileSync(join(dir, 'absent.mjs'), 'const no = () => { throw new Error("not part of this test"); };\nexport { no as parse, no as buildRelease, no as SmokeError, no as smoke };\nexport const [SMOKE_MESSAGES, RELEASE_CONTRACT] = [{}, ""];\n');
  const theirs = await import(pathToFileURL(join(dir, 'receipt.mjs')).href) as { rollbackReceipt(a: object, b: object): object };
  const more = { name: '0003_third.sql', sha256: sha256('three') };
  const d1s = [D1, [...D1, more], [more, ...D1], [], D1.slice(1), [{ ...D1[0] as (typeof D1)[number], sha256: sha256('edited') }, ...D1.slice(1)]];
  const classes = [DURABLE_OBJECTS, [...DURABLE_OBJECTS, { tag: 'v3' }], DURABLE_OBJECTS.slice(1), [], [{ tag: 'v0' }, ...DURABLE_OBJECTS.slice(1)]];
  const packs = [1, 2].flatMap((n) => d1s.flatMap((d1) => classes.map((c) => pack({ n, d1, classes: c }))));
  const verdicts = new Set<string>();
  for (const a of packs) for (const b of packs) {
    const mine = rollbackReceipt(a, b);
    const side = (p: typeof a): object => ({ identity: p.identity, d1: p.d1, durableObjects: p.classes });
    assert.deepEqual(mine, theirs.rollbackReceipt(side(a), side(b)));
    verdicts.add(mine.reasons.join(' '));
  }
  assert.ok(verdicts.size >= 8, `${verdicts.size} kinds of answer`);
});

const at = new URL('../../../../src/cloudflare/verification/simulator/index.ts', import.meta.url);
interface Sim {
  readonly transport: Transport; settle<T>(p: Promise<T>): Promise<T>; readonly effects: readonly { readonly effect: { readonly kind: string } | null }[];
  credentials: { resolve(ref: string): { ref: string; secret: string } | null }; resources(filter: object): readonly { id: string; accountId: string; data: Record<string, unknown> }[];
}
/** It keeps no content of a version and writes no build note, so only the calls themselves are compared. */
test('the calls of a release and its rollback are accepted by the simulator of issue 74', { skip: existsSync(at) ? false : 'the simulator of #74 is not on this branch' }, async () => {
  const w = new RecoveryWorld();
  const good = await baseline(w);
  await release(w, { n: 2 }, good);
  let back = await rollback(w, good);
  await run(w, back);
  back = await again(w, back);
  await run(w, back);
  const { Simulator } = await import(at.href) as { Simulator: new (o: object) => Sim };
  const sim = new Simulator({ seed: 7 });
  const credential = sim.credentials.resolve('aurora-development-write');
  const of = (kind: string): ReturnType<Sim['resources']> => sim.resources({ kind, tenant: 'aurora', environment: 'development' });
  const [worker, site] = [of('worker')[0], of('pages')[0]];
  assert.ok(credential && worker && site);
  const ids: [string, string][] = [[ACCOUNT, worker.accountId], [SCRIPT, String(worker.data['name'])], [PROJECT_NAME, String(site.data['name'])], [w.version1, String(of('version')[0]?.id)], [w.lab.versions[0]?.id ?? '', String(of('version')[1]?.id)], [w.site1, String(of('pages-deployment')[0]?.id)]];
  const swap = (text: string): string => ids.reduce((t, [a, b]) => t.replaceAll(a, b), text);
  const seen = new Set<string>();
  for (const l of w.lab.log) {
    const path = swap(l.path);
    // A list of its project and not of production: the simulator takes the same page numbers.
    const answer: ApiAnswer = await sim.settle(sim.transport.send({ operationId: l.operationId, method: l.method as 'GET', path, ...(l.body ? { body: JSON.parse(swap(JSON.stringify(l.body))) } : {}) }, { credential, requestId: 'conformance', timeoutMs: 5_000 }));
    assert.equal(answer.status, 200, `${l.method} ${path}: ${answer.body}`);
    seen.add(`${l.method} ${l.path.split('/').slice(3).map((s) => (/^[0-9a-f-]{36}$/.test(s) ? '{id}' : s)).join('/')}`);
  }
  assert.deepEqual([...seen].sort(), [
    'GET pages/projects/lab-web', 'GET pages/projects/lab-web/deployments', 'GET workers/scripts/lab-api/deployments', 'GET workers/scripts/lab-api/versions', 'GET workers/scripts/lab-api/versions/{id}',
    'POST pages/projects/lab-web/deployments/{id}/rollback', 'POST workers/scripts/lab-api/deployments',
  ]);
  assert.deepEqual(sim.effects.map((e) => e.effect?.kind), ['deployment', 'deployment', 'pages-deployment', 'deployment']);
});
