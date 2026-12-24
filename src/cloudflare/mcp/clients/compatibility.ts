/** What is known about each client, and from where. A simulation never becomes "tested". */
import { Refusal } from '../../../core/refusal.ts';

export interface Run {
  readonly client: string;
  /** `client`: the program itself. `sdk`: only the library that such programs can use. */
  readonly kind: 'client' | 'sdk' | 'simulated';
  readonly version: string | null;
  readonly protocol: string | null;
  /** UTC day of the run. */
  readonly day: string | null;
  readonly how: string;
  readonly outcome: 'agreed' | 'differed';
}
export type Verdict = 'tested' | 'sdk-tested' | 'simulated-only' | 'not-compatible' | 'unknown';

export function verdict(client: string, runs: readonly Run[]): Verdict {
  const mine = runs.filter((r) => r.client === client);
  for (const r of mine) if (r.kind !== 'simulated' && (!r.version || !/^\d{4}-\d{2}-\d{2}$/.test(r.day ?? '') || !r.how)) throw new Refusal('COMPATIBILITY_EVIDENCE', `${client}: a real run needs a version, a day and how it was done`);
  for (const r of mine) if (r.kind === 'simulated' && r.version) throw new Refusal('COMPATIBILITY_EVIDENCE', `${client}: a simulated run cannot name a client version`);
  if (mine.some((r) => r.outcome === 'differed')) return 'not-compatible';
  return mine.some((r) => r.kind === 'client') ? 'tested' : mine.some((r) => r.kind === 'sdk') ? 'sdk-tested' : mine.length ? 'simulated-only' : 'unknown';
}

const sim = (client: string, protocol: string | null): Run => ({ client, kind: 'simulated', version: null, protocol, day: null, how: 'src/cloudflare/mcp/clients/suite.ts', outcome: 'agreed' });
const SDK = 'official client against the spawned fixture server, outside this repository; answers checked against the official JSON schemas';
export const RUNS: readonly Run[] = [
  sim('claude-code', '2025-11-25'), sim('codex', '2026-07-28'), sim('mlx', null), sim('direct', null),
  { client: 'mcp-typescript-sdk-1', kind: 'sdk', version: '1.32.3', protocol: '2025-11-25', day: '2026-12-24', how: SDK, outcome: 'agreed' },
  { client: 'mcp-typescript-sdk-2', kind: 'sdk', version: '2.6.0', protocol: '2025-11-25 and 2026-07-28', day: '2026-12-24', how: SDK, outcome: 'agreed' },
];
