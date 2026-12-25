import { createPrivateKey, createPublicKey } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProductAuthority } from '../../src/admission/index.ts';
import type { AdmissionRecord, AuthoritySnapshot, DecideOptions, EvidenceRecord, Generation, GenerationBundle, ProductAuthority, PublicKeyEntry, ReaderOptions, Rights, Scope } from '../../src/admission/index.ts';
import { ProductModules } from '../../src/policy/index.ts';

export const PRODUCT_REPO = process.env['SCENO_PRODUCT_PATH'];
export const SKIP: string | false = PRODUCT_REPO ? false : 'SCENO_PRODUCT_PATH is not set: the product authority was not exercised';
export const REPO = 'Scenographist/scenographist';
export const NOW = Date.parse('2026-12-20T12:00:00Z');
export const HOUR = 3_600_000;
export const RETRIEVAL: Rights = { retrieval: 'granted', evaluation: 'denied', 'repair-guidance': 'denied', training: 'denied' };

/** Keys made from a fixed byte. They protect nothing. */
export const fixtureKey = (byte: number): KeyObject => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, byte)]), format: 'der', type: 'pkcs8' });

interface Store {
  read(): AuthoritySnapshot;
  write(next: AuthoritySnapshot, version: number): void;
}
interface Authority {
  submit(p: AdmissionRecord): unknown;
  decide(id: string, digest: string, o: Omit<DecideOptions, 'publicKeys'>): AdmissionRecord;
  revoke(id: string, digest: string, o: { by: { role: string; principal: string }; reason: string; at: string; keyId: string; privateKey: KeyObject }): AdmissionRecord;
}
interface Writers {
  readonly MemoryStore: new () => Store;
  readonly AdmissionAuthority: new (o: { store: Store; publicKeys: readonly PublicKeyEntry[] }) => Authority;
}
type Sign = (input: { repository: string; testedSha: string; predecessor?: Generation | null; rights: Rights; entries: readonly Entry[]; keyId: string; privateKey: KeyObject }, options: object) => GenerationBundle;
export interface Entry {
  readonly admissionId: string;
  readonly expiresAt: string;
  readonly evidence: EvidenceRecord;
}

let loaded: Promise<{ product: ProductModules; authority: ProductAuthority; writers: Writers; sign: Sign }> | undefined;
export const load = (): NonNullable<typeof loaded> => (loaded ??= (async () => {
  const product = ProductModules.open(PRODUCT_REPO);
  return {
    product, authority: await loadProductAuthority(product),
    writers: await product.load<Writers>('scripts/intelligence/admission.mjs'),
    sign: (await product.load<{ signGeneration: Sign }>('scripts/intelligence/generation-sync.mjs')).signGeneration,
  };
})());

export const REVIEWER = 'reviewer-fixture';

/** A synthetic reviewer, collector and authority store, all in memory, built with the product's own writers. */
export async function scene() {
  const { product, authority: api, writers, sign } = await load();
  const key = fixtureKey(7);
  const s = {
    now: NOW, kill: false as unknown,
    keys: [{ keyId: REVIEWER, identity: 'reviewer', algorithm: 'Ed25519', publicKey: api.authority.encodePublicKey(createPublicKey(key)), status: 'active' }] as PublicKeyEntry[],
  };
  const store = new writers.MemoryStore();
  const authority = new writers.AdmissionAuthority({ store, publicKeys: s.keys });
  let snapshot = (): AuthoritySnapshot => store.read();
  const dir = mkdtempSync(join(tmpdir(), 'sceno-admission-test-'));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  const golden = (path: string): EvidenceRecord => JSON.parse(readFileSync(product.file(`scripts/intelligence/fixtures/int-03/${path}.json`), 'utf8')) as EvidenceRecord;
  const base = golden('manifest/golden-artifact');
  const options: ReaderOptions = {
    product: api, repository: REPO, project: 'stage-one', maxApprovalAgeMs: 2 * HOUR,
    readAuthority: () => snapshot(), controls: () => ({ publicKeys: s.keys, killSwitchEngaged: s.kill }), clock: () => s.now,
  };

  const record = (name: string, over: object = {}): EvidenceRecord => ({ ...base, artifact: { name }, ...over });
  const submit = (kind: string, evidence: EvidenceRecord): AdmissionRecord => {
    const pending = api.admission.requestReview({ repository: REPO, testedSha: evidence.testedSha, subject: { kind, digest: api.schemas.recordDigest(evidence) }, producer: { role: 'collector', principal: 'collector-fixture' }, at: '2026-12-20T10:00:00Z' });
    authority.submit(pending);
    return pending;
  };
  const admit = (kind: string, evidence: EvidenceRecord, rights: Rights = RETRIEVAL, decision: 'approved' | 'rejected' = 'approved'): { decision: AdmissionRecord; entry: Entry } => {
    const p = submit(kind, evidence);
    const d = authority.decide(p.id, api.schemas.recordDigest(p), { decision, reviewer: { role: 'reviewer', principal: REVIEWER }, ...(decision === 'approved' ? { rights } : {}), at: '2026-12-20T11:00:00Z', keyId: REVIEWER, privateKey: key, killSwitchEngaged: false });
    return { decision: d, entry: { admissionId: d.id, expiresAt: '2026-12-20T12:45:00.000Z', evidence } };
  };
  const revoke = (d: AdmissionRecord): void => {
    authority.revoke(d.id, api.schemas.recordDigest(d), { by: { role: 'reviewer', principal: REVIEWER }, reason: 'incorrect', at: '2026-12-20T11:30:00Z', keyId: REVIEWER, privateKey: key });
  };
  const generation = (entries: readonly Entry[], predecessor: Generation | null = null, rights: Rights = RETRIEVAL): GenerationBundle =>
    sign({ repository: REPO, testedSha: base.testedSha, predecessor, rights, entries, keyId: REVIEWER, privateKey: key }, { readAuthority: () => store.read(), publicKeys: s.keys, now: s.now, maxApprovalAgeMs: 2 * HOUR, killSwitchEngaged: false });
  const scope = (over: Partial<Scope> = {}): Scope => ({ purpose: 'retrieval', project: 'stage-one', testedSha: base.testedSha, consumer: 'local-agent-one', ...over });
  return { s, api, dir, key, options, golden, record, submit, admit, revoke, generation, scope, digest: api.schemas.recordDigest, snapshot: () => store.read(), readWith: (f: () => AuthoritySnapshot): void => { snapshot = f; } };
}
