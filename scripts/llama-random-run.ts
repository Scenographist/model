/**
 * Runs the real llama-server with a file of random numbers, on the CPU, and
 * checks what the adapter relies on. It is no way to run a model:
 *
 * - it takes no model file. It writes its own and compares it with a fixed digest;
 * - the gateway is asked first and must refuse this file like any other;
 * - its times are those of a tiny file and say nothing about a real model.
 *
 *   node bin/run.mjs scripts/llama-random-run.ts /path/to/llama-server
 *
 * It needs Bubblewrap and ends with 1 when any check fails.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ArtifactFile, NativeAdmission } from '../src/admission/native-grant.ts';
import { openArtifacts, roleDigest } from '../src/admission/artifacts.ts';
import { systemClock } from '../src/core/clock.ts';
import { digestJson, sha256 } from '../src/core/digest.ts';
import { Refusal } from '../src/core/refusal.ts';
import { BackendError, type StreamEvent } from '../src/runtime/backend.ts';
import { llamaCppBackend, type LlamaTiming } from '../src/runtime/backends/llama-cpp/backend.ts';
import { type GgufFacts, readGguf } from '../src/runtime/backends/llama-cpp/gguf.ts';
import { llamaLaunch } from '../src/runtime/backends/llama-cpp/launch.ts';
import { inspectGguf, probeLlamaServer, supervisedLlamaCpp } from '../src/runtime/backends/llama-cpp/native.ts';
import { ATTESTATION_SCHEMA, LLAMA_CPP_RUNTIME, LLAMA_CPP_SETTINGS_SCHEMA } from '../src/runtime/backends/llama-cpp/settings.ts';
import { Gateway } from '../src/runtime/gateway.ts';
import { type RuntimeProfile, sealProfile } from '../src/runtime/profile.ts';
import { buildDigestOf, launchDigestOf } from '../src/runtime/supervisor/launch.ts';
import { type RuntimeProcess, Supervisor } from '../src/runtime/supervisor/process.ts';
import { fixtureProfile } from '../src/testing/fixture-backend.ts';
import { RANDOM_GGUF, RANDOM_TEMPLATE, randomGguf, randomPromptTokens, randomTokensOf } from '../src/testing/random-gguf.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority } from '../src/testing/synthetic-authority.ts';

const MB = 1024 ** 2, CONTEXT = RANDOM_GGUF.contextTokens, RUNS = 10, NAME = 'random';
const given = process.argv[2];
if (!given || process.argv.length > 3) { console.error('usage: node bin/run.mjs scripts/llama-random-run.ts /path/to/llama-server'); process.exit(2); }

const checks: Record<string, boolean> = {}, check = (name: string, ok: boolean): void => { checks[name] = ok; };
const codeOf = async (work: Promise<unknown>): Promise<string> => { try { await work; return 'OK'; } catch (e) { if (e instanceof Refusal) return e.code; if (e instanceof BackendError) return e.failure; throw e; } };
const middle = (all: readonly number[]): number => { const v = [...all].sort((a, b) => a - b), i = v.length >> 1; return Math.round((v.length % 2 ? v[i]! : (v[i - 1]! + v[i]!) / 2) * 10) / 10; };

const dir = mkdtempSync(join(tmpdir(), 'sceno-random-')), supervisor = new Supervisor({ clock: systemClock }), limit = AbortSignal.timeout(100_000);
try {
  const write = (folder: string, bytes: Buffer): string => { const path = join(dir, folder); mkdirSync(path, { mode: 0o700 }); writeFileSync(join(path, RANDOM_GGUF.name), bytes, { mode: 0o600 }); return path; };
  const bytes = randomGguf();
  if (sha256(bytes) !== RANDOM_GGUF.sha256) throw new Refusal('ARTIFACT_MISMATCH', 'the generated file is not the one that this script may run');
  const file: ArtifactFile = { path: RANDOM_GGUF.name, role: 'weights', bytes: RANDOM_GGUF.bytes, sha256: RANDOM_GGUF.sha256 }, folder = write('model', bytes), changed = write('changed', randomGguf(2));

  const path = realpathSync(given), program = { path, sha256: sha256(readFileSync(path)) }, { buildInfo } = await probeLlamaServer(program, limit), base = fixtureProfile();
  let facts: GgufFacts | null = null;
  // The tokenizer digest comes from the file itself, which has a fixed digest.
  const open = async (from: string, profile: RuntimeProfile, signal: AbortSignal) => { const a = await openArtifacts(from, [file], () => [], { signal }); try { facts = inspectGguf(a, profile); return a; } catch (e) { a.close(); throw e; } };
  const first = await openArtifacts(folder, [file], () => []), header = readGguf(first.files[0]!.fd);
  first.close();

  const draft: RuntimeProfile = {
    ...base, format: 'gguf', endpoint: `owned:${NAME}`, memory: { requiredBytes: 64 * MB, limitBytes: 1024 * MB }, limits: { maxOutputTokens: 512, maxWallMs: 30_000, maxResponseBytes: 8 * MB, loadMs: 60_000, unloadMs: 10_000 },
    identity: { modelId: 'random-numbers', modelDigest: roleDigest([file], 'weights'), tokenizerDigest: header.tokenizerDigest, chatTemplateDigest: sha256(RANDOM_TEMPLATE), quantization: 'F16', contextTokens: CONTEXT },
  };
  const launch = llamaLaunch({ program, device: 'cpu', profile: draft, modelFile: file.path, threads: Math.min(4, cpus().length), limits: { memoryBytes: 1024 * MB, tasks: 128, startMs: 60_000, lifetimeMs: 100_000, strictMemory: false } });
  const digests = { buildDigest: buildDigestOf(launch), launchDigest: launchDigestOf(launch) };
  const settings = { schema: LLAMA_CPP_SETTINGS_SCHEMA, launchDigest: digests.launchDigest, grammar: null, tokenizerProbes: ['a b~', 'é'].map((text) => ({ text, tokens: randomTokensOf(text) })) };
  const { profile } = sealProfile({ ...draft, runtime: { name: LLAMA_CPP_RUNTIME, version: buildInfo, buildDigest: digests.buildDigest }, backendDigest: digestJson(settings) });

  // The normal way, with the best papers that a test authority can write.
  const authority = syntheticAuthority(), grant = nativeGrant(profile), now = Date.now(), deviceBytes = 8192 * MB;
  const admission = new NativeAdmission({ signed: authority.issue({ ...grant, runtime: { ...grant.runtime, launchDigest: digests.launchDigest }, notBefore: now - 1000, expiresAt: now + 600_000 }), authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock: systemClock });
  const gated = supervisedLlamaCpp({ supervisor, name: NAME, settings, buildInfo, launch, folder, admission, epoch: () => 1, deviceBytes: () => deviceBytes, clock: systemClock });
  check('the gateway refuses the file', await codeOf(new Gateway({ profile, backend: gated, grant: admission, epoch: () => 1, deviceBytes, clock: systemClock }).load()) === 'REAL_MODEL_DISABLED' && supervisor.receipts.length === 0);

  const start = (from: string, p = profile): Promise<RuntimeProcess> => supervisor.start({
    name: NAME, launch, expected: digests, authorize: () => [], signal: limit, open: (signal) => open(from, p, signal),
    ready: async (transport, signal) => (await transport.json({ method: 'GET', path: '/health' }, signal) as { status?: unknown } | null)?.status === 'ok',
  });
  check('a changed file is refused', await codeOf(start(changed)) === 'ARTIFACT_MISMATCH');
  check('another quantization is refused', await codeOf(start(folder, { ...profile, identity: { ...profile.identity, quantization: 'Q8_0' } })) === 'ARTIFACT_MISMATCH');
  check('nothing was started until now', !supervisor.receipts.some((r) => r.event === 'started'));

  const before = performance.now(), server = await start(folder), startMs = Math.round(performance.now() - before), timings: LlamaTiming[] = [];
  const attest = async () => ({ schema: ATTESTATION_SCHEMA, endpoint: `owned:${NAME}`, ...digests, modelDigest: profile.identity.modelDigest, tokenizerDigest: facts!.tokenizerDigest, quantization: facts!.quantization });
  const connect = (s: object = settings) => llamaCppBackend({ transport: server.transport, settings: s, buildInfo, attest, clock: systemClock, onTiming: (t) => timings.push(t) });
  const wrong = { ...settings, tokenizerProbes: [{ text: 'a', tokens: [1] }] };
  check('a wrong tokenizer is refused', await codeOf(connect(wrong).load({ ...profile, backendDigest: digestJson(wrong) }, limit)) === 'IDENTITY_MISMATCH');
  check('a wrong template is refused', await codeOf(connect().load({ ...profile, identity: { ...profile.identity, chatTemplateDigest: 'a'.repeat(64) } }, limit)) === 'IDENTITY_MISMATCH');
  const backend = connect();
  check('the identity is confirmed', digestJson(await backend.load(profile, limit)) === digestJson(profile.identity));

  interface Asked { readonly input: number; readonly text: string; readonly end: Extract<StreamEvent, { type: 'end' }> | null; readonly firstMs: number }
  const ask = async (prompt: string, { maxOutputTokens = 64, outputSchema = null, signal = limit, onText }: { maxOutputTokens?: number; outputSchema?: object | null; signal?: AbortSignal; onText?: () => void } = {}): Promise<Asked> => {
    const input = await backend.countTokens(prompt, limit), asked = performance.now();
    let text = '', end: Asked['end'] = null, firstMs = 0;
    for await (const e of backend.generate({ prompt, maxOutputTokens, seed: 42, temperature: 0, stop: [], outputSchema: outputSchema as never }, signal)) {
      if (e.type === 'text') { firstMs ||= performance.now() - asked; text += e.text; onText?.(); } else end = e;
    }
    return { input, text, end, firstMs };
  };
  const a = await ask('repeat me'), other = await ask('something else'), again = await ask('repeat me');
  check('the tokens are the ones counted by hand', a.input === randomPromptTokens('repeat me') && a.end?.usage.inputTokens === a.input);
  check('the same prompt gives the same answer', a.text === again.text && a.text !== other.text);

  const json = await ask('give json', { maxOutputTokens: 256, outputSchema: { type: 'object', additionalProperties: false, required: ['ok', 'n'], properties: { ok: { type: 'boolean' }, n: { enum: [1, 2, 3] } } } });
  let value: { ok?: unknown; n?: unknown } = {};
  try { value = JSON.parse(json.text) as typeof value; } catch { /* the check fails */ }
  check('the answer is forced into the schema', json.end?.stopReason === 'stop' && typeof value.ok === 'boolean' && [1, 2, 3].includes(value.n as number) && Object.keys(value).length === 2);

  const stop = new AbortController();
  let cut = 0, cancelled = false;
  try { await ask('a long one', { maxOutputTokens: 512, signal: stop.signal, onText: () => { cut ||= performance.now(); stop.abort(); } }); } catch { cancelled = stop.signal.aborted; }
  const next = await ask('after'), nextMs = Math.round(performance.now() - cut);
  check('an answer can be cancelled, and the next one comes', cancelled && next.end !== null);

  const long = 'x'.repeat(CONTEXT - 64 - randomPromptTokens('')), full = await ask(long);
  check('a prompt and its answer can fill the context', full.input === CONTEXT - 64 && full.end !== null && full.end.usage.outputTokens <= 64);

  const measure = async (words: number): Promise<object> => {
    const got: { first: number; t: LlamaTiming }[] = [];
    for (let i = 0; i < RUNS; i++) { timings.length = 0; const r = await ask(`${i} ${'ab '.repeat(words)}`, { maxOutputTokens: 128 }); if (timings[0]) got.push({ first: r.firstMs, t: timings[0] }); }
    check(`every answer with ${words} words has its times`, got.length === RUNS);
    return got.length ? { inputTokens: got[0]!.t.promptTokens, firstTextMs: middle(got.map((g) => g.first)), inputTokensPerSecond: middle(got.map(({ t }) => (t.promptTokens * 1000) / t.promptMs)), outputTokensPerSecond: middle(got.map(({ t }) => (t.outputTokens * 1000) / t.outputMs)) } : {};
  };
  const times = [await measure(20), await measure(600)];

  const { released } = await backend.unload(limit), leaving = performance.now(), ended = await server.end(), endMs = Math.round(performance.now() - leaving);
  check('the process ends and its memory is back', released && ended && server.state === 'stopped');
  const failed = Object.keys(checks).filter((k) => !checks[k]);
  console.log(JSON.stringify({
    schema: 'sceno.model.random-run/v1', at: new Date().toISOString(), evidence: 'random numbers, no model', server: { buildInfo, sha256: program.sha256 }, file: RANDOM_GGUF, cpu: cpus()[0]?.model ?? null, threads: Math.min(4, cpus().length),
    checks, startMs, cancelToNextAnswerMs: nextMs, times, peakMiB: Math.round(server.peakBytes / MB), endMs, outcome: failed.length ? 'failed' : 'passed',
  }, null, 1));
  process.exitCode = failed.length ? 1 : 0;
} finally {
  await supervisor.endAll();
  rmSync(dir, { recursive: true, force: true });
}
