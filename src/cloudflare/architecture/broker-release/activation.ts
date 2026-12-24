// Whether a deployment may reach a provider at all. In this repository the
// answer is always no: the host is not decided, and there is no client to use.
import { digestJson } from '../../../core/digest.ts';
import { isPlainObject, type JsonObject, type Schema, validate } from '../../../core/json-schema.ts';
import { Refusal } from '../../../core/refusal.ts';
import { type HostDecision, requireHost } from '../boundary/versions.ts';
import type { Clock } from '../../../core/clock.ts';
import { type Catalog, isCatalog, list, object, operationId, text } from '../catalog/runtime.ts';
import { hasGraph, isCatalogOf, isVerified, type VerifiedRelease } from './release.ts';

export const CHECKLIST_SCHEMA = 'sceno.model.cloudflare.activation-checklist/v1';
export interface Checklist { readonly schema: typeof CHECKLIST_SCHEMA; readonly items: readonly { readonly id: string; readonly question: string; readonly proof: string }[] }
/** Of `activation-checklist.v1.json` as it was reviewed. A shorter list is not that list. */
export const CHECKLIST_DIGEST = 'fa739b9944b899370d93da504ded49b5273e7b5fe77e7bfdbd2deca3a10c86c2';
/** Of the pin in `package.v1.json`: version, integrity, license and source as they were reviewed. */
export const PIN_DIGEST = 'ffb1c4df5c47477668dda10124b626341d2a32faa8797d2af18b4268c007d77b';
/** One answer of the owner or a named reviewer. */
export interface Confirmation { readonly id: string; readonly confirmedBy: string; readonly record: string; readonly releaseDigest: string }
/** Given by whoever installs it, apart from the package and its configuration. */
export interface InstallationPolicy { readonly releaseDigest: string; readonly configurationDigest: string; readonly author: string; readonly reviewers: readonly string[] }

const ID = text('^[a-z][a-z0-9-]*$', 60), LINE = text('^[^\\n]+$', 300);
const CHECKLIST: Schema = object({ schema: { const: CHECKLIST_SCHEMA }, items: list(object({ id: ID, question: LINE, proof: LINE }), 50, { minItems: 1 }) });
const PERSON = text('^[A-Za-z0-9][A-Za-z0-9-]*$', 39), HEX = text('^[0-9a-f]{64}$', 64);
const CONFIRMATIONS: Schema = list(object({ id: ID, confirmedBy: PERSON, record: text('^https://github\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/(issues|pull)/[0-9]+(#[A-Za-z0-9_-]+)?$', 300), releaseDigest: HEX }), 50);
const POLICY: Schema = object({ releaseDigest: HEX, configurationDigest: HEX, author: PERSON, reviewers: list(PERSON, 20, { minItems: 1, uniqueItems: true }) });

export interface Activation { readonly releaseDigest: string; readonly configurationDigest: string; readonly host: HostDecision['host']; /** Whether the package pins the official client. Without it only fixed REST can be used. */ readonly client: boolean }
const granted = new WeakSet<object>();
export const isActivation = (a: unknown): a is Activation => typeof a === 'object' && a !== null && granted.has(a);

/** Throws with everything that is missing. Nothing is sent, and nothing is remembered. */
export function activate(given: { readonly clock: Clock; readonly host: HostDecision | null; readonly release: VerifiedRelease; readonly catalog: Catalog; readonly configuration: JsonObject; readonly policy: InstallationPolicy; readonly checklist: Checklist; readonly confirmations: readonly Confirmation[] }): Activation {
  const { release, catalog, policy, checklist, confirmations } = given;
  const host = requireHost(given.host);
  if (!isVerified(release)) throw new Refusal('NO_INTEGRITY_PROOF', 'the package was not checked against its published digest');
  const invalid = [[CHECKLIST, checklist, 'the checklist'], [CONFIRMATIONS, confirmations, 'the confirmations'], [POLICY, policy, 'the installation policy']].filter(([s, v]) => !validate(s as Schema, v).valid).map(([, , what]) => `${String(what)} cannot be read`);
  if (invalid.length || !isPlainObject(given.configuration)) throw new Refusal('NOT_READY', invalid.length ? invalid : 'the configuration cannot be read');
  const today = new Date(given.clock.now()).toISOString().slice(0, 10);
  const { manifest, digest } = release, configurationDigest = digestJson(given.configuration), out: string[] = [];
  if (host.decidedOn > today) out.push('the decision about the host is from the future');
  if (manifest.host !== host.host) out.push('the package was built for another host');
  if (!hasGraph(release)) out.push('the imports of the package were not checked');
  if (manifest.pins.some((p) => digestJson(p) !== PIN_DIGEST)) out.push('a pinned package is not the reviewed one');
  if (!isCatalog(catalog) || catalog.reviewedDigest === null) out.push('the catalogue was not compiled with review records');
  else if (!isCatalogOf(manifest, catalog)) out.push('the catalogue is not the one of the package');
  else {
    // What was only made up for a test says nothing about the provider.
    const off = new Set(catalog.unavailable.map((u) => u.operation));
    const unproven = catalog.operations.filter((o) => !off.has(operationId(o)) && (o.provider.kind === 'rest' || o.provider.kind === 'graphql') && [o.source, o.permissions.evidence].some((e) => e?.kind !== 'provider' || e.readOn > today));
    if (unproven.length) out.push(`${unproven.length} operations have no evidence from the provider, for example ${operationId(unproven[0]!)}`);
  }
  if (policy.releaseDigest !== digest) out.push('the installation policy names another package');
  if (policy.configurationDigest !== configurationDigest) out.push('the installation policy names another configuration');
  if (digestJson(checklist) !== CHECKLIST_DIGEST) out.push('the checklist is not the reviewed one');
  // Names on GitHub are the same in either case.
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  if (policy.reviewers.some((r) => same(r, policy.author))) out.push('the author of the package cannot review it');
  for (const { id } of checklist.items) if (!confirmations.some((c) => c.id === id && c.releaseDigest === digest && policy.reviewers.some((r) => same(r, c.confirmedBy)) && !same(c.confirmedBy, policy.author))) out.push(`${id} is not confirmed for this package`);
  if (out.length) throw new Refusal('NOT_READY', out);
  const activation = Object.freeze({ releaseDigest: digest, configurationDigest, host: host.host, client: manifest.pins.length > 0 });
  granted.add(activation);
  return activation;
}
