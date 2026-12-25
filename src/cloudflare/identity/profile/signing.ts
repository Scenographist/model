import { sign, verify, type KeyObject } from 'node:crypto';
import { canonicalJson } from '../../../core/json-schema.ts';
import { exactFields } from './contract.ts';
import { IdentityRefusal } from './refusals.ts';

/** Four separate authorities. A key speaks for exactly one of them. */
export type KeyRole = 'installation' | 'operator' | 'session' | 'approver';
export interface TrustedKey { readonly keyId: string; readonly role: KeyRole; readonly issuer: string; readonly publicKey: KeyObject }
export interface SignedDocument { readonly keyId: string; readonly body: unknown; readonly signature: string }

/** The role is part of what is signed, so a signature made for one kind of document is useless on another. */
const signedBytes = (role: KeyRole, keyId: string, body: unknown): Buffer =>
  Buffer.from(`sceno.cloudflare.${role}/v1\n${keyId}\n${canonicalJson(body)}`, 'utf8');

export const signDocument = (role: KeyRole, keyId: string, privateKey: KeyObject, body: unknown): SignedDocument =>
  ({ keyId, body, signature: sign(null, signedBytes(role, keyId, body), privateKey).toString('base64') });

export class TrustStore {
  readonly #keys: ReadonlyMap<string, TrustedKey>;

  constructor(keys: readonly TrustedKey[]) {
    if (keys.some((k) => k.publicKey.type !== 'public' || k.publicKey.asymmetricKeyType !== 'ed25519')) throw new TypeError('trusted keys must be Ed25519 public keys');
    if (new Set(keys.map((k) => k.keyId)).size !== keys.length) throw new TypeError('two trusted keys share an id');
    // One key in two roles would let one authority act as another.
    const material = keys.map((k) => k.publicKey.export({ format: 'der', type: 'spki' }).toString('hex'));
    if (new Set(material).size !== keys.length) throw new TypeError('two trusted keys are the same key');
    this.#keys = new Map(keys.map((k) => [k.keyId, k]));
  }

  /** Returns the body and the issuer that the signing key belongs to. The body is still unchecked data. */
  open(role: KeyRole, document: unknown): { body: unknown; issuer: string } {
    const doc = exactFields(document, ['keyId', 'body', 'signature']);
    if (!doc || typeof doc.keyId !== 'string' || typeof doc.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(doc.signature)) throw new IdentityRefusal('ENVELOPE_INVALID');
    let bytes: Buffer;
    // canonicalJson throws on anything that is not JSON, and on data nested past the stack.
    try { bytes = signedBytes(role, doc.keyId, doc.body); } catch { throw new IdentityRefusal('ENVELOPE_INVALID'); }
    const key = this.#keys.get(doc.keyId);
    if (!key || key.role !== role || !verify(null, bytes, key.publicKey, Buffer.from(doc.signature, 'base64'))) throw new IdentityRefusal('SIGNATURE_UNTRUSTED');
    return { body: doc.body, issuer: key.issuer };
  }
}
