// Who may write a resource. Two writers, an unknown writer or an old state
// version all stop a change; the planner never picks a winner.
import { assertValid } from '../../../core/json-schema.ts';
import { digestJson } from '../../../core/digest.ts';
import { Refusal } from '../../../core/refusal.ts';
import { covers, type Change } from './diff.ts';
import { KIND_NAMES, type Kind } from './kinds.ts';
import { ENVIRONMENTS, MANAGERS, POINTER, POINTER_MAX, type Environment, type Manager, constant, hex64, int, list, nullable, obj, oneOf, parseTime, ref, refFor, set, str, time } from './primitives.ts';

export const PROJECTION_SCHEMA_ID = 'sceno.cloudflare.manager-projection/v1';

/**
 * What one manager says it owns, with everything sensitive already removed.
 * It is not Wrangler configuration, Terraform state or a Pulumi checkpoint: the
 * closed schema has no place for their values.
 */
export interface ManagerProjection {
  readonly schema: typeof PROJECTION_SCHEMA_ID;
  readonly manager: Manager;
  /** The configuration file or state that was read. */
  readonly stateRef: string;
  readonly stateDigest: string;
  /** Serial of the state. Null when nobody confirmed which version is current. */
  readonly stateVersion: number | null;
  readonly verifiedAt: string | null;
  readonly environment: Environment;
  readonly resources: readonly {
    readonly ref: string; readonly kind: Kind;
    /** JSON pointers this manager writes. "" means the whole resource. */
    readonly fields: readonly string[];
    readonly pending: 'none' | 'create' | 'update' | 'replace' | 'delete';
  }[];
}

export const PROJECTION_SCHEMA = obj({
  schema: constant(PROJECTION_SCHEMA_ID), manager: oneOf(...MANAGERS), stateRef: ref, stateDigest: hex64, stateVersion: nullable(int(0, Number.MAX_SAFE_INTEGER)),
  verifiedAt: nullable(time), environment: oneOf(...ENVIRONMENTS),
  resources: list(obj({ ref, kind: oneOf(...KIND_NAMES), fields: set(str(POINTER, POINTER_MAX), 200, 1), pending: oneOf('none', 'create', 'update', 'replace', 'delete') }), 5000),
});

export interface OwnerClaim {
  readonly ref: string;
  readonly resourceRef: string;
  readonly kind: Kind;
  readonly environment: Environment;
  readonly manager: Manager;
  readonly stateRef: string;
  readonly stateDigest: string;
  readonly stateVersion: number | null;
  readonly verifiedAt: string | null;
  readonly fields: readonly string[];
  readonly pending: ManagerProjection['resources'][number]['pending'];
}

export function claimsOf(input: unknown): OwnerClaim[] {
  const p = assertValid<ManagerProjection>(PROJECTION_SCHEMA, input, 'manager projection');
  return p.resources.map((r) => {
    const body = {
      resourceRef: r.ref, kind: r.kind, environment: p.environment, manager: p.manager, stateRef: p.stateRef, stateDigest: p.stateDigest,
      stateVersion: p.stateVersion, fields: [...r.fields].sort(), pending: r.pending,
    };
    return { ref: refFor('owner', body), ...body, verifiedAt: p.verifiedAt };
  });
}

/** All claims on one resource. `complete` is false when any manager could not be read. */
export interface ClaimSet { readonly complete: boolean; readonly claims: readonly OwnerClaim[] }

/** The claims of a set of projections, for a resource. */
export const collectClaims = (projections: readonly unknown[], resourceRef: string, complete = true): ClaimSet =>
  ({ complete, claims: projections.flatMap(claimsOf).filter((c) => c.resourceRef === resourceRef) });

const overlap = (a: OwnerClaim, b: OwnerClaim): boolean => a.fields.some((x) => b.fields.some((y) => covers(x, y) || covers(y, x)));

/**
 * The one owner of every changed field, or a refusal:
 *   OWNER_UNVERIFIED  no claim, an unread manager, an unconfirmed or old state version
 *   OWNER_CONFLICT    two claims reach the same field, or one manager holds it in two states
 *   OWNER_MISMATCH    the caller named another owner
 *   OWNER_PENDING     a claimant already has an unapplied change for this resource
 *   OWNER_PARTIAL     a changed field belongs to nobody or to a second owner
 */
export function resolveOwner(input: {
  set: ClaimSet; ownerRef: string; targetRef: string; kind: Kind; environment: Environment; changes: readonly Change[]; now: number; maxAgeMs: number;
}): OwnerClaim {
  const { claims, complete } = input.set;
  if (!complete) throw new Refusal('OWNER_UNVERIFIED', 'not every manager could be read');
  if (!claims.length) throw new Refusal('OWNER_UNVERIFIED', 'no manager claims this resource');
  for (const c of claims) {
    if (c.resourceRef !== input.targetRef || c.kind !== input.kind || c.environment !== input.environment) throw new Refusal('OWNER_UNVERIFIED', 'a claim is for another resource, kind or environment');
    const at = c.verifiedAt === null ? Number.NaN : parseTime(c.verifiedAt);
    if (c.stateVersion === null || !(at <= input.now && input.now - at <= input.maxAgeMs)) throw new Refusal('OWNER_UNVERIFIED', `the ${c.manager} state version is not confirmed`);
  }
  claims.forEach((a, i) => claims.slice(i + 1).forEach((b) => {
    if (overlap(a, b)) throw new Refusal('OWNER_CONFLICT', a.manager === b.manager ? `two ${a.manager} states claim this resource` : `${[a.manager, b.manager].sort().join(' and ')} both claim it`);
  }));
  // Any manager that is about to act could undo or outrun this change.
  const busy = claims.find((c) => c.pending !== 'none');
  if (busy) throw new Refusal('OWNER_PENDING', `the ${busy.manager} state has an unapplied ${busy.pending}`);
  const owner = claims.find((c) => c.ref === input.ownerRef);
  if (!owner) throw new Refusal('OWNER_MISMATCH', 'the named owner holds no claim on this resource');
  const outside = input.changes.filter((c) => !owner.fields.some((f) => covers(f, c.path)));
  if (outside.length) throw new Refusal('OWNER_PARTIAL', outside.map((c) => `${c.path || '/'} is outside this owner's fields`));
  return owner;
}

/** Leaves out when the claim was confirmed, so confirming it again changes no plan. */
export const claimDigest = ({ verifiedAt: _, ...claim }: OwnerClaim): string => digestJson(claim);
