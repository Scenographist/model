// What the rights graph (#32) records. Nothing here is a legal determination: a
// grant states what a person read in the terms, and who checked that reading.
import { closedShape } from './shape.ts';
import { digestOf } from '../../research/canonical.ts';
import { CLASSIFICATIONS, requireThat, type Classification } from '../../research/ports.ts';

/** Each one stands alone. No action implies another, and none is read from a license name. */
export const ACTIONS = ['store', 'parse', 'index', 'retrieve', 'evaluate', 'preview', 'derive', 'train', 'commercial-use', 'redistribute', 'export', 'third-party-inference'] as const;
export type Action = (typeof ACTIONS)[number];

export const SOURCE_KINDS = ['model', 'dataset', 'source-code', 'image', 'texture', 'font', 'document'] as const;
/** Always made from something. Without parents the lineage is missing, and the record is refused. */
export const DERIVED_KINDS = ['crop', 'conversion', 'embedding', 'generated-output', 'exported-asset', 'package'] as const;
export type Kind = (typeof SOURCE_KINDS)[number] | (typeof DERIVED_KINDS)[number];

export interface Terms {
  /** The exact text that was read. A changed text is a new revision, and every grant under the old one ends. */
  readonly revision: string;
  readonly digest: string;
  /** Kept for people. No decision reads it. */
  readonly label: string | null;
  readonly attribution: string | null;
}
export interface Asset {
  readonly id: string;
  readonly project: string;
  readonly kind: Kind;
  readonly digest: string;
  readonly revision: string;
  readonly origin: string;
  readonly custodian: string;
  readonly classification: readonly Classification[];
  /** Direct sources, in the same project. */
  readonly parents: readonly string[];
  /** `null` only for something made from its parents that adds no terms of its own. */
  readonly terms: Terms | null;
}
/** What someone wants to do with an asset. Every field must match a grant exactly: there is no wildcard. */
export interface Use {
  readonly action: Action;
  readonly intendedUse: string;
  readonly commercial: boolean;
  readonly recipient: string;
  readonly venue: string;
  readonly territory: string;
}
export interface Grant {
  readonly id: string;
  readonly asset: string;
  /** A prohibition wins over every permission it overlaps. */
  readonly effect: 'permit' | 'prohibit';
  readonly termsRevision: string;
  readonly actions: readonly Action[];
  readonly recipients: readonly string[];
  readonly intendedUses: readonly string[];
  readonly venues: readonly string[];
  readonly territories: readonly string[];
  readonly notBefore: number;
  readonly expiresAt: number;
  readonly consent: 'not-needed' | 'verified' | 'unverified';
  readonly recordedBy: string;
  /** Who compared this record with the terms. `null` means that nobody has, and the grant permits nothing. */
  readonly review: { readonly by: string; readonly receipt: string } | null;
}
/** A reviewer accepted one package, for one use. It says nothing about rights. */
export interface Approval {
  readonly id: string;
  readonly package: string;
  readonly packageDigest: string;
  readonly revision: string;
  readonly take: string;
  readonly use: Use;
  readonly reviewer: string;
  readonly receipt: string;
  readonly outcome: 'approved' | 'changes-requested' | 'withdrawn';
  readonly expiresAt: number;
}

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/, HEX64 = /^[0-9a-f]{64}$/;
const id = (v: unknown): boolean => typeof v === 'string' && ID.test(v);
const hex = (v: unknown): boolean => typeof v === 'string' && HEX64.test(v);
const time = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) >= 0;
const text = (v: unknown): boolean => v === null || (typeof v === 'string' && v.length > 0 && v.length <= 300);
const oneOf = (list: readonly string[]) => (v: unknown): boolean => list.includes(v as string);
const list = (test: (v: unknown) => boolean, min = 1) => (v: unknown): boolean =>
  Array.isArray(v) && v.length >= min && v.length <= 256 && new Set(v).size === v.length && v.every(test);

const isTerms = closedShape({ revision: id, digest: hex, label: text, attribution: text });
const isUse = closedShape({ action: oneOf(ACTIONS), intendedUse: id, commercial: (v) => typeof v === 'boolean', recipient: id, venue: id, territory: id });
const isReview = closedShape({ by: id, receipt: hex });
const isAsset = closedShape({
  id, project: id, kind: oneOf([...SOURCE_KINDS, ...DERIVED_KINDS]), digest: hex, revision: id, origin: oneOf(['synthetic-fixture', 'operator-upload', 'product-git', 'generated']), custodian: id,
  classification: list(oneOf(CLASSIFICATIONS)), parents: list(id, 0), terms: (v) => v === null || isTerms(v),
});
const isGrant = closedShape({
  id, asset: id, effect: oneOf(['permit', 'prohibit']), termsRevision: id, actions: list(oneOf(ACTIONS)), recipients: list(id), intendedUses: list(id), venues: list(id), territories: list(id),
  notBefore: time, expiresAt: time, consent: oneOf(['not-needed', 'verified', 'unverified']), recordedBy: id, review: (v) => v === null || isReview(v),
});
const isApproval = closedShape({
  id, package: id, packageDigest: hex, revision: id, take: id, use: isUse, reviewer: id, receipt: hex, outcome: oneOf(['approved', 'changes-requested', 'withdrawn']), expiresAt: time,
});

export const validUse = (v: unknown): v is Use => isUse(v);
export function checkAsset(v: Asset): void {
  requireThat(isAsset(v), 'asset-malformed');
  const derived = (DERIVED_KINDS as readonly string[]).includes(v.kind);
  requireThat(!derived || v.parents.length > 0, 'lineage-missing');
  requireThat(v.terms !== null || v.parents.length > 0, 'terms-missing');
}
export function checkGrant(v: Grant): void {
  requireThat(isGrant(v) && v.notBefore < v.expiresAt, 'grant-malformed');
  requireThat(v.review === null || v.review.by !== v.recordedBy, 'grant-self-reviewed');
}
export function checkApproval(v: Approval): void {
  requireThat(isApproval(v), 'approval-malformed');
  requireThat(v.reviewer !== v.use.recipient || v.outcome !== 'approved', 'approval-self-issued');
}
/** A package is exactly its files. Another file, or another version of one, is another package. */
export const packageDigest = (files: readonly Pick<Asset, 'digest'>[]): string => digestOf(files.map((f) => f.digest).sort());
