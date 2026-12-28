// The product's own document for one real model, `model-admission/v1` (product
// #614), read and compared with a native grant. The product owns this contract:
// scripts/intelligence/model-admission.mjs there. It is not signed. The owner
// approves it by its digest, so the digest here must be the product's, too.
// Whatever it cannot say about a grant is refused, not filled in.
import { digestJson, HEX64 } from '../core/digest.ts';
import { validate } from '../core/json-schema.ts';
import { PRODUCT_REPOSITORY } from '../product/pin.ts';
import type { Denial, NativeGrant, NativePurpose } from './native-grant.ts';

export const PRODUCT_ADMISSION_SCHEMA = 'sceno.intelligence.model-admission/v1';
/** Where that contract was read. It is not in the pinned commit. */
export const PRODUCT_ADMISSION_READ_AT = 'fe546ba4c7b54997eaa2a36fd10c1221aa62cb59';
/** Our purposes by the product's name for them. It has no word for serving or training. */
export const PRODUCT_PURPOSES: Readonly<Partial<Record<NativePurpose, string>>> = Object.freeze({ evaluation: 'qualification' });
const MAX_DAYS = 90;

export interface ProductAdmission {
  readonly schema: typeof PRODUCT_ADMISSION_SCHEMA;
  readonly repository: string;
  readonly model: { readonly id: string; readonly sha256: string };
  readonly license: { readonly spdx: string; readonly textSha256: string; readonly reviewedBy: string };
  readonly runtime: { readonly name: string; readonly version: string; readonly sha256: string; readonly libraries: Readonly<Record<string, string>>; readonly endpoint: string };
  readonly machine: { readonly fingerprint: string; readonly device: string; readonly context: number };
  readonly purpose: string;
  readonly requestedBy: string;
  readonly approver: string;
  readonly approvedAt: string;
  readonly expiresAt: string;
}

const sha = { type: 'string', pattern: HEX64.source }, id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' }, text = { type: 'string', maxLength: 512 };
const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
/** A private socket, or a port of this machine. Another host is no endpoint. */
const ENDPOINT = '^(?:unix:(?:/[A-Za-z0-9_-][A-Za-z0-9._-]*)+|http://(?:127\\.0\\.0\\.1|\\[::1\\]):[0-9]{1,5}(?:/[A-Za-z0-9._/-]*)?)$';
/** All but `libraries`, whose keys are file names. */
const JSON_SCHEMA = closed({
  schema: { const: PRODUCT_ADMISSION_SCHEMA }, repository: { type: 'string', pattern: '^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$' }, model: closed({ id, sha256: sha }),
  license: closed({ spdx: { type: 'string', pattern: '^[A-Za-z0-9.+-]{1,64}$' }, textSha256: sha, reviewedBy: id }),
  runtime: closed({ name: id, version: id, sha256: sha, endpoint: { type: 'string', pattern: ENDPOINT } }),
  machine: closed({ fingerprint: sha, device: { type: 'string', pattern: '^(?:cpu|gpu:[0-9]{1,2})$' }, context: { type: 'integer', minimum: 1 } }),
  purpose: { const: 'qualification' }, requestedBy: id, approver: id, approvedAt: text, expiresAt: text,
});
const LIBRARY = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const time = (v: string): number | null => { const t = Date.parse(v); return Number.isFinite(t) && new Date(t).toISOString() === v ? t : null; };

const plain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The document with its digest, or null when the product itself would call it malformed. */
export function readProductAdmission(value: unknown): { readonly document: ProductAdmission; readonly digest: string } | null {
  try {
    const copy = structuredClone(value);
    if (!plain(copy) || !plain(copy.runtime) || !plain(copy.runtime.libraries)) return null;
    const { libraries, ...runtime } = copy.runtime, named = Object.entries(libraries);
    if (!validate(JSON_SCHEMA, { ...copy, runtime }).valid) return null;
    if (named.length > 64 || !named.every(([name, digest]) => LIBRARY.test(name) && name !== 'runtime' && typeof digest === 'string' && HEX64.test(digest))) return null;
    const document = copy as unknown as ProductAdmission, from = time(document.approvedAt), to = time(document.expiresAt);
    if (from === null || to === null || to <= from || to - from > MAX_DAYS * 86_400_000) return null;
    if (document.requestedBy.toLowerCase() === document.approver.toLowerCase()) return null;
    return { document, digest: digestJson(document) };
  } catch { return null; }
}

