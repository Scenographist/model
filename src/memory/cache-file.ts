// Keeps memory records across a restart. This is a cache of evidence, not a second
// authority store: it holds no rights, admissions or generations, and a reader that
// starts from it asks the authority again before it answers anything.
//
// The checkpoint lives outside the directory and names the one state the file may
// hold, as product PR #928 does. An older copy is therefore refused, even if intact:
// it could bring back a record that was dropped, or forget the epoch already seen.
import { closeSync, fsyncSync, openSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { canonicalJson, digestOf } from "../research/canonical.ts";
import { requireThat } from "../research/ports.ts";
import { readRegular, requirePrivate } from "../research/report.ts";
import { evidenceProblems, type MemoryRecord } from "./records.ts";

const LIMIT = 48 * 1024 ** 2;
interface State { schema: "sceno.model.memory-cache/v1"; epoch: number; records: readonly MemoryRecord[] }
interface Mark { schema: "sceno.model.memory-checkpoint/v1"; digest: string; next: string | null; epoch: number }

function replace(path: string, value: unknown): void {
  const bytes = Buffer.from(canonicalJson(value)), temporary = `${path}.next`;
  requireThat(bytes.length <= LIMIT, "cache-full");
  const fd = openSync(temporary, "w", 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, path);
  const directory = openSync(dirname(path), "r");
  try { fsyncSync(directory); } finally { closeSync(directory); }
}
function parse<T extends { schema: string }>(bytes: Buffer | null, schema: T["schema"], code: string): T {
  requireThat(bytes, code);
  let value: T | null = null;
  try { value = JSON.parse(bytes.toString("utf8")) as T; } catch { /* refused below */ }
  requireThat(value !== null && typeof value === "object" && value.schema === schema, code);
  return value;
}

export class MemoryCacheFile {
  #file: string;
  #mark: string;
  constructor(directory: string, checkpoint: string) {
    const root = realpathSync(directory);
    this.#file = join(root, "memory.json");
    this.#mark = join(realpathSync(dirname(checkpoint)), checkpoint.split("/").at(-1) as string);
    requireThat(relative(root, this.#mark).startsWith(".."), "checkpoint-inside-cache");
    requirePrivate(this.#file);
    requirePrivate(this.#mark);
  }
  /** Checkpoint first, then the file, then the checkpoint again: a crash at any point leaves one state that load() accepts. */
  save(records: readonly MemoryRecord[], epoch: number, crash?: (step: "announced" | "replaced") => void): void {
    const state: State = { schema: "sceno.model.memory-cache/v1", epoch, records }, digest = digestOf(state);
    const known = readRegular(this.#mark, LIMIT);
    let before = known ? parse<Mark>(known, "sceno.model.memory-checkpoint/v1", "checkpoint-invalid") : null;
    // The very first save was interrupted before its file existed: there is nothing to lose yet.
    if (before && before.digest === before.next && readRegular(this.#file, LIMIT) === null) before = null;
    if (before) { this.load(); requireThat(epoch >= before.epoch, "epoch-regressed"); }
    const held = before ? digestOf(parse<State>(readRegular(this.#file, LIMIT), "sceno.model.memory-cache/v1", "cache-invalid")) : digest;
    replace(this.#mark, { schema: "sceno.model.memory-checkpoint/v1", digest: held, next: digest, epoch } satisfies Mark);
    crash?.("announced");
    replace(this.#file, state);
    crash?.("replaced");
    replace(this.#mark, { schema: "sceno.model.memory-checkpoint/v1", digest, next: null, epoch } satisfies Mark);
  }
  load(): { records: readonly MemoryRecord[]; epoch: number } {
    const mark = parse<Mark>(readRegular(this.#mark, LIMIT), "sceno.model.memory-checkpoint/v1", "checkpoint-invalid");
    const state = parse<State>(readRegular(this.#file, LIMIT), "sceno.model.memory-cache/v1", "cache-invalid"), digest = digestOf(state);
    requireThat(digest === mark.digest || digest === mark.next, "cache-not-the-latest");
    requireThat(state.records.every((r) => evidenceProblems(r).length === 0), "cache-invalid");
    // An interrupted save may have announced a newer epoch than the file holds. The higher one was observed, so it counts.
    return { records: state.records, epoch: Math.max(mark.epoch, state.epoch) };
  }
}
