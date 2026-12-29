/** Connects the desk of #245 to the programs that exist: the index (#228), the search (#240), the kernel (#221, #224) and the Python check. */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve as absolute } from 'node:path';
import { Refusal } from '../core/refusal.ts';
import { sha256 } from '../policy/index.ts';
import type { NativeIndex, NativeIndexProcess } from '../index/native.ts';
import type { GitObjectReader } from '../product/index.ts';
import type { NativeRetrieval } from '../retrieval/native.ts';
import { askedOf, nativeScene, readAnswers, type NativeSection, type SceneQuestion } from '../scene/query/native.ts';
import type { View } from '../scene/query/view.ts';
import type { Adapter, Rests } from './native-tools.ts';

const versions = (p: NativeIndexProcess): string => JSON.stringify(p.build.parsers ?? {}).slice(0, 1_000);
const unique = (list: readonly Rests[]): Rests[] => [...new Map(list.map((r) => [`${r.source} ${r.digest}`, r])).values()];

export function referencesAdapter(process: NativeIndexProcess, index: NativeIndex): Adapter {
  return {
    kind: 'native', build: process.build.sha256, version: versions(process), of: index.of,
    async run(input) {
      const { name, path } = input as { name: string; path?: string };
      const { symbols, truncated: more } = await index.lookup(name, path === undefined ? {} : { path });
      // A name that stands for several things has no single list of places.
      const { references: found, truncated } = symbols.length === 1 && !more ? await index.references(symbols[0]!.id) : { references: [], truncated: false };
      return {
        output: {
          symbols: symbols.map((s) => ({ name: s.name, kind: s.kind, language: s.language, path: s.path, lines: [s.startLine, s.endLine], partial: s.partial, dropped: s.dropped, renamedTo: s.renamedTo })), moreSymbols: more,
          references: found.map(({ path: p, line, kind }) => ({ path: p, line, kind })), moreReferences: truncated, complete: false,
        },
        rests: unique([{ source: 'commit', digest: index.commit }, ...[...symbols, ...found].map((s) => ({ source: s.path, digest: s.blob }))]),
      };
    },
  };
}

export function searchAdapter(process: NativeIndexProcess, search: NativeRetrieval): Adapter {
  return {
    kind: 'native', build: process.build.sha256, version: versions(process), of: search.of,
    async run(input) {
      const { support, hits } = await search.search((input as { text: string }).text);
      return {
        output: { support, hits: hits.map(({ locator: l }) => ({ path: l.source, lines: l.startLine === null || l.endLine === null ? null : [l.startLine, l.endLine] })) },
        rests: unique([{ source: 'commit', digest: search.of.commit }, ...hits.map((h) => ({ source: h.locator.source, digest: h.locator.revision }))]),
      };
    },
  };
}

/** Starts one program, gives it the bytes and takes at most `most` back. No shell, no environment, no working folder of ours. */
export async function once(program: string, args: readonly string[], input: Uint8Array, signal: AbortSignal, most = 8 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // It runs from `/`, so a relative path would name another file than the one that was hashed.
    const child = spawn(absolute(program), [...args], { stdio: ['pipe', 'pipe', 'ignore'], cwd: '/', env: {} }), chunks: Buffer[] = [];
    let size = 0;
    // A program that never started has no number, and killing number 0 would kill our own process group.
    const end = (code: string) => { if (child.pid !== undefined) child.kill('SIGKILL'); signal.removeEventListener('abort', abort); reject(new Refusal(code, 'the native program gave no answer')); };
    const abort = () => end('native-cancelled');
    child.on('error', () => end('native-unavailable'));
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    child.stdin.on('error', () => {});
    child.stdout.on('data', (b: Buffer) => { size += b.length; if (size > most) end('native-answer-too-large'); else chunks.push(b); });
    child.on('close', (code) => { signal.removeEventListener('abort', abort); if (code === 0) resolve(Buffer.concat(chunks)); else end('native-failed'); });
    child.stdin.end(input);
  });
}

/** `interpreter` is CPython 3.12 or later. It gets the text of one committed file on its input and never a path to it. */
export function pythonAdapter(interpreter: string, checker: string, reader: GitObjectReader): Adapter {
  // Exactly the text that was hashed runs, whatever happens to the file later.
  const source = readFileSync(checker, 'utf8'), hash = (): string => sha256(readFileSync(interpreter)), first = hash();
  return {
    kind: 'native', build: sha256(source), version: `source_check.py with interpreter ${first}`, of: { project: null, principal: null, commit: reader.commit },
    async run(input, signal) {
      const { path } = input as { path: string }, entry = reader.entries.find((e) => e.path === path && e.type === 'blob' && e.mode !== '120000');
      if (!entry) throw new Refusal('file-not-found', 'the commit has no such file');
      // It is started by its path, and the receipt names the one that was hashed.
      if (hash() !== first) throw new Refusal('program-changed', 'the interpreter is not the one that was connected');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(reader.read(path));
      return { output: JSON.parse((await once(interpreter, ['-I', '-S', '-c', source], Buffer.from(JSON.stringify({ text })), signal)).toString('utf8')), rests: [{ source: 'commit', digest: reader.commit }, { source: path, digest: entry.blob }] };
    },
  };
}

/** One request to `sceno-native`, by the number of its operation in `src/native/program.ts`. The caller owns the process. */
export type Kernel = (operation: number, sections: readonly NativeSection[], signal: AbortSignal) => Promise<ReadonlyMap<number, { readonly bytes: Buffer }>>;
interface Program { readonly build: string; readonly version: string; readonly call: Kernel }

export function solidAdapter({ build, version, call }: Program): Adapter {
  return {
    kind: 'native', build, version, of: null,
    async run(input, signal) {
      const { positions, triangles } = input as { positions: number[]; triangles: number[] };
      if (triangles.some((i) => i >= positions.length / 3)) throw new Refusal('mesh-corner', 'a corner that is not there');
      const p = Float64Array.from(positions), t = Uint32Array.from(triangles), out = await call(4, [{ tag: 1, kind: 'f64', data: p }, { tag: 2, kind: 'u32', data: t }], signal);
      const counts = out.get(1)!.bytes, n = (i: number) => Number(counts.readBigUInt64LE(8 * i)), volume = out.get(2)?.bytes, defect = out.get(3)?.bytes.toString('utf8') ?? null;
      return {
        output: { solid: defect === null, defect, watertight: n(13) === 1, faces: n(2), boundaryEdges: n(4), volume: volume ? { cubicMetres: volume.readDoubleLE(0), error: volume.readDoubleLE(8) } : null },
        rests: [{ source: 'mesh', digest: sha256(Buffer.concat([Buffer.from(p.buffer), Buffer.from(t.buffer)])) }],
      };
    },
  };
}

/** `view` is one reader's view of one fixture scene. Engineering agents get no customer's scene. */
export function sceneAdapter({ build, version, call }: Program, view: View): Adapter {
  const { sceneId, sceneDigest, viewDigest } = askedOf(view);
  return {
    kind: 'native', build, version, of: null,
    async run(input, signal) {
      const answers = readAnswers(await call(5, nativeScene(view, (input as { questions: SceneQuestion[] }).questions), signal));
      return { output: { answers }, rests: [{ source: `scene:${sceneId}`, digest: sceneDigest }, { source: `view:${sceneId}`, digest: viewDigest }] };
    },
  };
}
