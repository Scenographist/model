// Synthetic research exports. Every identifier, claim and address is invented.
// Nothing here is copied from, or shaped after, a private register.
import { crc32, deflateRawSync } from "node:zlib";
import { sha256 } from "../../src/research/canonical.ts";
import type { PolicyPort } from "../../src/research/ports.ts";

export const allow: PolicyPort = { decide: () => ({ allow: true, reason: "test" }) };
export const NOW = Date.parse("2026-12-24T00:00:00Z");

/** Nineteen invented columns: the width is a public fact of the case, the names are not. */
export const COLUMNS = ["Entry ID", "Title", "Claim", "Version", "Date", "Class", "Evidence status", "Confidence", "License", "URL",
  "C11", "C12", "C13", "C14", "C15", "C16", "C17", "C18", "C19"];
export const NAMED = { id: "Entry ID", claim: "Claim", version: "Version", date: "Date", classification: "Class", evidenceStatus: "Evidence status", confidence: "Confidence", license: "License", url: "URL" };

export const syntheticRow = (id: string, over: Partial<Record<string, string>> = {}): string[] => {
  const base: Record<string, string> = { "Entry ID": id, Title: `Title ${id}`, Claim: `Claim of ${id}`, Version: "1.0", Date: "2026-01-01", Class: "method",
    "Evidence status": "stated", Confidence: "medium", License: "MIT", URL: `https://example.invalid/${id}` };
  return COLUMNS.map((name) => over[name] ?? base[name] ?? `${name} ${id}`);
};
export const ids = (from: number, count: number): string[] => Array.from({ length: count }, (_, i) => `SYN-RES-${String(from + i).padStart(3, "0")}`);
export const tsv = (header: readonly string[], rows: readonly (readonly string[])[]): Buffer => Buffer.from([header, ...rows].map((r) => r.join("\t")).join("\n") + "\n");
export const table = (list: readonly string[]): Buffer => tsv(COLUMNS, list.map((id) => syntheticRow(id)));

export interface ZipOptions { mode?: number; claimedSize?: number; method?: number; flags?: number; localName?: string; corrupt?: boolean; offset?: number }
/** A minimal zip writer, separate from the reader under test. */
export function zip(files: Readonly<Record<string, Buffer | [Buffer, ZipOptions]>>): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of Object.entries(files)) {
    const [data, o] = Array.isArray(value) ? value : [value, {} as ZipOptions];
    const method = o.method ?? 8, packed = method === 0 ? data : deflateRawSync(data);
    const local = Buffer.alloc(30), localName = Buffer.from(o.localName ?? name), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt16LE(localName.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(3 << 8, 4); entry.writeUInt16LE(o.flags ?? 0, 8); entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(o.corrupt ? 1 : crc32(data), 16); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(o.claimedSize ?? data.length, 24);
    entry.writeUInt16LE(Buffer.byteLength(name), 28); entry.writeUInt32LE(((o.mode ?? 0o100644) << 16) >>> 0, 38); entry.writeUInt32LE(o.offset ?? offset, 42);
    parts.push(local, localName, packed); central.push(entry, Buffer.from(name));
    offset += 30 + localName.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

export interface SourceSpec { id: string; bytes: Buffer; over?: Record<string, unknown> }
export function manifest(specs: readonly SourceSpec[], unions: unknown[] = []) {
  return { schema: "sceno.model.research-manifest/v1", fixture: true, project: "synthetic", unions, sources: specs.map(({ id, bytes, over }, i) => ({
    id, population: ["original", "revision"].includes(String((over as { role?: string } | undefined)?.role ?? "original")) ? "wave" : `${String((over as { role?: string }).role)}s`, refersTo: "wave", sequence: i, role: "original", format: "tsv", path: `${id}.tsv`, member: null, tab: null, sha256: sha256(bytes),
    fileId: `synthetic-file-${id}`, nativeRevision: "1", modifiedAt: "2026-01-01T00:00:00Z", retrievedAt: "2026-01-02T00:00:00Z", ownerClass: "synthetic",
    classification: ["public"], rightsClaims: { retrieval: "claimed", evaluation: "unstated", "repair-guidance": "unstated", training: "unstated" },
    columns: NAMED, expect: null, ...over,
  })) };
}
export const reader = (files: Readonly<Record<string, Buffer>>) => (path: string): Buffer | null => files[path] ?? null;

/** The verified Wave 07 shape: 121 + 12 rows in an archive and 29 rows in a separate file, 19 columns each. */
export function wave07() {
  const archive = zip({ "historical.tsv": table(ids(1, 121)), "resources_new.tsv": table(ids(151, 12)) });
  const recovered = table(ids(122, 29));
  const files = { "wave07.zip": archive, "missing29.tsv": recovered };
  const inZip = (member: string, rows: number) => ({ path: "wave07.zip", member, expect: { rows, columns: 19 } });
  return { files, manifest: manifest([
    { id: "wave07-historical", bytes: archive, over: inZip("historical.tsv", 121) },
    { id: "wave07-recovered", bytes: recovered, over: { path: "missing29.tsv", expect: { rows: 29, columns: 19 } } },
    { id: "wave07-new", bytes: archive, over: inZip("resources_new.tsv", 12) },
  ], [{ name: "wave07", sources: ["wave07-historical", "wave07-recovered", "wave07-new"], distinctIds: 162 }]) };
}
