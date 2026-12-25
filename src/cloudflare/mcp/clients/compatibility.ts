/** What is known about each client, and from where. A simulation never becomes "tested". */
import { readFileSync } from 'node:fs';
import { sha256 } from '../../../core/digest.ts';
import { int, list, object, text } from '../server/contract.ts';
import { type Schema, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import type { Report } from './suite.ts';

export interface Run {
  readonly client: string;
  /** `client`: the program itself. `sdk`: only the library that such programs can use. */
  readonly kind: 'client' | 'sdk' | 'simulated';
  readonly version: string | null;
  readonly protocol: string | null;
  /** UTC day of the run. */
  readonly day: string | null;
  readonly how: string;
  /** For a real run: which server it was, and the digests of the script and of what it saw. */
  readonly evidence?: { readonly file: string; readonly serverCommit: string; readonly scriptSha256: string; readonly resultsSha256: string };
  readonly outcome: 'agreed' | 'differed';
}
export type Verdict = 'tested' | 'sdk-tested' | 'simulated-only' | 'simulated-differs' | 'not-compatible' | 'unknown';

const DIGEST = /^[0-9a-f]{64}$/;
export function verdict(client: string, runs: readonly Run[]): Verdict {
  const mine = runs.filter((r) => r.client === client);
  for (const r of mine) if (r.kind !== 'simulated' && (!r.version || !/^\d{4}-\d{2}-\d{2}$/.test(r.day ?? '') || !r.how || !r.evidence?.file || !/^[0-9a-f]{40}$/.test(r.evidence.serverCommit) || !DIGEST.test(r.evidence.scriptSha256) || !DIGEST.test(r.evidence.resultsSha256))) throw new Refusal('COMPATIBILITY_EVIDENCE', `${client}: a real run needs a version, a day, how it was done, and the server, script and results that prove it`);
  for (const r of mine) if (r.kind === 'simulated' && r.version) throw new Refusal('COMPATIBILITY_EVIDENCE', `${client}: a simulated run cannot name a client version`);
  const real = mine.filter((r) => r.kind !== 'simulated');
  if (real.some((r) => r.outcome === 'differed')) return 'not-compatible';
  return mine.some((r) => r.kind === 'client') ? 'tested' : mine.some((r) => r.kind === 'sdk') ? 'sdk-tested' : !mine.length ? 'unknown' : mine.some((r) => r.outcome === 'differed') ? 'simulated-differs' : 'simulated-only';
}

const VERSION = text('^\\d+\\.\\d+\\.\\d+$', 16), NAME = text('^[A-Za-z0-9 ._-]+$', 64), HEX = text('^[0-9a-f]{64}$', 64), COMMIT = text('^[0-9a-f]{40}$', 40), STATUS = text('^[A-Za-z_ -]+[0-9-]*$', 32);
/** The file that `tests/cloudflare/mcp/clients/sdk-run.mjs` writes. */
export const EVIDENCE: Schema = object({
  v: { const: 1 }, day: text('^\\d{4}-\\d{2}-\\d{2}$', 10), node: VERSION, scriptSha256: HEX, serverCommit: COMMIT, schemaCommit: COMMIT,
  packages: list(object({ client: NAME, name: text('^@modelcontextprotocol/[a-z]+$', 64), version: VERSION, integrity: text('^sha512-[A-Za-z0-9+/=]+$', 128) }), 8),
  runs: list(object({ client: NAME, mode: NAME, protocol: text('^\\d{4}-\\d{2}-\\d{2}$', 10), tools: list(NAME, 16), read: STATUS, secondPage: int(0, 100), denied: STATUS, invalid: STATUS, unavailable: STATUS, hidden: STATUS, answersChecked: int(1, 100), schemaErrors: int(0, 100) }), 16),
});
interface Evidence { readonly day: string; readonly scriptSha256: string; readonly serverCommit: string; readonly packages: readonly { readonly client: string; readonly version: string }[]; readonly runs: readonly ({ readonly client: string; readonly protocol: string } & Readonly<Record<string, unknown>>)[] }
/** What a client must have seen of the fixture server. */
const SEEN = { tools: 'change_plan,inventory_list,logs_summary,worker_inspect', read: 'ok', secondPage: '2', denied: 'denied', invalid: 'INVALID', unavailable: 'unavailable', hidden: 'rpc -32602', schemaErrors: '0' };
export const SDK_FILE = 'contracts/cloudflare/mcp/clients/sdk-runs.v1.json';

/** Reads the runs from what they recorded. The outcome is worked out here, never written by hand. */
export function sdkRuns(source: string): Run[] {
  const e = JSON.parse(source) as Evidence;
  if (!validate(EVIDENCE, e).valid) throw new Refusal('COMPATIBILITY_EVIDENCE', 'the record of the SDK runs does not have the closed form');
  return e.packages.map(({ client, version }) => {
    const mine = e.runs.filter((r) => r.client === client);
    if (!mine.length) throw new Refusal('COMPATIBILITY_EVIDENCE', `${client}: no run is recorded`);
    return {
      client, kind: 'sdk', version, protocol: [...new Set(mine.map((r) => r.protocol))].sort().join(' and '), day: e.day, how: 'tests/cloudflare/mcp/clients/sdk-run.mjs: the official client against the started fixture server, answers checked against the official JSON schemas',
      outcome: mine.every((r) => Object.entries(SEEN).every(([k, v]) => String(r[k]) === v)) ? 'agreed' : 'differed',
      evidence: { file: SDK_FILE, serverCommit: e.serverCommit, scriptSha256: e.scriptSha256, resultsSha256: sha256(source) },
    };
  });
}
/** Real runs that were recorded. Simulated runs are not here: `simulatedRuns` reads them from the suite. */
export const REAL_RUNS: readonly Run[] = sdkRuns(readFileSync(new URL(`../../../../${SDK_FILE}`, import.meta.url), 'utf8'));
export function simulatedRuns(r: Report): Run[] {
  return [...new Map(r.transcripts.map((t) => [t.client, t.protocol]))].map(([client, protocol]) => ({
    client, kind: 'simulated', version: null, protocol, day: null, how: 'src/cloudflare/mcp/clients/suite.ts', outcome: [...r.differences, ...r.unexpected].some((d) => d.client === client) ? 'differed' : 'agreed',
  }));
}
