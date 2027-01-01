import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { digestJson, sha256 } from '../../../src/core/digest.ts';
import { readProductAdmission } from '../../../src/admission/product-admission.ts';
import { checkFirstRun, EMPTY_PLAN, type FirstRun } from '../../../src/evaluation/commissioning/first-run.ts';
import { installNetworkGuard } from '../../../src/net/guard.ts';
import { discoverHost } from '../../../src/runtime/supervisor/capability.ts';
import { rehearseLifecycle } from '../../../src/testing/no-weight-lifecycle.ts';
import { NEEDS_SANDBOX } from '../../runtime/supervisor/helpers.ts';

installNetworkGuard('local-only', { relax: true });
const GIB = 2 ** 30;
const host = discoverHost({ tool: () => null, system: { platform: () => 'linux', arch: () => 'x64', cpus: () => [{ model: 'Example CPU' }] as never, totalmem: () => 32 * GIB }, freeBytes: () => 16 * GIB });
/** Complete, and about nothing real. */
const PLAN: FirstRun = {
  schema: 'sceno.model.first-run/v1',
  workload: { question: 'Does it name the right object in ten made-up scenes?', purpose: 'evaluation', data: 'synthetic', tools: [] },
  artifact: { id: 'example-model', revision: 'a'.repeat(40), format: 'gguf', quantization: 'q4_0', convertedFrom: null, files: [{ path: 'm.gguf', role: 'weights', bytes: GIB, sha256: sha256('w') }] },
  rights: { spdx: 'Apache-2.0', textSha256: sha256('licence'), reviewedBy: 'reviewer', permitsEvaluation: true },
  hardware: { fingerprint: host.fingerprint, productFingerprint: host.productFingerprint, device: 'cpu' },
  runtime: { name: 'llama-server', version: 'b1-7b923e6', buildDigest: sha256('build'), launchDigest: sha256('start') },
  memory: { requiredBytes: 2 * GIB, limitBytes: 3 * GIB, contextTokens: 4096 }, evaluation: { suiteDigest: sha256('suite'), cases: 3, mustPass: 3, scoredBy: 'scorer' },
  budget: { requests: 3, outputTokens: 256, wallMs: 60_000, notBefore: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-02T00:00:00.000Z', spendUsd: 0 },
  killSwitch: { heldBy: 'operator', stopsWithinMs: 5000, triedAt: '2025-12-31T00:00:00.000Z', evidenceSha256: sha256('tried') },
  rollback: { returnTo: 'disabled', removeFiles: true, checkedBy: 'checker' }, people: { requestedBy: 'agent', approver: 'owner' },
};
const NOW = Date.parse('2026-01-01T06:00:00.000Z'), check = (plan: unknown): ReturnType<typeof checkFirstRun> => checkFirstRun(plan, host, NOW);
const with_ = <K extends keyof FirstRun>(part: K, change: object): FirstRun => ({ ...PLAN, [part]: { ...PLAN[part] as object, ...change } });

test('a complete plan is still BLOCKED, and shows what the owner would approve', () => {
  const r = check(PLAN);
  assert.deepEqual([r.status, r.open, r.problems, r.planDigest], ['BLOCKED', [], [], digestJson(PLAN)]);
  assert.deepEqual(r.gates.map((g) => g.id), ['product-pin', 'reviewed-authority', 'purpose', 'host', 'signed-grant']);
  const read = readProductAdmission(r.productAdmission!.document)!;
  assert.equal(readProductAdmission({ ...r.productAdmission!.document, approver: 'Agent' }), null, 'nobody approves what they asked for');
  assert.deepEqual([read.digest, read.document.machine.fingerprint, read.document.model.sha256], [r.productAdmission!.digest, host.productFingerprint, sha256('w')]);
});

test('what nobody decided is open, and an empty plan says who has to decide', () => {
  const r = check(EMPTY_PLAN);
  assert.deepEqual([r.status, r.open.length, r.problems, r.productAdmission], ['BLOCKED', 11, [], null]);
  assert.deepEqual(check({ ...PLAN, rights: null }).open.map((o) => o.part), ['rights']);
  for (const bad of [null, [], {}, { ...PLAN, status: 'APPROVED' }, with_('budget', { spendUsd: 5 }), with_('rollback', { returnTo: 'hosted' }), with_('workload', { data: 'customers' }), with_('workload', { purpose: 'serving' }), with_('killSwitch', { stopsWithinMs: 0 }), { ...PLAN, killSwitch: undefined }]) assert.match(check(bad).problems[0]!, /not a closed/);
});

test('an unfinished plan withholds the Product admission draft', () => {
  for (const part of ['workload', 'evaluation', 'killSwitch', 'rollback'] as const) {
    const r = check({ ...PLAN, [part]: null });
    assert.deepEqual(r.open.map((o) => o.part), [part]);
    assert.deepEqual([r.status, r.productAdmission], ['BLOCKED', null], part);
  }
});

test('a GGUF plan must match the launcher file and context constraints', () => {
  const file = PLAN.artifact!.files[0]!;
  assert.match(check(with_('artifact', { files: [{ ...file, path: 'model:v1.gguf' }] })).problems[0]!, /not a closed/);
  const parts = check(with_('artifact', { files: [file, { ...file, path: 'config.json', role: 'config' }] }));
  assert.ok(parts.problems.some((p) => p.includes('one GGUF weights file')));
  assert.equal(parts.productAdmission, null);
  const context = check(with_('memory', { contextTokens: 4097 }));
  assert.ok(context.problems.some((p) => p.includes('multiple of')));
  assert.equal(context.productAdmission, null);
});

test('each part is checked against the others and against this machine', () => {
  const file = PLAN.artifact!.files[0]!, cases: [FirstRun, RegExp][] = [
    [with_('rights', { permitsEvaluation: false }), /licence does not permit/], [with_('runtime', { name: 'ollama' }), /no adapter/], [with_('runtime', { version: 'b9999' }), /pinned version/],
    [with_('artifact', { files: [{ ...file, role: 'config' }] }), /no file holds weights/], [with_('artifact', { files: [file, { ...file, path: 'M.GGUF' }] }), /same name/], [with_('artifact', { files: [{ ...file, path: 'm.bin' }] }), /not \.gguf/],
    [with_('artifact', { format: 'safetensors', files: [{ ...file, path: 'm.safetensors' }] }), /does not read safetensors/], [with_('hardware', { fingerprint: sha256('x') }), /not the machine/], [with_('hardware', { productFingerprint: sha256('x') }), /not the machine/],
    [with_('hardware', { device: 'cuda:0' }), /cannot be read/], [with_('memory', { requiredBytes: 4 * GIB }), /than it may take/], [with_('memory', { requiredBytes: GIB - 1 }), /weights alone/],
    [with_('memory', { requiredBytes: 14 * GIB, limitBytes: 15 * GIB }), /too little free/], [with_('evaluation', { mustPass: 4 }), /more cases/], [with_('budget', { requests: 2 }), /fewer requests/], [with_('budget', { outputTokens: 4096 }), /whole context/],
    [with_('budget', { expiresAt: '2026-01-09T00:00:00.000Z' }), /within 7 days/], [with_('people', { approver: 'Agent' }), /cannot approve/], [with_('people', { requestedBy: 'scorer' }), /cannot score/], [with_('people', { requestedBy: 'checker' }), /check the rollback/],
    [with_('people', { requestedBy: 'operator' }), /hold the kill switch/], [with_('killSwitch', { triedAt: '2025-12-20T00:00:00.000Z' }), /was not tried/], [with_('killSwitch', { triedAt: '2026-01-01T12:00:00.000Z' }), /was not tried/],
    [with_('artifact', { files: [file, { ...file, path: 'n.gguf' }] }), /one weights file/],
  ];
  for (const [plan, why] of cases) { const r = check(plan); assert.ok(r.problems.some((p) => why.test(p)), `${why}: ${r.problems.join('; ')}`); assert.equal(r.productAdmission, null); }
  assert.deepEqual(checkFirstRun(PLAN, host, NOW + 2 * 86_400_000).problems, ['the time of this plan is over']);
  assert.equal(checkFirstRun(PLAN, host, NOW + 2 * 86_400_000).productAdmission, null);
  const vllm = { ...with_('runtime', { name: 'vllm', version: '0.36.0' }), artifact: { ...PLAN.artifact!, format: 'safetensors' as const, files: [{ ...file, path: 'm.safetensors' }] } };
  assert.match(check(vllm).problems.join(), /vllm does not run on cpu/);
});

const run = (...argv: string[]) => { const r = spawnSync(process.execPath, [fileURLToPath(new URL('../../../bin/sceno-model.mjs', import.meta.url)), ...argv], { encoding: 'utf8' }); return { code: r.status, result: JSON.parse(r.stdout) }; };

test('the command answers BLOCKED for every plan', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-')), path = join(dir, 'plan.json');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path, JSON.stringify(PLAN));
  for (const args of [[], ['--plan', path]]) { const { code, result } = run('first-run', '--offline', ...args); assert.deepEqual([code, result.code], [2, 'BLOCKED']); }
  assert.equal(run('first-run', '--offline', '--plan', dir).result.code, 'PLAN_UNREADABLE');
});

test('the whole life of a first run, with a real process and no model', { skip: NEEDS_SANDBOX }, async () => {
  const { steps, passed, evidence } = await rehearseLifecycle();
  assert.deepEqual([steps.filter((s) => !s.ok), passed, steps.length, evidence], [[], true, 11, 'synthetic']);
});
