import type { EvidenceBundle } from '../../src/ci/index.ts';
import type { EngineeringReceipt } from '../../src/execution/index.ts';
import { RECEIPT_SCHEMA } from '../../src/execution/index.ts';
import { recordDigest, sha256 } from '../../src/policy/index.ts';
import type { PacketInput, SpecialistReview, TrustedRecords } from '../../src/review/index.ts';

export const BASE = 'b'.repeat(40);
export const SRC = 'shared/lens/units.mjs';
export const TEST = 'shared/lens/units.test.mjs';
export const WRITER = 'agent-geometry-1';
export const REPO = 'example/synthetic';

const id = (c: string): string => c.repeat(40);
export const edit = (path: string, body: string, head = `index ${id('1')}..${id('2')} 100644`): string => `diff --git a/${path} b/${path}\n${head}\n--- a/${path}\n+++ b/${path}\n${body}`;
export const SOURCE_EDIT = edit(SRC, '@@ -1,2 +1,2 @@\n-export const feet = (m) => m * 3;\n+export const feet = (m) => m / 0.3048;\n export const metres = (cm) => cm / 100;\n');
export const TEST_EDIT = `diff --git a/${TEST} b/${TEST}\nnew file mode 100644\nindex ${id('0')}..${id('3')}\n--- /dev/null\n+++ b/${TEST}\n@@ -0,0 +1,2 @@\n+import { check } from './harness.mjs';\n+check('one foot', () => true);\n`;
export const PATCH = SOURCE_EDIT + TEST_EDIT;

export const seal = <T extends object>(body: T): T & { digest: string } => ({ ...body, digest: recordDigest(body) });

/** A receipt written by hand. Tests that need a real one make it in the sandbox. */
export function receiptFor(patch: string, over: object = {}, files: readonly string[] = [SRC, TEST]): EngineeringReceipt {
  const run = (command: string, passed: string[], failed: string[]) => ({ command, exitCode: failed.length ? 1 : 0, passed, failed, outputSha256: sha256(command), projectionDigest: sha256(command), resultTree: id('c') });
  const replay = (by: string) => ({ by, baseline: run('regression', ['zero'], ['one foot']), repaired: run('regression', ['one foot', 'zero'], []), before: [run('other', ['centimetres'], [])], after: [run('other', ['centimetres'], [])] });
  return seal({
    schema: RECEIPT_SCHEMA, evidence: 'synthetic', outcome: 'verified', reason: null, taskId: 'units-1', baseSha: BASE, profileDigest: sha256('p'), testPatchDigest: sha256('t'), fixPatchDigest: sha256('f'), patchDigest: sha256(patch), patchFiles: files,
    resultTree: id('c'), writer: WRITER, replays: [replay('runner-1'), replay('verifier-1')], sealedFailedBefore: true, sealed: { schema: 's', outcome: 'pass', startSha: BASE, patchDigest: sha256(patch), resultTree: id('c'), producedBy: WRITER, verifiedBy: 'verifier-1' },
    isolation: { qualified: true, problems: [], observed: null }, ...over,
  }) as unknown as EngineeringReceipt;
}
export const ciFor = (over: object = {}, testedSha = BASE): EvidenceBundle => seal({ identity: { repository: REPO, testedSha }, conclusion: 'synthetic', superseded: false, ...over }) as unknown as EvidenceBundle;

export const ROLES: Readonly<Record<string, string>> = { [WRITER]: 'geometry', 'agent-cad-1': 'cad', 'agent-security-1': 'security', 'runner-1': 'cad' };
/** A control plane that made every record itself. */
export const TRUST: TrustedRecords = { receipt: () => true, ci: () => true, review: () => true, roleOf: (who) => ROLES[who] };

export function packetInput(patch = PATCH, over: Partial<PacketInput> = {}, files: readonly string[] = [SRC, TEST]): PacketInput {
  const receipt = over.receipt ?? receiptFor(patch, {}, files);
  return {
    trusted: TRUST, issue: { repository: REPO, number: 19, title: 'Feet are wrong', bodyDigest: sha256('body') }, title: 'Correct the length of a foot', scope: [SRC, TEST], componentOf: (p) => (p.startsWith('shared/lens/') ? 'geometry' : null), requiredRoles: ['cad'],
    receipt, patch: Buffer.from(patch), baseCi: ciFor(), reviews: [reviewOf(receipt, patch)], findings: [], risks: ['Only lengths were checked.'], ...over,
  };
}
export const reviewOf = (receipt: EngineeringReceipt, patch: string | Buffer, over: Partial<SpecialistReview> = {}): SpecialistReview => ({
  reviewer: 'agent-cad-1', role: 'cad', baseSha: receipt.baseSha, patchDigest: sha256(patch), receiptDigest: receipt.digest, sawOriginalFailure: true, inspectedTests: [TEST], verdict: 'approve', objections: [], minutes: 12, ...over,
});
