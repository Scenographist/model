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
  /** What took the place of the model, if anything did. */
  readonly model?: 'scripted';
  readonly outcome: 'agreed' | 'differed';
}
/** `tested-without-model`: the real program, with a script in place of the model. */
export type Verdict = 'tested' | 'tested-without-model' | 'sdk-tested' | 'simulated-only' | 'simulated-differs' | 'not-compatible' | 'unknown';

const DIGEST = /^(?!0+$)[0-9a-f]{64}$/, COMMIT_ID = /^(?!0+$)[0-9a-f]{40}$/;
/** A day of the calendar. It knows no clock, so a test compares the recorded days with today. */
const isDay = (day: string | null): boolean => { const t = Date.parse(`${day}T00:00:00.000Z`); return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day; };
export function verdict(client: string, runs: readonly Run[]): Verdict {
  const mine = runs.filter((r) => r.client === client);
  for (const r of mine) if (r.kind !== 'simulated' && (!r.version || !isDay(r.day) || !r.protocol || r.protocol.includes('none') || !r.how || !r.evidence?.file || !COMMIT_ID.test(r.evidence.serverCommit) || !DIGEST.test(r.evidence.scriptSha256) || !DIGEST.test(r.evidence.resultsSha256))) throw new Refusal('COMPATIBILITY_EVIDENCE', `${client}: a real run needs a version, a protocol, a day, how it was done, and the server, script and results that prove it`);
  for (const r of mine) if (r.kind === 'simulated' && r.version) throw new Refusal('COMPATIBILITY_EVIDENCE', `${client}: a simulated run cannot name a client version`);
  const real = mine.filter((r) => r.kind !== 'simulated');
  if (real.some((r) => r.outcome === 'differed')) return 'not-compatible';
  if (mine.some((r) => r.kind === 'client')) return mine.some((r) => r.kind === 'client' && !r.model) ? 'tested' : 'tested-without-model';
  return mine.some((r) => r.kind === 'sdk') ? 'sdk-tested' : !mine.length ? 'unknown' : mine.some((r) => r.outcome === 'differed') ? 'simulated-differs' : 'simulated-only';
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
/** The file that `tests/cloudflare/mcp/clients/claude-code-run.mjs` writes. The program was real, and a script took the place of the model. */
export const CLIENT_EVIDENCE: Schema = object({
  v: { const: 1 }, day: text('^\\d{4}-\\d{2}-\\d{2}$', 10), node: VERSION, scriptSha256: HEX, serverCommit: COMMIT, client: { const: 'claude-code' }, version: VERSION, model: { const: 'scripted' }, network: { const: 'loopback-only' },
  connected: STATUS, protocol: text('^\\d{4}-\\d{2}-\\d{2}$', 10), exit: int(0, 255), tools: list(NAME, 16), read: STATUS, secondPage: int(0, 100), denied: STATUS, invalid: STATUS, unavailable: STATUS, hidden: STATUS, callsReceived: list(NAME, 32), sameAnswers: { type: 'boolean' },
  /** The second run, with jobs, a call that takes too long and a session that ends. `server` is what the server itself saw. */
  jobs: object({
    exit: int(0, 255), tools: list(NAME, 16), submitted: STATUS, waiting: STATUS, finished: STATUS, cancelled: STATUS, tooLong: STATUS, cancelSent: { type: 'boolean' }, beforeRevocation: STATUS, listsRead: int(0, 100), afterRevocation: STATUS, callsReceived: list(NAME, 32),
    server: object({ sends: int(0, 100), effects: int(0, 100), stopped: int(0, 100), revoked: { type: 'boolean' } }),
  }),
});
export const CLAUDE_FILE = 'contracts/cloudflare/mcp/clients/claude-code-run.v1.json';
/** The program refuses a tool that is not offered by itself, so the server hears of five calls, each once. */
const CLAUDE_SEEN = { tools: SEEN.tools, connected: 'connected', exit: '0', read: 'ok', secondPage: '2', denied: 'denied', invalid: 'INVALID', unavailable: 'unavailable', hidden: 'client-refused', callsReceived: 'inventory_list,inventory_list,inventory_list,inventory_list,logs_summary', sameAnswers: 'true' };
/** One of two jobs is sent, the other is cancelled first. The program reads the list again once it has changed, and a revoked session gets nothing. */
const CLAUDE_JOBS = {
  exit: '0', tools: 'change_plan,inventory_list,job_cancel,job_get,logs_summary,preview_toggle,worker_inspect', submitted: 'pending', waiting: 'pending', finished: 'done', cancelled: 'cancelled', tooLong: 'client-timeout', cancelSent: 'true', beforeRevocation: 'ok', listsRead: '2', afterRevocation: 'unknown-tool',
  callsReceived: 'preview_toggle,job_get,job_get,preview_toggle,job_cancel,worker_inspect,change_plan,inventory_list',
};
const CLAUDE_SERVER = { sends: '1', effects: '1', stopped: '1', revoked: 'true' };
const holds = (want: Readonly<Record<string, string>>, seen: Readonly<Record<string, unknown>>): boolean => Object.entries(want).every(([k, v]) => String(seen[k]) === v);
export function clientRun(source: string): Run {
  const e = JSON.parse(source) as { readonly client: string; readonly version: string; readonly protocol: string; readonly day: string; readonly serverCommit: string; readonly scriptSha256: string; readonly jobs: Readonly<Record<string, unknown>> & { readonly server: Readonly<Record<string, unknown>> } } & Readonly<Record<string, unknown>>;
  if (!validate(CLIENT_EVIDENCE, e).valid) throw new Refusal('COMPATIBILITY_EVIDENCE', 'the record of the client run does not have the closed form');
  return {
    client: e.client, kind: 'client', model: 'scripted', version: e.version, protocol: e.protocol, day: e.day, how: 'tests/cloudflare/mcp/clients/claude-code-run.mjs: the installed program against the started fixture server. A script on the same machine, which had no network, took the place of the model, so which tools a model would choose was not tested',
    outcome: holds(CLAUDE_SEEN, e) && holds(CLAUDE_JOBS, e.jobs) && holds(CLAUDE_SERVER, e.jobs.server) ? 'agreed' : 'differed',
    evidence: { file: CLAUDE_FILE, serverCommit: e.serverCommit, scriptSha256: e.scriptSha256, resultsSha256: sha256(source) },
  };
}
export const CODEX_FILE = 'contracts/cloudflare/mcp/clients/codex-run.v1.json';
const CODEX_EVIDENCE: Schema = object({
  v: { const: 1 }, day: text('^\\d{4}-\\d{2}-\\d{2}$', 10), node: VERSION, scriptSha256: HEX, serverCommit: COMMIT,
  client: { const: 'codex' }, version: text('^\\d+\\.\\d+\\.\\d+(-[A-Za-z0-9.-]+)?$', 64),
  model: { const: 'scripted' }, network: { const: 'loopback-only' }, protocol: text('^\\d{4}-\\d{2}-\\d{2}$', 10),
  tools: list(NAME, 16), callsReceived: list(NAME, 8),
  calls: list(object({ status: STATUS, code: { anyOf: [STATUS, { type: 'null' }] }, sameAnswers: { type: 'boolean' } }), 8),
});

export function codexRun(source: string): Run {
  const e = JSON.parse(source) as {
    readonly version: string; readonly day: string; readonly protocol: string; readonly scriptSha256: string; readonly serverCommit: string;
    readonly tools: readonly string[]; readonly callsReceived: readonly string[];
    readonly calls: readonly { readonly status: string; readonly code: string | null; readonly sameAnswers: boolean }[];
  };
  if (!validate(CODEX_EVIDENCE, e).valid) throw new Refusal('COMPATIBILITY_EVIDENCE', 'the record of the Codex run does not have the closed form');
  const agreed = e.tools.join() === SEEN.tools && e.callsReceived.join() === 'inventory_list,inventory_list'
    && e.calls.length === 2 && e.calls.every((call) => call.sameAnswers)
    && e.calls[0]?.status === 'ok' && e.calls[0]?.code === null
    && e.calls[1]?.status === 'denied' && e.calls[1]?.code === 'DENIED';
  return {
    client: 'codex', kind: 'client', model: 'scripted', version: e.version, protocol: e.protocol, day: e.day,
    how: 'tests/cloudflare/mcp/clients/codex-run.py: isolated app-server discovery, a permitted read and a refused read on the fixture server without a model turn',
    outcome: agreed ? 'agreed' : 'differed',
    evidence: { file: CODEX_FILE, serverCommit: e.serverCommit, scriptSha256: e.scriptSha256, resultsSha256: sha256(source) },
  };
}
const held = (file: string): string => readFileSync(new URL(`../../../../${file}`, import.meta.url), 'utf8');
/** Real runs that were recorded. Simulated runs are not here: `simulatedRuns` reads them from the suite. */
export const REAL_RUNS: readonly Run[] = [...sdkRuns(held(SDK_FILE)), clientRun(held(CLAUDE_FILE)), codexRun(held(CODEX_FILE))];
export function simulatedRuns(r: Report): Run[] {
  return [...new Map(r.transcripts.map((t) => [t.client, t.protocol]))].map(([client, protocol]) => ({
    client, kind: 'simulated', version: null, protocol, day: null, how: 'src/cloudflare/mcp/clients/suite.ts', outcome: [...r.differences, ...r.unexpected].some((d) => d.client === client) ? 'differed' : 'agreed',
  }));
}
