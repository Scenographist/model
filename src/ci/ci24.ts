import { closed, HEX40, HEX64, sha256 } from '../policy/index.ts';
import type { EvidenceState } from './bundle.ts';
import type { Ci24Definition, ProductCi } from './product-ci.ts';

export interface Ci24Row { readonly id: number; readonly state: EvidenceState; readonly controlsDetected: number; readonly controlsRequired: number }
export interface Ci24Set { readonly required: 12; readonly satisfied: number; readonly rows: readonly Ci24Row[] }
export interface Ci24Report {
  readonly problems: readonly string[];
  /** Both sets are satisfied, and so are the supporting tests and the receipt's own outcome. */
  readonly complete: boolean;
  /** Two separate sets. They are never added up, and one cannot make up for the other. */
  readonly securityCases: Ci24Set;
  readonly scenarios: Ci24Set;
}

type Loose = Record<string, unknown>;
const items = (v: unknown): Loose[] => (Array.isArray(v) ? v.filter((x): x is Loose => x !== null && typeof x === 'object' && !Array.isArray(x)) : []);
const same = (a: unknown, b: readonly string[]): boolean => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);

function row(def: Ci24Definition, received: readonly Loose[]): Ci24Row {
  const controlsRequired = def.controls.length;
  const out = (state: EvidenceState, controlsDetected = 0): Ci24Row => ({ id: def.id, state, controlsDetected, controlsRequired });
  const mine = received.filter((r) => r['id'] === def.id);
  if (mine.length === 0) return out('missing');
  if (mine.length > 1) return out('blocked');
  const tests = items(mine[0]!['tests']);
  const controls = items(mine[0]!['controls']);
  const detected = def.controls.filter((c) => controls.some((g) => g['source'] === c.source && g['guardSha256'] === sha256(c.guard) && g['file'] === c.file && g['name'] === c.name && g['outcome'] === 'detected')).length;
  if (tests.some((t) => t['outcome'] === 'failed') || controls.some((g) => g['outcome'] === 'not-detected')) return out('failed', detected);
  // The receipt has to name exactly the tests and controls that the pinned product requires.
  const exact = tests.length === def.groups.length && def.groups.every((g, i) => tests[i]!['file'] === g.file && same(tests[i]!['names'], g.names) && tests[i]!['outcome'] === 'passed' && tests[i]!['exitCode'] === 0);
  if (!exact || controls.length !== controlsRequired || detected !== controlsRequired) return out('blocked', detected);
  // The qualification runs on fixtures. A pass shows that the guards work, not that a real run was safe.
  return out('synthetic', detected);
}

/** Recomputes both sets from the parts of a qualification receipt. Its own outcome cannot make up for a missing part, and it counts when it reports a failure. */
export function readCi24(ci: ProductCi, receipt: unknown, expected: { readonly baseSha: string; readonly testedSha: string; readonly patchDigest: string }): Ci24Report {
  const problems: string[] = [];
  if (!HEX40.test(expected.baseSha) || !HEX40.test(expected.testedSha) || !HEX64.test(expected.patchDigest) || expected.baseSha === expected.testedSha) problems.push('invalid-expectation');
  if (receipt === null) problems.push('no-receipt');
  else if (!closed(receipt, ['schema', 'mode', 'baseSha', 'testedSha', 'patchDigest', 'outcome', 'cases', 'scenarios', 'supporting'])) problems.push('malformed-receipt');
  else {
    if (receipt['schema'] !== ci.ci24.schema || receipt['mode'] !== 'offline-fixtures') problems.push('unknown-schema');
    if (receipt['baseSha'] !== expected.baseSha || receipt['testedSha'] !== expected.testedSha) problems.push('wrong-revision');
    if (receipt['patchDigest'] !== expected.patchDigest) problems.push('wrong-patch');
  }
  const unbound = problems.length > 0;
  if (!unbound) {
    const r = receipt as Loose;
    const supporting = items(r['supporting']);
    if (r['outcome'] !== 'passed') problems.push('receipt-not-passed');
    if (supporting.length !== ci.ci24.supporting.length || !ci.ci24.supporting.every((g, i) => supporting[i]!['file'] === g.file && same(supporting[i]!['names'], g.names) && supporting[i]!['outcome'] === 'passed' && supporting[i]!['exitCode'] === 0)) problems.push('supporting-not-passed');
  }
  const set = (defs: readonly Ci24Definition[], key: 'cases' | 'scenarios'): Ci24Set => {
    const received = receipt !== null && typeof receipt === 'object' ? items((receipt as Loose)[key]) : [];
    const rows = defs.map((d) => {
      const r = row(d, received);
      return unbound && r.state !== 'missing' ? { ...r, state: 'blocked' as const } : r;
    });
    return { required: 12, satisfied: rows.filter((r) => r.state === 'synthetic').length, rows };
  };
  const [securityCases, scenarios] = [set(ci.ci24.cases, 'cases'), set(ci.ci24.scenarios, 'scenarios')];
  return { problems, complete: !problems.length && securityCases.satisfied === 12 && scenarios.satisfied === 12, securityCases, scenarios };
}
