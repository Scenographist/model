// Credentials for the adapters of the change issues. An adapter asks for a
// credential by handle and gets the handle back. The material is opened here,
// for one request, under the permit of the policy engine that is open now.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApiAnswer, ApiRequest, SendContext, Transport } from '../planner/index.ts';

/** Opens a credential of one permission group, lends it to `work` and closes it. */
export type Lend = (permission: string, work: (material: string) => Promise<ApiAnswer>) => Promise<ApiAnswer>;
export interface Leases { readonly read: Lend; /** Null while only reading is allowed. */ readonly write: { readonly permission: string; readonly lend: Lend } | null }

/** The group that a read needs, by the collection in its path. What is not here is not read. */
const READ_GROUPS: readonly (readonly [RegExp, string])[] = [
  [/^\/accounts\/[^/]+\/d1\//, 'D1 Read'], [/^\/accounts\/[^/]+\/r2\//, 'Workers R2 Storage Read'], [/^\/accounts\/[^/]+\/storage\/kv\//, 'Workers KV Storage Read'], [/^\/accounts\/[^/]+\/queues(\/|$)/, 'Queues Read'],
  [/^\/accounts\/[^/]+\/builds\//, 'Workers CI Read'], [/^\/accounts\/[^/]+\/workers\//, 'Workers Scripts Read'], [/^\/accounts\/[^/]+\/pages\//, 'Pages Read'], [/^\/accounts\/[^/]+\/access\//, 'Access: Apps and Policies Read'],
  [/^\/zones\/[^/]+\/dns_records(\/|$)/, 'DNS Read'], [/^\/zones\/[^/]+\/workers\/routes(\/|$)/, 'Workers Routes Read'], [/^\/zones\/[^/]+\/settings\//, 'Zone Settings Read'], [/^\/zones\/[^/]+\/rulesets(\/|$)/, 'Zone WAF Read'],
];
export const readGroup = (path: string): string | null => READ_GROUPS.find(([p]) => p.test(path))?.[1] ?? null;

export class LeasedTransport implements Transport {
  readonly #inner: Transport;
  readonly #now = new AsyncLocalStorage<{ readonly leases: Leases; written: boolean }>();
  constructor(inner: Transport) { this.#inner = inner; }

  /** What `work` sends, it sends under these leases. */
  under<T>(leases: Leases, work: () => Promise<T>): Promise<T> { return this.#now.run({ leases, written: false }, work); }

  async send(q: ApiRequest, context: SendContext): Promise<ApiAnswer> {
    const now = this.#now.getStore();
    if (!now) throw new Error('no action is running, so there is no credential');
    const go = (secret: string): Promise<ApiAnswer> => this.#inner.send(q, { ...context, credential: { ref: context.credential.ref, secret } });
    if (q.method === 'GET') {
      const group = readGroup(q.path);
      if (group === null) throw new Error('no permission is known for this read');
      return now.leases.read(group, go);
    }
    // One approval is one request. A second one would be a change that nobody approved.
    if (!now.leases.write || now.written) throw new Error('this action has no write left');
    now.written = true;
    return now.leases.write.lend(now.leases.write.permission, go);
  }
}
/** For the `credentials` port of an adapter: a handle stands for itself, and the transport above does the rest. */
export const HANDLES = Object.freeze({ resolve: (ref: string) => ({ ref, secret: '' }) });
