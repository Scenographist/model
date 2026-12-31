import { z } from 'zod';
import { digestJson, HEX64, sha256 } from '../../core/digest.ts';
import { FORMATS, type Format } from '../receivers/contract.ts';

const MAX_ENTRIES = 512;
const MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
// Match the Product receipt's member names exactly. The unpacker owns path handling.
const memberName = z.string().min(1).max(300);
const manifestSchema = z.strictObject({
  format: z.enum(FORMATS), take: z.string().regex(HEX64), writer: z.string().min(1).max(256),
  files: z.array(z.strictObject({ path: memberName, bytes: z.int().min(0).max(MAX_PACKAGE_BYTES), sha256: z.string().regex(HEX64) })).min(1).max(MAX_ENTRIES),
});

export interface ArtifactEvidence {
  readonly manifest: unknown;
  /** The verifier's independently materialized package entries, including any duplicates. */
  readonly entries: readonly { readonly path: string; readonly data: Uint8Array }[];
  /** Manifest digests recorded by each reader. Returned evidence names the package it was exported from. */
  readonly inputs: Readonly<Partial<Record<'file' | 'application' | 'returned', string>>>;
}

export interface ArtifactCheck {
  readonly state: 'PASS' | 'FAIL' | 'NOT_RUN';
  readonly manifest: string | null;
  readonly reason: string | null;
}

/** Compare unpacked bytes against the independently supplied digest for this take and route. */
export function checkArtifact(evidence: ArtifactEvidence | undefined, pin: string | undefined, format: Format, take: string, writer: string): ArtifactCheck {
  if (!evidence || pin === undefined) return { state: 'NOT_RUN', manifest: null, reason: 'needs a pinned manifest and a reopened package' };
  const fail = (reason: string): ArtifactCheck => ({ state: 'FAIL', manifest: null, reason });
  const raw = evidence.manifest;
  if (typeof raw !== 'object' || raw === null || !('files' in raw) || !Array.isArray(raw.files) || raw.files.length > MAX_ENTRIES) return fail('manifest has no bounded file list');
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) return fail('manifest has invalid fields');
  const manifest = parsed.data;
  if (manifest.format !== format || manifest.take !== take || manifest.writer !== writer) return fail('manifest is for another format, take or writer');
  const digest = digestJson(manifest);
  if (pin !== digest) return fail('manifest does not match the pinned digest');
  if (manifest.files.reduce((sum, f) => sum + f.bytes, 0) > MAX_PACKAGE_BYTES) return fail('manifest exceeds the package size limit');
  if (!Array.isArray(evidence.entries) || evidence.entries.length !== manifest.files.length) return fail('reopened package has a different file count');

  const declared = new Map(manifest.files.map((f) => [f.path, f]));
  if (declared.size !== manifest.files.length) return fail('manifest lists a file more than once');
  for (const entry of evidence.entries) {
    const file = declared.get(entry?.path);
    if (!file) return fail('reopened package has an unexpected or repeated file');
    if (!(entry.data instanceof Uint8Array) || entry.data.byteLength !== file.bytes || sha256(entry.data) !== file.sha256) return fail(`${file.path}: contents differ from the manifest`);
    declared.delete(entry.path);
  }
  return { state: 'PASS', manifest: digest, reason: null };
}
