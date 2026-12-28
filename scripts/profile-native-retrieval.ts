// Where the time of a search goes (#228, #240): profile-native-retrieval.ts [<product> <questions.json>]
// Without arguments: 5,000 made-up declarations and 60 questions, as in the benchmark of #227. With them: every declaration of the product.
import { readFileSync, readlinkSync, readdirSync, realpathSync } from "node:fs";
import { CodeIndex } from "../src/retrieval/code-index.ts";
import { subjectOf, symbolChunks, type Chunk } from "../src/retrieval/corpus.ts";
import { NativeRetrieval, startRetrieval } from "../src/retrieval/native.ts";
import { EVERYDAY_WORDS, IDEAS } from "../src/retrieval/glossary.ts";
import { unanswerable } from "../src/assistant/question.ts";
import { digestOf } from "../src/research/canonical.ts";
import { built, productChunks } from "./retrieval-corpus.ts";

const [repo, file] = process.argv.slice(2), binary = built("sceno-retrieval"), RUNS = 20, COMMIT = "a".repeat(40);
const SOUNDS = ["bak", "dor", "fim", "gul", "hep", "jat", "kor", "lum", "mip", "nok", "pab", "rud", "sif", "tog", "vub", "wex", "yad", "zim", "cop", "quit"];
const word = (i: number): string => `${SOUNDS[i % 20]}${SOUNDS[Math.floor(i / 20) % 20]}${SOUNDS[Math.floor(i / 400) % 20]}`;
const invented = (): Chunk[] => symbolChunks(Array.from({ length: 5_000 }, (_, i) => {
  const symbol = `make${word(i)[0]!.toUpperCase()}${word(i).slice(1)}`, line = 3 * (i % 50) + 1, text = `export function ${symbol}() {\n  return combine('${word(7_000 + (i % 300))}', '${word(i)}');\n}`;
  return { symbol, kind: "function", signature: text.split("\n")[0]!, path: `src/part-${Math.floor(i / 50)}.ts`, startLine: line, endLine: line + 2, blob: COMMIT, commit: COMMIT, text, stale: false, note: "", header: "" };
}), { project: "p", license: null, classification: ["public"], context: true });
const { chunks, commit } = repo ? await productChunks(repo) : { chunks: invented(), commit: COMMIT };
const questions = file ? (JSON.parse(readFileSync(file, "utf8")) as { text: string }[]).map((q) => q.text) : Array.from({ length: 60 }, (_, q) => (q * 97 + 11) % 5_000).map((i) => `Where is ${word(i)} put together with ${word(7_000 + (i % 300))}?`);

const rights = { principal: "me", project: "p", commit, now: () => 0, policy: { decide: () => ({ allow: true, reason: "profile" }) }, admission: { epoch: () => 1, check: () => ({ granted: true, epoch: 1, reason: "profile" }) } };
const round = (v: number): number => Math.round(v * 1000) / 1000;
/** Milliseconds for one question: the first round of all questions, then the middle of the later rounds. */
async function time(one: (text: string) => unknown): Promise<{ first: number; later: number }> {
  const rounds: number[] = [];
  for (let r = 0; r <= RUNS; r++) { const from = performance.now(); for (const q of questions) { const p = one(q); if (p instanceof Promise) await p; } rounds.push((performance.now() - from) / questions.length); }
  return { first: round(rounds[0]!), later: round(rounds.slice(1).sort((a, b) => a - b)[RUNS / 2]!) };
}
const lasting = async <T>(work: () => T | Promise<T>): Promise<[T, number]> => { const from = performance.now(), out = await work(); return [out, Math.round(performance.now() - from)]; };
const megabytes = (): number | null => {
  for (const p of readdirSync("/proc")) if (/^\d+$/.test(p)) try { if (readlinkSync(`/proc/${p}/exe`) === realpathSync(binary)) return Math.round(Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${p}/status`, "utf8"))![1]) / 1024); } catch { /* it ended */ }
  return null;
};

const [code, codeBuild] = await lasting(() => new CodeIndex(chunks));
const program = await startRetrieval(binary), [native, open] = await lasting(() => NativeRetrieval.open(program, chunks, rights));
const documents = chunks.map((c) => ({ id: c.id, path: c.locator.source, name: c.keys[0], kind: c.context?.kind ?? "", note: c.context?.note ?? "", header: c.context?.header ?? "", text: c.text }));
const claim = { scope: "raw", project: "p", principal: "me", commit, epoch: 1 };
const [, subjects] = await lasting(() => chunks.forEach(subjectOf)), [line, serialise] = await lasting(() => JSON.stringify(documents));
const [, sendAndBuild] = await lasting(() => program.ask({ op: "open", claim, glossary: { ideas: IDEAS, everyday: EVERYDAY_WORDS }, documents, vectors: null }));
const raw = (text: string, plain: boolean, limit = 10) => program.ask({ op: "search", claim, text, limit, judged: 5, vector: null, least: null, plain });
const answers: unknown[] = [];
for (const q of questions) for (const plain of [false, true]) { const { hits, evidence, named, unknownNames } = await raw(q, plain, 50); answers.push([hits, evidence, named, unknownNames]); }
const checked = chunks.slice(0, 10);
console.log(JSON.stringify({
  declarations: chunks.length, questions: questions.length, answers: digestOf(answers), build: program.build.sha256,
  building: { typescriptMs: codeBuild, nativeOpenMs: open, digestOfEveryTextMs: subjects, serialiseMs: serialise, megabytesSent: round(Buffer.byteLength(line) / 1e6), sendAndIndexMs: sendAndBuild, nativePeakMegabytes: megabytes() },
  eachQuestionMs: {
    "TypeScript, ranking alone": await time((q) => code.search(q, 10, 0)),
    "native, an empty request": await time(() => program.ask({ op: "hello" })),
    "native, ranking alone": await time((q) => raw(q, true)), "native, with file and gate": await time((q) => raw(q, false)),
    "ten digests of texts": await time(() => checked.forEach(subjectOf)), "the word filter": await time(unanswerable), "native, complete": await time((q) => native.search(q, { limit: 10 })),
  },
}, null, 1));
program.close();
