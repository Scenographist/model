import type { ProductModules } from '../policy/index.ts';

export interface GateRow {
  readonly job: string;
  readonly result: string;
  readonly verdict: string;
}
export interface Ci24Group { readonly file: string; readonly names: readonly string[] }
export interface Ci24Control { readonly source: string; readonly guard: string; readonly file: string; readonly name: string }
export interface Ci24Definition { readonly id: number; readonly groups: readonly Ci24Group[]; readonly controls: readonly Ci24Control[] }

/** Product functions that decide what CI evidence means. This module reads their answers and changes none of them. */
export interface ProductCi {
  readonly limits: { readonly streamBytes: number };
  parse(bytes: Uint8Array): unknown;
  validate(kind: string, doc: unknown): readonly { readonly code: string; readonly path: string }[];
  recordDigest(doc: unknown): string;
  eventId(repository: string, runId: string, attempt: number, name: string): string;
  verifyReceipts(receipts: readonly unknown[], expected: { total: number; repository: string; testedSha: string; runId: string; attempt: number }): { readonly ok: boolean; readonly problems: readonly { readonly code: string }[]; readonly cases: number };
  /** Number of browser shards in ci.yml at the pin. */
  readonly shardTotal: number;
  gate(needs: unknown, event: string): { readonly ok: boolean; readonly route: string; readonly rows: readonly GateRow[] };
  readonly ci24: { readonly schema: string; readonly cases: readonly Ci24Definition[]; readonly scenarios: readonly Ci24Definition[]; readonly supporting: readonly Ci24Group[] };
  /** Codes the collector can give. Any other text in a delivery is not repeated. */
  readonly collectorProblems: readonly string[];
  validateMutation(doc: unknown): readonly string[];
  validateFindings(doc: unknown): readonly string[];
}

type RawGroup = readonly [string, ...string[]];
interface RawCi24 {
  readonly SCHEMA: string;
  readonly CASES: readonly { id: number; groups: readonly RawGroup[]; controls: readonly (readonly [string, string, string, string, string])[] }[];
  readonly SCENARIOS: readonly { id: number; groups: readonly RawGroup[] }[];
  readonly SUPPORTING: readonly RawGroup[];
  requireCompleteLists(): void;
}

export async function loadProductCi(product: ProductModules, readText: (path: string) => string): Promise<ProductCi> {
  const at = (name: string): string => `scripts/intelligence/${name}.mjs`;
  const input = await product.load<{ LIMITS: { streamBytes: number }; parseJson(t: string): unknown; decodeUtf8(b: Uint8Array): string }>(at('bounded-input'));
  const schemas = await product.load<Pick<ProductCi, 'validate' | 'recordDigest'>>(at('schemas'));
  const collector = await product.load<Pick<ProductCi, 'eventId'> & { PROBLEMS: readonly string[] }>(at('collector'));
  const browser = await product.load<Pick<ProductCi, 'verifyReceipts'> & { totalFromWorkflow(t: string): number | null }>(at('browser-receipt'));
  const gate = await product.load<{ decide(needs: unknown, o: { event: string }): ReturnType<ProductCi['gate']> }>('scripts/ci/gate.mjs');
  const ci24 = await product.load<RawCi24>(at('ci24'));
  const mutation = await product.load<Pick<ProductCi, 'validateMutation'>>(at('mutation'));
  const findings = await product.load<Pick<ProductCi, 'validateFindings'>>(at('dependency-findings'));
  ci24.requireCompleteLists();
  const shardTotal = browser.totalFromWorkflow(readText(product.file('.github/workflows/ci.yml')));
  if (shardTotal === null) throw new Error('the browser shard matrix could not be read from the pinned workflow');
  const groups = (g: readonly RawGroup[]): Ci24Group[] => g.map(([file, ...names]) => ({ file, names }));
  return {
    limits: input.LIMITS,
    parse: (b) => input.parseJson(input.decodeUtf8(b)),
    validate: (k, d) => schemas.validate(k, d),
    recordDigest: (d) => schemas.recordDigest(d),
    eventId: (r, id, a, n) => collector.eventId(r, id, a, n),
    verifyReceipts: (r, e) => browser.verifyReceipts(r, e),
    shardTotal,
    collectorProblems: collector.PROBLEMS,
    validateMutation: (d) => mutation.validateMutation(d),
    validateFindings: (d) => findings.validateFindings(d),
    gate: (needs, event) => gate.decide(needs, { event }),
    ci24: {
      schema: ci24.SCHEMA,
      cases: ci24.CASES.map((c) => ({ id: c.id, groups: groups(c.groups), controls: c.controls.map(([source, guard, , file, name]) => ({ source, guard, file, name })) })),
      scenarios: ci24.SCENARIOS.map((c) => ({ id: c.id, groups: groups(c.groups), controls: [] })),
      supporting: groups(ci24.SUPPORTING),
    },
  };
}
