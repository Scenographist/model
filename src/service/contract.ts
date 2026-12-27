// The one contract between the product and this repository's model service.
// The schema and the shared cases are files, and the product holds the same
// bytes, so a change on one side fails the other side's tests.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sha256 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { Refusal } from '../core/refusal.ts';
import { parseStrictJson } from '../runtime/strict-json.ts';

export const CONTRACT = 'scenographist.model-service/v1';
/** SHA-256 of contracts/model-service/contract.v1.json. The product pins the same value. */
export const CONTRACT_SHA256 = 'd4818c9eaa0986478a6f3352371a2a8abb039e6f96c5478d848c1fc9eff10b01';
/** SHA-256 of contracts/model-service/cases.v1.json. The product pins the same value. */
export const CASES_SHA256 = 'e9e29a215c25cc921fa80cb5a3098c24db4a963042ef4ae5f826de292d0ef918';

const file = (name: string): string => readFileSync(new URL(`../../contracts/model-service/${name}`, import.meta.url), 'utf8');
export const contractText = (): string => file('contract.v1.json');
export const casesText = (): string => file('cases.v1.json');
const schemas = (JSON.parse(contractText()) as { schemas: Record<'request' | 'response' | 'cancellation', unknown> }).schemas;

export type Category = 'scene.command' | 'scene.question' | 'brief.breakdown' | 'request.plan';
export type SceneTool = 'scene.summary' | 'scene.find' | 'scene.object' | 'scene.distance';

export interface ContextItem {
  readonly ref: string;
  readonly kind: 'instruction' | 'scene' | 'brief' | 'transcript' | 'catalogue';
  readonly mediaType: 'application/json' | 'text/plain';
  readonly sha256: string;
  readonly text: string;
}
export interface ServiceRequest {
  readonly contract: typeof CONTRACT;
  readonly kind: 'request';
  readonly requestId: string;
  readonly cancellationId: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly caller: { readonly accountId: string; readonly projectId: string | null; readonly sessionId: string | null };
  readonly scene: { readonly sceneId: string; readonly baseRevision: number; readonly snapshotSha256: string } | null;
  readonly context: readonly ContextItem[];
  readonly task: { readonly category: Category; readonly instructionRef: string };
  readonly model: { readonly id: string; readonly revision: string };
  readonly budget: { readonly maxInputTokens: number; readonly maxOutputTokens: number; readonly maxWallMs: number; readonly maxMemoryBytes: number; readonly maxToolCalls: number };
  readonly tools: readonly SceneTool[];
  readonly output: { readonly schemaId: string; readonly schemaSha256: string; readonly schemaText: string };
}
export interface ToolReceipt { readonly tool: SceneTool; readonly inputText: string; readonly resultSha256: string }
export interface ServiceResponse {
  readonly contract: typeof CONTRACT;
  readonly kind: 'response';
  readonly requestId: string;
  readonly requestSha256: string;
  readonly status: 'completed' | 'refused' | 'cancelled' | 'failed';
  readonly output: { readonly text: string; readonly sha256: string } | null;
  readonly error: { readonly code: string; readonly message: string } | null;
  readonly model: { readonly id: string; readonly revision: string };
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly wallMs: number; readonly toolCalls: number };
  readonly evidence: {
    /** `fixture`: a script answered and no model ran. */
    readonly kind: 'fixture' | 'model';
    readonly runtime: { readonly name: string; readonly version: string };
    readonly profileSha256: string;
    readonly contextSha256: readonly string[];
    readonly tools: readonly ToolReceipt[];
  };
}
export interface Cancellation {
  readonly contract: typeof CONTRACT;
  readonly kind: 'cancellation';
  readonly cancellationId: string;
  readonly accountId: string;
}

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Longest a request may ask to live. A nonce is remembered for longer than this. */
export const MAX_LIFETIME_MS = 10 * 60_000;

function shaped(kind: keyof typeof schemas, text: string): unknown {
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw new Refusal('BODY_TOO_LARGE', `a document may hold ${MAX_BODY_BYTES} bytes`);
  const value = parseStrictJson(text);
  const { valid, errors } = validate(schemas[kind], value);
  if (!valid) throw new Refusal('CONTRACT_VIOLATION', errors.slice(0, 5).map((e) => `${e.path || '/'} fails ${e.keyword}`));
  return value;
}

