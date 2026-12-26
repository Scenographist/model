// Puts the transport port of this module on top of the bounded transport (#82).
//
// That transport gives a projection, and keeps the provider's answer to itself.
// The readers here need the answer, since what may be kept depends on what is
// assigned. So the broker's own wire remembers the last answer of each request
// until its reader has it. Limits, retries, credentials and audit stay where
// they are. Only reads can pass, and an agent never gets to this port.
//
// The types are written out, so that this module does not depend on #82.
import { isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import { type Catalog, type Environment, type OperationSpec, operationId, type Result } from '../../architecture/catalog/index.ts';
import type { FailureCode, Params, TransportPort, TransportResult } from './ports.ts';

interface Response { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body: string }
interface WireLike<Q, C extends { readonly requestId: string }> { send(request: Q, context: C): Promise<Response> }
/** Who asks. From the session and the policy engine, never from a request. */
export interface Asker { readonly tenant: string; readonly subject: string; readonly environment: Environment; readonly credentialRef: string; readonly credentialGeneration: number; readonly policyRevision: string }
interface Bounded { request(operation: string, scope: Asker & { readonly values: Readonly<Record<string, string>> }, input: JsonObject, signal: AbortSignal): Promise<Result> }

export interface OverTransport<Q, C extends { readonly requestId: string }> {
  readonly catalog: Catalog;
  readonly wire: WireLike<Q, C>;
  /** Makes the bounded transport on the given wire, which is `wire` with a memory. */
  readonly bounded: (wire: WireLike<Q, C>) => Bounded;
  readonly asker: () => Asker;
  /** Operations that answer with content, such as source, and not with JSON. Their result is `{contentType, body}`, with bytes as the body. */
  readonly content?: readonly string[];
  /** A fresh UUID for each request. */
  readonly newRequestId: () => string;
}

/** The list ended early, and the bounded transport says why. */
const EARLY = ['page-loop', 'page-limit', 'call-limit', 'more-not-shown'];
const TARGET = `ref_${'0'.repeat(40)}`;

/** The scope values that a call needs. All come from the assigned resource, under the provider's own parameter names. */
function valuesOf(o: OperationSpec, accountId: string, zoneId: string | undefined, given: Params): Record<string, string> {
  const p = o.provider;
  const query = p.kind === 'rest' ? Object.fromEntries(Object.entries(p.query).flatMap(([k, q]) => ('from' in q ? [[k, q.from]] : []))) : {};
  const named: Readonly<Record<string, string>> = p.kind === 'rest' ? { ...p.params, ...query, ...p.body?.values } : p.kind === 'graphql' ? p.variables : {};
  const out: Record<string, string> = { 'account.id': accountId, ...(zoneId === undefined ? {} : { 'zone.id': zoneId }) };
  for (const [name, from] of Object.entries(named)) if (/^(target|parent)\./.test(from) && Object.hasOwn(given, name)) out[from] = String(given[name]);
  return out;
}

export function overTransport<Q, C extends { readonly requestId: string }>({ catalog, wire, bounded, asker, content = [], newRequestId }: OverTransport<Q, C>): TransportPort {
  const kept = new Map<string, Response>();
  const specs = new Map(catalog.operations.filter((o) => o.effect === 'read').map((o) => [operationId(o), o]));
  /** The type of the content, for an answer that is content and not too large. */
  const contentType = (operation: string, { status, headers, body }: Response): string | null => {
    const type = headers['content-type'];
    return content.includes(operation) && status >= 200 && status < 300 && type !== undefined && !/^application\/json\b/i.test(type) && Buffer.byteLength(body) <= specs.get(operation)!.budget.responseBytes ? type : null;
  };
  const running = new Map<string, string>();
  const transport = bounded({
    async send(request, context) {
      kept.delete(context.requestId);
      const response = await wire.send(request, context);
      kept.set(context.requestId, response);
      // The bounded transport reads JSON only, so it gets the type in place of the content.
      const type = contentType(running.get(context.requestId)!, response);
      return type === null ? response : { ...response, body: JSON.stringify({ success: true, result: { contentType: type } }) };
    },
  });
  return {
    async request(id, scope, params, signal, next): Promise<TransportResult> {
      const spec = specs.get(id);
      if (!spec) return { ok: false, code: 'INVALID', requestId: null };
      const requestId = newRequestId();
      const { pageSize, from, to } = params;
      const input: JsonObject = {
        v: 1, requestId, target: TARGET, ...(spec.discriminator === null ? {} : { [spec.discriminator]: spec.variant }), ...(spec.windowHours === null ? {} : { window: { from: String(from), to: String(to) } }),
        ...(spec.paging && (pageSize !== undefined || next !== undefined) ? { page: { ...(pageSize === undefined ? {} : { limit: pageSize as number }), ...(next === undefined ? {} : { cursor: next }) } } : {}),
      };
      running.set(requestId, id);
      try {
        const result = await transport.request(id, { ...asker(), values: valuesOf(spec, scope.accountId, scope.zoneId, { ...params, ...scope.path }) }, input, signal);
        const answer = kept.get(requestId);
        const fail = (code: FailureCode): TransportResult => ({ ok: false, code, requestId });
        // The bounded transport does not tell "not there" from "not allowed". This is an assigned resource, so its reader may know.
        // Nor does it say who refused. Without an answer, nothing was sent.
        if (result.data === undefined) return fail(result.error?.code !== 'DENIED' ? result.error?.code ?? 'UNKNOWN' : !answer ? 'NOT_SENT' : answer.status === 404 ? 'NOT_FOUND' : 'DENIED');
        const type = answer ? contentType(id, answer) : null;
        if (type !== null) {
          // The wire gives text. A byte that was not text is lost, and a digest without it would be wrong.
          return answer!.body.includes('\ufffd') ? fail('PROVIDER') : { ok: true, result: { contentType: type, body: new Uint8Array(Buffer.from(answer!.body)) }, requestId, next: null };
        }
        const body: unknown = answer ? JSON.parse(answer.body) : null;
        if (!isPlainObject(body)) return fail('PROVIDER');
        const single = !spec.paging || spec.paging.codec === 'single';
        return {
          ok: true, result: spec.provider.kind === 'graphql' ? body['data'] : body['result'], requestId,
          // One answer that holds everything is not read again for its next part. The page limit is about what an agent sees of it.
          next: single ? null : result.next ?? null, ...(result.warnings.includes('provider-partial') ? { partialErrors: 1 } : {}), ...(result.warnings.some((w) => EARLY.includes(w) && !(single && w === 'page-limit')) ? { incomplete: true as const } : {}),
        };
      } finally {
        kept.delete(requestId);
        running.delete(requestId);
      }
    },
  };
}
