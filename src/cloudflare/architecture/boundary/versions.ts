// The core, an adapter and a project profile are released separately. They run
// together only when each says that it fits, and nothing falls back.
import { isPlainObject } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';

/** The contract of BrokerPort and of the shared request and result. */
export const CORE_CONTRACT = '1.0';
/** The two ways into the core. ChatGPT's managed integration is not one: it never reaches the core. */
export const ADAPTERS = ['mcp-stdio', 'library'] as const;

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
  const whole = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) > 0;
  const name = (v: unknown): boolean => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v);
  if (!name(core.host) || !name(profile.project) || !whole(profile.schema) || !Array.isArray(core.profileSchemas) || !core.profileSchemas.every(whole)) throw new Refusal('INVALID_MANIFEST', 'a host, project or schema version is not valid');
  if (!has) throw new Refusal('INVALID_MANIFEST', 'the core names no contract version');
  if (!ADAPTERS.includes(adapter.adapter)) out.push('the adapter is not one of the two');
  if (!fits(has, version(adapter.needsContract))) out.push(`the adapter does not fit core contract ${core.contract}`);
  if (!fits(has, version(profile.needsContract))) out.push(`the profile does not fit core contract ${core.contract}`);
  if (!core.profileSchemas.includes(profile.schema)) out.push('the core cannot read this profile schema');
  if (out.length) throw new Refusal('INCOMPATIBLE', out);
}

/** A decision that only the owner makes, and that nothing here can make. */
export interface HostDecision { readonly host: 'model-repository' | 'separate-package' | 'product-repository'; readonly decidedBy: string; readonly decidedOn: string; readonly record: string }

/** Effects need a host. Without the owner's decision there is none. */
export function requireHost(decision: HostDecision | null | undefined): HostDecision {
  if (decision === null || decision === undefined) throw new Refusal('HOST_UNDECIDED', 'the owner has not chosen where the broker runs');
  if (!isPlainObject(decision) || Object.keys(decision).sort().join() !== 'decidedBy,decidedOn,host,record') throw new Refusal('HOST_UNDECIDED', 'the decision has a missing or unknown field');
  const { host, decidedBy, decidedOn, record } = decision;
  if (host === 'model-repository') throw new Refusal('HOST_NOT_ALLOWED', 'this repository is offline and cannot host a provider client');
  if (host !== 'separate-package' && host !== 'product-repository') throw new Refusal('HOST_NOT_ALLOWED', 'the host is not one of the options');
  const day = typeof decidedOn === 'string' && /^20\d\d-\d\d-\d\d$/.test(decidedOn) ? Date.parse(`${decidedOn}T00:00:00Z`) : NaN;
  const real = Number.isFinite(day) && new Date(day).toISOString().startsWith(decidedOn);
  if (typeof decidedBy !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(decidedBy) || !real || typeof record !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/\d+(#[\w-]+)?$/.test(record)) throw new Refusal('HOST_UNDECIDED', 'the decision has no owner, date and public record');
  return Object.freeze({ host, decidedBy, decidedOn, record });
}
