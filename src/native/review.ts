// What a person decided about single packages. A decision holds for exactly what the person saw:
// the kind, name, version, source, files and licence. Anything else needs a new decision.
import type { Locked } from './supply.ts';

export type Kind = 'cargo' | 'pypi';
export interface Review {
  readonly kind: Kind; readonly name: string; readonly version: string;
  /** As in the lock. */
  readonly source: string;
  /** The files that may be in the lock. For a declined version it can be empty: no file of it is accepted. */
  readonly sha256: readonly string[];
  readonly licence: string;
  readonly decision: 'accepted' | 'declined';
  readonly by: string; readonly on: string; readonly reference: string;
  /** What the package may be used for, or what was asked. */
  readonly scope: string;
}
const PYPI = 'registry = "https://pypi.org/simple"';
export const REVIEWS: readonly Review[] = [
  {
    kind: 'pypi', name: 'pathspec', version: '1.1.1', source: PYPI, licence: 'MPL-2.0', decision: 'accepted', by: 'the owner', on: '2026-12-27', reference: 'https://github.com/Scenographist/model/pull/260',
    sha256: ['17db5ecd524104a120e173814c90367a96a98d07c45b2e10c2f3919fff91bf5a', 'a00ce642f577bf7f473932318056212bc4f8bfdf53128c78bbd5af0b9b20b189'],
    scope: 'Only mypy needs it, during development. It is not part of what is shipped, and its files are not changed.',
  },
  {
    kind: 'pypi', name: 'cffi', version: '2.1.1', source: PYPI, licence: 'MIT-0', decision: 'declined', by: 'the owner', on: '2026-12-28', reference: 'https://github.com/Scenographist/model/issues/386', sha256: [],
    scope: 'cryptography needs it, and that checks the signed permission to train.',
  },
  {
    kind: 'pypi', name: 'cffi', version: '2.0.0', source: PYPI, licence: 'MIT', decision: 'declined', by: 'the owner', on: '2026-12-28', reference: 'https://github.com/Scenographist/model/issues/386', sha256: [],
    scope: 'It was offered in place of 2.1.1. MIT itself stays on the list of free licences.',
  },
];

/** PyPI and crates.io both treat these spellings as one name. */
const plain = (kind: Kind, name: string): string => name.toLowerCase().replace(kind === 'pypi' ? /[-_.]+/g : /_/g, '-');
const about = (kind: Kind, p: Locked, reviews: readonly Review[]): Review[] => reviews.filter((r) => r.kind === kind && plain(kind, r.name) === plain(kind, p.name));

/** A version that a person turned down stays out, whatever its licence is. */
export function declined(kind: Kind, p: Locked, reviews: readonly Review[] = REVIEWS): string | null {
  const r = about(kind, p, reviews).find((x) => x.decision === 'declined' && x.version === p.version);
  return r ? `${r.by} declined this version on ${r.on}` : null;
}
/** Null when a person accepted exactly this package. Otherwise what is missing, or what has changed since. */
export function unreviewed(kind: Kind, p: Locked, licence: string, reviews: readonly Review[] = REVIEWS): string | null {
  const known = about(kind, p, reviews).filter((r) => r.decision === 'accepted'), same = known.find((r) => r.version === p.version);
  if (!known.length) return `${licence} needs a review by a person`;
  if (!same) return `${licence} needs a new review by a person: the accepted version is ${known.map((r) => r.version).join(', ')}`;
  const other = [
    ...(same.licence === licence ? [] : [`the licence was ${same.licence}`]),
    ...(same.source === p.source ? [] : [`the source was ${same.source}`]),
    ...(p.sha256.length && p.sha256.every((h) => same.sha256.includes(h)) ? [] : ['a file is not one of those reviewed']),
  ];
  return other.length ? `${licence} needs a new review by a person: ${other.join(', and ')}` : null;
}
/** What is wrong with the list itself. */
export function reviewProblems(reviews: readonly Review[]): string[] {
  const seen = new Set<string>();
  return reviews.flatMap((r) => {
    const id = `${r.kind}:${plain(r.kind, r.name)} ${r.version}`, out: string[] = [];
    if (seen.has(id)) out.push(`${id}: decided twice`);
    seen.add(id);
    if (!/^\d[\w.+-]*$/.test(r.version)) out.push(`${id}: not one exact version`);
    if (!/^\d{4}-\d\d-\d\d$/.test(r.on) || !r.by || !r.scope || !/^https:\/\/github\.com\/Scenographist\/model\/(pull|issues)\/\d+$/.test(r.reference)) out.push(`${id}: does not say who decided what, when and where`);
    if (r.decision === 'accepted' && (!r.sha256.length || !r.sha256.every((h) => /^[0-9a-f]{64}$/.test(h)))) out.push(`${id}: accepted without its files`);
    return out;
  });
}
