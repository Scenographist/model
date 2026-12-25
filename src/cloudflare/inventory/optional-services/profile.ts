// Which optional services one project uses. Each project brings its own
// profile, and without one everything is off.
import { isoTime, type Clock } from '../../../core/clock.ts';
import { isPlainObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type Environment, ENVIRONMENTS } from '../../architecture/catalog/index.ts';
import { CAPABILITIES, type Capability } from './operations.ts';

/** What somebody checked about the account's plan. It ends, because a plan can change. */
export interface Entitlement { readonly capability: Capability; readonly entitled: boolean; readonly validUntil: string }
export interface CapabilityProfile {
  readonly v: 1;
  readonly project: string;
  readonly environment: Environment;
  readonly enabled: readonly Capability[];
  readonly entitlements: readonly Entitlement[];
  /** Services that the product configuration of this environment binds. Null when nobody looked. */
  readonly declared: readonly Capability[] | null;
}

const bad = (what: string): never => { throw new Refusal('INVALID_PROFILE', what); };
const capabilities = (v: unknown, key: string): readonly Capability[] =>
  Array.isArray(v) && v.every((c) => CAPABILITIES.includes(c as Capability)) && new Set(v).size === v.length ? ([...v] as Capability[]) : bad(`${key} must be a list of known services`);
const exactly = (v: unknown, keys: readonly string[]): Record<string, unknown> =>
  isPlainObject(v) && Object.keys(v).sort().join() === [...keys].sort().join() ? v : bad(`needs exactly the fields ${keys.join(', ')}`);

export function capabilityProfile(value: unknown): CapabilityProfile {
  const p = exactly(value, ['v', 'project', 'environment', 'enabled', 'entitlements', 'declared']);
  if (p['v'] !== 1 || typeof p['project'] !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(p['project']) || !ENVIRONMENTS.includes(p['environment'] as Environment)) bad('the version, project or environment is not valid');
  if (!Array.isArray(p['entitlements'])) bad('entitlements must be a list');
  const entitlements = (p['entitlements'] as unknown[]).map((x): Entitlement => {
    const e = exactly(x, ['capability', 'entitled', 'validUntil']);
    const [capability] = capabilities([e['capability']], 'capability');
    const until = e['validUntil'];
    if (typeof e['entitled'] !== 'boolean' || typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(until) || Number.isNaN(Date.parse(until)) || new Date(until).toISOString() !== until) bad('an entitlement needs a yes or no and a UTC time');
    return { capability: capability!, entitled: e['entitled'] as boolean, validUntil: until as string };
  });
  if (new Set(entitlements.map((e) => e.capability)).size !== entitlements.length) bad('two entitlements are about one service');
  return {
    v: 1, project: p['project'] as string, environment: p['environment'] as Environment, enabled: capabilities(p['enabled'], 'enabled'), entitlements, declared: p['declared'] === null ? null : capabilities(p['declared'], 'declared'),
  };
}
export const entitledTo = (p: CapabilityProfile, capability: Capability, clock: Clock): 'yes' | 'no' | 'unknown' => {
  const e = p.entitlements.find((x) => x.capability === capability);
  return !e || e.validUntil <= isoTime(clock) ? 'unknown' : e.entitled ? 'yes' : 'no';
};