/** What a schema cannot say. The product makes the same checks, in the same order. */
export function requestProblem(r: ServiceRequest): string | null {
  if (r.expiresAtMs <= r.issuedAtMs || r.expiresAtMs - r.issuedAtMs > MAX_LIFETIME_MS) return 'LIFETIME_REFUSED';
  const refs = new Map(r.context.map((c) => [c.ref, c]));
  if (refs.size !== r.context.length) return 'CONTEXT_REF_REPEATED';
  if (r.context.some((c) => sha256(c.text) !== c.sha256)) return 'CONTEXT_DIGEST_MISMATCH';
  if (refs.get(r.task.instructionRef)?.kind !== 'instruction') return 'INSTRUCTION_MISSING';
  const scenes = r.context.filter((c) => c.kind === 'scene');
  if (scenes.length > 1 || (scenes[0]?.sha256 ?? null) !== (r.scene?.snapshotSha256 ?? null)) return 'SCENE_MISMATCH';
  if (r.scene && r.caller.projectId === null) return 'PROJECT_MISSING';
  if (r.task.category.startsWith('scene.') && !r.scene) return 'SCENE_MISSING';
  if (r.tools.length > 0 !== r.budget.maxToolCalls > 0) return 'TOOL_BUDGET_MISMATCH';
  if (r.tools.length && !r.scene) return 'SCENE_MISSING';
  if (sha256(r.output.schemaText) !== r.output.schemaSha256) return 'OUTPUT_SCHEMA_MISMATCH';
  return null;
}
export function readRequest(text: string): ServiceRequest {
  const r = shaped('request', text) as ServiceRequest;
  const problem = requestProblem(r);
  if (problem) throw new Refusal(problem, 'the request contradicts itself');
  return r;
}
export const readCancellation = (text: string): Cancellation => shaped('cancellation', text) as Cancellation;

/** Whether an answer belongs to this request and says one thing. */
export function responseProblem(r: ServiceResponse, request: ServiceRequest, requestText: string): string | null {
  if (r.requestId !== request.requestId || r.requestSha256 !== sha256(requestText)) return 'RESPONSE_FOR_ANOTHER_REQUEST';
  if (r.model.id !== request.model.id || r.model.revision !== request.model.revision) return 'MODEL_MISMATCH';
  if ((r.status === 'completed') !== (r.output !== null) || (r.status === 'completed') !== (r.error === null)) return 'STATUS_MISMATCH';
  if (r.output && sha256(r.output.text) !== r.output.sha256) return 'OUTPUT_DIGEST_MISMATCH';
  const { usage, evidence } = r, { budget } = request;
  if (r.status === 'completed' && (usage.inputTokens > budget.maxInputTokens || usage.outputTokens > budget.maxOutputTokens || usage.wallMs > budget.maxWallMs || usage.toolCalls > budget.maxToolCalls)) return 'BUDGET_EXCEEDED';
  if (evidence.contextSha256.join() !== request.context.map((c) => c.sha256).join()) return 'CONTEXT_MISMATCH';
  if (evidence.tools.length !== usage.toolCalls || evidence.tools.some((t) => !request.tools.includes(t.tool))) return 'TOOL_EVIDENCE_MISMATCH';
  return null;
}
export function readResponse(text: string, request: ServiceRequest, requestText: string): ServiceResponse {
  const r = shaped('response', text) as ServiceResponse;
  const problem = responseProblem(r, request, requestText);
  if (problem) throw new Refusal(problem, 'the response does not fit the request');
  return r;
}

export interface Envelope { readonly keyId: string; readonly timestampMs: string; readonly nonce: string; readonly signature: string }
export const HEADERS = { keyId: 'x-sceno-key-id', timestampMs: 'x-sceno-timestamp', nonce: 'x-sceno-nonce', signature: 'x-sceno-signature' } as const;

/** One signature per direction, path and nonce, so none can stand in for another. */
export function sign(key: Uint8Array, direction: 'request' | 'response', path: string, e: Omit<Envelope, 'signature'>, body: string): string {
  if (key.byteLength < 32) throw new Refusal('KEY_TOO_SHORT', 'a service key needs at least 32 bytes');
  return createHmac('sha256', key).update([CONTRACT, direction, path, e.keyId, e.timestampMs, e.nonce, sha256(body)].join('\n')).digest('hex');
}
export function signatureMatches(key: Uint8Array, direction: 'request' | 'response', path: string, e: Envelope, body: string): boolean {
  const expected = Buffer.from(sign(key, direction, path, e, body), 'hex');
  const given = Buffer.from(/^[0-9a-f]{64}$/.test(e.signature) ? e.signature : '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
