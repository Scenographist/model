// How the adapters of the change issues talk to a transport: one request, one
// deadline, and three answers to a write. Only simulated transports exist here.
import type { Clock } from '../../../core/clock.ts';
import { canonicalJson, isPlainObject, type JsonObject } from '../../../core/json-schema.ts';
import { within } from './effect.ts';
import type { DispatchRequest, DispatchResult } from './ports.ts';
import { parseTime, refFor } from './primitives.ts';

/** The same seam as the adapters of #72 and the simulator of #74. */
export interface ApiRequest { readonly operationId: string; readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; readonly path: string; readonly query?: Readonly<Record<string, string | number>>; readonly body?: JsonObject }
export interface SendContext { readonly credential: { readonly ref: string; readonly secret: string }; readonly requestId: string; readonly timeoutMs?: number }
export interface ApiAnswer { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body: string }
export interface Transport { send(request: ApiRequest, context: SendContext): Promise<ApiAnswer> }

export interface WirePorts {
  readonly clock: Clock;
  readonly transport: Transport;
  readonly credentials: { resolve(ref: string): { readonly ref: string; readonly secret: string } | null };
  readonly requestId: string;
  readonly timeoutMs?: number;
}

/** The provider said no, or nothing was sent. Everything else that goes wrong is an unknown outcome. */
export class Refused extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) { super(message); this.status = status; }
}
/** A definite "no". Any other status leaves open what happened. */
const REFUSALS: ReadonlySet<number> = new Set([400, 401, 403, 404, 405, 409, 413, 415, 422, 429]);

export const asText = (v: unknown): string => { if (typeof v !== 'string' || !v || v.length > 500) throw new Error('unexpected answer'); return v; };
export const asObject = (v: unknown): JsonObject => { if (!isPlainObject(v)) throw new Error('unexpected answer'); return v; };
export const asArray = (v: unknown): unknown[] => { if (!Array.isArray(v) || v.length > 1000) throw new Error('unexpected answer'); return v; };
/** An identifier goes into a path, so it may hold nothing that changes the path. */
export const segment = (v: string): string => { if (!/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw new Refused('bad identifier'); return v; };

const PAGE = 100;
const MAX_PAGES = 10;

export class Wire {
  readonly #p: WirePorts;
  constructor(ports: WirePorts) { this.#p = ports; }

  async call(credentialRef: string, operationId: string, method: ApiRequest['method'], path: string, more: Pick<ApiRequest, 'query' | 'body'> = {}): Promise<unknown> {
    return (await this.#send(credentialRef, operationId, method, path, more))['result'];
  }
  async #send(credentialRef: string, operationId: string, method: ApiRequest['method'], path: string, more: Pick<ApiRequest, 'query' | 'body'>): Promise<JsonObject> {
    const credential = this.#p.credentials.resolve(credentialRef);
    if (!credential || credential.ref !== credentialRef) throw new Refused('no credential');
    const timeoutMs = this.#p.timeoutMs ?? 5_000;
    const answer = await within(this.#p.clock, timeoutMs, () => this.#p.transport.send({ operationId, method, path, ...more }, { credential, requestId: this.#p.requestId, timeoutMs }));
    if (REFUSALS.has(answer.status)) throw new Refused('refused', answer.status);
    if (answer.status !== 200 && answer.status !== 201) throw new Error('no usable answer');
    let parsed: unknown = null;
    // The message of a parse error quotes the answer.
    try { parsed = JSON.parse(answer.body); } catch { /* not an object, so refused below */ }
    const envelope = asObject(parsed);
    if (envelope['success'] !== true) throw new Error('no usable answer');
    return envelope;
  }

  /** A resource, or null when the provider says that it does not exist. */
  async find(credentialRef: string, operationId: string, path: string): Promise<JsonObject | null> {
    try { return asObject(await this.call(credentialRef, operationId, 'GET', path)); } catch (e) {
      if (e instanceof Refused && e.status === 404) return null;
      throw e;
    }
  }

  /** Every item of a list. A list that does not end within ten pages is not a basis for "there is none". */
  async all(credentialRef: string, operationId: string, path: string, items: (result: unknown) => unknown[] = asArray): Promise<JsonObject[]> {
    const out: JsonObject[] = [];
    let before = '';
    for (let page = 1; page <= MAX_PAGES; page++) {
      const answer = await this.#send(credentialRef, operationId, 'GET', path, { query: { page, per_page: PAGE } });
      const got = items(answer['result']).map(asObject);
      // Not every list documents pages. One that ignores them sends the same again: all of it when that is more than we asked for, and otherwise nobody knows.
      const same = canonicalJson(got);
      if (got.length && same === before) {
        if (page === 2 && got.length > PAGE) return out;
        throw new Error('the list repeats itself');
      }
      before = same;
      out.push(...got);
      // Some lists give shorter pages than asked for, and say so.
      const info = isPlainObject(answer['result_info']) ? answer['result_info'] : {};
      const total = info['total_count'];
      if (typeof total === 'number' && !got.length && out.length < total) throw new Error('the list is incomplete');
      if (typeof total === 'number' ? out.length >= total : got.length < (typeof info['per_page'] === 'number' ? Math.min(info['per_page'], PAGE) : PAGE)) return out;
    }
    throw new Error('the list is too long');
  }

  /**
   * The one write of a plan. `prepare` may read and gives the call to make; when
   * it throws, nothing was sent. `accepted` sees the answer before anyone else.
   */
  async write(q: DispatchRequest, prepare: () => Promise<Pick<ApiRequest, 'method' | 'path' | 'body'> & { readonly credentialRef: string }>, accepted: (result: unknown) => Promise<unknown> = async () => null): Promise<DispatchResult> {
    let call: Awaited<ReturnType<typeof prepare>>;
    try { call = await prepare(); } catch { return { kind: 'not-sent', code: 'NOT_PREPARED' }; }
    if (!(parseTime(q.notAfter) > this.#p.clock.now())) return { kind: 'not-sent', code: 'TOO_LATE' };
    let result: unknown;
    try { result = await this.call(call.credentialRef, q.operationId, call.method, call.path, call.body ? { body: call.body } : {}); } catch (error) {
      if (error instanceof Refused) return { kind: 'rejected', code: 'PROVIDER' };
      throw error;
    }
    return { kind: 'accepted', receiptRef: refFor('rcpt', { operation: q.operationId, answer: await accepted(result) ?? null, key: q.idempotencyDigest }) };
  }
}
