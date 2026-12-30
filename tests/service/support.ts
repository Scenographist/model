import { randomUUID } from 'node:crypto';
import { ManualClock } from '../../src/core/clock.ts';
import { digestJson, sha256 } from '../../src/core/digest.ts';
import { Gateway } from '../../src/runtime/gateway.ts';
import { casesText, HEADERS, type ServiceRequest, type ServiceResponse, sign } from '../../src/service/contract.ts';
import { type HttpOut, ModelService, PATHS } from '../../src/service/service.ts';
import type { Replay } from '../../src/service/replay/replay.ts';
import { fixtureBackend, type FixtureBackendOptions, fixtureGrant, fixtureProfile } from '../../src/testing/fixture-backend.ts';

interface Change { readonly path: string; readonly value?: unknown; readonly remove?: boolean }
interface Case { readonly name: string; readonly changes: readonly Change[]; readonly code: string | null }
export interface Cases {
  readonly request: { readonly text: string; readonly sha256: string; readonly cases: readonly Case[] };
  readonly response: { readonly text: string; readonly cases: readonly Case[] };
  readonly tools: { readonly cases: readonly { readonly tool: ServiceRequest['tools'][number]; readonly input: unknown; readonly result: string | null }[] };
  readonly signature: { readonly keyHex: string; readonly path: string; readonly keyId: string; readonly timestampMs: string; readonly nonce: string; readonly body: string; readonly request: string; readonly response: string };
}
export const cases = JSON.parse(casesText()) as Cases;

export function apply(text: string, changes: readonly Change[]): string {
  const doc = JSON.parse(text) as Record<string, unknown>;
  for (const { path, value, remove } of changes) {
    const keys = path.slice(1).split('/'), last = keys.pop() ?? '';
    const at = keys.reduce<Record<string, unknown>>((o, k) => o[k] as Record<string, unknown>, doc);
    if (remove) delete at[last]; else at[last] = value;
  }
  return JSON.stringify(doc);
}

export const KEY = Buffer.alloc(32, 7);
export const ANSWER = '{"calls":[{"input":{"id":"truss","position":{"x":0,"y":3,"z":0}},"tool":"move"}]}';
export const request = (changes: readonly Change[] = []): string => apply(cases.request.text, changes);
export const fresh = (changes: readonly Change[] = []): string => request([{ path: '/requestId', value: randomUUID() }, { path: '/cancellationId', value: randomUUID() }, ...changes]);

export async function setup(respond: NonNullable<FixtureBackendOptions['respond']>, { memory, backend = {}, now, replay, epoch = () => 1 }: { epoch?: () => number; memory?: number; backend?: FixtureBackendOptions; now?: number; replay?: (clock: ManualClock) => Promise<Replay> } = {}) {
  const base = JSON.parse(cases.request.text) as ServiceRequest;
  const clock = new ManualClock(now ?? base.issuedAtMs);
  const profile = fixtureProfile({
    identity: { ...fixtureProfile().identity, modelId: base.model.id, modelDigest: base.model.revision, contextTokens: 8192 },
    limits: { maxOutputTokens: 512, maxWallMs: 20_000, maxResponseBytes: 65_536, loadMs: 500, unloadMs: 200 },
  });
  const prompts: string[] = [];
  const gateway = new Gateway({
    profile, clock, epoch, deviceBytes: 8192, grant: fixtureGrant(digestJson(profile), clock.now()),
    backend: fixtureBackend(profile, { clock, ...backend, respond: (r) => { prompts.push(r.prompt); return respond(r); } }),
  });
  await gateway.load();
  const service = new ModelService({ gateway, clock, keys: new Map([['k1', KEY]]), ...(memory === undefined ? {} : { memory }), ...(replay ? { replay: await replay(clock) } : {}) });
  const headers = (body: string, path: string = PATHS.request, over: Partial<Record<keyof typeof HEADERS, string>> = {}, key: Uint8Array = KEY): Record<string, string> => {
    const e = { keyId: 'k1', timestampMs: String(clock.now()), nonce: randomUUID() as string, ...over };
    return { [HEADERS.keyId]: e.keyId, [HEADERS.timestampMs]: e.timestampMs, [HEADERS.nonce]: e.nonce, [HEADERS.signature]: over.signature ?? sign(key, 'request', path, e, body) };
  };
  const send = (body: string, path: string = PATHS.request, h = headers(body, path), signal?: AbortSignal): Promise<HttpOut> => service.handle({ method: 'POST', path, headers: h, body }, signal);
  const ask = async (body: string, signal?: AbortSignal): Promise<ServiceResponse> => {
    const out = await send(body, PATHS.request, headers(body), signal);
    if (out.status !== 200) throw new Error(`${out.status} ${out.body}`);
    return JSON.parse(out.body) as ServiceResponse;
  };
  return { service, gateway, clock, prompts, headers, send, ask, sha256 };
}
export const code = (out: HttpOut): string => (JSON.parse(out.body) as { error: { code: string } }).error.code;
export { sha256 };
