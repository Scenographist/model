// A walkthrough that needs no token, no account and no network.
//   node --disable-warning=ExperimentalWarning --import ./src/testing/deny-network.ts src/cloudflare/handbook/reference/quickstart.ts
// It issues a session for a made-up project, sends the example of every
// available tool, and tries what must be refused. The answers of the broker
// here are the examples themselves, so this checks the way of a request and an
// answer, not an implementation. The --import blocks the network of the process.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ManualClock } from '../../../core/clock.ts';
import { canonicalJson, type JsonObject } from '../../../core/json-schema.ts';
import { FakeBroker, type FakeOperation, SessionIssuer, type TraceEntry } from '../../architecture/boundary/index.ts';
import { type Catalog, checkResult, compileCatalog, loadFragments, loadReviewed, operationId, resolveCall } from '../../architecture/catalog/index.ts';

export interface Step { readonly step: string; readonly operation: string | null; readonly status: string; readonly code: string | null; readonly asExpected: boolean }
export interface Walkthrough { readonly steps: readonly Step[]; readonly trace: readonly TraceEntry[]; readonly passed: boolean }

export async function walkthrough(catalog: Catalog): Promise<Walkthrough> {
  const clock = new ManualClock();
  const issuer = new SessionIssuer(clock);
  const off = new Set(catalog.unavailable.map((u) => u.operation));
  const own = catalog.operations.filter((o) => o.exposure === 'tool' && !off.has(operationId(o)));
  const success = own.flatMap((o) => o.examples.filter((e) => e.name === 'success').map((e) => ({ o, e })));

  // One reference for each operation, so that each has its own answer.
  const targetOf = (id: string): string => `ref_quickstart-${createHash('sha256').update(id).digest('base64url').slice(0, 20)}`;
  const operations: Record<string, FakeOperation> = {};
  const writes = (o: { readonly effect: string }): boolean => o.effect === 'write' || o.effect === 'delete';
  for (const { o, e } of success) {
    const known = operations[o.tool]?.answers?.['demo'] ?? {};
    // A write gets no answer, also next to a read of the same tool.
    operations[o.tool] = { effect: own.some((x) => x.tool === o.tool && !writes(x)) ? 'read' : 'write', fields: [...new Set([...(operations[o.tool]?.fields ?? []), ...Object.keys((o.inputSchema['properties'] ?? {}) as JsonObject)])], answers: { demo: { ...known, ...(writes(o) ? {} : { [targetOf(operationId(o))]: (e.result['data'] ?? {}) as JsonObject }) } } };
  }
  const trace: TraceEntry[] = [], steps: Step[] = [];
  const broker = new FakeBroker({ clock, holds: issuer.holds, operations, audit: (t) => { trace.push(t); } });
  const signal = new AbortController().signal;
  const facts = { subject: 'demo-agent', environment: 'development' as const, policyRevision: 'policy-1', credentialGeneration: 0, expiresAt: clock.now() + 60_000 };
  const demo = issuer.issue({ ...facts, project: 'demo' }), other = issuer.issue({ ...facts, project: 'other' });
  steps.push({ step: 'issue a session for the project "demo"', operation: null, status: 'ok', code: null, asExpected: issuer.holds(demo) });

  const say = async (step: string, operation: string, session: typeof demo, tool: string, input: JsonObject, expected: string, data?: unknown): Promise<void> => {
    const r = await broker.call({ tool, input }, session, signal);
    let fits = `${r.status} ${r.error?.code ?? ''}`.trim() === expected;
    if (data !== undefined) { try { checkResult(resolveCall(catalog, tool, input), r); fits &&= canonicalJson(r.data as JsonObject) === canonicalJson(data as JsonObject); } catch { fits = false; } }
    steps.push({ step, operation, status: r.status, code: r.error?.code ?? null, asExpected: fits });
  };
  for (const { o, e } of success) {
    const id = operationId(o), input = { ...e.request, target: targetOf(id) };
    if (writes(o)) { await say('call a write: there is no provider here', id, demo, o.tool, input, 'denied DENIED'); continue; }
    await say('call it with its example', id, demo, o.tool, input, 'ok', e.result['data']);
    await say('the same call from another project', id, other, o.tool, input, 'denied DENIED');
    await say('add an account to the request', id, demo, o.tool, { ...input, accountId: 'mine' }, 'denied INVALID');
  }
  const first = success[0];
  if (first) {
    const id = operationId(first.o), input = { ...first.e.request, target: targetOf(id) };
    await say('call a tool that does not exist', 'api.execute', demo, 'api.execute', input, 'denied DENIED');
    clock.advance(60_000);
    await say('call it after the session has ended', id, demo, first.o.tool, input, 'denied DENIED');
  }
  steps.push({ step: 'both sessions have ended', operation: null, status: 'ok', code: null, asExpected: !issuer.holds(demo) && !issuer.holds(other) });
  return { steps, trace, passed: success.length > 0 && steps.every((s) => s.asExpected) };
}

async function main(): Promise<void> {
  const { steps, trace, passed } = await walkthrough(compileCatalog(await loadFragments(), { reviewed: loadReviewed() }));
  for (const s of steps) console.log(`${s.asExpected ? 'ok  ' : 'FAIL'}  ${s.step}${s.operation ? ` (${s.operation})` : ''}: ${s.status}${s.code ? ` ${s.code}` : ''}`);
  console.log(`\n${trace.length} calls recorded. The broker here has no provider behind it. ${passed ? 'Every status, error code and data was as the handbook says.' : 'Something is different from the handbook.'}`);
  if (!passed) process.exitCode = 1;
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
