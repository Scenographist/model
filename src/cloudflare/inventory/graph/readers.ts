// Readers turn provider answers into observations for the graph.
//
// Each checks ownership before anything else: an item that is not assigned is
// skipped before its other fields are looked at. An item without a readable
// identity could be the one that is looked for, so it makes the read partial.
import { isPlainObject } from '../../../core/json-schema.ts';
import { sha256 } from '../../../core/digest.ts';
import type { ResourceKind } from '../../architecture/catalog/index.ts';
import { SKIP } from './collect.ts';
import { nameAt, stringAt } from './fields.ts';
import type { Observation, ObservedNode } from './graph.ts';
import { ACCOUNTS, WORKERS, ZONE_CHECK, ZONES } from './operations.ts';
import type { AssignedScope } from './ports.ts';
import type { Read } from './session.ts';

export interface ReadContext {
  /** The scope the whole reading runs under. */
  readonly scope: AssignedScope;
  readonly read: Read;
  /** When the provider last answered about one resource, or 0. A read that cannot reach all starts with the oldest. */
  readonly answeredAt?: (kind: ResourceKind, account: string, subject: string) => number;
}
/** Reads everything of one kind that the scope holds. */
export type Reader = (context: ReadContext) => Promise<readonly Observation[]>;

export const HEX32 = /^[0-9a-f]{32}$/;
/** For a listing whose result is a plain array. */
export const asArray = (result: unknown): readonly unknown[] | null => (Array.isArray(result) ? result : null);
/** For a read of one thing. */
export const asOne = (result: unknown): readonly unknown[] | null => (isPlainObject(result) ? [result] : null);
/** A short digest that shows whether something changed, without showing what it is. */
export const revisionOf = (value: string): string => sha256(value).slice(0, 16);
export const nodeId = (n: ObservedNode): string => n.providerId;

/** Provider identities of one kind that this scope holds in one account. */
export const heldIn = (scope: AssignedScope, account: string, kind: ResourceKind): ReadonlySet<string> =>
  new Set(scope.resources.filter((r) => r.account === account && r.kind === kind).map((r) => r.providerId));

export const readAccounts: Reader = async ({ scope, read }) => {
  const out: Observation[] = [];
  for (const { alias, accountId } of scope.accounts) {
    const { items, coverage } = await read({
      operation: ACCOUNTS.read, place: { account: alias }, items: asOne, single: true, identity: nodeId,
      project: (item): ObservedNode | null => (stringAt(item, 'id', HEX32) === accountId ? { kind: 'account', providerId: accountId, facts: {} } : null),
    });
    out.push({ kind: 'account', account: alias, subject: accountId, coverage, nodes: items });
  }
  return out;
};

/** A zone item, with the account that the provider says holds it. */
const zone = (assigned: ReadonlySet<string>) => (item: unknown): ObservedNode | null | typeof SKIP => {
  const id = nameAt(item, 'id');
  if (id === undefined) return null;
  if (!assigned.has(id)) return SKIP;
  const holder = stringAt((item as { account?: unknown }).account, 'id', HEX32);
  // Without a holder there is no proof of ownership.
  return holder === undefined ? null : { kind: 'zone', providerId: id, facts: {}, accountId: holder };
};

export const readZones: Reader = async ({ scope, read, answeredAt = () => 0 }) => {
  const out: Observation[] = [];
  for (const { alias: account } of scope.accounts) {
    const assigned = scope.zones.filter((z) => z.account === account);
    // Nothing to look for, so there is no reason to ask.
    if (!assigned.length) continue;
    const listed = await read({
      operation: ZONES.read, place: { account }, items: asArray, identity: nodeId, project: zone(new Set(assigned.map((z) => z.zoneId))),
    });
    for (const n of listed.items) out.push({ kind: 'zone', account, subject: n.providerId, coverage: listed.coverage, nodes: [n] });
    // The listing holds only zones of this account that the token may see. One that is missing may have
    // moved, be hidden or be gone, and only a read by identity can tell.
    const missing = assigned.filter(({ zoneId }) => !listed.items.some((n) => n.providerId === zoneId)).map((z) => ({ z, at: answeredAt('zone', account, z.zoneId) })).sort((a, b) => a.at - b.at);
    for (const { z } of missing) {
      const one = await read({ operation: ZONE_CHECK, place: { account, zone: z.alias }, items: asOne, single: true, identity: nodeId, project: zone(new Set([z.zoneId])) });
      // It is not in the account that it was assigned from, and nothing says otherwise. A look that was never tried says nothing.
      const withdrawn = listed.coverage.state === 'complete' && one.coverage.state !== 'complete' && !one.items.length && (one.coverage.calls > 0 || one.coverage.state === 'inaccessible');
      out.push({ kind: 'zone', account, subject: z.zoneId, coverage: one.coverage, nodes: one.items, ...(withdrawn ? { withdrawn } : {}) });
    }
  }
  return out;
};

export const readWorkers: Reader = async ({ scope, read }) => {
  const out: Observation[] = [];
  for (const { alias: account } of scope.accounts) {
    const held = heldIn(scope, account, 'worker');
    if (!held.size) continue;
    const { items, coverage } = await read({
      operation: WORKERS.read, place: { account }, items: asArray, identity: nodeId,
      project: (item): ObservedNode | null | typeof SKIP => {
        const name = nameAt(item, 'id');
        if (name === undefined) return null;
        if (!held.has(name)) return SKIP;
        const date = stringAt(item, 'compatibility_date', /^\d{4}-\d{2}-\d{2}$/);
        const etag = stringAt(item, 'etag', /^[\x21-\x7e]{1,200}$/);
        return { kind: 'worker', providerId: name, facts: date === undefined ? {} : { compatibilityDate: date }, ...(etag === undefined ? {} : { revision: revisionOf(etag) }) };
      },
    });
    out.push({ kind: 'worker', account, coverage, nodes: items });
  }
  return out;
};

export const READERS: Readonly<Partial<Record<ResourceKind, Reader>>> = Object.freeze({ account: readAccounts, zone: readZones, worker: readWorkers });
