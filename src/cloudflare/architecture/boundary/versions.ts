// The core, an adapter and a project profile are released separately. They run
// together only when each says that it fits, and nothing falls back.
import { isPlainObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';

/** The contract of BrokerPort and of the shared request and result. */
export const CORE_CONTRACT = '1.0';
export const ADAPTERS = ['chatgpt-managed', 'mcp-stdio', 'library'] as const;

export interface CoreManifest { readonly kind: 'core'; readonly contract: string; readonly profileSchemas: readonly number[]; readonly host: 'none' | string }
export interface AdapterManifest { readonly kind: 'adapter'; readonly adapter: (typeof ADAPTERS)[number]; readonly needsContract: string }
export interface ProfileManifest { readonly kind: 'profile'; readonly project: string; readonly schema: number; readonly needsContract: string }

export const CORE: CoreManifest = Object.freeze({ kind: 'core', contract: CORE_CONTRACT, profileSchemas: Object.freeze([1]), host: 'none' });

const FIELDS = { core: ['contract', 'host', 'kind', 'profileSchemas'], adapter: ['adapter', 'kind', 'needsContract'], profile: ['kind', 'needsContract', 'project', 'schema'] } as const;
const version = (v: unknown): readonly [number, number] | null => {
  const m = typeof v === 'string' ? /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/.exec(v) : null;
  return m ? [Number(m[1]), Number(m[2])] : null;
};
const isManifest = (m: unknown, kind: keyof typeof FIELDS): boolean => isPlainObject(m) && m['kind'] === kind && Object.keys(m).sort().join() === FIELDS[kind].join();

/** Same major, and at least the minor that is needed. */
const fits = (has: readonly [number, number], needs: readonly [number, number] | null): boolean => needs !== null && has[0] === needs[0] && has[1] >= needs[1];

/** Throws unless the three fit. The host is not checked here: it is a decision, not a version. */
export function checkCompatible(core: CoreManifest, adapter: AdapterManifest, profile: ProfileManifest): void {
  const out: string[] = [];
  if (!isManifest(core, 'core') || !isManifest(adapter, 'adapter') || !isManifest(profile, 'profile')) throw new Refusal('INVALID_MANIFEST', 'a manifest has a missing or unknown field');
  const has = version(core.contract);
  if (!has || !Array.isArray(core.profileSchemas)) throw new Refusal('INVALID_MANIFEST', 'the core names no contract version');
  if (!ADAPTERS.includes(adapter.adapter)) out.push('the adapter is not one of the three');
  if (!fits(has, version(adapter.needsContract))) out.push(`the adapter does not fit core contract ${core.contract}`);
  if (!fits(has, version(profile.needsContract))) out.push(`the profile does not fit core contract ${core.contract}`);
  if (!core.profileSchemas.includes(profile.schema)) out.push('the core cannot read this profile schema');
  if (out.length) throw new Refusal('INCOMPATIBLE', out);
}

/** A decision that only the owner makes, and that nothing here can make. */
export interface HostDecision { readonly host: 'model-repository' | 'separate-package' | 'product-repository'; readonly decidedBy: string; readonly decidedOn: string; readonly record: string }

/** Effects need a host. Without the owner's decision there is none. */
export function requireHost(decision: HostDecision | null): HostDecision {
  if (decision === null) throw new Refusal('HOST_UNDECIDED', 'the owner has not chosen where the broker runs');
  if (decision.host === 'model-repository') throw new Refusal('HOST_NOT_ALLOWED', 'this repository is offline and cannot host a provider client');
  if (!decision.decidedBy || !/^20\d\d-\d\d-\d\d$/.test(decision.decidedOn) || !decision.record.startsWith('https://github.com/')) throw new Refusal('HOST_UNDECIDED', 'the decision has no owner, date and public record');
  return decision;
}