/** Our name of a device in the product's words. It has none for Metal. */
export const productDevice = (device: string): string | null => (device === 'cpu' ? 'cpu' : /^cuda:\d{1,2}$/.test(device) ? device.replace('cuda', 'gpu') : null);
/** Our endpoint in the product's words. `owned:` is a socket that the supervisor makes in a new folder each time, so it has a name and no path. */
export const productEndpoint = (endpoint: string): string | null => (endpoint.startsWith('unix:/') ? endpoint : /^owned:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(endpoint) ? `unix:/owned/${endpoint.slice('owned:'.length)}` : null);

/** The machine by the product's own rule. It is another digest than ours, because it is made from other facts. */
export function productFingerprint(m: { readonly platform: string; readonly arch: string; readonly cpu: string; readonly cores: number; readonly totalBytes: number; readonly gpus: readonly { readonly name: string; readonly memoryBytes: number }[] }): string {
  return digestJson({ platform: m.platform, arch: m.arch, cpu: { model: m.cpu, cores: m.cores }, memory: { totalBytes: m.totalBytes }, gpus: m.gpus.map(({ name, memoryBytes }, index) => ({ index, name, memoryBytes })) });
}

const same = (a: string, b: string): boolean => a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase();

/** Every reason why this document does not carry this grant. `approved` is the owner's word on a digest, asked now. */
export function productDenials(value: unknown, g: NativeGrant, endpoint: string, now: number, approved: (digest: string) => boolean): Denial[] {
  if (value === undefined || value === null) return [{ code: 'ADMISSION_MISSING', reason: 'the product admission that the grant names was not given' }];
  const read = readProductAdmission(value);
  if (!read) return [{ code: 'ADMISSION_INVALID', reason: 'the product admission is not a closed model-admission/v1 document' }];
  const out: Denial[] = [], deny = (code: string, reason: string): void => { out.push({ code, reason: `product admission: ${reason}` }); };
  const { document: d, digest } = read, device = productDevice(g.machine.device);
  if (digest !== g.productAdmissionDigest) deny('ADMISSION_MISMATCH', 'the grant names another one');
  const differs = [
    ['repository', d.repository, PRODUCT_REPOSITORY], ['model', d.model.id, g.model.id], ['weights', d.model.sha256, g.model.weightsDigest],
    ['licence', d.license.spdx, g.license.spdx], ['licence text', d.license.textSha256, g.license.textDigest], ['licence reviewer', d.license.reviewedBy, g.license.reviewedBy],
    ['runtime', d.runtime.name, g.runtime.name], ['runtime version', d.runtime.version, g.runtime.version], ['runtime program', d.runtime.sha256, g.runtime.buildDigest],
    ['endpoint', d.runtime.endpoint, productEndpoint(endpoint)], ['device', d.machine.device, device],
  ].filter(([, a, b]) => a !== b).map(([what]) => what);
  if (differs.length) deny('ADMISSION_MISMATCH', `another ${differs.join(', ')} than the grant`);
  // A grant names one build by one digest, so it cannot say which libraries were approved.
  if (Object.keys(d.runtime.libraries).length) deny('ADMISSION_MISMATCH', 'it names libraries, and the grant cannot');
  if (g.budgets.contextTokens > d.machine.context) deny('BUDGET_REFUSED', 'the grant allows more context');
  if (PRODUCT_PURPOSES[g.purpose] !== d.purpose) deny('PURPOSE_MISMATCH', `it is for ${d.purpose}, and the grant for ${g.purpose}`);
  if ([d.approver, d.license.reviewedBy].some((p) => same(p, g.requestedBy) || same(p, d.requestedBy))) deny('SELF_APPROVAL', 'whoever asked cannot approve or review');
  const from = Date.parse(d.approvedAt), to = Date.parse(d.expiresAt);
  if (!(now >= from && now < to)) deny('ADMISSION_STALE', 'it is not valid now');
  if (g.notBefore < from || g.expiresAt > to) deny('ADMISSION_STALE', 'the grant is valid for longer');
  let yes = false;
  try { yes = approved(digest) === true; } catch { /* an approval that cannot be read is none */ }
  if (!yes) deny('ADMISSION_UNAPPROVED', 'the owner has not approved this exact document');
  return out;
}
