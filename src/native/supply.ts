// What the native packages are made of: locked packages, their licences and the
// reports of the CI jobs. Pure functions; scripts/native-ci.ts runs the programs.
import { digestJson } from '../core/digest.ts';
import { declined, REVIEWS, type Review, unreviewed } from './review.ts';

export interface Locked { readonly name: string; readonly version: string; readonly source: string; readonly sha256: readonly string[]; readonly own: boolean }

const CRATES = 'registry+https://github.com/rust-lang/crates.io-index';
/** PyPI, and the index of PyTorch's CPU builds. */
const INDEXES = ['https://pypi.org/simple', 'https://download.pytorch.org/whl/cpu'];
const HEX = /^[0-9a-f]{64}$/;
const field = (block: string, name: string): string | undefined => new RegExp(`^${name} = "([^"]*)"`, 'm').exec(block)?.[1];
const blocks = (text: string): string[] => text.split(/^\[\[package\]\]$/m).slice(1).map((b) => b.split(/^\[(?!package)/m)[0] as string);

/** Both readers know the shape that cargo and uv write, and refuse what they do not understand. */
export function cargoLock(text: string): Locked[] {
  if (!/^version = 4$/m.test(text)) throw new Error('Cargo.lock: only version 4 is known');
  return blocks(text).map((b) => {
    const source = field(b, 'source'), sum = field(b, 'checksum');
    return { name: field(b, 'name') ?? '', version: field(b, 'version') ?? '', source: source ?? 'here', sha256: sum ? [sum] : [], own: source === undefined };
  });
}
export function uvLock(text: string): Locked[] {
  if (!/^version = 1$/m.test(text)) throw new Error('uv.lock: only version 1 is known');
  return blocks(text).map((b) => {
    const source = /^source = \{ (.*) \}$/m.exec(b)?.[1] ?? '', own = /^(editable|virtual) = "(\.|(\.\.\/)+)"$/.test(source); // "../../": a profile that uses the package above it
    const files = [...b.matchAll(/\burl = "[^"]*"([^}]*)\}/g)].map((m) => /hash = "sha256:([0-9a-f]*)"/.exec(m[1] as string)?.[1] ?? '');
    return { name: field(b, 'name') ?? '', version: field(b, 'version') ?? '', source: own ? 'here' : source, sha256: files, own };
  });
}
export function lockProblems(kind: 'cargo' | 'pypi', packages: readonly Locked[]): string[] {
  const out: string[] = [], seen = new Set<string>();
  if (!packages.some((p) => p.own)) out.push('no package of this repository is in the lock');
  for (const p of packages) {
    const id = `${p.name} ${p.version}`;
    if (!p.name || !p.version) out.push(`${id}: name or version is missing`);
    if (seen.has(id)) out.push(`${id}: listed twice`);
    seen.add(id);
    if (p.own) continue;
    const known = kind === 'cargo' ? p.source === CRATES : INDEXES.some((i) => p.source === `registry = "${i}"`);
    if (!known) out.push(`${id}: comes from ${p.source || 'nowhere'}`);
    if (!p.sha256.length || !p.sha256.every((h) => HEX.test(h))) out.push(`${id}: a file has no SHA-256`);
  }
  return out;
}

/** Licences that need no question. Any other one needs a person, and then an entry in `review.ts`. */
const FREE = ['0BSD', 'Apache-2.0', 'Apache-2.0 WITH LLVM-exception', 'BSD-2-Clause', 'BSD-3-Clause', 'BSL-1.0', 'CC0-1.0', 'ISC', 'MIT', 'PSF-2.0', 'Python-2.0', 'Unicode-3.0', 'Unlicense', 'Zlib'];
/** True when every way through the expression that has to hold is free: one side of OR, both of AND. */
export function freeLicence(expression: string): boolean {
  const tokens = expression.replaceAll('/', ' OR ').match(/\(|\)|[^\s()]+/g) ?? [];
  let i = 0;
  const atom = (): boolean => {
    if (tokens[i] === '(') { i++; const v = either(); if (tokens[i++] !== ')') throw new Error('open bracket'); return v; }
    let id = tokens[i++];
    if (!id) throw new Error('nothing follows');
    if (tokens[i] === 'WITH') { id += ` WITH ${tokens[i + 1] ?? ''}`; i += 2; }
    return FREE.includes(id);
  };
  const both = (): boolean => { let v = atom(); while (tokens[i] === 'AND') { i++; const w = atom(); v = v && w; } return v; };
  const either = (): boolean => { let v = both(); while (tokens[i] === 'OR') { i++; const w = both(); v = v || w; } return v; };
  try { const v = either(); return v && i === tokens.length; } catch { return false; }
}
/** `used`: the packages whose licence can be read here. Metadata that is not there is another fault than a licence that is not there. */
export function licenceProblems(kind: 'cargo' | 'pypi', used: readonly Locked[], licences: ReadonlyMap<string, string>, reviews: readonly Review[] = REVIEWS): string[] {
  return used.filter((p) => !p.own).flatMap((p) => {
    const l = licences.get(`${p.name} ${p.version}`);
    const wrong = declined(kind, p, reviews) ?? (l === undefined ? 'its metadata was not found, so its licence is not known' : l === '' ? 'its metadata states no licence' : freeLicence(l) ? null : unreviewed(kind, p, l, reviews));
    return wrong === null ? [] : [`${p.name} ${p.version}: ${wrong}`];
  });
}

export interface Installed { readonly name: string; readonly version: string; readonly licence: string }
/** One licence for each installed package. Two packages of one name leave open which one is loaded. */
export function installedLicences(found: readonly Installed[]): { licences: Map<string, string>; problems: string[] } {
  const versions = new Map<string, string[]>();
  for (const f of found) versions.set(f.name, [...(versions.get(f.name) ?? []), f.version]);
  return { licences: new Map(found.map((f) => [`${f.name} ${f.version}`, f.licence])), problems: [...versions].filter(([, v]) => v.length > 1).map(([n, v]) => `${n}: installed ${v.length} times (${v.sort().join(', ')})`) };
}
/** Locked packages that are not installed although an installed one needs them on every system. One with a condition may be for another system. */
export function absentProblems(text: string, installed: (id: string) => boolean): string[] {
  const packages = uvLock(text), at = blocks(text), gone = packages.filter((p) => !p.own && !installed(`${p.name} ${p.version}`));
  return gone.flatMap((p) => {
    const by = packages.filter((q, i) => {
      const lists = [...(at[i] as string).matchAll(/^(?:dependencies|\[package\.dev-dependencies\]\n[\w-]+) = \[\n([\s\S]*?)^\]/gm)].flatMap((m) => (m[1] as string).split('\n'));
      return (q.own || installed(`${q.name} ${q.version}`)) && lists.some((l) => l.includes(`{ name = "${p.name}"`) && !l.includes('marker = ') && (!l.includes('version = ') || l.includes(`version = "${p.version}"`)));
    });
    return by.length ? [`${p.name} ${p.version}: is not installed, and ${by.map((q) => q.name).join(', ')} needs it on every system`] : [];
  });
}
/** A list of the parts in the CycloneDX format. It holds no time, so the same lock gives the same bytes. */
export function sbom(kind: 'cargo' | 'pypi', packages: readonly Locked[], licences: ReadonlyMap<string, string>): Record<string, unknown> {
  const parts = packages.filter((p) => !p.own).map((p) => {
    const licence = licences.get(`${p.name} ${p.version}`);
    return {
      type: 'library', name: p.name, version: p.version, purl: `pkg:${kind}/${p.name}@${p.version}`,
      ...(kind === 'cargo' ? { hashes: p.sha256.map((content) => ({ alg: 'SHA-256', content })) } : { externalReferences: p.sha256.map((content) => ({ type: 'distribution', url: `https://pypi.org/project/${p.name}/${p.version}/`, hashes: [{ alg: 'SHA-256', content }] })) }),
      ...(licence ? { licenses: [{ expression: licence.replaceAll('/', ' OR ') }] } : {}),
    };
  }).sort((a, b) => (a.purl < b.purl ? -1 : a.purl > b.purl ? 1 : 0));
  return { bomFormat: 'CycloneDX', specVersion: '1.6', version: 1, metadata: { properties: [{ name: 'parts-sha256', value: digestJson(parts) }] }, components: parts };
}

export const REPORT = 'scenographist-model.native-report/v1';
export type Status = 'passed' | 'absent' | 'blocked';
export interface Report {
  readonly schema: typeof REPORT;
  readonly job: string;
  readonly commit: string;
  /** `absent`: the code is not on this branch. `blocked`: the hardware or permission is missing. Neither is a pass. */
  readonly status: Status;
  readonly reason: string | null;
  readonly toolchain: Readonly<Record<string, string>>;
  readonly locks: Readonly<Record<string, string>>;
  /** Files that were built twice, with the digest both had. */
  readonly outputs: Readonly<Record<string, string>>;
}
export interface Expected {
  readonly commit: string;
  readonly jobs: Readonly<Record<string, { readonly present: boolean; readonly toolchain: Readonly<Record<string, string>>; readonly locks: Readonly<Record<string, string>> }>>;
}
/** Everything that keeps these reports from being a pass. */
export function reportProblems(reports: readonly Report[], expected: Expected): string[] {
  const out: string[] = [];
  for (const r of reports) if (!(r.job in expected.jobs)) out.push(`${r.job}: nobody asked for this report`);
  for (const [job, want] of Object.entries(expected.jobs)) {
    const own = reports.filter((r) => r.job === job), r = own[0];
    if (!r || own.length !== 1) { out.push(`${job}: ${own.length} reports, not one`); continue; }
    if (r.schema !== REPORT) out.push(`${job}: another schema`);
    if (r.commit !== expected.commit) out.push(`${job}: made at ${r.commit}`);
    if (r.status === 'absent') { if (want.present) out.push(`${job}: says the code is not there, and it is`); continue; }
    if (r.status !== 'passed') { out.push(`${job}: ${r.status}: ${r.reason ?? 'no reason'}`); continue; }
    if (!want.present) out.push(`${job}: passed without any code`);
    for (const [k, v] of Object.entries(want.toolchain)) if (r.toolchain[k] !== v) out.push(`${job}: ran with ${k} ${r.toolchain[k] ?? 'unknown'}, not ${v}`);
    for (const [k, v] of Object.entries(want.locks)) if (r.locks[k] !== v) out.push(`${job}: ${k} was not the committed one`);
  }
  return out;
}

/** What a workflow of this repository must not do. It reads lines, as GitHub's own syntax for these keys is one line. */
export function workflowProblems(name: string, text: string): string[] {
  const out: string[] = [], lines = text.split('\n').map((l) => l.replace(/(^|\s)#.*$/, ''));
  const code = lines.join('\n');
  for (const l of lines) {
    const uses = /^\s*(?:-\s*)?uses:\s*(\S+)/.exec(l)?.[1];
    if (uses && !/^actions\/[\w-]+@[0-9a-f]{40}$/.test(uses)) out.push(`${name}: ${uses} is not an action of GitHub at a full commit`);
    if (/^\s*[\w-]+:\s*write(-all)?\s*$/.test(l)) out.push(`${name}: asks for write permission`);
  }
  if (!/^permissions:\s*\n\s+contents: read\s*$/m.test(code)) out.push(`${name}: does not limit its permissions to reading`);
  if ((code.match(/permissions:/g) ?? []).length > 1) out.push(`${name}: a job changes the permissions`);
  if (/pull_request_target|workflow_run/.test(code)) out.push(`${name}: would run code of a stranger with our rights`);
  if (/\bsecrets\b/.test(code)) out.push(`${name}: reads a secret`);
  if (/continue-on-error|\|\|\s*true\b/.test(code)) out.push(`${name}: hides a failure`);
  if (/self-hosted/.test(code) && /pull_request/.test(code)) out.push(`${name}: runs pull requests on our own machine`);
  if ((code.match(/actions\/checkout@/g) ?? []).length !== (code.match(/persist-credentials: false/g) ?? []).length) out.push(`${name}: leaves the token behind after checkout`);
  if ((code.match(/^\s+runs-on:/gm) ?? []).length !== (code.match(/^\s+timeout-minutes:/gm) ?? []).length) out.push(`${name}: a job has no time limit`);
  return out;
}
